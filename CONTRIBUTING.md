# Contributing to WPReplica

Thank you for your interest in improving **WPReplica**! We welcome pull requests for new WordPress page-builder extractors, form/SMTP plugin adapters, WooCommerce extensions, target stack blueprints, harness adapters, and QA judge assertions.

## Repository Layout

- `AGENTS.md` & `rules/AGENTS.md` — Harness-agnostic operational guardrails (auto-discovered as `AGENTS.md` by Codex/OpenCode/Cursor, loaded via `gemini-extension.json` for Gemini CLI, loaded via `rules/AGENTS.md` for Antigravity, and upserted into `CLAUDE.md` / `.cursor/rules/` / `.windsurf/rules/` / `.github/copilot-instructions.md` by `wpreplica-install`).
- `.claude-plugin/plugin.json` — Claude Code plugin manifest.
- `gemini-extension.json` — Gemini CLI extension manifest.
- `plugin.json` — Antigravity plugin manifest (strict schema; no unknown top-level keys).
- `agents/` — Five specialized agent personas (Orchestrator, Inspector, Backend, Frontend, Judge).
- `skills/` — Seven open-standard Agent Skills (`SKILL.md` + `references/`) for progressive disclosure.
- `scripts/` — Deterministic Node.js ESM CLI toolkit (`wpreplica-ftp`, `wpreplica-wpconfig`, `wpreplica-sql`, `wpreplica-motion`, `wpreplica-judge`, `wpreplica-state`, `wpreplica-install`).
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
   - Keep all repository files, agent prompts, skills, code comments, and docs in **English** and **harness-agnostic** (never lock instructions to a single vendor IDE).
   - Never add write/delete FTP operations to `scripts/ftp-inspector.mjs`.
   - Pass all sensitive parsed outputs through `scripts/lib/secret-scrubber.mjs`.
   - Keep each `SKILL.md` concise; place bulky matrices and specs in `references/`.
4. Run the full test suite before opening a PR:
   ```bash
   npm test
   ```
5. Open a Pull Request describing the motivation, changes, and test coverage.
