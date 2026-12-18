# Security Policy

## Core Security Guarantees in WPReplica

Cloning a live WordPress server involves sensitive credentials (FTP/SFTP accounts, MySQL passwords, `wp-config.php` salts, SMTP credentials, and payment gateway keys). WPReplica enforces strict defense-in-depth rules at both the prompt/rule layer and the deterministic script layer:

1. **Strictly Read-Only Remote Access**:
   `scripts/ftp-inspector.mjs` intentionally exposes **only read-only primitives** (`test`, `list`, `triage`, `read-file`, `sync-media`). Write, upload, rename, permission-change, and delete operations do not exist in the client wrapper.
2. **Secret Isolation**:
   All credentials must live exclusively in `.wpreplica/.env.local` (gitignored). `scripts/lib/secret-scrubber.mjs` automatically redacts passwords, keys, auth salts, and tokens before outputs reach logs, JSON manifests, or agent context.
3. **Safe User Password Migration**:
   WPReplica never stores plaintext passwords or weakens hashing algorithms. Migrated WordPress hashes (`phpass` `$P$B...` and WordPress 6.8+ `$wp$2y$...`) are either verified transparently and upgraded to Argon2id/bcrypt on first login or replaced via a forced password-reset email flow.
4. **Safe SMTP Verification**:
   During Phase 7 and QA Judge testing, outbound form emails default to a local SMTP capture sink (e.g., Mailpit or local mock transport) so real business recipients and customers never receive test spam.

## Reporting a Vulnerability

If you discover a security vulnerability in WPReplica's scripts, parsers, or agent workflows:

1. **Do not** open a public GitHub Issue containing exploit details or live credentials.
2. Use GitHub's **Private Vulnerability Reporting** ("Security" tab -> "Report a vulnerability") on this repository, or contact the repository maintainer directly.
3. Include reproduction steps, affected file(s), and impact assessment. We aim to acknowledge reports within 48 hours.
