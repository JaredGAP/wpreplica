# Shared Hosting `localhost`-Only MySQL Fallback Guide

Most shared WordPress hosts configure `define('DB_HOST', 'localhost');` and block external TCP connections to port `3306`. FTP access alone gives you the entire filesystem (`wp-config.php`, themes, plugins, uploads), but not direct SQL wire access.

Follow this exact deterministic fallback hierarchy in Phase 1:

## Priority 1 — Check Existing SQL Backups on FTP (Zero User Effort)
During `scripts/ftp-inspector.mjs triage`, automatically inspect common backup directories (read-only listing):
- `wp-content/updraft/` (`*-db.gz`)
- `wp-content/backups-dup-lite/` or `wp-content/backups-dup-pro/`
- `wp-content/backups/`
- `wp-content/ai1wm-backups/` (`.wpress` notice)
- Remote root (`*.sql`, `*.sql.gz`)

If a recent backup exists, ask the user whether it is fresh enough to use as the source database snapshot before downloading it.

## Priority 2 — Direct Remote MySQL or SSH Tunnel
- If `DB_HOST` is an external hostname/IP (or user enables Remote MySQL / provides SSH credentials for an SSH local port forward `ssh -L 3307:127.0.0.1:3306 ...`), export a read-only dump using `mysqldump --single-transaction --quick` (read-only SELECT permissions only).

## Priority 3 — Ask User for a 1-Click phpMyAdmin / cPanel `.sql` Export (Recommended Fallback)
When MySQL is strictly `localhost`-only and no recent backup sits on FTP, pause and present clear 3-step instructions to the user:
1. Open hosting control panel (**cPanel / Plesk / hPanel -> phpMyAdmin**).
2. Select database `<DB_NAME>` -> **Export -> Quick -> Format: SQL -> Go**.
3. Drop the downloaded `.sql` (or `.sql.gz`) file into `.wpreplica/dumps/source.sql` (gitignored automatically) and confirm so Phase 3 can run `scripts/wp-sql-extractor.mjs`.

## Priority 4 — API & Export Fallback (When SQL Access Is Unavailable)
If the user cannot access phpMyAdmin at all, offer a degraded-but-functional hybrid extraction:
- WordPress XML Export (`Tools -> Export -> All Content` -> WXR `.xml`) for pages, posts, CPTs, categories, tags, comments, and media metadata.
- Public + authenticated WP REST API (`/wp-json/wp/v2/...` via WordPress Application Password).
- WooCommerce REST API v3 (`/wp-json/wc/v3/products`, `variations`, `categories`, `coupons`, `orders`, `customers` via Read-Only Consumer Key/Secret).
- **Important Caveat to Disclose**: Without the SQL dump, legacy user password hashes (`wp_users.user_pass`) and encrypted plugin options (e.g., WP Mail SMTP password) cannot be exported automatically, so users will migrate via the Password Reset Email flow and SMTP credentials will be entered in `.env.local`.
