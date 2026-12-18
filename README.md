<h1 align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="assets/wpreplica-logo-dark.png">
    <source media="(prefers-color-scheme: light)" srcset="assets/wpreplica-logo-light.png">
    <img src="assets/wpreplica-logo-light.png" alt="WPReplica" width="340">
  </picture>
</h1>

<p align="center">
  <a href="tests/"><img src="https://img.shields.io/badge/tests-15%20passing-10B981" alt="Tests: 15 passing"></a>
  <a href="LICENSE"><img src="https://img.shields.io/badge/license-MIT-2563EB" alt="License: MIT"></a>
  <img src="https://img.shields.io/badge/Antigravity-Plugin-6366F1" alt="Antigravity Plugin">
  <img src="https://img.shields.io/badge/Node.js-20%2B-0EA5E9" alt="Node.js 20+">
  <a href="SECURITY.md"><img src="https://img.shields.io/badge/FTP%2FSFTP-read--only-10B981" alt="Strictly Read-Only FTP/SFTP"></a>
</p>

<p align="center"><b>The open-source multi-agent engine that clones any WordPress site into clean modern code. Phase by phase, verified live by an AI browser QA judge.</b></p>

<p align="center">
  <img src="assets/banner.jpg" alt="WPReplica: legacy WordPress transformed through an optical prism into modular modern code cards verified by an adversarial browser QA judge" width="680">
</p>

WPReplica is a multi-agent **Antigravity Plugin** and deterministic Node.js CLI toolkit for full-stack WordPress migrations. Give it read-only FTP, FTPS, or SFTP access and your live site URL: it audits your site in lightweight phases first, interviews you for the exact target tech stack you want (**Next.js, Astro, Nuxt, SvelteKit, Remix, React+Vite, Laravel** + **PostgreSQL, Supabase, MySQL, SQLite, or MongoDB**), and incrementally clones **media, news/posts, custom post types, users & passwords, forms & SMTP configuration, databases, animations, and WooCommerce—including a custom `/admin` panel to upload and manage products**. Every implementation phase is gated by an independent **Adversarial Browser QA Judge** that boots your local app and compares it side-by-side against the live online site before letting the pipeline move forward.

---

## Install

Version `1.0.0` ships as a ready-to-use **Antigravity Plugin** with 5 specialized agents, 7 progressive-disclosure skills, always-on security guardrails, and deterministic Node.js CLI extractors (macOS, Windows, and Linux; requires **Node.js 20+**).

<p>
  <a href="#quick-install-global-antigravity-plugin"><img src="https://img.shields.io/badge/Install-WPReplica%20Plugin-0F172A?style=for-the-badge&logo=github" alt="Install WPReplica Plugin"></a>
  <a href="#how-it-works"><img src="https://img.shields.io/badge/Architecture-5%20Agents%20%C2%B7%2010%20Phases-2563EB?style=for-the-badge" alt="5 Agents, 10 Phases"></a>
  <a href="#the-adversarial-browser-qa-judge"><img src="https://img.shields.io/badge/QA%20Judge-Playwright%20%2B%20Browser-059669?style=for-the-badge" alt="QA Judge Verification"></a>
</p>

### Quick install (Global Antigravity Plugin)

Clone once and install globally so WPReplica is available inside every Antigravity workspace:

```bash
git clone https://github.com/JaredGAP/wpreplica.git && cd wpreplica
npm install
npx playwright install chromium   # Required for live animation telemetry & Browser QA Judge
npm run install:antigravity       # Installs to ~/.gemini/config/plugins/wpreplica
```

### Install into a single project workspace

If you want WPReplica scoped to one repository (`.agents/plugins/wpreplica`):

```bash
git clone https://github.com/JaredGAP/wpreplica.git && cd wpreplica
npm install
node scripts/install-plugin.mjs --workspace /path/to/your/new-project
```

### Start your first migration

Open your destination folder in Antigravity and start with:

> *"Use WPReplica to clone my WordPress site into modern code. Start with Phase 0 read-only FTP triage, interview me on my target stack, and verify every phase with the browser QA Judge."*

**What happens first (zero surprise downloads):**
1. **Phase 0 (Intake)** creates `.wpreplica/.env.local` (auto-gitignored) for your live URL and FTP/FTPS/SFTP credentials, and verifies strictly **read-only** WordPress root access.
2. **Phase 1 (Lightweight Triage)** reads only metadata—WP version, active/child theme, installed plugins, page builder, WooCommerce, Forms/SMTP, media volume estimate, and database reachability (automatically handling `localhost`-only shared hosting).
3. **Phase 2 (Interactive Architecture Interview)** shows you everything detected and asks structured questions about your preferred framework, database/ORM, media storage, password migration strategy, SMTP transport, animation engine, payment gateways, and Admin Panel scope. **Zero application code is written until you approve `MIGRATION_PLAN.md`.**

