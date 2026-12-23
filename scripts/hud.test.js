const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const {system: systemCards, locations: systemLinks} = require('./validate_data').loadData();

// Exercise the userscript without starting Google Maps hooks or network requests.
const source = fs.readFileSync(require.resolve('../geoguessr-meta.user.js'), 'utf8');
function loadHud(storage = {}, setup = '') {
    const context = {
        document: { querySelectorAll: () => [] },
        window: { innerWidth: 1200, innerHeight: 800, location: { href: 'https://www.geoguessr.com/' } },
        localStorage: { getItem: key => storage[key] ?? null },
        Date: { now: () => 10000 },
        URL
    };
    vm.runInNewContext(source.replace('    init();', `
        ${setup}
        window.predict = (metas, location, locations = {}) => {
            systemLocationMap = locations;
            metasData = metas;
            currentLocationData = location;
            rebuildMetaIndexes();
            return evaluateProximityMetas();
        };
        Object.assign(window, { updateVisibility, checkLocation, applyInitialDataSnapshot, saveDataSnapshotCache, getMetaById });
        window.setCurrentPano = id => { currentPanoid = id; };
        Object.assign(window, { matchesMetaSearch, startObserver, addStyles, mountUiNode, installHooks, isRoundResult, syncHudLayout, renderMetaImage, clueDescription, LEARNABLE_MAPS, retryOriginalImage, startHudImageLoading, resetHudImageLoading });
    `), context);
    return context;
}

test('fixed result stops counting as soon as it disappears', () => {
    const { document, window } = loadHud();
    window.location.pathname = '/game/example';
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
    assert.equal(window.isRoundResult(), false);
});

test('Duels hides the HUD before the next paint and rejects stale results on panorama change', () => {
    const { document, window } = loadHud({ gg_duels_hud_enabled: 'true' });
    window.location.pathname = '/multiplayer/duels';
    let notifyChange, countdown = false;
    window.MutationObserver = class {
        constructor(callback) { notifyChange = callback; }
        observe() {}
        disconnect() {}
    };
    const hud = { querySelector: () => ({ hidden: true }), style: {}, classList: { toggle: (_, value) => { hud.visible = value; } } };
    document.body = { classList: { toggle() {} } };
    document.getElementById = () => hud;
    let result = {
        closest() { return this; },
        querySelector: selector => countdown && selector.includes('countdownContainer'),
        getBoundingClientRect: () => ({ top: 0, left: 0, width: 100, height: 100, bottom: 100, right: 100 })
    };
    document.querySelectorAll = () => result.isConnected === false ? [] : [result];
    window.updateVisibility();
    assert.equal(hud.visible, true);
    countdown = true;
    notifyChange();
    assert.equal(hud.visible, false);
    window.updateVisibility();
    assert.equal(hud.visible, false);
    countdown = false;
    window.updateVisibility();
    assert.equal(hud.visible, false);
    result = { ...result };
    window.updateVisibility();
    assert.equal(hud.visible, true);
    result.isConnected = false;
    notifyChange();
    assert.equal(hud.visible, false);
    result.isConnected = true;
    window.setCurrentPano('old-pano');
    window.updateVisibility();
    assert.equal(hud.visible, true);
    window.checkLocation('new-pano');
    assert.equal(hud.visible, false);
    window.updateVisibility();
    assert.equal(hud.visible, false);
});

test('initial data is available synchronously and a fresh cache wins over bundled resources', () => {
    const ctx = loadHud();
    const { window } = ctx;
    ctx.document.getElementById = () => null;
    const storage = new Map();
    ctx.GM_getValue = key => storage.get(key);
    ctx.GM_setValue = (key, value) => storage.set(key, value);
    assert.equal(window.applyInitialDataSnapshot(), false);
    ctx.GM_getResourceText = key => ({
        plonkitMetas: '[{"metas":[{"id":"bundled"}]}]',
        plonkitLocations: '{}', almMetas: '[{"country":"Test","metas":[{"id":"meta_alm_1"}]}]', almLocations: '{}'
    })[key];
    assert.equal(window.applyInitialDataSnapshot(), true);
    assert.equal(window.getMetaById('bundled').id, 'bundled');
    assert.equal(window.getMetaById('meta_alm_1').id, 'meta_alm_1');
    window.saveDataSnapshotCache({ systemMetas: [{ id: 'fresh' }] });
    assert.equal(window.applyInitialDataSnapshot(), true);
    assert.equal(window.getMetaById('fresh').id, 'fresh');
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
    context.document.getElementById = () => ({ hidden: false });
    context.window.resetHudImageLoading();
    context.window.startHudImageLoading(container);
    observers[0].notify();
    assert.ok(!observers[1].disconnected);
    observers[1].notify();
    assert.equal(observers[1].target.src, 'example.png');
});

