const path = require('node:path');
const { readJson, writeJsonAscii } = require('./json_utils');
const { getArg } = require('./cli_utils');

const named = ['region', 'city', 'road'];
const distances = ['1km', '10km', '100km', '1000km'];
const valid = new Set([...named, ...distances, 'unique', 'countrywide']);
const hasName = value => [value].flat().some(item => typeof item === 'string' && item.trim());
const coordinates = point => Number.isFinite(point.lat) && Math.abs(point.lat) <= 90 &&
    Number.isFinite(point.lng) && Math.abs(point.lng) <= 180;

function audit(metas, ...locationMaps) {
    const byId = new Map(metas.map(m => [m.id, []]));
    const errors = [];
    if (byId.size !== metas.length) errors.push('Duplicate meta IDs');
    for (const [pano, row] of locationMaps.flatMap(map => Object.entries(map))) {
        for (const id of row.metas || row) {
            if (!byId.has(id)) errors.push(`${pano}: unknown meta ${id}`);
            else byId.get(id).push(row);
        }
    }
    const missing = [];
    const review = [];
    const roadTags = {};
    for (const meta of metas) {
        const { id, scope, country, title } = meta;
        const anchors = byId.get(id);
        if (!valid.has(scope) || !hasName(country)) errors.push(`${id}: invalid scope or country`);
        const refined = Object.hasOwn(meta, 'subregions');
        if (refined) {
            if (scope !== 'region' || !Array.isArray(meta.subregions) || !meta.subregions.length ||
                meta.subregions.some(area => typeof area?.region !== 'string' || !area.region.trim() ||
                    typeof area.name !== 'string' || !area.name.trim() || area.region === area.name)) {
                errors.push(`${id}: invalid subregions`);
            }
        } else if (scope === 'region' && /\b(county|counties|districts?|départements?|departments?|municipalit(?:y|ies)|landkreis)\b/i.test(
            [title, meta.description, meta.note].join(' '))) {
            review.push({ id, country, title, region: meta.region, examples: anchors.map(a => ({
                region: a.region, subregion: a.subregion, lat: a.lat, lng: a.lng
            })) });
        }
        if (meta.tags?.includes('road')) roadTags[scope] = (roadTags[scope] || 0) + 1;
        if (meta.roadRadiusKm != null && (scope !== 'road' || !Number.isFinite(meta.roadRadiusKm) ||
            meta.roadRadiusKm <= 0 || !hasName(meta.road) || ![meta, ...anchors].some(coordinates))) {
            errors.push(`${id}: a road section needs a road scope, a positive radius, a name and coordinates`);
        }
        if ((scope === 'unique' && !anchors.length) ||
            (distances.includes(scope) && ![meta, ...anchors].some(coordinates)) ||
            (!refined && named.includes(scope) && ![meta, ...anchors].some(row => hasName(row[scope])))) {
            missing.push({ id, country, title, scope, panoramas: anchors.length });
        }
    }
    return { checked: metas.length, roadTags, errors, missing, review };
}

// GeoJSON rings use longitude first. Holes exclude the point regardless of winding.
function inRing(ring, x, y) {
    let inside = false;
    for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
        const [ax, ay] = ring[i], [bx, by] = ring[j];
        if ((ay > y) !== (by > y) && x < ax + (bx - ax) * (y - ay) / (by - ay)) inside = !inside;
    }
    return inside;
}

function regionLookup(collection) {
    const countries = new Map();
    for (const { properties, geometry } of collection.features) {
        const code = properties.iso_a2;
        const name = properties.name_en || properties.name;
        if (!name || !code || !['Polygon', 'MultiPolygon'].includes(geometry?.type)) continue;
        if (!countries.has(code)) countries.set(code, []);
        const polygons = geometry.type === 'Polygon' ? [geometry.coordinates] : geometry.coordinates;
        for (const [outer, ...holes] of polygons) {
            let west = 180, east = -180, south = 90, north = -90;
            for (const [x, y] of outer) {
                west = Math.min(west, x);
                east = Math.max(east, x);
                south = Math.min(south, y);
                north = Math.max(north, y);
            }
            countries.get(code).push({ name, contains: (x, y) =>
                x >= west && x <= east && y >= south && y <= north &&
                inRing(outer, x, y) && !holes.some(hole => inRing(hole, x, y)) });
        }
    }
    return (code, { lng, lat }) => {
        const matches = (countries.get(code) || []).filter(p => p.contains(lng, lat));
        if (matches.length !== 1) return null;
        const [region] = matches;
        // Skip uncertain matches near coastlines and administrative boundaries.
        for (const dx of [-0.01, 0, 0.01]) {
            for (const dy of [-0.01, 0, 0.01]) {
                if (!region.contains(lng + dx, lat + dy)) return null;
            }
        }
        return region.name;
    };
}

function main(argv) {
    const data = file => path.join(__dirname, '../data', file + '.json');
    const groups = readJson(data('plonkit_metas')).concat(readJson(data('alm_metas')));
    const metas = groups.flatMap(c => c.metas).concat(readJson(data('user_metas')));
    const system = readJson(data('plonkit_locations'));
    const alm = readJson(data('alm_locations'));
    const users = readJson(data('user_locations'));
    const boundaries = getArg(argv, '--boundaries=');
    if (boundaries) {
        const lookup = regionLookup(readJson(boundaries));
        const needed = new Set(metas.filter(m => m.scope === 'region' && !m.subregions && !hasName(m.region)).map(m => m.id));
        const codes = new Map(groups.map(c => [c.country, c.code]));
        let count = 0;
        for (const row of [...Object.values(system), ...Object.values(alm)]) {
            if (row.region || !coordinates(row) || !row.metas?.some(id => needed.has(id))) continue;
            const name = lookup(codes.get(row.country), row);
            if (!name || name === row.country) continue;
            console.log(row.country, row.lat, row.lng, name);
            count++;
        }
        console.log(`Matched ${count} missing regions`);
    }
    const result = audit(metas, system, alm, users);
    const report = getArg(argv, '--report=');
    if (report) writeJsonAscii(report, result);
    console.log(`Checked ${result.checked} metas. Missing scope anchors: ${result.missing.length}. Errors: ${result.errors.length}.`);
    console.log(`Regional cards to review for smaller areas: ${result.review.length}.`);
    if (result.errors.length) {
        console.error(result.errors);
        process.exitCode = 1;
    }
}

if (require.main === module) main(process.argv.slice(2));
module.exports = { audit, regionLookup };
