// ==UserScript==
// @name         BetterMetas
// @namespace    http://tampermonkey.net/
// @version      0.12.7
// @description  Displays crowdsourced metas and hints for Geoguessr locations.
// @author       Lukas Hzb
// @updateURL    https://github.com/lukas-hzb/better_metas/raw/refs/heads/main/geoguessr-meta.user.js
// @downloadURL  https://github.com/lukas-hzb/better_metas/raw/refs/heads/main/geoguessr-meta.user.js
// @match        https://www.geoguessr.com/*
// @icon         https://www.google.com/s2/favicons?sz=64&domain=geoguessr.com
// @run-at       document-start
// @grant        GM_xmlhttpRequest
// @grant        GM_registerMenuCommand
// @grant        GM_getValue
// @grant        GM_setValue
// @grant        GM_deleteValue
// @grant        GM_info
// @grant        GM_getResourceText
// @resource     plonkitMetas https://raw.githubusercontent.com/lukas-hzb/better_metas/main/data/plonkit_metas.json
// @resource     almMetas https://raw.githubusercontent.com/lukas-hzb/better_metas/main/data/alm_metas.json
// @resource     plonkitLocations https://raw.githubusercontent.com/lukas-hzb/better_metas/main/data/plonkit_locations.json
// @resource     almLocations https://raw.githubusercontent.com/lukas-hzb/better_metas/main/data/alm_locations.json
// @grant        unsafeWindow
// @connect      github.com
// @connect      raw.githubusercontent.com
// @connect      api.github.com
// ==/UserScript==

