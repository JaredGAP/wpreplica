# WPReplica State Schema (`.wpreplica/state.json`)

`.wpreplica/state.json` is the single source of truth enabling multi-session resumability, incremental page batching, and binding QA Judge phase gates.

```json
{
  "schemaVersion": "1.0.0",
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
        { "id": "batch-1", "routes": ["/", "/about"], "status": "done", "judgeVerdict": "PASS", "judgeCycles": 1 },
        { "id": "batch-2", "routes": ["/services", "/contact"], "status": "in_progress", "judgeVerdict": null, "judgeCycles": 0 }
      ]
    }
  }
}
```

## Invariants Enforced by `scripts/lib/state-store.mjs` (`wpreplica-state`)

1. Phase `4` through `9` **cannot** transition to `"done"` unless `judgeVerdict === "PASS"` and `verdictReport` points to an existing report file inside the workspace containing `"verdict": "PASS"`, matching `phase`, and `checksExecuted > 0`.
2. Phase `3`+ **cannot** start or complete unless `planApproved === true`.
3. Reaching `3` consecutive failed cycles (`judgeCycles >= 3`) automatically sets phase status to `"escalated_to_user"` and halts further automatic retries until explicitly reset after user intervention.
4. No secret values (`FTP_PASS`, `DB_PASSWORD`, `SMTP_PASS`, credential URLs, or API keys) may ever appear in `.wpreplica/state.json`.
