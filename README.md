<h1 align="center">BetterMetas</h1>

<p align="center">
  A GeoGuessr userscript for studying location clues directly on round-result screens.
</p>

<p align="center">
  <a href="data"><img src="https://img.shields.io/badge/dynamic/json?url=https%3A%2F%2Fraw.githubusercontent.com%2Flukas-hzb%2Fbetter_metas%2Fmain%2Fdata%2Fstats.json&amp;query=%24.metas&amp;label=Metas&amp;color=blue" alt="Current number of unique metas" /></a>
  <a href="data"><img src="https://img.shields.io/badge/dynamic/json?url=https%3A%2F%2Fraw.githubusercontent.com%2Flukas-hzb%2Fbetter_metas%2Fmain%2Fdata%2Fstats.json&amp;query=%24.locations&amp;label=Locations&amp;color=brightgreen" alt="Current number of unique locations" /></a>
</p>

BetterMetas shows clues from Plonk It, Learnable Meta, and community contributions after each round. Review the images and descriptions, then add new findings or link existing clues to the panorama.

[Current database counts](data/stats.json) include unique metas and panoramas across Plonk It, Learnable Meta and community data. The badges above may lag behind the file.

## Features

- **Result-screen HUD** — Displays relevant hints and images while reviewing a completed round.
- **Geographic matching** — Suggests metas by country, region, subregion, city, road, or distance alongside direct panorama links.
- **Plonk It integration** — Includes structured entries derived from the detailed Plonk It guides.
- **Location context** — Uses available panorama coordinates and address information to match clues to the location.
- **Community contributions** — Opens a pre-filled GitHub issue for new metas or links to existing metas, without requiring a GitHub token.
- **Scope filters** — Controls which hints appear, from unique clues to countrywide patterns.

### Screenshots

| Result-screen HUD | Manage Metas |
| :---------------: | :-------------: |
| <img src="images/hud_preview.png" alt="Linked cobblestone pavement clue in Oaxaca" width="500" /> | <img src="images/admin_preview.png" alt="Meta management with geographic scopes and duplicate review" width="500" /> |

| Add and Link Metas | Settings |
| :---------------: | :------: |
| <img src="images/add_meta_dialog.png" alt="BetterMetas dialog for finding and linking Mexican clues to a location" width="500" /> | <img src="images/settings_menu.png" alt="BetterMetas settings with scope filters and optional maintainer controls" width="500" /> |

## Installation

1. Install a compatible userscript manager such as [Tampermonkey](https://www.tampermonkey.net/).
2. If your browser requires it, enable the manager's [permission to execute userscripts](https://www.tampermonkey.net/faq.php?locale=en&q=Q209).
3. Open the official [`geoguessr-meta.user.js`](https://raw.githubusercontent.com/lukas-hzb/better_metas/main/geoguessr-meta.user.js) installation URL.
4. Review the requested permissions, confirm installation, and reload [GeoGuessr](https://www.geoguessr.com/).

Normal use requires no Node.js installation, terminal commands, or GitHub token.

The userscript's update metadata points to the official `main` branch. Use your userscript manager's update check, or enable its automatic updates. Forks and copied files are not official update channels.

## Usage

1. Complete a GeoGuessr round and open its result screen. To include Duels, select **Maps & Duels** in Settings.
2. Scroll through the linked and suggested metas. Hover over a clue image to magnify it. To disable the lens, set **Magnify images on hover** to **Off** in Settings and save your changes. Hover over **Predicted** to see the matching scope or subregion. Scope filters in Settings apply to suggestions. Directly linked clues stay visible.
3. Use **Add** to search existing metas or describe a new clue. Without a maintainer token, a contribution opens a pre-filled GitHub issue. Check the proposed content before submitting it. See [CONTRIBUTING.md](CONTRIBUTING.md) for the current process.

For a clue limited to a county, département, or similar area, select **Subregion**. Enter one pair per line, such as `Nouvelle-Aquitaine / Gironde`. Check the suggested names before saving.

BetterMetas is intended for learning from completed rounds. Follow [GeoGuessr's Community Rules](https://www.geoguessr.com/community-rules); result-screen visibility is not a guarantee of permission to use it in every game mode or competition.

## Data, Permissions, and Network Access

- BetterMetas runs only on `https://www.geoguessr.com/*` and reads the current game state to identify locations.
- Script updates and meta data come from GitHub. Result coordinates may be sent to Google Maps and Nominatim for reverse geocoding. The userscript caches recent Nominatim responses locally for up to seven days. Clue images load from the hosts recorded in the data.
- Preferences and cached data are stored in the browser profile. Submitted GitHub issues make their panorama IDs, location details, and meta content public.
- Optional maintainer tokens enable direct repository writes. Open **Settings → GitHub access** or use the userscript manager menu. The browser prompt shows what you type and saves immediately on **OK**. Submit an empty field to remove a saved token or cancel to keep it. Read the [token precautions](SECURITY.md) before using this feature.

## Tech Stack

| Layer | Technology |
| :---- | :--------- |
| **Userscript** | JavaScript and userscript-manager APIs |
| **Data tooling** | Node.js; only needed for development and data maintenance |
| **Data storage** | JSON files in the repository and browser-side caches |
| **Services** | GitHub API, Google Maps, and Nominatim |
| **Knowledge base** | Plonk It guides, Learnable Meta, and community contributions |

## Credits

BetterMetas is built using the following projects and resources:

- **[Plonk It](https://www.plonkit.net)**: For the incredibly detailed GeoGuessr guides that serve as the basis for much of the data.
- **[Learnable Meta (ALM)](https://learnablemeta.com/maps)** and its map creators — For the regional clues, example images, and Street View locations.
- **[Nominatim / OpenStreetMap](https://nominatim.org/)**: For providing high-precision geodata and reverse geocoding.
- **[Google Maps Platform](https://mapsplatform.google.com/)**: For additional location data.

## Contributing

Bug reports, focused feature proposals, and sourced meta corrections are welcome. Code contributions and public forks require prior written authorization because BetterMetas is proprietary source-available software. See [CONTRIBUTING.md](CONTRIBUTING.md) for known limitations, the contribution process, and contribution terms. Report vulnerabilities according to [SECURITY.md](SECURITY.md).

See [Contributing](CONTRIBUTING.md) for setup, data sources and tests.

## License

This project is proprietary source-available software protected by copyright law. Private, personal, educational, and informational use is permitted only under the conditions in [LICENSE](LICENSE); redistribution and commercial use require prior written permission.

Persona Non Grata:
Daniel Harzbecker is expressly and unconditionally excluded from any license or permission to use this software. Any access, use, or reproduction by this individual does not constitute a license and shall be deemed a willful infringement of intellectual property rights.

Third-party services and source material remain subject to their respective rights and applicable license terms.

Copyright (c) 2026 Lukas Harzbecker. All Rights Reserved.