(function() {
    'use strict';

    function roadNames(value) {
        const values = Array.isArray(value) ? value : [value];
        return values
            .flatMap(value => String(value || '').split(';'))
            .map(road => road.trim())
            .filter(Boolean);
    }

    function getNormalizedRoadNames(value) {
        return roadNames(value).map(road => road.toLowerCase().replace(/[’‘]/g, "'").replace(/\b([a-z]{1,4})[ -](?=\d)/g, '$1'));
    }

    const COUNTRY_ALIAS_MAP = {
        "france": (lat, lng) => {
            // Reunion Check
            if (lat < -19 && lat > -22 && lng > 54 && lng < 57) return "Reunion";
            return "France";
        },
        "china": (lat, lng) => {
            // Hong Kong / Macau Check
            if (lat > 22 && lat < 23 && lng > 113.8 && lng < 114.5) return "Hong Kong";
            if (lat > 22 && lat < 22.3 && lng > 113.5 && lng < 113.6) return "Macau";
            return "China";
        },
        "south georgia and the south sandwich islands": "South Georgia & Sandwich Islands",
        "israel": "Israel & the West Bank",
        "curacao": "Curaçao",
        "bosnia & herzegovina": "Bosnia and Herzegovina",
        "bosnia and herzegovina": "Bosnia and Herzegovina",
        "åland islands": "Finland",
        "usa": "United States of America",
        "united states": "United States of America",
        "united states of america": "United States of America",
        "uk": "United Kingdom",
        "united kingdom": "United Kingdom",
        "uae": "United Arab Emirates",
        "united arab emirates": "United Arab Emirates",
        "virgin islands, u.s.": "US Virgin Islands",
        "u.s. virgin islands": "US Virgin Islands",
        "us virgin islands": "US Virgin Islands"
    };

    function normalizeCountry(name, lat, lng) {
        if (typeof name !== 'string' || !name.trim() || /^(?:unknown(?: location)?|\d+)$/i.test(name.trim())) return 'Unknown';
        let target = name;
        const aliasKey = String(name).trim().toLowerCase();
        if (Object.hasOwn(COUNTRY_ALIAS_MAP, aliasKey)) {
            const mapping = COUNTRY_ALIAS_MAP[aliasKey];
            if (typeof mapping === 'function') {
                target = mapping(parseFloat(lat), parseFloat(lng));
            } else {
                target = mapping;
            }
        }
        return target;
    }

    function normalizedPlace(value, scope) {
        const name = String(value || '').normalize('NFD').replace(/\p{M}/gu, '')
            .toLowerCase().trim().replace(/[’‘]/g, "'").replace(/[\s–—-]+/g, ' ');
        // Keep directional words: West Virginia and Virginia are different states.
        return scope === 'region'
            ? name.replace(/ (?:province|prefecture|region|governorate|county|state)$/, '')
            : name;
    }

    function placeMatches(names, current, scope) {
        if (!names || !current) return false;
        const key = normalizedPlace(current, scope);
        return (Array.isArray(names) ? names : [names]).some(name => normalizedPlace(name, scope) === key);
    }

    function roadMatches(left, right) {
        if (left === right) return true;
        // Match a whole alphanumeric route code even with a local road name.
        // Never infer a route from a shared prefix or number alone.
        const code = /^(?:[a-z]{1,4}-?\d+[a-z]?(?:-[a-z])?)$/;
        const includesCode = (road, ref) => code.test(ref) &&
            road.split(/[^a-z0-9-]+/).includes(ref);
        return includesCode(left, right) || includesCode(right, left);
    }

    // These are administrative containment relations, not interchangeable names.
    // Spain: INE cod_ccaa_provincia. Hungary: KSH Regional Atlas (planning regions).
    function areaHierarchy(groups) {
        const byChild = new Map();
        for (const [region, children] of Object.entries(groups)) {
            for (const child of children) byChild.set(normalizedPlace(child, 'region'), {region, subregion:child});
        }
        return byChild;
    }

    const SPANISH_PROVINCES = areaHierarchy({
        Andalusia: ['Almería','Cádiz','Córdoba','Granada','Huelva','Jaén','Málaga','Seville','Sevilla'],
        Aragon: ['Huesca','Teruel','Zaragoza'],
        'Canary Islands': ['Las Palmas','Santa Cruz de Tenerife'],
        'Castile and León': ['Ávila','Burgos','León','Palencia','Salamanca','Segovia','Soria','Valladolid','Zamora'],
        'Castile-La Mancha': ['Albacete','Ciudad Real','Cuenca','Guadalajara','Toledo'],
        Catalonia: ['Barcelona','Girona','Lleida','Tarragona'],
        'Valencian Community': ['Alicante','Alacant','Castellón','Castelló','Valencia'],
        Extremadura: ['Badajoz','Cáceres'],
        Galicia: ['A Coruña','Lugo','Ourense','Pontevedra'],
        'Basque Country': ['Álava','Araba','Biscay','Bizkaia','Gipuzkoa']
    });
    const HUNGARIAN_COUNTIES = areaHierarchy({
        'North Great Plain': ['Hajdú-Bihar','Jász-Nagykun-Szolnok','Szabolcs-Szatmár-Bereg'],
        'South Great Plain': ['Bács-Kiskun','Békés','Csongrád-Csanád','Csongrád'],
        'North Hungary': ['Borsod-Abaúj-Zemplén','Heves','Nógrád'],
        'Western Transdanubia': ['Győr-Moson-Sopron','Vas','Zala'],
        'Central Transdanubia': ['Komárom-Esztergom','Fejér','Veszprém'],
        'Southern Transdanubia': ['Baranya','Somogy','Tolna']
    });
    const SPAIN_NAMES = new Map([
        ['andalucia','andalusia'], ['catalunya','catalonia'], ['galiza','galicia'],
        ['comunidad valenciana','valencian community'], ['comunitat valenciana','valencian community'],
        ['illes balears','balearic islands'], ['canarias','canary islands'], ['navarra','navarre'],
        ['pais vasco','basque country'], ['euskadi','basque country'],
        ['autonomous community of the basque country','basque country'],
        ['castilla y leon','castile and leon'], ['castilla la mancha','castile la mancha'],
        ['region of murcia','murcia'], ['region de murcia','murcia'],
        ['sevilla','seville'], ['bizkaia','biscay'], ['araba','alava'], ['alacant','alicante'], ['castello','castellon']
    ]);

    function nestedArea(country, name) {
        if (country === 'Spain') return SPANISH_PROVINCES.get(normalizedPlace(name, 'region').replace(/^province of /, ''));
        if (country === 'Hungary') return HUNGARIAN_COUNTIES.get(normalizedPlace(name, 'region').replace(/ (?:varmegye|megye)$/, ''));
    }

    // Only lift a known province/county when it occupies a legacy region slot.
    // Never use a municipality or a comarca as a substitute for its parent.
    function addressLevels(country, region, subregion) {
        const child = region && nestedArea(country, region);
        if (child) return {...child};
        if (country === 'Spain' || country === 'Hungary') {
            const lower = subregion && nestedArea(country, subregion);
            if (lower && !region) return {...lower};
            if (lower && areaKey(region, country, 'region') !== areaKey(lower.region, country, 'region')) {
                return {region, subregion:null};
            }
            if (country === 'Hungary' && !lower) subregion = null;
        }
        return {region, subregion};
    }

    function googleAddress(components) {
        const part = type => components.find(c => c.types.includes(type));
        const country = part('country')?.long_name;
        const code = part('country')?.short_name;
        const first = part('administrative_area_level_1')?.long_name;
        const second = part('administrative_area_level_2')?.long_name;
        let levels = addressLevels(country, first, second);
        if (code === 'TW' || country === 'Taiwan') {
            // Some Google addresses put the province above the county.
            levels = {region:/^Taiwan( Province)?$/i.test(first) ? second : first || second};
        } else if (code === 'IE' || country === 'Ireland') {
            // Google may put the province above the county.
            const county = /^(?:Connacht|Leinster|Munster|Ulster)$/i.test(first) ? second : first || second;
            levels = {region:county?.replace(/^County /i, '')};
        }
        return {
            country, code, ...levels,
            city: part('locality')?.long_name || part('postal_town')?.long_name,
            road: part('route')?.long_name
        };
    }

    function reverseLookupUrl(lat, lng, endpoint = 'https://nominatim.openstreetmap.org/reverse') {
        return `${endpoint}?format=json&lat=${Number(lat.toFixed(5))}&lon=${Number(lng.toFixed(5))}&accept-language=en`;
    }

    function nominatimAddress(a) {
        const road = a.road || a.pedestrian || a.highway || a.street;
        const isSweden = a.country_code === 'se';
        const municipality = isSweden || a.country_code === 'nl';
        const districtOnly = ['ie', 'hu'].includes(a.country_code) || ['Ireland', 'Hungary'].includes(a.country);
        const code = a.country_code?.toUpperCase();
        let region = a.state || (isSweden && a.county) || a.region || a.province;
        let subregion = municipality ? a.municipality : a.county || a.department;
        if (code === 'ES' || a.country === 'Spain') {
            region = a.state;
            subregion = a.province || a.state_district;
        } else if (code === 'HU' || a.country === 'Hungary') {
            // OSM state can be a macroregion spanning several planning regions.
            region = a.county || a.region;
            subregion = null;
        } else if (code === 'IE' || a.country === 'Ireland') {
            region = a.county?.replace(/^County /i, '');
            subregion = null;
        } else if (code === 'KE' || a.country === 'Kenya') {
            region = a.state;
            subregion = a.county;
        } else if (code === 'TW' || a.country === 'Taiwan') {
            region = a.county || a.state || (a['ISO3166-2-lvl4'] ? a.city : null);
            subregion = null;
        }
        return {
            country: a.country, code, ...addressLevels(a.country, region, subregion),
            city: a.city || a.town || a.village || a.hamlet || (districtOnly ? undefined : a.municipality),
            road: road?.includes(';') ? road.split(';').map(s => s.trim()).filter(Boolean) : road
        };
    }

    function areaKey(name, country, scope) {
        const key = normalizedPlace(name, scope);
        if (country === 'Spain') {
            const base = scope === 'subregion' ? key.replace(/^province of | province$/g, '') : key;
            if (scope === 'region' || scope === 'subregion') return SPAIN_NAMES.get(base) || base;
        }
        if (country === 'Hungary') {
            if (scope === 'region') return key.replace(/^northern /, 'north ').replace(/^southern great plain$/, 'south great plain');
            if (scope === 'subregion') return key.replace(/ (?:varmegye|megye|county)$/, '').replace(/^csongrad$/, 'csongrad csanad');
        }
        if (country === 'Ireland' && scope === 'region') return key.replace(/^(?:county|co\.?) /, '');
        if (country === 'Brazil' && scope === 'region') return key.replace(/^(?:state of|estado de) /, '');
        if (country === 'Russia' && scope === 'region') {
            if (key === 'st. petersburg') return 'saint petersburg';
            if (key === 'republic of bashkortostan') return 'bashkortostan';
            if (key === 'bashkiria') return 'bashkortostan';
            if (/^(tambov|yaroslavl|ryazan|rostov|penza|volgograd) oblast$/.test(key)) return key.slice(0, -7);
        }
        if (country === 'Sweden') {
            if (scope === 'subregion') {
                const base = key.replace(/ (?:kommun|municipality)$/, '');
                return ['linkopings', 'norrkopings', 'jonkopings'].includes(base) ? base.slice(0, -1) : base;
            }
            if (scope === 'region') {
                const base = key.replace(/ lan$/, '');
                return ['vasterbottens', 'ostergotlands', 'jonkopings', 'hallands'].includes(base) ? base.slice(0, -1) : base;
            }
        }
        if (country === 'Netherlands' && scope === 'region' && key === 'zuid holland') return 'south holland';
        if (country === 'Chile' && scope === 'region' && key === 'bio bio') return 'biobio';
        if (country === 'France' && scope === 'region') {
            if (key === 'great east') return 'grand est';
            if (key === 'normandy') return 'normandie';
            if (key === 'corsica') return 'corse';
            if (key === 'brittany') return 'bretagne';
            if (key === 'occitania') return 'occitanie';
            if (key === 'new aquitaine') return 'nouvelle aquitaine';
        }
        return key;
    }

    // Merge each level independently. A missing value can be supplied by either
    // service, but a disagreement must never be settled by response order.
    function resolveAddress(google, nom, lat, lng, saved = null) {
        const g = normalizeCountry(google.country, lat, lng);
        const n = normalizeCountry(nom.country, lat, lng);
        const conflict = google.code && nom.code ? google.code !== nom.code :
            g !== 'Unknown' && n !== 'Unknown' && g !== n;
        if (conflict) return { countryConflict: true };
        const storedCountry = normalizeCountry(saved?.country || saved?.nominatimCountry, lat, lng);
        const country = g !== 'Unknown' ? g : n !== 'Unknown' ? n : storedCountry;
        const prior = country !== 'Unknown' && country === storedCountry ? saved : null;
        const savedLevels = prior && addressLevels(country, prior.region, prior.subregion);
        const agree = (field, fallback) => {
            const a = google[field], b = nom[field];
            if (a && b && areaKey(a, country, field) !== areaKey(b, country, field)) return null;
            return a || b || fallback || null;
        };
        const region = google.country === 'Åland Islands' || nom.country === 'Åland Islands' ? 'Åland' : agree('region', prior?.region);
        // A live disagreement is not a missing value. Do not recover descendants
        // from the saved panorama when either service contradicts their parent.
        const disputedRegion = google.region && nom.region && !region;
        const parentMatches = !savedLevels?.region || areaKey(savedLevels.region, country, 'region') ===
            areaKey(addressLevels(country, region).region, country, 'region');
        const local = !disputedRegion && parentMatches ? prior : null;
        const subregion = agree('subregion', local?.subregion);
        const disputedDistrict = google.subregion && nom.subregion && !subregion;
        const sameDistrict = !local || !savedLevels.subregion || areaKey(savedLevels.subregion, country, 'subregion') ===
            areaKey(addressLevels(country, region, subregion).subregion, country, 'subregion');
        const detail = !disputedDistrict && sameDistrict ? local : null;
        const city = agree('city', detail?.city);
        const disputedCity = google.city && nom.city && !city;
        const sameCity = !detail?.city || areaKey(detail.city, country, 'city') === areaKey(city, country, 'city');
        const roads = getNormalizedRoadNames(google.road);
        const others = roadNames(nom.road);
        const road = roads.length && others.length
            ? others.filter(name => {
                const [key] = getNormalizedRoadNames(name);
                return roads.some(other => roadMatches(key, other));
            })
            : nom.road || google.road || (!disputedCity && sameCity ? detail?.road : null);
        return {
            country: country === 'Unknown' ? null : country,
            nominatimCountry: nom.country || null,
            region,
            subregion: region && subregion && !placeMatches(region, subregion, 'region') ? subregion : null,
            city,
            road: road?.length ? road : null
        };
    }

    // A guide card may have additional ALM examples. Keep one stable card ID
    // and apply the curated image only to the combined view.
    function combineSystemGroups(plonkit, alm) {
        const groups = new Map(plonkit.map(group => [group.country, { ...group, metas: [...group.metas] }]));
        const examples = new Map();
        for (const group of alm) {
            for (const {metaId, learnable, imageUrl} of group.examples || []) {
                if (examples.has(metaId)) throw new Error('Duplicate ALM examples for ' + metaId);
                examples.set(metaId, {learnable, ...(imageUrl ? {imageUrl} : {})});
            }
            const existing = groups.get(group.country);
            if (existing) existing.metas.push(...group.metas);
            else groups.set(group.country, {country: group.country, code: group.code, metas: [...group.metas]});
        }
        for (const group of groups.values()) {
            group.metas = group.metas.map(meta => {
                if (!examples.has(meta.id)) return meta;
                const extra = examples.get(meta.id);
                examples.delete(meta.id);
                return {...meta, ...extra};
            });
        }
        if (examples.size) throw new Error('Missing card for ALM examples: ' + examples.keys().next().value);
        return [...groups.values()];
    }

    function combineSystemLocations(plonkit, alm) {
        const locations = {...plonkit};
        for (const [id, row] of Object.entries(alm)) {
            locations[id] = Object.hasOwn(plonkit, id) ? mergeLocationEntries(plonkit[id], row) : row;
        }
        return locations;
    }

    const NAMED_SCOPES = ['region', 'city', 'road'];
    const DISTANCE_KM = new Map([['1000km', 1000], ['100km', 100], ['10km', 10], ['1km', 1]]);
    // Subregions use the region scope on disk, but have a separate UI filter.
    const ALL_SCOPES = ['countrywide', 'region', 'subregion', 'city', 'road', ...DISTANCE_KM.keys(), 'unique'];
    const STORED_SCOPES = ALL_SCOPES.filter(scope => scope !== 'subregion');

    // Import tools require this file directly so stored and live addresses use
    // the same normalization, without starting browser hooks in Node.
    if (typeof window === 'undefined' && typeof module !== 'undefined') {
        module.exports = { flattenSystemMetas, stringifyJsonContent, combineSystemGroups, combineSystemLocations, normalizeCountry, areaKey, addressLevels, fillLocationGaps, googleAddress, nominatimAddress, resolveAddress,
            reverseLookupUrl, getNormalizedRoadNames, roadMatches, NAMED_SCOPES, DISTANCE_KM, STORED_SCOPES };
        return;
    }

    const DEBUG_LOGGING = false;
    const REPO_OWNER = 'lukas-hzb';
    const REPO_NAME = 'better_metas';
    const REPO_BRANCH = 'main';
    
    // Data Sources
    const USER_LOCATIONS_FILE = 'data/user_locations.json';
    const USER_METAS_FILE = 'data/user_metas.json';
    const SYSTEM_METAS_FILE = 'data/plonkit_metas.json';
    const SYSTEM_LOCATIONS_FILE = 'data/plonkit_locations.json';
    
    const getRawFileUrl = (file) => `https://github.com/${REPO_OWNER}/${REPO_NAME}/raw/refs/heads/${REPO_BRANCH}/${file}?t=${Date.now()}`;
    const getApiFileUrl = (file) => `https://api.github.com/repos/${REPO_OWNER}/${REPO_NAME}/contents/${file}`;
    const API_USER_LOCATIONS_URL = getApiFileUrl(USER_LOCATIONS_FILE);
    const API_USER_METAS_URL = getApiFileUrl(USER_METAS_FILE);
    const API_SYSTEM_LOCATIONS_URL = getApiFileUrl(SYSTEM_LOCATIONS_FILE);
    const ALM_METAS_FILE = 'data/alm_metas.json';
    const ALM_LOCATIONS_FILE = 'data/alm_locations.json';
    const API_ALM_METAS_URL = getApiFileUrl(ALM_METAS_FILE);
    const API_ALM_LOCATIONS_URL = getApiFileUrl(ALM_LOCATIONS_FILE);
    const API_SYSTEM_METAS_URL = getApiFileUrl(SYSTEM_METAS_FILE);
    const getApiUrlForBranch = (apiUrl) => `${apiUrl}?ref=${encodeURIComponent(REPO_BRANCH)}`;

    function debugLog(...args) {
        if (DEBUG_LOGGING) console.log(...args);
    }
    
    const win = (typeof unsafeWindow !== 'undefined') ? unsafeWindow : window;
    const HUD_LAYOUT_KEYS = { maps: 'gg_hud_size', duels: 'gg_duels_hud_layout' };
    const MAGNIFIER_ENABLED_KEY = 'gg_image_magnifier_enabled';
    const DUELS_ENABLED_KEY = 'gg_duels_hud_enabled';
    const PENDING_LOCAL_CHANGES_STORAGE_KEY = 'gg_pending_local_changes';
    const REVISION_KEY = `gg_revision:${REPO_OWNER}/${REPO_NAME}/${REPO_BRANCH}`;
    const DATA_CACHE_STORAGE_KEY = 'gg_data_cache';
    const DATA_CACHE_VERSION = `${REPO_OWNER}/${REPO_NAME}/${REPO_BRANCH}:9`;
    const ACTIVE_SCOPES_STORAGE_KEY = 'gg_active_scopes';
    const SUBREGION_FILTER_KEY = 'gg_subregion_filter_configured';
    const QUEUE_TAB_KEY = 'gg_mutation_tab';
    const GITHUB_TOKEN_STORAGE_KEY = 'gg_gh_token';
    const DEFAULT_HUD_WIDTH = '320px';
    const DEFAULT_HUD_HEIGHT = '75.6vh';
    const HUD_MIN_WIDTH = 260;
    const HUD_MIN_HEIGHT = 220;
    const BATCH_WINDOW_MS = 2500;
    const MAX_BATCH_SIZE = 25;
    const DATA_REFRESH_AFTER_SAVE_MS = 2500;
    const COMMUNITY_SYNC_POLL_INTERVAL_MS = 15000;
    const COMMUNITY_SYNC_POLL_DURATION_MS = 2 * 60 * 1000;
    const DATA_FETCH_TIMEOUT_MS = 8000;
    const GITHUB_API_TIMEOUT_MS = 45000;
    const GITHUB_API_WRITE_TIMEOUT_MS = 90000;
    const DATA_FETCH_MAX_ATTEMPTS = 3;
    const DATA_FETCH_RETRY_DELAY_MS = 400;
    const GITHUB_CONTENT_UPDATE_MAX_ATTEMPTS = 8;
    const GITHUB_TRANSIENT_WRITE_MAX_ATTEMPTS = 3;
    const GITHUB_CONTENT_UPDATE_RETRY_DELAY_MS = 500;
    const GITHUB_WRITE_LOCK_STORAGE_KEY = 'gg_github_write_lock';
    const GITHUB_WRITE_LOCK_TTL_MS = 60000;
    const GITHUB_WRITE_LOCK_MAX_WAIT_MS = GITHUB_WRITE_LOCK_TTL_MS + 5000;
    const GITHUB_WRITE_LOCK_POLL_MS = 150;
    const GITHUB_WRITE_LOCK_OWNER = `${Date.now()}_${Math.random().toString(36).slice(2)}`;
    const DATA_CACHE_MAX_AGE_MS = 12 * 60 * 60 * 1000;
    const STREETVIEW_RETRY_DELAY_MS = 500;
    const VISIBILITY_POLL_INTERVAL_MS = 200;
    const MISSING_PANOID_PLACEHOLDER = "YOUR_PANOID_HERE";
    const META_SAVE_BUTTON_LABEL = 'Save Meta';
    const SEARCH_DEBOUNCE_MS = 120;
    const META_LIST_PAGE_SIZE = 120;
    const HUD_IMAGE_PRELOAD_MARGIN_PX = 800;

    /** 
     * @typedef {Object} Meta
     * @property {string} id
     * @property {string} title
     * @property {string} description
     * @property {string} [country]
     * @property {string} [scope]
     * @property {number} [lat]
     * @property {number} [lng]
     */

    /** System and user mappings stay separate to avoid retaining a full duplicate merged database. */
    let userLocationMap = {};
    let systemLocationMap = {};
    let proximityIndexDirty = true;
    let proximityIndexVersion = 0;
    let metaRenderVersion = 0;
    let lastProximityCacheKey = null;
    let lastProximityMatches = [];
    let indexedLocationEntries;
    let indexedStaticMetas;

    function indexByCountry(entries) {
        const groups = new Map();
        for (const [order, entry] of entries.entries()) {
            entry.order = order;
            if (!groups.has(entry.country)) groups.set(entry.country, []);
            groups.get(entry.country).push(entry);
        }
        return { entries, groups };
    }

    function countryCandidates(index, matchesCountry, unknown) {
        if (unknown) return index.entries;
        const groups = [];
        for (const [country, group] of index.groups) {
            if (matchesCountry(country)) groups.push(group);
        }
        if (groups.length < 2) return groups[0] || [];
        return groups.flat().sort((a, b) => a.order - b.order);
    }
    
    /** @type {Meta[]} Loaded meta definitions */
    let metasData = [];
    let metaById = new Map();
    let metaSearchIndex = null;
    const sortedAdminMetas = new Map();
    let locationIndex = null;
    const incrementalListStates = new WeakMap();
    const metaListInteractionStates = new WeakMap();
    let userMetaIds = new Set();
    let systemMetaIds = new Set();
    let dataLoadSequence = 0;
    let communitySyncPollSequence = 0;
    const pendingCommunityLinks = new Map();
    let hudImageObserver = null;
    let lastHudRenderKey = null;
    let uiInitialized = false;

    function normalizeMetaIds(value) {
        return Array.isArray(value)
            ? value.filter(id => typeof id === 'string' && id.trim())
            : [];
    }

    function getLocationMetaIds(entry) {
        if (!entry) return [];
        if (Array.isArray(entry)) return normalizeMetaIds(entry);
        return normalizeMetaIds(entry.metas);
    }

    function normalizeCoordinate(value) {
        if (value === null || value === undefined || value === '') return null;
        if (typeof value !== 'number' && typeof value !== 'string') return null;
        const parsed = Number(value);
        return Number.isFinite(parsed) ? parsed : null;
    }

    function normalizeLocationEntry(entry) {
        if (!entry) return null;

        const normalized = Array.isArray(entry)
            ? { metas: getLocationMetaIds(entry) }
            : (typeof entry === 'object' ? { ...entry, metas: getLocationMetaIds(entry) } : null);
        if (!normalized) return null;

        normalized.lat = normalizeCoordinate(normalized.lat);
        normalized.lng = normalizeCoordinate(normalized.lng);
        ['country', 'nominatimCountry', 'region', 'city', 'road'].forEach(field => {
            if (!Object.prototype.hasOwnProperty.call(normalized, field)) {
                normalized[field] = null;
            }
        });
        return normalized;
    }

    function getCurrentLocationSnapshot() {
        return {
            lat: normalizeCoordinate(currentLocationData.lat),
            lng: normalizeCoordinate(currentLocationData.lng),
            country: currentLocationData.country || null,
            nominatimCountry: currentLocationData.nominatimCountry || null,
            region: currentLocationData.region || null,
            subregion: currentLocationData.subregion || null,
            city: currentLocationData.city || null,
            road: currentLocationData.road || null
        };
    }

    // Existing reviewed fields win. A disagreement stops inheritance at that
    // level, so a different county cannot supply the city or street.
    function fillLocationGaps(target, source) {
        if (!source) return true;
        const countryOf = row => normalizeCountry(row.country || row.nominatimCountry, row.lat, row.lng);
        const first = countryOf(target), second = countryOf(source);
        if (first !== 'Unknown' && second !== 'Unknown' && first !== second) return false;
        const country = first === 'Unknown' ? second : first;
        for (const key of ['country','nominatimCountry','lat','lng']) {
            if (source[key] != null) target[key] ??= source[key];
        }
        const current = addressLevels(country, target.region, target.subregion);
        const incoming = addressLevels(country, source.region, source.subregion);
        if (source.subregion && (!source.region || !incoming.subregion ||
            areaKey(source.subregion, country, 'subregion') !== areaKey(incoming.subregion, country, 'subregion'))) return false;
        for (const key of ['region','subregion','city']) {
            const a = key === 'city' ? target.city : current[key];
            const b = key === 'city' ? source.city : incoming[key];
            if (a && b && areaKey(a, country, key) !== areaKey(b, country, key)) return false;
            // Compare normalized levels, but never invent a second field on disk.
            if (!a && source[key] != null) target[key] = source[key];
        }
        if (source.road != null) target.road ??= source.road;
        return true;
    }

    function mergeLocationEntries(systemEntry, userEntry) {
        if (!systemEntry) return normalizeLocationEntry(userEntry);
        if (!userEntry) return normalizeLocationEntry(systemEntry);

        const systemEntryMetaIds = getLocationMetaIds(systemEntry);
        const userEntryMetaIds = getLocationMetaIds(userEntry);
        const mergedMetaIds = Array.from(new Set([...systemEntryMetaIds, ...userEntryMetaIds]));

        const systemData = Array.isArray(systemEntry) ? { metas: systemEntryMetaIds } : { ...systemEntry };
        const userData = Array.isArray(userEntry) ? { metas: userEntryMetaIds } : { ...userEntry };
        const merged = { ...userData, metas: mergedMetaIds };
        if (fillLocationGaps(merged, systemData)) {
            for (const [key, value] of Object.entries(systemData)) {
                if (!Object.hasOwn(merged, key) && key !== 'subregion') merged[key] = value;
            }
        }
        return normalizeLocationEntry(merged);
    }

    function getCombinedLocationEntry(panoid) {
        const systemEntry = systemLocationMap[panoid];
        const userEntry = userLocationMap[panoid];
        if (systemEntry && userEntry) return mergeLocationEntries(systemEntry, userEntry);
        return userEntry || systemEntry || null;
    }

    function forEachCombinedLocationEntry(callback) {
        Object.entries(systemLocationMap).forEach(([panoid, systemEntry]) => {
            callback(panoid, userLocationMap[panoid]
                ? mergeLocationEntries(systemEntry, userLocationMap[panoid])
                : systemEntry);
        });
        Object.entries(userLocationMap).forEach(([panoid, userEntry]) => {
            if (!Object.prototype.hasOwnProperty.call(systemLocationMap, panoid)) {
                callback(panoid, userEntry);
            }
        });
    }

    function addMetaIdsToLocationMap(locations, panoid, metaIds, locationSnapshot) {
        const entry = normalizeLocationEntry(locations[panoid]) || { ...locationSnapshot, metas: [] };
        fillLocationGaps(entry, locationSnapshot);
        locations[panoid] = entry;
        metaIds.forEach(id => {
            if (!entry.metas.includes(id)) {
                entry.metas.push(id);
            }
        });
    }

    function removeMetaIdsFromLocationMap(locations, panoid, metaIds) {
        if (!locations || !locations[panoid]) return;

        const idsToRemove = new Set(metaIds);
        const entry = normalizeLocationEntry(locations[panoid]);
        if (!entry) return;
        locations[panoid] = entry;
        entry.metas = entry.metas.filter(id => !idsToRemove.has(id));

        if (entry.metas.length === 0) {
            delete locations[panoid];
        }
    }

    function normalizeLocationMap(value) {
        if (!value || typeof value !== 'object' || Array.isArray(value)) return {};

        const normalized = {};
        Object.entries(value).forEach(([panoid, entry]) => {
            const normalizedEntry = normalizeLocationEntry(entry);
            if (normalizedEntry) {
                normalized[panoid] = normalizedEntry;
            }
        });
        return normalized;
    }

    function normalizeMetaList(value) {
        return Array.isArray(value)
            ? value
                .filter(meta => meta && typeof meta.id === 'string' && meta.id.trim())
                .map(({tags, ...meta}) => ({...meta, scope: normalizeScope(meta.scope)}))
            : [];
    }

    function flattenSystemMetas(value) {
        if (!Array.isArray(value)) return [];
        return value.flatMap(entry => {
            if (entry && entry.id) return [entry];
            if (Array.isArray(entry)) return entry;
            if (entry && Array.isArray(entry.metas)) return entry.metas;
            return [];
        });
    }

    function normalizeSystemMetas(value) {
        return normalizeMetaList(flattenSystemMetas(value));
    }

    function stringifyJsonContent(content) {
        return JSON.stringify(content, null, 2).replace(/[^\x00-\x7F]/g, (char) => {
            return `\\u${char.charCodeAt(0).toString(16).padStart(4, '0')}`;
        });
    }

    function normalizeDataSnapshot(value) {
        if (!value || typeof value !== 'object') return null;
        return {
            userLocationMap: normalizeLocationMap(value.userLocationMap),
            systemLocationMap: normalizeLocationMap(value.systemLocationMap),
            userMetas: normalizeMetaList(value.userMetas),
            systemMetas: normalizeSystemMetas(value.systemMetas)
        };
    }

    function buildUniqueMetas(userMetas, systemMetas) {
        const combined = [...(userMetas || []), ...(systemMetas || [])];
        const seen = new Set();
        return combined.filter(meta => {
            if (!meta || !meta.id || seen.has(meta.id)) return false;
            seen.add(meta.id);
            return true;
        });
    }

    function applyDataSnapshot(normalized, { prunePending = false } = {}) {
        const tempUserMetas = normalized.userMetas.slice();
        const tempUserLocationMap = { ...normalized.userLocationMap };

        if (prunePending) {
            pruneConfirmedPendingLocalChanges(tempUserMetas, tempUserLocationMap);
        }

        mergePendingLocalChangesInto(tempUserMetas, tempUserLocationMap);

        userLocationMap = tempUserLocationMap;
        systemLocationMap = normalized.systemLocationMap;
        userMetaIds = new Set(tempUserMetas.map(meta => meta.id).filter(Boolean));
        systemMetaIds = new Set(normalized.systemMetas.map(meta => meta.id).filter(Boolean));
        metasData = buildUniqueMetas(tempUserMetas, normalized.systemMetas);
        rebuildMetaIndexes();
    }

    function clearAdminIndexes() {
        sortedAdminMetas.clear();
        locationIndex = null;
        metaSearchIndex = null;
    }

    function rebuildMetaIndexes() {
        clearAdminIndexes();
        metaById = new Map();
        metasData.forEach(meta => {
            metaById.set(meta.id, meta);
        });
        metaRenderVersion += 1;
        proximityIndexDirty = true;
    }

    function ensureMetaSearchIndex(admin) {
        if (metaSearchIndex?.admin === admin) return metaSearchIndex.text;
        const text = new Map();
        metasData.forEach(meta => {
            const fields = [
                meta.id,
                meta.country,
                meta.title,
                meta.description,
                meta.section,
                meta.crossing ? 'Zebrastreifen Fußgängerüberweg Fussgängerüberweg zebra crossing crosswalk pedestrian crossing' : '',
                meta.region, meta.city, meta.road,
                ...(Array.isArray(meta.subregions) ? meta.subregions.flatMap(a => [a?.region, a?.name]) : []),
                ...(Array.isArray(meta.learnable) ? meta.learnable.flatMap(example => [example?.title, example?.detail]) : []),
                meta.note,
                meta.scope
            ];
            if (admin) fields.push(meta.id, getAdminMetaSourceLabel(getAdminMetaSource(meta.id)), meta.section, meta.note, meta.scope);
            text.set(meta.id, fields.filter(Boolean).join(' ').toLowerCase());
        });
        metaSearchIndex = { admin, text };
        return text;
    }

    function rebuildProximityIndexes() {
        const entries = [];
        forEachCombinedLocationEntry((panoid, entry) => {
            const lat = normalizeCoordinate(entry.lat);
            const lng = normalizeCoordinate(entry.lng);
            const country = normalizeCountry(entry.country || entry.nominatimCountry, lat, lng);
            entries.push({
                metaIds: getLocationMetaIds(entry),
                lat,
                lng,
                country,
                region: entry.region,
                city: entry.city,
                roads: getNormalizedRoadNames(entry.road)
            });
        });
        indexedLocationEntries = indexByCountry(entries);
        indexedStaticMetas = indexByCountry(metasData.map(meta => {
            const lat = normalizeCoordinate(meta.lat);
            const lng = normalizeCoordinate(meta.lng);
            return {
                meta,
                lat,
                lng,
                country: normalizeCountry(meta.country, lat, lng),
                region: meta.region,
                city: meta.city,
                roads: getNormalizedRoadNames(meta.road)
            };
        }));
        proximityIndexDirty = false;
        proximityIndexVersion += 1;
        lastProximityCacheKey = null;
    }

    function getMetaById(metaId) {
        return metaById.get(metaId);
    }

    function debounce(callback, delay = SEARCH_DEBOUNCE_MS) {
        let timer = null;
        return function(...args) {
            clearTimeout(timer);
            timer = setTimeout(() => callback.apply(this, args), delay);
        };
    }

    function readStoredValue(key, defaultValue = null) {
        if (typeof GM_getValue === 'function') {
            return GM_getValue(key, defaultValue);
        }
        return localStorage.getItem(key) ?? defaultValue;
    }

    function writeStoredValue(key, value) {
        if (typeof GM_setValue === 'function') {
            GM_setValue(key, value);
            return;
        }
        localStorage.setItem(key, value);
    }

    function clearStoredValue(key) {
        if (typeof GM_deleteValue === 'function') GM_deleteValue(key);
        else if (typeof GM_setValue === 'function') GM_setValue(key, null);
        localStorage.removeItem(key);
    }

    function loadCachedDataSnapshot() {
        try {
            const cached = JSON.parse(readStoredValue(DATA_CACHE_STORAGE_KEY) || 'null');
            if (!cached || typeof cached !== 'object') return null;
            if (cached.version === `${REPO_OWNER}/${REPO_NAME}/${REPO_BRANCH}:7`) {
                migrateReviewDecisions(cached);
            }
            if (cached.version !== DATA_CACHE_VERSION) {
                clearStoredValue(DATA_CACHE_STORAGE_KEY);
                return null;
            }
            if (!cached.timestamp || Date.now() - cached.timestamp > DATA_CACHE_MAX_AGE_MS) {
                clearStoredValue(DATA_CACHE_STORAGE_KEY);
                return null;
            }
            const revision = readRevision();
            if (revision.pending.length || (revision.sha && cached.revision !== revision.sha) ||
                (!cached.revision && hasSavedGitHubToken())) return null;
            return normalizeDataSnapshot(cached);
        } catch (err) {
            console.warn('[BetterMetas] Invalid cached data snapshot:', err);
            clearStoredValue(DATA_CACHE_STORAGE_KEY);
            return null;
        }
    }

    function saveDataSnapshotCache(snapshot) {
        if (!snapshot || typeof snapshot !== 'object') return;

        try {
            writeStoredValue(DATA_CACHE_STORAGE_KEY, JSON.stringify({
                version: DATA_CACHE_VERSION,
                revision: snapshot.revision,
                timestamp: Date.now(),
                userLocationMap: snapshot.userLocationMap || {},
                systemLocationMap: snapshot.systemLocationMap || {},
                userMetas: snapshot.userMetas || [],
                systemMetas: snapshot.systemMetas || []
            }));
        } catch (err) {
            console.warn('[BetterMetas] Could not save data cache:', err);
        }
    }

    function loadBundledDataSnapshot() {
        if (typeof GM_getResourceText !== 'function') return null;
        try {
            return normalizeDataSnapshot({
                systemMetas: combineSystemGroups(JSON.parse(GM_getResourceText('plonkitMetas')), JSON.parse(GM_getResourceText('almMetas'))),
                systemLocationMap: combineSystemLocations(JSON.parse(GM_getResourceText('plonkitLocations')), JSON.parse(GM_getResourceText('almLocations')))
            });
        } catch (err) {
            console.warn('[BetterMetas] Bundled data unavailable:', err);
            return null;
        }
    }

    function applyInitialDataSnapshot() {
        const cached = loadCachedDataSnapshot();
        // The script's bundled files can predate merges by months.
        const revision = readRevision();
        const allowBundle = !revision.sha && !revision.pending.length && !hasSavedGitHubToken();
        if (!cached?.systemMetas.length && !allowBundle) return false;
        const initial = cached?.systemMetas.length ? cached : loadBundledDataSnapshot();
        if (!initial?.systemMetas.length) return false;

        applyDataSnapshot(initial);
        if (currentPanoid) {
            updateStatus(`ID: ${currentPanoid.substring(0,12)}...`);
            refreshDisplay();
        } else {
            updateStatus(`DB Ready (${metasData.length} metas)`);
        }
        return true;
    }
    
    let currentPanoid = null;
    let selectedMetaIds = new Set();
    let duplicateReview = null;
    let completeReviewData = false;
    let selectedAdminMetaId = null;
    let selectedAdminTransferTargetId = null;
    let adminSortMode = 'country';
    const mutationQueue = [];
    let batchTimer = null;
    let queueRunning = false;
    let pageLeaving = false;
    let queueStorageKey = null;
    let activeDialog = null;
    let backgroundRefreshTimer = null;
    
    const LINKED_META_SCOPE_ORDER = ['unique', '1km', '10km', 'road', 'city', '100km', 'subregion', 'region', '1000km', 'countrywide'];
    const LINKED_META_SCOPE_RANK = new Map(LINKED_META_SCOPE_ORDER.map((scope, index) => [scope, index]));
    let activeScopes = loadActiveScopes();
    let editingLayout = null;
    let displayedLayout = null;
    let magnifierEnabled = localStorage.getItem(MAGNIFIER_ENABLED_KEY) !== 'false';
    let duelsEnabled = localStorage.getItem(DUELS_ENABLED_KEY) === 'true';
    
    // Locking & Visibility State
    let resultElement = null;
    let resultObserver = null;
    let observedResult = null;
    const finishedDuelsResults = new WeakSet();
    let nextPanoid = null;
    let userDismissed = false;
    let visibilityResultActive = false;

    // Active StreetView Instance
    let svInstance = null;
    let resultPath = window.location.pathname;
    let googleWatcherInstalled = false;
    let watchedGoogleObject = null;
    let watchedMapsObject = null;
    let locationExtractionSequence = 0;
    let streetViewListenerInstance = null;
    let streetViewListenerHandles = [];
    let sharedGeocoder = null;
    let activeNominatimController = null;
    let currentLocationData = {};

    function getScopeLabel(scope) {
        if (!scope) return '';
        if (/^\d+km$/i.test(scope)) return scope;
        return scope.charAt(0).toUpperCase() + scope.slice(1);
    }

    function normalizeScope(scope, fallback = 'unique') {
        const normalized = String(scope || '').trim().toLowerCase();
        if (!normalized) return fallback;
        if (normalized === 'longitude') return 'region';
        return ALL_SCOPES.includes(normalized) ? normalized : fallback;
    }

    // A refinement stays a region on disk so older clients recognize its scope.
    function displayScope(meta) {
        return meta.scope === 'region' && Object.hasOwn(meta, 'subregions') ? 'subregion' : normalizeScope(meta.scope);
    }

    function sortLinkedMetasByPrecision(metas) {
        return metas
            .map((meta, index) => ({ meta, index }))
            .sort((a, b) => {
                const rankA = LINKED_META_SCOPE_RANK.get(displayScope(a.meta)) ?? Number.MAX_SAFE_INTEGER;
                const rankB = LINKED_META_SCOPE_RANK.get(displayScope(b.meta)) ?? Number.MAX_SAFE_INTEGER;
                return rankA - rankB || a.index - b.index;
            })
            .map(({ meta }) => meta);
    }

    function renderScopePills(scopes, selectedScopes = null) {
        return scopes.map(scope => {
            const selectedClass = selectedScopes && selectedScopes.has(scope) ? ' gg-selected' : '';
            return `<span class="gg-option-pill gg-scope-pill${selectedClass}" data-value="${escapeHtml(scope)}">${escapeHtml(getScopeLabel(scope))}</span>`;
        }).join('');
    }

    function escapeHtml(value) {
        return String(value ?? '').replace(/[&<>"']/g, (char) => ({
            '&': '&amp;',
            '<': '&lt;',
            '>': '&gt;',
            '"': '&quot;',
            "'": '&#39;'
        }[char]));
    }

    function getSafeImageUrl(value) {
        if (!value) return '';
        try {
            const url = new URL(String(value), window.location.href);
            return ['http:', 'https:'].includes(url.protocol) ? url.href : '';
        } catch (err) {
            return '';
        }
    }

    function imageSources(imageUrl) {
        const url = getSafeImageUrl(imageUrl);
        const prefix = 'https://www.plonkit.net/images/';
        if (!url.startsWith(prefix)) return { src: url };
        const path = url.slice(prefix.length);
        const originalPath = path.replace(/^resize\/\d+\/\d+\//, '');
        return {
            src: path === originalPath ? prefix + 'resize/800/80/' + path : url,
            original: prefix + originalPath
        };
    }

    function renderMetaImage(imageUrl, deferred = false, lazy = false) {
        const { src, original } = imageSources(imageUrl);
        if (!src) return '';
        const fallback = original && original !== src ? ` data-gg-original="${escapeHtml(original)}"` : '';
        const sourceAttribute = deferred ? 'data-gg-src' : 'src';
        return `<img ${lazy ? 'loading="lazy" ' : ''}${sourceAttribute}="${escapeHtml(src)}"${fallback} class="gg-meta-image" referrerpolicy="no-referrer" decoding="async" alt="Clue image">`;
    }

    const LEARNABLE_MAPS = new Map([
        ['693eac99d117901b3b54632c', 'Montenegro · MR_Mythic'],
        ['6813e19f970c7b33d310fa43', 'France – No car or camera metas · Benoît M'],
        ['6936c739703a03a9c82d495d', 'Madagascar · MasterDane28'],
        ['67ad1c69377e153f13eefce2', 'Russia - No Car Metas - 2 · Vincent Skerved'],
        ['6a8c238f956542f6201b307d', 'Georgia · RMRG'],
        ['689f1afe032a68f96bee549b', 'An Extreme Patagonia (Learnable Argentina) · MasterDane28'],
        ['68152397a639110808ea0082', 'DACH Region - RegionGHGuessing · BennoGHG'],
        ['68a123af44444cf936398244', 'Guardrails · timbo'],
        ['67b8db19c812bf41d49b730e', 'Learnable bus stop signs · SMN'],
        ['685f8f7759482938d5b1549f', 'Namibia - Advanced · Haldin'],
        ['69f3cf719557651a93eabcff', 'Mexico - License Plates · Grail'],
        ['6ab400e38a3cb8e77dc5697a', 'USA Infrastructure · TCO'],
        ['67f4fe2bbd314c647ebdf61b', 'Italy - RegionGHGuessing · BennoGHG'],
        ['677210e735752b326ca2db55', 'Nordic Buses · bagaboiebailey'],
        ['6824fa42157b398f0fc2fcc1', 'Czechia/Slovakia GHGuessing · BennoGHG'],
        ['6a2eeeb43c6fdba04963022b', 'USA Bollards / Reflectors · aerly'],
        ['67d4b7356d77cefed0f90e35', 'Learnable Landscapes · Stingray'],
        ['67ed9f68c50a7f5c7f12fc47', 'A Major Bajor India · Major Bajor'],
        ['6800370db17342310c1d87e3', 'World - Architecture · Lireax, Swaggi'],
        ['690cd91ba70eb417e78d6f1d', 'Peru: Jungle · Herkules'],
        ['690cd146a70eb417e78d4dcc', 'Peru: Coastal · Herkules'],
        ['68187f815801f34add0d4128', 'Peru: Political Logos · Herkules'],
        ['68cda19c6640bbd93f0db117', 'Netherlands · D-7.84'],
        ['679bc3149a51a0b977a93e46', 'The Baltics · logoff'],
        ['682f72974b4204c8b6a3cc6d', 'Brazil Poles · realBeelzebuub'],
        ['6a5a8d412f7b0f0516e13653', 'Paraguay · turkey5kenjoyer'],
        ['67c4a232522c482a8f7e9f3b', 'World - Stop Signs · Chrort'],
        ['683b693d2f73cb18916106b7', 'All Plants · Donuts'],
        ['66fda2e27e08dc03b5bb3d6e', 'World · trausi'],
        ['67168e876b79c3cb4f964543', 'Japan · trausi'],
        ['675fe6bf117a221c9f194ec5', 'Japan – Plates · trausi'],
        ['6447040b0517cbd5807a5145', 'Russia · Illusion'],
        ['66ab2cd85d18e95700fa096c', 'Russia+ · bones'],
        ['66c0d3feff4dbe492e06174e', 'World Beginner · trausi'],
        ['671f7d0a62423ae866572ba6', 'Australia · trausi'],
        ['67272d30e0770225ea846f20', 'India · trausi'],
        ['676c62e2f11f44713bb8a065', 'US Plates · Vincent Skerved'],
        ['67f40851b354fabddc9bd593', 'Brazil Phone Codes · chrispunkt'],
        ['68056586d233d6f7c45170b2', 'South Africa Phone Codes · chrispunkt'],
        ['686fb32376045facea0117b5', 'United Kingdom · Mr_Mythic'],
        ['67e33138703749d45b6faf2c', 'Identify Every Country · Lireax'],
        ['6862e916086a384a0ac6c539', 'Ultimate Kazakhstan · Docia'],
        ['68127993e427e1a4787f3f7d', 'Mongolia Advanced · Haldin'],
        ['683a309d365e25bcef7e845c', 'African Spotlights · Lviv Geographer'],
        ['67655173ff4ef64687b7ac08', 'Crosswalk Signs · Swaggely'],
        ['686e95740a49da9bb6e00510', 'US Highway Markers · Saftii05'],
        ['69bfe1ca2a52f3e972cddea3', 'Spanish Road Codes · Zorbas05 & habmieselaune'],
        ['67e9d357fe7b4d840ed563cf', 'Chevrons · Lireax & LordKeks'],
        ['68b6043ada4329ea1845424d', 'Kyrgyzstan Roads · Salimen'],
        ['6761a5127f52bb6df60112f6', 'Brazil Roads · Figsy_Games'],
        ['6857bcf673045641271a96df', 'Turkey · RMRG'],
        ['67f9426da33ebef907054fca', 'Germany · BennoGHG'],
        ['6a92eb0eb37f17a9b59bd082', 'Bangladesh Rickshaws · RMRG'],
        ['68c98b4e8c13a9527d9648b4', 'Bhutan · ygk'],
        ['6a0863a9d929619c369f56eb', 'Greenland · Wolljamin'],
        ['67d85ff8515a6aec219cd249', 'Bollards · SB387'],
        ['6a882f2012018cf2cfad9396', 'Indonesia Architecture · RMRG'],
        ['68b7ff05f53f81ad9c215845', 'Vietnam · trausi'],
        ['6ad3764ba04fe602ce05cb61', 'Bulgaria · RMRG'],
        ['6a8a8d9612231bd88f9111d5', 'Indonesia Gable Horns · RMRG'],
        ['69ab5706ad6530a5797acc21', 'Nusa Tenggara · RMRG'],
        ['6a85adf9b97b40e5013d280c', 'Sumatra · RMRG'],
        ['6a8ea5ad831ad9a14d5ee259', 'Switzerland Architecture · RMRG'],
        ['66f455342063e93655dd047f', 'Chile · Palmerranian']
    ]);

    function clueDescription(meta) {
        const text = meta.description || '';
        const single = meta.learnable?.length === 1 && meta.learnable[0];
        const detail = single && LEARNABLE_MAPS.has(single.mapId) && single.detail?.trim();
        return detail && !text.includes(detail) ? [text, detail].filter(Boolean).join(' ') : text;
    }

    function renderMetaPreview(meta, title, comparedWith = null) {
        const latest = comparedWith && isLaterAddition(meta.addedAt, comparedWith.addedAt);
        const badge = latest ? `<span class="gg-meta-badge gg-meta-badge-predicted" title="Added ${meta.addedAt}">LATEST</span>` : '';
        return `
            <div class="gg-meta-item-title">${escapeHtml(title)}${badge}</div>
            ${renderMetaImage(meta.imageUrl, false, Boolean(comparedWith))}
            <div class="gg-meta-description">${escapeHtml(clueDescription(meta))}${comparedWith && meta.note
                ? `<div class="gg-duplicate-note">${escapeHtml(meta.note)}</div>` : ''}</div>
        `;
    }

    function retryOriginalImage(event) {
        const image = event.target;
        if (!image.matches?.('img.gg-meta-image')) return;
        const original = image.dataset.ggOriginal;
        if (!original) return;
        delete image.dataset.ggOriginal;
        event.stopPropagation();
        image.src = original;
    }

    function setupImageMagnifier(hud) {
        const container = hud.querySelector('#gg-meta-container');
        const lens = document.createElement('canvas');
        lens.id = 'gg-image-lens';
        lens.setAttribute('aria-hidden', 'true');
        lens.hidden = true;
        hud.appendChild(lens);
        const context = lens.getContext('2d');
        if (!context) return;

        const hide = () => { if (!lens.hidden) lens.hidden = true; };
        container.addEventListener('pointerout', hide);
        container.addEventListener('pointercancel', hide);
        container.addEventListener('scroll', hide);
        window.addEventListener('blur', hide);
        window.addEventListener('resize', hide);

        container.addEventListener('pointermove', event => {
            const image = event.target;
            if (!magnifierEnabled || event.pointerType === 'touch' || event.buttons ||
                !image.matches('img.gg-meta-image') || !image.naturalWidth) return hide();

            // Account for the margins created by object-fit: contain.
            const rect = image.getBoundingClientRect();
            const scale = Math.min(rect.width / image.naturalWidth, rect.height / image.naturalHeight);
            const width = image.naturalWidth * scale;
            const height = image.naturalHeight * scale;
            const x = event.clientX - rect.left - (rect.width - width) / 2;
            const y = event.clientY - rect.top - (rect.height - height) / 2;
            if (!scale || x < 0 || x > width || y < 0 || y > height) return hide();

            if (lens.hidden) lens.hidden = false;
            const size = lens.offsetWidth;
            const pixels = Math.round(size * window.devicePixelRatio);
            if (lens.width !== pixels) lens.width = lens.height = pixels;
            const bounds = hud.getBoundingClientRect();
            const left = Math.max(6, Math.min(event.clientX - size / 2, window.innerWidth - size - 6));
            const top = Math.max(6, Math.min(event.clientY - size / 2, window.innerHeight - size - 6));
            lens.style.left = (left - bounds.left - hud.clientLeft) + 'px';
            lens.style.top = (top - bounds.top - hud.clientTop) + 'px';

            const zoom = 2;
            const ratio = pixels / size;
            context.setTransform(ratio, 0, 0, ratio, 0, 0);
            context.clearRect(0, 0, size, size);
            context.drawImage(image, event.clientX - left - zoom * x, event.clientY - top - zoom * y,
                zoom * width, zoom * height);
        });
    }

    function resetHudImageLoading(container) {
        document.getElementById('gg-image-lens').hidden = true;
        hudImageObserver?.disconnect();
        hudImageObserver = null;
        container?.querySelectorAll('.gg-meta-image[src]').forEach(image => image.removeAttribute('src'));
    }

    function startHudImageLoading(container) {
        const images = Array.from(container?.querySelectorAll('.gg-meta-image[data-gg-src]') || []);
        if (images.length === 0) return;
        let pendingImageCount = images.length;

        const loadImage = image => {
            const src = image.dataset.ggSrc;
            if (!src) return;
            image.src = src;
            delete image.dataset.ggSrc;
            hudImageObserver?.unobserve(image);
            pendingImageCount -= 1;
            if (pendingImageCount === 0) {
                hudImageObserver?.disconnect();
                hudImageObserver = null;
            }
        };

        if (typeof IntersectionObserver !== 'function') {
            images.forEach(image => {
                image.loading = 'lazy';
                loadImage(image);
            });
            return;
        }

        hudImageObserver = new IntersectionObserver((entries, observer) => {
            // A previous render may still have queued callbacks after disconnect().
            if (observer !== hudImageObserver) return;
            entries.forEach(entry => {
                if (entry.isIntersecting) loadImage(entry.target);
            });
        }, {
            root: container,
            rootMargin: `${HUD_IMAGE_PRELOAD_MARGIN_PX}px 0px`
        });
        images.forEach(image => hudImageObserver.observe(image));
    }

    function getEventElementTarget(event) {
        const target = event && event.target;
        if (!target) return null;
        if (target.nodeType === 1) return target;
        return target.parentElement || null;
    }

    function loadActiveScopes() {
        try {
            const storedScopes = JSON.parse(localStorage.getItem(ACTIVE_SCOPES_STORAGE_KEY) || 'null');
            if (Array.isArray(storedScopes)) {
                const knownScopes = storedScopes
                    .map(scope => normalizeScope(scope, null))
                    .filter(Boolean);
                if (knownScopes.includes('region') && !localStorage.getItem(SUBREGION_FILTER_KEY)) {
                    knownScopes.push('subregion');
                }
                if (knownScopes.length > 0 || !storedScopes.length) return new Set(knownScopes);
            }
        } catch (err) {
            console.warn('[BetterMetas] Invalid active scopes:', err);
        }
        return new Set(ALL_SCOPES);
    }

    // --- Styles ---
    const STYLES = `
        #gg-meta-hud {
            --gg-meta-divider-gap: 12px;
            --gg-meta-content-status-gap: 8px;

            box-sizing: border-box;
            position: fixed;
            top: 0.5rem; /* Below the top bar */
            left: 0.5rem; /* Aligned to left */
            right: auto;
            transform: none;

            width: ${DEFAULT_HUD_WIDTH};
            
            /* Window Dimensions */
            height: ${DEFAULT_HUD_HEIGHT};
            max-height: 80vh;
            display: flex;
            flex-direction: column;

            background:
                radial-gradient(circle at 12% -12%, rgba(121, 80, 229, 0.12), transparent 42%),
                radial-gradient(circle at 100% 112%, rgba(0, 162, 254, 0.07), transparent 44%),
                rgba(4, 3, 14, 0.86);
            color: #fff;
            padding: 12px 16px;
            border-radius: 16px;

            z-index: 99999;
            font-family: inherit !important;
            font-weight: 700;

            border: 1px solid rgba(175, 165, 225, 0.16);
            /* display: flex controlled via opacity now */
            display: flex; 
            flex-direction: column;
            
            /* Initial State: Hidden */
            opacity: 0;
            pointer-events: none;
            transform: translateY(10px); /* Slide up effect */
            visibility: hidden;
            
            box-shadow: inset 0 1px 0 rgba(255,255,255,0.05), 0 8px 24px rgba(0,0,0,0.2);
            text-shadow: 0 1px 4px rgba(0,0,0,0.9);

            /* Custom Scrollbar for sleek look */
            scrollbar-width: thin;
            scrollbar-color: rgba(255,255,255,0.3) transparent;
        }

        #gg-meta-hud.gg-visible {
            visibility: visible;
            transition: opacity 0.3s cubic-bezier(0.2, 0, 0, 1), transform 0.3s cubic-bezier(0.2, 0, 0, 1);
            opacity: 1;
            pointer-events: auto;
            transform: translateY(0);
        }

        #gg-settings-frame {
            position: fixed;
            inset: 0;
            z-index: 99998;
            overflow: hidden;
            isolation: isolate;
            background: #171235;
            contain: strict;
        }

        #gg-meta-hud.gg-resize-mode {
            opacity: 1;
            pointer-events: auto;
            transform: translateY(0);
            overflow: hidden;
            min-width: min(${HUD_MIN_WIDTH}px, 100vw - 16px);
            min-height: min(${HUD_MIN_HEIGHT}px, 100vh - 16px);
            max-width: calc(100vw - 1rem);
            max-height: calc(100vh - 1rem);
            box-sizing: border-box;
            background:
                radial-gradient(circle at 18% 0%, rgba(121, 80, 229, 0.24), transparent 42%),
                radial-gradient(circle at 85% 100%, rgba(0, 162, 254, 0.16), transparent 46%),
                rgba(16, 12, 38, 0.94);
            border: none;
            box-shadow: inset 0 0 38px rgba(121, 80, 229, 0.32), inset 0 0 86px rgba(0, 162, 254, 0.16);
        }

        #gg-meta-hud.gg-resize-mode::before {
            content: "";
            position: absolute;
            inset: 0;
            z-index: 4;
            box-sizing: border-box;
            border: 2px dashed rgba(121, 80, 229, 0.95);
            border-radius: inherit;
            pointer-events: none;
        }

        #gg-meta-hud.gg-resize-mode .gg-meta-content,
        #gg-meta-hud.gg-resize-mode #gg-status {
            visibility: hidden;
            pointer-events: none;
            user-select: none;
        }

        .gg-resize-controls {
            display: none;
            align-items: center;
            gap: 10px;
        }

        .gg-normal-controls {
            display: flex;
            align-items: center;
        }

        .gg-resize-button-row {
            display: flex;
            position: relative;
            z-index: 1;
            align-items: center;
            justify-content: center;
            gap: 6px;
        }

        .gg-resize-help-text {
            position: relative;
            z-index: 1;
            max-width: 220px;
            color: rgba(255,255,255,0.76);
            font-size: 0.72rem;
            font-weight: 600;
            line-height: 1.35;
            letter-spacing: 0;
            text-align: center;
        }

        .gg-resize-controls::before {
            content: "";
            display: none;
            position: absolute;
            inset: -180px -200px;
            z-index: 0;
            background: radial-gradient(
                    ellipse 38% 42% at 50% 54%,
                    rgba(4, 2, 15, 0.84) 0%,
                    rgba(4, 2, 15, 0.72) 16%,
                    rgba(4, 2, 15, 0.52) 30%,
                    rgba(4, 2, 15, 0.34) 44%,
                    rgba(4, 2, 15, 0.18) 56%,
                    rgba(4, 2, 15, 0.08) 66%,
                    rgba(4, 2, 15, 0.025) 76%,
                    transparent 88%,
                    transparent 100%
                );
            pointer-events: none;
        }

        .gg-resize-hitbox {
            display: none;
            position: absolute;
            right: 0;
            bottom: 0;
            z-index: 3;
            width: 34px;
            height: 34px;
            cursor: nwse-resize;
            background: transparent;
        }

        .gg-resize-hitbox, .gg-resize-mode-title {
            touch-action: none;
            user-select: none;
        }

        .gg-resize-mode-title {
            cursor: move;
            flex: 1;
            padding: 6px 0;
            display: none;
            align-items: center;
            color: #fff;
            font-size: 0.95rem;
            font-weight: 800;
            line-height: 1;
            letter-spacing: 0.05em;
        }

        .gg-resize-mode-title::before {
            content: none;
        }

        #gg-meta-hud.gg-resize-mode .gg-resize-controls {
            display: flex;
            position: absolute;
            top: 50%;
            left: 50%;
            z-index: 2;
            transform: translate(-50%, -50%);
            flex-direction: column;
            isolation: isolate;
        }

        #gg-meta-hud.gg-resize-mode .gg-resize-controls::before {
            display: block;
        }

        #gg-meta-hud.gg-resize-mode .gg-resize-hitbox {
            display: block;
        }

        #gg-meta-hud.gg-resize-mode .gg-resize-mode-title {
            display: flex;
        }

        #gg-meta-hud.gg-resize-mode .gg-normal-title {
            display: none;
        }

        #gg-meta-hud.gg-resize-mode .gg-normal-controls {
            display: none;
        }

        #gg-meta-hud.gg-resize-mode .gg-meta-title {
            border-bottom-color: rgba(255,255,255,0.1);
        }

        .gg-resize-control-btn,
        #gg-meta-add-btn,
        #gg-meta-admin-btn,
        #gg-settings-btn {
            background: rgba(255, 255, 255, 0.2);
            color: #fff;
            border: 1px solid rgba(255, 255, 255, 0.1);
            border-radius: 20px;
            cursor: pointer;
            font-size: 0.75rem;
            font-weight: 600;
            line-height: 1;
            padding: calc(4px - var(--gg-text-optical-shift)) 12px calc(4px + var(--gg-text-optical-shift));
            display: flex;
            align-items: center;
            justify-content: center;
            transition: background 0.2s, color 0.2s, border-color 0.2s;
        }

        #gg-meta-admin-btn,
        #gg-settings-btn {
            padding: 4px 8px;
        }

        #gg-meta-admin-btn svg,
        #gg-settings-btn svg,
        .gg-modal-back-btn svg {
            display: block;
            flex-shrink: 0;
        }

        .gg-resize-control-btn:hover,
        #gg-meta-add-btn:hover,
        #gg-meta-admin-btn:hover,
        #gg-settings-btn:hover {
            background: rgba(255, 255, 255, 0.4);
            color: #fff;
        }

        /* Main HUD controls stay visually quiet so the metas remain dominant. */
        #gg-meta-admin-btn:hover,
        #gg-meta-add-btn:hover,
        #gg-settings-btn:hover {
            background: rgba(255, 255, 255, 0.3);
            border-color: rgba(255, 255, 255, 0.22);
        }

        #gg-meta-admin-btn:focus-visible,
        #gg-meta-add-btn:focus-visible,
        #gg-settings-btn:focus-visible {
            outline: none;
        }

        #gg-meta-admin-btn:focus-visible,
        #gg-meta-add-btn:focus-visible,
        #gg-settings-btn:focus-visible {
            box-shadow: 0 0 0 2px rgba(255, 255, 255, 0.24);
        }

        #gg-meta-admin-btn:active,
        #gg-meta-add-btn:active,
        #gg-settings-btn:active {
            transform: translateY(1px);
        }

        .gg-resize-control-btn.gg-save-size {
            background: #7950e5;
            border-color: #5f3dc4;
            color: #fff;
            box-shadow: 0 2px 8px rgba(121, 80, 229, 0.42);
        }

        .gg-resize-control-btn.gg-save-size:hover {
            background: #8f6bf2;
            border-color: #7950e5;
        }

        #gg-meta-hud * {
            font-family: inherit !important;
            font-weight: inherit;
        }
        .gg-meta-title {
            font-weight: 800;
            color: #fff; /* White title like compass directions */
            margin-bottom: var(--gg-meta-divider-gap);
            display: flex;
            justify-content: space-between;
            align-items: center;
            font-size: 0.95rem;
            letter-spacing: 0.05em;
            border-bottom: 1px solid rgba(255,255,255,0.1);
            padding-bottom: var(--gg-meta-divider-gap);
        }
        #gg-about-btn {
            all: unset;
            cursor: pointer;
        }
        #gg-about-btn:focus-visible { outline: 2px solid currentColor; outline-offset: 3px; }
        .gg-meta-content {
            font-size: 0.9rem;
            min-height: 40px;
            flex: 1;
            overflow-y: auto;
            margin-bottom: var(--gg-meta-content-status-gap); /* Spacing above status */
        }
        #gg-meta-container {
            scrollbar-width: none;
            -ms-overflow-style: none;
        }
        #gg-meta-container::-webkit-scrollbar {
            display: none;
            width: 0;
            height: 0;
        }
        .gg-option-pill {
            display: inline-flex;
            align-items: center;
            justify-content: center;
            padding: 2px 8px;
            border-radius: 12px;
            font-size: 0.75rem;
            font-weight: 600;
            line-height: 1;
            cursor: pointer;
            background: rgba(255, 255, 255, 0.055);
            border: 1px solid rgba(255, 255, 255, 0.12);
            color: rgba(255, 255, 255, 0.58);
            transition: background 0.2s, border-color 0.2s, color 0.2s, box-shadow 0.2s;
        }

        .gg-mode-option:hover .gg-option-pill,
        .gg-option-pill:hover {
            background: rgba(255, 255, 255, 0.1);
            border-color: rgba(255, 255, 255, 0.24);
            color: rgba(255, 255, 255, 0.82);
        }

        .gg-mode-option input:checked + .gg-option-pill,
        .gg-option-pill.gg-selected {
            background: var(--gg-option-active);
            color: #fff;
            border-color: rgba(255, 255, 255, 0.48);
            box-shadow: inset 0 1px 0 rgba(255,255,255,0.08), 0 2px 4px rgba(0,0,0,0.24);
        }

        .gg-option-pill.gg-selected:hover {
            background: rgba(255, 255, 255, 0.24);
            color: #fff;
        }

        .gg-scope-pill {
            background: rgba(255, 255, 255, 0.055);
            border-color: rgba(255, 255, 255, 0.12);
            color: rgba(255, 255, 255, 0.58);
        }

        .gg-scope-pill:hover {
            background: rgba(255, 255, 255, 0.1);
            border-color: rgba(255, 255, 255, 0.24);
            color: rgba(255, 255, 255, 0.82);
        }

        .gg-scope-pill.gg-selected {
            background: rgba(96, 165, 250, 0.24);
            border-color: rgba(147, 197, 253, 0.62);
            color: #e8f3ff;
            box-shadow: inset 0 1px 0 rgba(255,255,255,0.08), 0 2px 4px rgba(0,0,0,0.24);
        }

        .gg-scope-pill.gg-selected:hover {
            background: rgba(96, 165, 250, 0.3);
            color: #fff;
        }

        .gg-meta-badge {
            display: inline-flex;
            align-items: center;
            justify-content: center;
            font-size: 0.65rem;
            border: 1px solid;
            padding: 1px 5px 0;
            border-radius: 4px;
            margin-left: 0;
            font-weight: 700;
            line-height: 1;
            transform: translateY(1px);
        }

        .gg-meta-badge-linked {
            background: rgba(140, 212, 90, 0.15);
            border-color: rgba(140, 212, 90, 0.4);
            color: var(--gg-primary-green);
        }

        .gg-meta-badge-predicted {
            background: rgba(255,255,255,0.15);
            border-color: rgba(255,255,255,0.2);
            color: rgba(255,255,255,0.7);
        }

        .gg-country-badge {
            display: inline-flex;
            align-items: center;
            justify-content: center;
            background: rgba(249, 115, 22, 0.15);
            color: var(--gg-country-orange);
            border: 1px solid rgba(249, 115, 22, 0.4);
            padding: 2px 4px;
            border-radius: 4px;
            font-size: 0.65rem;
            font-weight: 800;
            text-transform: uppercase;
            margin-right: 4px;
            flex-shrink: 0;
            min-width: 24px;
            text-align: center;
            line-height: 1;
            box-shadow: 0 0 4px rgba(249, 115, 22, 0.2);
        }

        .gg-meta-row {
            margin-bottom: var(--gg-meta-divider-gap);
            padding-bottom: var(--gg-meta-divider-gap);
            border-bottom: 1px solid rgba(255,255,255,0.1);
        }

        .gg-meta-row-predicted {
            border-left: 2px solid rgba(255,255,255,0.2);
            padding-left: 10px;
            margin-left: -12px;
        }

        .gg-meta-item-title {
            display: flex;
            align-items: center;
            flex-wrap: wrap;
            column-gap: 8px;
            row-gap: 4px;
            font-size: 1.1rem;
            font-weight: 800;
            color: #fff;
            margin-bottom: 6px;
            line-height: 1.3;
        }

        .gg-clickable-meta-title {
            cursor: pointer;
        }

        .gg-empty-state {
            color: #ccc;
            font-style: italic;
        }

        .gg-muted-empty-state {
            opacity: 0.6;
            font-style: italic;
        }

        #gg-meta-hud .gg-meta-description,
        .gg-duplicate-pair .gg-meta-description {
            font-size: 0.75rem;
            color: rgba(255, 255, 255, 0.8);
            line-height: 1.4;
            font-weight: 400 !important;
            font-family: inherit;
        }
        .gg-meta-image {
            max-width: 100%;
            height: auto;
            max-height: 25vh;
            object-fit: contain;
            border-radius: 8px;
            margin-bottom: 8px;
            display: block;
        }
        #gg-image-lens {
            position: absolute;
            z-index: 2;
            pointer-events: none;
            width: 112px;
            height: 112px;
            border-radius: 50%;
            background: #14132f;
            box-shadow: 0 0 0 1.5px rgba(255, 255, 255, 0.65),
                        0 4px 14px rgba(0, 0, 0, 0.28);
        }
        .gg-meta-image[data-gg-src] {
            width: 100%;
            min-height: 1px;
        }
        .gg-meta-row:last-child {
            border-bottom: none;
            margin-bottom: 0;
            padding-bottom: 0;
        }

        #gg-settings-btn,
        #gg-meta-admin-btn {
            margin-right: 8px;
        }
        .gg-status-msg {
            font-size: 0.75em;
            color: rgba(255, 255, 255, 0.5);
            margin-top: var(--gg-meta-content-status-gap);
            font-style: normal;
            text-align: right;
            cursor: pointer;
        }

        /* Modal Spacing System */
        :root {
            --modal-spacing-xs: 4px;
            --modal-spacing-sm: 8px;
            --modal-spacing-md: 12px;
            --modal-spacing-lg: 24px;
            --modal-related-gap: var(--modal-spacing-sm);
            --modal-section-gap: var(--modal-spacing-md);
            --gg-text-optical-shift: 0.25px;
            --modal-radius: 16px;
            --modal-window-width: 550px;
            --modal-btn-radius: 30px;
            --modal-btn-height: 42px;
            --modal-btn-font-size: 0.8rem;
            --modal-control-bg: rgba(0, 0, 0, 0.3);
            --modal-control-bg-active: rgba(0, 0, 0, 0.4);
            --modal-control-border: rgba(100, 90, 150, 0.4);
            --modal-control-radius: 8px;
            --gg-primary-green: #97e851;
            --gg-primary-border: #479440;
            --gg-primary-gradient: linear-gradient(var(--ds-color-green-50, #97e851), var(--ds-color-green-80, #479440));
            --gg-edit-yellow-dark: #a97912;
            --gg-edit-gradient: linear-gradient(180deg, #f4c542 0%, #d9a91f 100%);
            --gg-danger-red: #ef4444;
            --gg-danger-red-soft: rgba(239, 68, 68, 0.14);
            --gg-option-active: rgba(255, 255, 255, 0.19);
            --gg-country-orange: #fb923c;
            --gg-context-neutral: #a89de0;
            --gg-context-normal: #97e851;
            --gg-context-edit: #f4c542;
            --gg-context-pat: #38bdf8;
            --gg-context-danger: #ef4444;
            --gg-primary-shadow: 0 0.275rem 1.125rem rgba(0, 0, 0, 0.25),
                inset 0 0.0625rem 0 rgba(255, 255, 255, 0.2),
                inset 0 -0.125rem 0 rgba(0, 0, 0, 0.3);
        }

        /* Modal Base Styles - GeoGuessr Native Style */
        #gg-meta-modal,
        #gg-settings-modal .gg-modal-container,
        #gg-meta-admin-modal,
        #gg-about-modal,
        #gg-dialog-modal {
            position: fixed;
            top: 50%;
            left: 50%;
            transform: translate(-50%, -50%);
            --gg-context-rgb: 168, 157, 224;
            --gg-context-accent: var(--gg-context-neutral);
            background:
                radial-gradient(circle at 12% -8%, rgba(var(--gg-context-rgb), 0.18), transparent 36%),
                radial-gradient(circle at 96% 108%, rgba(var(--gg-context-rgb), 0.08), transparent 42%),
                linear-gradient(180deg, rgba(37, 32, 96, 0.98) 0%, rgba(22, 20, 57, 0.99) 100%);
            border: 1px solid rgba(var(--gg-context-rgb), 0.38);
            border-radius: var(--modal-radius);
            color: white;
            font-family: inherit;
            font-weight: 700;
            max-height: 85vh;
            overflow-y: auto;
            scrollbar-width: thin;
            scrollbar-color: rgba(255,255,255,0.3) transparent;
            box-shadow:
                inset 0 1px 0 rgba(255,255,255,0.06),
                inset 0 0 34px rgba(var(--gg-context-rgb), 0.06),
                0 10px 34px rgba(0, 0, 0, 0.52);
            text-align: center;
            padding: var(--modal-spacing-lg);
            transition: border-color 0.25s, box-shadow 0.25s, background 0.25s;
        }

        .gg-context-normal {
            --gg-context-rgb: 151, 232, 81;
            --gg-context-accent: var(--gg-context-normal);
        }

        .gg-context-edit {
            --gg-context-rgb: 244, 197, 66;
            --gg-context-accent: var(--gg-context-edit);
        }

        .gg-context-pat {
            --gg-context-rgb: 56, 189, 248;
            --gg-context-accent: var(--gg-context-pat);
        }

        #gg-dialog-modal.gg-context-danger,
        .gg-context-danger {
            --gg-context-rgb: 239, 68, 68;
            --gg-context-accent: var(--gg-context-danger);
        }

        .gg-context-neutral {
            --gg-context-rgb: 168, 157, 224;
            --gg-context-accent: var(--gg-context-neutral);
        }

        #gg-meta-modal {
            z-index: 100000;
            width: min(var(--modal-window-width), calc(100vw - 32px));
            box-sizing: border-box;
            transition: all 0.3s ease-in-out;
        }

        #gg-meta-admin-modal {
            z-index: 100000;
            width: min(var(--modal-window-width), calc(100vw - 32px));
            box-sizing: border-box;
            text-align: left;
        }

        #gg-meta-admin-modal .gg-modal-header,
        #gg-meta-admin-modal .gg-form-label,
        #gg-meta-admin-modal .gg-form-hint {
            text-align: center;
        }

        #gg-dialog-modal {
            z-index: 100003;
            width: 360px;
            display: none;
            box-sizing: border-box;
        }

        #gg-about-modal {
            margin: 0;
            width: min(420px, calc(100vw - 32px));
            box-sizing: border-box;
            overscroll-behavior: contain;
        }
        #gg-about-modal::backdrop {
            background: rgba(0,0,0,0.4);
            backdrop-filter: blur(8px);
            -webkit-backdrop-filter: blur(8px);
        }
        #gg-about-modal .gg-modal-header { margin: 0; }
        #gg-about-modal .gg-modal-header::after { display: none; }
        #gg-about-modal .gg-credits {
            margin: 0;
            font-size: 0.76rem;
            line-height: 1.65;
            font-weight: 500;
            color: rgba(255,255,255,0.68);
        }
        #gg-about-modal .gg-credits a {
            color: rgba(255,255,255,0.68);
            text-decoration: none;
        }
        #gg-about-modal a:is(:hover, :focus-visible) { text-decoration: underline; }

        .gg-dialog-message {
            overflow-wrap: anywhere;
            max-height: 30vh;
            overflow: auto;
            color: rgba(255, 255, 255, 0.82);
            font-size: 0.86rem;
            font-weight: 500;
            line-height: 1.45;
            margin-bottom: var(--modal-section-gap);
            white-space: pre-wrap;
        }

        .gg-dialog-actions {
            display: flex;
            flex-wrap: wrap;
            gap: var(--modal-related-gap);
            margin-top: var(--modal-section-gap);
        }

        .gg-dialog-actions .gg-btn-primary,
        .gg-dialog-actions .gg-btn-secondary,
        .gg-dialog-actions .gg-btn-danger {
            margin-top: 0;
            flex: 1;
        }

        .gg-dialog-actions .gg-btn-primary:only-child,
        .gg-dialog-actions .gg-btn-secondary:only-child {
            flex: 0 0 100%;
        }

        .gg-dialog-actions #gg-dialog-edit {
            flex: 0 0 100%;
            min-width: 0;
        }

        .gg-dialog-actions.gg-meta-action-buttons {
            flex-direction: column;
        }

        .gg-dialog-actions.gg-meta-action-buttons .gg-btn-primary,
        .gg-dialog-actions.gg-meta-action-buttons .gg-btn-secondary,
        .gg-dialog-actions.gg-meta-action-buttons .gg-btn-danger {
            flex: 0 0 var(--modal-btn-height);
            width: 100%;
            height: var(--modal-btn-height);
            min-height: var(--modal-btn-height);
            max-height: var(--modal-btn-height);
        }

        .gg-dialog-actions.gg-meta-action-buttons #gg-dialog-edit {
            flex-basis: var(--modal-btn-height);
        }

        .gg-dialog-actions .gg-meta-action-divider {
            flex: 0 0 1px;
            width: 100%;
            margin: 2px 0;
            background: linear-gradient(
                90deg,
                transparent 0%,
                rgba(255, 255, 255, 0.08) 18%,
                rgba(255, 255, 255, 0.22) 50%,
                rgba(255, 255, 255, 0.08) 82%,
                transparent 100%
            );
        }

        #gg-dialog-edit .gg-dialog-edit-label {
            display: block;
            max-width: 100%;
            min-width: 0;
            overflow: hidden;
            text-overflow: ellipsis;
            white-space: nowrap;
        }

        .gg-modal-subview {
            transition: opacity 0.3s ease-in-out, transform 0.3s ease-in-out;
            opacity: 1;
            transform: translateX(0);
        }

        .gg-modal-subview.gg-hidden {
            display: none;
            opacity: 0;
            transform: translateX(20px);
        }

        #gg-settings-modal .gg-modal-container {
            z-index: 100001;
            width: min(var(--modal-window-width), calc(100vw - 32px));
            box-sizing: border-box;
        }

        /* Modal Header */
        .gg-modal-header {
            font-size: 1.1rem;
            font-weight: 800;
            color: #fff;
            margin-bottom: var(--modal-spacing-lg);
            text-align: center;
            letter-spacing: 0.02em;
        }

        .gg-context-surface .gg-modal-header::after {
            content: '';
            display: block;
            width: 36px;
            height: 2px;
            margin: 10px auto 0;
            border-radius: 999px;
            background: var(--gg-context-accent);
            box-shadow: 0 0 12px rgba(var(--gg-context-rgb), 0.5);
            opacity: 0.78;
        }

        /* Form Elements */
        .gg-form-group {
            margin-bottom: var(--modal-section-gap);
        }

        .gg-form-label {
            display: block;
            margin-bottom: var(--modal-related-gap);
            font-size: 0.75rem;
            color: rgba(255, 255, 255, 0.5);
            font-weight: 600;
            text-align: center;
        }

        .gg-form-input {
            width: 100%;
            padding: var(--modal-related-gap) var(--modal-section-gap);
            background: var(--modal-control-bg);
            border: 1px solid var(--modal-control-border);
            color: white;
            border-radius: var(--modal-control-radius);
            box-sizing: border-box;
            font-family: inherit;
            font-size: 0.95rem;
            font-weight: 400;
            text-align: center;
            transition: border-color 0.2s, background 0.2s;
        }

        .gg-form-input::placeholder {
            color: rgba(255, 255, 255, 0.4);
        }

        .gg-form-input:focus {
            outline: none;
            background: var(--modal-control-bg-active);
            border-color: rgba(var(--gg-context-rgb), 0.68);
            box-shadow: 0 0 0 2px rgba(var(--gg-context-rgb), 0.1);
        }

        textarea.gg-form-input {
            resize: vertical;
            min-height: 42px;
            text-align: center; /* Center horizontally like other inputs */
            /* Vertical centering handled by padding inherited from .gg-form-input */
        }

        #meta-desc,
        #gg-admin-meta-desc,
        #gg-admin-meta-note {
            text-align: left;
        }

        .gg-form-hint {
            font-size: 0.7rem;
            color: rgba(255, 255, 255, 0.4);
            margin-top: var(--modal-related-gap);
            font-weight: 400;
            text-align: center;
        }

        .gg-hidden-control {
            display: none;
        }

        .gg-pill-grid {
            display: flex;
            flex-wrap: wrap;
            justify-content: center;
            gap: 4px;
            margin-top: var(--modal-related-gap);
            text-align: center;
        }

        /* Buttons - GeoGuessr Green Style */
        .gg-btn-primary,
        .gg-btn-link-meta:not(.gg-btn-transfer-meta) {
            font-family: var(--default-font, inherit);
        }

        .gg-btn-primary {
            --gg-button-hover-scale: 1.02;
            --gg-button-active-scale: 0.99;
            background: var(--gg-primary-gradient);
            color: #fff;
            border: none;
            padding: var(--modal-related-gap) 0;
            padding-bottom: calc(var(--modal-related-gap) + 0.125rem);
            border-radius: var(--modal-btn-radius);
            cursor: pointer;
            width: 100%;
            font-weight: 800;
            font-size: var(--modal-btn-font-size);
            font-style: italic;
            line-height: 1;
            text-transform: uppercase;
            letter-spacing: 0.03em;
            margin-top: var(--modal-section-gap);
            transition: transform 0.15s, background 0.15s;
            box-shadow: var(--gg-primary-shadow);
            text-shadow: 0 0.0625rem 0.125rem #171235;
            will-change: transform;
            box-sizing: border-box;
            height: var(--modal-btn-height); /* Fixed height for consistency */
            display: flex;
            align-items: center;
            justify-content: center;
            user-select: none;
            -webkit-user-select: none;
            -webkit-tap-highlight-color: transparent;
            appearance: none;
            -webkit-appearance: none;
        }

        .gg-btn-primary:focus,
        .gg-btn-secondary:focus,
        .gg-btn-danger:focus {
            outline: none;
        }

        .gg-btn-primary:focus-visible {
            outline: none;
            box-shadow: 0 0 0 2px rgba(140, 212, 90, 0.35), 0 4px 12px rgba(0, 0, 0, 0.25);
        }

        .gg-btn-primary:hover {
            transform: scale(var(--gg-button-hover-scale));
        }

        .gg-btn-primary:active {
            transform: scale(var(--gg-button-active-scale));
        }

        /* Editing and GitHub-token-backed management actions */
        .gg-btn-primary.gg-btn-edit {
            background: var(--gg-edit-gradient);
            border-color: var(--gg-edit-yellow-dark);
            color: #fff;
        }

        .gg-btn-primary.gg-btn-edit:focus-visible {
            box-shadow: 0 0 0 2px rgba(244, 197, 66, 0.35), 0 4px 12px rgba(0, 0, 0, 0.25);
        }

        .gg-btn-primary.gg-btn-edit:hover {
            background: linear-gradient(180deg, #ffd766 0%, #e8b733 100%);
            color: #fff;
        }

        .gg-btn-primary:disabled,
        .gg-btn-secondary:disabled,
        .gg-btn-danger:disabled,
        .gg-btn-link-meta:disabled,
        .gg-resize-control-btn:disabled,
        #gg-meta-add-btn:disabled,
        #gg-meta-admin-btn:disabled,
        #gg-settings-btn:disabled {
            opacity: 0.58;
            cursor: wait;
            transform: none;
            pointer-events: none;
        }

        .gg-btn-secondary {
            background: var(--modal-control-bg);
            color: rgba(255, 255, 255, 0.7);
            border: 1px solid var(--modal-control-border);
            padding: var(--modal-related-gap) 0;
            cursor: pointer;
            margin-top: var(--modal-section-gap);
            width: 100%;
            font-size: var(--modal-btn-font-size);
            font-weight: 700;
            line-height: 1;
            border-radius: var(--modal-btn-radius); /* Match primary button */
            transition: background 0.2s, color 0.2s;
            box-sizing: border-box;
            height: var(--modal-btn-height); /* Fixed height for consistency */
            display: flex;
            align-items: center;
            justify-content: center;
            text-transform: uppercase; /* Match layout style */
            letter-spacing: 0.03em;
            user-select: none;
            -webkit-user-select: none;
            -webkit-tap-highlight-color: transparent;
            appearance: none;
            -webkit-appearance: none;
        }

        .gg-btn-secondary:focus-visible {
            outline: none;
            box-shadow: 0 0 0 2px rgba(150, 140, 200, 0.35);
        }

        .gg-btn-secondary:hover {
            background: var(--modal-control-bg-active);
            color: #fff;
        }

        .gg-btn-danger {
            background: transparent;
            color: var(--gg-danger-red);
            border: none;
            padding: var(--modal-related-gap) 0;
            border-radius: var(--modal-btn-radius); /* Match primary button */
            cursor: pointer;
            width: 100%;
            font-size: var(--modal-btn-font-size);
            font-weight: 700;
            line-height: 1;
            text-transform: uppercase;
            letter-spacing: 0.04em;
            transition: background 0.2s, color 0.2s;
            box-sizing: border-box;
            box-shadow: inset 0 0 0 2px var(--gg-danger-red);
            height: var(--modal-btn-height); /* Fixed height for consistency */
            display: flex;
            align-items: center;
            justify-content: center;
            user-select: none;
            -webkit-user-select: none;
            -webkit-tap-highlight-color: transparent;
            appearance: none;
            -webkit-appearance: none;
        }

        .gg-btn-danger:focus-visible {
            outline: none;
            box-shadow: inset 0 0 0 2px var(--gg-danger-red), inset 0 0 0 4px rgba(239, 68, 68, 0.3);
        }

        .gg-btn-danger:hover {
            background: var(--gg-danger-red-soft);
            box-shadow: inset 0 0 0 2px var(--gg-danger-red);
        }

        .gg-mode-option {
            position: relative;
            display: flex;
        }

        .gg-mode-option input {
            position: absolute;
            inset: 0;
            margin: 0;
            width: 100%;
            height: 100%;
            opacity: 0;
            cursor: pointer;
        }

        .gg-mode-option .gg-option-pill {
            padding: 5px 12px;
        }

        .gg-mode-option input:focus-visible + .gg-option-pill {
            outline: 2px solid var(--gg-context-accent);
            outline-offset: 2px;
        }

        .gg-layout-buttons {
            display: flex;
            flex-wrap: wrap;
            gap: var(--modal-related-gap);
        }

        .gg-layout-buttons button {
            flex: 1 1 180px;
            margin-top: 0;
        }

        #gg-resize-duels:disabled {
            opacity: 0.4;
            filter: grayscale(1);
            cursor: not-allowed;
            pointer-events: auto;
            background: var(--modal-control-bg);
            color: rgba(255, 255, 255, 0.7);
        }

        #gg-save-settings {
            margin-top: 0;
        }

        #meta-details-btn {
            margin-top: 0;
        }

        /* Divider */
        .gg-modal-divider {
            border: 0;
            height: 1px;
            background: linear-gradient(
                90deg,
                transparent 0%,
                rgba(255, 255, 255, 0.06) 18%,
                rgba(var(--gg-context-rgb), 0.28) 50%,
                rgba(255, 255, 255, 0.06) 82%,
                transparent 100%
            );
            margin: var(--modal-section-gap) 0;
        }

        .gg-modal-divider + .gg-btn-primary,
        .gg-modal-divider + .gg-btn-secondary,
        .gg-modal-divider + .gg-btn-danger,
        .gg-modal-divider + .gg-selection-actions,
        .gg-modal-divider + .gg-admin-actions {
            margin-top: 0;
        }

        /* Existing Metas List */
        #gg-existing-metas {
            height: 150px;
            overflow-y: auto;
            scrollbar-width: thin;
            scrollbar-color: rgba(255,255,255,0.2) transparent;
            width: 100%;
            background: var(--modal-control-bg);
            border: 1px solid var(--modal-control-border);
            border-radius: var(--modal-control-radius);
            box-sizing: border-box;
            margin-top: var(--modal-related-gap);
        }

        .gg-meta-list-item {
            display: flex;
            justify-content: space-between;
            align-items: center;
            padding: var(--modal-related-gap) var(--modal-section-gap);
            border-bottom: 1px solid rgba(255,255,255,0.06);
        }

        .gg-list-load-more {
            width: 100%;
            min-height: 36px;
            border: 0;
            border-top: 1px solid rgba(255,255,255,0.06);
            background: transparent;
            color: rgba(255,255,255,0.58);
            cursor: pointer;
            font: inherit;
            font-size: 11px;
            overflow-anchor: none;
        }

        .gg-list-load-more:hover,
        .gg-list-load-more:focus-visible {
            color: #fff;
            background: rgba(255,255,255,0.05);
            outline: none;
        }

        .gg-meta-list-main {
            display: flex;
            align-items: baseline;
            gap: 4px;
            flex: 1;
            overflow: hidden;
            min-height: 100%;
        }

        .gg-meta-list-item:last-child {
            border-bottom: none;
        }

        .gg-list-empty-state {
            padding: var(--modal-related-gap) 0;
        }

        .gg-meta-list-title {
            font-size: 0.8rem;
            font-weight: 600;
            color: #fff;
            white-space: nowrap;
            line-height: 1;
            overflow: hidden;
            text-overflow: ellipsis;
            padding: 0 4px;
            min-width: 0;
        }

        .gg-scope-static {
            flex: none;
            padding: 1px 6px;
            border-radius: 12px;
            font-size: 0.65rem;
            font-weight: 600;
            border: 1px solid;
            white-space: nowrap;
            line-height: 1;
            background: rgba(96, 165, 250, 0.24);
            border-color: rgba(147, 197, 253, 0.62);
            color: #e8f3ff;
            box-shadow: inset 0 1px 0 rgba(255,255,255,0.08), 0 2px 4px rgba(0,0,0,0.24);
        }

        .gg-modal-header-with-back {
            position: relative;
            display: block;
        }

        .gg-modal-back-btn {
            background: none;
            border: none;
            color: rgba(255,255,255,0.5);
            cursor: pointer;
            position: absolute;
            left: 0;
            top: 0;
            transform: none;
            display: flex;
            align-items: center;
            padding: 0;
        }

        .gg-admin-meta-list {
            height: 260px;
            overflow-y: auto;
            scrollbar-width: thin;
            scrollbar-color: rgba(255,255,255,0.2) transparent;
            width: 100%;
            background: var(--modal-control-bg);
            border: 1px solid var(--modal-control-border);
            border-radius: var(--modal-control-radius);
            box-sizing: border-box;
            margin-top: var(--modal-related-gap);
        }

        #gg-meta-admin-modal.gg-reviewing-duplicates {
            --modal-window-width: 760px;
            overflow: clip;
        }
        .gg-reviewing-duplicates #gg-admin-main-view:not(.gg-hidden) {
            display: grid;
            grid-template-rows: auto minmax(0, 1fr) auto auto;
            /* Reserve the modal padding and both border pixels. */
            max-height: calc(85vh - 2 * var(--modal-spacing-lg) - 2px);
        }
        .gg-reviewing-duplicates .gg-admin-controls,
        .gg-reviewing-duplicates #gg-admin-duplicates,
        #gg-meta-admin-modal:not(.gg-reviewing-duplicates) .gg-review-header,
        .gg-reviewing-duplicates .gg-manage-header { display: none; }
        .gg-reviewing-duplicates #gg-admin-meta-list {
            height: min(65vh, 680px);
            max-height: 100%;
            min-height: 0;
            overscroll-behavior: contain;
            padding: 0 14px;
            margin-top: 0;
        }
        #gg-review-count { margin-left: 6px; color: #aaa7cf; font-size: 0.9rem; }
        #gg-review-history {
            position: absolute;
            right: 0;
            top: 0;
            display: flex;
            align-items: center;
            gap: 6px;
            padding: 2px;
            border: 0;
            background: none;
            color: #c5c1e2;
            font: inherit;
            font-size: 0.8rem;
            cursor: pointer;
        }
        #gg-review-history[hidden] { display: none; }
        #gg-review-history:hover { color: #fff; }
        @media (max-width: 520px) {
            #gg-review-history { position: static; margin: 6px auto 0; }
        }
        .gg-duplicate-pair {
            display: grid;
            grid-template-columns: repeat(6, minmax(0, 1fr));
            column-gap: 12px;
            padding: 12px;
            margin: 14px 0;
            background: var(--modal-control-bg);
            border-radius: var(--modal-control-radius);
            text-align: left;
        }
        .gg-duplicate-pair section {
            display: grid;
            grid-row: 1 / 5;
            grid-column: 1 / 4;
            grid-template-columns: subgrid;
            grid-template-rows: subgrid;
            overflow-wrap: anywhere;
        }
        .gg-duplicate-pair section:last-of-type { grid-column: 4 / 7; }
        .gg-duplicate-pair section > * { grid-column: 1 / -1; }
        .gg-duplicate-pair .gg-meta-image {
            width: 100%;
            align-self: start;
        }
        .gg-duplicate-pair .gg-meta-description {
            grid-row: 3;
            margin-bottom: 14px;
        }
        .gg-duplicate-note { margin-top: 6px; white-space: pre-line; opacity: 0.8; }
        .gg-duplicate-pair button {
            grid-row: 4;
            height: 34px;
            margin: 0;
            font-size: 0.78rem;
        }
        .gg-duplicate-pair section:first-of-type button { grid-column: 1 / 3; }
        .gg-duplicate-pair section:last-of-type button { grid-column: 2 / 4; }
        .gg-duplicate-pair [data-both] {
            grid-column: 3 / 5;
            z-index: 1;
            background: #302d50;
            color: #fff;
        }
        .gg-duplicate-pair [data-both]:hover { background: #443f6a; }
        @media (max-width: 520px) {
            .gg-duplicate-pair, .gg-duplicate-pair section {
                display: flex;
                flex-direction: column;
            }
            .gg-duplicate-pair { gap: 12px; }
        }

        .gg-admin-meta-item {
            cursor: default;
            gap: var(--modal-related-gap);
            transition: background 0.2s;
        }

        .gg-admin-meta-item .gg-meta-list-main {
            min-width: 0;
            padding-right: var(--modal-related-gap);
        }

        .gg-admin-controls {
            margin-bottom: 8px;
        }

        .gg-admin-sort-control {
            display: flex;
            align-items: center;
            justify-content: center;
            gap: 2px;
            margin-top: 6px;
        }

        .gg-admin-sort-control .gg-form-label {
            margin: 0;
            color: rgba(255, 255, 255, 0.45);
            font-size: 0.72rem;
            letter-spacing: 0.02em;
            white-space: nowrap;
        }

        .gg-admin-sort-select-wrap {
            position: relative;
            display: inline-flex;
            align-items: center;
        }

        .gg-admin-sort-select-wrap::after {
            content: '';
            position: absolute;
            right: 10px;
            top: calc(50% - 4px);
            width: 6px;
            height: 6px;
            border-right: 1.5px solid rgba(255, 255, 255, 0.65);
            border-bottom: 1.5px solid rgba(255, 255, 255, 0.65);
            pointer-events: none;
            transform: rotate(45deg);
            transition: border-color 0.2s;
        }

        .gg-admin-sort-select {
            width: auto;
            padding: 3px 22px 3px 4px;
            background: transparent;
            border: 0;
            border-radius: var(--modal-control-radius);
            cursor: pointer;
            color: rgba(255, 255, 255, 0.9);
            font-size: 0.8rem;
            text-align: left;
            appearance: none;
            -webkit-appearance: none;
        }

        .gg-admin-sort-select:focus,
        .gg-admin-sort-select:focus-visible {
            outline: none;
            background: transparent;
            border: 0;
            box-shadow: none;
        }

        .gg-admin-sort-select-wrap:focus-within::after {
            border-color: rgba(200, 190, 255, 0.95);
        }

        .gg-admin-details-grid {
            display: block;
        }

        .gg-admin-details-grid .gg-form-group {
            margin-bottom: var(--modal-section-gap);
        }

        #gg-manage-token:enabled { cursor: pointer; }
        #gg-manage-token:enabled:hover { background: var(--modal-control-bg-active); }

        #gg-settings-modal .gg-settings-pat-group {
            --gg-context-rgb: 56, 189, 248;
            --gg-context-accent: var(--gg-context-pat);
        }

        #meta-details-view > .gg-form-group:not(:last-of-type),
        .gg-admin-details-grid > .gg-form-group:not(:last-child) {
            position: relative;
            padding-bottom: var(--modal-section-gap);
        }

        #meta-details-view > .gg-form-group:not(:last-of-type)::after,
        .gg-admin-details-grid > .gg-form-group:not(:last-child)::after {
            content: '';
            position: absolute;
            right: 0;
            bottom: 0;
            left: 0;
            height: 1px;
            background: linear-gradient(
                90deg,
                transparent 0%,
                rgba(255, 255, 255, 0.06) 18%,
                rgba(var(--gg-context-rgb), 0.24) 50%,
                rgba(255, 255, 255, 0.06) 82%,
                transparent 100%
            );
        }

        .gg-admin-actions {
            display: flex;
            flex-direction: column;
            gap: var(--modal-related-gap);
            margin-top: var(--modal-section-gap);
        }

        .gg-admin-actions .gg-btn-primary,
        .gg-admin-actions .gg-btn-secondary,
        .gg-admin-actions .gg-btn-danger {
            margin-top: 0;
        }

        .gg-admin-linked-locations {
            width: 100%;
            box-sizing: border-box;
        }

        .gg-admin-location-item {
            width: 100%;
            display: flex;
            align-items: center;
            gap: var(--modal-related-gap);
            border: none;
            background: transparent;
            color: rgba(255,255,255,0.88);
            cursor: pointer;
            font: inherit;
            font-size: 0.75rem;
            font-weight: 600;
            line-height: 1.25;
            text-align: left;
            padding: var(--modal-related-gap) var(--modal-section-gap);
            border-radius: var(--modal-control-radius);
            transition: background 0.15s;
        }

        .gg-admin-location-item:hover,
        .gg-admin-location-item:focus-visible {
            background: rgba(255,255,255,0.05);
            outline: none;
        }

        .gg-admin-location-pin,
        .gg-admin-location-external {
            width: 14px;
            height: 14px;
            flex: 0 0 14px;
            opacity: 0.42;
            transition: opacity 0.15s;
        }

        .gg-admin-location-label {
            flex: 1;
            min-width: 0;
        }

        .gg-admin-location-external {
            opacity: 0.28;
        }

        .gg-admin-location-item:hover .gg-admin-location-pin,
        .gg-admin-location-item:hover .gg-admin-location-external,
        .gg-admin-location-item:focus-visible .gg-admin-location-pin,
        .gg-admin-location-item:focus-visible .gg-admin-location-external {
            opacity: 0.85;
        }

        .gg-selection-actions {
            display: flex;
            flex-direction: column;
            gap: var(--modal-related-gap);
            margin-top: 0;
        }

        #gg-link-selected-btn {
            width: 100%;
            margin-top: 0;
            margin-bottom: 0;
        }

        #gg-link-selected-btn:disabled {
            cursor: not-allowed;
            pointer-events: auto;
            box-shadow: none;
        }

        .gg-btn-link-meta {
            --gg-button-hover-scale: 1.05;
            --gg-button-active-scale: 0.975;
            display: inline-flex;
            align-items: center;
            justify-content: center;
            background: var(--gg-primary-gradient);
            color: #fff;
            border: none;
            padding: 4px 10px calc(4px + 0.125rem);
            border-radius: 12px;
            cursor: pointer;
            font-size: 0.7rem;
            font-weight: 800;
            font-style: italic;
            line-height: 1;
            text-transform: uppercase;
            letter-spacing: 0.03em;
            transition: transform 0.15s, background 0.15s;
            box-shadow: var(--gg-primary-shadow);
            text-shadow: 0 0.0625rem 0.125rem #171235;
            will-change: transform;
            flex-shrink: 0;
            user-select: none;
            -webkit-user-select: none;
        }

        .gg-btn-link-meta:focus {
            outline: none;
        }

        .gg-btn-link-meta:focus-visible {
            outline: none;
            box-shadow: 0 0 0 2px rgba(140, 212, 90, 0.35), 0 2px 6px rgba(0, 0, 0, 0.25);
        }

        .gg-btn-link-meta:hover {
            transform: scale(var(--gg-button-hover-scale));
        }

        .gg-btn-link-meta:active {
            transform: scale(var(--gg-button-active-scale));
        }

        .gg-btn-link-meta.gg-selected {
            background: var(--gg-primary-green);
            border-color: var(--gg-primary-border);
        }

        .gg-btn-link-meta.gg-btn-admin-edit {
            background: var(--gg-edit-gradient);
            border-color: var(--gg-edit-yellow-dark);
            color: #fff;
        }

        .gg-btn-link-meta.gg-btn-admin-edit:focus-visible {
            box-shadow: 0 0 0 2px rgba(244, 197, 66, 0.35), 0 2px 6px rgba(0, 0, 0, 0.25);
        }

        .gg-btn-link-meta.gg-btn-admin-edit:hover {
            background: linear-gradient(180deg, #ffd766 0%, #e8b733 100%);
        }

        .gg-btn-link-meta.gg-btn-transfer-meta {
            background: transparent;
            border: 1px solid var(--gg-danger-red);
            color: var(--gg-danger-red);
            box-shadow: none;
            text-shadow: none;
        }

        .gg-btn-link-meta.gg-btn-transfer-meta:focus-visible {
            box-shadow: 0 0 0 2px rgba(239, 68, 68, 0.3);
        }

        .gg-btn-link-meta.gg-btn-transfer-meta:hover {
            background: var(--gg-danger-red-soft);
        }

        .gg-meta-linked-indicator {
            display: inline-flex;
            align-items: center;
            justify-content: center;
            min-width: 58px;
            padding: 4px 10px;
            border: 1px solid rgba(140, 212, 90, 0.5);
            border-radius: 12px;
            background: rgba(140, 212, 90, 0.16);
            color: #bdf29a;
            font-size: 0.7rem;
            font-weight: 800;
            font-style: italic;
            line-height: 1;
            text-transform: uppercase;
            letter-spacing: 0.03em;
            flex-shrink: 0;
            user-select: none;
            -webkit-user-select: none;
        }

        /* JSON Output */
        #gg-json-output {
            margin-top: var(--modal-section-gap);
            background: var(--modal-control-bg-active);
            padding: var(--modal-related-gap);
            border-radius: var(--modal-control-radius);
            font-family: monospace;
            font-size: 0.7rem;
            color: #6f6;
            white-space: pre-wrap;
            display: none;
            word-break: break-all;
        }

        /* Hide reaction wheel when HUD is active */
        body.gg-hud-active button.styles_hudButton__kzfFK.styles_sizeSmall__O7Bw_.styles_roundBoth__hcuEN {
            display: none !important;
        }

        /* Backdrop */
        #gg-modal-backdrop {
            position: fixed;
            top: 0;
            left: 0;
            width: 100%;
            height: 100%;
            background: rgba(0, 0, 0, 0.4);
            backdrop-filter: blur(8px);
            -webkit-backdrop-filter: blur(8px);
            z-index: 99999;
            display: none;
            opacity: 0;
            transition: opacity 0.3s;
        }

        #gg-modal-backdrop.gg-visible {
            display: block;
            opacity: 1;
        }

        .gg-modal-background-blurred {
            filter: blur(4px);
            pointer-events: none;
        }

        /* Preview Popup */
        #gg-meta-preview-popup {
            position: fixed;
            width: 280px;
            background: rgba(0, 0, 0, 0.95);
            border: 1px solid rgba(255, 255, 255, 0.2);
            border-radius: 12px;
            padding: 12px;
            z-index: 100002; /* Above modal */
            pointer-events: none; /* Don't interfere with mouse */
            opacity: 0;
            transform: translateX(-10px);
            transition: opacity 0.2s, transform 0.2s;
            box-shadow: 0 4px 16px rgba(0,0,0,0.5);
            display: flex;
            flex-direction: column;
            color: #fff; /* Ensure text is white */
        }

        #gg-meta-preview-popup.gg-visible {
            opacity: 1;
            transform: translateX(0);
        }

        #gg-meta-preview-popup.gg-image-url-preview {
            padding: 6px;
        }

        #gg-meta-preview-popup .gg-meta-image {
            width: 100%;
            height: 140px; /* Fixed height */
            object-fit: contain;
            border-radius: 6px;
            margin-bottom: 8px;
            background: rgba(255,255,255,0.1); /* Placeholder bg */
        }

        #gg-meta-preview-popup.gg-image-url-preview .gg-meta-image {
            height: auto;
            max-height: min(420px, calc(100vh - 48px));
            object-fit: contain;
            margin-bottom: 0;
        }

        #gg-meta-preview-popup .gg-meta-item-title {
            font-size: 0.95rem;
            margin-bottom: 4px;
            font-weight: 800;
            color: #fff;
        }

        #gg-meta-preview-popup .gg-meta-description {
            font-size: 0.75rem;
            color: rgba(255, 255, 255, 0.9); /* Explicit color */
            margin-bottom: 6px;
            line-height: 1.4;
            max-height: 80px;
            overflow: hidden;
            display: -webkit-box;
            -webkit-line-clamp: 4;
            -webkit-box-orient: vertical;
        }

        #gg-meta-preview-popup .gg-meta-description:last-child {
            margin-bottom: 0;
        }

        /* Triangle Pointer (Right side) - Rotated Square Method */
        #gg-meta-preview-popup::after {
            content: "";
            position: absolute;
            top: 50%;
            right: -7px; /* Half of width protrudes */
            margin-top: -6px;
            width: 12px;
            height: 12px;
            background: rgba(0, 0, 0, 0.95);
            border-top: 1px solid rgba(255, 255, 255, 0.2);
            border-right: 1px solid rgba(255, 255, 255, 0.2);
            transform: rotate(45deg);
        }
    `;

    // GeoGuessr can replace parts of the document during client-side navigation.
    // Reattach the original nodes so their listeners and modal state survive.
    const uiNodes = [];
    let hudStyle = null;

    function mountModal(node) {
        // Keep typing inside the tool from triggering game shortcuts.
        for (const type of ['keydown', 'keypress', 'keyup']) {
            node.addEventListener(type, event => {
                if (event.target.matches?.('input, textarea, select')) event.stopPropagation();
            });
        }
        mountUiNode(node);
    }

    function mountUiNode(node) {
        node.addEventListener?.('click', event => {
            if (!event.isTrusted) event.stopImmediatePropagation();
        }, true);
        uiNodes.push(node);
        document.body.appendChild(node);
    }

    function restoreUiNodes() {
        if (!document.body) return;
        if (hudStyle && !hudStyle.isConnected) {
            (document.head || document.documentElement).appendChild(hudStyle);
        }
        if (layoutFrame && !layoutFrame.isConnected) document.body.appendChild(layoutFrame);
        let restoredHud = false;
        for (const node of uiNodes) {
            if (node.isConnected) continue;
            document.body.appendChild(node);
            if (node.id === 'gg-meta-hud') restoredHud = true;
        }
        if (restoredHud) refreshDisplay();
    }

    function addStyles() {
        const style = document.createElement('style');
        hudStyle = style;
        style.innerText = STYLES;
        (document.head || document.documentElement).appendChild(style);
    }

    function getHudMode(path) {
        if (/^\/game\/[^/]+\/?$/.test(path)) return 'maps';
        // Duels can run on a match URL or inside the matchmaking page.
        if (/^\/(?:team-)?duels\/[^/]+\/?$/.test(path)) return 'duels';
        if (/^\/multiplayer\/(?:duels|teams|unranked-teams)\/?$/.test(path)) return 'duels';
        if (/^\/(?:steam\/)?quickplay\/(?:team-)?duels\/?$/.test(path)) return 'duels';
        return null;
    }

    function getHudLayout(mode) {
        try {
            const savedSize = JSON.parse(localStorage.getItem(HUD_LAYOUT_KEYS[mode]) || 'null');
            if (
                savedSize &&
                Number.isFinite(savedSize.width) &&
                Number.isFinite(savedSize.height) &&
                savedSize.width >= HUD_MIN_WIDTH &&
                savedSize.height >= HUD_MIN_HEIGHT
            ) {
                return savedSize;
            }
        } catch (err) {
            console.warn('[Geoguessr Meta] Invalid saved HUD size:', err);
        }

        return mode === 'duels' ? { width: 300, height: 360, left: 16, top: 112 } : null;
    }

    function applyHudLayout(hud, layout) {
        const { width, height, left, top } = layout || {};
        hud.style.width = width ? `${width}px` : '';
        hud.style.height = height ? `${height}px` : '';
        hud.style.maxWidth = 'calc(100vw - 16px)';
        hud.style.maxHeight = height ? 'calc(100vh - 16px)' : '';
        // Keep the entire HUD reachable when the viewport shrinks.
        hud.style.left = Number.isFinite(left) ? `clamp(8px, ${left}px, 100vw - ${width + 8}px)` : '';
        hud.style.top = Number.isFinite(top) ? `clamp(8px, ${top}px, 100vh - ${height + 8}px)` : '';
    }

    function getCurrentHudLayout(hud) {
        const { width, height, left, top } = hud.getBoundingClientRect();
        return {
            width: Math.max(HUD_MIN_WIDTH, Math.round(width)),
            height: Math.max(HUD_MIN_HEIGHT, Math.round(height)),
            left: Math.round(left),
            top: Math.round(top)
        };
    }

    function syncHudLayout(hud) {
        const mode = editingLayout || getHudMode(window.location.pathname) || 'maps';
        if (mode === displayedLayout) return;
        applyHudLayout(hud, getHudLayout(mode));
        displayedLayout = mode;
    }

    function getSettingsTokenValue() {
        // Credentials must never use readStoredValue's page-storage fallback.
        if (typeof GM_getValue !== 'function') return '';
        const value = GM_getValue(GITHUB_TOKEN_STORAGE_KEY, '');
        return typeof value === 'string' ? value.trim() : '';
    }

    function hasSavedGitHubToken() {
        return Boolean(getSettingsTokenValue());
    }

    function canManageToken() {
        return typeof GM_getValue === 'function' && typeof GM_setValue === 'function' &&
            typeof GM_deleteValue === 'function';
    }

    function updateTokenStatus() {
        const button = document.getElementById('gg-manage-token');
        if (!button) return;
        button.disabled = !canManageToken();
        button.textContent = button.disabled ? 'Token storage unavailable'
            : hasSavedGitHubToken() ? 'Token saved · Change or remove…' : 'Enter GitHub token…';
    }

    function manageGitHubToken() {
        if (!canManageToken()) return;
        const saved = hasSavedGitHubToken();
        const message = saved
            ? 'Enter a replacement GitHub token, leave empty to remove it, or cancel to keep it.'
            : 'Enter a GitHub token for BetterMetas.';
        const input = window.prompt(message + ' Your input is visible. OK saves immediately.', '');
        if (input === null) return;
        const value = input.trim();
        if (value) GM_setValue(GITHUB_TOKEN_STORAGE_KEY, value);
        else if (saved) GM_deleteValue(GITHUB_TOKEN_STORAGE_KEY);
        else return;
        updateTokenStatus();
        updateAdminButtonVisibility();
        if (currentPanoid) refreshDisplay();
        if (value && mutationQueue.length && !queueRunning) void processMutationQueue();
    }

    function configureTokenStorage() {
        if (typeof GM_getValue !== 'function' || typeof GM_setValue !== 'function') return;
        // Only retire the old copy after confirming the manager stored it.
        const legacy = localStorage.getItem(GITHUB_TOKEN_STORAGE_KEY)?.trim();
        if (legacy) {
            if (!hasSavedGitHubToken()) GM_setValue(GITHUB_TOKEN_STORAGE_KEY, legacy);
            if (hasSavedGitHubToken()) localStorage.removeItem(GITHUB_TOKEN_STORAGE_KEY);
        }
        if (typeof GM_registerMenuCommand !== 'function') return;
        GM_registerMenuCommand('BetterMetas: Manage GitHub token', manageGitHubToken);
    }

    function updateAdminButtonVisibility() {
        const adminButton = document.getElementById('gg-meta-admin-btn');
        if (!adminButton) return;

        adminButton.style.display = hasSavedGitHubToken() ? 'flex' : 'none';
    }

    function getAdminMetaSource(metaId) {
        const isUser = userMetaIds.has(metaId);
        const isSystem = systemMetaIds.has(metaId);
        if (isUser && isSystem) return 'both';
        if (isUser) return 'user';
        if (isSystem) return metaId.startsWith('meta_alm_') ? 'alm' : 'system';
        return 'unknown';
    }

    function getAdminMetaSourceLabel(source) {
        if (source === 'both') return 'User + Plonkit';
        if (source === 'user') return 'User';
        if (source === 'alm') return 'ALM';
        if (source === 'system') return 'Plonkit';
        return 'Unknown';
    }

    function indexMetaLocations(system, user) {
        const byMeta = new Map();
        function add(map, source) {
            for (const [panoid, entry] of Object.entries(map || {})) {
                for (const id of new Set(getLocationMetaIds(entry))) {
                    if (!byMeta.has(id)) byMeta.set(id, { panoids: new Set(), user: 0, system: 0 });
                    const links = byMeta.get(id);
                    links.panoids.add(panoid);
                    links[source]++;
                }
            }
        }
        add(system, 'system');
        add(user, 'user');
        return byMeta;
    }

    function getMetaLocationIndex() {
        // Local edits, rollback and remote loads replace the affected map.
        if (locationIndex?.system !== systemLocationMap || locationIndex?.user !== userLocationMap) {
            locationIndex = {
                system: systemLocationMap, user: userLocationMap,
                byMeta: indexMetaLocations(systemLocationMap, userLocationMap)
            };
        }
        return locationIndex.byMeta;
    }

    function getAdminMetaLocationCounts(metaId) {
        const links = getMetaLocationIndex().get(metaId);
        return { user: links?.user ?? 0, system: links?.system ?? 0, total: links?.panoids.size ?? 0 };
    }

    function normalizeSystemMetaTree(value) {
        if (!Array.isArray(value)) return [];
        return value
            .filter(country => country && typeof country === 'object' && !Array.isArray(country))
            .map(country => ({
                ...country,
                metas: normalizeMetaList(country.metas)
            }));
    }

    function updateMetaInSystemTree(tree, metaId, updateMeta) {
        let found = false;
        const updatedTree = tree.map(country => {
            const metas = (country.metas || []).map(meta => {
                if (meta.id !== metaId) return meta;
                found = true;
                return updateMeta(meta);
            });
            return { ...country, metas };
        });

        if (!found) throw new Error(`Meta not found in ${metaId.startsWith('meta_alm_') ? ALM_METAS_FILE : SYSTEM_METAS_FILE}: ${metaId}`);
        return updatedTree;
    }

    function removeMetaFromSystemTree(tree, metaId) {
        return tree.map(country => ({
            ...country,
            metas: (country.metas || []).filter(meta => meta.id !== metaId)
        }));
    }

    function removeMetaIdFromLocationEntries(locations, metaId) {
        let changed = false;
        Object.keys(locations || {}).forEach(panoid => {
            const entry = normalizeLocationEntry(locations[panoid]);
            if (!entry) return;
            const filteredMetaIds = entry.metas.filter(id => id !== metaId);
            if (filteredMetaIds.length === entry.metas.length) return;

            changed = true;
            if (filteredMetaIds.length === 0) {
                delete locations[panoid];
            } else {
                locations[panoid] = { ...entry, metas: filteredMetaIds };
            }
        });
        return changed;
    }

    function replaceMetaIdInLocationEntries(locations, fromMetaId, toMetaId) {
        let changed = false;
        Object.keys(locations || {}).forEach(panoid => {
            const entry = normalizeLocationEntry(locations[panoid]);
            if (!entry) return;
            const currentMetaIds = entry.metas;
            if (!currentMetaIds.includes(fromMetaId)) return;

            changed = true;
            const replacedMetaIds = [];
            currentMetaIds.forEach(id => {
                const nextId = id === fromMetaId ? toMetaId : id;
                if (!replacedMetaIds.includes(nextId)) replacedMetaIds.push(nextId);
            });
            locations[panoid] = { ...entry, metas: replacedMetaIds };
        });
        return changed;
    }

    function renderSubregionField(id) {
        return `<div class="gg-form-group gg-hidden-control" id="${id}-group">
            <label class="gg-form-label" for="${id}">Subregions</label>
            <textarea class="gg-form-input" id="${id}" rows="2" placeholder="Nouvelle-Aquitaine / Gironde"></textarea>
            <div class="gg-form-hint">Enter one Region / Subregion per line, within the same country.</div>
        </div>`;
    }

    function showSubregionField(id, scope) {
        document.getElementById(id + '-group').classList.toggle('gg-hidden-control', scope !== 'subregion');
    }

    function parseSubregions(text) {
        const lines = text.split(/\r?\n/).filter(line => line.trim());
        const areas = [];
        for (const line of lines) {
            const parts = line.split('/').map(value => value.trim());
            if (parts.length !== 2 || !parts.every(Boolean)) return null;
            const [region, name] = parts;
            if (placeMatches(region, name, 'region')) return null;
            areas.push({ region, name });
        }
        return areas.length ? areas : null;
    }

    function applyScopeSelection(meta, scope, field) {
        if (scope === 'subregion') {
            const areas = parseSubregions(document.getElementById(field).value);
            if (!areas || !meta.country || meta.country === 'Unknown') return false;
            meta.scope = 'region';
            meta.subregions = areas;
        } else {
            meta.scope = scope;
            delete meta.subregions;
        }
        return true;
    }

    function selectScopePill(container, inputId, subregionsId, scope) {
        const input = document.getElementById(inputId);
        if (!container || !input) return;
        input.value = scope;
        showSubregionField(subregionsId, scope);
        container.querySelectorAll('.gg-option-pill').forEach(pill => {
            pill.classList.toggle('gg-selected', pill.dataset.value === scope);
        });
    }

    function setAdminScopeSelection(scope) {
        selectScopePill(document.getElementById('gg-admin-scope-presets'),
            'gg-admin-meta-scope', 'gg-admin-subregions', normalizeScope(scope));
    }

    function updateAdminImagePreview() {
        const imageInput = document.getElementById('gg-admin-meta-image');
        if (imageInput?.matches(':hover')) showAdminImageUrlPreview();
    }

    function showAdminImageUrlPreview() {
        const imageInput = document.getElementById('gg-admin-meta-image');
        const previewPopup = document.getElementById('gg-meta-preview-popup');
        const modal = document.getElementById('gg-meta-admin-modal');
        if (!imageInput || !previewPopup || !modal) return;

        const safeUrl = getSafeImageUrl(imageInput.value);
        if (!safeUrl) {
            hideAdminImageUrlPreview();
            return;
        }

        delete previewPopup.dataset.ggPreviewCleanupId;
        previewPopup.dataset.ggPreviewMode = 'image-url';
        previewPopup.classList.add('gg-image-url-preview');
        previewPopup.innerHTML = renderMetaImage(safeUrl);
        previewPopup.querySelector('img')?.addEventListener('load', positionAdminImageUrlPreview, { once: true });
        previewPopup.querySelector('img')?.addEventListener('error', hideAdminImageUrlPreview, { once: true });
        positionAdminImageUrlPreview();
    }

    function positionAdminImageUrlPreview() {
        const imageInput = document.getElementById('gg-admin-meta-image');
        const previewPopup = document.getElementById('gg-meta-preview-popup');
        const modal = document.getElementById('gg-meta-admin-modal');
        if (!imageInput || !previewPopup || !modal) return;

        const modalRect = modal.getBoundingClientRect();
        const inputRect = imageInput.getBoundingClientRect();
        const leftPos = Math.max(8, modalRect.left - 290);

        previewPopup.style.left = `${leftPos}px`;
        previewPopup.classList.add('gg-visible');

        const height = previewPopup.offsetHeight;
        const adjustedTop = Math.min(
            Math.max(8, inputRect.top + (inputRect.height / 2) - (height / 2)),
            Math.max(8, window.innerHeight - height - 8)
        );
        previewPopup.style.top = `${adjustedTop}px`;
    }

    function hideAdminImageUrlPreview() {
        const previewPopup = document.getElementById('gg-meta-preview-popup');
        if (!previewPopup) return;

        previewPopup.classList.remove('gg-visible');
        if (previewPopup.dataset.ggPreviewMode !== 'image-url') return;

        const cleanupId = `${Date.now()}-${Math.random()}`;
        previewPopup.dataset.ggPreviewCleanupId = cleanupId;
        setTimeout(() => {
            if (
                previewPopup.dataset.ggPreviewCleanupId !== cleanupId ||
                previewPopup.dataset.ggPreviewMode !== 'image-url' ||
                previewPopup.classList.contains('gg-visible')
            ) {
                return;
            }

            previewPopup.classList.remove('gg-image-url-preview');
            previewPopup.innerHTML = '';
            delete previewPopup.dataset.ggPreviewMode;
            delete previewPopup.dataset.ggPreviewCleanupId;
        }, 220);
    }

    function formatLocationValue(value) {
        if (Array.isArray(value)) return value.filter(Boolean).join(', ');
        return value || '';
    }

    function getAdminMetaLinkedLocations(metaId) {
        const linkedLocations = [];
        for (const panoid of getMetaLocationIndex().get(metaId)?.panoids || []) {
            const entry = normalizeLocationEntry(getCombinedLocationEntry(panoid));
            if (!entry) continue;
            linkedLocations.push({
                panoid,
                ...entry,
                displayCountry: entry.country || entry.nominatimCountry || ''
            });
        }
        return linkedLocations.sort((a, b) => compareAdminText(formatAdminLocationLabel(a), formatAdminLocationLabel(b)));
    }

    function formatAdminLocationLabel(location) {
        const parts = [
            location.displayCountry || 'Unknown country',
            formatLocationValue(location.region),
            formatLocationValue(location.subregion),
            formatLocationValue(location.city),
            formatLocationValue(location.road)
        ].filter(Boolean);
        return parts.length ? parts.join(', ') : location.panoid;
    }

    function getGoogleMapsUrlForLocation(location) {
        const lat = normalizeCoordinate(location.lat);
        const lng = normalizeCoordinate(location.lng);
        if (lat !== null && lng !== null) {
            return `https://www.google.com/maps?q=${encodeURIComponent(`${lat},${lng}`)}`;
        }

        const query = formatAdminLocationLabel(location);
        return `https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(query)}`;
    }

    function renderAdminLinkedLocations(metaId) {
        const container = document.getElementById('gg-admin-linked-locations');
        if (!container) return;

        const linkedLocations = getAdminMetaLinkedLocations(metaId);
        if (linkedLocations.length === 0) {
            container.innerHTML = '<div class="gg-form-hint gg-list-empty-state">No linked locations found.</div>';
            return;
        }

        container.innerHTML = linkedLocations.map(location => `
            <button type="button" class="gg-admin-location-item" data-map-url="${escapeHtml(getGoogleMapsUrlForLocation(location))}" title="Open in Google Maps">
                <svg class="gg-admin-location-pin" aria-hidden="true" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M20 10c0 5-8 12-8 12S4 15 4 10a8 8 0 1 1 16 0Z"></path><circle cx="12" cy="10" r="2.5"></circle></svg>
                <span class="gg-admin-location-label">${escapeHtml(formatAdminLocationLabel(location))}</span>
                <svg class="gg-admin-location-external" aria-hidden="true" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M15 3h6v6"></path><path d="M10 14 21 3"></path><path d="M18 13v6a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h6"></path></svg>
            </button>
        `).join('');

        container.querySelectorAll('.gg-admin-location-item').forEach(item => {
            item.addEventListener('click', (e) => {
                e.preventDefault();
                e.stopPropagation();
                const url = item.dataset.mapUrl;
                if (url) window.open(url, '_blank', 'noopener,noreferrer');
            });
        });
    }

    function getSelectedAdminMeta() {
        if (!selectedAdminMetaId) return null;
        return getMetaById(selectedAdminMetaId) || null;
    }

    function applyAdminMetaLocally(meta) {
        const normalizedMeta = normalizeMetaList([meta])[0];
        if (!normalizedMeta) throw new Error('Invalid meta.');
        // The form already includes the full record. Merging again would restore
        // deleted restrictions when changing Subregion back to Region.
        metasData = metasData.map(item => item.id === normalizedMeta.id ? normalizedMeta : item);
        rebuildMetaIndexes();
    }

    function applyAdminDeleteLocally(metaId, transferTargetId = null) {
        const normalizedTransferTargetId = (transferTargetId || '').trim();
        const updateLocations = normalizedTransferTargetId
            ? locations => replaceMetaIdInLocationEntries(locations, metaId, normalizedTransferTargetId)
            : locations => removeMetaIdFromLocationEntries(locations, metaId);

        userLocationMap = { ...userLocationMap };
        systemLocationMap = { ...systemLocationMap };
        updateLocations(userLocationMap);
        updateLocations(systemLocationMap);
        const pending = loadPendingLocalChanges();
        pending.metas = pending.metas.filter(meta => meta.id !== metaId);
        updateLocations(pending.locations);
        savePendingLocalChanges(pending);
        metasData = metasData.filter(meta => meta.id !== metaId);
        rebuildMetaIndexes();
        userMetaIds.delete(metaId);
        systemMetaIds.delete(metaId);
    }

    function createLocalDataSnapshot() {
        return {
            userLocationMap,
            systemLocationMap,
            metasData,
            userMetaIds: new Set(userMetaIds),
            systemMetaIds: new Set(systemMetaIds),
            pendingLocalChanges: loadPendingLocalChanges()
        };
    }

    function restoreLocalDataSnapshot(snapshot) {
        if (!snapshot) return;

        userLocationMap = snapshot.userLocationMap;
        systemLocationMap = snapshot.systemLocationMap;
        proximityIndexDirty = true;
        metasData = snapshot.metasData;
        rebuildMetaIndexes();
        userMetaIds = snapshot.userMetaIds;
        systemMetaIds = snapshot.systemMetaIds;
        savePendingLocalChanges(snapshot.pendingLocalChanges);
    }

    function refreshMutationViews() {
        if (document.getElementById('gg-meta-admin-modal')?.style.display === 'block') {
            renderAdminMetas(document.getElementById('gg-admin-search')?.value || '');
        }
        if (currentPanoid) refreshDisplay();
    }

    function getAdminMetaFromForm(existingMeta) {
        const readValue = id => (document.getElementById(id)?.value || '').trim();
        return {
            ...existingMeta,
            title: readValue('gg-admin-meta-title'),
            description: readValue('gg-admin-meta-desc'),
            note: readValue('gg-admin-meta-note'),
            imageUrl: getSafeImageUrl(readValue('gg-admin-meta-image')) || null,
            scope: normalizeScope(readValue('gg-admin-meta-scope'), displayScope(existingMeta))
        };
    }

    function getEmptyPendingLocalChanges() {
        return { metas: [], locations: {} };
    }

    function normalizePendingLocalChanges(value) {
        const normalized = getEmptyPendingLocalChanges();
        if (!value || typeof value !== 'object') return normalized;

        normalized.metas = normalizeMetaList(value.metas);

        normalized.locations = normalizeLocationMap(value.locations);

        return normalized;
    }

    function loadPendingLocalChanges() {
        try {
            return normalizePendingLocalChanges(JSON.parse(localStorage.getItem(PENDING_LOCAL_CHANGES_STORAGE_KEY) || 'null'));
        } catch (err) {
            console.warn('[BetterMetas] Invalid pending local changes:', err);
            return getEmptyPendingLocalChanges();
        }
    }

    function savePendingLocalChanges(pending) {
        const normalized = normalizePendingLocalChanges(pending);
        if (normalized.metas.length === 0 && Object.keys(normalized.locations).length === 0) {
            localStorage.removeItem(PENDING_LOCAL_CHANGES_STORAGE_KEY);
            return;
        }

        localStorage.setItem(PENDING_LOCAL_CHANGES_STORAGE_KEY, JSON.stringify(normalized));
    }

    function mergePendingLocalChangesInto(userMetas, userLocations) {
        const pending = loadPendingLocalChanges();
        const confirmedMetaIds = new Set((userMetas || []).map(meta => meta.id).filter(Boolean));

        pending.metas.forEach(meta => {
            if (!confirmedMetaIds.has(meta.id)) {
                userMetas.push(meta);
                confirmedMetaIds.add(meta.id);
            }
        });

        Object.keys(pending.locations).forEach(panoid => {
            userLocations[panoid] = mergeLocationEntries(userLocations[panoid], pending.locations[panoid]);
        });

    }

    function pruneConfirmedPendingLocalChanges(rawUserMetas, rawUserLocations) {
        const pending = loadPendingLocalChanges();
        const rawMetaIds = new Set((rawUserMetas || []).map(meta => meta.id).filter(Boolean));

        const pruned = getEmptyPendingLocalChanges();
        pruned.metas = pending.metas.filter(meta => !rawMetaIds.has(meta.id));

        Object.keys(pending.locations).forEach(panoid => {
            const rawMetaIdsForLocation = new Set(getLocationMetaIds(rawUserLocations[panoid]));
            const pendingMetaIds = getLocationMetaIds(pending.locations[panoid]).filter(id => !rawMetaIdsForLocation.has(id));

            if (pendingMetaIds.length > 0) {
                const pendingEntry = Array.isArray(pending.locations[panoid])
                    ? { metas: pendingMetaIds }
                    : { ...pending.locations[panoid], metas: pendingMetaIds };
                pruned.locations[panoid] = pendingEntry;
            }
        });

        savePendingLocalChanges(pruned);
    }

    function applyLocalLocationLinks(panoid, metaIds, locationSnapshot, newMeta = null) {
        const pending = loadPendingLocalChanges();
        if (newMeta) {
            if (!getMetaById(newMeta.id)) metasData = [newMeta, ...metasData];
            userMetaIds.add(newMeta.id);
            rebuildMetaIndexes();
            if (!pending.metas.some(meta => meta.id === newMeta.id)) pending.metas.push(newMeta);
        }
        userLocationMap = { ...userLocationMap };
        addMetaIdsToLocationMap(userLocationMap, panoid, metaIds, locationSnapshot);
        addMetaIdsToLocationMap(pending.locations, panoid, metaIds, locationSnapshot);
        savePendingLocalChanges(pending);
        proximityIndexDirty = true;
    }

    function applyLocalLocationUnlinks(panoid, metaIds) {
        userLocationMap = { ...userLocationMap };
        removeMetaIdsFromLocationMap(userLocationMap, panoid, metaIds);
        const pending = loadPendingLocalChanges();
        removeMetaIdsFromLocationMap(pending.locations, panoid, metaIds);
        savePendingLocalChanges(pending);
        proximityIndexDirty = true;
    }

    // Keep commands in userscript storage. Only the tab identifier belongs in
    // sessionStorage. Queue records exclude tokens, callbacks and database snapshots.
    function getQueueStorageKey() {
        if (!queueStorageKey) {
            let id = sessionStorage.getItem(QUEUE_TAB_KEY);
            if (!id) {
                id = crypto.randomUUID();
                sessionStorage.setItem(QUEUE_TAB_KEY, id);
            }
            queueStorageKey = `gg_queue_v1:${REPO_OWNER}/${REPO_NAME}/${REPO_BRANCH}:${id}`;
        }
        return queueStorageKey;
    }

    class QueueStorageError extends Error {}

    function persistMutationQueue() {
        try {
            saveMutationQueue();
        } catch (error) {
            throw new QueueStorageError(error.message || String(error));
        }
    }

    function saveMutationQueue() {
        const key = getQueueStorageKey();
        if (!mutationQueue.length) {
            clearStoredValue(key);
            sessionStorage.removeItem(QUEUE_TAB_KEY);
            queueStorageKey = null;
            return;
        }
        GM_setValue(key, JSON.stringify({
            // Undo the optimistic pending overlay before rebuilding it on reload.
            pending: mutationQueue[0].snapshot.pendingLocalChanges,
            commands: mutationQueue.map(job => job.command)
        }));
    }

    function restoreMutationQueue() {
        let saved;
        try {
            const id = sessionStorage.getItem(QUEUE_TAB_KEY);
            if (id) {
                saved = JSON.parse(GM_getValue(getQueueStorageKey(), null));
                if (!saved) saveMutationQueue();
            }
            if (saved) {
                if (!Array.isArray(saved.commands)) throw new Error('Invalid saved queue.');
                savePendingLocalChanges(saved.pending);
            }
        } catch (error) {
            void showMutationError('Queue Restore Failed', error);
            saved = null;
        }
        applyInitialDataSnapshot();
        if (!saved) return;

        for (const command of saved.commands) {
            // Resume edits queued by earlier versions without restoring obsolete fields.
            if (command.meta) delete command.meta.tags;
            const job = { command, restored: true, resolve() {} };
            if (applyQueuedMutation(job)) mutationQueue.push(job);
        }
        if (mutationQueue.length) {
            refreshMutationViews();
            void processMutationQueue();
        }
    }

    function mutationError(job, error) {
        const { type, meta, metaId, title, panoid } = job.command;
        const names = { add: 'Save', edit: 'Save', delete: 'Delete', link: 'Link', unlink: 'Unlink', clear: 'Clear' };
        const detail = title || meta?.title || metaId || panoid;
        const heading = `${names[type]} Failed${detail ? ': ' + detail : ''}`;
        const backup = type === 'add' ? { action: 'add_meta', panoid, meta } : null;
        job.resolve(showMutationError(heading, error, backup));
    }

    function applyQueuedMutation(job, failedIds = new Set()) {
        const { type, meta, panoid, locationSnapshot, metaIds, metaId, transferTargetId } = job.command;
        job.snapshot = createLocalDataSnapshot();
        try {
            // The bundled database may lack user metas on reload. Still reject
            // references to a creation that failed earlier in this queue.
            const refs = type === 'edit' ? [meta.id] : type === 'delete' ? [metaId, transferTargetId]
                : type === 'link' ? metaIds : [];
            const missing = refs.filter(id => id && (failedIds.has(id) || (!job.restored && !getMetaById(id))));
            if (missing.length) throw new Error(`Unknown meta IDs: ${missing.join(', ')}`);
            switch (type) {
                case 'add': applyLocalLocationLinks(panoid, [meta.id], locationSnapshot, meta); break;
                case 'link': applyLocalLocationLinks(panoid, metaIds, locationSnapshot); break;
                case 'unlink': applyLocalLocationUnlinks(panoid, metaIds); break;
                case 'edit': applyAdminMetaLocally(meta); break;
                case 'delete': applyAdminDeleteLocally(metaId, transferTargetId); break;
                case 'clear':
                    savePendingLocalChanges(getEmptyPendingLocalChanges());
                    userLocationMap = {};
                    userMetaIds.clear();
                    metasData = metasData.filter(item => systemMetaIds.has(item.id));
                    rebuildMetaIndexes();
                    break;
                default: throw new Error('Unknown queued operation.');
            }
            return true;
        } catch (error) {
            restoreLocalDataSnapshot(job.snapshot);
            mutationError(job, error);
            return false;
        }
    }

    function enqueueMutation(command, token) {
        return new Promise(resolve => {
            const job = { command, token, resolve };
            if (!applyQueuedMutation(job)) return;
            mutationQueue.push(job);
            try {
                persistMutationQueue();
            } catch (error) {
                mutationQueue.pop();
                restoreLocalDataSnapshot(job.snapshot);
                resolve(showMutationError('Queue Save Failed', error));
                return;
            }
            dataLoadSequence++;
            completeReviewData = false;
            if (duplicateReview && command.type === 'delete' && command.transferTargetId) {
                refreshMutationViews();
            } else {
                hideAllModals();
                if (currentPanoid) refreshDisplay();
            }
            hidePreviewPopup();
            updateStatus(`Syncing changes (${mutationQueue.length})...`);
            if (queueRunning || batchTimer !== null) return;
            // Fixed window from the first action. Later clicks cannot postpone it.
            batchTimer = setTimeout(processMutationQueue, BATCH_WINDOW_MS);
        });
    }

    function nextMutationBatch(token) {
        const batch = [];
        let hasAdd = false;
        let hasDelete = false;
        for (const job of mutationQueue) {
            const { type } = job.command;
            // New metas must exist before linking. Deletions require the reverse
            // file order. A full reset is a boundary on both sides.
            if (batch.length && (job.isolated || type === 'clear' ||
                Boolean(job.command.completed?.length) !== Boolean(batch[0].command.completed?.length) ||
                (type === 'add' && hasDelete) || (type === 'delete' && hasAdd) ||
                (job.token || getSettingsTokenValue()) !== token)) break;
            batch.push(job);
            hasAdd ||= type === 'add';
            hasDelete ||= type === 'delete';
            if (job.isolated || type === 'clear' || batch.length >= MAX_BATCH_SIZE) break;
        }
        return batch;
    }

    async function processMutationQueue() {
        clearTimeout(batchTimer);
        batchTimer = null;
        if (queueRunning || pageLeaving) return;
        queueRunning = true;
        try {
            while (mutationQueue.length && !pageLeaving) {
                const job = mutationQueue[0];
                const token = job.token || getSettingsTokenValue();
                if (!token) {
                    updateStatus('Sync paused');
                    void showToolAlert('Sync Paused', 'Save a GitHub token under Settings → GitHub access to resume your queued changes.');
                    return;
                }
                const batch = nextMutationBatch(token);
                try {
                    await syncMutationBatch(batch, token);
                    if (pageLeaving) return;
                    mutationQueue.splice(0, batch.length);
                    batch.forEach(item => item.resolve());
                } catch (error) {
                    if (pageLeaving) return;
                    // A checkpoint failure does not undo a successful GitHub write.
                    if (error instanceof QueueStorageError) throw error;
                    if (batch.length > 1) {
                        // Isolate failures without repeating successful files or
                        // discarding unrelated edits in the same batch.
                        batch.forEach(item => { item.isolated = true; });
                        continue;
                    }
                    mutationQueue.shift();
                    restoreLocalDataSnapshot(job.snapshot);
                    mutationError(job, error);
                    // Rebuild later snapshots so a second failure cannot restore
                    // a change that already failed.
                    const failedIds = new Set();
                    if (job.command.type === 'add') failedIds.add(job.command.meta.id);
                    for (let i = 0; i < mutationQueue.length;) {
                        if (applyQueuedMutation(mutationQueue[i], failedIds)) i++;
                        else mutationQueue.splice(i, 1);
                    }
                    refreshMutationViews();
                    updateStatus('Sync failed');
                }
                persistMutationQueue();
                if (mutationQueue.length) updateStatus(`Syncing changes (${mutationQueue.length})...`);
            }
            if (!mutationQueue.length) {
                clearStoredValue(DATA_CACHE_STORAGE_KEY);
                scheduleBackgroundDataRefresh();
            }
        } catch (error) {
            updateStatus('Sync paused');
            void showMutationError('Queue Paused', error);
        } finally {
            queueRunning = false;
        }
    }

    async function syncMutationBatch(batch, token) {
        const files = new Map();
        for (const { command } of batch) {
            planMutation(command, (url, normalize, update, message) => {
                if (command.completed?.includes(url)) return;
                if (!files.has(url)) files.set(url, { normalize, steps: [] });
                files.get(url).steps.push({ command, update, message });
            });
        }

        const locations = [API_USER_LOCATIONS_URL, API_SYSTEM_LOCATIONS_URL, API_ALM_LOCATIONS_URL];
        const metas = [API_USER_METAS_URL, API_ALM_METAS_URL, API_SYSTEM_METAS_URL];
        const urls = batch.some(job => job.command.type === 'delete')
            ? [...locations, ...metas] : [...metas, ...locations];
        for (const url of urls) {
            if (pageLeaving) return;
            if (!files.has(url)) continue;
            const { normalize, steps } = files.get(url);
            const message = steps.length === 1 ? steps[0].message
                : `Apply ${steps.length} changes to ${url.split('/').pop()} via BetterMetas`;
            // Reapply all operations in submission order on every conflict retry.
            await updateGitHubJsonFileIfChanged(url, token, normalize, content =>
                steps.reduce((value, step) => step.update(value), content), message);
            if (pageLeaving) return;
            for (const { command } of steps) (command.completed ??= []).push(url);
            persistMutationQueue();
        }
        // Include no-op retries: GitHub may have applied the first request before
        // its response was lost. Keep the checks across batches and page reloads.
        const deleted = batch.map(job => job.command).filter(cmd => cmd.type === 'delete');
        if (deleted.length) {
            const revision = readRevision();
            revision.pending = [...new Set([...revision.pending, ...deleted.map(cmd => cmd.metaId)])];
            storeRevision(revision);
        }
        updateStatus(deleted.length ? 'Saved. Checking GitHub…' : 'Synced!');
    }

    function planMutation(command, write) {
        const { type, meta, panoid, locationSnapshot, source, transferTargetId } = command;
        const id = meta?.id || command.metaId;
        const ids = type === 'add' ? [id] : command.metaIds;
        if (type === 'add') {
            write(API_USER_METAS_URL, normalizeMetaList,
                metas => metas.some(item => item.id === id) ? metas : [...metas, meta],
                `Add meta ${id} via BetterMetas`);
        }
        if (type === 'add' || type === 'link' || type === 'unlink') {
            const action = type === 'unlink' ? 'Unlink' : 'Link';
            write(API_USER_LOCATIONS_URL, normalizeLocationMap, locations => {
                if (type === 'unlink') removeMetaIdsFromLocationMap(locations, panoid, ids);
                else addMetaIdsToLocationMap(locations, panoid, ids, locationSnapshot);
                return locations;
            }, type === 'add' ? `Link ${panoid} to ${id} via BetterMetas`
                : `${action} ${ids.length} metas ${type === 'unlink' ? 'from' : 'to'} ${panoid} via BetterMetas`);
        } else if (type === 'clear') {
            write(API_USER_METAS_URL, normalizeMetaList, () => [], 'Delete saved BetterMetas user metas');
            write(API_USER_LOCATIONS_URL, normalizeLocationMap, () => ({}), 'Delete saved BetterMetas user location links');
        } else if (type === 'delete' || type === 'edit') {
            if (!['user', 'system', 'alm', 'both'].includes(source)) throw new Error(`Unknown meta source for ${id}`);
            const deleting = type === 'delete';
            const action = deleting ? 'Delete' : 'Edit';
            if (deleting) {
                const changeLinks = locations => {
                    if (transferTargetId) replaceMetaIdInLocationEntries(locations, id, transferTargetId);
                    else removeMetaIdFromLocationEntries(locations, id);
                    return locations;
                };
                const verb = transferTargetId ? 'Transfer' : 'Remove';
                write(API_USER_LOCATIONS_URL, normalizeLocationMap, changeLinks,
                    `${verb} user locations for ${id} via BetterMetas`);
                write(API_SYSTEM_LOCATIONS_URL, normalizeLocationMap, changeLinks,
                    `${verb} Plonkit locations for ${id} via BetterMetas`);
                write(API_ALM_LOCATIONS_URL, normalizeLocationMap, changeLinks,
                    `${verb} ALM locations for ${id} via BetterMetas`);
            }
            if (source === 'user' || source === 'both') {
                write(API_USER_METAS_URL, normalizeMetaList, metas => {
                    if (deleting) return metas.filter(item => item.id !== id);
                    if (!metas.some(item => item.id === id)) throw new Error(`Meta not found in ${USER_METAS_FILE}: ${id}`);
                    return metas.map(item => item.id === id ? meta : item);
                }, `${action} meta ${id} via BetterMetas`);
            }
            if (source !== 'user') {
                const independent = id.startsWith('meta_alm_');
                const selected = meta?.imageUrl?.startsWith('https://learnablemeta.com/');
                if (!independent && (deleting || meta.learnable)) {
                    write(API_ALM_METAS_URL, normalizeSystemMetaTree, tree => {
                        for (const group of tree) {
                            if (!group.examples) continue;
                            if (deleting) group.examples = group.examples.filter(item => item.metaId !== id);
                            else for (const item of group.examples) {
                                if (item.metaId !== id) continue;
                                if (selected) item.imageUrl = meta.imageUrl;
                                else delete item.imageUrl;
                            }
                        }
                        return tree;
                    }, `${action} ALM examples for ${id} via BetterMetas`);
                }
                write(independent ? API_ALM_METAS_URL : API_SYSTEM_METAS_URL, normalizeSystemMetaTree,
                    tree => deleting ? removeMetaFromSystemTree(tree, id) : updateMetaInSystemTree(tree, id, original => {
                        if (independent) return meta;
                        const {learnable, ...guide} = meta;
                        if (selected && learnable) guide.imageUrl = original.imageUrl;
                        return guide;
                    }), `${action} ${independent ? 'ALM' : 'Plonkit'} meta ${id} via BetterMetas`);
            }
        }
    }

    function scheduleBackgroundDataRefresh(delay = DATA_REFRESH_AFTER_SAVE_MS) {
        clearTimeout(backgroundRefreshTimer);
        backgroundRefreshTimer = setTimeout(() => {
            backgroundRefreshTimer = null;
            fetchLocationData();
        }, delay);
    }

    function startCommunitySubmissionPolling(panoid, metaIds) {
        const expectedMetaIds = normalizeMetaIds(metaIds);
        if (!isValidPanoid(panoid) || expectedMetaIds.length === 0) return;

        const pendingMetaIds = pendingCommunityLinks.get(panoid) || new Set();
        expectedMetaIds.forEach(metaId => pendingMetaIds.add(metaId));
        pendingCommunityLinks.set(panoid, pendingMetaIds);

        const pollSequence = ++communitySyncPollSequence;
        const maxAttempts = Math.ceil(COMMUNITY_SYNC_POLL_DURATION_MS / COMMUNITY_SYNC_POLL_INTERVAL_MS);

        void (async () => {
            for (let attempt = 0; attempt < maxAttempts; attempt++) {
                await wait(COMMUNITY_SYNC_POLL_INTERVAL_MS);
                if (pollSequence !== communitySyncPollSequence) return;

                try {
                    const remoteLocations = normalizeLocationMap(
                        await fetchGitHubContentJson(API_USER_LOCATIONS_URL, '')
                    );
                    let foundNewLinks = false;

                    pendingCommunityLinks.forEach((expectedIds, pendingPanoid) => {
                        const remoteMetaIds = new Set(getLocationMetaIds(remoteLocations[pendingPanoid]));
                        const confirmed = Array.from(expectedIds).every(metaId => remoteMetaIds.has(metaId));
                        if (!confirmed) return;

                        pendingCommunityLinks.delete(pendingPanoid);
                        foundNewLinks = true;
                    });

                    if (foundNewLinks) {
                        clearStoredValue(DATA_CACHE_STORAGE_KEY);
                        await fetchLocationData();
                    }

                    if (pendingCommunityLinks.size === 0) return;
                } catch (err) {
                    console.warn('[BetterMetas] Community submission sync check failed:', err);
                }
            }

            if (pollSequence === communitySyncPollSequence) pendingCommunityLinks.clear();
        })();
    }

    function setElementDisplay(id, display) {
        const el = document.getElementById(id);
        if (el) el.style.display = display;
    }

    function showBackdrop() {
        const backdrop = document.getElementById('gg-modal-backdrop');
        if (backdrop) backdrop.classList.add('gg-visible');
    }

    function hideBackdrop() {
        const backdrop = document.getElementById('gg-modal-backdrop');
        if (backdrop) backdrop.classList.remove('gg-visible');
    }

    function showMetaModal() {
        hideSettingsModal();
        hideAdminModal();
        setElementDisplay('gg-meta-modal', 'block');
        showBackdrop();
    }

    function createLayoutMap() {
        const map = document.createElement('iframe');
        map.title = 'Germany – HUD layout preview';
        map.src = 'https://www.google.com/maps?ll=51.1657,10.4515&z=6&hl=de&output=embed';
        map.referrerPolicy = 'no-referrer';
        map.tabIndex = -1;
        map.style.cssText = 'display:block;width:100%;height:100%;border:0;pointer-events:none';
        return map;
    }

    // Isolate the frozen game from both GeoGuessr and our round-result observer.
    let layoutFrame = null;

    function releaseLayoutFrame() {
        layoutFrame?.remove();
        layoutFrame = null;
    }

    function freezeLayoutFrame() {
        releaseLayoutFrame();
        const frame = document.createElement('div');
        frame.id = 'gg-settings-frame';
        frame.setAttribute('aria-hidden', 'true');
        const shadow = frame.attachShadow({ mode: 'closed' });
        const scene = document.createElement('div');
        scene.inert = true;
        scene.style.cssText = 'position:absolute;inset:0;overflow:hidden';
        const scrollPositions = [];
        let mapContainer = null;
        let mapArea = 0;

        function snapshot(node) {
            if (node.nodeType === 3) return node.cloneNode();
            if (node.nodeType !== 1 || uiNodes.includes(node) ||
                node.matches('script,style,link,iframe,object,embed,audio,template,input,textarea,select,dialog')) return null;
            const style = window.getComputedStyle(node);
            if (style.display === 'none' || style.opacity === '0') return null;
            const media = node.matches('canvas,video');
            // Custom elements must not start a second map when connected.
            const copy = media ? document.createElement('canvas') :
                node.localName.includes('-') ? document.createElement('div') : node.cloneNode(false);
            for (const attr of copy.getAttributeNames()) {
                if (attr.startsWith('on') || attr === 'autofocus') copy.removeAttribute(attr);
            }
            // Copy resolved styles, including the current position of animated
            // elements, without importing page stylesheets into the shadow tree.
            const rules = [];
            for (const key of style) {
                if (key.startsWith('--') || key.startsWith('animation') || key.startsWith('transition')) continue;
                rules.push(key + ':' + style.getPropertyValue(key));
            }
            copy.style.cssText = rules.join(';');
            // Replace the main map in place so the frozen score and round
            // controls keep their original stacking order above the preview.
            if (node.matches('.gm-style, gmp-map')) {
                const { width, height } = node.getBoundingClientRect();
                if (width * height > mapArea) {
                    mapArea = width * height;
                    mapContainer = copy;
                }
            } else if (media) {
                copy.width = node.videoWidth || node.width;
                copy.height = node.videoHeight || node.height;
                try {
                    copy.getContext('2d').drawImage(node, 0, 0);
                } catch { /* An unavailable frame must not prevent opening Settings. */ }
            } else {
                if (node.scrollTop || node.scrollLeft) scrollPositions.push([copy, node.scrollLeft, node.scrollTop]);
                const children = node.localName === 'slot' ? node.assignedNodes({ flatten: true }) :
                    (node.shadowRoot || node).childNodes;
                for (const child of children) {
                    const layer = snapshot(child);
                    if (layer) copy.appendChild(layer);
                }
            }
            return copy;
        }

        try {
            for (const child of document.body.children) {
                const layer = snapshot(child);
                if (layer) scene.appendChild(layer);
            }
            if (mapContainer) mapContainer.appendChild(createLayoutMap());
            else scene.replaceChildren(createLayoutMap());
            shadow.appendChild(scene);
            document.body.appendChild(frame);
            layoutFrame = frame;
            for (const [node, x, y] of scrollPositions) node.scrollTo(x, y);
        } catch (error) {
            shadow.replaceChildren(createLayoutMap());
            if (!frame.isConnected) document.body.appendChild(frame);
            layoutFrame = frame;
            console.warn('[BetterMetas] Using the map without the result overlay:', error);
        }
    }

    function showSettingsModal() {
        hideMetaModal();
        hideAdminModal();
        setElementDisplay('gg-settings-modal', 'block');
        showBackdrop();
    }

    function showAdminModal() {
        hideSettingsModal();
        hideMetaModal();
        setElementDisplay('gg-meta-admin-modal', 'block');
        showBackdrop();
    }

    function hideMetaModal() {
        setElementDisplay('gg-meta-modal', 'none');
        const list = document.getElementById('gg-existing-metas');
        if (list) resetIncrementalList(list);
        metaSearchIndex = null;
    }

    function hideSettingsModal() {
        setElementDisplay('gg-settings-modal', 'none');
    }

    function hideAdminModal() {
        if (duplicateReview) {
            const list = document.getElementById('gg-admin-meta-list');
            if (list) setMetaListClickHandler(list, null);
            duplicateReview = null;
        }
        const duplicateButton = document.getElementById('gg-admin-duplicates');
        if (duplicateButton) {
            duplicateButton.setAttribute('aria-pressed', 'false');
            document.getElementById('gg-meta-admin-modal').classList.remove('gg-reviewing-duplicates');
        }
        setElementDisplay('gg-meta-admin-modal', 'none');
        ['gg-admin-meta-list', 'gg-admin-transfer-metas'].forEach(id => {
            const list = document.getElementById(id);
            if (list) resetIncrementalList(list);
        });
        clearAdminIndexes();
    }

    function hideAllModals({ hideBackdropOverlay = true } = {}) {
        hideMetaModal();
        hideSettingsModal();
        hideAdminModal();
        if (hideBackdropOverlay) hideBackdrop();
    }

    function hidePreviewPopup() {
        const previewPopup = document.getElementById('gg-meta-preview-popup');
        if (!previewPopup) return;
        if (previewPopup.dataset.ggPreviewMode === 'image-url') {
            hideAdminImageUrlPreview();
            return;
        }
        previewPopup.classList.remove('gg-visible');
        const cleanupId = `${Date.now()}-${Math.random()}`;
        previewPopup.dataset.ggPreviewCleanupId = cleanupId;
        setTimeout(() => {
            if (
                previewPopup.dataset.ggPreviewCleanupId !== cleanupId ||
                previewPopup.classList.contains('gg-visible') ||
                previewPopup.dataset.ggPreviewMode === 'image-url'
            ) return;
            previewPopup.innerHTML = '';
            delete previewPopup.dataset.ggPreviewMode;
            delete previewPopup.dataset.ggPreviewCleanupId;
        }, 220);
    }

    const UI_CONTEXT_CLASSES = [
        'gg-context-normal',
        'gg-context-edit',
        'gg-context-pat',
        'gg-context-danger',
        'gg-context-neutral'
    ];

    function setUiContext(element, context = 'neutral') {
        if (!element) return;
        element.classList.remove(...UI_CONTEXT_CLASSES);
        element.classList.add(`gg-context-${context}`);
    }

    function getVisibleModalElementsForDialogBlur() {
        return ['gg-meta-modal', 'gg-settings-modal', 'gg-meta-admin-modal']
            .map(id => document.getElementById(id))
            .filter(modal => modal && window.getComputedStyle(modal).display !== 'none');
    }

    // Choices are ordered by focus priority. Optional actions may be absent.
    function presentDialog(context, html, choices) {
        const dialog = document.getElementById('gg-dialog-modal');
        if (!dialog) return Promise.resolve(choices.cancel);
        const backdrop = document.getElementById('gg-modal-backdrop');
        const backdropWasVisible = backdrop?.classList.contains('gg-visible');
        const backgroundModals = getVisibleModalElementsForDialogBlur();
        setUiContext(dialog, context);
        dialog.innerHTML = html;
        showBackdrop();
        backgroundModals.forEach(modal => modal.classList.add('gg-modal-background-blurred'));
        dialog.style.display = 'block';

        activeDialog = new Promise(resolve => {
            const close = result => {
                activeDialog = null;
                dialog.style.display = 'none';
                dialog.innerHTML = '';
                backgroundModals.forEach(modal => modal.classList.remove('gg-modal-background-blurred'));
                if (!backdropWasVisible) hideBackdrop();
                resolve(result);
            };
            let focus;
            for (const [id, result] of Object.entries(choices)) {
                const button = dialog.querySelector('#gg-dialog-' + id);
                if (!button) continue;
                focus ??= button;
                button.addEventListener('click', () => close(result), { once: true });
            }
            requestAnimationFrame(() => focus?.focus());
        });
        return activeDialog;
    }

    function showToolDialog({
        title = 'BetterMetas',
        message = '',
        confirmText = 'OK',
        cancelText = '',
        backup = null,
        danger = false
    } = {}) {
        const context = danger ? 'danger' : (cancelText ? 'normal' : 'neutral');
        return presentDialog(context, `
            <div class="gg-modal-header">${escapeHtml(title)}</div>
            <div class="gg-dialog-message">${escapeHtml(message)}</div>
            ${backup ? `<details><summary>Backup JSON</summary><pre class="gg-dialog-message">${escapeHtml(stringifyJsonContent(backup))}</pre></details>` : ''}
            <div class="gg-dialog-actions">
                ${cancelText ? `<button class="gg-btn-secondary" id="gg-dialog-cancel">${escapeHtml(cancelText)}</button>` : ''}
                <button class="${danger ? 'gg-btn-danger' : 'gg-btn-primary'}" id="gg-dialog-confirm">${escapeHtml(confirmText)}</button>
            </div>
        `, { confirm: true, cancel: false });
    }

    async function showMutationError(title, error, backup) {
        // Keep any confirmation opened in the meantime intact.
        while (activeDialog) await activeDialog;
        return showToolDialog({
            title,
            message: error?.message || String(error),
            danger: true,
            backup
        });
    }

    function showToolAlert(title, message, confirmText = 'OK') {
        return showToolDialog({ title, message, confirmText });
    }

    function showToolConfirm(title, message, {
        confirmText = 'OK',
        cancelText = 'Cancel',
        danger = false
    } = {}) {
        return showToolDialog({ title, message, confirmText, cancelText, danger });
    }

    function showMetaTitleActionDialog({ title = '', action = '', canEdit = false } = {}) {
        const actionLabel = action === 'unlink' ? 'Unlink' : 'Link';
        const actionClass = action === 'unlink' ? 'gg-btn-danger' : 'gg-btn-primary';
        const metaTitle = String(title || '').trim();
        const maxEditTitleLength = 46;
        const truncatedMetaTitle = metaTitle.length > maxEditTitleLength
            ? `${metaTitle.slice(0, maxEditTitleLength - 3).trimEnd()}...`
            : metaTitle;
        const editLabel = truncatedMetaTitle ? `Edit "${truncatedMetaTitle}"` : 'Edit Meta';
        const editTitle = metaTitle ? `Edit "${metaTitle}"` : 'Edit Meta';
        const context = action === 'unlink' ? 'danger' : (action === 'link' ? 'normal' : 'edit');
        return presentDialog(context, `
            <div class="gg-modal-header">Meta Actions</div>
            <div class="gg-dialog-actions gg-meta-action-buttons">
                ${canEdit ? `<button class="gg-btn-primary gg-btn-edit" id="gg-dialog-edit" title="${escapeHtml(editTitle)}"><span class="gg-dialog-edit-label">${escapeHtml(editLabel)}</span></button>` : ''}
                ${canEdit && action ? '<hr class="gg-modal-divider gg-meta-action-divider">' : ''}
                ${action ? `<button class="${actionClass}" id="gg-dialog-toggle">${escapeHtml(actionLabel)}</button>` : ''}
                <button class="gg-btn-secondary" id="gg-dialog-cancel">Cancel</button>
            </div>
        `, { toggle: action, edit: 'edit', cancel: null });
    }

    // --- UI Construction ---
    function setupAboutDialog(trigger) {
        const version = (typeof GM_info !== 'undefined' && GM_info?.script?.version) || '0.12.7';
        const credits = [
            ['Plonk It', 'https://www.plonkit.net/'],
            ['Learnable Meta & map creators', 'https://learnablemeta.com/maps'],
            ['Google Maps Platform', 'https://mapsplatform.google.com/'],
            ['Nominatim', 'https://nominatim.org/'],
            ['© OpenStreetMap contributors', 'https://www.openstreetmap.org/copyright']
        ];
        const dialog = document.createElement('dialog');
        dialog.id = 'gg-about-modal';
        dialog.className = 'gg-context-surface gg-context-neutral';
        dialog.setAttribute('aria-labelledby', 'gg-about-title');
        dialog.innerHTML = `
            <h2 class="gg-modal-header" id="gg-about-title">BetterMetas</h2>
            <div class="gg-form-hint">Version ${escapeHtml(version)}</div>
            <hr class="gg-modal-divider">
            <div class="gg-credits" role="group" aria-label="Credits">
                ${[credits.slice(0, 2), credits.slice(2, 4), credits.slice(4)].map(row =>
                    row.map(([label, url]) => `<a href="${url}" target="_blank" rel="noopener noreferrer">${escapeHtml(label)}</a>`).join(' · ')
                ).join('<br>')}
            </div>
            <hr class="gg-modal-divider">
            <button type="button" class="gg-btn-secondary" autofocus>Close</button>
        `;
        mountUiNode(dialog);
        trigger.addEventListener('click', () => {
            if (!editingLayout && !dialog.open) dialog.showModal();
        });
        dialog.querySelector('button').addEventListener('click', () => dialog.close());
        dialog.addEventListener('click', event => {
            if (event.target !== dialog) return;
            const rect = dialog.getBoundingClientRect();
            if (event.clientX < rect.left || event.clientX > rect.right ||
                event.clientY < rect.top || event.clientY > rect.bottom) dialog.close();
        });
    }

    function createHUD() {
        if (document.getElementById('gg-meta-hud')) return;

        // HUD
        const hud = document.createElement('div');
        hud.id = 'gg-meta-hud';
        syncHudLayout(hud);
        hud.innerHTML = `
            <div class="gg-meta-title">
                <button type="button" id="gg-about-btn" class="gg-normal-title" aria-haspopup="dialog" aria-controls="gg-about-modal" aria-label="About BetterMetas and credits">BetterMetas</button>
                <span class="gg-resize-mode-title">Move HUD</span>
                <div class="gg-normal-controls">
                    <button id="gg-meta-admin-btn" title="Manage Metas" aria-label="Manage Metas">
                        <svg xmlns="http://www.w3.org/2000/svg" width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round"><ellipse cx="12" cy="5" rx="9" ry="3"></ellipse><path d="M3 5v14c0 1.66 4.03 3 9 3s9-1.34 9-3V5"></path><path d="M3 12c0 1.66 4.03 3 9 3s9-1.34 9-3"></path></svg>
                    </button>
                    <button id="gg-settings-btn" title="Settings" aria-label="Open Settings">
                        <svg xmlns="http://www.w3.org/2000/svg" width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="3"></circle><path d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 0 1 0 2.83 2 2 0 0 1-2.83 0l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 0 1-2 2 2 2 0 0 1-2-2v-.09A1.65 1.65 0 0 0 9 19.4a1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 0 1-2.83 0 2 2 0 0 1 0-2.83l.06-.06a1.65 1.65 0 0 0 .33-1.82 1.65 1.65 0 0 0-1.51-1H3a2 2 0 0 1-2-2 2 2 0 0 1 2-2h.09A1.65 1.65 0 0 0 4.6 9a1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 0 1 0-2.83 2 2 0 0 1 2.83 0l.06.06a1.65 1.65 0 0 0 1.82.33H9a1.65 1.65 0 0 0 1-1.51V3a2 2 0 0 1 2-2 2 2 0 0 1 2 2v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 0 1 2.83 0 2 2 0 0 1 0 2.83l-.06.06a1.65 1.65 0 0 0-.33 1.82V9a1.65 1.65 0 0 0 1.51 1H21a2 2 0 0 1 2 2 2 2 0 0 1-2 2h-.09a1.65 1.65 0 0 0-1.51 1z"></path></svg>
                    </button>

                    <button id="gg-meta-add-btn" title="Add or Link Metas" aria-label="Add or Link Metas">+ Add</button>
                </div>
                <div class="gg-resize-controls">
                    <div class="gg-resize-help-text">Drag the title to move or the bottom-right corner to resize.</div>
                    <div class="gg-resize-button-row">
                        <button class="gg-resize-control-btn" id="gg-resize-close">Cancel</button>
                        <button class="gg-resize-control-btn" id="gg-resize-reset">Reset</button>
                        <button class="gg-resize-control-btn gg-save-size" id="gg-resize-save">Save</button>
                    </div>
                </div>
            </div>
            <div class="gg-resize-hitbox" id="gg-resize-hitbox" title="Drag to resize"></div>
            <div id="gg-meta-container" class="gg-meta-content">
                <div class="gg-empty-state">Waiting for location...</div>
            </div>
            <div class="gg-status-msg">
                <span id="gg-status" title="Click to retry finding location">Waiting for location...</span>
            </div>
        `;
        mountUiNode(hud);

        setupAboutDialog(hud.querySelector('#gg-about-btn'));
        setupImageMagnifier(hud);
        hud.addEventListener('error', retryOriginalImage, true);

        // Backdrop
        const backdrop = document.createElement('div');
        backdrop.id = 'gg-modal-backdrop';
        mountUiNode(backdrop);

        // Preview Popup
        const previewPopup = document.createElement('div');
        previewPopup.id = 'gg-meta-preview-popup';
        previewPopup.addEventListener('error', retryOriginalImage, true);
        mountUiNode(previewPopup);

        const dialogModal = document.createElement('div');
        dialogModal.id = 'gg-dialog-modal';
        dialogModal.className = 'gg-context-surface gg-context-neutral';
        mountUiNode(dialogModal);

        // Close preview on outside click
        document.addEventListener('click', (e) => {
            if (!previewPopup.classList.contains('gg-visible')) return;

            const target = getEventElementTarget(e);
            const clickedMetaItem = target?.closest('.gg-meta-list-item');
            const clickedMetaAction = target?.closest('.gg-btn-link-meta');
            if (clickedMetaItem && !clickedMetaAction) return;

            hidePreviewPopup();
        });

        // SETTINGS MODAL
        const settingsModal = document.createElement('div');
        settingsModal.id = 'gg-settings-modal';
        settingsModal.style.display = 'none';
        settingsModal.innerHTML = `
            <div class="gg-modal-container gg-context-surface gg-context-neutral">
                <div class="gg-modal-header">Settings</div>
                
                <div class="gg-form-group">
                    <label class="gg-form-label">Scope Filter</label>
                    <div id="gg-settings-scope-filter" class="gg-pill-grid">
                        <!-- Filled by JS -->
                    </div>
                </div>
                <hr class="gg-modal-divider">

                <div class="gg-form-group gg-settings-pat-group">
                    <div class="gg-form-label">GitHub access</div>
                    <button type="button" class="gg-form-input" id="gg-manage-token" aria-haspopup="dialog"></button>
                </div>

                <hr class="gg-modal-divider">

                <div class="gg-form-group" role="radiogroup" aria-labelledby="gg-magnifier-label">
                    <div class="gg-form-label" id="gg-magnifier-label">Magnify images on hover</div>
                    <div class="gg-pill-grid">
                        <label class="gg-mode-option">
                            <input type="radio" name="gg-magnifier" id="gg-magnifier-on">
                            <span class="gg-option-pill">On</span>
                        </label>
                        <label class="gg-mode-option">
                            <input type="radio" name="gg-magnifier" id="gg-magnifier-off">
                            <span class="gg-option-pill">Off</span>
                        </label>
                    </div>
                </div>
                <hr class="gg-modal-divider">

                <div class="gg-form-group" role="radiogroup" aria-labelledby="gg-modes-label">
                    <div class="gg-form-label" id="gg-modes-label">Show HUD after each round</div>
                    <div class="gg-pill-grid">
                        <label class="gg-mode-option">
                            <input type="radio" name="gg-hud-modes" id="gg-maps-only">
                            <span class="gg-option-pill">Maps only</span>
                        </label>
                        <label class="gg-mode-option">
                            <input type="radio" name="gg-hud-modes" id="gg-enable-duels">
                            <span class="gg-option-pill">Maps &amp; Duels</span>
                        </label>
                    </div>
                </div>
                <hr class="gg-modal-divider">

                <div class="gg-form-group">
                    <div class="gg-form-label" id="gg-layout-label">HUD Position &amp; Size</div>
                    <div class="gg-layout-buttons" role="group" aria-labelledby="gg-layout-label">
                        <button class="gg-btn-secondary" id="gg-resize-window">Edit Maps layout</button>
                        <button class="gg-btn-secondary" id="gg-resize-duels" disabled>Edit Duels layout</button>
                    </div>
                </div>
                <hr class="gg-modal-divider">

                <button class="gg-btn-primary" id="gg-save-settings">Save Changes</button>
                
                <button class="gg-btn-secondary" id="gg-close-settings">Cancel</button>
            </div>
        `;
        settingsModal.querySelector('#gg-manage-token').addEventListener('click', manageGitHubToken);
        mountModal(settingsModal);

        // ADMIN MODAL
        const adminModal = document.createElement('div');
        adminModal.id = 'gg-meta-admin-modal';
        adminModal.className = 'gg-context-surface gg-context-pat';
        adminModal.style.display = 'none';
        adminModal.innerHTML = `
            <div id="gg-admin-main-view" class="gg-modal-subview">
                <div class="gg-modal-header gg-manage-header">Manage Metas</div>
                <div class="gg-modal-header gg-modal-header-with-back gg-review-header">
                    <button type="button" class="gg-modal-back-btn" id="gg-review-back" aria-label="Back to Meta List">
                        <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M19 12H5m7 7-7-7 7-7"/></svg>
                    </button>
                    <span id="gg-review-title">Manage Duplicates</span>
                    <span id="gg-review-count"></span>
                    <button type="button" id="gg-review-history" hidden>
                        <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
                            <path d="M3 11a9 9 0 1 1 2.5 7M3 5v6h6M12 7v5l3 2"/>
                        </svg>
                        <span id="gg-review-switch-label"></span>
                    </button>
                </div>
                <div class="gg-form-group gg-admin-controls">
                    <input type="text" id="gg-admin-search" class="gg-form-input" placeholder="Filter by country, title or description (e.g. Kenya; snorkel)">
                    <div class="gg-admin-sort-control">
                        <label class="gg-form-label" for="gg-admin-sort-options">Sort by</label>
                        <span class="gg-admin-sort-select-wrap">
                            <select id="gg-admin-sort-options" class="gg-form-input gg-admin-sort-select">
                                <option value="country">Country</option>
                                <option value="scope">Scope</option>
                                <option value="newest">Recently Added</option>
                            </select>
                        </span>
                    </div>
                </div>
                <div id="gg-admin-meta-list" class="gg-admin-meta-list"></div>
                <hr class="gg-modal-divider">
                <div class="gg-admin-actions">
                    <button type="button" id="gg-admin-duplicates" class="gg-btn-primary gg-btn-edit" aria-pressed="false">Manage Duplicates</button>
                    <button type="button" class="gg-btn-secondary" id="gg-admin-close-btn">Close</button>
                </div>
            </div>

            <div id="gg-admin-details-view" class="gg-modal-subview gg-hidden">
                <div class="gg-modal-header gg-modal-header-with-back">
                    <button id="gg-admin-back-btn" class="gg-modal-back-btn" title="Back to Meta List" aria-label="Back to Meta List">
                        <svg xmlns="http://www.w3.org/2000/svg" width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><line x1="19" y1="12" x2="5" y2="12"></line><polyline points="12 19 5 12 12 5"></polyline></svg>
                    </button>
                    Meta Details
                </div>

                <div class="gg-admin-details-grid">
                    <div class="gg-form-group">
                        <label class="gg-form-label">Title</label>
                        <input type="text" id="gg-admin-meta-title" class="gg-form-input">
                    </div>
                    <div class="gg-form-group">
                        <label class="gg-form-label">Image URL (optional)</label>
                        <input type="text" id="gg-admin-meta-image" class="gg-form-input">
                    </div>
                    <div class="gg-form-group">
                        <label class="gg-form-label">Description</label>
                        <textarea id="gg-admin-meta-desc" class="gg-form-input" rows="4"></textarea>
                    </div>
                    <div class="gg-form-group">
                        <label class="gg-form-label">Note</label>
                        <textarea id="gg-admin-meta-note" class="gg-form-input" rows="3"></textarea>
                    </div>
                    <div class="gg-form-group">
                        <label class="gg-form-label">Scope</label>
                        <input type="text" id="gg-admin-meta-scope" class="gg-form-input gg-hidden-control">
                        <div id="gg-admin-scope-presets" class="gg-pill-grid">
                            ${renderScopePills(ALL_SCOPES)}
                        </div>
                    </div>
                    ${renderSubregionField('gg-admin-subregions')}
                </div>

                <hr class="gg-modal-divider">

                <div class="gg-form-group">
                    <label class="gg-form-label">Linked Locations</label>
                    <div id="gg-admin-linked-locations" class="gg-admin-linked-locations"></div>
                </div>

                <hr class="gg-modal-divider">

                <div class="gg-admin-actions">
                    <button class="gg-btn-primary gg-btn-edit" id="gg-admin-save-btn">Save Meta</button>
                    <button class="gg-btn-danger" id="gg-admin-transfer-toggle-btn">Delete &amp; Reassign Links</button>
                    <button class="gg-btn-danger" id="gg-admin-delete-btn">Delete Meta</button>
                </div>
            </div>

            <div id="gg-admin-transfer-view" class="gg-modal-subview gg-hidden">
                <div class="gg-modal-header gg-modal-header-with-back">
                    <button id="gg-admin-transfer-back-btn" class="gg-modal-back-btn" title="Back to Meta Details" aria-label="Back to Meta Details">
                        <svg xmlns="http://www.w3.org/2000/svg" width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><line x1="19" y1="12" x2="5" y2="12"></line><polyline points="12 19 5 12 12 5"></polyline></svg>
                    </button>
                    Delete &amp; Reassign Links
                </div>

                <div class="gg-form-group">
                    <input type="text" id="gg-admin-transfer-search" class="gg-form-input" placeholder="Filter by country, title or description (e.g. Kenya; snorkel)">
                </div>
                <div id="gg-admin-transfer-metas" class="gg-admin-meta-list"></div>

                <hr class="gg-modal-divider">

                <button class="gg-btn-secondary" id="gg-admin-transfer-cancel-btn">Cancel Reassignment</button>
            </div>
        `;
        mountModal(adminModal);

        adminModal.querySelector('#gg-admin-scope-presets').addEventListener('click', (e) => {
            const target = getEventElementTarget(e);
            if (!target || !target.classList.contains('gg-option-pill')) return;

            setAdminScopeSelection(target.dataset.value);
        });

        const adminImageInput = adminModal.querySelector('#gg-admin-meta-image');
        adminImageInput.addEventListener('input', updateAdminImagePreview);
        adminImageInput.addEventListener('mouseenter', showAdminImageUrlPreview);
        adminImageInput.addEventListener('mouseleave', hideAdminImageUrlPreview);

        // MODAL
        const modal = document.createElement('div');
        modal.id = 'gg-meta-modal';
        modal.className = 'gg-context-surface gg-context-normal';
        modal.style.display = 'none';
        modal.innerHTML = `
            <div id="meta-main-view" class="gg-modal-subview">
                <div class="gg-modal-header">Add metas to location</div>
                
                <div class="gg-form-group">
                    <input type="text" id="meta-search" class="gg-form-input" placeholder="Filter by country, title or description (e.g. Kenya; snorkel)">
                </div>
                <div id="gg-existing-metas"></div>

                <hr class="gg-modal-divider">

                <div id="gg-selection-actions" class="gg-selection-actions">
                    <button class="gg-btn-primary" id="gg-link-selected-btn">
                        Link Selected Metas (0)
                    </button>
                </div>

                <hr class="gg-modal-divider">

                <div>
                    <button class="gg-btn-primary gg-btn-edit" id="meta-details-btn">
                        Create New Meta
                    </button>
                </div>

                <div id="gg-json-output"></div>

                <button class="gg-btn-secondary" id="meta-close-btn">Close</button>
            </div>

            <div id="meta-details-view" class="gg-modal-subview gg-hidden">
                <div class="gg-modal-header gg-modal-header-with-back">
                    <button id="meta-back-btn" class="gg-modal-back-btn" title="Back to Meta Selection" aria-label="Back to Meta Selection">
                        <svg xmlns="http://www.w3.org/2000/svg" width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><line x1="19" y1="12" x2="5" y2="12"></line><polyline points="12 19 5 12 12 5"></polyline></svg>
                    </button>
                    Meta Details
                </div>

                <div class="gg-form-group">
                    <label class="gg-form-label">Title</label>
                    <input type="text" id="meta-title" class="gg-form-input" placeholder="e.g. Kenya Snorkel">
                </div>

                <div class="gg-form-group">
                    <label class="gg-form-label">Description</label>
                    <textarea id="meta-desc" class="gg-form-input" rows="3" placeholder="Describe the hint..."></textarea>
                </div>

                <div class="gg-form-group">
                    <label class="gg-form-label">Image URL (optional)</label>
                    <input type="text" id="meta-image" class="gg-form-input" placeholder="https://...">
                </div>

                <div class="gg-form-group">
                    <label class="gg-form-label">Scope</label>
                    <input type="text" id="meta-scope" class="gg-form-input gg-hidden-control">
                    <div id="meta-scope-presets" class="gg-pill-grid">
                        ${renderScopePills(ALL_SCOPES)}
                    </div>
                </div>

                ${renderSubregionField('meta-subregions')}

                <hr class="gg-modal-divider">

                <button class="gg-btn-primary gg-btn-edit" id="meta-generate-btn">${META_SAVE_BUTTON_LABEL}</button>
            </div>
        `;

        // Scope Logic (Single-select)
        const scopeContainer = modal.querySelector('#meta-scope-presets');
        
        scopeContainer.addEventListener('click', (e) => {
            const target = getEventElementTarget(e);
            if (target && target.classList.contains('gg-option-pill')) {
                const scope = target.classList.contains('gg-selected') ? '' : target.dataset.value;
                selectScopePill(scopeContainer, 'meta-scope', 'meta-subregions', scope);
                const field = document.getElementById('meta-subregions');
                const { region, subregion } = getCurrentLocationSnapshot();
                if (scope === 'subregion' && !field.value && region && subregion) {
                    field.value = region + ' / ' + subregion;
                }
            }
        });

        // Add Toggle logic
        const showDetails = () => {
            document.getElementById('meta-main-view').classList.add('gg-hidden');
            document.getElementById('meta-details-view').classList.remove('gg-hidden');
            setUiContext(modal, 'edit');
        };
        const hideDetails = () => {
            document.getElementById('meta-details-view').classList.add('gg-hidden');
            document.getElementById('meta-main-view').classList.remove('gg-hidden');
            setUiContext(modal, 'normal');
        };

        modal.querySelector('#meta-details-btn').addEventListener('click', showDetails);
        modal.querySelector('#meta-back-btn').addEventListener('click', hideDetails);

        mountModal(modal);

        // Event Listeners
        updateAdminButtonVisibility();

        document.getElementById('gg-meta-admin-btn').addEventListener('click', async () => {
            if (!hasSavedGitHubToken()) {
                updateAdminButtonVisibility();
                await showToolAlert('No Token Saved', 'Save a GitHub token under Settings → GitHub access to manage metas.');
                return;
            }

            selectedAdminMetaId = null;
            adminSortMode = 'country';
            const searchInput = document.getElementById('gg-admin-search');
            searchInput.value = '';
            updateAdminSortButtons();
            showAdminMainView();
            renderAdminMetas();
            hidePreviewPopup();
            showAdminModal();
            requestAnimationFrame(() => searchInput.focus());
        });

        document.getElementById('gg-meta-add-btn').addEventListener('click', async () => {
            syncPanoidForUserAction('open add modal');

            // Try to recover Panoid if missing (e.g. script loaded late on result screen)
            if (!currentPanoid) {
                updateStatus('Finding location...');
                await tryRecoverPanoid();
            }

            showMetaModal();
            document.getElementById('meta-subregions').value = '';
            selectScopePill(scopeContainer, 'meta-scope', 'meta-subregions', '');
            setUiContext(modal, 'normal');
            document.getElementById('meta-main-view').classList.remove('gg-hidden');
            document.getElementById('meta-details-view').classList.add('gg-hidden');
            const searchInput = document.getElementById('meta-search');
            searchInput.value = '';
            document.getElementById('gg-json-output').style.display = 'none';
            selectedMetaIds.clear();
            updateLinkSelectedBtn();
            renderExistingMetas(); // Populate existing metas list
            requestAnimationFrame(() => searchInput.focus());
        });

        const duelsOption = settingsModal.querySelector('#gg-enable-duels');
        const duelsLayoutButton = settingsModal.querySelector('#gg-resize-duels');
        function updateLayoutButtons() {
            duelsLayoutButton.disabled = !duelsOption.checked;
        }
        duelsOption.closest('[role="radiogroup"]').addEventListener('change', updateLayoutButtons);

        document.getElementById('gg-settings-btn').addEventListener('click', () => {
            settingsModal.querySelector(duelsEnabled ? '#gg-enable-duels' : '#gg-maps-only').checked = true;
            updateLayoutButtons();
            updateTokenStatus();
            settingsModal.querySelector(magnifierEnabled ? '#gg-magnifier-on' : '#gg-magnifier-off').checked = true;
            
            // Render Scope Filter
            const scopeContainer = document.getElementById('gg-settings-scope-filter');
            scopeContainer.innerHTML = renderScopePills(ALL_SCOPES, activeScopes);

            // Add listeners
            scopeContainer.querySelectorAll('.gg-option-pill').forEach(pill => {
                pill.addEventListener('click', (e) => {
                    const target = getEventElementTarget(e);
                    if (!target) return;
                    // Only toggle UI state, do NOT save yet
                    target.classList.toggle('gg-selected');
                });
            });

            hidePreviewPopup();
            showSettingsModal();
        });

        document.getElementById('gg-save-settings').addEventListener('click', () => {
             magnifierEnabled = settingsModal.querySelector('#gg-magnifier-on').checked;
             localStorage.setItem(MAGNIFIER_ENABLED_KEY, String(magnifierEnabled));
             duelsEnabled = duelsOption.checked;
             localStorage.setItem(DUELS_ENABLED_KEY, String(duelsEnabled));
             updateVisibility();

             // Save Scopes from UI state
             const scopeContainer = document.getElementById('gg-settings-scope-filter');
             const selectedFromUI = Array.from(scopeContainer.querySelectorAll('.gg-option-pill.gg-selected'))
                                         .map(el => el.dataset.value);
             
             activeScopes = new Set(selectedFromUI);
             localStorage.setItem(ACTIVE_SCOPES_STORAGE_KEY, JSON.stringify(Array.from(activeScopes)));
             localStorage.setItem(SUBREGION_FILTER_KEY, 'true');
             
             // Refresh HUD
             if (currentPanoid) refreshDisplay();

             updateAdminButtonVisibility();
             hideSettingsModal();
             hideBackdrop();
        });

        document.getElementById('gg-close-settings').addEventListener('click', () => {
            hideSettingsModal();
            hideBackdrop();
        });

        const duplicateButton = document.getElementById('gg-admin-duplicates');
        adminModal.addEventListener('error', retryOriginalImage, true);
        function setDuplicateMode(enabled) {
            duplicateButton.setAttribute('aria-pressed', String(enabled));
            adminModal.classList.toggle('gg-reviewing-duplicates', enabled);
            duplicateReview = null;
            hidePreviewPopup();
            renderAdminMetas(document.getElementById('gg-admin-search').value);
            document.getElementById('gg-admin-meta-list').scrollTop = 0;
            (enabled ? document.getElementById('gg-review-back') : duplicateButton).focus();
        }
        duplicateButton.addEventListener('click', () => setDuplicateMode(true));
        document.getElementById('gg-review-history').addEventListener('click', toggleDuplicateHistory);
        document.getElementById('gg-review-back').addEventListener('click', () => setDuplicateMode(false));

        document.getElementById('gg-admin-search').addEventListener('input', debounce((e) => {
            if (!duplicateReview) renderAdminMetas(e.target.value);
        }));

        document.getElementById('gg-admin-sort-options').addEventListener('change', (e) => {
            adminSortMode = e.target.value || 'country';
            updateAdminSortButtons();
            renderAdminMetas(document.getElementById('gg-admin-search')?.value || '');
        });

        document.getElementById('gg-admin-close-btn').addEventListener('click', (e) => {
            e.preventDefault();
            e.stopPropagation();
            hideAdminModal();
            hideBackdrop();
            hidePreviewPopup();
        });

        document.getElementById('gg-admin-back-btn').addEventListener('click', () => {
            showAdminMainView();
            renderAdminMetas(document.getElementById('gg-admin-search')?.value || '');
        });

        document.getElementById('gg-admin-save-btn').addEventListener('click', saveAdminMeta);

        document.getElementById('gg-admin-transfer-toggle-btn').addEventListener('click', () => {
            showAdminTransferView();
        });

        document.getElementById('gg-admin-transfer-search').addEventListener('input', debounce((e) => {
            renderAdminTransferMetas(e.target.value);
        }));

        document.getElementById('gg-admin-transfer-back-btn').addEventListener('click', () => {
            showAdminDetailsView();
        });

        document.getElementById('gg-admin-transfer-cancel-btn').addEventListener('click', () => {
            showAdminDetailsView();
        });

        document.getElementById('gg-admin-delete-btn').addEventListener('click', () => deleteAdminMeta());

        const layoutTitle = hud.querySelector('.gg-resize-mode-title');
        function enterHudResizeMode(mode) {
            editingLayout = mode;
            freezeLayoutFrame();
            hideAllModals();
            hidePreviewPopup();
            layoutTitle.textContent = mode === 'duels' ? 'Move Duels HUD' : 'Move Maps HUD';
            syncHudLayout(hud);
            hud.classList.add('gg-visible', 'gg-resize-mode');
        }

        function exitHudResizeMode() {
            editingLayout = null;
            releaseLayoutFrame();
            displayedLayout = null;
            hud.classList.remove('gg-resize-mode');
            updateVisibility();
            showSettingsModal();
        }

        function startHudDrag(e, move) {
            if (!editingLayout || e.button !== 0) return;
            e.preventDefault();
            e.stopPropagation();
            const start = getCurrentHudLayout(hud);
            const handle = e.currentTarget;
            handle.setPointerCapture(e.pointerId);
            const onPointerMove = event => {
                if (event.pointerId !== e.pointerId || !editingLayout) return;
                const dx = event.clientX - e.clientX;
                const dy = event.clientY - e.clientY;
                const layout = { ...start };
                if (move) {
                    layout.left += dx;
                    layout.top += dy;
                } else {
                    layout.width = Math.max(HUD_MIN_WIDTH, Math.min(window.innerWidth - start.left - 8, start.width + dx));
                    layout.height = Math.max(HUD_MIN_HEIGHT, Math.min(window.innerHeight - start.top - 8, start.height + dy));
                }
                applyHudLayout(hud, layout);
            };
            handle.addEventListener('pointermove', onPointerMove);
            handle.addEventListener('lostpointercapture', () => {
                handle.removeEventListener('pointermove', onPointerMove);
            }, { once: true });
        }

        document.getElementById('gg-resize-window').addEventListener('click', () => enterHudResizeMode('maps'));
        duelsLayoutButton.addEventListener('click', () => enterHudResizeMode('duels'));
        layoutTitle.addEventListener('pointerdown', e => startHudDrag(e, true));
        document.getElementById('gg-resize-hitbox').addEventListener('pointerdown', e => startHudDrag(e, false));
        document.getElementById('gg-resize-save').addEventListener('click', () => {
            localStorage.setItem(HUD_LAYOUT_KEYS[editingLayout], JSON.stringify(getCurrentHudLayout(hud)));
            exitHudResizeMode();
        });
        document.getElementById('gg-resize-reset').addEventListener('click', () => {
            localStorage.removeItem(HUD_LAYOUT_KEYS[editingLayout]);
            exitHudResizeMode();
        });
        document.getElementById('gg-resize-close').addEventListener('click', exitHudResizeMode);

        document.getElementById('meta-close-btn').addEventListener('click', () => {
            hideMetaModal();
            hideBackdrop();
            hidePreviewPopup();
        });

        // Close when clicking backdrop
        document.getElementById('gg-link-selected-btn').addEventListener('click', () => {
            if (selectedMetaIds.size > 0) {
                linkMultipleMetas(Array.from(selectedMetaIds));
            }
        });

        backdrop.addEventListener('click', () => {
            const dialog = document.getElementById('gg-dialog-modal');
            if (dialog && window.getComputedStyle(dialog).display !== 'none') return;
            hideAllModals();
        });

        document.getElementById('meta-generate-btn').addEventListener('click', generateJSON);

        document.getElementById('gg-status').addEventListener('click', () => {
            syncPanoidForUserAction('manual refresh');
            updateStatus('Refreshing Data...');
            fetchLocationData();
        });

        // --- Existing Metas Browser ---
        document.getElementById('meta-search').addEventListener('input', debounce((e) => {
            renderExistingMetas(e.target.value);
        }));
    }

    /**
     * Maps country names to 2-letter ISO codes.
     * Handles normalizations and special Plonkit region cases.
     */
    const COUNTRY_CODES = {
        'alaska': 'US', 'albania': 'AL', 'american samoa': 'AS', 'andorra': 'AD', 'antarctica': 'AQ',
        'argentina': 'AR', 'australia': 'AU', 'austria': 'AT', 'azores': 'PT', 'bangladesh': 'BD',
        'belarus': 'BY', 'belgium': 'BE', 'bermuda': 'BM', 'bhutan': 'BT', 'bolivia': 'BO',
        'botswana': 'BW', 'brazil': 'BR', 'british indian ocean territory': 'IO', 'bulgaria': 'BG',
        'cambodia': 'KH', 'canada': 'CA', 'chile': 'CL', 'china': 'CN', 'christmas island': 'CX',
        'cocos islands': 'CC', 'colombia': 'CO', 'costa rica': 'CR', 'croatia': 'HR', 'curaçao': 'CW',
        'cyprus': 'CY', 'czechia': 'CZ', 'denmark': 'DK', 'dominican republic': 'DO', 'ecuador': 'EC',
        'egypt': 'EG', 'estonia': 'EE', 'eswatini': 'SZ', 'falkland islands': 'FK', 'faroe islands': 'FO',
        'finland': 'FI', 'france': 'FR', 'germany': 'DE', 'ghana': 'GH', 'gibraltar': 'GI',
        'greece': 'GR', 'greenland': 'GL', 'guam': 'GU', 'guatemala': 'GT', 'hawaii': 'US',
        'hong kong': 'HK', 'hungary': 'HU', 'iceland': 'IS', 'india': 'IN', 'indonesia': 'ID',
        'iraq': 'IQ', 'ireland': 'IE', 'isle of man': 'IM', 'israel & the west bank': 'IL', 'italy': 'IT',
        'japan': 'JP', 'jersey': 'JE', 'jordan': 'JO', 'kazakhstan': 'KZ', 'kenya': 'KE',
        'kyrgyzstan': 'KG', 'laos': 'LA', 'latvia': 'LV', 'lebanon': 'LB', 'lesotho': 'LS',
        'liechtenstein': 'LI', 'lithuania': 'LT', 'luxembourg': 'LU', 'macau': 'MO', 'madagascar': 'MG',
        'madeira': 'PT', 'malaysia': 'MY', 'mali': 'ML', 'malta': 'MT', 'martinique': 'MQ',
        'mexico': 'MX', 'monaco': 'MC', 'mongolia': 'MN', 'montenegro': 'ME', 'namibia': 'NA',
        'nepal': 'NP', 'netherlands': 'NL', 'new zealand': 'NZ', 'nigeria': 'NG', 'north macedonia': 'MK',
        'northern mariana islands': 'MP', 'norway': 'NO', 'oman': 'OM', 'pakistan': 'PK', 'panama': 'PA',
        'peru': 'PE', 'philippines': 'PH', 'pitcairn islands': 'PN', 'poland': 'PL', 'portugal': 'PT',
        'puerto rico': 'PR', 'qatar': 'QA', 'reunion': 'RE', 'romania': 'RO', 'russia': 'RU',
        'rwanda': 'RW', 'saint pierre and miquelon': 'PM', 'san marino': 'SM', 'senegal': 'SN',
        'serbia': 'RS', 'singapore': 'SG', 'slovakia': 'SK', 'slovenia': 'SI', 'south africa': 'ZA',
        'south georgia & sandwich islands': 'GS', 'south korea': 'KR', 'spain': 'ES', 'sri lanka': 'LK',
        'svalbard': 'SJ', 'sweden': 'SE', 'switzerland': 'CH', 'são tomé and príncipe': 'ST',
        'taiwan': 'TW', 'tanzania': 'TZ', 'thailand': 'TH', 'tunisia': 'TN', 'turkey': 'TR',
        'us minor outlying islands': 'UM', 'us virgin islands': 'VI', 'usa': 'US', 'uganda': 'UG', 'ukraine': 'UA',
        'uae': 'AE', 'united arab emirates': 'AE', 'uk': 'GB', 'united kingdom': 'GB', 'united states': 'US', 'united states of america': 'US',
        'uruguay': 'UY', 'vanuatu': 'VU', 'vietnam': 'VN'
    };

    function getCountryCode(countryName) {
        if (!countryName) return '??';
        const name = countryName.trim().toLowerCase();
        if (Object.hasOwn(COUNTRY_CODES, name)) return COUNTRY_CODES[name];
        const normalizedName = name.replace(/á/g, 'a').replace(/ó/g, 'o').replace(/é/g, 'e').replace(/ç/g, 'c');
        if (Object.hasOwn(COUNTRY_CODES, normalizedName)) return COUNTRY_CODES[normalizedName];

        // Normalize São Tomé variants
        if (name.includes('sao tome') || name.includes('sdo tome')) return 'ST';

        // Fallback: Generate Initials (e.g. "Some Place" -> "SP")
        const words = name.split(' ');
        if (words.length > 1) {
            return (words[0][0] + words[1][0]).toUpperCase();
        }
        return name.substring(0, 2).toUpperCase();
    }

    function updateAdminSortButtons() {
        const sortSelect = document.getElementById('gg-admin-sort-options');
        if (!sortSelect) return;

        sortSelect.value = adminSortMode;
        const selectedOption = sortSelect.selectedOptions[0];
        if (!selectedOption) return;

        const context = document.createElement('canvas').getContext('2d');
        if (!context) return;

        const styles = getComputedStyle(sortSelect);
        context.font = `${styles.fontStyle} ${styles.fontVariant} ${styles.fontWeight} ${styles.fontSize} ${styles.fontFamily}`;
        sortSelect.style.width = `${Math.ceil(context.measureText(selectedOption.text).width + 26)}px`;
    }

    const adminCollator = new Intl.Collator(undefined, { sensitivity: 'base' });

    function compareAdminText(a, b) {
        return adminCollator.compare(String(a || ''), String(b || ''));
    }

    function compareAdminCountry(metaA, metaB, codeA = getCountryCode(metaA.country), codeB = getCountryCode(metaB.country)) {
        return compareAdminText(codeA, codeB)
            || compareAdminText(metaA.country, metaB.country)
            || compareAdminText(metaA.title, metaB.title);
    }

    function getAdminMetaCreatedSortValue(meta, originalIndex) {
        const addedAtTime = Date.parse(meta.addedAt || '');
        if (Number.isFinite(addedAtTime)) return addedAtTime;
        const timestampMatch = String(meta.id || '').match(/^meta_(\d{10,})_/);
        if (timestampMatch) return Number(timestampMatch[1]);
        return originalIndex;
    }

    function getSortedAdminMetas() {
        if (sortedAdminMetas.has(adminSortMode)) return sortedAdminMetas.get(adminSortMode);
        const scopeOrder = new Map(ALL_SCOPES.map((scope, index) => [scope, index]));
        const entries = metasData.map((meta, index) => {
            let rank = 0;
            if (adminSortMode === 'scope') rank = scopeOrder.get(displayScope(meta)) ?? Number.MAX_SAFE_INTEGER;
            if (adminSortMode === 'newest') rank = -getAdminMetaCreatedSortValue(meta, index);
            return { meta, rank, code: getCountryCode(meta.country) };
        });
        entries.sort((a, b) => a.rank - b.rank || compareAdminCountry(a.meta, b.meta, a.code, b.code));
        const sorted = entries.map(entry => entry.meta);
        sortedAdminMetas.set(adminSortMode, sorted);
        return sorted;
    }

    function getMetaSearchTerms(searchTerm) {
        return searchTerm.toLowerCase().split(/[;,]/).map(term => term.trim()).filter(Boolean);
    }

    function matchesMetaSearch(meta, terms, admin = false) {
        if (!terms.length) return true;
        const text = ensureMetaSearchIndex(admin).get(meta.id) || '';
        return terms.every(term => text.includes(term));
    }

    function filterMetaList(searchTerm, { admin = false, exclude = null } = {}) {
        const terms = getMetaSearchTerms(searchTerm);
        const metas = admin ? getSortedAdminMetas() : metasData;
        if (!terms.length && !exclude) return metas;
        return metas.filter(meta => meta.id !== exclude && matchesMetaSearch(meta, terms, admin));
    }

    function resetIncrementalList(container, html = '') {
        const previous = incrementalListStates.get(container);
        previous?.observer?.disconnect();
        incrementalListStates.delete(container);
        container.innerHTML = html;
    }

    function renderIncrementalList(container, items, renderItem) {
        if (!items.length) {
            resetIncrementalList(container, '<div class="gg-form-hint gg-list-empty-state">No metas found.</div>');
            return;
        }
        resetIncrementalList(container);

        const state = { items, rendered: 0, observer: null };
        const sentinel = document.createElement('button');
        sentinel.type = 'button';
        sentinel.className = 'gg-list-load-more';

        const appendNextPage = () => {
            if (state.rendered >= items.length) return;
            const nextEnd = Math.min(state.rendered + META_LIST_PAGE_SIZE, items.length);
            const template = document.createElement('template');
            template.innerHTML = items.slice(state.rendered, nextEnd).map(renderItem).join('');
            sentinel.before(template.content);
            state.rendered = nextEnd;
            const remaining = items.length - state.rendered;
            if (remaining > 0) {
                sentinel.textContent = `${remaining} more — scroll or click to load`;
            } else {
                sentinel.remove();
                state.observer?.disconnect();
            }
        };

        sentinel.addEventListener('click', appendNextPage);
        container.appendChild(sentinel);
        incrementalListStates.set(container, state);
        appendNextPage();

        if (sentinel.isConnected && typeof IntersectionObserver === 'function') {
            state.observer = new IntersectionObserver(entries => {
                if (entries.some(entry => entry.isIntersecting)) appendNextPage();
            }, { root: container, rootMargin: '160px 0px' });
            state.observer.observe(sentinel);
        }
    }

    function getMetaListState(container) {
        let state = metaListInteractionStates.get(container);
        if (!state) {
            state = { clickHandler: null, preview: null, clickEventBound: false, previewEventsBound: false };
            metaListInteractionStates.set(container, state);
        }
        return state;
    }

    function setMetaListClickHandler(container, handler) {
        const state = getMetaListState(container);
        if (!state.clickEventBound) {
            state.clickEventBound = true;
            container.addEventListener('click', event => {
                metaListInteractionStates.get(container)?.clickHandler?.(event);
            });
        }
        state.clickHandler = handler;
    }

    function renderMetaListItem(meta, options) {
        const title = options.titleFallback ? meta.title || meta.id : meta.title;
        return `
            <div class="gg-meta-list-item${options.itemClass || ''}" data-meta-id="${escapeHtml(meta.id)}">
                <div class="gg-meta-list-main">
                    <span class="gg-country-badge" title="${escapeHtml(meta.country || 'Unknown Country')}">${escapeHtml(getCountryCode(meta.country))}</span>
                    <div class="gg-meta-list-title">${escapeHtml(title)}</div>
                    ${options.showScope ? `<span class="gg-scope-static">${escapeHtml(getScopeLabel(displayScope(meta)))}</span>` : ''}
                </div>
                ${options.actionHtml}
            </div>
        `;
    }

    function attachMetaPreview(container, modalId, options = {}) {
        const previewPopup = document.getElementById('gg-meta-preview-popup');
        const modal = document.getElementById(modalId);
        const state = getMetaListState(container);
        state.preview = { previewPopup, modal, options };

        if (!state.previewEventsBound) {
            state.previewEventsBound = true;
            container.addEventListener('mouseover', event => {
                const current = metaListInteractionStates.get(container)?.preview;
                if (!current) return;
                const item = event.target.closest(current.options.itemSelector || '.gg-meta-list-item');
                if (!item || !container.contains(item) || item.contains(event.relatedTarget)) return;
                const meta = getMetaById(item.dataset.metaId);
                if (!meta || !current.previewPopup || (current.options.requireModal && !current.modal)) return;

                delete current.previewPopup.dataset.ggPreviewCleanupId;
                current.previewPopup.dataset.ggPreviewMode = 'meta';
                current.previewPopup.classList.remove('gg-image-url-preview');
                current.previewPopup.innerHTML = renderMetaPreview(meta,
                    current.options.titleFallback ? meta.title || meta.id : meta.title);

                if (!current.modal) return;
                const modalRect = current.modal.getBoundingClientRect();
                const itemRect = item.getBoundingClientRect();
                current.previewPopup.style.left = `${modalRect.left - 290}px`;
                current.previewPopup.classList.add('gg-visible');
                current.previewPopup.style.top = `${itemRect.top + (itemRect.height / 2) - (current.previewPopup.offsetHeight / 2)}px`;
            });
            container.addEventListener('mouseout', event => {
                const item = event.target.closest('.gg-meta-list-item');
                if (item && !item.contains(event.relatedTarget)) hidePreviewPopup();
            });
        }
    }

    // Build candidate buckets only when the review opens. A common title or
    // panorama alone is never enough to suggest merging two clues.
    function findDuplicatePairs(metas, links = getMetaLocationIndex()) {
        // Most entries never share a bucket. Build phrase sets only for actual comparisons.
        function phrases(item) {
            return item.phrases ??= new Set(item.words.slice(1).map((word, i) => item.words[i] + ' ' + word));
        }
        const noLocations = new Set();
        const buckets = new Map();
        const pairs = [];
        const normalize = text => (text || '').toLowerCase().trim().replace(/\s+/g, ' ');
        for (const meta of metas) {
            const { original, src } = imageSources(meta.imageUrl);
            const image = original || src;
            const text = normalize(meta.description);
            const words = text.match(/[\p{L}\p{N}]+/gu) || [];
            const title = normalize(meta.title);
            const country = normalize(meta.country);
            const locations = links.get(meta.id)?.panoids || noLocations;
            const item = { meta, image, text, locations };
            const keys = new Set();
            if (image) keys.add('image:' + image);
            if (country && text) {
                if (title) keys.add(country + ':title:' + title);
                if (text.length >= 32) keys.add(country + ':text:' + text);
                if (words.length >= 8) {
                    keys.add(country + ':start:' + words.slice(0, 4).join(' '));
                    keys.add(country + ':end:' + words.slice(-4).join(' '));
                    item.words = words;
                }
                for (const pano of locations) keys.add(country + ':pano:' + pano);
            }
            const candidates = new Set();
            for (const key of keys) {
                if (!buckets.has(key)) buckets.set(key, []);
                const bucket = buckets.get(key);
                for (const other of bucket) candidates.add(other);
                bucket.push(item);
            }
            for (const other of candidates) {
                const sameImage = image && image === other.image;
                const sameText = text && text === other.text;
                let similar = false;
                if (!sameText && item.words && other.words) {
                    const left = phrases(item), right = phrases(other);
                    let common = 0;
                    for (const phrase of left) if (right.has(phrase)) common++;
                    similar = 2 * common >= 0.8 * (left.size + right.size);
                }
                if (!sameImage && !(sameText && text.length >= 32) && !similar) continue;
                let shared = 0;
                for (const pano of locations) if (other.locations.has(pano)) shared++;
                pairs.push({
                    metas: [other.meta, meta], shared,
                    score: (sameImage ? 4 : 0) + (sameText ? 3 : similar ? 2 : 0) + (shared ? 1 : 0)
                });
            }
        }
        return pairs.sort((a, b) => b.score - a.score || compareAdminCountry(a.metas[0], b.metas[0]));
    }

    // Only explicit calendar dates can establish which member of a pair was added later.
    function isLaterAddition(date, otherDate) {
        const valid = value => {
            if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
            const time = Date.parse(value);
            return Number.isFinite(time) && new Date(time).toISOString().slice(0, 10) === value;
        };
        return valid(date) && valid(otherDate) && date > otherDate;
    }

    function duplicateCard(pair, index) {
        const meta = pair.metas[index];
        const from = pair.metas[1 - index];
        return `<section>
            ${renderMetaPreview(meta, meta.title || 'Untitled', from)}
            <button type="button" class="gg-btn-primary" data-keep="${escapeHtml(meta.id)}" data-remove="${escapeHtml(from.id)}">Keep This</button>
        </section>`;
    }

    const KEPT_PAIRS_KEY = 'gg_kept_meta_pairs';

    // Two short checksums identify the pair and the reviewed content. A review
    // decision never needs a second stored copy of either card.
    function reviewChecksum(value) {
        let hash = 2166136261;
        for (let i = 0; i < value.length; i++) {
            hash = Math.imul(hash ^ value.charCodeAt(i), 16777619);
        }
        return (hash >>> 0).toString(16).padStart(8, '0');
    }

    function pairVersion(rows) {
        const sorted = rows.slice().sort(([a], [b]) => a.localeCompare(b));
        return reviewChecksum(JSON.stringify(sorted.map(row => row[0]))) + reviewChecksum(JSON.stringify(sorted));
    }

    function reviewFields(meta) {
        return [meta.id, meta.title, meta.description, meta.note, meta.imageUrl, meta.scope];
    }

    // Only migrate a Keep Both decision if the old snapshot reproduces its full
    // checksum. A match on IDs alone could conceal a later content change.
    function migrateReviewDecisions(snapshot) {
        const saved = JSON.parse(readStoredValue(KEPT_PAIRS_KEY, '[]'));
        if (!Array.isArray(saved) || !saved.length) return;
        const kept = new Set(saved);
        const cards = buildUniqueMetas(snapshot.userMetas, snapshot.systemMetas);
        const pairs = findDuplicatePairs(cards, indexMetaLocations(snapshot.systemLocationMap, snapshot.userLocationMap));
        let changed = false;
        for (const {metas} of pairs) {
            const oldVersion = pairVersion(metas.map(meta => [...reviewFields(meta), meta.tags]));
            if (!kept.delete(oldVersion)) continue;
            kept.add(pairVersion(metas.map(reviewFields)));
            changed = true;
        }
        if (changed) saveKeptPairs(kept);
    }

    function saveKeptPairs(kept) {
        if (kept.size) writeStoredValue(KEPT_PAIRS_KEY, JSON.stringify([...kept]));
        else clearStoredValue(KEPT_PAIRS_KEY);
    }

    function loadKeptPairs(pairs) {
        const kept = new Set();
        try {
            const saved = JSON.parse(readStoredValue(KEPT_PAIRS_KEY, '[]')) || [];
            const current = new Map(pairs.map(pair => [pair.version.slice(0, 8), pair.version]));
            const pruneMissing = completeReviewData && mutationQueue.length === 0;
            let changed = false;
            for (const entry of saved) {
                const version = entry.startsWith('[[') ? pairVersion(JSON.parse(entry).map(row => row.slice(0, 6))) : entry;
                const latest = current.get(version.slice(0, 8));
                if (latest === version || (!latest && !pruneMissing)) kept.add(version);
                else changed = true;
                if (version !== entry) changed = true;
            }
            if (changed) saveKeptPairs(kept);
        } catch (error) {
            console.warn('[BetterMetas] Could not read duplicate decisions', error);
        }
        return kept;
    }

    function toggleDuplicateHistory() {
        if (!duplicateReview) return;
        const list = document.getElementById('gg-admin-meta-list');
        duplicateReview.showKept = !duplicateReview.showKept;
        list.scrollTop = 0;
        renderDuplicateReview(list);
    }

    function renderDuplicateReview(container) {
        if (!duplicateReview || duplicateReview.metas !== metasData ||
            duplicateReview.user !== userLocationMap || duplicateReview.system !== systemLocationMap) {
            const pairs = findDuplicatePairs(metasData);
            for (const pair of pairs) {
                pair.version = pairVersion(pair.metas.map(reviewFields));
            }
            duplicateReview = {
                metas: metasData, user: userLocationMap, system: systemLocationMap,
                pairs, kept: loadKeptPairs(pairs), showKept: duplicateReview?.showKept ?? false
            };
        }
        const review = duplicateReview;
        const keptCount = review.pairs.filter(pair => review.kept.has(pair.version)).length;
        if (!keptCount) review.showKept = false;
        const pairs = review.pairs.filter(pair => review.kept.has(pair.version) === review.showKept);
        document.getElementById('gg-review-title').textContent = review.showKept ? 'Kept Pairs' : 'Manage Duplicates';
        document.getElementById('gg-review-count').textContent = String(pairs.length);
        document.getElementById('gg-review-history').hidden = !keptCount;
        document.getElementById('gg-review-switch-label').textContent = review.showKept
            ? `Pending (${review.pairs.length - keptCount})` : `Kept (${keptCount})`;
        const content = pairs.map(pair => `
            <div class="gg-duplicate-pair">
                ${duplicateCard(pair, 0)}
                <button type="button" class="gg-btn-secondary" data-both="${pair.version}">${review.showKept ? 'Return to review' : 'Keep Both'}</button>
                ${duplicateCard(pair, 1)}
            </div>`).join('');
        const scrollTop = container.scrollTop;
        resetIncrementalList(container, content || '<div class="gg-form-hint gg-list-empty-state">No pairs in this list.</div>');
        container.scrollTop = scrollTop;
        setMetaListClickHandler(container, event => {
            const button = event.target.closest('button');
            if (!button || button.disabled || review !== duplicateReview) return;
            if (review.metas !== metasData || review.user !== userLocationMap || review.system !== systemLocationMap) {
                renderDuplicateReview(container);
                return;
            }
            if (button.dataset.both) {
                const pair = pairs.find(item => item.version === button.dataset.both);
                if (!pair) return;
                const kept = loadKeptPairs(review.pairs);
                if (review.showKept) kept.delete(pair.version);
                else kept.add(pair.version);
                try {
                    saveKeptPairs(kept);
                    review.kept = kept;
                } catch (error) {
                    void showMutationError('Review Save Failed', error);
                    return;
                }
            } else if (button.dataset.keep) {
                selectedAdminMetaId = button.dataset.remove;
                void deleteAdminMeta(button.dataset.keep);
                return;
            }
            renderDuplicateReview(container);
        });
    }

    function renderAdminMetas(searchTerm = '') {
        const container = document.getElementById('gg-admin-meta-list');
        if (!container) return;

        if (document.getElementById('gg-admin-duplicates')?.getAttribute('aria-pressed') === 'true') {
            return renderDuplicateReview(container);
        }
        const sorted = filterMetaList(searchTerm, { admin: true });
        renderIncrementalList(container, sorted, meta => renderMetaListItem(meta, {
            itemClass: ' gg-admin-meta-item',
            titleFallback: true,
            showScope: true,
            actionHtml: `<button class="gg-btn-link-meta gg-btn-admin-edit" data-meta-id="${escapeHtml(meta.id)}">Edit</button>`,
        }));

        attachMetaPreview(container, 'gg-meta-admin-modal', { itemSelector: '.gg-admin-meta-item', requireModal: true, titleFallback: true });
        setMetaListClickHandler(container, event => {
            const btn = event.target.closest('.gg-btn-admin-edit');
            if (!btn) return;
            event.preventDefault();
            event.stopPropagation();
            openAdminMetaDetails(btn.dataset.metaId);
        });
    }

    function showAdminMainView() {
        setUiContext(document.getElementById('gg-meta-admin-modal'), 'pat');
        const mainView = document.getElementById('gg-admin-main-view');
        const detailsView = document.getElementById('gg-admin-details-view');
        const transferView = document.getElementById('gg-admin-transfer-view');
        if (mainView) mainView.classList.remove('gg-hidden');
        if (detailsView) detailsView.classList.add('gg-hidden');
        if (transferView) transferView.classList.add('gg-hidden');
        selectedAdminMetaId = null;
        selectedAdminTransferTargetId = null;
        hidePreviewPopup();
    }

    function showAdminDetailsView() {
        setUiContext(document.getElementById('gg-meta-admin-modal'), 'edit');
        document.getElementById('gg-admin-main-view')?.classList.add('gg-hidden');
        document.getElementById('gg-admin-transfer-view')?.classList.add('gg-hidden');
        document.getElementById('gg-admin-details-view')?.classList.remove('gg-hidden');
        selectedAdminTransferTargetId = null;
        hidePreviewPopup();
    }

    function showAdminTransferView() {
        const selectedMeta = getSelectedAdminMeta();
        if (!selectedMeta) return;

        const searchInput = document.getElementById('gg-admin-transfer-search');
        if (searchInput) searchInput.value = '';
        selectedAdminTransferTargetId = null;
        setUiContext(document.getElementById('gg-meta-admin-modal'), 'danger');
        document.getElementById('gg-admin-main-view')?.classList.add('gg-hidden');
        document.getElementById('gg-admin-details-view')?.classList.add('gg-hidden');
        document.getElementById('gg-admin-transfer-view')?.classList.remove('gg-hidden');
        renderAdminTransferMetas();
        hidePreviewPopup();
        requestAnimationFrame(() => searchInput?.focus());
    }

    function openAdminMetaDetails(metaId) {
        const meta = getMetaById(metaId);
        if (!meta) return;

        selectedAdminMetaId = metaId;
        const setValue = (id, value) => {
            const input = document.getElementById(id);
            if (input) input.value = value ?? '';
        };

        setValue('gg-admin-meta-image', meta.imageUrl || '');
        setValue('gg-admin-meta-title', meta.title || '');
        setValue('gg-admin-meta-desc', meta.description || '');
        setValue('gg-admin-meta-note', meta.note || '');
        setValue('gg-admin-subregions', Array.isArray(meta.subregions)
            ? meta.subregions.map(a => [a?.region, a?.name].join(' / ')).join('\n') : '');
        setAdminScopeSelection(displayScope(meta));
        updateAdminImagePreview();
        renderAdminLinkedLocations(meta.id);

        selectedAdminTransferTargetId = null;
        setUiContext(document.getElementById('gg-meta-admin-modal'), 'edit');

        document.getElementById('gg-admin-main-view')?.classList.add('gg-hidden');
        document.getElementById('gg-admin-transfer-view')?.classList.add('gg-hidden');
        document.getElementById('gg-admin-details-view')?.classList.remove('gg-hidden');
        hidePreviewPopup();
    }

    function renderAdminTransferMetas(searchTerm = '') {
        const container = document.getElementById('gg-admin-transfer-metas');
        if (!container) return;

        const sourceMeta = getSelectedAdminMeta();
        if (!sourceMeta) {
            resetIncrementalList(container, '<div class="gg-form-hint gg-list-empty-state">No meta selected.</div>');
            return;
        }

        const filtered = filterMetaList(searchTerm, { exclude: sourceMeta.id });
        renderIncrementalList(container, filtered, meta => renderMetaListItem(meta, {
            titleFallback: true,
            actionHtml: `<button class="gg-btn-link-meta gg-btn-transfer-meta" data-meta-id="${escapeHtml(meta.id)}">Reassign Here</button>`,
        }));

        attachMetaPreview(container, 'gg-meta-admin-modal', { requireModal: true, titleFallback: true });
        setMetaListClickHandler(container, event => {
            const btn = event.target.closest('.gg-btn-transfer-meta');
            if (!btn) return;
            event.preventDefault();
            event.stopPropagation();
            selectedAdminTransferTargetId = btn.dataset.metaId || null;
            hidePreviewPopup();
            deleteAdminMeta(selectedAdminTransferTargetId);
        });
    }

    function renderExistingMetas(searchTerm = '') {
        const container = document.getElementById('gg-existing-metas');
        if (!container) return;

        const panoid = currentPanoid || MISSING_PANOID_PLACEHOLDER;
        const linkedMetaIds = new Set(getLocationMetaIds(getCombinedLocationEntry(panoid)));

        renderIncrementalList(container, filterMetaList(searchTerm), meta => {
            const isSelected = selectedMetaIds.has(meta.id);
            const isLinked = linkedMetaIds.has(meta.id);
            const actionHtml = isLinked
                        ? '<span class="gg-meta-linked-indicator" title="Already linked to this location">Linked</span>'
                        : `<button class="gg-btn-link-meta ${isSelected ? 'gg-selected' : ''}" data-meta-id="${escapeHtml(meta.id)}">
                            ${isSelected ? 'Selected' : 'Link'}
                        </button>`;
            return renderMetaListItem(meta, { titleFallback: false, actionHtml });
        });

        attachMetaPreview(container, 'gg-meta-modal');
        setMetaListClickHandler(container, event => {
            const btn = event.target.closest('.gg-btn-link-meta');
            if (!btn) return;
            const metaId = btn.dataset.metaId;
            if (selectedMetaIds.has(metaId)) selectedMetaIds.delete(metaId);
            else selectedMetaIds.add(metaId);
            updateLinkSelectedBtn();
            btn.classList.toggle('gg-selected', selectedMetaIds.has(metaId));
            btn.textContent = selectedMetaIds.has(metaId) ? 'Selected' : 'Link';
        });
    }

    function updateLinkSelectedBtn() {
        const btn = document.getElementById('gg-link-selected-btn');
        if (!btn) return;

        const count = selectedMetaIds.size;
        btn.disabled = count === 0;
        btn.textContent = `Link Selected Metas (${count})`;
    }

    async function linkMultipleMetas(metaIds) {
        const panoid = syncPanoidForUserAction('link metas');
        if (!panoid || panoid === MISSING_PANOID_PLACEHOLDER) {
            await showToolAlert('No Location Detected', 'Please try on a game result screen.');
            return;
        }

        const token = getSettingsTokenValue();
        if (!token) {
            // Mode: Community (No Token) - Submit via GitHub Issue
            const locationSnapshot = getCurrentLocationSnapshot();
            const submission = { 
                action: "link_metas",
                panoid: panoid, 
                metaIds: metaIds,
                targetFiles: {
                    userLocations: metaIds
                },
                ...locationSnapshot
            };
            const jsonStr = stringifyJsonContent(submission);
            const repo = `${REPO_OWNER}/${REPO_NAME}`;
            const issueTitle = encodeURIComponent(`[Meta Submission] ${panoid.substring(0,15)} (Multi-Link)`);
            const body = encodeURIComponent(`## Link Multiple Metas\n\n\`\`\`json\n${jsonStr}\n\`\`\`\n\n_(Automated submission via BetterMetas Script)_`);
            const issueUrl = `https://github.com/${repo}/issues/new?title=${issueTitle}&body=${body}`;
            window.open(issueUrl, '_blank');
            startCommunitySubmissionPolling(panoid, metaIds);
            
            selectedMetaIds.clear();
            updateLinkSelectedBtn();
            renderExistingMetas(document.getElementById('meta-search')?.value || '');
            return;
        }

        // Mode: Admin (Token) - Direct API commit
        const locationSnapshot = getCurrentLocationSnapshot();
        selectedMetaIds.clear();
        updateLinkSelectedBtn();
        return enqueueMutation({ type: 'link', panoid, metaIds, locationSnapshot }, token);
    }

    async function unlinkMultipleMetas(metaIds) {
        const panoid = syncPanoidForUserAction('unlink metas');
        if (!panoid || panoid === MISSING_PANOID_PLACEHOLDER) {
            await showToolAlert('No Location Detected', 'Please try on a game result screen.');
            return;
        }

        const linkedUserMetaIds = new Set(getLocationMetaIds(userLocationMap[panoid]));
        const removableMetaIds = metaIds.filter(id => linkedUserMetaIds.has(id));
        if (removableMetaIds.length === 0) {
            await showToolAlert('Cannot Unlink Meta', 'This meta is not linked through your BetterMetas data and cannot be unlinked here.');
            return;
        }

        const token = getSettingsTokenValue();
        if (!token) {
            const locationSnapshot = getCurrentLocationSnapshot();
            const submission = {
                action: "unlink_metas",
                panoid: panoid,
                metaIds: removableMetaIds,
                targetFiles: {
                    userLocations: removableMetaIds
                },
                ...locationSnapshot
            };
            const jsonStr = stringifyJsonContent(submission);
            const repo = `${REPO_OWNER}/${REPO_NAME}`;
            const issueTitle = encodeURIComponent(`[Meta Submission] ${panoid.substring(0,15)} (Unlink)`);
            const body = encodeURIComponent(`## Unlink Metas\n\n\`\`\`json\n${jsonStr}\n\`\`\`\n\n_(Automated submission via BetterMetas Script)_`);
            const issueUrl = `https://github.com/${repo}/issues/new?title=${issueTitle}&body=${body}`;
            window.open(issueUrl, '_blank');
            return;
        }

        return enqueueMutation({ type: 'unlink', panoid, metaIds: removableMetaIds }, token);
    }

    async function generateJSON() {
        const title = document.getElementById('meta-title').value;
        const desc = document.getElementById('meta-desc').value;
        const imageUrl = getSafeImageUrl(document.getElementById('meta-image').value) || null;
        const scope = normalizeScope(document.getElementById('meta-scope').value, null);
        if (!scope) return showToolAlert('Missing Scope', 'Select a scope for this meta.');
        
        if (!title || !desc) {
            await showToolAlert('Missing Details', 'Please fill in Title and Description.');
            return;
        }

        const panoid = syncPanoidForUserAction('save meta') || MISSING_PANOID_PLACEHOLDER;
        if (panoid === MISSING_PANOID_PLACEHOLDER) {
            await showToolAlert('No Location Detected', 'Please try again on a game result screen.');
            return;
        }

        if (scope !== 'unique' && (currentLocationData.pending || !currentLocationData.country)) {
            return showToolAlert('Check Location', 'This scope needs a confirmed country. Retry the lookup or choose Unique for this panorama.');
        }
        // Generate unique meta ID
        const metaId = `meta_${Date.now()}_${Math.random().toString(36).substr(2, 5)}`;
        const locationSnapshot = getCurrentLocationSnapshot();

        const newMeta = {
            id: metaId,
            ...locationSnapshot,
            country: locationSnapshot.country || "Unknown",
            section: "User Submitted",
            title: title,
            description: desc,
            note: "",
            imageUrl: imageUrl,
            scope: scope,
            addedAt: new Date().toISOString().slice(0, 10)
        };

        if (!applyScopeSelection(newMeta, scope, 'meta-subregions')) {
            return showToolAlert('Check Subregions', 'A known country and one Region / Subregion per line are required.');
        }

        // For Issue submission, we send both the meta and the panoid to link
        const submission = {
            action: "add_meta",
            panoid: panoid,
            meta: newMeta
        };

        const output = document.getElementById('gg-json-output');
        
        // Save to GitHub
        const token = getSettingsTokenValue();
        
        // Mode: Community (No Token)
        if (!token) {
            const jsonStr = stringifyJsonContent(submission);
            
            // Create Issue URL
            const repo = `${REPO_OWNER}/${REPO_NAME}`;
            const issueTitle = encodeURIComponent(`[Meta Submission] ${panoid.substring(0,15)}`);
            const body = encodeURIComponent(
                `## New Meta Submission\n\n` +
                `**Location:** ${panoid}\n\n` +
                `\`\`\`json\n${jsonStr}\n\`\`\`\n\n` +
                `_(Automated submission via BetterMetas Script)_`
            );
            
            const issueUrl = `https://github.com/${repo}/issues/new?title=${issueTitle}&body=${body}`;
            
            const submitIssue = await showToolConfirm(
                'Submit Community Contribution?',
                'No GitHub token was found. Submit this meta as a community contribution via GitHub Issues?',
                { confirmText: 'Open GitHub Issue', cancelText: 'Show JSON Instead' }
            );

            if (submitIssue) {
                window.open(issueUrl, '_blank');
                startCommunitySubmissionPolling(panoid, [newMeta.id]);
            } else {
                 // Fallback to copy-paste
                output.textContent = "Token missing. Copy this:\n" + jsonStr;
                output.style.display = 'block';
            }
            return;
        }

        // Mode: Admin (Token)
        return enqueueMutation({ type: 'add', panoid, meta: newMeta, locationSnapshot }, token);
    }

    async function saveAdminMeta() {
        const token = getSettingsTokenValue();
        if (!token) {
            await showToolAlert('No Token Saved', 'Cannot edit metas without a saved GitHub token.');
            updateAdminButtonVisibility();
            return;
        }

        const existingMeta = getSelectedAdminMeta();
        if (!existingMeta) {
            await showToolAlert('No Meta Selected', 'Select a meta first.');
            return;
        }

        const updatedMeta = getAdminMetaFromForm(existingMeta);
        if (!applyScopeSelection(updatedMeta, updatedMeta.scope, 'gg-admin-subregions')) {
            return showToolAlert('Check Subregions', 'A known country and one Region / Subregion per line are required.');
        }
        if (!updatedMeta.title || !updatedMeta.description) {
            await showToolAlert('Missing Details', 'Please fill in Title and Description.');
            return;
        }

        const source = getAdminMetaSource(existingMeta.id);
        return enqueueMutation({ type: 'edit', source, meta: updatedMeta }, token);
    }

    async function deleteAdminMeta(transferTargetId = null) {
        if (transferTargetId && typeof transferTargetId !== 'string') {
            transferTargetId = null;
        }

        const token = getSettingsTokenValue();
        if (!token) {
            await showToolAlert('No Token Saved', 'Cannot delete metas without a saved GitHub token.');
            updateAdminButtonVisibility();
            return;
        }

        const existingMeta = getSelectedAdminMeta();
        if (!existingMeta) {
            await showToolAlert('No Meta Selected', 'Select a meta first.');
            return;
        }

        const normalizedTransferTargetId = (transferTargetId || selectedAdminTransferTargetId || '').trim();
        const transferTarget = normalizedTransferTargetId ? getMetaById(normalizedTransferTargetId) : null;
        if (normalizedTransferTargetId && !transferTarget) {
            await showToolAlert('Unknown Transfer Target', `No meta found with ID ${normalizedTransferTargetId}.`);
            return;
        }
        if (normalizedTransferTargetId === existingMeta.id) {
            await showToolAlert('Invalid Transfer Target', 'Transfer target must be a different meta.');
            return;
        }

        const counts = getAdminMetaLocationCounts(existingMeta.id);
        const actionLabel = normalizedTransferTargetId
            ? `delete "${existingMeta.title || existingMeta.id}" (${existingMeta.id}) and transfer ${counts.total} locations to "${transferTarget.title || transferTarget.id}" (${transferTarget.id})? Only the target's text and image will remain.`
            : `delete "${existingMeta.title || existingMeta.id}" and unlink it from ${counts.total} locations?`;
        const confirmed = await showToolConfirm(
            'Delete Meta',
            `This will ${actionLabel}`,
            {
                confirmText: normalizedTransferTargetId ? 'Delete & Reassign' : 'Delete Meta',
                cancelText: 'Cancel',
                danger: true
            }
        );
        if (!confirmed) return;

        const source = getAdminMetaSource(existingMeta.id);
        const deletedMetaId = existingMeta.id;
        selectedAdminMetaId = null;
        selectedAdminTransferTargetId = null;
        return enqueueMutation({
            type: 'delete', source, metaId: deletedMetaId, title: existingMeta.title,
            transferTargetId: normalizedTransferTargetId
        }, token);
    }

    function updateHUD(metas, predicted = []) {
        const container = document.getElementById('gg-meta-container');
        if (!container) return;
        const exactMetas = metas || [];
        const predictedMetas = predicted || [];
        const canEditMetas = hasSavedGitHubToken();
        const userLinkedMetaIds = new Set(getLocationMetaIds(userLocationMap[currentPanoid]));
        const renderKey = JSON.stringify([
            currentPanoid,
            metaRenderVersion,
            canEditMetas,
            currentLocationData.pending,
            currentLocationData.subregion,
            exactMetas.map(meta => meta.id),
            predictedMetas.map(meta => meta.id),
            exactMetas.filter(meta => userLinkedMetaIds.has(meta.id)).map(meta => meta.id)
        ]);
        if (renderKey === lastHudRenderKey) return;
        resetHudImageLoading(container);

        if (exactMetas.length === 0 && predictedMetas.length === 0) {
            const message = currentLocationData.pending ? 'Checking location…' : 'No active hints for this location.';
            container.innerHTML = `<div class="gg-muted-empty-state">${message}</div>`;
            lastHudRenderKey = renderKey;
            return;
        }

        const renderMeta = (m, isPredicted = false) => {
             const isUserLinked = userLinkedMetaIds.has(m.id);
             const titleAction = isPredicted ? 'link' : (isUserLinked ? 'unlink' : '');
             const titleText = m.title || m.id;
             const titleTooltip = canEditMetas
                 ? 'Click for Meta Actions'
                 : (titleAction === 'link' ? 'Click to Link to this Location' : 'Click to Unlink from this Location');
             const titleAttr = (titleAction || canEditMetas)
                 ? `class="gg-clickable-meta-title" data-meta-id="${escapeHtml(m.id)}" data-meta-title="${escapeHtml(titleText)}" data-action="${escapeHtml(titleAction)}" title="${escapeHtml(titleTooltip)}"`
                 : '';
             
             // Badge logic
             let badge = '';
            if (isPredicted) {
                 const scope = displayScope(m);
                 const reason = scope === 'subregion'
                     ? [currentLocationData.subregion, currentLocationData.region, m.country].filter(Boolean).join(', ')
                     : getScopeLabel(scope);
                 badge = `<span class="gg-meta-badge gg-meta-badge-predicted" title="${escapeHtml(reason)}">PREDICTED</span>`;
             } else {
                 // Linked badge - Styled with Green to match theme
                 badge = '<span class="gg-meta-badge gg-meta-badge-linked">LINKED</span>';
             }

             return `
            <div class="gg-meta-row ${isPredicted ? 'gg-meta-row-predicted' : ''}">
                <div class="gg-meta-item-title">
                    <span ${titleAttr}>${escapeHtml(titleText)}</span>
                    ${badge}
                </div>
                ${renderMetaImage(m.imageUrl, true)}
                <div class="gg-meta-description">${escapeHtml(clueDescription(m))}</div>
            </div>
            `;
        };

        const exactHtml = exactMetas.map(m => renderMeta(m, false)).join('');
        const predictedHtml = predictedMetas.map(m => renderMeta(m, true)).join('');

        container.innerHTML = exactHtml + predictedHtml;
        startHudImageLoading(container);

        container.querySelectorAll('.gg-clickable-meta-title').forEach(titleEl => {
            titleEl.addEventListener('click', () => {
                handleMetaTitleClick(titleEl.dataset.metaId, titleEl.dataset.metaTitle || '', titleEl.dataset.action || '');
            });
        });
        lastHudRenderKey = renderKey;
    }

    function openMetaEditorFromTitle(metaId) {
        if (!hasSavedGitHubToken()) {
            updateAdminButtonVisibility();
            return showToolAlert('No Token Saved', 'Save a GitHub token under Settings → GitHub access to edit metas.');
        }

        const meta = getMetaById(metaId);
        if (!meta) {
            return showToolAlert('Meta Not Found', 'This meta could not be found in the loaded BetterMetas data.');
        }

        hidePreviewPopup();
        showAdminModal();
        openAdminMetaDetails(metaId);
        requestAnimationFrame(() => document.getElementById('gg-admin-meta-title')?.focus());
        return Promise.resolve();
    }

    async function handleMetaTitleClick(metaId, title, action = '') {
        if (!hasSavedGitHubToken()) {
            if (action) await quickToggleMeta(metaId, title, action);
            return;
        }

        const selectedAction = await showMetaTitleActionDialog({
            title,
            action,
            canEdit: true
        });

        if (selectedAction === 'edit') {
            await openMetaEditorFromTitle(metaId);
            return;
        }

        if (selectedAction === 'unlink') {
            unlinkMultipleMetas([metaId]);
            return;
        }

        if (selectedAction === 'link') {
            linkMultipleMetas([metaId]);
        }
    }

    async function quickToggleMeta(metaId, title, action = 'link') {
        if (action === 'unlink') {
            const confirmed = await showToolConfirm(
                'Unlink Meta',
                `Unlink "${title}" from this location? The meta itself will not be deleted.`,
                { confirmText: 'Unlink', cancelText: 'Cancel', danger: true }
            );
            if (confirmed) {
                unlinkMultipleMetas([metaId]);
            }
            return;
        }

        const confirmed = await showToolConfirm(
            'Link Meta',
            `Link "${title}" to this location?`,
            { confirmText: 'Link', cancelText: 'Cancel' }
        );
        if (confirmed) {
            linkMultipleMetas([metaId]);
        }
    }

    function refreshDisplay() {
        if (!currentPanoid) return;

        // Ensure metasData is loaded
        if (!metasData || metasData.length === 0) {
            debugLog('[BetterMetas] metasData not loaded yet, skipping display refresh');
            return;
        }

        debugLog(`[BetterMetas] refreshDisplay for ID: "${currentPanoid}"`);

        // Check for an exact match across system and user locations.
        const entry = getCombinedLocationEntry(currentPanoid);
        const metaIds = getLocationMetaIds(entry);

        // Helper to check scope
        const isScopeActive = (m) => {
            return activeScopes.has(displayScope(m));
        };

        // Scope filters only apply to predictions.
        const exactMetas = sortLinkedMetasByPrecision(metaIds.map(id => {
            const found = getMetaById(id);
            if (!found) console.warn('[BetterMetas] Could not find exact meta data for ID:', id);
            return found;
        }).filter(Boolean));

        // Get predicted/nearby metas
        const predictedMetas = evaluateProximityMetas()
            .filter(pm => !metaIds.includes(pm.id))
            .filter(isScopeActive);
        
        debugLog(`[BetterMetas] Found ${exactMetas.length} exact and ${predictedMetas.length} predicted metas (Filtered).`);

        if (exactMetas.length > 0 || predictedMetas.length > 0) {
            updateHUD(exactMetas, predictedMetas);
        } else {
            updateHUD(null);
        }
    }

    function updateStatus(msg) {
        const el = document.getElementById('gg-status');
        if (el) el.textContent = msg;
    }

    function isValidPanoid(panoid) {
        return !!(panoid && typeof panoid === 'string' && panoid.length > 5);
    }

    function getStreetViewPanoid() {
        try {
            if (svInstance && typeof svInstance.getPano === 'function') {
                const panoid = svInstance.getPano();
                if (isValidPanoid(panoid)) return panoid;
            }
        } catch (err) {
            console.warn('[BetterMetas] Could not read active StreetView panoid:', err);
        }

        return null;
    }

    function readPanoidFromStreetView(instance, reason = 'streetview sync') {
        try {
            if (!instance || typeof instance.getPano !== 'function') return null;
            if (streetViewListenerInstance && instance !== streetViewListenerInstance) return null;
            const panoid = instance.getPano();
            if (!isValidPanoid(panoid)) return null;
            svInstance = instance;
            debugLog(`[BetterMetas] StreetView panoid from ${reason}:`, panoid);
            checkLocation(panoid);
            return panoid;
        } catch (err) {
            console.warn(`[BetterMetas] Could not sync StreetView panoid from ${reason}:`, err);
            return null;
        }
    }

    function registerStreetViewInstance(instance, reason = 'StreetView instance') {
        if (!instance) return;

        if (streetViewListenerInstance !== instance) {
            streetViewListenerHandles.forEach(handle => {
                try {
                    win.google?.maps?.event?.removeListener?.(handle);
                } catch (err) {
                    console.warn('[BetterMetas] Could not release an old StreetView listener:', err);
                }
            });
            streetViewListenerHandles = [];
            streetViewListenerInstance = instance;
        }
        svInstance = instance;

        if (streetViewListenerHandles.length === 0 && win.google?.maps?.event) {
            streetViewListenerHandles.push(win.google.maps.event.addListener(instance, 'pano_changed', () => {
                readPanoidFromStreetView(instance, 'pano_changed');
            }));

            streetViewListenerHandles.push(win.google.maps.event.addListener(instance, 'status_changed', () => {
                if (instance !== streetViewListenerInstance) return;
                svInstance = instance;
                extractLocationData();
                setTimeout(() => readPanoidFromStreetView(instance, 'status_changed'), 0);
            }));
        }

        readPanoidFromStreetView(instance, reason);
        setTimeout(() => readPanoidFromStreetView(instance, `${reason} delayed`), 100);
        setTimeout(() => readPanoidFromStreetView(instance, `${reason} settled`), STREETVIEW_RETRY_DELAY_MS);
    }

    function syncPanoidForUserAction(reason = 'user action') {
        const visiblePanoid = getStreetViewPanoid();
        const queuedPanoid = isValidPanoid(nextPanoid) ? nextPanoid : null;
        const activePanoid = visiblePanoid || queuedPanoid || currentPanoid;

        if (!isValidPanoid(activePanoid)) return null;

        if (visiblePanoid && queuedPanoid && visiblePanoid !== queuedPanoid) {
            debugLog(`[BetterMetas] Ignoring queued panoid for ${reason}; visible panoid wins: ${visiblePanoid} (queued ${queuedPanoid})`);
        }

        if (activePanoid !== currentPanoid) {
            debugLog(`[BetterMetas] Syncing active panoid for ${reason}: ${activePanoid} (was ${currentPanoid || 'none'})`);
            currentLocationData = {};
            currentPanoid = activePanoid;
            nextPanoid = null;
            updateStatus(`ID: ${currentPanoid.substring(0,12)}...`);
            extractLocationData();
            refreshDisplay();
        }

        return currentPanoid;
    }

    async function tryRecoverPanoid() {
        return syncPanoidForUserAction('panoid recovery');
    }

    // --- Logic ---
    function getHaversineDistance(lat1, lon1, lat2, lon2) {
        const R = 6371; // km
        const dLat = (lat2 - lat1) * Math.PI / 180;
        const dLon = (lon2 - lon1) * Math.PI / 180;
        const a = Math.sin(dLat / 2) * Math.sin(dLat / 2) +
                  Math.cos(lat1 * Math.PI / 180) * Math.cos(lat2 * Math.PI / 180) *
                  Math.sin(dLon / 2) * Math.sin(dLon / 2);
        const c = 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
        return R * c;
    }

    function evaluateProximityMetas() {
        if (currentLocationData.countryConflict || currentLocationData.pending) return [];
        const curLat = normalizeCoordinate(currentLocationData.lat);
        const curLng = normalizeCoordinate(currentLocationData.lng);
        const curCountry = normalizeCountry(currentLocationData.country, curLat, curLng);
        const curNomCountry = normalizeCountry(currentLocationData.nominatimCountry, curLat, curLng);
        const country = curCountry === 'Unknown' ? curNomCountry : curCountry;
        const levels = addressLevels(country, currentLocationData.region, currentLocationData.subregion);
        const curRegion = currentLocationData.country === 'Åland Islands' ? 'Åland' : levels.region;
        // UK geocoders often return England as the region and the county separately.
        let subregion = levels.subregion;
        if (country === 'United Kingdom') {
            const counties = [subregion, currentLocationData.googleCounty, currentLocationData.nominatimCounty].filter(Boolean);
            subregion = counties.every(name => areaKey(name, country, 'subregion') ===
                areaKey(counties[0], country, 'subregion')) ? counties[0] : null;
        }
        const confirmedPair = currentLocationData.region && subregion && !nestedArea(country, currentLocationData.region);
        const curCity = currentLocationData.city;
        
        const curRoads = getNormalizedRoadNames(currentLocationData.road);

        if (curLat === null || curLng === null) return [];

        const matchedMetaIds = new Set();
        const matches = [];
        if (proximityIndexDirty) rebuildProximityIndexes();
        const proximityCacheKey = JSON.stringify([
            proximityIndexVersion,
            curLat,
            curLng,
            curCountry,
            curNomCountry,
            currentLocationData.region || '',
            subregion || '',
            curCity || '',
            curRoads
        ]);
        if (proximityCacheKey === lastProximityCacheKey) return lastProximityMatches;

        // Some guides cover a subdivision that geocoders report under its parent country.
        const parents = {
            Alaska: 'United States of America', Hawaii: 'United States of America',
            'Puerto Rico': 'United States of America', Guam: 'United States of America',
            'American Samoa': 'United States of America', 'US Virgin Islands': 'United States of America',
            'Northern Mariana Islands': 'United States of America',
            Madeira: 'Portugal', Azores: 'Portugal', Svalbard: 'Norway',
            'Christmas Island': 'Australia', 'Cocos Islands': 'Australia'
        };
        const currentCountries = new Set([curCountry !== 'Unknown' ? curCountry : curNomCountry]);
        const matchesCountry = country => country !== 'Unknown' && (currentCountries.has(country) ||
            (currentCountries.has(parents[country]) && placeMatches(country, curRegion, 'region')));
        const matchesScope = (meta, entry) => {
            const scope = normalizeScope(meta.scope, null);
            if (!scope || scope === 'unique') return false;
            const distance = DISTANCE_KM.get(scope);
            if (distance > 0) {
                if (entry.lat === null || entry.lng === null) return false;
                if (curCountry !== 'Unknown' || curNomCountry !== 'Unknown') {
                    if (!matchesCountry(entry.country)) return false;
                }
                return getHaversineDistance(curLat, curLng, entry.lat, entry.lng) <= distance;
            }
            if (!matchesCountry(entry.country)) return false;
            if (scope === 'countrywide') return true;
            if (scope === 'subregion' || (scope === 'region' && Object.hasOwn(meta, 'subregions'))) {
                // A legacy province alone can identify its parent for a regional
                // clue, but a refined clue needs both address fields.
                return Boolean(confirmedPair && Array.isArray(meta.subregions) &&
                    meta.subregions.some(area => area?.region && area.name &&
                        areaKey(area.region, entry.country, 'region') === areaKey(curRegion, entry.country, 'region') &&
                        areaKey(area.name, entry.country, 'subregion') === areaKey(subregion, entry.country, 'subregion')));
            }
            if (scope === 'region') {
                return (curRegion && [entry.region].flat().some(name => {
                    if (!name) return false;
                    // Legacy province anchors must not expand to the whole community.
                    const child = nestedArea(entry.country, name);
                    if (child) return subregion &&
                        areaKey(child.region, country, 'region') === areaKey(curRegion, country, 'region') &&
                        areaKey(child.subregion, country, 'subregion') === areaKey(subregion, country, 'subregion');
                    // Only curated regions may expand a legacy province to its parent.
                    const target = meta.region ? curRegion : currentLocationData.region;
                    return target && areaKey(name, entry.country, scope) === areaKey(target, entry.country, scope);
                })) ||
                    (entry.country === 'United Kingdom' && placeMatches(entry.region, subregion, scope));
            }
            if (scope === 'city') return placeMatches(entry.city, curCity, scope);
            if (scope === 'road') {
                // A section still requires a road match. Distance can only narrow it.
                const bounded = meta.roadRadiusKm != null;
                if (bounded) {
                    if (!Number.isFinite(meta.roadRadiusKm) || meta.roadRadiusKm <= 0 ||
                        entry.lat === null || entry.lng === null ||
                        getHaversineDistance(curLat, curLng, entry.lat, entry.lng) > meta.roadRadiusKm) return false;
                }
                const names = bounded && meta.road ? getNormalizedRoadNames(meta.road) : entry.roads;
                return curRoads.some(road => names.some(name => roadMatches(road, name)));
            }
            return false;
        };

        // A curated name takes priority over an example panorama's address.
        // Exact panorama links are handled independently in refreshDisplay.
        const unknown = curCountry === 'Unknown' && curNomCountry === 'Unknown';
        countryCandidates(indexedLocationEntries, matchesCountry, unknown).forEach(entry => {
            entry.metaIds.forEach(id => {
                if (matchedMetaIds.has(id)) return;
                const meta = getMetaById(id);
                if (!meta || meta.scope === 'countrywide' || meta.scope === 'unique' || Object.hasOwn(meta, 'subregions')) return;
                if (NAMED_SCOPES.includes(meta.scope) && meta[meta.scope] &&
                    !(meta.scope === 'road' && meta.roadRadiusKm != null)) return;
                if (meta.country && normalizeCountry(meta.country, entry.lat, entry.lng) !== entry.country) return;
                if (matchesScope(meta, entry)) {
                    matchedMetaIds.add(id);
                    matches.push(meta);
                }
            });
        });

        countryCandidates(indexedStaticMetas, matchesCountry, unknown).forEach(entry => {
            const meta = entry.meta;
            if (!matchedMetaIds.has(meta.id) && matchesScope(meta, entry)) {
                matchedMetaIds.add(meta.id);
                matches.push(meta);
            }
        });

        lastProximityCacheKey = proximityCacheKey;
        lastProximityMatches = matches;
        return matches;
    }

    // Keep the CSS module names for older result layouts.
    const ROUND_RESULT_SELECTOR = [
        '[data-qa="round-result"]',
        '[data-qa="standard-round-result"]',
        '[data-qa="close-round-result"]',
        'div[class*="result-layout_root__"]',
        'div[class*="round-result_root__"]'
    ].join(', ');

    function isRoundResult() {
        // A background tab may navigate between games without a poll in between.
        if (window.location.pathname !== resultPath) {
            resultPath = window.location.pathname;
            resultElement = null;
            visibilityResultActive = false;
            userDismissed = false;
        }
        const mode = getHudMode(resultPath);
        if (!mode || (mode === 'duels' && !duelsEnabled)) return false;

        for (const element of document.querySelectorAll(ROUND_RESULT_SELECTOR)) {
            if (!isVisibleResult(element)) continue;
            resultElement = element;
            return true;
        }
        return false;
    }

    function isVisibleResult(element) {
        if (element.isConnected === false) return false;
        // Duels keeps the result mounted while the next round counts down.
        const root = element.closest?.('[data-qa="round-result"]');
        if (root && getHudMode(resultPath) === 'duels') {
            if (finishedDuelsResults.has(root)) return false;
            if (root.querySelector('[class*="_countdownContainer_"]')) {
                // The countdown can disappear before its outgoing result does.
                finishedDuelsResults.add(root);
                return false;
            }
        }
        if (element.checkVisibility?.({ opacityProperty: true, visibilityProperty: true }) === false) return false;
        const rect = element.getBoundingClientRect();
        return rect.width > 0 && rect.height > 0 && rect.bottom > 0 && rect.right > 0 &&
            rect.top < window.innerHeight && rect.left < window.innerWidth;
    }

    // Observe the countdown and removal of the result or any of its parents.
    // Avoid watching unrelated DOM updates across the entire game.
    function watchResultEnd(element) {
        if (element === observedResult) return;
        observedResult = element;
        resultObserver?.disconnect();
        if (!element || !window.MutationObserver) return;
        resultObserver ??= new window.MutationObserver(() => {
            if (!resultElement || window.location.pathname !== resultPath || !isVisibleResult(resultElement)) {
                updateVisibility(false);
            }
        });
        for (let node = element; node; node = node.parentElement) {
            resultObserver.observe(node, {
                childList: true,
                subtree: node === element,
                attributeFilter: ['class', 'style', 'hidden']
            });
        }
    }

    function updateVisibility(resultActive = isRoundResult()) {
        const hud = document.getElementById('gg-meta-hud');
        if (!hud) return;

        syncHudLayout(hud);
        const resultBecameActive = resultActive && !visibilityResultActive;
        visibilityResultActive = resultActive;
        watchResultEnd(resultActive ? resultElement : null);
        if (!resultActive) {
            resultElement = null;
            userDismissed = false;
        }

        const shouldShow = Boolean(editingLayout) || (resultActive && !userDismissed);
        document.body.classList.toggle('gg-hud-active', shouldShow);
        if (!shouldShow || editingLayout) {
            const lens = hud.querySelector('#gg-image-lens');
            if (!lens.hidden) lens.hidden = true;
        }
        hud.classList.toggle('gg-visible', shouldShow);
        if (resultBecameActive || (resultActive && !currentPanoid)) {
            syncPanoidForUserAction('result visibility');
            if (currentLocationData.deferred) {
                currentLocationData.deferred = false;
                void geocodePoint(currentLocationData);
            }
        }
    }

    function checkLocation(panoid, options = {}) {
        if (!panoid || typeof panoid !== 'string' || panoid.length <= 5) return;
        
        // Lock Mechanism:
        // If on result screen, queue updates instead of applying immediately
        // to prevent UI jitter when reviewing previous rounds.
        const onResultScreen = isRoundResult();
        const shouldHoldForResult = onResultScreen && !userDismissed && !options.bypassResultLock;
        if (currentPanoid && currentPanoid !== panoid && shouldHoldForResult) {
            // Never show hints for the incoming panorama over a stale result.
            if (visibilityResultActive) {
                userDismissed = true;
                updateVisibility(true);
            }
            nextPanoid = panoid;
            return;
        }

        const changed = (panoid !== currentPanoid);
        currentPanoid = panoid;
        nextPanoid = null;
        
        if (changed) {
            currentLocationData = {};
            debugLog('[BetterMetas] New Location detected:', panoid);
            updateStatus(`ID: ${panoid.substring(0,12)}...`);
            
            // Trigger Location Data Extraction Immediately
            extractLocationData();
        }

        // Trigger Display Refresh (this handles checking if data is loaded)
        refreshDisplay();
    }
    
    const NOM_CACHE_KEY = 'gg_nominatim_en_v1';
    const NOM_ADDRESS_VERSION = 2;
    const NOM_NEXT_KEY = 'gg_nominatim_next';
    const NOM_MAX_AGE = 7 * 86400000;
    let nextLookup = 0;

    function lookupNominatim(lat, lng, signal) {
        const run = async () => {
            const stored = typeof GM_getValue === 'function';
            const endpoint = stored ? GM_getValue('gg_nominatim_endpoint', undefined) : undefined;
            const url = reverseLookupUrl(lat, lng, endpoint || undefined);
            if (!url.startsWith('https://') || signal.aborted) return {};
            const cache = stored ? GM_getValue(NOM_CACHE_KEY, []) : [];
            const fresh = cache.filter(item => item.version === NOM_ADDRESS_VERSION && Date.now() - item.time < NOM_MAX_AGE);
            const hit = fresh.find(item => item.url === url);
            if (hit) return hit.address;

            const next = Math.max(nextLookup, stored ? GM_getValue(NOM_NEXT_KEY, 0) : 0);
            const wait = next - Date.now();
            if (wait > 1500) return {};
            if (wait > 0) await new Promise(resolve => setTimeout(resolve, wait));
            if (signal.aborted) return {};
            nextLookup = Date.now() + 1200;
            if (stored) GM_setValue(NOM_NEXT_KEY, nextLookup);
            const response = await fetch(url, { signal, credentials: 'omit' });
            if (response.status === 429 || response.status === 503) {
                const delay = Number(response.headers?.get('Retry-After')) || 60;
                nextLookup = Date.now() + Math.max(60, delay) * 1000;
                if (stored) GM_setValue(NOM_NEXT_KEY, nextLookup);
                return {};
            }
            if (response.ok === false) return {};
            const data = await response.json();
            if (!data?.address?.country || signal.aborted) return {};
            const address = nominatimAddress(data.address);
            if (stored) {
                fresh.push({ url, time: Date.now(), address, version: NOM_ADDRESS_VERSION });
                GM_setValue(NOM_CACHE_KEY, fresh.slice(-256));
            }
            return address;
        };
        // One queue across tabs of this origin. Never request a stale point
        // after waiting for another result to finish.
        return window.navigator?.locks?.request
            ? window.navigator.locks.request('bettermetas-nominatim', {signal}, run) : run();
    }

    async function geocodePoint(point) {
        const { lat, lng } = point;
        const panoid = currentPanoid;
        activeNominatimController?.abort();
        const controller = new AbortController();
        activeNominatimController = controller;
        const google = !win.google?.maps?.Geocoder ? Promise.resolve({}) : new Promise((resolve, reject) => {
            sharedGeocoder ||= new win.google.maps.Geocoder();
            sharedGeocoder.geocode({ location: { lat, lng }, language: 'en' }, (results, status) => {
                if (status === 'OK' && results?.[0]) resolve(results[0].address_components);
                else reject(new Error(status));
            });
        }).then(googleAddress);
        const nominatim = lookupNominatim(lat, lng, controller.signal);
        let timer;
        const timeout = new Promise(resolve => { timer = setTimeout(() => resolve({}), 3500); });
        const [g, n] = await Promise.all([google, nominatim].map(request =>
            Promise.race([request.catch(() => ({})), timeout])));
        clearTimeout(timer);
        controller.abort();
        if (activeNominatimController === controller) activeNominatimController = null;
        if (currentLocationData !== point || currentPanoid !== panoid) return;
        Object.assign(point, resolveAddress(g, n, lat, lng, getCombinedLocationEntry(panoid)), {
            pending: false, retryAfter: g.country && n.country ? Infinity : Date.now() + 10000
        });
        if (currentPanoid) refreshDisplay();
    }

    function extractLocationData(attempt = 0, extractionId = null) {
        const maxAttempts = 10;
        if (extractionId === null) {
            extractionId = ++locationExtractionSequence;
        }
        if (extractionId !== locationExtractionSequence) return;
        
        if (!svInstance) {
            debugLog(`[BetterMetas] extractLocationData: No svInstance available yet (Attempt ${attempt+1}/${maxAttempts}).`);
            if (attempt < maxAttempts) {
                setTimeout(() => extractLocationData(attempt + 1, extractionId), STREETVIEW_RETRY_DELAY_MS);
            }
            return;
        }

        if (attempt === 0) debugLog('[BetterMetas] extractLocationData: Triggered.');

        // Give it a moment for data to populate in the instance if it's fresh
        setTimeout(() => {
            if (extractionId !== locationExtractionSequence) return;
            try {
                // Check if we can get location data
                let loc = null;
                if (typeof svInstance.getLocation === 'function') {
                    loc = svInstance.getLocation();
                } 
                
                if (loc) {
                    const latLng = loc.latLng;
                    const lat = typeof latLng?.lat === 'function' ? latLng.lat() : latLng?.lat;
                    const lng = typeof latLng?.lng === 'function' ? latLng.lng() : latLng?.lng;
                    if (!Number.isFinite(lat) || !Number.isFinite(lng) ||
                        (loc.pano && currentPanoid && loc.pano !== currentPanoid)) {
                        if (attempt < maxAttempts) extractLocationData(attempt + 1, extractionId);
                        return;
                    }
                    const key = lat.toFixed(5) + ',' + lng.toFixed(5);
                    if (currentLocationData.key === key &&
                        (currentLocationData.pending || Date.now() < currentLocationData.retryAfter)) return;
                    const point = { lat: Number(lat.toFixed(5)), lng: Number(lng.toFixed(5)), key, pending: true };
                    currentLocationData = point;
                    if (currentPanoid) refreshDisplay();
                    if (visibilityResultActive && !userDismissed) void geocodePoint(point);
                    else point.deferred = true;
                } else {
                    debugLog(`[BetterMetas] svInstance.getLocation() returned null/empty (Attempt ${attempt+1}/${maxAttempts}).`);
                    if (attempt < maxAttempts) {
                        extractLocationData(attempt + 1, extractionId);
                    }
                }
            } catch (e) {
                console.warn('[BetterMetas] Error accessing location data:', e);
            }
        }, STREETVIEW_RETRY_DELAY_MS);
    }

    function decodeGitHubJsonContent(content) {
        const decoded = decodeURIComponent(escape(window.atob((content || '').replace(/\n/g, ""))));
        return parseGitHubJsonText(decoded);
    }

    function encodeGitHubJsonContent(content) {
        return window.btoa(unescape(encodeURIComponent(stringifyJsonContent(content))));
    }

    function parseGitHubJsonText(text) {
        const trimmed = (text || '').trim();
        if (!trimmed) return null;
        return JSON.parse(trimmed);
    }

    function addCacheBust(url) {
        return `${url}${url.includes('?') ? '&' : '?'}t=${Date.now()}`;
    }

    async function fetchGitHubDownloadJson(downloadUrl, label) {
        const response = await requestRawText(addCacheBust(downloadUrl), label);
        if (response.status !== 200) {
            throw new Error(`${label} HTTP ${response.status}: ${response.statusText || 'unknown error'}`);
        }
        return parseGitHubJsonText(response.responseText);
    }

    async function fetchGitHubBlobJson(gitUrl, token, label) {
        const blob = await githubApiGetWithRetry(gitUrl, token, label);
        if (!blob || typeof blob !== 'object' || typeof blob.content !== 'string') {
            throw new Error(`GitHub returned no blob content for ${label}`);
        }
        return decodeGitHubJsonContent(blob.content);
    }

    function parseGitHubApiError(response) {
        let details = response.statusText;
        try {
            details = JSON.parse(response.responseText).message || details;
        } catch(e) {}
        const error = new Error(`GitHub API ${response.status}: ${details}`);
        error.status = response.status;
        error.details = details;
        return error;
    }

    function githubApiRequest(url, token, method = 'GET', body = null, options = {}) {
        const timeout = options.timeout || GITHUB_API_TIMEOUT_MS;
        const headers = {
            'Accept': 'application/vnd.github.v3+json',
            'X-GitHub-Api-Version': '2022-11-28',
            'Content-Type': 'application/json',
            'Cache-Control': 'no-cache'
        };
        if (token) {
            const target = new URL(url);
            if (target.origin !== 'https://api.github.com' ||
                !target.pathname.startsWith(`/repos/${REPO_OWNER}/${REPO_NAME}/`)) {
                return Promise.reject(new Error('Unexpected GitHub API destination.'));
            }
            headers.Authorization = `Bearer ${token}`;
        }

        return new Promise((resolve, reject) => {
            GM_xmlhttpRequest({
                method,
                url,
                headers,
                timeout,
                data: body ? JSON.stringify(body) : null,
                onload: (response) => {
                    if (response.status >= 200 && response.status < 300) {
                        try {
                            resolve(JSON.parse(response.responseText));
                        } catch(e) {
                            resolve(response.responseText);
                        }
                    } else {
                        reject(parseGitHubApiError(response));
                    }
                },
                onerror: () => reject(new Error(`GitHub API request failed: ${url}`)),
                ontimeout: () => reject(new Error(`GitHub API request timed out after ${Math.round(timeout / 1000)}s: ${url}`))
            });
        });
    }

    async function githubApiGetWithRetry(url, token, label = url) {
        let lastError = null;

        for (let attempt = 1; attempt <= DATA_FETCH_MAX_ATTEMPTS; attempt++) {
            try {
                return await githubApiRequest(url, token);
            } catch (err) {
                lastError = err;
                if (attempt >= DATA_FETCH_MAX_ATTEMPTS) break;
                const delay = DATA_FETCH_RETRY_DELAY_MS * attempt;
                console.warn(`[BetterMetas] GitHub API read failed for ${label} (attempt ${attempt}/${DATA_FETCH_MAX_ATTEMPTS}), retrying in ${delay}ms:`, err);
                await wait(delay);
            }
        }

        throw lastError || new Error(`GitHub API read failed for ${label}`);
    }

    async function getGitHubJsonFile(apiUrl, token) {
        const data = await githubApiGetWithRetry(getApiUrlForBranch(apiUrl), token, apiUrl);
        if (!data || typeof data !== 'object' || !('content' in data)) {
            throw new Error(`GitHub returned no file content for ${apiUrl}`);
        }

        const hasInlineContent = typeof data.content === 'string' && data.content.trim();
        if (hasInlineContent) {
            return { sha: data.sha, content: decodeGitHubJsonContent(data.content) };
        }

        if ((data.size || 0) > 0 && data.git_url) {
            const content = await fetchGitHubBlobJson(data.git_url, token, apiUrl);
            return { sha: data.sha, content };
        }

        if ((data.size || 0) > 0 && data.download_url) {
            const content = await fetchGitHubDownloadJson(data.download_url, apiUrl);
            return { sha: data.sha, content };
        }

        return { sha: data.sha, content: null };
    }

    async function putGitHubJsonFile(apiUrl, token, sha, content, message) {
        const body = {
            message,
            content: encodeGitHubJsonContent(content),
            branch: REPO_BRANCH
        };
        if (sha) body.sha = sha;
        return githubApiRequest(apiUrl, token, 'PUT', body, { timeout: GITHUB_API_WRITE_TIMEOUT_MS });
    }

    function isGitHubContentConflict(error) {
        return Boolean(error && (error.status === 409 || /^GitHub API 409:/.test(error.message || '')));
    }

    function isRetryableGitHubWriteError(error) {
        if (!error) return false;
        if (isGitHubContentConflict(error)) return true;
        if (error.status === 400) return true;
        if (error.status >= 500 && error.status <= 599) return true;
        if (!error.status && /request failed|timed out/i.test(error.message || '')) return true;
        return error.status === 422 && /sha|already exists|does not match/i.test(error.details || error.message || '');
    }

    function getGitHubWriteAttemptLimit(error) {
        return isGitHubContentConflict(error)
            ? GITHUB_CONTENT_UPDATE_MAX_ATTEMPTS
            : GITHUB_TRANSIENT_WRITE_MAX_ATTEMPTS;
    }

    function readGitHubWriteLock() {
        try {
            const value = readStoredValue(GITHUB_WRITE_LOCK_STORAGE_KEY);
            if (!value) return null;
            const lock = JSON.parse(value);
            if (lock?.expiresAt > Date.now()) return lock;
            clearGitHubWriteLock();
            return null;
        } catch (error) {
            console.warn('[BetterMetas] Could not read GitHub write lock:', error);
            return null;
        }
    }

    function writeGitHubWriteLock(value) {
        writeStoredValue(GITHUB_WRITE_LOCK_STORAGE_KEY, JSON.stringify(value));
    }

    function clearGitHubWriteLock() {
        clearStoredValue(GITHUB_WRITE_LOCK_STORAGE_KEY);
    }

    async function acquireGitHubWriteLock() {
        const deadline = Date.now() + GITHUB_WRITE_LOCK_MAX_WAIT_MS;

        while (Date.now() < deadline) {
            if (pageLeaving) throw new Error('Page closing');
            const now = Date.now();
            const lock = readGitHubWriteLock();
            if (!lock || lock.owner === GITHUB_WRITE_LOCK_OWNER) {
                writeGitHubWriteLock({
                    owner: GITHUB_WRITE_LOCK_OWNER,
                    expiresAt: now + GITHUB_WRITE_LOCK_TTL_MS
                });

                await wait(25);
                const confirmed = readGitHubWriteLock();
                if (confirmed && confirmed.owner === GITHUB_WRITE_LOCK_OWNER) {
                    return () => {
                        const current = readGitHubWriteLock();
                        if (current && current.owner === GITHUB_WRITE_LOCK_OWNER) {
                            clearGitHubWriteLock();
                        }
                    };
                }
            }

            await wait(GITHUB_WRITE_LOCK_POLL_MS + Math.floor(Math.random() * GITHUB_WRITE_LOCK_POLL_MS));
        }

        throw new Error('Timed out waiting for another BetterMetas GitHub save to finish. Please try again.');
    }

    let githubWriteQueue = Promise.resolve();

    function withGitHubWriteLock(operation) {
        const run = githubWriteQueue.catch(() => {}).then(async () => {
            const releaseLock = await acquireGitHubWriteLock();
            try {
                return await operation();
            } finally {
                releaseLock();
            }
        });

        githubWriteQueue = run.catch(() => {});
        return run;
    }

    async function updateGitHubJsonFileIfChanged(apiUrl, token, normalizeContent, updateContent, message) {
        return withGitHubWriteLock(async () => {
            let lastError = null;

            for (let attempt = 1; attempt <= GITHUB_CONTENT_UPDATE_MAX_ATTEMPTS; attempt++) {
                if (pageLeaving) throw new Error('Page closing');
                const file = await getGitHubJsonFile(apiUrl, token);
                if (pageLeaving) throw new Error('Page closing');
                const content = normalizeContent(file.content);
                const before = stringifyJsonContent(content);
                const updatedContent = updateContent(content) || content;

                if (before === stringifyJsonContent(updatedContent)) {
                    return { skipped: true };
                }

                try {
                    const result = await putGitHubJsonFile(apiUrl, token, file.sha, updatedContent, message);
                    // Record the commit (not the file blob) while still holding the write lock.
                    if (isCommitSha(result?.commit?.sha)) {
                        storeRevision({ ...readRevision(), sha: result.commit.sha });
                    }
                    return result;
                } catch (error) {
                    lastError = error;
                    const attemptLimit = getGitHubWriteAttemptLimit(error);
                    if (!isRetryableGitHubWriteError(error) || attempt >= attemptLimit) {
                        throw error;
                    }

                    const delay = GITHUB_CONTENT_UPDATE_RETRY_DELAY_MS * attempt + Math.floor(Math.random() * GITHUB_CONTENT_UPDATE_RETRY_DELAY_MS);
                    console.warn(`[BetterMetas] Temporary GitHub write failure while saving ${apiUrl}; retrying with latest file (${attempt + 1}/${attemptLimit}) after ${delay}ms.`, error);
                    await wait(delay);
                }
            }

            throw lastError;
        });
    }

    function fetchGitHubContentJson(apiUrl, token) {
        return getGitHubJsonFile(apiUrl, token).then(file => file.content);
    }

    function wait(ms) {
        return new Promise(resolve => setTimeout(resolve, ms));
    }

    function requestRawText(url, label) {
        return new Promise((resolve, reject) => {
            GM_xmlhttpRequest({
                method: "GET",
                url,
                timeout: DATA_FETCH_TIMEOUT_MS,
                onload: resolve,
                onerror: () => reject(new Error(`${label} request failed`)),
                ontimeout: () => reject(new Error(`${label} request timed out`))
            });
        });
    }

    async function fetchRawJsonWithRetry(file, normalize, defaultValue) {
        const allowMissing = defaultValue !== undefined;
        let lastError = null;

        for (let attempt = 1; attempt <= DATA_FETCH_MAX_ATTEMPTS; attempt++) {
            try {
                const response = await requestRawText(getRawFileUrl(file), file);
                if (response.status === 200) {
                    return normalize(JSON.parse(response.responseText));
                }

                if (allowMissing && (response.status === 404 || response.status === 204)) {
                    return defaultValue;
                }

                throw new Error(`${file} HTTP ${response.status}: ${response.statusText || 'unknown error'}`);
            } catch (err) {
                lastError = err;
                if (attempt < DATA_FETCH_MAX_ATTEMPTS) {
                    console.warn(`[BetterMetas] ${file} load failed (attempt ${attempt}/${DATA_FETCH_MAX_ATTEMPTS}), retrying:`, err);
                    await wait(DATA_FETCH_RETRY_DELAY_MS * attempt);
                }
            }
        }

        if (allowMissing) {
            console.warn(`[BetterMetas] ${file} unavailable after retries, continuing with empty data:`, lastError);
            return defaultValue;
        }

        throw lastError || new Error(`${file} load failed`);
    }

    async function loadDataSource(token, { file, normalize, apiUrl, defaultValue }) {
        if (apiUrl) {
            try {
                return normalize(await fetchGitHubContentJson(apiUrl, token));
            } catch (err) {
                console.warn(`[BetterMetas] GitHub API fetch failed for ${file}, falling back to raw:`, err);
            }
        }
        return fetchRawJsonWithRetry(file, normalize, defaultValue);
    }

    const DATA_SOURCES = {
        userLocations: { file: USER_LOCATIONS_FILE, normalize: normalizeLocationMap, apiUrl: API_USER_LOCATIONS_URL, defaultValue: {} },
        userMetas: { file: USER_METAS_FILE, normalize: normalizeMetaList, apiUrl: API_USER_METAS_URL, defaultValue: [] },
        systemLocations: { file: SYSTEM_LOCATIONS_FILE, normalize: normalizeLocationMap },
        systemMetas: { file: SYSTEM_METAS_FILE, normalize: normalizeSystemMetaTree },
        almMetas: { file: ALM_METAS_FILE, normalize: normalizeSystemMetaTree },
        almLocations: { file: ALM_LOCATIONS_FILE, normalize: normalizeLocationMap }
    };

    // --- Data Fetching ---
    function isCommitSha(value) {
        return typeof value === 'string' && /^[a-f0-9]{40}$/.test(value);
    }

    function readRevision() {
        const value = readStoredValue(REVISION_KEY);
        return {
            sha: isCommitSha(value?.sha) ? value.sha : null,
            pending: Array.isArray(value?.pending) ? value.pending : []
        };
    }

    function storeRevision(revision) {
        try {
            GM_setValue(REVISION_KEY, revision);
        } catch (error) {
            throw new QueueStorageError(error.message || String(error));
        }
    }

    async function resolveSnapshotCommit(token, revision) {
        const repo = `https://api.github.com/repos/${REPO_OWNER}/${REPO_NAME}`;
        // This repository is public. An expired token must not prevent reads.
        const read = async url => {
            try {
                return await githubApiRequest(url, token);
            } catch (error) {
                if (!token || error.status !== 401) throw error;
                token = '';
                return githubApiRequest(url, token);
            }
        };
        const ref = await read(addCacheBust(`${repo}/git/ref/heads/${REPO_BRANCH}`));
        const sha = ref?.object?.sha;
        if (!isCommitSha(sha)) throw new Error('Missing GitHub branch revision.');
        if (revision.sha && revision.sha !== sha) {
            const comparison = await read(`${repo}/compare/${revision.sha}...${sha}?per_page=1`);
            if (comparison.status !== 'ahead') throw new Error('GitHub returned an older or divergent revision.');
        }
        return sha;
    }

    async function loadPinnedSource(sha, { file, normalize }) {
        // Immutable URLs keep all six files on one commit. Never substitute a
        // branch response or an empty user file during write verification.
        const url = `https://raw.githubusercontent.com/${REPO_OWNER}/${REPO_NAME}/${sha}/${file}`;
        const response = await requestRawText(url, file);
        if (response.status !== 200) throw new Error(`${file} HTTP ${response.status}`);
        const data = JSON.parse(response.responseText);
        const valid = normalize === normalizeLocationMap
            ? data && typeof data === 'object' && !Array.isArray(data)
            : Array.isArray(data);
        if (!valid) {
            throw new Error(`Invalid data in ${file}`);
        }
        return normalize(data);
    }

    function verifyRemovals(snapshot, pending) {
        if (!pending.length) return;
        const removed = new Set(pending);
        const stale = [snapshot.userMetas, snapshot.systemMetas].some(metas =>
            metas.some(meta => removed.has(meta.id))) ||
            [snapshot.userLocationMap, snapshot.systemLocationMap].some(locations =>
                Object.values(locations).some(row => getLocationMetaIds(row).some(id => removed.has(id))));
        if (stale) throw new Error('Deleted metas or their old location links are still present.');
    }

    async function fetchLocationData(attempt = 0) {
        if (mutationQueue.length) return;
        if (!metasData.length) updateStatus('Loading DB...');
        const token = getSettingsTokenValue();
        const loadId = ++dataLoadSequence;

        const revision = readRevision();
        const pinned = Boolean(token || revision.sha || revision.pending.length);
        try {
            const sha = pinned ? await resolveSnapshotCommit(token, revision) : null;
            if (loadId !== dataLoadSequence) return;
            const load = source => sha ? loadPinnedSource(sha, source) : loadDataSource(token, source);
            const [loadedUserLocationMap, loadedSystemLocationMap, loadedUserMetas, plonkit, alm, almLocations] =
                await Promise.all([DATA_SOURCES.userLocations, DATA_SOURCES.systemLocations, DATA_SOURCES.userMetas,
                    DATA_SOURCES.systemMetas, DATA_SOURCES.almMetas, DATA_SOURCES.almLocations].map(load));

            if (loadId !== dataLoadSequence) return;
            if (JSON.stringify(readRevision()) !== JSON.stringify(revision)) {
                throw new Error('Another tab updated the database during the download.');
            }
            if (!plonkit.length || !alm.length) throw new Error('Incomplete system database');
            const loadedSystemMetas = normalizeSystemMetas(combineSystemGroups(plonkit, alm));
            const snapshot = {
                userLocationMap: loadedUserLocationMap,
                systemLocationMap: combineSystemLocations(loadedSystemLocationMap, almLocations),
                userMetas: loadedUserMetas,
                systemMetas: loadedSystemMetas,
                revision: sha
            };
            verifyRemovals(snapshot, revision.pending);
            if (sha) storeRevision({ sha, pending: [] });
            // Only a complete remote snapshot can establish that a pair has disappeared.
            completeReviewData = loadedSystemMetas.length > 0 &&
                loadedUserMetas !== DATA_SOURCES.userMetas.defaultValue &&
                loadedUserLocationMap !== DATA_SOURCES.userLocations.defaultValue;
            applyDataSnapshot(snapshot, { prunePending: true });
            saveDataSnapshotCache(snapshot);
            if (duplicateReview) renderAdminMetas();

            syncPanoidForUserAction('DB ready');

            if (currentPanoid) {
                 updateStatus(`ID: ${currentPanoid.substring(0,12)}...`);
                 refreshDisplay();
            } else {
                 updateStatus(`DB Ready (${metasData.length} metas)`);
            }
        } catch (err) {
            if (loadId !== dataLoadSequence) return;
            if (pinned) {
                if (attempt + 1 < DATA_FETCH_MAX_ATTEMPTS) {
                    updateStatus('Checking GitHub again…');
                    await wait(DATA_REFRESH_AFTER_SAVE_MS * (attempt + 1));
                    if (loadId === dataLoadSequence) return fetchLocationData(attempt + 1);
                    return;
                }
                updateStatus('GitHub refresh failed · Click to retry');
                void showMutationError('Database Refresh Failed', new Error(
                    `Could not verify the latest GitHub data. ${err.message} Your current view was kept. Click the HUD status to retry.`));
                return;
            }
            useFallback(err && err.message ? err.message : 'Data Load Error');
        }
    }

    function useFallback(reason) {
        console.warn(`[BetterMetas] Could not load data. Reason: ${reason}`);
        if (metasData.length > 0) {
            updateStatus(`Using cached DB (${metasData.length} metas)`);
            refreshDisplay();
            return;
        }

        updateStatus(`Offline (${reason})`);
    }

    // --- Google Maps Hooks ---
    function watchConfigurableProperty(target, prop, onSet) {
        if (!target) return false;

        const descriptor = Object.getOwnPropertyDescriptor(target, prop);
        if (descriptor && descriptor.configurable === false) return false;

        let currentValue = descriptor && descriptor.get ? descriptor.get.call(target) : target[prop];
        Object.defineProperty(target, prop, {
            configurable: true,
            enumerable: descriptor ? descriptor.enumerable : true,
            get() {
                return descriptor && descriptor.get ? descriptor.get.call(target) : currentValue;
            },
            set(value) {
                if (descriptor && descriptor.set) {
                    descriptor.set.call(target, value);
                } else {
                    currentValue = value;
                }
                onSet(value);
            }
        });

        if (currentValue) onSet(currentValue);
        return true;
    }

    function queueHookInstall(delay = 0) {
        setTimeout(() => {
            installNestedGoogleWatchers();
            installHooks();
        }, delay);
    }

    function installNestedGoogleWatchers() {
        const googleObject = win.google;
        if (!googleObject || typeof googleObject !== 'object') return;

        if (watchedGoogleObject !== googleObject) {
            watchedGoogleObject = googleObject;
            watchConfigurableProperty(googleObject, 'maps', () => {
                installNestedGoogleWatchers();
                queueHookInstall();
            });
        }

        const mapsObject = googleObject.maps;
        if (!mapsObject || typeof mapsObject !== 'object') return;

        if (watchedMapsObject !== mapsObject) {
            watchedMapsObject = mapsObject;
            watchConfigurableProperty(mapsObject, 'StreetViewPanorama', () => {
                queueHookInstall();
            });
        }
    }

    function installGoogleHookWatcher() {
        if (googleWatcherInstalled) return;
        googleWatcherInstalled = true;

        watchConfigurableProperty(win, 'google', () => {
            installNestedGoogleWatchers();
            queueHookInstall();
        });

        installNestedGoogleWatchers();
        queueHookInstall();
    }

    function installHooks() {
        // A new game may load a different Maps constructor in the same tab.
        const OriginalStreetViewPanorama = win.google?.maps?.StreetViewPanorama;
        if (typeof OriginalStreetViewPanorama !== 'function') return false;
        if (OriginalStreetViewPanorama.__betterMetasHooked) return true;

        win.google.maps.StreetViewPanorama = function(node, opts) {
            const instance = new OriginalStreetViewPanorama(node, opts);

            registerStreetViewInstance(instance, 'constructor');
            if (opts && isValidPanoid(opts.pano)) {
                checkLocation(opts.pano);
            }

            return instance;
        };
        win.google.maps.StreetViewPanorama.__betterMetasHooked = true;

        // Copy statics
        win.google.maps.StreetViewPanorama.prototype = OriginalStreetViewPanorama.prototype;
        for (let prop in OriginalStreetViewPanorama) {
            if (OriginalStreetViewPanorama.hasOwnProperty(prop)) {
                win.google.maps.StreetViewPanorama[prop] = OriginalStreetViewPanorama[prop];
            }
        }

        // 2. Hook setPano (for SPA updates)
        const originalSetPano = win.google.maps.StreetViewPanorama.prototype.setPano;
        if (typeof originalSetPano === 'function' && !originalSetPano.__betterMetasHooked) {
            win.google.maps.StreetViewPanorama.prototype.setPano = function(pano) {
                registerStreetViewInstance(this, 'setPano');
                const result = originalSetPano.apply(this, arguments);
                if (isValidPanoid(pano)) checkLocation(pano);
                setTimeout(() => readPanoidFromStreetView(this, 'setPano applied'), 0);
                return result;
            };
            win.google.maps.StreetViewPanorama.prototype.setPano.__betterMetasHooked = true;
        }

        const originalSetPosition = win.google.maps.StreetViewPanorama.prototype.setPosition;
        if (typeof originalSetPosition === 'function' && !originalSetPosition.__betterMetasHooked) {
            win.google.maps.StreetViewPanorama.prototype.setPosition = function() {
                registerStreetViewInstance(this, 'setPosition');
                const result = originalSetPosition.apply(this, arguments);
                setTimeout(() => readPanoidFromStreetView(this, 'setPosition applied'), 0);
                setTimeout(() => readPanoidFromStreetView(this, 'setPosition settled'), 300);
                return result;
            };
            win.google.maps.StreetViewPanorama.prototype.setPosition.__betterMetasHooked = true;
        }
        
        return true;
    }

    function startObserver() {
         // UI Poller
         const runVisibilityPoll = () => {
             if (document.hidden || !document.body) return;
             restoreUiNodes();
             const resultActive = isRoundResult();
             updateVisibility(resultActive);
             installHooks();
             
             if (nextPanoid && (!resultActive || userDismissed)) {
                 checkLocation(nextPanoid, { bypassResultLock: true });
             }
         };
         setInterval(runVisibilityPoll, VISIBILITY_POLL_INTERVAL_MS);
         document.addEventListener('visibilitychange', () => {
             if (!document.hidden) runVisibilityPoll();
         });

         window.addEventListener('pageshow', runVisibilityPoll);

         // Hook Poller - wait for Google Maps
         const timer = setInterval(() => {
            if (installHooks()) {
                clearInterval(timer);
            }
         }, 25);

         // Input Capture for Instant Hide
         document.addEventListener('keydown', (e) => {
             if (e.target?.closest?.('#gg-about-btn, #gg-about-modal')) return;
             if (e.code === 'Space' || e.key === ' ') {
                 // Only hide if currently visible (on result screen)
                 // And ensure we aren't typing in an input
                 const activeTag = document.activeElement?.tagName?.toLowerCase() || '';
                 if (activeTag === 'input' || activeTag === 'textarea') return;

                 if (!editingLayout && isRoundResult()) {
                     userDismissed = true;
                     updateVisibility(true);
                 }
             }
         }, true);

         // Map controls, save and trivia buttons leave the result open.
         document.addEventListener('click', event => {
             const target = getEventElementTarget(event);
             if (!target?.closest('[data-qa="close-round-result"]')) return;
             userDismissed = true;
             updateVisibility();
             hideAllModals();
         }, true);

         installGoogleHookWatcher();
    }

    // --- Initialization ---
    function initUI() {
        if (uiInitialized) return true;
        if (!document.body) return false;

        uiInitialized = true;
        readGitHubWriteLock(); // Discard expired locks left by interrupted saves.
        addStyles();
        createHUD();
        restoreMutationQueue();
        fetchLocationData();
        return true;
    }

    function scheduleUIInit() {
        if (initUI()) return;

        const tryInit = () => {
            if (initUI()) {
                document.removeEventListener('DOMContentLoaded', tryInit);
            }
        };

        document.addEventListener('DOMContentLoaded', tryInit, { once: true });
        const timer = setInterval(() => {
            if (initUI()) clearInterval(timer);
        }, 25);
    }

    function init() {
        try {
            configureTokenStorage();
        } catch {
            console.warn('[BetterMetas] Could not configure userscript credential storage.');
        }
        window.addEventListener('pagehide', () => {
            pageLeaving = true;
            if (readGitHubWriteLock()?.owner === GITHUB_WRITE_LOCK_OWNER) clearGitHubWriteLock();
        });
        window.addEventListener('pageshow', () => {
            if (!pageLeaving) return;
            pageLeaving = false;
            if (mutationQueue.length && !queueRunning) void processMutationQueue();
        });
        // The HUD is useful even if the page prevents a Google Maps hook.
        try {
            startObserver();
        } finally {
            scheduleUIInit();
        }
    }

    init();

})();
