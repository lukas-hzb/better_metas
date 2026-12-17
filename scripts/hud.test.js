const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');

// Exercise the userscript without starting Google Maps hooks or network requests.
const source = fs.readFileSync(require.resolve('../geoguessr-meta.user.js'), 'utf8');
function loadHud() {
    const context = {
        document: { querySelectorAll: () => [] },
        window: { innerWidth: 1200, innerHeight: 800, location: { href: 'https://www.geoguessr.com/' } },
        localStorage: { getItem: () => null },
        Date: { now: () => 10000 },
        URL
    };
    vm.runInNewContext(source.replace('    init();', `
        window.predict = (metas, location, locations = {}) => {
            systemLocationMap = locations;
            metasData = metas;
            currentLocationData = location;
            rebuildMetaIndexes();
            return evaluateProximityMetas();
        };
        Object.assign(window, { matchesMetaSearch, startObserver, addStyles, mountUiNode, installHooks, isRoundResult, renderMetaImage, clueImages, clueDescription, renderClueMedia, stepClueImage, LEARNABLE_MAPS, retryOriginalImage, startHudImageLoading, resetHudImageLoading });
    `), context);
    return context;
}

test('fixed result after a hidden match is detected until the grace period expires', () => {
    const { document, window, Date } = loadHud();
    const overlay = {
        offsetParent: null,
        getBoundingClientRect: () => ({ top: 0, left: 0, width: 1200, height: 800, bottom: 800, right: 1200 })
    };
    document.querySelectorAll = selector => {
        assert.match(selector, /\[data-qa="round-result"\]/);
        assert.match(selector, /\[data-qa="standard-round-result"\]/);
        return [{ checkVisibility: () => false }, overlay];
    };
    assert.equal(window.isRoundResult(), true);
    document.querySelectorAll = () => [];
    assert.equal(window.isRoundResult(), true);
    Date.now = () => 10501;
    assert.equal(window.isRoundResult(), false);
});

