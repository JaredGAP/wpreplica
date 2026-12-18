# WPReplica Operational Guardrails

These rules are always active whenever the WPReplica plugin is enabled. Every WPReplica agent (Orchestrator, Inspector, Backend, Frontend, and Judge) MUST obey them without exception.

## 1. Strictly Read-Only Source Server Policy

- Remote FTP, FTPS, SFTP, and source MySQL connections are **STRICTLY READ-ONLY**.
- Never upload, modify, rename, chmod, or delete any file on the source WordPress server.
- Never execute `INSERT`, `UPDATE`, `DELETE`, `DROP`, `ALTER`, or `TRUNCATE` on the source WordPress database.
- Always use `scripts/ftp-inspector.mjs` for remote file inspection so read-only boundaries are enforced in code.

## 2. Credentials & Secrets Hygiene

- Store FTP/SFTP, source DB, SMTP, and payment credentials **exclusively** in `.wpreplica/.env.local` (and target app secrets in `.env.local`).
- Before writing any secret file, verify `.gitignore` excludes `.wpreplica/`, `.env`, `.env.*` (except `.env.example`), `*.sql`, `*.sql.gz`, and `*.wpress`.
- **Never** print raw passwords, API keys, `wp-config.php` salts, SMTP passwords, or connection strings containing credentials in chat messages, terminal logs, commit messages, or `.wpreplica/` JSON reports.
- Always route parsed `wp-config.php` and plugin option exports through `scripts/lib/secret-scrubber.mjs`.

## 3. Mandatory Phased Execution (Never One-Shot)

- Never attempt to inspect, download, or clone an entire WordPress site in a single step.
- Persist progress atomically in `.wpreplica/state.json` after every phase and batch using `scripts/lib/state-store.mjs`.
- Always perform **Phase 1 Lightweight Triage** before downloading themes, media, or full SQL dumps.
- Always run **Phase 2 Interactive Architecture Interview** using `ask_question` and wait for explicit user approval of `MIGRATION_PLAN.md` before writing any target application code.
- Never assume the user's preferred tech stack, database engine, media storage provider, password migration strategy, SMTP provider, animation library, or payment gateway.

## 4. Deterministic Extraction Over Raw Context Flooding

- Never read raw multi-megabyte `.sql` dumps, raw `uploads/` binaries, or minified bundle dumps directly into LLM context.
- Use `scripts/wp-config-parser.mjs`, `scripts/wp-sql-extractor.mjs`, `scripts/ftp-inspector.mjs`, and `scripts/motion-token-extractor.mjs` to produce clean, bounded JSON manifests under `.wpreplica/manifests/`.

## 5. Separation of Powers & Mandatory Adversarial Judge Gate

- **Builders build; the Judge verifies.** The `wpreplica-judge` agent MUST NOT edit application source files.
- No implementation phase (Phases 4 through 9) may be transitioned to `done` in `.wpreplica/state.json` until `wpreplica-judge` runs live browser verification against the online WordPress site and records an explicit `PASS` verdict in `.wpreplica/reports/phase-<N>-verdict.json`.
- If `wpreplica-judge` returns `FAIL`, route its structured defect report back to `wpreplica-backend` or `wpreplica-frontend` and re-judge. Escalate to the user with visual evidence if a phase fails 3 consecutive judge cycles.

## 6. Safe Outbound Email & Payment Testing

- Never trigger live emails to real site owners or customers during automated QA; route form/SMTP verification through a local SMTP sink (e.g., Mailpit or local capture transport) unless the user explicitly provides a personal test inbox.
- Never run live charges on migrated payment gateways; use sandbox/test keys or deterministic mock adapters during QA.
