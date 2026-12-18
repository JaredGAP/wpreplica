# WPReplica Operational Guardrails

These rules apply across every AI coding harness (Claude Code, Cursor, OpenAI Codex, Gemini CLI, Windsurf, GitHub Copilot, Antigravity, or standalone CLI). Every WPReplica agent role (Orchestrator, Inspector, Backend, Frontend, and Judge) MUST obey them without exception.

## 1. Strictly Read-Only Source Server Policy

- Remote FTP, FTPS, SFTP, and source MySQL connections are **STRICTLY READ-ONLY**.
- Never upload, modify, rename, chmod, mkdir, or delete any file on the source WordPress server.
- Never execute `INSERT`, `UPDATE`, `DELETE`, `DROP`, `ALTER`, or `TRUNCATE` on the source WordPress database.
- Always use `wpreplica-ftp` (or `node <WPREPLICA_DIR>/scripts/ftp-inspector.mjs`) for remote inspection so read-only boundaries, protocol allowlisting, symlink skipping, and path-traversal guards are enforced in code.

## 2. Credentials & Secrets Hygiene

- Store FTP/SFTP, source DB, SMTP, and payment credentials **exclusively** in `.wpreplica/.env.local` (and target app secrets in `.env.local`).
- Before writing any secret file, verify `.gitignore` excludes `.wpreplica/`, `.env`, `.env.*` (except `.env.example`), `*.sql`, `*.sql.gz`, and `*.wpress`.
- **Never** print raw passwords, DB users/passwords, API keys, `wp-config.php` salts, SMTP passwords, or credential-bearing URLs in chat messages, terminal logs, commit messages, or `.wpreplica/` JSON manifests.
- Always parse `wp-config.php` via `wpreplica-wpconfig --input .wpreplica/tmp/wp-config.php --out .wpreplica/manifests/wp-config-sanitized.json --sync-db-env .wpreplica/.env.local` and delete the raw temp copy immediately afterward.

## 3. Mandatory Phased Execution (Never One-Shot)

- Never attempt to inspect, download, or clone an entire WordPress site in a single step.
- Persist progress atomically in `.wpreplica/state.json` via `wpreplica-state` after every phase and batch.
- Always perform **Phase 1 Lightweight Triage** before downloading themes, media, or full SQL dumps.
- Always run **Phase 2 Interactive Architecture Interview** (using your harness's structured question prompt or concise numbered choices in chat) and wait for explicit user approval of `MIGRATION_PLAN.md` (`wpreplica-state approve-plan`) before writing any target application code.
- Never assume the user's preferred tech stack, database engine, media storage provider, password migration strategy, SMTP provider, animation library, or payment gateway.

## 4. Deterministic Extraction Over Raw Context Flooding

- Never read raw multi-megabyte `.sql` dumps, raw `uploads/` binaries, or minified bundle dumps directly into LLM context.
- Use `wpreplica-wpconfig`, `wpreplica-sql`, `wpreplica-rest-sync`, `wpreplica-ftp`, `wpreplica-blueprint`, and `wpreplica-motion` to produce clean, bounded JSON manifests under `.wpreplica/manifests/` and viewport-clamped reference screenshots under `.wpreplica/refs/`.
- `wpreplica-frontend` MUST inspect `.wpreplica/refs/<slug>-{desktop,tablet,mobile}.png` and `.wpreplica/manifests/blueprints/<slug>.json` before writing JSX/CSS for any route batch (never code blind from raw text).

## 5. Separation of Powers & Mandatory Adversarial Judge Gate

- **Builders build; the Judge verifies.** When acting as `wpreplica-judge`, NEVER edit application source files—only write screenshots and verdict reports inside `.wpreplica/reports/`.
- No implementation phase (Phases 4 through 9) may be marked `done` in `.wpreplica/state.json` until `wpreplica-judge` runs live browser verification against the online WordPress site and writes a verified `PASS` verdict to `.wpreplica/reports/phase-<N>-verdict.json` (enforced by `wpreplica-state complete-phase`).
- If `wpreplica-judge` returns `FAIL`, route its structured defect report back to `wpreplica-backend` or `wpreplica-frontend` and re-judge. Reaching 3 consecutive failed cycles automatically escalates the phase to the user with visual evidence. Any user-approved exception for a proven live-site defect must be logged explicitly via `wpreplica-state ... --override-reason "<documented rationale>"`.

## 6. Safe Outbound Email & Payment Testing

- Never trigger live emails to real site owners or customers during automated QA; route form/SMTP verification through a local SMTP sink (`SMTP_CAPTURE_MODE=local`, e.g., Mailpit or local capture file) unless the user explicitly provides a personal test inbox.
- Never run live charges on migrated payment gateways; use sandbox/test keys or deterministic mock adapters during QA.
