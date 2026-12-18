# Contributing to WPReplica

Thank you for your interest in improving **WPReplica**! We welcome pull requests for new WordPress page-builder extractors, form/SMTP plugin adapters, WooCommerce extensions, target stack blueprints, and QA judge assertions.

## Repository Layout

- `plugin.json` — Official Antigravity plugin manifest (strict schema; no unknown top-level keys).
- `rules/AGENTS.md` — Always-on operational guardrails loaded while the plugin is enabled.
- `agents/` — Specialized agent personas (Orchestrator, Inspector, Backend, Frontend, Judge).
- `skills/` — Modular progressive-disclosure runbooks and deep technical references.
- `scripts/` — Deterministic Node.js ESM CLI helpers (zero raw dump flooding into LLM context).
- `tests/` — Automated Node.js test suite (`node --test`).

## Development Workflow

1. Fork the repository and create a feature branch:
   ```bash
   git checkout -b feat/your-feature
   ```
2. Install dependencies:
   ```bash
   npm install
   ```
3. Make your changes following these standards:
   - Keep all repository files, agent prompts, skills, code comments, and docs in **English**.
   - Never add write/delete FTP operations to `scripts/ftp-inspector.mjs`.
   - Pass all sensitive parsed outputs through `scripts/lib/secret-scrubber.mjs`.
   - Keep each `SKILL.md` concise; place bulky matrices and specs in `references/`.
4. Run the full test suite before opening a PR:
   ```bash
   npm test
   ```
5. Open a Pull Request describing the motivation, changes, and test coverage.
