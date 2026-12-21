---
name: wp-parity-judge
description: >-
  Independent adversarial browser QA verification protocol for WPReplica.
  Boots the cloned application locally, captures side-by-side Live WordPress vs
  Localhost screenshots across Desktop/Tablet/Mobile via Playwright, computes
  pixel/DOM/motion parity, tests forms/SMTP, WooCommerce storefront, and /admin
  product CRUD interactively, and emits binding PASS/FAIL verdicts.
---

# Adversarial Browser QA Judge Protocol

Use this skill ONLY from **`wpreplica-judge`** (or when auditing a completed phase gate). Remember: **the Judge never edits target application source code**.

## Step 1 — Ensure Local App Server Is Reachable

1. Check whether the local cloned app is already serving on the expected port (e.g., `http://localhost:3000`).
2. If not running, launch the app server in the background and wait until TCP/HTTP `200` responds cleanly.
   - **Windows / NAS / SMB Note**: Prefer `next build && next start` (production server) over `next dev` (Watchpack fails on SMB/UNC network shares). On mapped network drives (`Z:\` -> UNC), global `.cmd` shims (`wpreplica-judge`, `wpreplica-state`, etc.) can fail or resolve incorrectly—invoke `node <WPREPLICA_DIR>/scripts/<script>.mjs` directly (e.g., `node scripts/judge-parity.mjs ...`).
3. Ensure `SMTP_CAPTURE_MODE=local` is set for Phase 7 & 8 tests so zero live emails leave the machine.

## Step 2 — Run Quantitative Multi-Mode Parity Script (`wpreplica-judge`)

Scope audited routes and `--mode` to the active phase (`visual`, `auth`, `seo`, `forms`, `admin`). Note that `wpreplica-judge` exits with code **`0`** on `PASS`, **`2`** on a completed `FAIL` verdict, and **`1`** on argument/runtime error:
```bash
# Phase 4 — Auth & Dual-Hash Upgrade QA
wpreplica-judge --mode auth --local "http://localhost:3000" \
  --test-email "user@example.test" --test-password "<pass>" \
  --phase 4 --verdict-out ".wpreplica/reports/phase-4-verdict.json"

# Phase 5 & 9 — Visual Parity (clamps live overflow to vp.width, normalizes next/font, auto-dismisses cookie/preloader overlays incl. Jupiter .mk-body-loader-overlay/.mk-page-preloader via display:none)
wpreplica-judge --mode visual \
  --live "https://example.com" --local "http://localhost:3000" \
  --route "/" --route "/about" \
  --out ".wpreplica/reports/phase-5" \
  --verdict-out ".wpreplica/reports/phase-5-verdict.json" \
  --phase 5 --min-similarity 95 \
  --min-similarity-desktop 95 --min-similarity-tablet 93 --min-similarity-mobile 92

# Phase 5 Batches — Consolidate passing batch reports into phase-5-verdict.json without re-running Playwright
wpreplica-state aggregate-batches --phase 5 --out ".wpreplica/reports/phase-5-verdict.json"

# Phase 6 — SEO, 301 Redirects (balanced mix: up to 70% explicit rules + synthetic /?page_id= / /?p=), Sitemap & Search QA
wpreplica-judge --mode seo --local "http://localhost:3000" --live "https://example.com" \
  --redirects-file ".wpreplica/manifests/redirects.json" --routes ".wpreplica/manifests/routes.json" \
  --phase 6 --verdict-out ".wpreplica/reports/phase-6-verdict.json"

# Phase 7 — Forms Validation, Honeypot & Local SMTP Sink QA
wpreplica-judge --mode forms --local "http://localhost:3000" \
  --form-path "/api/forms/contact" --honeypot-field "website" \
  --smtp-capture-file ".wpreplica/tmp/mail-capture.jsonl" \
  --phase 7 --verdict-out ".wpreplica/reports/phase-7-verdict.json"

# Phase 8 — Admin CRUD + Runtime Upload HTTP 200 Fetchability QA (WooCommerce store)
wpreplica-judge --mode admin --local "http://localhost:3000" \
  --admin-email "admin@example.test" --admin-password "<pass>" \
  --crud-path "/api/admin/products" --upload-path "/api/admin/upload" \
  --phase 8 --verdict-out ".wpreplica/reports/phase-8-verdict.json"

# Phase 8 — Admin CRUD + Runtime Upload QA (CMS-only site WITHOUT WooCommerce)
wpreplica-judge --mode admin --local "http://localhost:3000" \
  --admin-email "admin@example.test" --admin-password "<pass>" \
  --crud-path "/api/admin/posts" \
  --create-payload-json '{"title":"WPReplica QA Post","slug":"wpreplica-qa-post","status":"draft","content":"QA check"}' \
  --update-payload-json '{"title":"WPReplica QA Post Updated"}' \
  --upload-path "/api/admin/upload" \
  --phase 8 --verdict-out ".wpreplica/reports/phase-8-verdict.json"
```
In `--mode visual`, the script produces:
- Side-by-side full-page screenshots: `live-<slug>-<viewport>.png` (clamped to `vp.width` when the live WP site overflows horizontally, logging a `live-site-horizontal-overflow` warning instead of blocking a clean local clone), `local-<slug>-<viewport>.png`, and `diff-<slug>-<viewport>.png` across `desktop` (`1440×900`), `tablet` (`768×1024`), and `mobile` (`390×844`).
- Optional per-viewport similarity overrides (`--min-similarity-desktop`, `--min-similarity-tablet`, `--min-similarity-mobile`) that fall back to `--min-similarity` when omitted.
- Detailed `metrics.json` and canonical `phase-<N>-verdict.json` with visual similarity %, `heightDeltaPx` (`summary.maxHeightDeltaPx` plus `vertical-shift-pixelmatch-drop` advisories when a small height delta explains a drop), automatic `live-site-broken-images` / `live-site-runtime-errors` warnings when the live site has errors and local is clean, `next/font`-normalized primary font parity verified against `document.fonts`, console/page errors, broken images (after font + lazy-image completion), HTTP `>= 400` & `requestfailed` errors, strict `0px` local horizontal overflow across all viewports, and in-viewport scroll-animation settlement checks.

## Step 3 — Run Interactive Browser Verification (Harness-Agnostic)

Use your harness's interactive browser automation tool (**Playwright MCP**, **Chrome DevTools MCP**, **Cursor Browser**, **built-in browser agent**, or a Playwright E2E script) to:
1. Visually review side-by-side screenshots (`live-*.png` vs `local-*.png`) to catch semantic visual regressions (clipped buttons, misaligned icons, broken hover states, awkward wrapping).
2. Execute live interactive journeys matching the current phase:
   - **Phase 4**: Login with a migrated WordPress user account; verify DB counts.
   - **Phase 5**: Navigate menus, open mobile drawer, scroll full page verifying animations & carousels.
   - **Phase 6**: Paginate news/blog, filter by category, run search, inspect SEO `<head>` tags and 301 redirect responses.
   - **Phase 7**: Trigger form validation errors, then submit valid data and verify DB insertion + captured email in `.wpreplica/tmp/mail-capture.jsonl` (or Mailpit).
   - **Phase 8**: Test WooCommerce catalog filters, variable product price/stock switching, cart + coupon + checkout preview, AND `/admin` login -> Product Studio image upload + create variable product + verify live on storefront + edit + delete test product.

## Step 4 — Score Against Rubric & Write Binding Verdict

Consult [Parity Rubric & Verdict Format](./references/parity-rubric.md) and write BOTH:
- `.wpreplica/reports/phase-<N>-verdict.json`
- `.wpreplica/reports/phase-<N>-report.md`

Then update the verdict reference for the Orchestrator. If ANY blocking criterion fails, emit `"verdict": "FAIL"` with concrete defect tickets routed to `wpreplica-frontend` or `wpreplica-backend`.
