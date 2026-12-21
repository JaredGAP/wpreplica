# WPReplica `.wpreplica/manifests/` Exact JSON Schemas

Use these exact key contracts when writing Phase 4 ETL scripts, Phase 5 UI data loaders, Phase 6 SEO/i18n routes, and Phase 8 Admin/Commerce APIs. Never guess field names.

## `media-manifest.json` (emitted by `wpreplica-sql`)
```json
{
  "total": 142,
  "referencedThumbnails": ["2025/03/hero-300x200.webp"],
  "cssReferencedAssets": [
    {
      "assetPath": "wp-content/uploads/2025/02/carousel-bg.jpg",
      "uploadRelativePath": "2025/02/carousel-bg.jpg",
      "sourceCss": "post-14.css"
    }
  ],
  "items": [
    {
      "legacyWpId": 102,
      "title": "Hero Banner",
      "caption": "",
      "description": "",
      "mimeType": "image/webp",
      "guid": "https://example.com/wp-content/uploads/2025/03/hero.webp",
      "attachedFile": "2025/03/hero.webp",
      "altText": "Hero Banner",
      "metadata": {
        "width": 1920,
        "height": 1080,
        "file": "2025/03/hero.webp",
        "sizes": {}
      }
    }
  ]
}
```
> **Mapping note**: Primary relative path is `item.attachedFile` (fallback `item.metadata?.file`). Also include `cssReferencedAssets` (from Elementor/Yellow Pencil/theme CSS `background-image: url(...)`) in ETL media rewriting.

## `redirects.json` (emitted by `wpreplica-sql`)
```json
[
  {
    "from": "/?page_id=106",
    "to": "/company/team",
    "status": 301,
    "source": "wordpress-page"
  },
  {
    "from": "/old-promo",
    "to": "/product/aero-runner",
    "actionType": "url",
    "status": 301,
    "regex": false,
    "source": "redirection-plugin"
  }
]
```
> **Mapping note**: Keys are strictly `from`, `to`, `status` (NOT `source_url` / `target_url` / `code`). Explicit plugin rules (`redirection-plugin`, `yoast-premium`, `rank-math`) are emitted **before** synthetic `/?page_id=` / `/?p=` fallback rules.

## `users.json` (emitted by `wpreplica-sql`, `0o600` when `--include-password-hashes` is passed)
```json
[
  {
    "legacyWpId": 1,
    "username": "admin",
    "email": "admin@example.test",
    "displayName": "Site Admin",
    "nicename": "admin",
    "registeredAt": "2024-01-01 00:00:00",
    "roles": ["administrator"],
    "firstName": "Site",
    "lastName": "Admin",
    "billing": { "city": "Madrid" },
    "shipping": { "city": "Madrid" },
    "passwordAlgo": "wp_phpass",
    "legacyPasswordHash": "$P$B..."
  }
]
```
> **Mapping note**: Password hash field is `legacyPasswordHash` (present ONLY when extracted with `--include-password-hashes`) paired with `passwordAlgo` (`wp_phpass` | `wp_bcrypt` | `bcrypt` | `argon2id` | `unknown`).

## `pages.json` & `posts.json` (and `pages-live.json` / `posts-live.json` from `wpreplica-rest-sync`)
- `pages.json` items: `legacyWpId`, `title`, `slug`, `route`, `language`, `translations`, `status`, `parentId`, `menuOrder`, `builder`, `featuredImageId`, `template`, `usesCustomPhpTemplate`, `hasEmptyPostContent`, `content`, `elementorData`, `bricksData`, `wpbakeryCustomCss`, `customFields`, `publishedAt`, `modifiedAt`.
- `posts.json` items: `legacyWpId`, `title`, `slug`, `route` (computed from true `wp_options.permalink_structure`), `language`, `translations`, `status`, `authorId`, `excerpt`, `content`, `builder`, `featuredImageId`, `terms`, `customFields`, `publishedAt`, `modifiedAt`.

## `translations.json` (emitted by `wpreplica-sql` for Polylang / WPML)
```json
{
  "plugin": "polylang",
  "defaultLang": "es",
  "hideDefaultLang": true,
  "languages": [
    { "slug": "es", "name": "Español" },
    { "slug": "en", "name": "English" }
  ],
  "groups": [
    {
      "groupId": "pll_65f1a",
      "translations": {
        "es": { "legacyWpId": 100, "route": "/" },
        "en": { "legacyWpId": 200, "route": "/en/" }
      }
    }
  ]
}
```

## `routes.json` & `routes-live.json`
```json
{
  "generatedAt": "2026-12-18T12:00:00.000Z",
  "permalinkStructure": "/%postname%/",
  "i18nPlugin": "polylang",
  "defaultLang": "es",
  "routes": ["/", "/en/", "/nosotros", "/en/about-us"]
}
```

## `blueprints/<slug>.json` & `layout-blueprints.json` (emitted by `wpreplica-blueprint`)
- `layout-blueprints.json`: index listing `route`, `slug`, `blueprintFile`, `screenshots.{desktop,tablet,mobile}`, `desktopSections`, `headerTemplateSource`, `footerTemplateSource`, `liveHorizontalOverflowPx`.
- `blueprints/<slug>.json`: per-viewport (`desktop`, `tablet`, `mobile`) computed tree containing `header`, `footer`, `sections[]` (`boundingBox`, `layout`, `surface`, `shapeDividers`, `interactiveWidgets.{sliders,videos,absoluteHotspots}`, `elements[]` with computed typography & post-lazy-load `currentSrc` images).

## Optional v1.4.0 Manifests & Extensions
- **`seo.json`**: Merges Yoast, RankMath, and All in One SEO v4+ (`wp_aioseo_posts`: `title`, `description`, `canonical`, `ogTitle`, `ogDescription`, `ogImage`, `ogObjectType`, `schema`).
- **`plugin-extras.json`** *(emitted by `wpreplica-sql` only when present in dump)*: Clean secret-scrubbed inventory for `revslider` (`sliders` with ordered `slides`, plus `css`), `codeSnippets` (active `wp_snippets` rows only), and `cookieYes` (`banners`, `categories`).
- **`heavy-media-skipped.json`** *(emitted by `wpreplica-ftp sync-media --max-file-mb <N>` when oversized files are skipped)*: Lists `remotePath`, `relativePath`, `sizeBytes`, `sizeMB`, and S3/R2/static-volume hosting `suggestion`.