---

## How it works

Instead of dumping an entire WordPress site into one fragile prompt, WPReplica separates discovery, data engineering, UI/motion cloning, and verification across **5 specialized agents** connected through an atomic, resumable state machine (`.wpreplica/state.json`):

```mermaid
flowchart TD
    U["User (FTP/URL, Stack Interview & Approval)"] --> ORCH["wpreplica-orchestrator (Lead Architect & 10-Phase State Machine)"]
    ORCH -->|"Phases 0-1 & 3: Safe Read-Only Forensics"| INSP["wpreplica-inspector (FTP/SFTP, SQL, PHP Unserialize & Motion)"]
    INSP -->|"Compact JSON Manifests"| STATE[(".wpreplica/manifests & state.json")]
    ORCH -->|"Phase 2: Interactive Stack Interview"| U
    ORCH -->|"Schema, ETL, Auth, SMTP & WooCommerce APIs"| BACK["wpreplica-backend (Data, Auth & Commerce Engineer)"]
    ORCH -->|"Design Tokens, UI, Animations, Storefront & /admin"| FRONT["wpreplica-frontend (UI, Motion & Admin Panel Cloner)"]
    BACK --> LOCAL["Cloned App (localhost)"]
    FRONT --> LOCAL
    ORCH -->|"Mandatory Phase Gate (Phases 4-9)"| JUDGE["wpreplica-judge (Adversarial Browser QA Judge)"]
    JUDGE -->|"Live Side-by-Side Comparison"| LIVE["Live Online WordPress Site"]
    JUDGE -->|"Pixel Diff, Motion, Forms/SMTP, Cart & /admin CRUD"| LOCAL
    JUDGE -->|"PASS >= 95% Visual & 100% Functional"| ORCH
    JUDGE -->|"FAIL + Defect Report (Max 3 fix cycles)"| ORCH
```

### The 5 Agents (`agents/`)

| Agent | File | Role & Boundary |
| :--- | :--- | :--- |
| **Lead Orchestrator** | [`agents/wpreplica-orchestrator.md`](agents/wpreplica-orchestrator.md) | Runs the resumable 10-phase state machine, conducts the stack interview, manages small page batches (2–3 pages at a time), and enforces binding Judge gates. |
| **Forensic Inspector** | [`agents/wpreplica-inspector.md`](agents/wpreplica-inspector.md) | **Read-only** FTP/FTPS/SFTP triage, `wp-config.php` safe parsing, UTF-8 PHP unserialization, SQL extraction, thumbnail-deduplicated media sync, and Playwright design-token + animation telemetry. |
| **Data & Backend Engineer** | [`agents/wpreplica-backend.md`](agents/wpreplica-backend.md) | Replaces WordPress's EAV tables with clean typed schemas, builds idempotent ETL + media URL rewriting, dual-hash WordPress password login, forms + SMTP APIs, and WooCommerce + Admin CRUD backends. |
| **Frontend & Motion Cloner** | [`agents/wpreplica-frontend.md`](agents/wpreplica-frontend.md) | Implements exact extracted fonts and brand tokens, clones pages batch-by-batch, reproduces every CSS/JS/GSAP/AOS/Elementor/Lottie/Slider animation, and builds both the Storefront and the custom `/admin` Product Studio. |
| **Adversarial QA Judge** | [`agents/wpreplica-judge.md`](agents/wpreplica-judge.md) | **Cannot edit app source code.** Boots `localhost`, compares live vs local across Desktop/Tablet/Mobile viewports, tests animations, forms/SMTP capture, WooCommerce variations/cart, and `/admin` product uploads, and writes binding `PASS`/`FAIL` verdicts. |

---

## The 10-Phase Pipeline

