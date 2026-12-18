---
name: wpreplica
description: >-
  Master phased orchestration workflow for cloning a complete WordPress website
  (media, news/posts, users, forms & SMTP, databases, WooCommerce + Admin Panel,
  and animations) into modern code via read-only FTP/SFTP with mandatory user
  stack interviews and adversarial browser QA judge gates. Activate when the
  user wants to migrate, clone, or rebuild a WordPress site into code.
---

# WPReplica — Master Phased Cloning Runbook

Use this skill to drive an end-to-end, high-fidelity WordPress-to-Code migration across **10 controlled phases (Phases 0–9)** with zero context-flooding and mandatory browser verification.

## Quick Phase Map

| Phase | Owner | Goal | Gate |
| :--- | :--- | :--- | :--- |
| **0. Intake** | `wpreplica-orchestrator` + `wpreplica-inspector` | Collect live URL + FTP/SFTP creds in `.wpreplica/.env.local`, test read-only access | Read-only connection PASS |
| **1. Triage** | `wpreplica-inspector` | Lightweight inventory: WP version, theme, plugins, page builder, WooCommerce, SMTP/Forms, DB access path | `triage-summary.json` written |
| **2. Interview & Plan** | `wpreplica-orchestrator` | Run structured interview rounds using [Stack Interview Matrix](./references/stack-interview-matrix.md) & author `MIGRATION_PLAN.md` | **Explicit User Approval** |
| **3. Deep Forensics** | `wpreplica-inspector` | Chunked deterministic extraction of SQL/PHP-serialized data, active theme, deduplicated media, design tokens & motion telemetry | All `.wpreplica/manifests/*.json` valid |
| **4. Foundation** | `wpreplica-backend` + `wpreplica-frontend` | Target scaffold, design system, DB schema, Auth/RBAC, WP password migration, idempotent ETL | **Judge Gate #1 PASS** |
| **5. Pages & Motion** | `wpreplica-frontend` | Clone header, footer & pages in batches of 2–3 with full animations & responsive breakpoints | **Judge Gate #2 PASS (per batch)** |
| **6. News, CPTs & SEO** | `wpreplica-backend` + `wpreplica-frontend` | News/blog archives, pagination, CPTs, search, sitemaps, OG/JSON-LD, 301 redirects | **Judge Gate #3 PASS** |
| **7. Forms & SMTP** | `wpreplica-backend` + `wpreplica-frontend` | Clone all forms, validation, DB submission inbox & SMTP transport verified via local sink | **Judge Gate #4 PASS** |
| **8. WooCommerce & Admin** | `wpreplica-backend` + `wpreplica-frontend` | Storefront (variations, cart, coupons, checkout) + full `/admin` Product Studio & CMS | **Judge Gate #5 PASS** |
| **9. Final Audit & Cutover** | `wpreplica-judge` + `wpreplica-orchestrator` | Full-site 3-viewport sweep, `PARITY_REPORT.md` & `DEPLOYMENT_GUIDE.md` | **Final Judge PASS** |

## State Persistence & Resumability

Always track state in `.wpreplica/state.json` following [State Schema](./references/state-schema.md). Never overwrite state manually without preserving prior phase verdicts; use `wpreplica-state` (`scripts/state-cli.mjs`) for atomic updates.

Before starting any new session in an existing workspace:
1. Check if `.wpreplica/state.json` exists.
2. Report completed phases, current active phase/batch, and any pending Judge defects.
3. Resume cleanly without re-downloading already verified manifests or media.

## Delegation Order

1. Start every engagement by invoking **`wpreplica-orchestrator`** (or operating as Orchestrator if already inside it).
2. Always delegate read-only FTP/SQL/motion inspection to **`wpreplica-inspector`**.
3. Always delegate data modeling, ETL, Auth, SMTP, and APIs to **`wpreplica-backend`**.
4. Always delegate UI, design tokens, animations, storefront, and `/admin` dashboard to **`wpreplica-frontend`**.
5. Always gate Phases 4–9 through **`wpreplica-judge`** before advancing `.wpreplica/state.json`.
