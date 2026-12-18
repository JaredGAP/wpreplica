# Security Policy

## Core Security Guarantees in WPReplica

Cloning a live WordPress server involves sensitive credentials (FTP/SFTP accounts, MySQL passwords, `wp-config.php` salts, SMTP credentials, and payment gateway keys). WPReplica enforces strict defense-in-depth rules at both the agent-guardrail layer (`AGENTS.md`) and the deterministic Node.js script layer:

1. **Strictly Read-Only Remote Access & Traversal Defense**:
   `scripts/ftp-inspector.mjs` (`wpreplica-ftp`) intentionally exposes **only read-only commands** (`test`, `triage`, `read-file`, `pull-dir`, `sync-media`). Write, upload, rename, mkdir, permission-change, and delete methods do not exist. It allowlists `WP_PROTOCOL` (`sftp`, `ftps`, `ftps-implicit`, `ftp`) to prevent silent plaintext FTP downgrades, skips remote symlinks, reads remote metadata (`version.php`, theme `style.css`) purely in-memory during `test`/`triage` (while `read-file` downloads `wp-config.php` strictly into gitignored `.wpreplica/tmp/` for immediate parsing and deletion), and validates every downloaded filename against path traversal (`../`, `..\`, Windows drive prefixes, reserved device names `CON`/`NUL`/`AUX`, NTFS alternate data streams, and Unicode Bidi overrides).
2. **Secret Isolation & Redaction**:
   All credentials live exclusively in `.wpreplica/.env.local` (gitignored). `wpreplica-wpconfig --input <path> --sync-db-env .wpreplica/.env.local` extracts DB settings directly to `.env.local` without printing secrets to stdout, and `scripts/lib/secret-scrubber.mjs` automatically redacts passwords (including camelCase, nested objects, arrays, and numeric passwords), DB users, auth salts, Redsys/payment secrets, API keys, JWTs, `Bearer`/`Basic` headers, and credential-bearing URLs (including password-only `redis://:pass@host`) before outputs reach manifests or LLM context.
3. **Code-Enforced Phase & Verdict Gates**:
   `scripts/lib/state-store.mjs` (`wpreplica-state`) rejects raw secret patterns before persisting `.wpreplica/state.json`, blocks Phase 3+ until `planApproved === true`, blocks closing Phases 4–9 unless all registered batches are `done` and an on-disk (symlink-contained) `PASS` verdict declares `phase === <N>` and `summary.checksExecuted > 0`, and enforces a hard `escalated_to_user` lock after 3 failed cycles.
4. **Safe User Password Migration**:
   WPReplica never stores plaintext passwords or weakens hashing algorithms. Migrated WordPress hashes (`phpass` `$P$B...` and WordPress 6.8+ `$wp$2y$...`) are either verified transparently and upgraded to Argon2id/bcrypt on first login or replaced via a forced password-reset email flow.
5. **Safe SMTP Verification**:
   During Phase 7 and QA Judge testing, outbound form emails default to a local SMTP capture sink (`SMTP_CAPTURE_MODE=local`, e.g., Mailpit or local capture log) so real business recipients and customers never receive test spam.

## Reporting a Vulnerability

If you discover a security vulnerability in WPReplica's scripts, parsers, or agent workflows:

1. **Do not** open a public GitHub Issue containing exploit details or live credentials.
2. Use GitHub's **Private Vulnerability Reporting** ("Security" tab -> "Report a vulnerability") on this repository, or contact the repository maintainer directly.
3. Include reproduction steps, affected file(s), and impact assessment. We aim to acknowledge reports within 48 hours.
