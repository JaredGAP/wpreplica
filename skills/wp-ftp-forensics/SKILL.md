---
name: wp-ftp-forensics
description: >-
  Strictly read-only WordPress forensic discovery over FTP, FTPS, and SFTP.
  Handles lightweight triage, safe wp-config.php parsing without secret leaks,
  page-builder fingerprinting (Gutenberg, Elementor, Divi, WPBakery, Bricks, ACF),
  shared-hosting localhost-only MySQL fallback strategies, and deduplicated
  resumable media synchronization.
---

# WordPress Read-Only FTP & Forensic Discovery

Use this skill during **Phase 0 (Intake)**, **Phase 1 (Lightweight Triage)**, and **Phase 3 (Chunked Forensic Extraction)**.

## Golden Rules

1. **NEVER modify the source server.** Always execute remote operations exclusively through `wpreplica-ftp` (`scripts/ftp-inspector.mjs`).
2. **NEVER download `wp-content/uploads/` during Phase 1 Triage.** Only collect counts and size estimates until the user approves `MIGRATION_PLAN.md` in Phase 2.
3. **NEVER print raw credentials or `wp-config.php` secrets.** Always pass `wp-config.php` through `wpreplica-wpconfig --input .wpreplica/tmp/wp-config.php --out .wpreplica/manifests/wp-config-sanitized.json --sync-db-env .wpreplica/.env.local` and delete the raw temp copy immediately.

## Step-by-Step Procedure

### 1. Prepare `.wpreplica/.env.local`
Ensure `.gitignore` blocks `.wpreplica/`, then write connection keys (provided by the user):
```env
WP_LIVE_URL=https://example.com
WP_PROTOCOL=ftps
WP_HOST=ftp.example.com
WP_PORT=21
WP_USER=readonly_user
WP_PASS=***
WP_REMOTE_ROOT=/public_html
# Optional SFTP key / TLS / NAT FTP flags:
# WP_PRIVATE_KEY_PATH=/path/to/id_ed25519
# WP_PRIVATE_KEY_PASSPHRASE=
# WP_TLS_INSECURE=false
# WP_ALLOW_SEPARATE_TRANSFER_HOST=false
```
Allowed protocols (strict allowlist; typos throw instead of downgrading to plaintext FTP): `sftp`, `ftps` (explicit TLS), `ftps-implicit` (port 990), `ftp`.

### 2. Connectivity Verification (Phase 0)
```bash
wpreplica-ftp test --env .wpreplica/.env.local
```
Verify the output confirms `wp-config.php`, `wp-content/`, `wp-includes/`, and `wp-includes/version.php` exist. If the root directory differs (e.g., `/httpdocs`, `public_html`, `/var/www/html`), update `WP_REMOTE_ROOT` and re-test.

### 3. Lightweight Triage (Phase 1)
```bash
wpreplica-ftp triage \
  --env .wpreplica/.env.local \
  --out .wpreplica/manifests/triage-summary.json
```
Then parse `wp-config.php` safely and sync raw DB settings directly to `.wpreplica/.env.local` without printing secrets:
```bash
wpreplica-ftp read-file \
  --env .wpreplica/.env.local \
  --remote wp-config.php \
  --out .wpreplica/tmp/wp-config.php

wpreplica-wpconfig \
  --input .wpreplica/tmp/wp-config.php \
  --out .wpreplica/manifests/wp-config-sanitized.json \
  --sync-db-env .wpreplica/.env.local
```
Remove `.wpreplica/tmp/wp-config.php` immediately after parsing.

### 4. Page Builder & Database Access Assessment
- Consult [Page Builders Map](./references/page-builders-map.md) to identify how the site stores page layouts and animations.
- Consult [Shared Hosting DB Guide](./references/shared-hosting-db-guide.md) whenever `wp-config-sanitized.json` reports `database.isLocalhostOnly === true` or port `3306` is firewalled externally.

### 5. Selective Theme, Builder CSS, Custom PHP Templates & Media Sync (Phase 3 Only)
After Phase 2 approval:
1. Inspect `triage-summary.json` (`rootMediaFiles`, `customPageTemplates`, `hasElementorCss`) and `site-options.json` (`stylesheet`, `template`, `customPageTemplates`):
```bash
# Pull active theme (and parent theme if child theme is used)
wpreplica-ftp pull-dir \
  --env .wpreplica/.env.local \
  --remote wp-content/themes/<stylesheet> \
  --dest .wpreplica/source/theme/<stylesheet>

# Pull Elementor CSS (and Yellow Pencil CSS if present) so wpreplica-sql --css-dir captures background-image: url(...) assets
wpreplica-ftp pull-dir \
  --env .wpreplica/.env.local \
  --remote wp-content/uploads/elementor/css \
  --dest .wpreplica/source/elementor-css

# Resumable, sibling-aware deduplicated media download + root media (/*.mp4, *.pdf)
# Pass --max-file-mb <N> to skip giant binaries (logged to .wpreplica/manifests/heavy-media-skipped.json with S3/R2/static-volume guidance)
wpreplica-ftp sync-media \
  --env .wpreplica/.env.local \
  --manifest .wpreplica/manifests/media-manifest.json \
  --dest .wpreplica/source/uploads \
  --dedupe-thumbnails --include-root-media --max-file-mb 50
```
2. If any custom PHP page template (`page-*.php`, e.g., `page-about.php`) hardcodes assets from another theme (`wp-content/themes/<other-theme>/assets/`), pull that specific asset folder read-only via `wpreplica-ftp pull-dir`.
3. Whenever the only available SQL dump on `localhost`-only shared hosting is older than the live site, run `wpreplica-rest-sync` to reconcile live public pages/posts/media and `<head>` SEO/hreflang/JSON-LD while keeping private SQL data (users, forms, redirects, SMTP) intact. For slow Plesk/cPanel shared hosting or **WPML multi-domain** setups (`.es`/`.co.uk`/`.de`), configure resilience flags and `--locale-urls` so each domain is synced directly without redundant `?lang=` queries against the primary host:
```bash
wpreplica-rest-sync \
  --url "https://www.example.es" \
  --locale-urls "es=https://www.example.es,en=https://www.example.co.uk,de=https://www.example.de" \
  --timeout-ms 45000 --retries 2 --concurrency 1 \
  --sql-manifests .wpreplica/manifests --out .wpreplica/manifests
```
