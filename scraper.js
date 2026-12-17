const path = require('path');
// Reviewed location maps and guide links without a visual identification clue.
const excludedGuideMetas = new Set(require('./scripts/excluded_guide_metas.json'));
const { isDeepStrictEqual } = require('node:util');
const { getArg, getLowerCaseArg, parseIntArg } = require('./scripts/cli_utils');
const { readJson, stringifyJsonAscii, writeJsonAscii } = require('./scripts/json_utils');
const {
    BASE_URL,
    extractPreloadedData,
    fetchText,
    scrapeGuideIndex,
    stableMetaId,
} = require('./scripts/plonkit_utils');
const PLONKIT_METAS_PATH = path.join(__dirname, 'data/plonkit_metas.json');
const TODAY_ISO_DATE = new Date().toISOString().slice(0, 10);

const TAG_MAP = {
    'architecture': 'architecture',
    'bollard': 'bollards',
    'bollards': 'bollards',
    'camera': 'camera',
    'chevron': 'signs',
    'chevron/sign': 'signs',
    'coverage': 'camera',
    'guardrail': 'road',
    'landscape': 'landscape',
    'language': 'language',
    'license plates': 'plates',
    'licence plates': 'plates',
    'plate': 'plates',
    'plates': 'plates',
    'pole': 'poles',
    'poles': 'poles',
    'road': 'road',
    'roadline': 'road',
    'sign': 'signs',
    'signs': 'signs',
};

function usage() {
    console.log(`Usage: node scraper.js [--test] [--dry-run] [--country=slug-or-name] [--limit=N]

Options:
  --test            Scrape one recent country, print JSON, do not write.
  --dry-run         Scrape and compare against local data, do not write.
  --country=value   Restrict scraping to a Plonkit slug or country title.
  --limit=N         Restrict the number of countries scraped.
  --guide-cache=dir Read index.json and <slug>.json from a saved source snapshot.
  --report=file     Write changed fields and retained entries as JSON.
`);
}

function parseArgs(argv) {
    const args = {
        test: argv.includes('--test'),
        dryRun: argv.includes('--dry-run'),
        help: argv.includes('--help') || argv.includes('-h'),
        country: getLowerCaseArg(argv, '--country='),
        limit: parseIntArg(argv, '--limit='),
        guideCache: getArg(argv, '--guide-cache='),
        report: getArg(argv, '--report='),
    };
    return args;
}

function toAbsoluteUrl(url) {
    if (!url) return null;
    return new URL(url, BASE_URL).toString();
}

