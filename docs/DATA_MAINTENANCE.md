# BetterMetas Data Maintenance

These commands are for authorized contributors and maintainers, not ordinary userscript installation. Complete [development setup](DEVELOPMENT.md) first and run commands from the repository root. Follow [CONTRIBUTING.md](../CONTRIBUTING.md) when preparing changes.

## Before You Run a Pipeline

Start with a clean working tree or separately saved work. Writing runs overwrite JSON files and some save intermediate checkpoints. Preview a limited run first, inspect its output, and review the resulting diff before committing.

**Dry-run leaves repository data unchanged, but can still use the network or incur cost.** Explicitly requested audit reports and URL caches are still written. Scraper and location-extractor previews still contact external services. Title previews still call the selected model provider. Only the tag and scope previews are entirely local.

## Data Files and Stable IDs

| File | Purpose |
| :--- | :------ |
| [`data/plonkit_metas.json`](../data/plonkit_metas.json) | Country groups with Plonk It clues and curated Learnable Meta examples |
| [`data/user_metas.json`](../data/user_metas.json) | Flat array of community metas |
| [`data/plonkit_locations.json`](../data/plonkit_locations.json) | Panorama-to-meta links and location metadata extracted from guides |
| [`data/user_locations.json`](../data/user_locations.json) | Community panorama-to-meta links and location metadata |

The scraper skips reviewed locator maps and guide referrals listed in [excluded_guide_metas.json](../scripts/excluded_guide_metas.json). Check both location files before excluding an ID. Keep maps that demonstrate visible clues.

Plonk It meta IDs use `meta_<country_slug>_<plonkitId>`. Locally retained entries use `meta_<country_slug>_local_<suffix>`; userscript-created entries use a timestamp and random suffix. Preserve existing IDs and check both location maps when a meta changes. Never regenerate IDs merely to reformat or retitle a clue.

Location-map entries normally contain `metas`, coordinates, and address fields. The userscript also accepts legacy arrays of meta IDs. Treat numeric zero as a valid coordinate, not a missing value. Keep absent location information distinct from an actual coordinate or address.

## Review Learnable Meta maps

Run the public map comparison from the repository root. The first command combines World and Beginner. The second reviews All Plants. Use a country override for regional maps whose labels omit the country.

```sh
npm run learnable:review -- --beginner
npm run learnable:review -- --map=683b693d2f73cb18916106b7
npm run learnable:review -- --map=675fe6bf117a221c9f194ec5 --country=Japan
```

The command writes JSON to the ignored `.bettermetas/` directory. It does not call an AI provider or change live data. The comparison groups repeated Learnable Meta IDs, then lists up to five candidates per clue using country and text overlap. Check the image, distinguishing feature and geographic scope before accepting a match. Search the full database if a shortlist misses the intended clue. Matching text alone can describe several different examples.

For a separate review, supply a JSON array with one record per source clue. Each record needs `id`, `decision` (one of `same`, `distinct`, `uncertain`), `match` (a listed candidate ID for `same`, otherwise null) and a nonempty `reason`. Use `npm run learnable:review -- --input=path/to/report.json --decisions=path/to/decisions.json` to validate the references and save a separate reviewed report.

Curated entries in `plonkit_metas.json` use a `learnable` array with the source map ID, clue ID, label, source location count and optional detail. Keep each Learnable Meta ID on one card. Register map credits in `LEARNABLE_MAPS` in the userscript. Independent clues use stable `meta_alm_<id>` IDs. Scope enrichment preserves the reviewed scope of these cards.

Store the most representative image for the card in `imageUrl`. Prefer an image that shows the feature described on the card clearly and covers the full clue. The Plonk It refresh preserves selected Learnable Meta image URLs and updates guide image URLs from upstream. Keep source-specific details in the corresponding `learnable` entry.

The report puts the existing card for a known source ID first and records it in `linkedMetaId`. The `sharedImage` field lists candidates that reuse an image URL, including images from previous reviews. Check the actual feature before merging. Several separate clues can share one regional map image. Check `unreviewedMapLinks` against the surrounding note and the destination. A comparison can point to a different region or feature. For verified public Street View examples, keep the original link in `sourceUrl` and deduplicate by panorama ID.

