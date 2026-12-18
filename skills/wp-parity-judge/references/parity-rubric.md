# WPReplica QA Judge Parity Rubric & Verdict Format

## Blocking Gate Criteria

Every criterion below is **mandatory** for a `PASS` verdict. A single blocking failure forces `FAIL`.

| Dimension | Metric | PASS Threshold | Severity on Fail |
| :--- | :--- | :--- | :--- |
| **Runtime Stability** | JS console errors & uncaught page exceptions | `0` | Critical (Blocking) |
| **Asset Integrity** | Broken `<img>` (`naturalWidth === 0`) or HTTP `>= 400` subresources | `0` | Critical (Blocking) |
| **Visual Parity** | Pixel similarity vs Live WordPress (`1440px`, `768px`, `390px`) | `>= 95.0%` per route/viewport* | High (Blocking) |
| **Responsive Hygiene** | Horizontal overflow (`scrollWidth - innerWidth`) at `390px` | `0px` | High (Blocking) |
| **Design Tokens** | Primary loaded web font family & brand surface/accent hexes | Exact match | High (Blocking) |
| **Animations & Motion** | Cataloged scroll/hover/slider animations active & zero elements stuck at `opacity: 0` | `100%` verified | High (Blocking) |
| **Functional E2E** | Auth login, Forms + SMTP capture, Storefront cart/variations, `/admin` Product CRUD | `100%` scenarios pass | Critical (Blocking) |
| **SEO & Redirects** *(Phase 6+)* | `<title>`, meta description, OG tags, canonical, `sitemap.xml`, 301 rules | `100%` present | Medium/High (Blocking) |

*\*Note on Dynamic Regions*: If a route contains live volatile elements (e.g., third-party cookie popups, real-time timestamps, live ad banners), the Judge may mask those exact selectors via `--mask-selectors` and document the masked selectors explicitly in the verdict report. Never mask core layout, hero, typography, or product regions.

## Required JSON Verdict Schema (`.wpreplica/reports/phase-<N>-verdict.json`)

```json
{
  "phase": 5,
  "batchId": "batch-1",
  "cycle": 1,
  "timestamp": "2026-12-18T10:30:00.000Z",
  "verdict": "FAIL",
  "summary": {
    "routesChecked": 2,
    "minVisualSimilarity": 91.4,
    "consoleErrors": 0,
    "brokenAssets": 1,
    "mobileOverflowPx": 0,
    "functionalChecksPassed": 4,
    "functionalChecksTotal": 4
  },
  "defects": [
    {
      "id": "DEF-5-001",
      "severity": "critical",
      "owner": "wpreplica-frontend",
      "route": "/about",
      "viewport": "desktop-1440",
      "category": "broken-asset",
      "description": "Team hero image returned 404 (/uploads/2023/04/team-banner.webp missing).",
      "evidence": {
        "liveScreenshot": ".wpreplica/reports/phase-5/live-about-desktop.png",
        "localScreenshot": ".wpreplica/reports/phase-5/local-about-desktop.png",
        "diffScreenshot": ".wpreplica/reports/phase-5/diff-about-desktop.png",
        "selector": "section.hero img.team-photo"
      },
      "remediation": "Verify filename case and sync missing asset from media-manifest.json into public/uploads/2023/04/."
    }
  ]
}
```
