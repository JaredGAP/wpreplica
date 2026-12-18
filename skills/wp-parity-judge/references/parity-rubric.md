# WPReplica QA Judge Parity Rubric & Canonical Verdict Schema

## Blocking Gate Criteria

Every criterion below is **mandatory** for a `PASS` verdict. A single blocking failure forces `FAIL`.

| Dimension | Metric | PASS Threshold | Severity on Fail |
| :--- | :--- | :--- | :--- |
| **Non-Empty Audit** | `summary.checksExecuted` | `> 0` | Critical (Blocking) |
| **Runtime Stability** | JS console errors & uncaught page exceptions | `0` | Critical (Blocking) |
| **Asset Integrity** | Broken `<img>` (`naturalWidth === 0`), HTTP `>= 400`, or `requestfailed` | `0` | Critical (Blocking) |
| **Visual Parity** | `pixelmatch` similarity vs Live WordPress (`desktop`, `tablet`, `mobile`, clamping live-only horizontal overflow to `vp.width`) | `>= 95.0%` per route/viewport\* | High (Blocking) |
| **Responsive Hygiene** | Local horizontal overflow (`scrollWidth - innerWidth`) across all 3 viewports (live-site overflow logged as warning only) | `0px` | High (Blocking) |
| **Typography Parity** | Primary computed `body` and `h1` font family match (Live vs Local, normalizing `next/font` hashes & verifying `document.fonts`) | Exact match | High (Blocking) |
| **Animations & Motion** | Cataloged scroll/hover/slider animations active & zero in-viewport elements stuck at `opacity: 0` | `100%` verified | High (Blocking) |
| **Functional E2E** | Deterministic `--mode auth`, `--mode forms`, `--mode admin` (including runtime upload HTTP 200 fetchability), and Storefront flows | `100%` scenarios pass | Critical (Blocking) |
| **SEO & Redirects** *(Phase 6+)* | Deterministic `--mode seo` (`<title>`, meta description, hreflang, `sitemap.xml`, `robots.txt`, 301 rules) | `100%` present | High (Blocking) |

*\*Note on Dynamic Regions & Live-Site Defects*: Common cookie banners and preloaders are hard-dismissed automatically via `display: none !important` (disable with `--no-dismiss-overlays` or extend with `--mask-selectors`). When the original WordPress site has horizontal overflow (`liveWidth > vp.width`), `wpreplica-judge` clamps ONLY the live screenshot to `vp.width` and emits a `warnings[]` entry (`live-site-horizontal-overflow`). If any other proven live-site defect prevents `>= 95%` parity, document it explicitly with the user and record an audited exception via `wpreplica-state complete-phase --override-reason "..."`. Never mask core layout, hero, typography, or product regions.

## Canonical JSON Verdict Schema (`.wpreplica/reports/phase-<N>-verdict.json`)

This exact schema is emitted by `wpreplica-judge --verdict-out` and validated by `wpreplica-state complete-phase`:

```json
{
  "phase": 5,
  "batchId": "batch-1",
  "cycle": 1,
  "timestamp": "2026-12-18T10:30:00.000Z",
  "verdict": "FAIL",
  "summary": {
    "routesChecked": 2,
    "checksExecuted": 6,
    "minVisualSimilarity": 91.4,
    "requiredVisualSimilarity": 95,
    "consoleErrors": 0,
    "brokenAssets": 1,
    "maxOverflowPx": 0,
    "maxMobileOverflowPx": 0
  },
  "defects": [
    {
      "id": "DEF-5-001",
      "severity": "critical",
      "owner": "wpreplica-frontend",
      "route": "/about",
      "viewport": "desktop",
      "category": "broken-asset",
      "description": "Found 1 broken image(s), 1 HTTP >= 400 asset(s), and 0 failed network request(s).",
      "evidence": {
        "brokenImages": ["http://localhost:3000/uploads/2023/04/team-banner.webp"],
        "httpFailures": [{ "url": "http://localhost:3000/uploads/2023/04/team-banner.webp", "status": 404 }],
        "failedRequests": []
      },
      "remediation": "Verify migrated media paths and API routes return HTTP 200 and valid image binaries."
    }
  ]
}
```
