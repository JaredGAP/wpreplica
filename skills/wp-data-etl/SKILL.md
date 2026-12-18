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

## Phase 3 — Deterministic SQL Extraction

Never read a raw `.sql` file directly into context. Run:
```bash
wpreplica-sql \
  --input .wpreplica/dumps/source.sql \
  --prefix wp_ \
  --out .wpreplica/manifests
```
*(Pass `--include-password-hashes` ONLY when the user approved Seamless Dual-Hash Password Upgrade in Phase 2, keeping `.wpreplica/manifests/users.json` strictly gitignored.)*

This parses SQL `INSERT` / `INSERT IGNORE` / `REPLACE` batches and `CREATE TABLE` definitions, deserializes PHP values (`a:...`, `s:...`, `O:...`, `E:...`) via `scripts/lib/php-unserialize.mjs`, scrubs credentials via `scripts/lib/secret-scrubber.mjs`, and writes normalized JSON files:
- `pages.json`, `posts.json`, `cpts.json`, `taxonomies.json`, `menus.json`, `comments.json`
- `media-manifest.json` (attachment IDs, file paths, MIME types, alt texts, captions, AND `referencedThumbnails`)
- `users.json` (roles, billing/shipping metadata, `passwordAlgo` markers)
- `forms.json`, `smtp.json`, `woocommerce.json`, `seo.json`, `redirects.json`, `routes.json`, `site-options.json`
- `extraction-stats.json` (exact source published/total counts used by Judge Gate #1)

## Phase 4 — Clean Target Schema Design Rules

1. **Normalize Core Entities**: Create explicit typed tables/collections for `User`, `MediaAsset`, `Page`, `Post` (News/Blog), `CustomPostTypeEntry`, `TaxonomyTerm`, `NavigationMenu`, `FormDefinition`, `FormSubmission`, `RedirectRule`, and (if WooCommerce) `Product`, `ProductVariation`, `ProductAttribute`, `Order`, `OrderItem`, `Coupon`, `ShippingZone`, `TaxRate`, `Review`.
2. **Idempotency Key (`legacyWpId`)**: Include a nullable unique `legacyWpId` integer column on every migrated entity so ETL runs use `upsert` and can be safely re-executed at any time.
3. **Structured Custom Fields**: Map ACF / Elementor / custom plugin metadata into typed columns where universal, and a structured `metaJson` (`JSONB`) column for flexible page-specific fields.
4. **URL & Slug Preservation**: Keep original `slug` and `path` values identically. Record legacy permalink patterns (e.g., `/2024/05/news-title/`, `/?p=123`) in `RedirectRule` (HTTP `301`) whenever routes change.

## Media URL Rewriting Rules

Run a deterministic rewrite pass during ETL across:
- `post_content` / `page_content` HTML (`src`, `srcset`, `href`, inline `background-image: url(...)`)
- Elementor / Gutenberg / ACF JSON nodes
- Featured images, category thumbnails, product galleries, and variation images

Rewrite all variants (`https://domain.com/wp-content/uploads/...`, `http://domain.com/wp-content/uploads/...`, `//domain.com/wp-content/uploads/...`, and relative `/wp-content/uploads/...`) to the target media base path (e.g., `/uploads/...` or the configured R2/S3/Supabase public CDN URL).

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
