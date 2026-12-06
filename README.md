# BiblioCommons Library for Home Assistant

A zero-dependency, HACS-compatible Home Assistant custom integration for public libraries powered by **BiblioCommons** (such as **WCCLS** / `wccls.bibliocommons.com`, Seattle Public Library / `seattle`, San Francisco Public Library / `sfpl`, Multnomah County Library / `multcolib`, and hundreds of others).

Track active loans, overdue items, upcoming due dates, holds, pickup-ready items, and fines directly in Home Assistant dashboards, automations, calendars, and ESPHome e-paper displays.

## Features

- **100% UI-configured (no secrets in YAML or Git):** Enter your library subdomain, card number/username, and PIN directly in Home Assistant's UI Config Flow. Credentials are stored privately in Home Assistant's local config entry storage.
- **Multi-card support:** Add multiple family library cards as separate accounts.
- **Zero external Python dependencies:** Uses Home Assistant's native `aiohttp` session.
- **Rich entities per library card:**
  - **Sensors:**
    - `Loans` (count + full sorted `items` list with title, author, due date, days until due, overdue/due-soon flags, renewable flag, format, cover URL)
    - `Overdue Loans` (count + `items` list)
    - `Due Soon Loans` (count + `items` list, configurable threshold in days)
    - `Next Due Date` (date sensor + title & count due that day)
    - `Holds` (count + full sorted `items` list with status, queue position, pickup branch, expiry date)
    - `Holds Ready for Pickup` (count + `items` list)
    - `Fines` (monetary sensor + `items` list, if supported by your library)
  - **Binary Sensors:**
    - `Has Overdue Loans` (`problem` device class)
    - `Holds Ready` (triggers automations/notifications when holds arrive!)
  - **Calendar:**
    - `Due Dates` (`calendar.*` entity exposing loan due dates and hold pickup expiry dates)
- **Actions / Services:**
  - `bibliocommons.renew_loan` — Renew one or more specific checkouts by `checkout_id`
  - `bibliocommons.renew_all_eligible` — Renew all currently renewable loans (or only those due soon/overdue)
  - `bibliocommons.refresh` — Trigger an immediate sync

## Installation

### Option 1: HACS (Recommended)

1. Open **HACS** in Home Assistant.
2. Click the **`⋮` menu** (top-right) → **Custom repositories**.
3. Add repository URL `https://github.com/coolfrood/ha-bibliocommons` with category **Integration**.
4. Search for **BiblioCommons Library** in HACS and click **Download**.
5. Restart Home Assistant.

### Option 2: Manual Installation

1. Copy `custom_components/bibliocommons/` into your Home Assistant `<config>/custom_components/bibliocommons/` directory.
2. Restart Home Assistant.

## Configuration

1. Go to **Settings → Devices & services → + Add Integration**.
2. Search for **BiblioCommons Library**.
3. Fill in:
   - **Library subdomain:** Your library's BiblioCommons subdomain (e.g., `wccls` for `wccls.bibliocommons.com`).
   - **Account display name:** Optional label (e.g., `WCCLS` or `WCCLS Family`).
   - **Library card number or username** & **PIN / Password**.
   - **Refresh interval (minutes):** Default `60` (minimum `15`).
   - **Due soon warning window (days):** Default `3`.

> **Security & Privacy:** Never commit your library card number or PIN to Git. Credentials entered in the Home Assistant UI are stored only inside Home Assistant's local `.storage/core.config_entries`.

## Bundled Lovelace Card (`custom:bibliocommons-library-card`)

Starting in `v0.2.0`, this integration automatically registers a zero-dependency native Web Component card (`custom:bibliocommons-library-card`) with:

- Interactive KPI cards (Checked Out, Overdue, Due Soon, Ready for Pickup)
- Live search by title or author
- Due-date grouped book cards **and** a visual Book Cover Wall toggle
- Real book cover art with stylized typographic fallbacks
- One-click **Renew** button right on each renewable book, plus **Refresh** and **Renew Due Soon** header actions
- Full Light & Dark Home Assistant theme support

Add a full-width **Panel** view to any dashboard:

```yaml
type: custom:bibliocommons-library-card
title: Library
subtitle: WCCLS
show_fines: true       # set false to hide the fines banner
default_view: grouped  # grouped | shelf
# entity_prefix: wccls_library  # optional; auto-discovers if omitted
```

See [`dashboards/bibliocommons_dashboard.yaml`](dashboards/bibliocommons_dashboard.yaml) for a complete view YAML.

## License

MIT — see [`LICENSE`](LICENSE).
