# WPReplica State Schema (`.wpreplica/state.json`)

`.wpreplica/state.json` is the single source of truth enabling multi-session resumability, incremental page batching, and binding QA Judge phase gates.

```json
{
  "schemaVersion": "1.1.0",
  "projectId": "example-com-migration",
  "liveUrl": "https://example.com",
  "createdAt": "2026-12-18T08:00:00.000Z",
  "updatedAt": "2026-12-18T09:15:00.000Z",
  "currentPhase": 5,
  "status": "in_progress",
  "detectedCapabilities": {
    "wordpressVersion": "6.7.2",
    "activeTheme": "astra-child",
    "parentTheme": "astra",
    "pageBuilder": "elementor",
    "hasWooCommerce": true,
    "hasNewsOrBlog": true,
    "formPlugins": ["contact-form-7", "elementor-pro"],
    "smtpPlugin": "wp-mail-smtp",
    "seoPlugin": "yoast-seo",
    "i18nPlugin": null,
    "animationLibraries": ["gsap", "aos", "swiper", "elementor-motion"]
  },
  "userDecisions": {
    "targetStack": "nextjs-app-router-ts-tailwind",
    "visualFidelityMode": "1:1-pixel-exact",
    "database": "postgresql-prisma",
    "mediaStorage": "local-public-uploads",
    "authStrategy": "dual-hash-transparent-upgrade",
    "smtpStrategy": "preserve-smtp-nodemailer",
    "paymentGateways": ["stripe", "bank-transfer"],
    "motionEngine": "framer-motion-and-css",
    "adminPanelScope": "full-woocommerce-and-cms"
  },
  "planApproved": true,
  "phases": {
    "0": { "name": "intake", "status": "done", "completedAt": "2026-12-18T08:05:00.000Z" },
    "1": { "name": "triage", "status": "done", "completedAt": "2026-12-18T08:12:00.000Z" },
    "2": { "name": "interview_and_plan", "status": "done", "completedAt": "2026-12-18T08:20:00.000Z" },
    "3": { "name": "forensic_extraction", "status": "done", "completedAt": "2026-12-18T08:35:00.000Z" },
    "4": {
      "name": "foundation",
      "status": "done",
      "judgeVerdict": "PASS",
      "judgeCycles": 1,
      "verdictReport": ".wpreplica/reports/phase-4-verdict.json"
    },
    "5": {
      "name": "pages_and_motion",
      "status": "in_progress",
      "batches": [
        { "id": "batch-1", "routes": ["/", "/about"], "status": "done", "judgeVerdict": "PASS", "judgeCycles": 1, "verdictReport": ".wpreplica/reports/phase-5-batch-1-verdict.json" },
        { "id": "batch-2", "routes": ["/services", "/contact"], "status": "in_progress", "judgeVerdict": null, "judgeCycles": 0, "verdictReport": null }
      ]
    }
  }
}
```

## Invariants Enforced by `scripts/lib/state-store.mjs` (`wpreplica-state`)

1. Phase `4` through `9` **cannot** transition to `"done"` unless all registered `batches` are `"done"`, `judgeVerdict === "PASS"`, and `verdictReport` points to an existing file inside the workspace (symlink-verified) declaring `"verdict": "PASS"`, matching `"phase": <N>`, and `"summary": { "checksExecuted": > 0 }`.
2. Phase `3`+ **cannot** start or complete unless `planApproved === true`.
3. Reaching `3` consecutive failed cycles (`judgeCycles >= 3`) on a phase or batch automatically sets status to `"escalated_to_user"` and blocks `start-phase` and `record-verdict` retries until explicitly reset with `--reset-escalation` after user intervention.
4. No secret values (`FTP_PASS`, `DB_PASSWORD`, `SMTP_PASS`, credential URLs, or API keys) may ever appear in `.wpreplica/state.json`.
5. Update `detectedCapabilities` and `userDecisions` cleanly via `wpreplica-state set-meta --capabilities-json '{...}' --decisions-json '{...}'`.
6. Record structured phase QA notes/artifacts cleanly via `wpreplica-state record-evidence --phase <N> --label <name> --report <path> --note "..."`.
7. Unlocking an escalation or closing a phase when a proven live WordPress defect requires a user-approved exception requires `--override-reason "<min 10 chars documented rationale>"` (still requiring an on-disk Judge report with matching `phase` and `checksExecuted > 0`), permanently logged under `phase.override` / `phase.escalationHistory`.
8. When all registered batches in a phase (`4..9`) are `"done"` with `"judgeVerdict": "PASS"`, run `wpreplica-state aggregate-batches --phase <N> --out .wpreplica/reports/phase-<N>-verdict.json` (or invoke `complete-phase` directly, which auto-consolidates when no phase-level `verdictReport` exists yet) to avoid re-running Playwright across already-verified batches. `saveState()` retries transient `EPERM`/`EBUSY` rename errors (up to 5 attempts, 50–200 ms) for Windows and SMB/NAS shares.