A source location count does not identify panoramas. The [Learnable Meta API](https://learnablemeta.com/docs/api) requires a Learnable Meta token for map coordinate exports. Do not infer panorama links from a road name or from the number of examples.

## Refresh Plonk It Metas

Preview one country or the full import:

```sh
npm run scrape:dry-run -- --country=kenya
npm run scrape:dry-run
```

To write the full merge after reviewing the preview:

```sh
npm run scrape
```

The importer matches upstream IDs first and preserves existing BetterMetas IDs, titles, tags (including intentionally empty lists), scopes, and custom fields. A changed upstream ID can match an unambiguous identical description; a shared image path alone is not sufficient. Entries absent from current guides are retained rather than deleted, so existing location references remain valid. New entries use canonical IDs. Obsolete `imageLink` fields are removed.

The summary separates changed and unchanged metas. Add `--report=/absolute/path/meta-audit.json` for a JSON list of changed fields and retained entries. Review retained entries separately; absence from the current guide is not proof that a clue is wrong.

For a non-writing live smoke test that fetches a recent country and prints JSON:

```sh
npm run scrape:test
```

The scraper also supports `--limit=N` for the number of countries and `--help` for its options.

The [September 2026 refresh summary](https://github.com/lukas-hzb/better_metas/blob/c9d627dc47ed41f49835e8061f340026e408b734/docs/DATA_REFRESH_2026-09-27.md) and its detailed report remain available in Git history.

## Extract Linked Locations

Preview before writing:

```sh
npm run locations:plonkit:dry-run -- --country=kenya
```

To update all linked locations:

```sh
npm run locations:plonkit
```

The extractor reads Plonk It guides, resolves Google Maps links, and uses Nominatim for reverse geocoding before updating `data/plonkit_locations.json`. It reuses existing location information where possible and spaces Nominatim requests by at least 1.2 seconds within a run. `--limit=N` limits countries, not individual locations.

Existing panorama links, coordinates, and address data are retained. Neither importer writes `user_metas.json` or `user_locations.json`. Add `--report=/absolute/path/location-audit.json` to record each guide tip's link outcome, including absent links, non-Maps links, unresolved short links, and links without a parseable panorama. `--url-cache=/absolute/path/maps-urls.json` saves successful URL resolutions for reuse. `--skip-geocoding` imports panorama IDs and coordinates without requesting new address data; existing addresses remain intact.

The extractor imports each tip's primary image link. Maps links embedded in the text are included in the report as `unreviewedTextLinks`, since they can describe comparisons or counterexamples from other countries. Review their meaning before adding them as location links. Existing locations are retained even when an upstream image link changes.

Both importers accept `--guide-cache=/absolute/path/guides` to replay the same source snapshot. This directory must contain `index.json` (the guide index array) and `<slug>.json` (each guide's extracted `__PRELOADED_DATA__.data` payload). Missing cache files fail the import. Audit reports and the URL cache are written when explicitly requested even during `--dry-run`; the repository data files are not.

Before a full refresh, save copies of all four data files. Afterward, compare the community files byte-for-byte, verify that every pre-existing meta ID and panorama-to-meta link remains present, inspect changed content and unresolved links, and run `node scripts/update_stats.js`. Regression checks for these merge rules are available through `node --test scripts/refresh.test.js`.

Review Nominatim's [usage policy](https://operations.osmfoundation.org/policies/nominatim/) before bulk use. Avoid parallel or distributed runs and retain cached results. Scheduled jobs and runs lasting longer than a day are limited to four requests per minute; the current extractor's delay does not enforce that stricter limit. Do not schedule this pipeline unchanged or assume its default delay establishes compliance.

## Recompute Tags and Scopes

Tag enrichment replaces existing tags in `data/plonkit_metas.json`. Scope enrichment fills only missing or invalid scopes. Both steps run separately from the regular update pipeline.

```sh
npm run enrich:tags:dry-run
npm run enrich:scopes:dry-run
```

After reviewing the previews, run only the desired writing step:

```sh
npm run enrich:tags
npm run enrich:scopes
```

Both support `--country=slug-or-name`, passed after npm's `--` separator.

## Audit Geographic Scopes

Run `npm run audit:scopes` to check system and community cards, scope values, location references and missing geographic information. Add `-- --report=scope-report.json` for details. Missing anchors are warnings. Review the description and examples before widening coverage.

Use `unique` for an exact panorama and a distance scope for a radius around verified coordinates. Explicit region, city and road names take precedence over example addresses. Use arrays for multiple names or aliases. A direct panorama link remains visible regardless of proximity matching.

The `road` tag describes the subject. Reserve the `road` scope for clues that depend on a particular route. For a limited section, specify `road` names and a positive `roadRadiusKm` in kilometers around each verified example. Predictions require both a name match and proximity. A radius approximates a section using straight-line distance. It cannot describe precise endpoints. The audit reports the scope distribution for road-tagged cards and rejects incomplete section definitions.

To fill missing regions on system locations, download the [Natural Earth 1:10m Admin 1 boundaries](https://www.naturalearthdata.com/downloads/10m-cultural-vectors/10m-admin-1-states-provinces/) as GeoJSON with `iso_a2` and `name_en` or `name` properties. Preview with `npm run audit:scopes -- --boundaries=admin1.geojson`. Append `--write` to save matches. The lookup checks the country, polygon holes and a small neighborhood around each point. These boundaries are approximate. Review the diff before committing.

## Generate Missing Titles

The title generator defaults to a local Ollama server at `http://127.0.0.1:11434`, using `gemma4:e2b` unless `OLLAMA_MODEL` or `--model` selects another model. Start Ollama and make the selected model available before running it.

Preview a small batch without writing, then generate missing titles if the output is suitable:

```sh
node scripts/generate_titles_ai.js --dry-run --limit=5
npm run enrich:titles
```

To use another locally available model:

```sh
node scripts/generate_titles_ai.js --model=qwen3.5:2b
```

Existing titles are skipped unless `--force` is supplied. Use `--force` only for an intentional, reviewed rewrite. `--country=slug-or-name` and `--limit=N` restrict the selected metas; `--save-every=N` controls checkpoint frequency on writing runs.

The script also has an optional external provider selected through `--provider` or `TITLE_PROVIDER`. Review its implementation and credential requirements before use: prompts include the clue's country, section, title, description, and note. Changing `OLLAMA_BASE_URL` can also send those prompts to a remote server. A dry-run still sends prompts and can incur provider charges. Keep API credentials out of committed files and logs.

## Run the Regular Update Pipeline

```sh
npm run update:plonkit
```

This is a writing command. It runs the scraper, linked-location extractor, and missing-title generator in sequence. It does not run tag or scope enrichment and is not an offline validation command. Check stage output and the final diff; title generation can report individual failures without failing the whole process.

## Review Before Publishing

- Check JSON syntax, expected top-level shapes, unique meta IDs, and references from both location files.
- Check coordinate bounds, nullable fields, source links, geographic scope, and generated titles.
- Review unrelated deletions, large rewrites, and encoding changes. The shared JSON writer uses two-space indentation and ASCII escapes for non-ASCII characters.
- Run the [development checks](DEVELOPMENT.md#edit-and-check-the-userscript) and review `git diff --check` and `git diff --stat`.
- Keep a bulk data refresh separate from code or documentation changes. Use an English Conventional Commit describing the actual update.

## Maintainer Tokens and Direct Writes

Ordinary users need no GitHub token. A token configured in the current Settings panel can edit the official repository directly. It is stored in GeoGuessr's page-accessible `localStorage` and copied into the page's settings input; it is not isolated from page scripts. Prefer leaving the field empty and reviewing repository-side edits until credential handling is hardened.

If you already use this feature, use a short-lived, narrowly scoped credential restricted to the required repository, never share it, and revoke it if exposure is suspected. Clearing the Settings field and saving removes the saved value for that browser origin but does not revoke the credential on GitHub. Do not put credentials in screenshots, issues, shell history, or committed files.

**Delete Saved User Data** clears the shared user-meta and user-location data through the GitHub API; it does not merely clear a local browser cache. Do not use it for troubleshooting or routine testing.

### Background writes

Each confirmed change appears locally while the userscript saves it to GitHub. It collects changes for 2.5 seconds and groups up to 25 compatible actions. Each changed file gets its own write. If a batch fails, BetterMetas retries actions individually and skips completed files. A multi-file operation can therefore succeed only in part. Check the affected files after an error.

Reloading the same tab resumes saved work. Keep the tab open until synchronization finishes. If the token is missing, save it in Settings to resume. The userscript clears the saved queue and its tab identifier once processing finishes.

### Review possible duplicates

Open **Manage Metas → Duplicates** to compare original image URLs, descriptions, and shared locations. Check both cards before deciding. Similar wording or a shared image can describe different clues.

- **Keep this** asks for confirmation, transfers the other card’s location links, and deletes that card. The chosen card retains its own text and image.
- **Keep both** records a short local identifier for the reviewed pair. Use **Kept → Return to review** to undo that decision. Changes to the reviewed content can bring the pair back into the list.
