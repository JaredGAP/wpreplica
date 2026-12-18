import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseInstallArgs, resolveInstallPlan, executeInstallPlan } from '../scripts/install-plugin.mjs';

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

test('parseInstallArgs prevents flag-swallowing (e.g. --workspace --dry-run)', () => {
  assert.throws(() => parseInstallArgs(['node', 'install.mjs', '--workspace', '--dry-run']), /Missing value for flag --workspace/);
  assert.throws(() => parseInstallArgs(['node', 'install.mjs', '--target']), /Missing value for flag --target/);
});

test('universal installer supports Claude Code, Cursor, Codex/Universal, Gemini CLI, Windsurf, Copilot, and Antigravity', () => {
  const tmpBase = fs.mkdtempSync(path.join(os.tmpdir(), 'wpreplica-install-'));
  try {
    const checks = [
      { target: 'universal', expectFile: 'AGENTS.md' },
      { target: 'claude', expectFile: 'CLAUDE.md' },
      { target: 'cursor', expectFile: path.join('.cursor', 'rules', 'wpreplica.mdc') },
      { target: 'gemini', expectFile: 'GEMINI.md' },
      { target: 'windsurf', expectFile: path.join('.windsurf', 'rules', 'wpreplica.md') },
      { target: 'copilot', expectFile: path.join('.github', 'copilot-instructions.md') },
      { target: 'antigravity', expectFile: path.join('.agents', 'plugins', 'wpreplica', 'plugin.json') }
    ];

    for (const { target, expectFile } of checks) {
      const ws = path.join(tmpBase, target);
      fs.mkdirSync(ws, { recursive: true });
      const plan = resolveInstallPlan({ target, scope: 'workspace', workspace: ws, repoRoot: REPO_ROOT });
      executeInstallPlan(plan);
      assert.ok(fs.existsSync(path.join(ws, expectFile)), `Expected ${expectFile} for target=${target}`);
    }

    // Refuses self-copy onto source repository
    const selfPlan = resolveInstallPlan({ target: 'universal', scope: 'workspace', workspace: REPO_ROOT, repoRoot: REPO_ROOT });
    assert.throws(() => executeInstallPlan(selfPlan), /Refusing to install WPReplica onto its own source repository/);
  } finally {
    fs.rmSync(tmpBase, { recursive: true, force: true });
  }
});
