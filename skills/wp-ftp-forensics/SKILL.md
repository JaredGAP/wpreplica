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

1. **NEVER modify the source server.** Always execute remote operations exclusively through `scripts/ftp-inspector.mjs`.
2. **NEVER download `wp-content/uploads/` during Phase 1 Triage.** Only collect counts and size estimates until the user approves `MIGRATION_PLAN.md` in Phase 2.
3. **NEVER print raw credentials or `wp-config.php` secrets.** Always pass `wp-config.php` through `scripts/wp-config-parser.mjs`.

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
```
Supported protocols: `ftp`, `ftps` (explicit TLS), `sftp` (SSH password or `WP_PRIVATE_KEY_PATH`).

### 2. Connectivity Verification (Phase 0)
```bash
node scripts/ftp-inspector.mjs test --env .wpreplica/.env.local
```
Verify the output confirms `wp-config.php`, `wp-content/`, and `wp-includes/version.php` exist. If the root directory differs (e.g., `/httpdocs`, `/www`, `/var/www/html`), update `WP_REMOTE_ROOT` and re-test.

### 3. Lightweight Triage (Phase 1)
```bash
node scripts/ftp-inspector.mjs triage \
  --env .wpreplica/.env.local \
  --out .wpreplica/manifests/triage-summary.json
```
Then parse `wp-config.php` safely:
```bash
node scripts/ftp-inspector.mjs read-file \
  --env .wpreplica/.env.local \
  --remote wp-config.php \
  --out .wpreplica/tmp/wp-config.php

node scripts/wp-config-parser.mjs \
  --input .wpreplica/tmp/wp-config.php \
  --out .wpreplica/manifests/wp-config-sanitized.json
```
Remove `.wpreplica/tmp/wp-config.php` immediately after extracting the sanitized manifest (keeping any needed DB host/user/name/pass strictly in `.wpreplica/.env.local`).

### 4. Page Builder & Database Access Assessment
- Consult [Page Builders Map](./references/page-builders-map.md) to identify how the site stores page layouts and animations.
- Consult [Shared Hosting DB Guide](./references/shared-hosting-db-guide.md) whenever `DB_HOST` is `localhost` or port `3306` is firewalled externally.

### 5. Selective Theme Pull & Deduplicated Media Sync (Phase 3 Only)
After Phase 2 approval:
```bash
# Pull only active theme (and parent theme if child theme is used)
node scripts/ftp-inspector.mjs pull-dir \
  --env .wpreplica/.env.local \
  --remote wp-content/themes/<active-theme> \
  --dest .wpreplica/source/theme/<active-theme>

# Resumable, deduplicated media download
node scripts/ftp-inspector.mjs sync-media \
  --env .wpreplica/.env.local \
  --manifest .wpreplica/manifests/media-manifest.json \
  --dest .wpreplica/source/uploads \
  --dedupe-thumbnails
```