| Phase | Name | What Happens | Gate |
| :---: | :--- | :--- | :--- |
| **0** | **Intake & Safe Connect** | Stores FTP/FTPS/SFTP creds in gitignored `.wpreplica/.env.local`; tests read-only WordPress root access. | Read-only check `PASS` |
| **1** | **Lightweight Triage** | Detects WP version, theme/child theme, plugins, page builder, WooCommerce, Forms/SMTP, media estimate & DB path without bulk downloads. | `triage-summary.json` |
| **2** | **Interactive Interview** | Interviews you on target framework, DB/ORM, media storage, password upgrade strategy, SMTP, animations, payment gateways, and Admin scope. | **Explicit User Approval** |
| **3** | **Deep Forensics** | Runs deterministic Node.js CLI extractors (SQL + PHP unserializer, active theme pull, deduplicated media sync, Playwright tokens & motion telemetry). | Valid JSON manifests |
| **4** | **Foundation & ETL** | Scaffolds target stack, design system, DB schema, Auth/RBAC + WP password verifier, and idempotent ETL with row-count verification. | **Judge Gate #1** |
| **5** | **Pages & Animations** | Clones header, mega-menus, footer & pages in batches of 2–3 with full responsive and animation parity. | **Judge Gate #2 (per batch)** |
| **6** | **News, CPTs & SEO** | Clones news/blog listings, pagination, categories/tags, custom post types, search, `sitemap.xml`, Yoast/RankMath/OG/JSON-LD, and 301 redirects. | **Judge Gate #3** |
| **7** | **Forms & SMTP** | Clones all forms with validation, conditional fields, spam protection, DB submissions inbox, and SMTP delivery tested via local capture sink. | **Judge Gate #4** |
| **8** | **WooCommerce & `/admin`** | Builds complete Storefront (variations, cart, coupons, shipping/tax, checkout) **plus** a full RBAC-protected `/admin` Product Studio & CMS panel. | **Judge Gate #5** |
| **9** | **Final Audit & Cutover** | Full-site 3-viewport regression sweep, final `PARITY_REPORT.md` with visual evidence, and `DEPLOYMENT_GUIDE.md`. | **Final Judge `PASS`** |

---

## What it clones (Total Parity)

| Domain | Included Coverage |
| :--- | :--- |
| **Remote Access & Databases** | FTP, FTPS (TLS), SFTP (password or key), MySQL/MariaDB `.sql` & `.sql.gz`, automatic FTP backup discovery (UpdraftPlus, Duplicator), and phpMyAdmin/WP REST/WXR fallback when shared-hosting MySQL is `localhost`-only. |
| **Themes & Page Builders** | Gutenberg / FSE (`theme.json`), Elementor & Elementor Pro, Divi, WPBakery, Bricks, ACF / ACF Pro, CPT UI, MetaBox, and classic PHP themes. |
| **Media & News / CPTs** | Resumable, thumbnail-deduplicated `/wp-content/uploads` sync preserving alt text & captions, automatic legacy URL rewriting to local `/uploads` or S3/R2/Supabase Storage/Vercel Blob, news/blog archives, pagination, Yoast/RankMath SEO & 301 redirect maps. |
| **Users & Passwords** | Migrates roles (`administrator`, `shop_manager`, `editor`, `author`, `customer`) and metadata with transparent dual-hash login (`phpass $P$B...` and WP 6.8+ `$wp$2y$...` upgraded to Argon2id on first login) or optional reset-email onboarding. |
| **Forms & SMTP** | Contact Form 7, WPForms, Gravity Forms, Fluent Forms, Ninja Forms, Elementor Pro Forms + WP Mail SMTP, FluentSMTP, Post SMTP, Easy WP SMTP, and `wp-config.php` `WPMS_*` constants migrated safely to `.env.local` + DB submission inbox. |
| **WooCommerce + Custom `/admin`** | Simple, Variable, Grouped, External, Virtual & Downloadable products, attributes `pa_*`, variation matrices, stock, coupons, shipping zones, tax rates, HPOS & legacy orders, Stripe/PayPal/Redsys/COD/BACS adapters—**plus a full `/admin` Product Studio** (drag-and-drop image gallery uploader, variation matrix editor, orders, coupons, news/pages CMS, media library, form inbox, users, and SMTP settings). |
| **Animations & Micro-Interactions** | Live Playwright telemetry extracts `@keyframes`, transitions, Elementor motion effects, AOS/WOW scroll reveals, GSAP/ScrollTrigger, parallax, sticky headers, Swiper/Slick/Owl carousels, and Lottie JSONs. |

---

## The Adversarial Browser QA Judge

Builder agents suffer from confirmation bias. **WPReplica isolates verification** in `wpreplica-judge`, whose toolset is structurally restricted from editing target application code (`tests/plugin-manifest.test.mjs` enforces this in CI).

Before Phases 4–9 can close in `.wpreplica/state.json`, the Judge boots your local server and compares it live against your online WordPress site across **Desktop (`1440×900`)**, **Tablet (`768×1024`)**, and **Mobile (`390×844`)**:

| Blocking Gate | Required Threshold |
| :--- | :--- |
| JS Console Errors & Uncaught Exceptions | `0` |
| Broken Images (`naturalWidth === 0`) or HTTP `≥ 400` Assets | `0` |
| Visual Similarity (`pixelmatch` vs Live WordPress) | `≥ 95.0%` per route & viewport |
| Mobile Horizontal Overflow (`390px`) | `0px` |
| Cataloged Animations Active & Non-Stuck (`opacity: 0`) | `100%` verified |
| Live E2E Flows (Migrated Login, Forms + Local SMTP Capture, Cart Variations, `/admin` Product Upload CRUD) | `100%` pass |

