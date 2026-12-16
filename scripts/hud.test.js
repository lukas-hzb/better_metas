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
        Object.assign(window, { isRoundResult, renderMetaImage, retryOriginalImage, startHudImageLoading, resetHudImageLoading });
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
            if (!imageUrl) continue;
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
