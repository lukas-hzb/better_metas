const test = require('node:test');
const assert = require('node:assert/strict');
const { audit, regionLookup } = require('./audit_scopes');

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

test('road tags are independent of road scopes and bounded roads need anchors', () => {
    const base = { country: 'Namibia', tags: ['road'] };
    const cards = [
        { ...base, id: 'markings', scope: 'countrywide' },
        { ...base, id: 'section', scope: 'road', road: 'B1', roadRadiusKm: 10 }
    ];
    const result = audit(cards);
    assert.deepEqual(result.roadTags, { countrywide: 1, road: 1 });
    assert.match(result.errors[0], /section/);
    const point = { lat: -28, lng: 18, metas: ['section'] };
    assert.deepEqual(audit(cards, { point }).errors, []);
    cards[1].roadRadiusKm = -1;
    assert.equal(audit(cards, { point }).errors.length, 1);
});

test('village, hamlet and suburb names are not imported as road names', () => {
    const { formatLocation } = require('./extract_guide_locations');
    const address = { village: 'Town', hamlet: 'Hamlet', suburb: 'District' };
    const read = () => formatLocation({ country: 'Test' }, { lat: 1, lng: 2 }, { address });
    assert.equal(read().road, null);
    assert.equal(read().city, 'Town');
    address.road = 'B1; B2';
    assert.deepEqual(read().road, ['B1', 'B2']);
});

test('curated subregions need explicit pairs and the review list never changes a scope', () => {
    const base = { country:'France', scope:'region', title:'Department signs' };
    const result = audit([
        { ...base, id:'valid', subregions:[{region:'Nouvelle-Aquitaine',name:'Landes'}] },
        { ...base, id:'invalid', subregions:[{name:'Gironde'}] },
        { ...base, id:'review', region:'Bretagne' }
    ]);
    assert.deepEqual(result.errors, ['invalid: invalid subregions']);
    assert.deepEqual(result.missing, []);
    assert.deepEqual(result.review.map(m => m.id), ['review']);
});
