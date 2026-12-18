---
name: wp-data-etl
description: >-
  Deterministic WordPress MySQL extraction, PHP unserialization, clean relational
  or document schema modeling, idempotent ETL migration, media URL rewriting,
  and secure WordPress user/password migration. Use during Phases 3, 4, and 6
  when transforming WordPress databases, news, CPTs, media, and users into modern code.
---

# WordPress Database, Content, Media & User ETL

Use this skill to turn legacy WordPress tables (`wp_posts`, `wp_postmeta`, `wp_users`, `wp_usermeta`, `wp_terms`, `wp_term_taxonomy`, `wp_term_relationships`, `wp_comments`, `wp_options`, `wc_*`) into clean, typed modern schemas without losing a single URL, taxonomy, attachment, or user account.

## Phase 3 — Deterministic SQL Extraction & Hybrid Live REST Sync

Never read a raw `.sql` file directly into context. First pull active theme + `uploads/elementor/css` (and Yellow Pencil CSS if present) so CSS `background-image: url(...)` assets are scanned automatically, then run:
```bash
wpreplica-sql \
  --input .wpreplica/dumps/source.sql \
  --prefix wp_ \
  --css-dir .wpreplica/source/elementor-css \
  --css-dir .wpreplica/source/theme/<stylesheet> \
  --out .wpreplica/manifests
```
*(Pass `--include-password-hashes` ONLY when the user approved Seamless Dual-Hash Password Upgrade in Phase 2, keeping `.wpreplica/manifests/users.json` strictly gitignored with `0o600` permissions.)*

**Stale SQL Dump on `localhost`-Only Shared Hosting? Run Hybrid REST Reconciliation:**
```bash
wpreplica-rest-sync \
  --url https://example.com \
  --sql-manifests .wpreplica/manifests \
  --out .wpreplica/manifests
```
This keeps private SQL-only data (`users.json`, `forms.json`, `smtp.json`, `redirects.json`, `comments.json`, `site-options.json`) untouched while reconciling newer published content from `/wp-json/wp/v2/{pages,posts,categories,tags,media}` and extracting live HTML `<head>` metadata (`<title>`, `meta description`, `canonical`, `hreflang`, JSON-LD) into `pages-live.json`, `posts-live.json`, `seo-head-live.json`, `routes-live.json`, and `rest-sync-report.json`.

Consult [Exact Manifest JSON Schemas](./references/manifest-schemas.md) before writing ETL code so every key matches verbatim (`media-manifest.json`: `attachedFile`, `metadata.file`, `cssReferencedAssets`; `redirects.json`: `from`, `to`, `status`; `users.json`: `legacyPasswordHash`; `translations.json`: Polylang/WPML ES↔EN pairs; `pages.json`: `usesCustomPhpTemplate`, `hasEmptyPostContent`; `posts.json`: true `permalink_structure` route).

- **Custom PHP Page Templates (`page-*.php`)**: When `pages.json` flags `usesCustomPhpTemplate: true` and `hasEmptyPostContent: true`, inspect the pulled PHP template file directly and migrate any hardcoded assets (including cross-theme `wp-content/themes/<other-theme>/assets/` and root `/*.mp4` / `*.pdf` files).
- **Repeated Builder Widgets (e.g., 12-Month Calendars / Visual Tables)**: Never scrape repeated widgets with naive first-match `<img>` regex—Elementor duplicates hidden desktop/mobile blocks (`elementor-hidden-desktop` / `elementor-hidden-mobile`) that corrupt item order. Extract from `_elementor_data` JSON (filtering hidden viewport flags) or from computed visible desktop DOM in `blueprints/<slug>.json`.

## Phase 4 — Clean Target Schema Design Rules

1. **Normalize Core Entities**: Create explicit typed tables/collections for `User`, `MediaAsset`, `Page`, `Post` (News/Blog), `CustomPostTypeEntry`, `TaxonomyTerm`, `NavigationMenu`, `FormDefinition`, `FormSubmission`, `RedirectRule`, and (if WooCommerce) `Product`, `ProductVariation`, `ProductAttribute`, `Order`, `OrderItem`, `Coupon`, `ShippingZone`, `TaxRate`, `Review`.
2. **Idempotency Key (`legacyWpId`)**: Include a nullable unique `legacyWpId` integer column on every migrated entity so ETL runs use `upsert` and can be safely re-executed at any time.
3. **Structured Custom Fields**: Map ACF / Elementor / custom plugin metadata into typed columns where universal, and a structured `metaJson` (`JSONB`) column for flexible page-specific fields.
4. **URL & Slug Preservation**: Keep original `slug` and `path` values identically. Record legacy permalink patterns (e.g., `/2024/05/news-title/`, `/?p=123`) in `RedirectRule` (HTTP `301`) whenever routes change.

## Media URL Rewriting & Next.js Production Upload Rules

Run a deterministic rewrite pass during ETL across:
- `post_content` / `page_content` HTML (`src`, `srcset`, `href`, inline `background-image: url(...)`)
- Elementor / Gutenberg / ACF JSON nodes and `cssReferencedAssets`
- Featured images, category thumbnails, product galleries, variation images, cross-theme assets (`wp-content/themes/<other-theme>/assets/`), and root-level media (`/*.mp4`, `*.pdf`)

Rewrite all variants (`https://domain.com/wp-content/uploads/...`, `http://domain.com/wp-content/uploads/...`, `//domain.com/wp-content/uploads/...`, and relative `/wp-content/uploads/...`) to the target media base path (e.g., `/uploads/...`, `/api/uploads/...`, or the configured R2/S3/Supabase public CDN URL).

### Mandatory Next.js Production Trap: Runtime Media Uploads Under `next start`
Next.js indexes static files in `public/` **only at build time (`next build`)**. Any image or PDF uploaded at runtime from `/admin` into `public/uploads/` returns **HTTP 404** in production (`next start`)!
- **Required Pattern (Local Filesystem Mode)**: Store runtime uploads in a dedicated writable directory (e.g., `storage/uploads/` or `public/uploads/`) AND serve them through a dynamic Route Handler `/api/uploads/[...path]/route.ts` with:
  1. Canonical path-traversal containment (`path.resolve` + `path.relative` prefix check + symlink check).
  2. Strict MIME/extension allowlist + `Content-Type` header + `Cache-Control: public, max-age=31536000, immutable`.
  3. Or upload directly to external object storage (Cloudflare R2, AWS S3, Supabase Storage, Vercel Blob).
- `wpreplica-judge --mode admin --upload-path /api/admin/upload` explicitly verifies that runtime-uploaded files return **HTTP 200** with non-empty bytes!

## User & Password Migration

Read [WordPress Password Migration Guide](./references/wp-password-migration.md) before implementing authentication. Never store plaintext passwords and never downgrade hash security.

## Integrity Verification (Required Before Judge Gate #1)

Your ETL runner must print a parity table comparing `extraction-stats.json` vs live target DB counts:
- Published Pages: source === target
- Published News/Posts & CPTs: source === target
- Taxonomies & Term Assignments: source === target
- Active Media Assets referenced: source === target (zero orphan broken paths)
- Users & Roles: source === target
- WooCommerce Products & Variations (if present): source === target