<details>
<summary><strong>Example Judge Verdict (<code>.wpreplica/reports/phase-8-verdict.json</code>)</strong></summary>

```json
{
  "phase": 8,
  "name": "woocommerce_and_admin",
  "verdict": "PASS",
  "cycle": 1,
  "viewports": {
    "desktop_1440": { "similarity": "98.6%", "overflowPx": 0 },
    "tablet_768":   { "similarity": "97.9%", "overflowPx": 0 },
    "mobile_390":   { "similarity": "98.2%", "overflowPx": 0 }
  },
  "runtime": {
    "consoleErrors": 0,
    "brokenImages": 0,
    "httpFailures": 0,
    "stuckAnimations": 0
  },
  "e2eFlows": {
    "storefrontVariableProductAddToCart": "PASS",
    "couponAndShippingCalculation": "PASS",
    "adminLoginAndImageGalleryUpload": "PASS",
    "adminCreateVariableProductVisibleLive": "PASS",
    "smtpOrderConfirmationCapturedLocally": "PASS"
  }
}
```

</details>

If any gate fails, `wpreplica-judge` emits `FAIL` with side-by-side screenshots (`live-*.png`, `local-*.png`, `diff-*.png`), exact selectors, and structured defect tickets routed back to `wpreplica-frontend` or `wpreplica-backend` (up to 3 automated cycles before escalating to you).

---

## Standalone CLI Tools

All heavy parsing runs deterministically in Node.js so raw SQL dumps and binary uploads never flood LLM context:

```bash
# Test strictly read-only FTP / FTPS / SFTP connectivity
node scripts/ftp-inspector.mjs test --env .wpreplica/.env.local

# Lightweight site triage (zero bulk media downloads)
node scripts/ftp-inspector.mjs triage --env .wpreplica/.env.local --out .wpreplica/manifests/triage-summary.json

# Parse wp-config.php safely with automatic secret redaction
node scripts/wp-config-parser.mjs --input .wpreplica/tmp/wp-config.php --out .wpreplica/manifests/wp-config-sanitized.json

# Extract normalized JSON manifests from a WordPress/WooCommerce SQL dump (.sql or .sql.gz)
node scripts/wp-sql-extractor.mjs --input .wpreplica/dumps/source.sql --prefix wp_ --out .wpreplica/manifests

# Capture live computed CSS design tokens and animation telemetry
node scripts/motion-token-extractor.mjs --url https://example.com --route / --out .wpreplica/manifests

# Run the Adversarial Browser QA Judge (Live WP vs Localhost across 3 viewports)
node scripts/judge-parity.mjs --live https://example.com --local http://localhost:3000 --route / --out .wpreplica/reports/phase-5
```

---

## Security & what never leaves your machine

Read our full [SECURITY.md](SECURITY.md). Every guardrail is enforced in code and verified by automated tests:

1. **Zero Remote Write/Delete Primitives**: `scripts/ftp-inspector.mjs` intentionally exposes only read-only operations (`test`, `triage`, `read-file`, `pull-dir`, `sync-media`). Upload, overwrite, rename, and delete methods do not exist.
2. **Automatic Secret Scrubbing**: `scripts/lib/secret-scrubber.mjs` automatically redacts DB passwords, WordPress salts, SMTP passwords, Stripe/AWS/SendGrid/Resend keys, and private PEM blocks before outputs reach JSON manifests or agent context.
3. **Code-Enforced State Gates**: `scripts/lib/state-store.mjs` refuses to persist raw secrets into `.wpreplica/state.json` and blocks marking Phases 4–9 complete without a verified `PASS` Judge report on disk.
4. **Zero-Spam SMTP QA**: Outbound form and order confirmation tests default to local capture (`SMTP_CAPTURE_MODE=local`) so real business emails and customers are never emailed during QA.

---

## Tests

```bash
npm test
```

Runs 15 automated tests (`node --test`) verifying byte-accurate UTF-8 PHP unserialization, `wp-config.php` secret redaction, full synthetic WordPress + WooCommerce + CF7 + WP Mail SMTP SQL extraction, state-machine Judge gates & 3-cycle escalation, `pixelmatch` visual diffing & rubric logic, Antigravity `plugin.json` schema compliance, Judge read-only tool separation, and absence of remote FTP write/delete calls.

---

## License

[MIT](LICENSE) © 2026 JaredGAP. Contributions welcome—see [CONTRIBUTING.md](CONTRIBUTING.md).