function stripMarkdown(text) {
    return String(text || '')
        .replace(/^\s*!!\s*/, '')
        .replace(/\[([^\]]+)\]\([^)]+\)/g, '$1')
        .replace(/[*_`~]/g, '')
        .replace(/\s+/g, ' ')
        .trim();
}

function splitTextAndNote(textParts) {
    const parts = (textParts || [])
        .map(stripMarkdown)
        .filter(Boolean);

    const descriptionParts = [];
    const noteParts = [];

    for (const part of parts) {
        if (/^NOTE:/i.test(part)) {
            noteParts.push(part.replace(/^NOTE:\s*/i, '').trim());
        } else {
            descriptionParts.push(part);
        }
    }

    return {
        description: descriptionParts.join('\n'),
        note: noteParts.join('\n'),
    };
}

function normalizeForMatch(value) {
    return stripMarkdown(value)
        .toLowerCase()
        .normalize('NFD')
        .replace(/[\u0300-\u036f]/g, '')
        .replace(/[^a-z0-9]+/g, ' ')
        .trim();
}

function fallbackScopeForSection(section) {
    const stepNumber = Number.parseInt(String(section).replace('Step ', ''), 10);
    if (stepNumber === 2) return 'region';
    if (stepNumber >= 3) return '10km';
    return 'countrywide';
}

function convertTags(tags) {
    const converted = new Set();
    for (const rawTag of tags || []) {
        const mapped = TAG_MAP[String(rawTag).toLowerCase()];
        if (mapped) converted.add(mapped);
    }
    return [...converted];
}

function orderMetaFields(meta) {
    const ordered = {};
    for (const key of [
        'id',
        'plonkitId',
        'country',
        'section',
        'title',
        'description',
        'note',
        'imageUrl',
        'scope',
        'tags',
        'addedAt',
    ]) {
        if (Object.prototype.hasOwnProperty.call(meta, key)) ordered[key] = meta[key];
    }
    return { ...ordered, ...Object.fromEntries(Object.entries(meta).filter(([key]) => !(key in ordered))) };
}

function orderCountryFields(country) {
    return {
        ...country,
        country: country.country,
        slug: country.slug,
        code: country.code,
        categories: country.categories,
        url: country.url,
        updatedAt: country.updatedAt,
        metas: (country.metas || []).map(orderMetaFields),
    };
}

function flattenGuideItems(countryData) {
    const guide = countryData.public || countryData;
    const metas = [];

    for (const [stepIndex, step] of (guide.steps || []).entries()) {
        if (!Array.isArray(step.items)) continue;

        const section = `Step ${stepIndex + 1}`;
        for (const item of step.items) {
            if (item.kind !== 'tip' || !item.id || !item.data) continue;

            const text = splitTextAndNote(item.data.text || []);
            if (!text.description) continue;

            const imageUrl = toAbsoluteUrl(item.data.image?.imageUrl);
            metas.push(orderMetaFields({
                id: stableMetaId(guide.slug, item.id),
                plonkitId: item.id,
                country: guide.title,
                section,
                title: '',
                description: text.description,
                note: text.note,
                imageUrl,
                scope: fallbackScopeForSection(section),
                tags: convertTags(item.tags),
                addedAt: TODAY_ISO_DATE,
            }));
        }
    }

    return orderCountryFields({
        country: guide.title,
        slug: guide.slug,
        code: guide.code || null,
        categories: guide.cat || [],
        url: `${BASE_URL}/${guide.slug}`,
        updatedAt: guide.updatedAt || null,
        metas,
    });
}

async function scrapeCountry(slug) {
    const url = `${BASE_URL}/${slug}`;
    const html = await fetchText(url, {
        'User-Agent': 'BetterMetasScraper/1.0 (+https://github.com/)',
        'Accept': 'text/html,application/xhtml+xml',
    });
    return flattenGuideItems(extractPreloadedData(html, url));
}

function loadExistingData() {
    return readJson(PLONKIT_METAS_PATH, []);
}

function buildCountryLookup(existingData) {
    const bySlug = new Map();
    const byCountry = new Map();
    const lookup = { bySlug, byCountry };

    for (const entry of existingData) {
        addCountryToLookup(lookup, entry);
    }

    return lookup;
}

function addCountryToLookup(lookup, entry) {
    if (entry.slug) lookup.bySlug.set(String(entry.slug).toLowerCase(), entry);
    if (entry.country) lookup.byCountry.set(String(entry.country).toLowerCase(), entry);
    if (entry.url) {
        const slug = entry.url.split('/').filter(Boolean).pop();
        if (slug) lookup.bySlug.set(slug.toLowerCase(), entry);
    }
}

function removeCountryFromLookup(lookup, entry) {
    for (const map of Object.values(lookup)) {
        for (const [key, value] of map) {
            if (value === entry) map.delete(key);
        }
    }
}

function findExistingCountry(lookup, scrapedCountry) {
    return lookup.bySlug.get(scrapedCountry.slug.toLowerCase())
        || lookup.byCountry.get(scrapedCountry.country.toLowerCase())
        || null;
}

function buildMetaLookup(existingMetas) {
    const lookup = {
        byPlonkitId: new Map(),
        byStableId: new Map(),
    };

    for (const meta of existingMetas) {
        if (meta.plonkitId && !lookup.byPlonkitId.has(meta.plonkitId)) lookup.byPlonkitId.set(meta.plonkitId, meta);
        if (!lookup.byStableId.has(meta.id)) lookup.byStableId.set(meta.id, meta);

    }

    return lookup;
}

function findExistingMeta(lookup, scrapedMeta, existingMetas, usedExisting) {
    const byPlonkitId = scrapedMeta.plonkitId && lookup.byPlonkitId.get(scrapedMeta.plonkitId);
    if (byPlonkitId) return byPlonkitId;

    const byStableId = lookup.byStableId.get(scrapedMeta.id);
    if (byStableId) return byStableId;

    // Image paths can be reused when guide items move. Only accept an unambiguous
    // textual match when the upstream ID changed; never reuse an already matched row.
    const description = normalizeForMatch(scrapedMeta.description);
    const matches = existingMetas.filter(meta => !usedExisting.has(meta)
        && description && normalizeForMatch(meta.description) === description);
    return matches.length === 1 ? matches[0] : null;
}

function mergeMeta(existingMeta, scrapedMeta) {
    if (!existingMeta) return scrapedMeta;

    const merged = {
        ...existingMeta,
        id: existingMeta.id,
        country: scrapedMeta.country,
        section: scrapedMeta.section,
        description: scrapedMeta.description,
        note: scrapedMeta.note,
        imageUrl: scrapedMeta.imageUrl || existingMeta.imageUrl || null,
        plonkitId: scrapedMeta.plonkitId || existingMeta.plonkitId,
        addedAt: existingMeta.addedAt || scrapedMeta.addedAt || TODAY_ISO_DATE,
    };
    // A replacement guide photo invalidates the previous visual comparison.
    if (merged.imageUrl !== existingMeta.imageUrl && merged.learnable) {
        merged.learnable = merged.learnable.map(({ primaryMatch, preferMatch, ...entry }) => entry);
    }
    delete merged.imageLink;
    if (!Object.prototype.hasOwnProperty.call(existingMeta, 'addedAt')) delete merged.addedAt;

    if (!merged.title && scrapedMeta.title) merged.title = scrapedMeta.title;
    if (!merged.scope) merged.scope = scrapedMeta.scope;
    if (!Array.isArray(merged.tags)) merged.tags = scrapedMeta.tags;

    return orderMetaFields(merged);
}

function mergeCountry(existingCountry, scrapedCountry, stats) {
    const existingMetas = existingCountry?.metas || [];
    const existingMetaLookup = buildMetaLookup(existingMetas);
    const usedExisting = new Set();
    const mergedMetas = [];
    const upstreamIds = new Set(scrapedCountry.metas.map(meta => meta.plonkitId).filter(Boolean));
    const fallbackCandidates = existingMetas.filter(meta => !upstreamIds.has(meta.plonkitId));

    for (const scrapedMeta of scrapedCountry.metas) {
        if (excludedGuideMetas.has(scrapedMeta.id)) continue;
        const candidate = findExistingMeta(existingMetaLookup, scrapedMeta, fallbackCandidates, usedExisting);
        const existingMeta = candidate && !usedExisting.has(candidate) ? candidate : null;
        if (existingMeta) {
            usedExisting.add(existingMeta);
            const merged = mergeMeta(existingMeta, scrapedMeta);
            mergedMetas.push(merged);
            if (isDeepStrictEqual(existingMeta, merged)) stats.unchanged += 1;
            else {
                stats.updated += 1;
                stats.changes.push({ id: merged.id, country: scrapedCountry.country,
                    fields: Object.keys(merged).filter(key => !isDeepStrictEqual(existingMeta[key], merged[key])) });
            }
        } else {
            mergedMetas.push(scrapedMeta);
            stats.added += 1;
        }
    }

    for (const existingMeta of existingMetas) {
        if (!usedExisting.has(existingMeta)) {
            const localOnlyMeta = { ...existingMeta };
            delete localOnlyMeta.imageLink;
            mergedMetas.push(orderMetaFields(localOnlyMeta));
            stats.keptLocalOnly += 1;
            stats.retained.push({ id: localOnlyMeta.id, country: scrapedCountry.country,
                reason: localOnlyMeta.plonkitId ? 'not_in_current_guide' : 'local_only' });
        }
    }

    return orderCountryFields({
        ...(existingCountry || {}),
        country: scrapedCountry.country,
        slug: scrapedCountry.slug,
        code: scrapedCountry.code,
        categories: scrapedCountry.categories,
        url: scrapedCountry.url,
        updatedAt: scrapedCountry.updatedAt,
        metas: mergedMetas,
    });
}

function mergeScrapedData(existingData, scrapedData) {
    const stats = {
        countriesAdded: 0,
        countriesUpdated: 0,
        added: 0,
        updated: 0,
        unchanged: 0,
        keptLocalOnly: 0,
        changes: [],
        retained: [],
    };

    const output = [...existingData];
    const countryLookup = buildCountryLookup(output);

    for (const scrapedCountry of scrapedData) {
        const existingCountry = findExistingCountry(countryLookup, scrapedCountry);
        const mergedCountry = mergeCountry(existingCountry, scrapedCountry, stats);

        if (existingCountry) {
            const index = output.indexOf(existingCountry);
            output[index] = mergedCountry;
            removeCountryFromLookup(countryLookup, existingCountry);
            stats.countriesUpdated += 1;
        } else {
            output.push(mergedCountry);
            stats.countriesAdded += 1;
        }
        addCountryToLookup(countryLookup, mergedCountry);
    }

    const ids = new Set();
    for (const meta of output.flatMap(country => country.metas || [])) {
        if (!meta.id || ids.has(meta.id)) throw new Error(`Missing or duplicate meta ID: ${meta.id}`);
        ids.add(meta.id);
    }
    return { data: output, stats };
}

async function main() {
    const args = parseArgs(process.argv.slice(2));
    if (args.help) {
        usage();
        return;
    }

    const guideEntries = args.guideCache ? readJson(path.join(args.guideCache, 'index.json')) : await scrapeGuideIndex({
        'User-Agent': 'BetterMetasScraper/1.0 (+https://github.com/)',
        'Accept': 'text/html,application/xhtml+xml',
    });
    console.log(`Found ${guideEntries.length} Plonkit guide entries.`);

    let targets = guideEntries;
    if (args.country) {
        targets = guideEntries.filter((entry) => (
            entry.slug.toLowerCase() === args.country
            || entry.title.toLowerCase() === args.country
        ));
        if (targets.length === 0) throw new Error(`No guide entry matched --country=${args.country}`);
    }

    if (args.test && !args.country) {
        targets = [...guideEntries]
            .sort((a, b) => String(b.updatedAt).localeCompare(String(a.updatedAt)))
            .slice(0, 1);
    }

    if (Number.isInteger(args.limit) && args.limit > 0) {
        targets = targets.slice(0, args.limit);
    }

    const scrapedData = [];
    for (const [index, entry] of targets.entries()) {
        console.log(`[${index + 1}/${targets.length}] Scraping ${entry.title} (${entry.slug})...`);
        scrapedData.push(args.guideCache
            ? flattenGuideItems(readJson(path.join(args.guideCache, `${entry.slug}.json`)))
            : await scrapeCountry(entry.slug));
        if (!args.guideCache) await new Promise(resolve => setTimeout(resolve, 1500));
    }

    if (args.test) {
        console.log(stringifyJsonAscii(scrapedData));
        return;
    }

    const existingData = loadExistingData();
    const { data, stats } = mergeScrapedData(existingData, scrapedData);

    console.log(`Countries updated: ${stats.countriesUpdated}`);
    console.log(`Countries added: ${stats.countriesAdded}`);
    console.log(`Metas added: ${stats.added}`);
    console.log(`Metas refreshed from Plonkit: ${stats.updated}`);
    console.log(`Metas unchanged: ${stats.unchanged}`);
    console.log(`Existing metas retained outside current guides: ${stats.keptLocalOnly}`);
    if (args.report) writeJsonAscii(args.report, stats);

    if (args.dryRun) {
        console.log('Dry run: no files written.');
        return;
    }

    writeJsonAscii(PLONKIT_METAS_PATH, data);
    console.log(`Saved merged data to ${PLONKIT_METAS_PATH}`);
}

if (require.main === module) {
    main().catch((err) => {
        console.error('Fatal error:', err);
        process.exitCode = 1;
    });
}

module.exports = {
    convertTags,
    flattenGuideItems,
    mergeScrapedData,
};
