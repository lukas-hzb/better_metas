const test = require('node:test');
const assert = require('node:assert/strict');
const { googleAddress, nominatimAddress, resolveAddress, areaKey, fillLocationGaps } = require('../geoguessr-meta.user.js');
const { formatLocation } = require('./extract_guide_locations');

// Representative Google components and the relevant fields from reverse lookups.
// Keep formats separate so a swapped provider field cannot silently pass.
function google(country, code, first, second) {
    return googleAddress([
        {types:['country'], short_name:code, long_name:country},
        {types:['administrative_area_level_1'], long_name:first},
        {types:['administrative_area_level_2'], long_name:second}
    ]);
}

for (const [country,code,first,second,fields,region,subregion] of [
    ['Spain','ES','Galicia','A Coruña',{state:'Galicia',state_district:'A Coruña',county:'Terra de Soneira'},'Galicia','A Coruña'],
    ['Spain','ES','Catalunya','Barcelona',{state:'Catalonia',province:'Barcelona',county:'Garraf'},'Catalonia','Barcelona'],
    ['Spain','ES','Comunidad Valenciana','Valencia',{state:'Valencian Community',province:'Valencia'},'Valencian Community','Valencia'],
    ['Hungary','HU','Szabolcs-Szatmár-Bereg County','Csenger District',
        {state:'Great Plain and North',county:'Szabolcs-Szatmár-Bereg',municipality:'Csenger District'},'North Great Plain','Szabolcs-Szatmár-Bereg'],
    ['Hungary','HU','Hajdú-Bihar','Hajdúszoboszló',{state:'Great Plain and North',county:'Hajdú-Bihar'},'North Great Plain','Hajdú-Bihar'],
    ['Ireland','IE','County Sligo',null,{region:'Sligo Municipal Borough District',county:'County Sligo'},'Sligo',null],
    ['Ireland','IE','Connacht','County Leitrim',{county:'County Leitrim'},'Leitrim',null],
    ['Kenya','KE','Kwale County','Matuga',{state:'Kwale',county:'Matuga'},'Kwale','Matuga'],
    ['Brazil','BR','State of Minas Gerais',null,{state:'Minas Gerais'},'Minas Gerais',null],
    ['France','FR','Nouvelle-Aquitaine','Pyrénées-Atlantiques',
        {state:'Nouvelle-Aquitaine',county:'Pyrénées-Atlantiques',municipality:'Bayonne'},'Nouvelle-Aquitaine','Pyrénées-Atlantiques']
]) {
    test(country+' '+first+' resolves the same levels in each service and the free importer', () => {
        const address = {country, country_code:code.toLowerCase(), ...fields};
        const g = google(country,code,first,second);
        const n = nominatimAddress(address);
        const imported = formatLocation({country},{lat:1,lng:1},{address});
        for (const row of [imported,resolveAddress(g,n,1,1),resolveAddress(g,{},1,1),resolveAddress({},n,1,1)]) {
            assert.equal(areaKey(row.region,country,'region'),areaKey(region,country,'region'));
            assert.equal(row.subregion,subregion);
        }
    });
}

test('disagreement blocks saved detail and incompatible addresses never donate a street', () => {
    const saved = {country:'Spain',region:'Galicia',subregion:'Lugo',city:'Lugo',road:'LU-001'};
    const g = google('Spain','ES','Galicia','Lugo');
    const n = nominatimAddress({country:'Spain',state:'Galicia',province:'Pontevedra'});
    const result = resolveAddress(g,n,42,-8,saved);
    assert.deepEqual([result.region,result.subregion,result.city,result.road],['Galicia',null,null,null]);
    assert.equal(resolveAddress({...g,city:'Another city'}, {},42,-8,saved).road,null);
    for (const field of ['country','region','subregion','city']) {
        const target = {...saved,[field]:'Elsewhere',road:null};
        assert.equal(fillLocationGaps(target,saved),false);
        assert.equal(target.road,null);
    }
});

test('legacy province and current community must agree on both levels', () => {
    const target = {country:'Spain',region:'A Coruña'};
    assert.equal(fillLocationGaps(target,{country:'Spain',region:'Galicia',subregion:'Pontevedra',city:'Vigo'}),false);
    assert.equal(target.city,undefined);
    assert.equal(fillLocationGaps(target,{country:'Spain',region:'Galicia',subregion:'A Coruña',city:'Zas'}),true);
    assert.equal(target.city,'Zas');
});

test('partial saved addresses never settle live conflicts at missing levels', () => {
    const saved = {country:'France',city:'Old city',road:'Old street'};
    const a = {country:'France',region:'Bretagne'};
    const b = {country:'France',region:'Normandie'};
    assert.equal(resolveAddress(a,b,48,-2,saved).city,null);
    assert.equal(resolveAddress({...a,subregion:'Finistère'},{...a,subregion:'Morbihan'},48,-2,saved).road,null);
    assert.equal(resolveAddress({...a,city:'A'},{...a,city:'B'},48,-2,{country:'France',road:'Old street'}).road,null);
});

test('linking and importing cannot turn a legacy province into a verified pair', () => {
    const row = {country:'Spain'};
    assert.equal(fillLocationGaps(row,{country:'Spain',region:'A Coruña'}),true);
    assert.deepEqual(row,{country:'Spain',region:'A Coruña'});
    assert.equal(fillLocationGaps({}, {country:'Spain',region:'Galicia',subregion:'Barcelona'}),false);
});
