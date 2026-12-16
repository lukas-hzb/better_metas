const test = require('node:test');
const assert = require('node:assert/strict');
const { parseMap, combineMaps, shortlist } = require('./learnable');
const { validate } = require('./review_learnable');

const page = String.raw`(function(a){return {type:"data",data:{metasViewMode:"list",metaList:[{id:1,name:"Estonia - tee",note:a,images:["https://learnablemeta.com/images/example.avif"],locationsCount:"12",footer:a},{id:2,name:"Estonia - tn",note:a,images:[],locationsCount:"3",footer:a}],mapName:"Test"},uses:{}}}("\u003Cp>Estonian street names can end with tee or tn on different types of road.\u003C/p>"))],form:null`;

test('shared map notes stay separate even with the same description', () => {
    const clues = parseMap(page);
    assert.deepEqual(clues.map(c => c.title), ['tee', 'tn']);
    assert.equal(clues[0].description, clues[1].description);
    assert.equal(clues[0].images.length, 1);
    assert.equal(clues[0].locationCount, 12);
    assert.throws(() => parseMap(page.replace('note:a', 'note:unknown()')), /Incomplete/);
});

test('same IDs across maps retain both counts and reject conflicting descriptions', () => {
    const clues = parseMap(page);
    const maps = [{ url: 'world', clues }, { url: 'beginner', clues: [{ ...clues[0], locationCount: 8 }] }];
    const combined = combineMaps(maps);
    assert.equal(combined.length, 2);
    assert.deepEqual(combined[0].sources.map(s => s.locationCount), [12, 8]);
    maps[1].clues[0].description = 'Changed clue';
    assert.throws(() => combineMaps(maps), /Conflicting/);
});

test('shortlist stays within country and includes earlier Learnable Meta records', () => {
    const clues = parseMap(page);
    const rows = shortlist(clues, [{ ...clues[0], country: 'Latvia', id: 'foreign' }]);
    assert.deepEqual(rows[0].candidates, []);
    assert.deepEqual(rows[1].candidates.map(c => c.candidate.id), ['lm:1']);
    assert.equal(rows[1].candidates[0].sameText, true);
});

test('review suggestions must cover the batch and refer only to listed candidates', () => {
    const input = [{ clue: { id: 'lm:1' }, candidates: [{ id: 'local' }] }];
    const row = { id: 'lm:1', decision: 'same', match: 'local', reason: 'Shared feature' };
    assert.equal(validate(input, [row])[0].match, 'local');
    assert.throws(() => validate(input, []));
    assert.throws(() => validate(input, [{ ...row, match: 'foreign' }]));
    assert.throws(() => validate(input, [{ ...row, decision: 'distinct' }]));
});

test('a single-country map can omit the country prefix', () => {
    const regional = page.replaceAll('Estonia - ', '');
    const [clue] = parseMap(regional, 'Estonia');
    assert.equal(clue.country, 'Estonia');
    assert.equal(clue.title, 'tee');
});

test('Plonk It refresh retains curated example links and independent road clues', () => {
    const { mergeScrapedData } = require('../scraper');
    const chile = require('../data/plonkit_metas.json').find(group => group.country === 'Chile');
    const linked = chile.metas.find(m => m.learnable && m.plonkitId);
    const road = chile.metas.find(m => m.id.startsWith('meta_alm_'));
    const { learnable, ...upstream } = linked;
    const merged = mergeScrapedData([{ ...chile, metas: [linked, road] }], [{ ...chile, metas: [upstream] }]);
    const [updated, retained] = merged.data[0].metas;
    assert.deepEqual(updated.learnable, learnable);
    assert.deepEqual(retained, road);
});

test('public map links retain their comparison labels for manual review', () => {
    const html = page.replace('Estonian street names', String.raw`<a href=\"https://maps.app.goo.gl/example\"><b>Other region</b></a> <a href=\"https://example.org\">source</a>`);
    assert.deepEqual(parseMap(html)[0].mapLinks, [
        { url: 'https://maps.app.goo.gl/example', label: 'Other region' }
    ]);
});

test('known source IDs take priority over a similar title after an edit', () => {
    const [clue] = parseMap(page);
    const known = { id: 'existing', country: clue.country, title: 'Roads', description: 'Old text', learnable: [{ id: '1' }] };
    const [{ candidates }] = shortlist([clue], [{ ...clue, id: 'similar' }, known]);
    assert.equal(candidates[0].candidate.id, 'existing');
    assert.equal(candidates[0].linked, true);
    assert.equal(candidates.length, 2);
});
