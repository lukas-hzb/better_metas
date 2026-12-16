const { isMapsUrl } = require('./extract_guide_locations');

const WORLD = '66fda2e27e08dc03b5bb3d6e';
const normalize = text => text.normalize('NFKD').replace(/\p{M}/gu, '').toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, ' ').trim();

function countryKey(name) {
    const key = normalize(name);
    if (key === 'united states of america') return 'united states';
    if (key === 'israel the west bank') return 'israel';
    return key;
}

// The public page serializes repeated notes as function arguments. Read only
// JSON literals and references to those arguments, never execute page scripts.
function parseMap(html, countryOverride = '') {
    const params = html.match(/function\(([a-zA-Z,]+)\)\{return \{type:"data",data:\{metasViewMode:/);
    const list = html.match(/metaList:\[(.*?)\],mapName:/s)?.[1];
    if (!list) throw new Error('Missing Learnable Meta list. Check the public map layout.');
    const references = new Map();
    if (params) {
        const args = html.slice(params.index).match(/\}\}\}\((.*?)\)\)\],\s*form:/s);
        if (!args) throw new Error('Unsupported map data arguments.');
        const values = JSON.parse('[' + args[1] + ']');
        params[1].split(',').forEach((key, index) => references.set(key, values[index]));
    }

    const record = /\{id:(\d+),name:("(?:[^"\\]|\\.)*"),note:("(?:[^"\\]|\\.)*"|[a-zA-Z]+),images:\[([^\]]*)\],locationsCount:"(\d+)"/g;
    const clues = [];
    for (const [, id, name, note, urls, count] of list.matchAll(record)) {
        const label = JSON.parse(name);
        const [country, ...parts] = label.split(' - ');
        const text = note.startsWith('"') ? JSON.parse(note) : references.get(note);
        if (typeof text !== 'string') throw new Error(`Unknown note for ${id}`);
        const images = JSON.parse('[' + urls + ']').filter(url => /^https:\/\/learnablemeta\.com\/images\//.test(url));
        // Links in prose can refer to a different region or a counterexample.
        // Preserve the label for review instead of assuming a panorama match.
        const mapLinks = [];
        for (const [, href, label] of text.matchAll(/<a\b[^>]*\bhref="([^"]+)"[^>]*>(.*?)<\/a>/gis)) {
            const url = href.replaceAll('&amp;', '&');
            if (url.startsWith('https://') && isMapsUrl(url)) {
                mapLinks.push({ url, label: label.replace(/<[^>]*>/g, '').trim() });
            }
        }
        clues.push({
            mapLinks,
            id: 'lm:' + id, country: countryOverride || (parts.length ? country.trim() : ''),
            title: (countryOverride ? label : parts.join(' - ') || label).trim(),
            description: text.replace(/<[^>]*>/g, ' ').replace(/&amp;/g, '&').replace(/\s+/g, ' ').trim(),
            images, locationCount: Number(count),
        });
    }
    if (!clues.length || clues.length !== list.split('{id:').length - 1 ||
        new Set(clues.map(c => c.id)).size !== clues.length) {
        throw new Error('Incomplete or duplicate Learnable Meta records. Check the public map layout.');
    }
    return clues;
}

function tokens(text) {
    return new Set(normalize(text).split(' ').filter(word => word.length > 1));
}

function overlap(left, right) {
    let common = 0;
    for (const word of left) if (right.has(word)) common++;
    return 2 * common / (left.size + right.size || 1);
}

function indexClue(clue) {
    const description = normalize(clue.description);
    const images = new Set([
        ...(clue.images || []),
        ...(clue.learnable || []).flatMap(example => example.images || []),
    ]);
    if (clue.imageUrl) images.add(clue.imageUrl);
    return { clue, description, images, title: tokens(clue.title), words: tokens(description + ' ' + clue.title) };
}

function shortlist(clues, existing) {
    const groups = new Map();
    function add(item) {
        const key = countryKey(item.clue.country);
        if (!groups.has(key)) groups.set(key, []);
        groups.get(key).push(item);
    }
    const linked = new Map();
    for (const meta of existing) {
        add(indexClue(meta));
        for (const example of meta.learnable || []) linked.set('lm:' + example.id, meta);
    }
    return clues.map(clue => {
        const source = indexClue(clue);
        const group = groups.get(countryKey(clue.country)) || [];
        const known = linked.get(clue.id);
        const ranked = group.map(item => ({
            linked: item.clue === known,
            sharedImage: (clue.images || []).some(url => item.images.has(url)),
            candidate: item.clue,
            sameText: source.description.length >= 60 && source.description === item.description,
            score: overlap(source.title, item.title) + overlap(source.words, item.words),
        })).sort((a, b) => b.linked - a.linked || b.sameText - a.sameText ||
            b.sharedImage - a.sharedImage || b.score - a.score);
        // Regional maps can omit country labels. Retain the known ID even then.
        if (known && !ranked.some(item => item.linked)) {
            ranked.unshift({ candidate: known, linked: true, sameText: source.description === normalize(known.description) });
        }
        add(source); // Compare subsequent clues with earlier entries from this map too.
        return { clue, candidates: ranked.slice(0, 5) };
    });
}

function combineMaps(maps) {
    const byId = new Map();
    for (const { url, clues } of maps) {
        for (const { locationCount, images, ...clue } of clues) {
            const previous = byId.get(clue.id);
            if (previous && ['country', 'title', 'description'].some(field => previous[field] !== clue[field])) {
                throw new Error(`Conflicting map records for ${clue.id}. Review maps separately.`);
            }
            const entry = previous || { ...clue, images: [], sources: [] };
            entry.images = [...new Set([...entry.images, ...images])];
            entry.sources.push({ url, locationCount });
            byId.set(clue.id, entry);
        }
    }
    return [...byId.values()];
}

module.exports = { WORLD, parseMap, combineMaps, shortlist };