test('published metas render one deferred image and keep Learnable Meta source links', () => {
    const { window } = loadHud();
    const seen = new Set();
    const linked = new Set(Object.values(systemLinks).flatMap(location => location.metas));
    const metas = [
        ...systemCards,
        ...require('../data/user_metas.json')
    ];
    for (const meta of metas) {
        assert.match(meta.imageUrl, /^https?:\/\//, meta.id);
        const html = window.renderMetaImage(meta.imageUrl, true);
        assert.match(html, /^<img data-gg-src="[^"]+"[^>]+>$/, meta.id);
        assert.doesNotMatch(html, /data-gg-alternate/);
        for (const example of meta.learnable || []) {
            assert.ok(!seen.has(example.id), example.id);
            seen.add(example.id);
            assert.ok(window.LEARNABLE_MAPS.has(example.mapId));
            assert.ok(!('images' in example || 'primaryMatch' in example || 'preferMatch' in example), meta.id);
        }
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

test('Chilean road examples require the complete route and the right country', () => {
    const { window } = loadHud();
    const roads = systemCards.filter(m => m.id.startsWith('meta_alm_') && m.scope === 'road');
    const predict = (road, country = 'Chile') => window.predict(roads, { lat: -23, lng: -70, road, country });
    assert.equal(predict('Ruta B-440')[0]?.road, 'B-440');
    assert.equal(predict('440').length, 0);
    assert.equal(predict('B-4400').length, 0);
    assert.equal(predict('B-440', 'Argentina').length, 0);
});

test('Japanese insulator comparison links trigger separate regional cards', () => {
    const { window } = loadHud();
    const ids = ['meta_alm_360', 'meta_alm_613259'];
    const metas = systemCards.filter(m => ids.includes(m.id));
    const locations = systemLinks;
    for (const [i, location] of [{ lat: 36.068, lng: 140.179 }, { lat: 32.968, lng: 130.778 }].entries()) {
        const matches = window.predict(metas, { ...location, country: 'Japan' }, locations);
        assert.deepEqual(Array.from(matches, m => m.id), [ids[i]]);
    }
});

test('regional ALM cards handle accented names and stay within their country', () => {
    const { window } = loadHud();
    const metas = systemCards
        .filter(m => m.id.startsWith('meta_alm_') && m.scope === 'region');
    const predict = (country, region) => window.predict(metas, { lat: 46, lng: -72, country, region });
    assert.equal(predict('Canada', 'Québec')[0]?.region, 'Quebec');
    assert.equal(predict('Canada', 'Ontario').length, 0);
    assert.equal(predict('France', 'Quebec').length, 0);
});

test('solo and team Duels require opt-in and a visible result on each game route', () => {
    for (const enabled of [false, true]) {
        const { document, window } = loadHud({ gg_duels_hud_enabled: String(enabled) });
        const hud = { style: {} };
        for (const path of [
            '/multiplayer/duels', '/multiplayer/duels/', '/multiplayer/teams',
            '/multiplayer/unranked-teams', '/duels/example', '/team-duels/example/',
            '/quickplay/duels', '/quickplay/team-duels', '/steam/quickplay/duels',
            '/steam/quickplay/team-duels'
        ]) {
            window.location.pathname = path;
            document.querySelectorAll = () => [];
            assert.equal(window.isRoundResult(), false, path);
            document.querySelectorAll = () => [{ getBoundingClientRect: () =>
                ({ top: 0, left: 0, width: 100, height: 100, bottom: 100, right: 100 }) }];
            assert.equal(window.isRoundResult(), enabled, path);
            window.syncHudLayout(hud);
            assert.equal(hud.style.width, '300px', path);
        }
    }
});

test('layout editor shows the same non-interactive Germany map even without a game map', () => {
    const { document, window } = loadHud({}, 'Object.assign(window, { freezeLayoutFrame, releaseLayoutFrame });');
    const frames = new Set();
    document.body = { children: [], appendChild: frame => frames.add(frame) };
    document.createElement = tag => ({
        tag, style: {}, setAttribute() {},
        attachShadow() { return this.shadow = document.createElement('shadow'); },
        appendChild(child) { this.child = child; },
        replaceChildren(child) { this.child = child; },
        remove() { frames.delete(this); }
    });
    for (const path of ['/game/example', '/duels/example']) {
        window.location.pathname = path;
        window.freezeLayoutFrame();
        assert.equal(frames.size, 1);
        const [frame] = frames;
        const map = frame.shadow.child.child;
        assert.equal(map.tag, 'iframe');
        const url = new URL(map.src);
        assert.equal(url.origin, 'https://www.google.com');
        assert.equal(url.searchParams.get('ll'), '51.1657,10.4515');
        assert.equal(url.searchParams.get('z'), '6');
        assert.equal(map.tabIndex, -1);
        assert.match(map.style.cssText, /pointer-events:none/);
        window.releaseLayoutFrame();
        assert.equal(frames.size, 0);
    }
});

test('Duels opt-in only shows round results and switches layouts independently', () => {
    const { document, window } = loadHud({
        gg_duels_hud_enabled: 'true',
        gg_hud_size: JSON.stringify({ width: 410, height: 500 }),
        gg_duels_hud_layout: JSON.stringify({ width: 280, height: 330, left: 90, top: 120 })
    });
    const hud = { style: {} };
    window.location.pathname = '/duels/example';
    assert.equal(window.isRoundResult(), false);
    document.querySelectorAll = () => [{ getBoundingClientRect: () =>
        ({ top: 0, left: 0, width: 100, height: 100, bottom: 100, right: 100 }) }];
    assert.equal(window.isRoundResult(), true);
    window.syncHudLayout(hud);
    assert.equal(hud.style.width, '280px');
    assert.equal(hud.style.height, '330px');
    assert.match(hud.style.left, /90px/);
    assert.match(hud.style.top, /120px/);
    for (const path of ['/battle-royale/example', '/multiplayer/battle-royale-distance',
        '/duels/example/summary', '/team-duels/example/replay', '/challenge/example']) {
        window.location.pathname = path;
        assert.equal(window.isRoundResult(), false, path);
    }
    window.location.pathname = '/game/example';
    assert.equal(window.isRoundResult(), true);
    window.syncHudLayout(hud);
    assert.equal(hud.style.width, '410px');
    assert.equal(hud.style.height, '500px');
    assert.equal(hud.style.left, '');
    assert.equal(hud.style.top, '');
});

test('in-tab game navigation restores detached UI and clears the previous dismissal', () => {
    const context = loadHud();
    const { document, window } = context;
    const handlers = {};
    const timers = new Map();
    const nodes = [];
    const appendChild = node => { nodes.push(node); node.isConnected = true; };
    const subscribe = (name, fn) => { handlers[name] = fn; };
    const hud = { id: 'gg-meta-hud', querySelector: () => ({ hidden: true }), style: {}, classList: {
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

    // Other modes can keep the same result element mounted across navigation.
    for (const path of ['/duels/abc', '/ranked/abc', '/battle-royale/abc', '/challenge/abc', '/maps/another']) {
        window.location.pathname = path;
        poll();
        assert.equal(hud.visible, false, path);
    }

    window.location.pathname = '/game/second';
    document.querySelectorAll = () => [];
    poll();
    assert.equal(hud.visible, false);
    document.querySelectorAll = () => [result];
    poll();
    assert.equal(hud.visible, true);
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
    const metas = systemCards
        .filter(m => m.id.startsWith('meta_oman_local_') && !['meta_oman_local_qszul', 'meta_oman_local_048vk'].includes(m.id));
    const locations = Object.entries(systemLinks);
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
    const cards = systemCards.filter(m => m.crossing);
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
    const cards = systemCards.filter(m => m.roadRadiusKm);
    const locations = Object.entries(systemLinks);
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
    const cards = systemCards
        .filter(m => m.country === 'Namibia' && m.road === 'B1');
    const locations = systemLinks;
    assert.ok(cards.length > 1);
    for (const card of cards) {
        const point = Object.values(locations).find(loc => loc.metas?.includes(card.id));
        const hits = window.predict(cards, { ...point, road: 'B 1' }, locations);
        assert.deepEqual(Array.from(hits, m => m.id), [card.id]);
    }
});

test('county-level UK bus signs match either geocoder without matching all of England', () => {
    const { window } = loadHud();
    const cards = systemCards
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
    const cards = systemCards.filter(m => m.id === 'meta_alm_528084');
    const locations = systemLinks;
    const points = Object.values(locations).filter(row => row.metas?.includes('meta_alm_528084'));
    assert.equal(points.length, 5);
    for (const point of points) {
        assert.equal(window.predict(cards, { ...point, road: 'RN-3' }, locations).length, 1);
        assert.equal(window.predict(cards, { ...point, road: 'RN-30' }, locations).length, 0);
    }
});

test('Oaxaca retains the larger matching photo as its sole image', () => {
    const { window } = loadHud();
    const meta = systemCards.find(m => m.id === 'meta_mexico_RbcF');
    assert.match(meta.imageUrl, /^https:\/\/learnablemeta\.com\/images\//);
    assert.equal(window.clueDescription(meta), meta.description);
});

test('a single relevant detail appears once in the main description', () => {
    const { window } = loadHud();
    const meta = { description: 'First.', learnable: [{ mapId: '683b693d2f73cb18916106b7', detail: 'Second.' }] };
    meta.description = window.clueDescription(meta);
    assert.equal(meta.description, 'First. Second.');
    assert.equal(window.clueDescription(meta), meta.description);
});

function loadMutationHud(previous = {}) {
    const storage = previous.storage || {
        gg_pending_local_changes: JSON.stringify({ metas: [{ id: 'old' }], locations: { panorama: ['old'] } })
    };
    const context = loadHud(storage, `
        metasData = [{ id: 'old' }, { id: 'target' }];
        rebuildMetaIndexes();
        userMetaIds = new Set(['old']);
        systemMetaIds = new Set(['target']);
        userLocationMap = { panorama: ['old'] };
        systemLocationMap = { another: ['old', 'target'] };
        selectedAdminMetaId = 'old';
        const writeFile = updateGitHubJsonFileIfChanged;
        window.useRemoteFiles = files => {
            updateGitHubJsonFileIfChanged = writeFile;
            withGitHubWriteLock = run => run();
            getGitHubJsonFile = async url => ({ content: files[url.split('/').pop()] });
            putGitHubJsonFile = async (url, token, sha, content, message) => window.write(message, content);
        };
        updateGitHubJsonFileIfChanged = (url, token, normalize, update, message) => window.write(message, update);
        window.select = id => { selectedAdminMetaId = id; };
        window.seedUserMetas = metas => {
            metasData = metas;
            userMetaIds = new Set(metas.map(meta => meta.id));
            systemMetaIds.clear();
            rebuildMetaIndexes();
        };
        window.setRound = (id, country) => {
            currentPanoid = id;
            currentLocationData = { country };
        };
        window.firstId = () => metasData[0].id;
        Object.assign(window, { linkMultipleMetas, unlinkMultipleMetas, generateJSON, saveAdminMeta });
        refreshDisplay = () => { window.renderedPano = currentPanoid; };
        // Exercise commands persisted by versions that still had the bulk delete button.
        window.queueLegacyClear = () => enqueueMutation({ type: 'clear' }, getSettingsTokenValue());
        Object.assign(window, { deleteAdminMeta, showToolConfirm, showMetaTitleActionDialog, restoreMutationQueue, processMutationQueue, renderAdminMetas });
        window.links = () => [userLocationMap.panorama, systemLocationMap.another].map(getLocationMetaIds);
    `);
    const { document, window, localStorage } = context;
    localStorage.removeItem = key => { delete storage[key]; };
    localStorage.setItem = (key, value) => { storage[key] = value; };
    context.requestAnimationFrame = callback => callback();
    context.clearTimeout = handle => { if (handle) clearImmediate(handle); };
    context.setTimeout = (callback, delay) => {
        if (callback.name === 'processMutationQueue') {
            window.batchDelay = delay;
            return setImmediate(callback);
        }
        window.refreshScheduled = true;
    };
    window.getComputedStyle = node => node.style;
    const session = previous.session || {};
    const gm = previous.gm || { gg_gh_token: 'test' };
    context.sessionStorage = {
        getItem: key => session[key] ?? null,
        setItem: (key, value) => { session[key] = value; },
        removeItem: key => { delete session[key]; }
    };
    context.crypto = require('node:crypto');
    context.GM_getValue = (key, fallback) => gm[key] ?? fallback;
    context.GM_setValue = (key, value) => { gm[key] = value; };
    context.GM_deleteValue = key => { delete gm[key]; };
    context.Date = Date;
    const elements = {};
    for (const id of ['meta-title', 'meta-desc', 'meta-image', 'meta-scope',
        'gg-admin-meta-title', 'gg-admin-meta-desc']) {
        elements[id] = { value: id };
    }
    for (const id of ['gg-meta-admin-modal', 'gg-settings-modal', 'gg-dialog-modal', 'gg-modal-backdrop']) {
        const classes = new Set(['gg-visible']);
        elements[id] = {
            style: { display: 'block' },
            classList: {
                add: name => classes.add(name),
                contains: name => classes.has(name),
                remove: (...names) => names.forEach(name => classes.delete(name))
            },
            querySelector: selector => ({
                focus() {},
                addEventListener: (_, listener) => { elements[selector] = listener; }
            })
        };
    }
    document.getElementById = id => elements[id];
    elements['meta-scope'].value = 'region';
    const dialog = elements['gg-dialog-modal'];
    dialog.style.display = 'none';
    const write = Promise.withResolvers();
    window.write = () => write.promise;
    return {
        window, write, dialog, storage, gm, session, elements,
        confirm: () => elements['#gg-dialog-confirm'](),
        cancel: () => elements['#gg-dialog-cancel'](),
        assertGameFree() {
            assert.equal(dialog.style.display, 'none');
            assert.equal(elements['gg-meta-admin-modal'].style.display, 'none');
            assert.equal(elements['gg-settings-modal'].style.display, 'none');
            assert.equal(elements['gg-modal-backdrop'].classList.contains('gg-visible'), false);
        }
    };
}

function reviewHeader() {
    return {
        'gg-review-title': {}, 'gg-review-count': {}, 'gg-review-history': {}, 'gg-review-switch-label': {}
    };
}

test('duplicate review stays open for consecutive merges while GitHub is still syncing', async () => {
    const { window, elements, confirm, cancel, write, dialog } = loadMutationHud();
    let click;
    const list = { scrollTop: 140, addEventListener: (_, listener) => { click = listener; } };
    Object.assign(elements, reviewHeader());
    elements['gg-admin-meta-list'] = list;
    elements['gg-admin-duplicates'] = { getAttribute: () => 'true' };
    window.seedUserMetas(['a', 'b', 'c', 'd'].map((id, i) => ({
        id, title: id, imageUrl: 'https://example.com/image' + Math.floor(i / 2) + '.png'
    })));
    window.renderAdminMetas();
    const press = dataset => click({ target: { closest: () => ({ dataset }) } });
    assert.equal(elements['gg-review-count'].textContent, '2');
    press({ keep: 'a', remove: 'b' });
    cancel();
    await Promise.resolve();
    assert.equal(elements['gg-review-count'].textContent, '2');
    for (const [keep, remove, count] of [['a', 'b', 1], ['c', 'd', 0]]) {
        press({ keep, remove });
        assert.equal(dialog.style.display, 'block');
        confirm();
        await Promise.resolve();
        assert.equal(dialog.style.display, 'none');
        assert.equal(elements['gg-meta-admin-modal'].style.display, 'block');
        assert.ok(elements['gg-modal-backdrop'].classList.contains('gg-visible'));
        assert.equal(list.scrollTop, 140);
        assert.equal(elements['gg-review-count'].textContent, String(count));
        assert.equal(window.getMetaById(remove), undefined);
        assert.ok(window.getMetaById(keep));
    }
    write.resolve();
    await window.processMutationQueue();
    assert.equal(elements['gg-meta-admin-modal'].style.display, 'block');
});

test('reassignment releases the game before GitHub responds and removes stale pending links', async () => {
    const { window, confirm, write, storage, assertGameFree } = loadMutationHud();
    const operation = window.deleteAdminMeta('target');
    confirm();
    await Promise.resolve();
    assertGameFree();
    assert.equal(window.getMetaById('old'), undefined);
    assert.deepEqual(window.links().join('|'), 'target|target');
    assert.doesNotMatch(storage.gg_pending_local_changes, /old/);
    write.resolve();
    await operation;
    assertGameFree();
    assert.ok(window.refreshScheduled);
});

test('failed deletion restores links in the current round and respects another open dialog', async () => {
    const { window, confirm, cancel, write, dialog, assertGameFree } = loadMutationHud();
    const operation = window.deleteAdminMeta();
    confirm();
    await Promise.resolve();
    assertGameFree();
    window.setCurrentPano('new-round');
    const other = window.showToolConfirm('Other action', 'Continue?');
    window.processMutationQueue();
    write.reject(new Error('GitHub <offline>'));
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(window.renderedPano, 'new-round');
    assert.equal(window.getMetaById('old').id, 'old');
    assert.equal(window.links().join('|'), 'old|old,target');
    assert.match(dialog.innerHTML, /Other action/);
    cancel();
    assert.equal(await other, false);
    assert.match(dialog.innerHTML, /Delete Failed/);
    assert.match(dialog.innerHTML, /GitHub &lt;offline&gt;/);
    assert.ok(dialog.classList.contains('gg-context-danger'));
    confirm();
    await operation;
    assertGameFree();
});

test('clearing user data keeps system metas without a success dialog or page reload', async () => {
    const { window, write, storage, assertGameFree } = loadMutationHud();
    const operation = window.queueLegacyClear();
    assertGameFree();
    write.resolve();
    await operation;
    assertGameFree();
    assert.equal(window.getMetaById('old'), undefined);
    assert.equal(window.getMetaById('target').id, 'target');
    assert.equal(storage.gg_pending_local_changes, undefined);
});

test('meta actions share dialog cleanup and keep the parent modal open', async () => {
    const {window, dialog, elements, cancel} = loadMutationHud();
    for (const [button, result] of [['edit','edit'], ['toggle','unlink'], ['cancel',null]]) {
        const action = window.showMetaTitleActionDialog({title:'Sign', action:'unlink', canEdit:true});
        assert.equal(dialog.style.display, 'block');
        if (button === 'cancel') cancel();
        else elements['#gg-dialog-' + button]();
        assert.equal(await action, result);
        assert.equal(dialog.style.display, 'none');
        assert.equal(elements['gg-meta-admin-modal'].classList.contains('gg-modal-background-blurred'), false);
        assert.ok(elements['gg-modal-backdrop'].classList.contains('gg-visible'));
    }
});

test('cancelling deletion preserves the meta and never starts a write', async () => {
    const { window, cancel } = loadMutationHud();
    let writes = 0;
    window.write = () => { writes++; };
    const operation = window.deleteAdminMeta();
    cancel();
    await operation;
    assert.equal(writes, 0);
    assert.equal(window.getMetaById('old').id, 'old');
    assert.equal(window.refreshScheduled, undefined);
});

test('consecutive deletes disappear immediately and batch their location files', async () => {
    const { window, confirm, write, assertGameFree } = loadMutationHud();
    const messages = [];
    window.write = message => {
        messages.push(message);
        return write.promise;
    };
    const first = window.deleteAdminMeta('target');
    confirm();
    await Promise.resolve();
    window.select('target');
    const second = window.deleteAdminMeta();
    confirm();
    await Promise.resolve();
    assertGameFree();
    assert.equal(window.getMetaById('old'), undefined);
    assert.equal(window.getMetaById('target'), undefined);
    assert.equal(messages.length, 0);
    assert.equal(window.batchDelay, 2500);
    assert.equal(window.refreshScheduled, undefined);
    window.processMutationQueue();
    assert.equal(messages.length, 1);
    write.resolve();
    await Promise.all([first, second]);
    assert.deepEqual(messages.map(message => message.split(' via')[0]), [
        'Apply 2 changes to user_locations.json', 'Apply 2 changes to plonkit_locations.json', 'Apply 2 changes to alm_locations.json',
        'Delete meta old', 'Delete ALM examples for target', 'Delete Plonkit meta target'
    ]);
    assert.ok(window.refreshScheduled);
    assertGameFree();
});

test('queued add, edit, link, unlink and clear use the submitted round and order', async () => {
    const { window, write, assertGameFree } = loadMutationHud();
    const messages = [];
    const locations = {};
    window.write = (message, update) => {
        messages.push(message);
        if (message.includes('user_locations.json')) update(locations);
        return write.promise;
    };
    window.setRound('first-round', 'France');
    const add = window.generateJSON();
    const id = window.firstId();
    assert.match(id, /^meta_/);
    window.select(id);
    const edit = window.saveAdminMeta();
    assert.equal(window.getMetaById(id).title, 'gg-admin-meta-title');
    window.setRound('second-round', 'Germany');
    const link = window.linkMultipleMetas([id]);
    const unlink = window.unlinkMultipleMetas([id]);
    const clear = window.queueLegacyClear();
    window.setRound('third-round', 'Spain');
    assert.equal(window.getMetaById(id), undefined);
    assert.equal(messages.length, 0);
    assertGameFree();
    write.resolve();
    await Promise.all([add, edit, link, unlink, clear]);
    assert.deepEqual(messages.map(message => message.split(' ')[0]), [
        'Apply', 'Apply', 'Delete', 'Delete'
    ]);
    assert.equal(locations['first-round'].country, 'France');
    assert.equal(locations['second-round'], undefined);
    assertGameFree();
});

test('failed jobs leave subsequent changes intact and popups do not stall the queue', async () => {
    const { window, write, confirm, dialog, assertGameFree } = loadMutationHud();
    const messages = [];
    window.write = message => {
        messages.push(message);
        if (messages.length === 1) return write.promise;
        if (message.startsWith('Apply ') || message.startsWith('Link ')) throw new Error('Second failed');
    };
    const first = window.deleteAdminMeta();
    confirm();
    await Promise.resolve();
    window.processMutationQueue();
    window.setRound('panorama', 'Italy');
    const second = window.linkMultipleMetas(['target']);
    window.select('target');
    const third = window.deleteAdminMeta();
    confirm();
    await Promise.resolve();
    window.setRound('next-round', 'Austria');
    write.reject(new Error('First failed'));
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(messages.length, 8);
    assert.ok(messages.some(message => message.startsWith('Delete ALM examples for target')));
    assert.equal(window.renderedPano, 'next-round');
    assert.equal(window.getMetaById('old').id, 'old');
    assert.equal(window.getMetaById('target'), undefined);
    assert.equal(window.links().join('|'), 'old|old');
    assert.match(dialog.innerHTML, /First failed/);
    confirm();
    await first;
    assert.match(dialog.innerHTML, /Second failed/);
    confirm();
    await Promise.all([second, third]);
    assertGameFree();
});

test('a failed creation skips dependent links while independent writes continue', async () => {
    const { window, write, confirm, dialog } = loadMutationHud();
    const messages = [];
    window.write = message => {
        messages.push(message);
        if (messages.length === 1) return write.promise;
    };
    window.setRound('first-round', 'France');
    const add = window.generateJSON();
    const id = window.firstId();
    window.setRound('second-round', 'Germany');
    window.processMutationQueue();
    const dependent = window.linkMultipleMetas([id]);
    const independent = window.linkMultipleMetas(['target']);
    write.reject(new Error('Creation failed'));
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(window.getMetaById(id), undefined);
    assert.equal(messages.length, 2);
    assert.match(messages[1], /Link 1 metas to second-round/);
    assert.match(dialog.innerHTML, /Creation failed/);
    confirm();
    await add;
    assert.match(dialog.innerHTML, /Unknown meta IDs/);
    confirm();
    await Promise.all([dependent, independent]);
});

test('reload resumes the interrupted file and later actions in order without storing credentials', async () => {
    const original = loadMutationHud();
    original.gm.gg_gh_token = 'private-test-token';
    let count = 0;
    original.window.write = () => ++count === 1 ? undefined : original.write.promise;
    original.window.deleteAdminMeta('target');
    original.confirm();
    await Promise.resolve();
    original.window.processMutationQueue();
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(count, 2);
    original.window.setRound('next-round', 'Austria');
    original.window.linkMultipleMetas(['target']);
    assert.doesNotMatch(JSON.stringify([original.storage, original.session, Object.entries(original.gm).filter(([key]) => key !== 'gg_gh_token')]), /private-test-token/);

    const resumed = loadMutationHud(original);
    const writes = [];
    resumed.window.write = (message, update) => {
        writes.push(message);
        if (message.startsWith('Link ')) assert.equal(update({})['next-round'].country, 'Austria');
    };
    resumed.window.restoreMutationQueue();
    assert.equal(resumed.window.getMetaById('old'), undefined);
    await new Promise(resolve => setImmediate(resolve));
    assert.deepEqual(writes.map(message => message.split(' via')[0]), [
        'Transfer Plonkit locations for old', 'Transfer ALM locations for old', 'Delete meta old', 'Link 1 metas to next-round'
    ]);
    const again = loadMutationHud(resumed);
    again.window.write = message => writes.push(message);
    again.window.restoreMutationQueue();
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(writes.length, 4);
});

test('reload after a lost response skips already applied changes without duplicate writes', async () => {
    const original = loadMutationHud();
    original.window.deleteAdminMeta();
    original.confirm();
    await Promise.resolve();
    const resumed = loadMutationHud(original);
    resumed.window.useRemoteFiles({
        'user_locations.json': {}, 'plonkit_locations.json': {}, 'alm_locations.json': {}, 'user_metas.json': []
    });
    const puts = [];
    resumed.window.write = message => puts.push(message);
    resumed.window.restoreMutationQueue();
    await new Promise(resolve => setImmediate(resolve));
    assert.deepEqual(puts, []);
    assert.ok(resumed.window.refreshScheduled);
    assert.doesNotMatch(resumed.dialog.innerHTML || '', /Failed/);
});

test('a saved creation and its edit survive reload and wait for a missing token', async () => {
    const original = loadMutationHud();
    original.window.setRound('first-round', 'France');
    original.window.generateJSON();
    const id = original.window.firstId();
    original.window.select(id);
    original.window.saveAdminMeta();
    delete original.gm.gg_gh_token;
    const resumed = loadMutationHud(original);
    const writes = [];
    resumed.window.write = message => writes.push(message);
    resumed.window.restoreMutationQueue();
    assert.equal(resumed.window.getMetaById(id).title, 'gg-admin-meta-title');
    assert.match(resumed.dialog.innerHTML, /Sync Paused/);
    assert.equal(writes.length, 0);
    resumed.confirm();
    resumed.gm.gg_gh_token = 'replacement';
    await resumed.window.processMutationQueue();
    assert.deepEqual(writes.map(message => message.split(' ')[0]), ['Apply', 'Link']);
    assert.ok(writes[1].includes(id));
});

test('a reload during clear skips the completed file and preserves later queued work', async () => {
    const original = loadMutationHud();
    let count = 0;
    original.window.write = () => ++count === 1 ? undefined : original.write.promise;
    original.window.queueLegacyClear();
    await new Promise(resolve => setImmediate(resolve));
    original.window.setRound('next-round', 'Italy');
    original.window.linkMultipleMetas(['target']);
    const resumed = loadMutationHud(original);
    const writes = [];
    resumed.window.write = message => writes.push(message);
    resumed.window.restoreMutationQueue();
    await new Promise(resolve => setImmediate(resolve));
    assert.deepEqual(writes, ['Delete saved BetterMetas user location links', 'Link 1 metas to next-round via BetterMetas']);
});

test('opposing links cancel without any GitHub PUT', async () => {
    const { window } = loadMutationHud();
    window.useRemoteFiles({ 'user_locations.json': {} });
    const puts = [];
    window.write = message => puts.push(message);
    window.setRound('next-round', 'Italy');
    await Promise.all([window.linkMultipleMetas(['target']), window.unlinkMultipleMetas(['target'])]);
    assert.deepEqual(puts, []);
});

test('one file write includes every submitted round and preserves other remote changes', async () => {
    const { window } = loadMutationHud();
    window.useRemoteFiles({ 'user_locations.json': { existing: ['other'] } });
    const puts = [];
    window.write = (_, value) => puts.push(value);
    window.setRound('first-round', 'France');
    const first = window.linkMultipleMetas(['old']);
    window.setRound('second-round', 'Germany');
    const second = window.linkMultipleMetas(['target']);
    await Promise.all([first, second]);
    assert.equal(puts.length, 1);
    assert.equal(puts[0].existing.metas[0], 'other');
    assert.equal(puts[0]['first-round'].country, 'France');
    assert.equal(puts[0]['second-round'].country, 'Germany');
});

test('a shared checkpoint covers both deletes and survives reload mid-batch', async () => {
    const original = loadMutationHud();
    let count = 0;
    original.window.write = () => ++count === 1 ? undefined : original.write.promise;
    original.window.deleteAdminMeta('target');
    original.confirm();
    await Promise.resolve();
    original.window.select('target');
    original.window.deleteAdminMeta();
    original.confirm();
    await Promise.resolve();
    original.window.processMutationQueue();
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(count, 2);
    const resumed = loadMutationHud(original);
    const messages = [];
    let locations;
    resumed.window.write = (message, update) => {
        messages.push(message);
        if (message.includes('plonkit_locations.json')) {
            locations = update({ panorama: ['old', 'target', 'other'] });
        }
    };
    resumed.window.restoreMutationQueue();
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(locations.panorama.metas.join(','), 'other');
    assert.deepEqual(messages.map(message => message.split(' via')[0]), [
        'Apply 2 changes to plonkit_locations.json', 'Apply 2 changes to alm_locations.json', 'Delete meta old', 'Delete ALM examples for target', 'Delete Plonkit meta target'
    ]);
});

test('a token change separates batches even for the same file', async () => {
    const { window, gm } = loadMutationHud();
    const writes = [];
    window.write = message => writes.push(message);
    window.setRound('first-round', 'France');
    const first = window.linkMultipleMetas(['old']);
    gm.gg_gh_token = 'different';
    window.setRound('second-round', 'Germany');
    await Promise.all([first, window.linkMultipleMetas(['target'])]);
    assert.equal(writes.length, 2);
});

test('ten reassignments write each changed file once and keep only the target content', async () => {
    const { window, confirm } = loadMutationHud();
    const target = {
        id: 'target', title: 'Keep', description: 'Original clue', note: 'Original note',
        imageUrl: 'https://example.com/keep.jpg', scope: 'countrywide'
    };
    const sources = Array.from({ length: 10 }, (_, i) => ({
        id: 'source' + i, title: 'Discard ' + i, description: 'Discard clue', note: 'Discard note',
        imageUrl: 'https://example.com/discard.jpg', scope: 'city'
    }));
    const metas = [...sources, target];
    window.seedUserMetas(metas);
    window.useRemoteFiles({
        'user_metas.json': metas,
        'user_locations.json': { panorama: metas.map(meta => meta.id) },
        'alm_locations.json': {}, 'plonkit_locations.json': { another: sources.map(meta => meta.id) }
    });
    const puts = [];
    window.write = (message, content) => puts.push({ message, content });
    const operations = [];
    for (const meta of sources) {
        window.select(meta.id);
        operations.push(window.deleteAdminMeta(target.id));
        confirm();
        await Promise.resolve();
    }
    await Promise.all(operations);
    assert.deepEqual(puts.map(put => put.message.split(' ')[4]), [
        'user_locations.json', 'plonkit_locations.json', 'user_metas.json'
    ]);
    assert.equal(puts[0].content.panorama.metas.join(','), 'target');
    assert.equal(puts[1].content.another.metas.join(','), 'target');
    assert.deepEqual(JSON.parse(JSON.stringify(puts[2].content)), [target]);
    assert.deepEqual(window.getMetaById(target.id), target);
});

test('admin sort and search reuse results until the data changes', () => {
    const ctx = loadHud({}, `
        window.seed = cards => {
            metasData = cards;
            systemMetaIds = new Set(cards.map(m => m.id));
            rebuildMetaIndexes();
        };
        window.list = (mode, term = '') => {
            adminSortMode = mode;
            return filterMetaList(term, {admin:true});
        };
        Object.assign(window, {filterMetaList, applyAdminMetaLocally});
    `);
    ctx.Date = Date;
    const {window} = ctx;
    const card = {id:'a', title:'Zebra', country:'France', scope:'countrywide', addedAt:'2020-05-01'};
    const other = {id:'b', title:'Avenue', country:'France', scope:'unique', addedAt:'2023-02-01'};
    window.seed([card, other]);
    const sorted = window.list('country');
    assert.deepEqual(Array.from(sorted, m => m.id), ['b','a']);
    assert.equal(window.list('scope')[0].id, 'a');
    assert.equal(window.list('newest')[0].id, 'b');
    assert.equal(window.list('country'), sorted);
    assert.equal(window.list('country','plonkit;zebra')[0].id, 'a');
    assert.equal(window.filterMetaList('plonkit').length, 0);
    assert.equal(window.filterMetaList('', {exclude:'a'})[0].id, 'b');
    window.applyAdminMetaLocally({...card, title:'Arches', addedAt:'2024-01-01'});
    assert.equal(window.list('country')[0].id, 'a');
    assert.equal(window.list('newest')[0].id, 'a');
    assert.equal(window.list('country','zebra').length, 0);
    assert.equal(window.list('country','arches').length, 1);
});

test('closing admin releases all list indexes and reopening builds them on demand', () => {
    const {window} = loadHud({}, `
        metasData = [{id:'a', title:'Zebra', country:'France'}];
        rebuildMetaIndexes();
        document.getElementById = () => null;
        window.indexState = () => [sortedAdminMetas.size, !!metaSearchIndex, !!locationIndex];
        Object.assign(window, {filterMetaList, getMetaLocationIndex, hideAdminModal});
    `);
    for (let i = 0; i < 2; i++) {
        assert.equal(window.filterMetaList('', {admin:true}).length, 1);
        assert.deepEqual([...window.indexState()], [1, false, false]);
        assert.equal(window.filterMetaList('zebra', {admin:true}).length, 1);
        window.getMetaLocationIndex();
        assert.deepEqual([...window.indexState()], [1, true, true]);
        window.hideAdminModal();
        assert.deepEqual([...window.indexState()], [0, false, false]);
    }
});

test('one location index covers overlapping sources, link changes, transfers and rollback', () => {
    const ctx = loadHud({}, `
        metasData = ['a','b'].map(id => ({id, imageUrl:'https://example.com/image.jpg'}));
        systemLocationMap = {shared:{metas:['a'], country:'Italy'}, guide:['a']};
        userLocationMap = {shared:{metas:['a','b'], city:'Rome'}};
        rebuildMetaIndexes();
        window.state = () => [
            ...Object.values(getAdminMetaLocationCounts('a')),
            getAdminMetaLinkedLocations('a').length,
            findDuplicatePairs(metasData)[0]?.shared
        ];
        Object.assign(window, {applyLocalLocationLinks, applyLocalLocationUnlinks, applyAdminDeleteLocally,
            createLocalDataSnapshot, restoreLocalDataSnapshot, getAdminMetaLinkedLocations});
    `);
    ctx.localStorage.setItem = ctx.localStorage.removeItem = () => {};
    const {window} = ctx;
    const snapshot = window.createLocalDataSnapshot();
    assert.deepEqual([...window.state()], [1,2,2,2,1]);
    const shared = window.getAdminMetaLinkedLocations('a').find(item => item.panoid === 'shared');
    assert.equal(shared.country, 'Italy');
    assert.equal(shared.city, 'Rome');
    window.applyLocalLocationLinks('extra', ['a','b'], {});
    assert.deepEqual([...window.state()], [2,2,3,3,2]);
    window.applyLocalLocationUnlinks('shared', ['a','b']);
    assert.deepEqual([...window.state()], [1,2,3,3,1]);
    window.applyAdminDeleteLocally('a','b');
    assert.equal(window.getAdminMetaLinkedLocations('a').length, 0);
    assert.equal(window.getAdminMetaLinkedLocations('b').length, 3);
    window.restoreLocalDataSnapshot(snapshot);
    assert.deepEqual([...window.state()], [1,2,2,2,1]);
});

test('duplicate detection compares original image paths and counts distinct panorama links', () => {
    const { window } = loadHud({}, `
        systemLocationMap = { shared: ['a', 'b'], first: ['a'] };
        userLocationMap = { shared: ['b', 'a'], second: ['b'] };
        Object.assign(window, { findDuplicatePairs, duplicateCard });
    `);
    const pairs = window.findDuplicatePairs([
        { id: 'a', title: '<sign>', country: 'Peru', imageUrl: 'https://www.plonkit.net/images/resize/600/80/peru/a.png' },
        { id: 'b', title: 'Sign', country: 'Peru', imageUrl: 'https://www.plonkit.net/images/peru/a.png' },
        { id: 'c', title: 'Sign', country: 'Peru', imageUrl: 'https://example.com/images/peru/a.png' }
    ]);
    assert.equal(pairs.length, 1);
    assert.equal(pairs[0].shared, 1);
    const card = window.duplicateCard(pairs[0], 0);
    assert.match(card, /&lt;sign&gt;/);
    assert.match(card, /data-keep="a" data-remove="b"/);
    assert.match(card, /gg-meta-item-title.*?<img .*?gg-meta-image.*?gg-meta-description/s);
    assert.doesNotMatch(card, /<small>|Peru|2 locations/);
    assert.match(card, />Keep This<\/button>/);
    assert.doesNotMatch(card, />a</);
    assert.doesNotMatch(card, /if kept/);
});

test('LATEST requires two distinct explicit calendar dates and stays in duplicate review', () => {
    const ctx = loadHud({}, 'Object.assign(window, { duplicateCard, renderMetaPreview });');
    ctx.Date = Date;
    const { window } = ctx;
    const cards = (a, b) => {
        const metas = [{ id: 'meta_1700000000000_a', addedAt: a }, { id: 'meta_1800000000000_b', addedAt: b }];
        return metas.map((_, index) => window.duplicateCard({ metas }, index));
    };
    const date = '2026-01-01';
    const older = '2025-12-31';
    const badge = /gg-meta-badge gg-meta-badge-predicted" title="Added 2026-01-01">LATEST</;
    assert.deepEqual(cards(date, older).map(html => badge.test(html)), [true, false]);
    assert.deepEqual(cards(older, date).map(html => badge.test(html)), [false, true]);
    for (const other of [date, undefined, null, '', '2025-02-29', '2025-13-01', '2025-1-2', 'invalid']) {
        assert.doesNotMatch(cards(date, other).join(''), /LATEST/);
    }
    assert.doesNotMatch(cards(undefined, undefined).join(''), /LATEST/);
    assert.doesNotMatch(window.renderMetaPreview({ addedAt: date }, 'Example'), /LATEST/);
});

test('duplicate text suggestions require evidence beyond a repeated title or shared location', () => {
    const { window } = loadHud({}, `
        systemLocationMap = { shared: ['first', 'unrelated'] };
        window.findDuplicatePairs = findDuplicatePairs;
    `);
    const first = { id: 'first', title: 'Mountain Terrain', country: 'Nepal',
        description: 'The left side of this pass has three tall white poles with narrow blue bands near the top.' };
    const pairs = window.findDuplicatePairs([
        first,
        { ...first, id: 'similar', title: 'Blue bands', description: first.description.replace('tall ', '') },
        { ...first, id: 'unrelated', description: 'Two peaks are visible in the distance.' },
        { ...first, id: 'elsewhere', country: 'India' }
    ]);
    assert.equal(pairs.length, 1);
    assert.equal(pairs[0].score, 2);
    assert.equal(pairs[0].metas[1].id, 'similar');
});

test('keep both is local, reversible and expires when the reviewed content changes', () => {
    const storage = {};
    const ctx = loadHud(storage, `
        window.toggleHistory = toggleDuplicateHistory;
        window.review = (metas, container) => {
            metasData = metas;
            rebuildMetaIndexes();
            renderDuplicateReview(container);
        };
    `);
    ctx.localStorage.setItem = (key, value) => { storage[key] = value; };
    ctx.localStorage.removeItem = key => { delete storage[key]; };
    let click;
    const container = { addEventListener: (_, listener) => { click = listener; } };
    const press = dataset => click({ target: { closest: () => ({ dataset }) } });
    const header = reviewHeader();
    ctx.document.getElementById = id => header[id] || (id === 'gg-admin-meta-list' ? container : null);
    const metas = ['a', 'b'].map(id => ({ id, imageUrl: 'https://example.com/road.png', title: id }));
    ctx.window.review(metas, container);
    assert.equal(header['gg-review-count'].textContent, '1');
    assert.equal(header['gg-review-history'].hidden, true);
    assert.deepEqual(storage, {});
    press({ both: container.innerHTML.match(/data-both="(.*?)"/)[1] });
    const saved = JSON.parse(storage.gg_kept_meta_pairs);
    assert.equal(saved.length, 1);
    assert.match(saved[0], /^[a-f0-9]{16}$/);
    ctx.window.review([...metas].reverse(), container);
    assert.equal(header['gg-review-switch-label'].textContent, 'Kept (1)');
    assert.equal(header['gg-review-history'].hidden, false);
    assert.doesNotMatch(container.innerHTML, /data-remove/);
    ctx.window.toggleHistory();
    assert.match(container.innerHTML, /Return to review/);
    press({ both: container.innerHTML.match(/data-both="(.*?)"/)[1] });
    assert.equal(header['gg-review-title'].textContent, 'Manage Duplicates');
    assert.equal(header['gg-review-count'].textContent, '1');
    assert.equal(header['gg-review-history'].hidden, true);
    assert.deepEqual(storage, {});
    press({ both: container.innerHTML.match(/data-both="(.*?)"/)[1] });
    ctx.window.review([{ ...metas[0], description: 'New evidence' }, metas[1]], container);
    assert.equal(header['gg-review-count'].textContent, '1');
    assert.equal(header['gg-review-history'].hidden, true);
    assert.deepEqual(storage, {});
});

test('duplicate review lists all pairs independently of search and acts on the selected pair', () => {
    const storage = {};
    const ctx = loadHud(storage, `
        window.toggleHistory = toggleDuplicateHistory;
        window.review = metas => {
            metasData = metas;
            rebuildMetaIndexes();
            renderAdminMetas('unrelated search');
        };
        deleteAdminMeta = target => { window.transfer = [selectedAdminMetaId, target]; };
    `);
    let click;
    const container = { scrollTop: 0, addEventListener: (_, listener) => { click = listener; } };
    const header = reviewHeader();
    ctx.document.getElementById = id => header[id] || (id === 'gg-admin-meta-list' ? container : { getAttribute: () => 'true' });
    ctx.localStorage.setItem = (key, value) => { storage[key] = value; };
    const metas = ['a', 'b', 'c', 'd', 'e', 'f'].map((id, i) => ({
        id, title: id, imageUrl: 'https://example.com/road' + Math.floor(i / 2) + '.png'
    }));
    ctx.window.review(metas);
    const buttons = [...container.innerHTML.matchAll(/data-both="([^"]+)"/g)];
    assert.equal(buttons.length, 3);
    assert.match(container.innerHTML, /class="gg-btn-primary" data-keep="a".*?class="gg-btn-secondary" data-both="[^"]+">Keep Both<.*?class="gg-btn-primary" data-keep="b"/s);
    assert.doesNotMatch(container.innerHTML, /data-step|Previous|Next|Same original image URL|Similar descriptions/);
    const press = dataset => click({ target: { closest: () => ({ dataset }) } });
    container.scrollTop = 320;
    press({ both: buttons[1][1] });
    assert.equal(container.scrollTop, 320);
    assert.equal(header['gg-review-count'].textContent, '2');
    assert.doesNotMatch(container.innerHTML, /data-keep="[cd]"/);
    assert.match(container.innerHTML, /data-keep="e"/);
    ctx.window.toggleHistory();
    assert.match(container.innerHTML, /data-keep="c" data-remove="d"/);
    press({ keep: 'c', remove: 'd' });
    assert.deepEqual([...ctx.window.transfer], ['d', 'c']);
});

test('older keep-both decisions are compacted without retaining the card contents', () => {
    const rows = [['first', 'Old title', 'Detailed text'], ['second', 'Other title', 'Private note']];
    const storage = { gg_kept_meta_pairs: JSON.stringify([JSON.stringify(rows)]) };
    const ctx = loadHud(storage, 'Object.assign(window, { pairVersion, loadKeptPairs });');
    ctx.localStorage.setItem = (key, value) => { storage[key] = value; };
    const version = ctx.window.pairVersion(rows);
    assert.ok(ctx.window.loadKeptPairs([{ version }]).has(version));
    assert.match(storage.gg_kept_meta_pairs, /^\["[a-f0-9]{16}"\]$/);
});

test('finishing a queue clears its own saved commands and tab identifier only', async () => {
    const { window, gm, session, write } = loadMutationHud();
    gm.other = 'unrelated';
    window.setRound('next-round', 'Italy');
    const operation = window.linkMultipleMetas(['target']);
    assert.ok(session.gg_mutation_tab);
    assert.ok(Object.keys(gm).some(key => key.startsWith('gg_queue_v1:')));
    write.resolve();
    await operation;
    assert.deepEqual(gm, { other: 'unrelated', gg_gh_token: 'test' });
    assert.equal(session.gg_mutation_tab, undefined);
});

test('expired write locks are removed while active locks survive', () => {
    const ctx = loadHud({}, 'window.lock = readGitHubWriteLock;');
    let lock = { owner: 'another tab', expiresAt: 10001 };
    ctx.GM_getValue = () => JSON.stringify(lock);
    ctx.GM_deleteValue = key => { assert.equal(key, 'gg_github_write_lock'); lock = null; };
    ctx.localStorage.removeItem = () => {};
    assert.equal(ctx.window.lock().owner, 'another tab');
    lock.expiresAt = 9999;
    assert.equal(ctx.window.lock(), null);
    assert.equal(lock, null);
});

test('missing duplicate decisions are pruned only with complete data and an idle queue', () => {
    const storage = { gg_kept_meta_pairs: JSON.stringify(['12345678abcdef00']) };
    const ctx = loadHud(storage, `
        window.decisions = (complete, busy) => {
            completeReviewData = complete;
            mutationQueue.length = busy ? 1 : 0;
            return loadKeptPairs([]).size;
        };
    `);
    ctx.localStorage.removeItem = key => { delete storage[key]; };
    assert.equal(ctx.window.decisions(false, false), 1);
    assert.equal(ctx.window.decisions(true, true), 1);
    assert.equal(ctx.window.decisions(true, false), 0);
    assert.deepEqual(storage, {});
});

function loadRevisionHud(gm = { gg_gh_token: 'fixture' }) {
    const ctx = loadHud({}, `
        Object.assign(window, {fetchLocationData, readRevision, storeRevision, updateGitHubJsonFileIfChanged});
        withGitHubWriteLock = operation => operation();
        getGitHubJsonFile = async () => ({content: [], sha: 'file'});
        putGitHubJsonFile = async () => ({commit: {sha: window.written}});
        githubApiRequest = (url, token) => window.api(url, token);
        requestRawText = (url, file) => window.raw(url, file);
        wait = async delay => window.delays.push(delay);
        showMutationError = (title, error) => window.errors.push([title, error.message]);
        syncPanoidForUserAction = () => {};
    `);
    const {window} = ctx;
    ctx.document.getElementById = () => null;
    ctx.localStorage.removeItem = () => {};
    ctx.GM_getValue = (key, fallback) => gm[key] ?? fallback;
    ctx.GM_setValue = (key, value) => { gm[key] = value; };
    ctx.GM_getResourceText = key => key.endsWith('Locations') ? '{}' :
        '[{"country":"Test","metas":[{"id":"bundled"}]}]';
    window.errors = [];
    window.delays = [];
    window.urls = [];
    window.files = {
        'data/plonkit_metas.json': [{country:'Test', metas:[{id:'keep'}]}],
        'data/alm_metas.json': [{country:'Test', metas:[]}],
        'data/user_metas.json': [],
        'data/user_locations.json': {},
        'data/plonkit_locations.json': {pano:{metas:['keep']}},
        'data/alm_locations.json': {}
    };
    window.raw = (url, file) => {
        window.urls.push(url);
        return { status: 200, responseText: JSON.stringify(window.files[file]) };
    };
    return window;
}

test('an expired token only falls back to public reads with the same revision checks', async () => {
    const app = loadRevisionHud();
    const tokens = [];
    app.storeRevision({sha:'a'.repeat(40), pending:['removed']});
    app.api = (url, token) => {
        tokens.push(token);
        if (token) throw Object.assign(new Error('Invalid credentials'), {status:401});
        return url.includes('/compare/') ? {status:'ahead'} : {object:{sha:'b'.repeat(40)}};
    };
    await app.fetchLocationData();
    assert.deepEqual(tokens, ['fixture', '', '']);
    assert.ok(app.getMetaById('keep'));
    assert.equal(app.readRevision().pending.length, 0);
});

test('missing user files cannot silently confirm a deletion', async () => {
    const app = loadRevisionHud();
    const sha = 'a'.repeat(40);
    app.api = () => ({object:{sha}});
    app.storeRevision({sha, pending:['old']});
    const load = app.raw;
    app.raw = (url, file) => file.endsWith('user_metas.json') ? {status:404} : load(url, file);
    await app.fetchLocationData();
    assert.equal(app.errors.length, 1);
    assert.equal(app.readRevision().pending.length, 1);
    assert.equal(app.getMetaById('keep'), undefined);
});

test('a saved commit rejects stale branch heads and pins every file to a verified successor', async () => {
    const app = loadRevisionHud();
    const old = 'a'.repeat(40), written = 'b'.repeat(40), newer = 'c'.repeat(40);
    app.written = written;
    await app.updateGitHubJsonFileIfChanged('file', 'fixture', x => x, () => ['changed'], 'edit');
    assert.equal(app.readRevision().sha, written);
    const heads = [old, newer];
    app.api = url => {
        if (url.includes('/git/ref/')) return {object: {sha: heads.shift()}};
        assert.ok(url.includes('/compare/' + written + '...'));
        return {status: url.includes(newer) ? 'ahead' : 'behind'};
    };
    await app.fetchLocationData();
    assert.deepEqual(app.delays, [2500]);
    assert.equal(new Set(app.urls).size, 6);
    assert.ok(app.urls.every(url => url.includes('/' + newer + '/data/')));
    assert.equal(app.readRevision().sha, newer);
    assert.ok(app.getMetaById('keep'));
    assert.deepEqual(app.errors, []);
});

test('multiple merges survive reload, stale cards and stale links without accepting partial data', async () => {
    const {window, gm, write, confirm} = loadMutationHud();
    const first = window.deleteAdminMeta('target');
    confirm();
    await Promise.resolve();
    window.select('target');
    const second = window.deleteAdminMeta();
    confirm();
    write.resolve();
    await Promise.all([first, second]);

    const app = loadRevisionHud(gm);
    assert.deepEqual(Array.from(app.readRevision().pending), ['old', 'target']);
    assert.equal(app.applyInitialDataSnapshot(), false);
    const sha = 'd'.repeat(40);
    let tries = 0;
    app.api = () => {
        tries++;
        app.files['data/user_metas.json'] = tries === 1 ? [{id:'old'}] : [];
        app.files['data/alm_locations.json'] = tries === 2 ? {pano:{metas:['target']}} : {};
        return {object:{sha}};
    };
    await app.fetchLocationData();
    assert.equal(tries, 3);
    assert.deepEqual(app.delays, [2500, 5000]);
    assert.equal(app.readRevision().pending.length, 0);
    assert.equal(app.getMetaById('old'), undefined);
    const reloaded = loadRevisionHud(gm);
    assert.equal(reloaded.applyInitialDataSnapshot(), true);
    assert.ok(reloaded.getMetaById('keep'));
    assert.equal(reloaded.getMetaById('bundled'), undefined);
});

test('persistent stale responses warn once and manual retry can recover without losing pending checks', async () => {
    const app = loadRevisionHud();
    const sha = 'e'.repeat(40);
    app.api = () => ({object:{sha}});
    await app.fetchLocationData();
    app.storeRevision({sha, pending:['old']});
    app.files['data/plonkit_metas.json'] = [{country:'Test',metas:[{id:'old'}]}];
    await app.fetchLocationData();
    assert.equal(app.errors.length, 1);
    assert.match(app.errors[0][1], /Click the HUD status/);
    assert.equal(app.readRevision().pending.length, 1);
    assert.ok(app.getMetaById('keep'));
    assert.equal(app.getMetaById('old'), undefined);
    app.files['data/plonkit_metas.json'] = [{country:'Test',metas:[{id:'keep'}]}];
    await app.fetchLocationData();
    assert.equal(app.readRevision().pending.length, 0);
    assert.equal(app.errors.length, 1);
});

test('another tab advancing the revision during a download invalidates all six responses', async () => {
    const app = loadRevisionHud();
    const old = 'a'.repeat(40), next = 'b'.repeat(40);
    let head = old;
    app.api = () => ({object:{sha:head}});
    const load = app.raw;
    app.raw = (url, file) => {
        if (head === old) {
            head = next;
            app.storeRevision({sha:next, pending:['deleted']});
        }
        return load(url, file);
    };
    await app.fetchLocationData();
    assert.deepEqual(app.delays, [2500]);
    assert.equal(app.readRevision().sha, next);
    assert.equal(app.urls.length, 12);
    assert.equal(app.readRevision().pending.length, 0);
});

test('data loading retains the API fallback for user files and requires system files', async () => {
    const { window } = loadHud({}, `
        window.load = name => loadDataSource('', DATA_SOURCES[name]);
        fetchGitHubContentJson = async () => {
            window.apiCalls++;
            throw new Error('API unavailable');
        };
        requestRawText = async (url, file) => {
            window.rawFiles.push(file);
            return window.response;
        };
        wait = async () => {};
    `);
    window.apiCalls = 0;
    window.rawFiles = [];
    window.response = { status: 200, responseText: '[{"id":"test"}]' };
    assert.equal((await window.load('userMetas'))[0].id, 'test');
    window.response = { status: 404 };
    assert.equal(Object.keys(await window.load('userLocations')).length, 0);
    await assert.rejects(window.load('systemLocations'), /plonkit_locations.json HTTP 404/);
    assert.equal(window.apiCalls, 2);
    assert.deepEqual(window.rawFiles.slice(0, 3), [
        'data/user_metas.json', 'data/user_locations.json', 'data/plonkit_locations.json'
    ]);
});

test('French department restrictions override every example, including user links', () => {
    const { window } = loadHud();
    const cards = systemCards
        .filter(meta => ['meta_france_zDEN', 'meta_france_Xe70'].includes(meta.id));
    const links = { ...systemLinks, ...require('../data/user_locations.json') };
    const predictions = (subregion, region = 'Nouvelle-Aquitaine', country = 'France') =>
        Array.from(window.predict(cards, { lat: 45, lng: 1, country, region, subregion }, links), m => m.title);
    for (const name of ['Gironde', 'Landes']) assert.deepEqual(predictions(name), ['Landes Pine Forests']);
    assert.deepEqual(predictions('Pyrenees Atlantiques'), ['Grey-Green Signbacks']);
    assert.deepEqual(predictions('Côtes-d’Armor', 'Brittany'), ['Grey-Green Signbacks']);
    for (const name of ['Haute-Vienne', 'Creuse', undefined]) assert.deepEqual(predictions(name), []);
    assert.deepEqual(predictions('Gironde', 'Bretagne'), []);
    assert.deepEqual(predictions('Gironde', 'Nouvelle-Aquitaine', 'Canada'), []);
    assert.deepEqual(predictions('Ille-et-Vilaine', 'Bretagne'), []);
});

test('both address services support every named scope without treating a county as a city', () => {
    const { window } = loadHud({}, 'Object.assign(window, {googleAddress, nominatimAddress, resolveAddress});');
    const google = window.googleAddress([
        ['country', 'United States'], ['administrative_area_level_1', 'Oregon'],
        ['administrative_area_level_2', 'Washington County'], ['locality', 'Hillsboro'], ['route', 'US 26']
    ].map(([type, long_name]) => ({ types: [type], long_name })));
    const nom = window.nominatimAddress({ country: 'United States of America', state: 'Oregon',
        county: 'Washington County', town: 'Hillsboro', road: 'US-26' });
    const cards = ['countrywide','region','city','road','1km','unique'].map(scope => ({
        id: scope, scope, country: 'USA', region: 'Oregon', city: 'Hillsboro', road: 'US 26', lat: 45, lng: -123
    }));
    cards.push({ id: 'county', country: 'USA', scope: 'region',
        subregions: [{ region: 'Oregon', name: 'Washington County' }] });
    for (const [g,n] of [[google,nom],[google,{}],[{},nom]]) {
        const address = window.resolveAddress(g,n,45,-123);
        assert.deepEqual(Array.from(window.predict(cards, { ...address, lat:45, lng:-123 }), m => m.id),
            ['countrywide','region','city','road','1km','county']);
    }
    assert.equal(window.googleAddress([{ types:['administrative_area_level_2'], long_name:'Gironde' }]).city, undefined);
    assert.deepEqual(Array.from(window.resolveAddress(google, {...nom,road:['US-26','US-60']},45,-123).road), ['US-26']);
    const conflict = window.resolveAddress(google, { ...nom, subregion:'Benton County', road:'US 60' },45,-123);
    assert.equal(conflict.subregion, null);
    assert.equal(conflict.region, 'Oregon');
    assert.equal(conflict.road, null);
    const border = window.resolveAddress(google, { country:'Canada' },45,-123);
    assert.equal(window.predict(cards, {lat:45, lng:-123, ...border}).length, 0);
});

test('stored panorama fills missing levels without overwriting conflicting live details', () => {
    const { window } = loadHud({}, 'Object.assign(window, {resolveAddress, mergeLocationEntries, addMetaIdsToLocationMap});');
    const saved = { country:'France', region:'Nouvelle-Aquitaine', subregion:'Gironde', city:'Lugos', metas:['old'] };
    const legacy = { here:['old'] };
    window.addMetaIdsToLocationMap(legacy, 'here', ['new'], saved);
    assert.deepEqual(Array.from(legacy.here.metas), ['old','new']);
    assert.equal(legacy.here.subregion, 'Gironde');
    const merged = window.mergeLocationEntries(saved, { metas:['new'], region:null });
    assert.equal(window.resolveAddress({}, {}, 44,-1, merged).subregion, 'Gironde');
    assert.equal(window.resolveAddress({country:'France'}, {city:'Bordeaux'},44,-1,merged).city, 'Bordeaux');
    assert.equal(window.resolveAddress({country:'France',region:'Bretagne'}, {},44,-1,merged).subregion, null);
    assert.equal(window.resolveAddress({country:'Belgium'}, {},44,-1,merged).region, null);
    const cards = [{ id:'old', country:'France', scope:'region' }];
    assert.equal(window.predict(cards, {lat:44,lng:-1,...saved},legacy).length, 1);
    assert.equal(window.predict(cards, {lat:44,lng:-1,country:'France'},legacy).length, 0);
});

test('filters migrate once and refined scopes round-trip through the editor and storage', () => {
    const load = storage => loadHud(storage, 'Object.assign(window,{activeScopes,displayScope,applyScopeSelection,normalizeMetaList});');
    const { window, document } = load({ gg_active_scopes:'["region"]' });
    assert.ok(window.activeScopes.has('subregion'));
    assert.ok(!load({ gg_active_scopes:'["city"]' }).window.activeScopes.has('subregion'));
    assert.ok(!load({ gg_active_scopes:'["region"]', gg_subregion_filter_configured:'true' }).window.activeScopes.has('subregion'));
    const field = { value:'Nouvelle-Aquitaine / Gironde\nBretagne / Finistère' };
    document.getElementById = () => field;
    const meta = {id:'test',country:'France',scope:'region'};
    assert.ok(window.applyScopeSelection(meta,'subregion','field'));
    const [stored] = window.normalizeMetaList(JSON.parse(JSON.stringify([meta])));
    assert.equal(stored.scope, 'region');
    assert.equal(stored.subregions.length, 2);
    assert.equal(window.displayScope(stored),'subregion');
    field.value = 'Gironde';
    assert.equal(window.applyScopeSelection(meta,'subregion','field'),false);
    assert.ok(window.applyScopeSelection(meta,'region','field'));
    assert.ok(!Object.hasOwn(meta,'subregions'));
    assert.equal(window.normalizeMetaList([{ id:'unknown', scope:'invalid' }])[0].scope, 'unique');
});

test('exact links remain visible when the subregion is unknown and suggestions are off', () => {
    const {window} = loadHud({gg_active_scopes:'[]'}, `
        window.run = () => {
            currentPanoid = 'linked';
            systemLocationMap = { linked: ['card'] };
            metasData = [{ id:'card', scope:'region', country:'France', subregions:[{region:'Bretagne',name:'Finistère'}] }];
            rebuildMetaIndexes();
            updateHUD = (exact, predicted) => { window.visible = [exact[0].id, predicted.length]; };
            refreshDisplay();
        };
    `);
    window.run();
    assert.deepEqual(Array.from(window.visible), ['card',0]);
});

test('late geocoder responses cannot replace a newer panorama or depend on completion order', async () => {
    const ctx = loadHud({}, `
        window.lookup = point => {
            currentLocationData = point;
            currentPanoid = point.key;
            return geocodePoint(point);
        };
        refreshDisplay = () => { window.rendered = getCurrentLocationSnapshot(); };
    `);
    const callbacks = [];
    const replies = [];
    ctx.window.google = { maps:{ Geocoder:class {
        geocode(request, callback) { callbacks.push(callback); }
    } } };
    Object.assign(ctx, { AbortController, setTimeout, clearTimeout, fetch() {
        const reply = Promise.withResolvers();
        replies.push(address => reply.resolve({json: async () => ({address})}));
        return reply.promise;
    } });
    let now = 10000;
    ctx.Date = { now: () => now };
    const first = ctx.window.lookup({key:'earlier',lat:40,lng:1});
    now += 1500;
    const second = ctx.window.lookup({key:'current',lat:44,lng:-1});
    replies[1]({country:'France',state:'Nouvelle-Aquitaine',city:'Lugos'});
    callbacks[1]([{address_components:[{types:['administrative_area_level_2'],long_name:'Gironde'}]}],'OK');
    await second;
    assert.equal(ctx.window.rendered.subregion,'Gironde');
    callbacks[0]([], 'ZERO_RESULTS');
    replies[0]({country:'Spain',city:'Madrid'});
    await first;
    assert.equal(ctx.window.rendered.city,'Lugos');
    now += 1500;
    const third = ctx.window.lookup({key:'fallback',lat:40,lng:1});
    callbacks[2]([], 'ZERO_RESULTS');
    replies[2]({country:'Spain',city:'Madrid'});
    await third;
    assert.equal(ctx.window.rendered.city,'Madrid');
});

test('editing a refined card back to Region removes the restriction immediately', () => {
    const {window} = loadHud({}, `
        window.edit = () => {
            const original = {
                id:'test', country:'France', scope:'region', region:'Bretagne',
                subregions:[{region:'Bretagne',name:'Finistère'}]
            };
            metasData = [original];
            const updated = {...original};
            applyScopeSelection(updated,'region');
            applyAdminMetaLocally(updated);
            return displayScope(getMetaById(original.id));
        };
    `);
    assert.equal(window.edit(),'region');
});

test('credentials migrate once to manager storage and never populate page inputs', () => {
    const storage = { gg_gh_token:'legacy' };
    const ctx = loadHud(storage, 'Object.assign(window, {configureTokenStorage, getSettingsTokenValue});');
    const gm = {};
    let menu;
    ctx.localStorage.removeItem = key => delete storage[key];
    assert.equal(ctx.window.getSettingsTokenValue(), '');
    ctx.GM_getValue = (key, fallback) => gm[key] ?? fallback;
    ctx.GM_setValue = (key, value) => { gm[key] = value; };
    ctx.GM_deleteValue = key => delete gm[key];
    ctx.GM_registerMenuCommand = (_, action) => { menu = action; };
    ctx.document.getElementById = () => null;
    ctx.window.configureTokenStorage();
    assert.equal(storage.gg_gh_token, undefined);
    assert.equal(ctx.window.getSettingsTokenValue(), 'legacy');
    ctx.window.prompt = (_, initial) => { assert.equal(initial, ''); return 'new'; };
    menu();
    assert.equal(ctx.window.getSettingsTokenValue(), 'new');
    ctx.window.prompt = () => '';
    menu();
    assert.equal(ctx.window.getSettingsTokenValue(), '');
    assert.doesNotMatch(source, /id="gg-gh-token"/);
});

test('GitHub access opens an empty prompt without requiring the manager menu', () => {
    const ctx = loadHud({}, 'Object.assign(window, {manageGitHubToken, updateTokenStatus});');
    const button = {}, admin = { style: {} }, gm = {};
    ctx.document.getElementById = id => ({ 'gg-manage-token': button, 'gg-meta-admin-btn': admin })[id];
    ctx.window.updateTokenStatus();
    assert.equal(button.disabled, true);
    ctx.GM_getValue = (key, fallback) => gm[key] ?? fallback;
    ctx.GM_setValue = (key, value) => { gm[key] = value; };
    ctx.GM_deleteValue = key => delete gm[key];
    ctx.window.updateTokenStatus();
    assert.equal(button.disabled, false);
    assert.match(button.textContent, /Enter GitHub token/);
    const enter = value => {
        ctx.window.prompt = (message, initial) => {
            assert.equal(initial, '');
            assert.doesNotMatch(message, /fixture/);
            return value;
        };
        ctx.window.manageGitHubToken();
        assert.doesNotMatch(button.textContent, /fixture/);
    };
    enter(' fixture-one ');
    assert.equal(admin.style.display, 'flex');
    assert.match(button.textContent, /Token saved/);
    enter(null);
    assert.equal(gm.gg_gh_token, 'fixture-one');
    enter('fixture-two');
    assert.equal(gm.gg_gh_token, 'fixture-two');
    enter('');
    assert.equal(gm.gg_gh_token, undefined);
    assert.equal(admin.style.display, 'none');
    assert.match(button.textContent, /Enter GitHub token/);
});

test('Nominatim caches coordinates, spaces requests and respects server backoff', async () => {
    const ctx = loadHud({}, 'window.lookup = lookupNominatim;');
    let now = 10000;
    const calls = [], gm = {};
    Object.assign(ctx, {
        GM_getValue: (key, fallback) => gm[key] ?? fallback,
        GM_setValue: (key, value) => { gm[key] = value; },
        setTimeout: (callback, delay) => { now += delay; callback(); },
        Date: { now: () => now },
        fetch: async () => {
            calls.push(now);
            return calls.length === 2 ? {status:429} : {json: async () => ({address:{country:'France',county:'Gironde'}})};
        }
    });
    const read = lat => ctx.window.lookup(lat, -1, new AbortController().signal);
    assert.equal((await read(44)).subregion, 'Gironde');
    assert.equal((await read(44)).subregion, 'Gironde');
    await read(45);
    await read(46);
    assert.deepEqual(calls, [10000,11200]);
    now += 60001;
    await read(46);
    assert.equal(calls.length, 3);
});

test('editing independent ALM cards and shared examples writes the correct source files', () => {
    const {window} = loadHud({}, 'window.plan = planMutation');
    const plan = meta => {
        const files = {};
        window.plan({type:'edit', source:'system', meta}, (url, normalize, update) => {
            files[url.split('/').pop()] = update;
        });
        return files;
    };
    const card = {id:'meta_alm_7', title:'New'};
    const single = plan(card);
    assert.deepEqual(Object.keys(single), ['alm_metas.json']);
    assert.equal(single['alm_metas.json']([{metas:[{id:card.id}]}])[0].metas[0].title, 'New');
    const shared = {id:'guide', title:'Updated', learnable:[{id:'7'}], imageUrl:'https://learnablemeta.com/images/7.jpg'};
    const updates = plan(shared);
    const tree = [{metas:[{id:'guide', imageUrl:'original'}]}];
    const guide = updates['plonkit_metas.json'](tree)[0].metas[0];
    assert.equal(guide.imageUrl, 'original');
    assert.equal(guide.title, 'Updated');
    assert.equal(guide.learnable, undefined);
    const extra = updates['alm_metas.json']([{examples:[{metaId:'guide'}]}]);
    assert.equal(extra[0].examples[0].imageUrl, shared.imageUrl);
});

test('a shared panorama keeps links to both sources without duplicate IDs', () => {
    const {combineSystemLocations} = require('../geoguessr-meta.user.js');
    const merged = combineSystemLocations({p:{metas:['guide'],country:'France',region:'Bretagne'}},
        {p:{metas:['guide','meta_alm_1'],country:'France',city:'Brest'}});
    assert.deepEqual(merged.p.metas, ['guide','meta_alm_1']);
    assert.equal(merged.p.region, 'Bretagne');
    assert.equal(merged.p.city, 'Brest');
});

test('the HUD title opens a versioned credits dialog outside the status line', () => {
    const {window, document} = loadHud({}, 'window.setupAboutDialog = setupAboutDialog');
    const headerVersion = source.match(/@version\s+(\S+)/)[1];
    const hud = source.slice(source.indexOf('function createHUD()'), source.indexOf('mountUiNode(hud);'));
    assert.match(hud, /<button[^>]+id="gg-about-btn"[^>]+aria-haspopup="dialog"/);
    assert.match(hud, /id="gg-about-btn"[^>]*>BetterMetas<\/button>/);
    assert.doesNotMatch(source, /#gg-about-btn:hover/);
    assert.doesNotMatch(hud, /openstreetmap/i);
    const node = () => ({
        handlers: {},
        addEventListener(name, callback, capture) { if (!capture) this.handlers[name] = callback; }
    });
    const trigger = node(), close = node();
    const dialog = {
        ...node(),
        setAttribute(name, value) { this[name] = value; },
        querySelector: () => close,
        showModal() { this.open = true; },
        close() { this.open = false; },
        getBoundingClientRect: () => ({left:10, top:10, right:50, bottom:50})
    };
    document.createElement = tag => { assert.equal(tag, 'dialog'); return dialog; };
    document.body = { appendChild: element => assert.equal(element, dialog) };
    window.setupAboutDialog(trigger);
    assert.ok(dialog.innerHTML.includes('Version ' + headerVersion));
    assert.match(dialog.innerHTML, /id="gg-about-title">BetterMetas<\/h2>/);
    assert.doesNotMatch(dialog.innerHTML, /After each round/);
    assert.match(dialog.innerHTML, /Version [^<]+<\/div>\s*<hr class="gg-modal-divider">\s*<div class="gg-credits"/);
    assert.match(dialog.innerHTML, /<hr class="gg-modal-divider">\s*<button type="button" class="gg-btn-secondary" autofocus>Close<\/button>/);
    assert.match(dialog.innerHTML, /https:\/\/www.openstreetmap.org\/copyright/);
    assert.equal(dialog.innerHTML.match(/rel="noopener noreferrer"/g).length, 5);
    trigger.handlers.click();
    assert.equal(dialog.open, true);
    dialog.handlers.click({target:dialog,clientX:25,clientY:20});
    assert.equal(dialog.open, true);
    close.handlers.click();
    assert.equal(dialog.open, false);
    trigger.handlers.click();
    dialog.handlers.click({target:dialog,clientX:0,clientY:0});
    assert.equal(dialog.open, false);
});

test('the About dialog prefers the installed userscript version', () => {
    const ctx = loadHud({}, 'window.setupAboutDialog = setupAboutDialog');
    ctx.GM_info = {script:{version:'1.2.3-beta'}};
    const dialog = {setAttribute() {}, addEventListener() {}, querySelector: () => dialog};
    ctx.document.createElement = () => dialog;
    ctx.document.body = {appendChild() {}};
    ctx.window.setupAboutDialog(dialog);
    assert.match(dialog.innerHTML, /Version 1\.2\.3-beta/);
});

test('retired categories disappear from search and rendering while scope controls stay available', () => {
    const {window} = loadHud({}, `
        window.check = input => {
            metasData = normalizeSystemMetas([input]);
            rebuildMetaIndexes();
            const [meta] = metasData;
            return {
                meta,
                found: matchesMetaSearch(meta, ['france','cobble']),
                obsolete: matchesMetaSearch(meta, ['plants']),
                row: renderMetaListItem(meta, {showScope:true, actionHtml:''}),
                controls: renderScopePills(['region'], new Set(['region']))
            };
        };
    `);
    const result = window.check({id:'m',country:'France',title:'Cobble',scope:'region',tags:['plants']});
    assert.equal(Object.hasOwn(result.meta, 'tags'), false);
    assert.ok(result.found);
    assert.equal(result.obsolete, false);
    assert.doesNotMatch(result.row, /plants/);
    assert.match(result.row, /gg-scope-static/);
    assert.match(result.controls, /gg-selected/);
    assert.doesNotMatch(source, /meta-tags|tag-presets|value="tags"|gg-tag-pill/);
});

test('old cached decisions carry over only for the exact reviewed content', () => {
    const storage = {};
    const ctx = loadHud(storage, 'Object.assign(window, {pairVersion,reviewFields,loadCachedDataSnapshot,DATA_CACHE_VERSION});');
    const {window} = ctx;
    ctx.localStorage.setItem = (key, value) => {storage[key] = value};
    ctx.localStorage.removeItem = key => {delete storage[key]};
    const cards = ['a','b'].map(id => ({id, title:id, scope:'region', tags:['plants'], imageUrl:'https://example.com/image.jpg'}));
    const previous = window.pairVersion(cards.map(m => [...window.reviewFields(m),m.tags]));
    const current = window.pairVersion(cards.map(window.reviewFields));
    for (const changed of [false,true]) {
        const systemMetas = structuredClone(cards);
        if (changed) systemMetas[0].title = 'Different';
        storage.gg_kept_meta_pairs = JSON.stringify([previous]);
        storage.gg_data_cache = JSON.stringify({version:window.DATA_CACHE_VERSION.replace(/:\d+$/,':7'),systemMetas});
        assert.equal(window.loadCachedDataSnapshot(),null);
        assert.equal(storage.gg_data_cache,undefined);
        assert.deepEqual(JSON.parse(storage.gg_kept_meta_pairs),[changed ? previous : current]);
    }
});

test('only explicit areas may use inferred parents and the cache distinguishes a verified pair', () => {
    const {window} = loadHud({}, `
        metasData = [
            {id:'province',country:'Spain',scope:'region'},
            {id:'community',country:'Spain',scope:'region'},
            {id:'named',country:'Spain',scope:'region',region:'Galicia'},
            {id:'refined',country:'Spain',scope:'region',subregions:[{region:'Galicia',name:'A Coruña'}]}
        ];
        systemLocationMap = {
            one:{metas:['province'],country:'Spain',region:'A Coruña'},
            two:{metas:['community'],country:'Spain',region:'Galicia'}
        };
        rebuildMetaIndexes();
        window.at = (region, subregion) => {
            currentLocationData = {country:'Spain',lat:43,lng:-8,region,subregion};
            return evaluateProximityMetas().map(m=>m.id).sort().join();
        };
    `);
    assert.equal(window.at('A Coruña'), 'named,province');
    assert.equal(window.at('Galicia','A Coruña'), 'community,named,province,refined');
    assert.equal(window.at('A Coruña'), 'named,province');
    assert.equal(window.at('Galicia','Pontevedra'), 'community,named');
    assert.equal(window.at('Catalonia','A Coruña'), '');
});

test('Nominatim alone works when the Google Maps geocoder is unavailable', async () => {
    const ctx = loadHud({}, `
        refreshDisplay = () => {};
        window.run = async () => {
            currentPanoid = 'test';
            currentLocationData = {lat:47.83972,lng:22.68133,pending:true};
            await geocodePoint(currentLocationData);
            return getCurrentLocationSnapshot();
        };
    `);
    Object.assign(ctx, {AbortController, setTimeout, clearTimeout, fetch: async () => ({
        json: async () => ({address:{country:'Hungary',country_code:'hu',
            state:'Great Plain and North',county:'Szabolcs-Szatmár-Bereg'}})
    })});
    const result = await ctx.window.run();
    assert.equal(result.region,'North Great Plain');
    assert.equal(result.subregion,'Szabolcs-Szatmár-Bereg');
});

test('all stored panorama predictions survive the offline address fallback', () => {
    const {system,users,locations,links} = require('./validate_data').loadData();
    const {window} = loadHud({}, `
        window.setup = (cards,system,user) => {
            systemLocationMap = system;
            userLocationMap = user;
            metasData = cards;
            rebuildMetaIndexes();
        };
        window.compare = id => {
            const row = getCombinedLocationEntry(id);
            const {lat,lng} = row;
            currentLocationData = row;
            const direct = evaluateProximityMetas().map(m=>m.id).join();
            currentLocationData = {lat,lng,...resolveAddress({}, {}, lat,lng,row)};
            lastProximityCacheKey = null;
            return direct === evaluateProximityMetas().map(m=>m.id).join();
        };
    `);
    window.setup([...system,...users],locations,links);
    for (const id of new Set([...Object.keys(locations),...Object.keys(links)])) {
        assert.ok(window.compare(id),id);
    }
});