test('all Plonk It images have a single resize path and an original fallback', () => {
    const { window } = loadHud();
    for (const { metas } of require('../data/plonkit_metas.json')) {
        for (const { imageUrl } of metas) {
            if (!imageUrl?.startsWith('https://www.plonkit.net/images/')) continue;
            const original = imageUrl.replace(/\/resize\/\d+\/\d+\//, '/');
            for (const deferred of [false, true]) {
                const html = window.renderMetaImage(imageUrl, deferred);
                const attr = deferred ? 'data-gg-src' : 'src';
                const src = html.match(new RegExp(` ${attr}="([^"]+)"`))[1];
                assert.match(src, /\/images\/resize\/\d+\/80\//);
                assert.equal(src.replace(/\/resize\/\d+\/\d+\//, '/'), original);
                assert.ok(html.includes(`data-gg-original="${original}"`), imageUrl);
            }
        }
    }
});

test('image fallback runs once and leaves other hosts untouched', () => {
    const { window } = loadHud();
    const target = { dataset: { ggOriginal: 'original.png' }, matches: () => !!target.dataset.ggOriginal };
    let attempts = 0;
    const event = { target, stopPropagation: () => attempts++ };
    window.retryOriginalImage(event);
    window.retryOriginalImage(event);
    assert.equal(target.src, 'original.png');
    assert.equal(attempts, 1);
    assert.doesNotMatch(window.renderMetaImage('https://example.org/images/a.png'), /resize|gg-original/);
});

test('a stale image observer cannot disconnect the next round', () => {
    const context = loadHud();
    const observers = [];
    context.IntersectionObserver = class {
        constructor(callback) { this.callback = callback; observers.push(this); }
        observe(target) { this.target = target; }
        unobserve() {}
        disconnect() { this.disconnected = true; }
        notify() { this.callback([{ target: this.target, isIntersecting: true }], this); }
    };
    const container = { querySelectorAll: () => [{ dataset: { ggSrc: 'example.png' } }] };
    context.window.startHudImageLoading(container);
    context.window.resetHudImageLoading();
    context.window.startHudImageLoading(container);
    observers[0].notify();
    assert.ok(!observers[1].disconnected);
    observers[1].notify();
    assert.equal(observers[1].target.src, 'example.png');
});

test('clue galleries defer a single image and retain every distinct example', () => {
    const { window } = loadHud();
    const seen = new Set();
    const linked = new Set(Object.values(require('../data/plonkit_locations.json')).flatMap(location => location.metas));
    for (const meta of require('../data/plonkit_metas.json').flatMap(group => group.metas)) {
        if (!meta.learnable) continue;
        const html = window.renderClueMedia(meta);
        const slides = window.clueImages(meta);
        assert.doesNotMatch(html, /<details|<summary|Source & images|learnablemeta.com\/maps/);
        assert.equal((html.match(/<img /g) || []).length, 1, meta.id);
        assert.equal(html.includes('gg-clue-nav'), slides.length > 1, meta.id);
        const images = new Set([meta.imageUrl]);
        for (const example of meta.learnable) {
            assert.ok(!seen.has(example.id), example.id);
            seen.add(example.id);
            assert.ok(window.LEARNABLE_MAPS.has(example.mapId));
            if (example.primaryMatch != null) assert.ok(example.images[example.primaryMatch]);
            for (const url of example.images) {
                assert.match(url, /^https:\/\/learnablemeta\.com\/images\//);
                images.add(url);
            }
        }
        assert.equal((html.match(/data-gg-src=/g) || []).length, 1);
        assert.doesNotMatch(html, /<img src=/);
        const available = new Set(slides.flatMap(s => [s.url, s.alternate]).filter(Boolean));
        for (const url of images) if (url) assert.ok(available.has(new URL(url).href) || available.has(url), meta.id);
        if (meta.id.startsWith('meta_alm_')) {
            if (['road', 'city', 'region'].includes(meta.scope)) assert.ok(meta[meta.scope], meta.id);
            else if (meta.scope !== 'countrywide') {
                assert.match(meta.scope, /^(10|100)km$/);
                assert.ok(linked.has(meta.id), meta.id);
            }
        }
    }
    assert.ok(seen.size > 0);
});

test('Learnable Meta labels are escaped and unknown maps are omitted', () => {
    const { window } = loadHud();
    const item = { mapId: '683b693d2f73cb18916106b7', images: ['https://learnablemeta.com/images/test.avif', 'https://example.org/a'], title: '<script>', detail: '<b>' };
    const html = window.renderClueMedia({ id: 'example', imageUrl: 'https://test.com/a', learnable: [item] }, 1);
    assert.match(html, /&lt;script&gt;/);
    assert.doesNotMatch(html, /example.org|<b>/);
    assert.equal(window.renderClueMedia({ learnable: [{ ...item, mapId: 'unknown' }] }), '');
});

test('Chilean road examples require the complete route and the right country', () => {
    const { window } = loadHud();
    const roads = require('../data/plonkit_metas.json').flatMap(c => c.metas).filter(m => m.id.startsWith('meta_alm_') && m.scope === 'road');
    const predict = (road, country = 'Chile') => window.predict(roads, { lat: -23, lng: -70, road, country });
    assert.equal(predict('Ruta B-440')[0]?.road, 'B-440');
    assert.equal(predict('440').length, 0);
    assert.equal(predict('B-4400').length, 0);
    assert.equal(predict('B-440', 'Argentina').length, 0);
});

test('Japanese insulator comparison links trigger separate regional cards', () => {
    const { window } = loadHud();
    const ids = ['meta_alm_360', 'meta_alm_613259'];
    const metas = require('../data/plonkit_metas.json').flatMap(c => c.metas).filter(m => ids.includes(m.id));
    const locations = require('../data/plonkit_locations.json');
    for (const [i, location] of [{ lat: 36.068, lng: 140.179 }, { lat: 32.968, lng: 130.778 }].entries()) {
        const matches = window.predict(metas, { ...location, country: 'Japan' }, locations);
        assert.deepEqual(Array.from(matches, m => m.id), [ids[i]]);
    }
});

test('regional ALM cards handle accented names and stay within their country', () => {
    const { window } = loadHud();
    const metas = require('../data/plonkit_metas.json').flatMap(c => c.metas)
        .filter(m => m.id.startsWith('meta_alm_') && m.scope === 'region');
    const predict = (country, region) => window.predict(metas, { lat: 46, lng: -72, country, region });
    assert.equal(predict('Canada', 'Québec')[0]?.region, 'Quebec');
    assert.equal(predict('Canada', 'Ontario').length, 0);
    assert.equal(predict('France', 'Quebec').length, 0);
});

test('in-tab game navigation restores detached UI and clears the previous dismissal', () => {
    const context = loadHud();
    const { document, window } = context;
    const handlers = {};
    const timers = new Map();
    const nodes = [];
    const appendChild = node => { nodes.push(node); node.isConnected = true; };
    const subscribe = (name, fn) => { handlers[name] = fn; };
    const hud = { id: 'gg-meta-hud', classList: {
        toggle: (_, value) => { hud.visible = value; },
        remove: () => { hud.visible = false; }
    } };
    Object.assign(context, {
        setInterval: (fn, delay) => timers.set(delay, fn),
        setTimeout: () => {}
    });
    Object.assign(document, {
        head: { appendChild },
        body: { appendChild, classList: { toggle() {} } },
        createElement: tag => ({ tag }),
        getElementById: id => nodes.find(node => node.id === id),
        addEventListener: subscribe
    });
    window.addEventListener = subscribe;
    window.location.pathname = '/maps/example';
    window.addStyles();
    window.mountUiNode(hud);
    window.mountUiNode({ id: 'gg-settings-modal' });
    window.startObserver();
    const poll = timers.get(200);
    poll();
    assert.equal(hud.visible, false);

    window.location.pathname = '/game/first';
    const result = { getBoundingClientRect: () => ({ top: 0, left: 0, width: 100, height: 100, bottom: 100, right: 100 }) };
    document.querySelectorAll = () => [result];
    poll();
    assert.equal(hud.visible, true);
    handlers.keydown({ code: 'Space' });
    poll();
    assert.equal(hud.visible, false);

    document.hidden = true;
    const original = nodes.splice(0);
    for (const node of original) node.isConnected = false;
    window.location.pathname = '/game/second';
    poll();
    assert.equal(nodes.length, 0);
    document.hidden = false;
    handlers.visibilitychange();
    assert.equal(hud.visible, true);
    handlers.pageshow();
    poll();
    assert.deepEqual(nodes, original);
    assert.equal(document.getElementById('gg-meta-hud'), hud);

    document.querySelectorAll = () => [];
    window.location.pathname = '/maps/another';
    poll();
    assert.equal(hud.visible, false);
});

test('a replaced Street View constructor is hooked once per replacement', () => {
    const { window } = loadHud();
    window.google = { maps: {} };
    assert.equal(window.installHooks(), false);
    for (const original of [class First {}, class Second {}]) {
        window.google.maps.StreetViewPanorama = original;
        assert.equal(window.installHooks(), true);
        const hooked = window.google.maps.StreetViewPanorama;
        assert.notEqual(hooked, original);
        assert.equal(hooked.prototype, original.prototype);
        assert.equal(window.installHooks(), true);
        assert.equal(window.google.maps.StreetViewPanorama, hooked);
    }
});

test('Oman truck details stay at their panorama or within one kilometer', () => {
    const { window } = loadHud();
    const metas = require('../data/plonkit_metas.json').flatMap(c => c.metas)
        .filter(m => m.id.startsWith('meta_oman_local_') && !['meta_oman_local_qszul', 'meta_oman_local_048vk'].includes(m.id));
    const locations = Object.entries(require('../data/plonkit_locations.json'));
    assert.equal(metas.filter(m => m.scope === 'unique').length, 9);
    assert.equal(metas.filter(m => m.scope === '1km').length, 13);
    for (const meta of metas) {
        const links = locations.filter(([, row]) => row.metas?.includes(meta.id));
        assert.equal(links.length, 1, meta.title);
        const point = links[0][1];
        const predict = (offset, country = 'Oman') => window.predict([meta], {
            country, lat: point.lat + offset, lng: point.lng
        }, Object.fromEntries(links)).length;
        assert.equal(predict(0), meta.scope === 'unique' ? 0 : 1, meta.title);
        assert.equal(predict(0.005), meta.scope === 'unique' ? 0 : 1, meta.title);
        assert.equal(predict(0.011), 0, meta.title);
        assert.equal(predict(0, 'Yemen'), 0, meta.title);
    }
});

test('pedestrian signs are searchable and explicit city aliases override example addresses', () => {
    const { window } = loadHud();
    const cards = require('../data/plonkit_metas.json').flatMap(c => c.metas).filter(m => m.crossing);
    assert.equal(cards.filter(m => m.learnable?.some(x => x.mapId === '67655173ff4ef64687b7ac08')).length, 30);
    window.predict(cards, { lat: 0, lng: 0 });
    for (const card of cards) assert.ok(window.matchesMetaSearch(card, ['zebrastreifen']), card.title);
    const card = cards.find(m => m.id === 'meta_alm_171149');
    const point = { lat: 51, lng: 71, country: 'Kazakhstan', city: 'Astana' };
    const predict = city => window.predict([card], { ...point, city }, { example: { ...point, metas: [card.id] } });
    assert.equal(predict('Rudny').length, 1);
    assert.equal(predict('Костанай').length, 1);
    assert.equal(predict('Astana').length, 0);
});

test('region names retain directional words and route codes retain the full number', () => {
    const { window } = loadHud();
    const point = { lat: 38, lng: -80, country: 'United States', region: 'West Virginia', road: 'Route BR 174' };
    const cards = [
        { id: 'east', scope: 'region', region: 'Virginia' },
        { id: 'west', scope: 'region', region: 'West Virginia' },
        { id: 'short', scope: 'road', road: 'BR-17' },
        { id: 'full', scope: 'road', road: 'BR-174' }
    ].map(m => ({ ...m, country: point.country }));
    assert.deepEqual(Array.from(window.predict(cards, point), m => m.id), ['west', 'full']);
});

test('a Hawaii guide cannot leak into other US states through the geocoder country', () => {
    const { window } = loadHud();
    const cards = [{ id: 'a', scope: 'countrywide', country: 'Hawaii' },
        { id: 'b', scope: 'road', country: 'Hawaii' }];
    const point = { lat: 21, lng: -157, road: 'Main Street', country: 'United States' };
    const locations = { island: { ...point, country: 'Hawaii', nominatimCountry: 'United States', metas: ['b'] } };
    const predict = region => window.predict(cards, { ...point, region }, locations);
    assert.equal(predict('Hawaii').length, 2);
    assert.equal(predict('California').length, 0);
});

test('road sections require a matching road near a linked point, even when names are explicit', () => {
    const { window } = loadHud();
    const cards = require('../data/plonkit_metas.json').flatMap(g => g.metas).filter(m => m.roadRadiusKm);
    const locations = Object.entries(require('../data/plonkit_locations.json'));
    assert.ok(cards.length > 0);
    for (const card of cards) {
        const links = locations.filter(([, loc]) => loc.metas?.includes(card.id));
        assert.ok(links.length, card.title);
        const point = links[0][1];
        const predict = (road, lat = point.lat, country = card.country) =>
            window.predict([card], { country, lat, lng: point.lng, road }, Object.fromEntries(links)).length;
        for (const name of [card.road].flat()) {
            assert.equal(predict('Other Street; ' + name), 1, card.title);
            assert.equal(predict(name, point.lat + 10), 0, card.title);
            assert.equal(predict(name, point.lat, 'Poland'), 0, card.title);
        }
        assert.equal(predict('Other Street'), 0, card.title);
        assert.equal(predict(null), 0, card.title);
    }
});

test('different portions of the Namibian B1 do not trigger together', () => {
    const { window } = loadHud();
    const cards = require('../data/plonkit_metas.json').flatMap(g => g.metas)
        .filter(m => m.country === 'Namibia' && m.road === 'B1');
    const locations = require('../data/plonkit_locations.json');
    assert.ok(cards.length > 1);
    for (const card of cards) {
        const point = Object.values(locations).find(loc => loc.metas?.includes(card.id));
        const hits = window.predict(cards, { ...point, road: 'B 1' }, locations);
        assert.deepEqual(Array.from(hits, m => m.id), [card.id]);
    }
});

test('county-level UK bus signs match either geocoder without matching all of England', () => {
    const { window } = loadHud();
    const cards = require('../data/plonkit_metas.json').flatMap(g => g.metas)
        .filter(m => m.country === 'United Kingdom' && m.title === 'Cornwall Bus Stops');
    assert.equal(cards.length, 1);
    const predict = extra => window.predict(cards, {
        country: 'United Kingdom', region: 'England', lat: 50.3, lng: -5, ...extra
    }).length;
    assert.equal(predict({ googleCounty: 'Cornwall' }), 1);
    assert.equal(predict({ nominatimCounty: 'Cornwall' }), 1);
    assert.equal(predict({ googleCounty: 'Devon' }), 0);
    assert.equal(predict({ country: 'Canada', googleCounty: 'Cornwall' }), 0);
});

test('the Santa Cruz RN3 clue stays near its examples and on the correct highway', () => {
    const { window } = loadHud();
    const cards = require('../data/plonkit_metas.json').flatMap(g => g.metas).filter(m => m.id === 'meta_alm_528084');
    const locations = require('../data/plonkit_locations.json');
    const points = Object.values(locations).filter(row => row.metas?.includes('meta_alm_528084'));
    assert.equal(points.length, 5);
    for (const point of points) {
        assert.equal(window.predict(cards, { ...point, road: 'RN-3' }, locations).length, 1);
        assert.equal(window.predict(cards, { ...point, road: 'RN-30' }, locations).length, 0);
    }
});

test('Oaxaca uses the larger matching photo and falls back without a second slide', () => {
    const { window } = loadHud();
    const meta = require('../data/plonkit_metas.json').flatMap(g => g.metas).find(m => m.id === 'meta_mexico_RbcF');
    const html = window.renderClueMedia(meta);
    assert.ok(html.includes('data-gg-src="' + meta.learnable[0].images[0] + '"'));
    assert.match(html, /data-gg-alternate="https:\/\/www.plonkit.net\/images\/resize\/800\/80\//);
    assert.doesNotMatch(html, /button|summary|details/);
    assert.equal(window.clueDescription(meta), meta.description);
});

test('image navigation wraps and keeps variant captions with the right photo', () => {
    const { window } = loadHud();
    const meta = require('../data/plonkit_metas.json').flatMap(g => g.metas).find(m => m.title === 'Pole Plates' && m.country === 'Japan' && m.learnable);
    const images = window.clueImages(meta);
    assert.ok(images.length > 1);
    assert.equal(window.renderClueMedia(meta, -1), window.renderClueMedia(meta, images.length - 1));
    assert.equal(window.renderClueMedia(meta, images.length), window.renderClueMedia(meta));
    assert.ok(window.renderClueMedia(meta, 1).includes(meta.learnable[0].detail));
    assert.ok(!window.renderClueMedia(meta).includes(meta.learnable[0].detail));
});

test('gallery buttons switch only the active image and restore keyboard focus', () => {
    const { window } = loadHud();
    const meta = { id: 'gallery', imageUrl: 'https://test.com/a', scope: 'countrywide', country: 'Japan',
        learnable: [{ mapId: '683b693d2f73cb18916106b7', images: ['https://learnablemeta.com/images/b.avif'] }] };
    window.predict([meta], { country: 'Japan', lat: 35, lng: 140 });
    let focused = false;
    const gallery = { dataset: { metaId: meta.id, index: '0' },
        parentElement: { querySelector: () => ({ focus: () => { focused = true; } }) } };
    const button = { dataset: { step: '1' }, closest: () => gallery };
    window.stepClueImage({ target: { closest: () => button } });
    assert.match(gallery.outerHTML, /<img src="https:\/\/learnablemeta.com\/images\/b.avif"/);
    assert.doesNotMatch(gallery.outerHTML, /test.com\/a/);
    assert.equal(focused, true);
});

test('a single relevant detail appears once in the main description', () => {
    const { window } = loadHud();
    const meta = { description: 'First.', learnable: [{ mapId: '683b693d2f73cb18916106b7', detail: 'Second.' }] };
    meta.description = window.clueDescription(meta);
    assert.equal(meta.description, 'First. Second.');
    assert.equal(window.clueDescription(meta), meta.description);
});
