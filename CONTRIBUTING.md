# Contributing to BetterMetas

Bug reports, focused feature proposals, and sourced meta corrections are welcome. Because BetterMetas is proprietary source-available software, obtain prior written authorization from the maintainer before creating a public fork or submitting a code pull request.

## Development and Data

Use Node.js 24. Run `npm test` and `npm run check:data` before publishing. Run `node scripts/update_stats.js` after changing the number of cards or panoramas. For details on missing geographic anchors, run `npm run audit:scopes -- --report=scope-report.json`.

Each source has a pair of files in `data/`.

- `plonkit_metas.json` and `plonkit_locations.json` contain guide cards and guide panoramas. Preview imports with `npm run scrape:dry-run` and `npm run locations:plonkit:dry-run -- --skip-geocoding`.
- `alm_metas.json` contains independent `meta_alm_` cards and a separate `examples` list per country. Each example group references an existing guide card by `metaId` and can select an ALM image. Keep the original guide image in the guide file. Store panoramas from ALM in `alm_locations.json` even when they illustrate a guide card. Preview a map with `npm run learnable:review -- --map=MAP_ID`.
- `user_metas.json` and `user_locations.json` contain community cards and links. Links may refer to cards from any source.

Keep stable IDs across refreshes. Verify country, region, subregion and road before changing a scope. Keep unconfirmed addresses empty.

### Geographic matching

The HUD requests English addresses from the Google Maps geocoder on the page and from Nominatim. The guide importer uses Nominatim alone and requires no Google API key. Both paths use the address adapters and `resolveAddress` in `geoguessr-meta.user.js`. Keep provider-specific fields in those adapters.

- A country conflict suppresses geographic predictions. Direct panorama links remain available.
- Compare each level by its country-specific key. On agreement, keep Google's display spelling for places and the matching Nominatim names for roads. A single available provider can supply a missing value. A disagreement leaves that field empty.
- A saved panorama can fill missing levels when its parents agree. Never copy a street from a conflicting city. Use `fillLocationGaps` to extend stored rows. Fields marked with `areaSource` and `areaCheckedAt` document the region and subregion check only.
- An explicit region on a card overrides its example addresses. A legacy province can identify the parent of an explicitly regional card. A refined card requires both address levels. The [Spanish INE](https://www.ine.es/en/daco/daco42/codmun/cod_ccaa_provincia_en.htm) and [Hungarian KSH](https://www.ksh.hu/regionalatlas_regions?lang=hu) provide the province and county groupings.

Run `npm test` to replay the stored panoramas without network requests. Live reverse geocoding is separate. Reuse cached responses and respect the service's rate limits.

## Report a Bug or Propose a Feature

Search [existing issues](https://github.com/lukas-hzb/better_metas/issues) before opening a new one. For a bug report, include:

- The userscript version, browser, and userscript manager
- The game mode and whether the problem occurs on a round-result screen
- Reproduction steps, expected behavior, and actual behavior
- Relevant screenshots or console errors with tokens, private game links, and account information removed

For a feature proposal, describe the user problem, expected workflow, and alternatives considered. Questions about normal use may also be raised in an issue. Report vulnerabilities using [SECURITY.md](SECURITY.md), not a public bug report.

## Suggest a Meta or Location Correction

Use the HUD's **Add** dialog for a new clue or a link to an existing meta. Without a token, it opens a pre-filled GitHub issue; a GitHub account is needed to submit it. Verify the location, meta IDs, description, and geographic scope before submitting. Add a source link and explain why the clue applies at that location.

For a correction to an existing clue or removal of an incorrect link, open an ordinary issue describing the affected meta and location. The current issue automation does not support unlink submissions.

Only provide text and images you have permission to contribute. Link to third-party sources instead of assuming their content can be redistributed. Do not include credentials or private account information in the generated JSON, screenshots, or issue text.

Submissions require a maintainer with write access to review the issue and apply the `approved-meta` label. The workflow checks the reviewed JSON before writing to `main`. Editing the issue alone does not trigger an import.

## Submit an Authorized Change

1. Obtain written authorization for the proposed contribution and any public fork.
2. Create a focused branch from the latest `main`.
3. Run the checks in [Development and Data](#development-and-data).
4. Keep code changes separate from bulk data refreshes, and describe how you tested the change.
5. Use concise English [Conventional Commits](https://www.conventionalcommits.org/), for example `docs: clarify userscript installation`.
6. Open a pull request explaining the problem, the change, and any remaining limitations.

Do not commit credentials, browser-profile exports, logs, or personal operational notes. Data changes must preserve stable meta IDs and valid location references.

## Known Limitations

- HUD visibility depends on GeoGuessr's result-page structure; a site update or an unrecognized game mode can prevent detection.
- Geographic matching is heuristic. A predicted clue is not proof that it applies, and guide data or reverse-geocoded addresses may be incomplete or outdated.
- The browser caches data, so repository changes may not appear immediately.
- Review any credentials used with older versions. See the [token precautions](SECURITY.md).
- GitHub Actions also runs the tests and database checks on pushes and pull requests.

## Contribution Terms

By submitting a contribution, you agree to section 5 of [LICENSE](LICENSE), including its contributor grant and representations. Third-party material must be identified and compatible with the contribution terms and intended distribution.
