const fs = require('node:fs');
const {isDeepStrictEqual} = require('node:util');
const {loadData, validateData, validPano, text, coordinate} = require('./validate_data');
const {normalizeCountry, areaKey} = require('../geoguessr-meta.user.js');

function requireValid(value, message) {
    if (!value) throw new Error(message);
}

function parseSubmission(body) {
    const blocks = [...body.matchAll(/```json\s*([\s\S]*?)```/gi)];
    requireValid(blocks.length === 1, 'Expected exactly one JSON block');
    return JSON.parse(blocks[0][1]);
}

function applySubmission(data, submission) {
    const {panoid, action} = submission;
    // Older issue templates included this retired field.
    const meta = submission.meta && {...submission.meta};
    if (meta) delete meta.tags;
    requireValid(validPano(panoid), 'Invalid panorama ID');
    requireValid(['add_meta','link_meta','link_metas'].includes(action), 'Unsupported action');
    const adding = action === 'add_meta';
    const input = adding ? meta : submission;
    requireValid(input && coordinate(input.lat,90) && coordinate(input.lng,180), 'Invalid coordinates');
    const country = normalizeCountry(input.country, input.lat, input.lng);
    requireValid(country !== 'Unknown', 'Country required');
    const cards = new Map([...data.system,...data.users].map(m => [m.id,m]));
    const users = data.users.slice();
    const fields = ['lat','lng','country','nominatimCountry','region','subregion','city','road'];
    if (adding) {
        const allowed = new Set([...fields,'id','section','title','description','imageUrl','scope','note','addedAt','subregions']);
        requireValid(Object.keys(meta).every(k => allowed.has(k)), 'Unexpected meta field');
        requireValid(text(meta.id) && /^meta_[\w-]+$/.test(meta.id) && !cards.has(meta.id), 'Invalid or duplicate meta ID');
        requireValid(text(meta.title) && text(meta.description) && (!meta.note || text(meta.note)), 'Invalid meta content');
        if (meta.imageUrl) {
            const url = new URL(meta.imageUrl);
            requireValid(url.protocol === 'https:' && !url.username && !url.password, 'Invalid image URL');
        }
        users.push(meta);
        cards.set(meta.id,meta);
    }
    const ids = action === 'link_metas' ? submission.metaIds : [adding ? meta.id : submission.metaId];
    requireValid(Array.isArray(ids) && ids.length && ids.every(id => cards.has(id)), 'Unknown or missing meta');
    const old = data.links[panoid];
    const row = Array.isArray(old) ? {metas:old} : {...old};
    const known = data.locations[panoid];
    for (const existing of [row,known]) {
        if (!existing) continue;
        if (existing.country) requireValid(normalizeCountry(existing.country, existing.lat, existing.lng) === country, 'Country mismatch');
        for (const key of ['region','subregion','city']) {
            if (existing[key] && input[key]) requireValid(areaKey(existing[key],country,key) === areaKey(input[key],country,key), 'Address conflict');
        }
        if (existing.lat != null) requireValid(Math.abs(existing.lat-input.lat) <= 0.00001 &&
            Math.abs(existing.lng-input.lng) <= 0.00001, 'Panorama coordinates differ');
    }
    for (const key of fields) if (input[key] != null) row[key] ??= input[key];
    row.metas = [...new Set([...(row.metas || []),...ids])];
    const result = {...data,users,links:{...data.links,[panoid]:row},stats:null};
    const report = validateData(result);
    requireValid(!report.missing.some(m => ids.includes(m.id)), 'Missing geographic anchor');
    result.stats = report.counts;
    return result;
}

if (require.main === module) {
    const event = JSON.parse(fs.readFileSync(process.env.GITHUB_EVENT_PATH,'utf8'));
    const issue = event.issue;
    requireValid(event.action === 'labeled' && event.label.name === 'approved-meta' &&
        issue.state === 'open' && !issue.pull_request && issue.title.startsWith('[Meta Submission]'), 'Invalid review event');
    const approved = parseSubmission(issue.body);
    const latest = JSON.parse(fs.readFileSync(process.argv[2],'utf8'));
    requireValid(latest.number === issue.number && latest.state === 'open' && latest.body === issue.body &&
        latest.labels.some(l => l.name === 'approved-meta'), 'Submission changed since review');
    const data = loadData();
    const result = applySubmission(data, approved);
    for (const [file,key] of [['user_metas','users'],['user_locations','links'],['stats','stats']]) {
        if (!isDeepStrictEqual(result[key],data[key])) fs.writeFileSync('data/'+file+'.json',JSON.stringify(result[key],null,2)+'\n');
    }
}
module.exports = {applySubmission,parseSubmission};
