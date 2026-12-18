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
2. If not running, launch the app's dev or production-preview server in the background and wait until TCP/HTTP `200` responds cleanly.
3. Ensure `SMTP_CAPTURE_MODE=local` is set for Phase 7 & 8 tests so zero live emails leave the machine.

## Step 2 — Run Quantitative Parity Script

Scope audited routes to the active phase (Phase 4 runs functional boot/ETL/auth checks without requiring `>= 95%` page visual parity; Phases 5–8 pass only the batch/phase routes via `--route ...`; Phase 9 sweeps the full `.wpreplica/manifests/routes.json`).

Note that `wpreplica-judge` exits with code **`0`** on `PASS`, **`2`** on a completed `FAIL` verdict, and **`1`** on argument/runtime error:
```bash
wpreplica-judge \
  --live "https://example.com" \
  --local "http://localhost:3000" \
  --route "/" --route "/about" \
  --out ".wpreplica/reports/phase-5" \
  --verdict-out ".wpreplica/reports/phase-5-verdict.json" \
  --phase 5 \
  --min-similarity 95
```
This script produces:
- Side-by-side full-page screenshots: `live-<slug>-<viewport>.png`, `local-<slug>-<viewport>.png`, and `diff-<slug>-<viewport>.png` across `desktop` (`1440×900`), `tablet` (`768×1024`), and `mobile` (`390×844`).
- Detailed `metrics.json` and canonical `phase-<N>-verdict.json` with visual similarity %, primary font family drift (live vs local), console/page errors, broken images, HTTP `>= 400` & `requestfailed` errors, horizontal overflow on all viewports, and in-viewport scroll-animation settlement checks.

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
