const test = require('node:test');
const assert = require('node:assert/strict');
const { audit, regionLookup } = require('./audit_scopes');
const { determineScope } = require('./enrich_scopes');

test('audit distinguishes exact links, coordinates and named geographic anchors', () => {
    const cards = [
        { id: 'exact', scope: 'unique', lat: 10, lng: 10 },
        { id: 'linked', scope: 'unique' },
        { id: 'area', scope: 'region', region: ['A', 'B'] },
        { id: 'radius', scope: '1km' },
        { id: 'street', scope: 'road' }
    ].map(m => ({ ...m, country: 'Test' }));
    const result = audit(cards, { pano: ['linked'] }, {
        pano: { metas: ['radius', 'street'], lat: 0, lng: 0 }, bad: ['missing']
    });
    assert.deepEqual(result.errors, ['bad: unknown meta missing']);
    assert.deepEqual(result.missing.map(m => m.id), ['exact', 'street']);
    assert.equal(determineScope('', 'Unique to Wisconsin', '', 'Step 2'), 'region');
});

test('region lookup excludes holes, other countries and uncertain borders', () => {
    const square = (a, b) => [[a,a], [a,b], [b,b], [b,a], [a,a]];
    const lookup = regionLookup({ features: [{
        properties: { iso_a2: 'AA', name_en: 'North' },
        geometry: { type: 'MultiPolygon', coordinates: [[square(0, 5), square(1, 2)], [square(5, 9)]] }
    }] });
    const check = (v, code = 'AA') => lookup(code, { lat: v, lng: v });
    assert.equal(check(3), 'North');
    assert.equal(check(6), 'North');
    assert.equal(check(3, 'BB'), null);
    assert.equal(check(1.5), null);
    assert.equal(check(5.001), null);
});
