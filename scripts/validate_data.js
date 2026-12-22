const fs = require('node:fs');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const { audit } = require('./audit_scopes');
const { normalizeCountry, combineSystemGroups, combineSystemLocations } = require('../geoguessr-meta.user.js');

const validPano = id => typeof id === 'string' && /^[\w-]{22}$/.test(id);
const text = value => typeof value === 'string' && Boolean(value.trim());
const coordinate = (n, limit) => Number.isFinite(n) && Math.abs(n) <= limit;
const root = path.join(__dirname, '..');

function loadData(ref) {
    const read = name => JSON.parse(ref ? execFileSync('git', ['show', ref + ':data/' + name + '.json'],
        { cwd: root, encoding:'utf8', maxBuffer: 64 * 1024 * 1024 }) :
        fs.readFileSync(path.join(root, 'data', name + '.json'), 'utf8'));
    const guide = read('plonkit_metas'), alm = read('alm_metas');
    const guideIds = new Set(guide.flatMap(group => group.metas.map(meta => meta.id)));
    for (const group of guide) for (const meta of group.metas) {
        if (meta.id.startsWith('meta_alm_') || meta.learnable) throw new Error('ALM data in Plonk It: ' + meta.id);
    }
    for (const group of alm) {
        for (const meta of group.metas) {
            if (!meta.id.startsWith('meta_alm_')) throw new Error('Invalid ALM ID: ' + meta.id);
        }
        for (const item of group.examples || []) {
            if (!guideIds.has(item.metaId) || !Array.isArray(item.learnable) || !item.learnable.length)
                throw new Error('Invalid ALM example: ' + item.metaId);
        }
    }
    const plonkitLocations = read('plonkit_locations'), almLocations = read('alm_locations');
    return {
        system: combineSystemGroups(guide, alm).flatMap(group => group.metas),
        users: read('user_metas'), locations: combineSystemLocations(plonkitLocations, almLocations),
        systemSources: [plonkitLocations, almLocations],
        links: read('user_locations'), stats: read('stats')
    };
}

function validateData({system, users, locations, links, stats, systemSources = [locations]}) {
    const cards = [...system, ...users];
    const report = audit(cards, ...systemSources, links);
    const errors = report.errors;
    const validCountry = c => normalizeCountry(c) !== 'Unknown';
    for (const card of cards) {
        if (Object.hasOwn(card, 'tags')) errors.push(`${card.id}: obsolete tags field`);
        if (![card.id,card.title,card.description].every(text) || !validCountry(card.country))
            errors.push(`${card.id}: incomplete meta`);
        if (card.imageUrl && !/^https?:\/\//i.test(card.imageUrl)) errors.push(`${card.id}: invalid image URL`);
    }
    const ids = new Set();
    for (const source of [...systemSources, links]) {
        for (const [id, row] of Object.entries(source)) {
            ids.add(id);
            const refs = Array.isArray(row) ? row : row.metas;
            if (!validPano(id) || !Array.isArray(refs) || !refs.length || new Set(refs).size !== refs.length)
                errors.push(`${id}: invalid panorama or duplicate links`);
            if (Array.isArray(row)) continue;
            if (row.country != null && !validCountry(row.country)) errors.push(`${id}: invalid country`);
            if ((row.lat != null || row.lng != null) && (!coordinate(row.lat,90) || !coordinate(row.lng,180)))
                errors.push(`${id}: invalid coordinate pair`);
            for (const field of ['region','city','subregion','nominatimCountry']) {
                if (row[field] != null && !text(row[field])) errors.push(`${id}: invalid ${field}`);
            }
            if (row.road != null && ![row.road].flat().every(text)) errors.push(`${id}: invalid road`);
        }
    }
    const counts = { metas: new Set(cards.map(m => m.id)).size, locations: ids.size };
    if (stats && (stats.metas !== counts.metas || stats.locations !== counts.locations))
        errors.push('Incorrect data/stats.json. Run node scripts/update_stats.js.');
    if (errors.length) throw new Error(errors.join('\n'));
    return { ...report, counts };
}

if (require.main === module) {
    const ref = process.argv[2];
    if (ref && !/^[a-f0-9]{40,64}$/.test(ref)) throw new Error('Expected Git commit ID');
    const {counts, missing, review} = validateData(loadData(ref));
    console.log(`Validated ${counts.metas} metas and ${counts.locations} locations. Missing anchors: ${missing.length}. Review candidates: ${review.length}.`);
}
module.exports = {loadData, validateData, validPano, text, coordinate};
