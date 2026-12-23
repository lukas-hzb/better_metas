const fs = require('node:fs');
const path = require('node:path');
const { getArg } = require('./cli_utils');
const { readJson } = require('./json_utils');
const { WORLD, parseMap, combineMaps, shortlist } = require('./learnable');

const DIR = path.join(__dirname, '../.bettermetas');

function details({ id, country, title, description, note, imageUrl, images }) {
    return { id, country, title, description, note, images: images ?? (imageUrl ? [imageUrl] : []) };
}

function validate(inputs, results) {
    if (!Array.isArray(results) || results.length !== inputs.length) throw new Error('Incomplete review batch.');
    const byId = new Map(results.map(row => [row?.id, row]));
    if (byId.size !== results.length) throw new Error('Duplicate review ID. Batch discarded.');
    return inputs.map(({ clue, candidates }) => {
        const row = byId.get(clue.id);
        if (!row || !['same', 'distinct', 'uncertain'].includes(row.decision) ||
            typeof row.reason !== 'string' || !row.reason.trim() ||
            (row.decision === 'same' ? !candidates.some(c => c.id === row.match) : row.match !== null)) {
            throw new Error(`Invalid review for ${clue.id}. Batch discarded.`);
        }
        return { decision: row.decision, match: row.match, reason: row.reason.slice(0, 500) };
    });
}

function save(file, value) {
    fs.writeFileSync(file + '.tmp', JSON.stringify(value, null, 2) + '\n');
    fs.renameSync(file + '.tmp', file);
}

async function main(argv) {
    const map = getArg(argv, '--map=') ?? WORLD;
    const country = getArg(argv, '--country=') || '';
    if (country && argv.includes('--beginner')) throw new Error('Use --country with one regional map.');
    const source = getArg(argv, '--html=');
    const decisions = getArg(argv, '--decisions=');
    if (!/^[a-f0-9]{24}$/.test(map)) throw new Error('Expected a 24-character map ID.');
    if (decisions) {
        const input = getArg(argv, '--input=');
        if (!input) throw new Error('Specify the original shortlist using --input=...');
        const report = readJson(input);
        const reviews = validate(report.rows, readJson(decisions));
        report.rows.forEach((row, i) => { row.suggestion = reviews[i]; });
        fs.mkdirSync(DIR, { recursive: true });
        const output = path.join(DIR, path.parse(input).name + '.reviewed.json');
        save(output, report);
        console.log(`Validated ${reviews.length} suggestions. Report: ${output}`);
        return;
    }
    const ids = [...new Set([map, ...(argv.includes('--beginner') ? ['66c0d3feff4dbe492e06174e'] : [])])];
    if (source && ids.length > 1) throw new Error('Use --html with a single map.');
    const maps = [];
    for (const id of ids) {
        const url = 'https://learnablemeta.com/maps/' + id;
        let html;
        if (source) html = fs.readFileSync(source, 'utf8');
        else {
            const response = await fetch(url, { signal: AbortSignal.timeout(30000) });
            if (!response.ok) throw new Error(`Map HTTP ${response.status}`);
            html = await response.text();
        }
        if (!html.includes(`mapGeoguessrId:"${id}"`)) throw new Error('Unexpected public map ID.');
        maps.push({ url, clues: parseMap(html, country) });
    }
    const clues = combineMaps(maps);
    const { system, users } = require('./validate_data').loadData();
    const existing = system.concat(users);
    fs.mkdirSync(DIR, { recursive: true });
    const file = path.join(DIR, ids.join('-') + '.json');
    const rows = shortlist(clues, existing).map(({ clue, candidates }) => ({
        clue: details(clue),
        sources: clue.sources,
        linkedMetaId: candidates.find(item => item.linked)?.candidate.id ?? null,
        unreviewedMapLinks: clue.mapLinks,
        candidates: candidates.map(item => details(item.candidate)),
        sharedImage: candidates.filter(c => c.sharedImage).map(c => c.candidate.id),
        sameText: candidates.filter(c => c.sameText).map(c => c.candidate.id),
    }));
    save(file, { maps: maps.map(m => m.url), rows });
    console.log(`${rows.length} clues, ${rows.filter(r => r.sameText.length).length} text matches. Report: ${file}`);
}

if (require.main === module) main(process.argv.slice(2)).catch(error => {
    console.error(error.message);
    process.exitCode = 1;
});

module.exports = { validate };
