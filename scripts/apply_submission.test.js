const test = require('node:test');
const assert = require('node:assert/strict');
const {applySubmission, parseSubmission} = require('./apply_submission');
const {validateData} = require('./validate_data');

const panoid = 'a'.repeat(22);
const base = {system:[{id:'card',title:'Title',description:'Clue',country:'France',scope:'region',region:'Bretagne'}],
    users:[],locations:{},links:{[panoid]:['card']}};
const meta = {id:'meta_new',country:'France',title:'Clue',description:'Details',scope:'region',
    region:'Bretagne',subregion:'Finistère',city:'Brest',lat:0,lng:0,subregions:[{region:'Bretagne',name:'Finistère'}]};
const submission = {action:'add_meta',panoid,meta};

test('reviewed submissions preserve zero coordinates, legacy links and explicit pairs', () => {
    const json = '```json\n'+JSON.stringify(submission)+'\n```';
    const result = applySubmission(base,parseSubmission(json));
    assert.deepEqual(result.links[panoid].metas,['card','meta_new']);
    assert.equal(result.links[panoid].lat,0);
    assert.equal(result.links[panoid].city,'Brest');
    assert.equal(result.links[panoid].subregion,'Finistère');
    assert.equal(result.users[0].scope,'region');
    assert.deepEqual(result.users[0].subregions,meta.subregions);
    assert.deepEqual(result.stats,{metas:2,locations:1});
    const legacy = applySubmission(base,{...submission,meta:{...meta,tags:['road']}});
    assert.deepEqual(legacy,result);
    assert.throws(() => parseSubmission(json+json));
    assert.throws(() => applySubmission(result,submission));
    assert.deepEqual(base.links[panoid],['card']);
});

test('reject invalid coordinates, fields, countries, scopes and broken links before writing', () => {
    for (const patch of [{lat:91},{country:'90'},{country:'Unknown Location'},{scope:'bogus'},
        {subregions:[]},{unexpected:true},{imageUrl:'file:///tmp/invalid'}]) {
        assert.throws(() => applySubmission(base,{...submission,meta:{...meta,...patch}}));
    }
    assert.throws(() => applySubmission(base,{...meta,panoid,action:'link_metas',metaIds:['absent']}));
    assert.throws(() => validateData({...base,stats:{locations:2,metas:1}}));
    assert.throws(() => validateData({...base,links:{[panoid]:{metas:['card'],country:'90'}}}));
    assert.throws(() => validateData({...base,links:{[panoid]:['card','card']}}));
});
