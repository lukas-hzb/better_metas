const fs = require('node:fs');
const path = require('node:path');

const { readJson } = require('./json_utils');
const { flattenSystemMetas } = require('../geoguessr-meta.user.js');

const dataDir = path.join(__dirname, '..', 'data');
const read = name => readJson(path.join(dataDir, name));
const systemMetas = flattenSystemMetas([...read('plonkit_metas.json'), ...read('alm_metas.json')]);
const metaIds = new Set([...systemMetas, ...read('user_metas.json')]
    .filter(meta => meta && typeof meta.id === 'string' && meta.id.trim())
    .map(meta => meta.id));
const panoIds = new Set([
    ...Object.keys(read('plonkit_locations.json')),
    ...Object.keys(read('alm_locations.json')),
    ...Object.keys(read('user_locations.json')),
]);

const stats = { metas: metaIds.size, locations: panoIds.size };
fs.writeFileSync(path.join(dataDir, 'stats.json'), `${JSON.stringify(stats, null, 2)}\n`);
console.log(`Updated stats: ${stats.metas} metas, ${stats.locations} locations.`);
