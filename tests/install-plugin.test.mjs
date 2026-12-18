import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseInstallArgs, resolveInstallPlan, executeInstallPlan, upsertDelimitedBlock } from '../scripts/install-plugin.mjs';

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

test('parseInstallArgs prevents flag-swallowing and rejects unsupported --global scope', () => {
  assert.throws(() => parseInstallArgs(['node', 'install.mjs', '--workspace', '--dry-run']), /Missing value for flag --workspace/);
  assert.throws(() => parseInstallArgs(['node', 'install.mjs', '--target']), /Missing value for flag --target/);
  assert.throws(
    () => resolveInstallPlan({ target: 'cursor', scope: 'global', repoRoot: REPO_ROOT }),
    /--global is only supported for targets/
  );
});

test('universal installer uses native per-harness directories, updates delimited blocks in-place, and blocks self-install', () => {
  const tmpBase = fs.mkdtempSync(path.join(os.tmpdir(), 'wpreplica-install-'));
  try {
    const checks = [
      { target: 'universal', expectFiles: ['AGENTS.md', path.join('.agents', 'agents', 'wpreplica-judge.md')] },
      { target: 'claude', expectFiles: ['CLAUDE.md', path.join('.claude', 'agents', 'wpreplica-judge.md')] },
      { target: 'cursor', expectFiles: [path.join('.cursor', 'rules', 'wpreplica.mdc'), path.join('.cursor', 'agents', 'wpreplica-judge.md')] },
      { target: 'gemini', expectFiles: ['GEMINI.md', path.join('.gemini', 'agents', 'wpreplica-judge.md'), path.join('.gemini', 'skills', 'wpreplica', 'SKILL.md')] },
      { target: 'windsurf', expectFiles: [path.join('.windsurf', 'rules', 'wpreplica.md')] },
      { target: 'copilot', expectFiles: [path.join('.github', 'copilot-instructions.md')] },
      { target: 'antigravity', expectFiles: [path.join('.agents', 'plugins', 'wpreplica', 'plugin.json'), path.join('.agents', 'plugins', 'wpreplica', 'CONTRIBUTING.md')] }
    ];

    for (const { target, expectFiles } of checks) {
      const ws = path.join(tmpBase, target);
      fs.mkdirSync(ws, { recursive: true });
      const plan = resolveInstallPlan({ target, scope: 'workspace', workspace: ws, repoRoot: REPO_ROOT });
      executeInstallPlan(plan);
      for (const f of expectFiles) {
        assert.ok(fs.existsSync(path.join(ws, f)), `Expected ${f} for target=${target}`);
      }
    }

    // Windsurf rule includes always_on frontmatter; Claude Judge includes disallowedTools: Edit
    const windsurfRule = fs.readFileSync(path.join(tmpBase, 'windsurf', '.windsurf', 'rules', 'wpreplica.md'), 'utf8');
    assert.match(windsurfRule, /^---\ntrigger: always_on\n---/);
    const claudeJudge = fs.readFileSync(path.join(tmpBase, 'claude', '.claude', 'agents', 'wpreplica-judge.md'), 'utf8');
    assert.match(claudeJudge, /disallowedTools: Edit/);

    // upsertDelimitedBlock updates stale content in-place while preserving surrounding user notes
    const pointerFile = path.join(tmpBase, 'custom-agents.md');
    fs.writeFileSync(pointerFile, '# My Project\n\n<!-- wpreplica:start -->\nOLD\n<!-- wpreplica:end -->\n\nFooter note\n', 'utf8');
    assert.equal(upsertDelimitedBlock(pointerFile, 'NEW_RULES'), 'updated');
    const updated = fs.readFileSync(pointerFile, 'utf8');
    assert.ok(updated.includes('# My Project') && updated.includes('NEW_RULES') && updated.includes('Footer note') && !updated.includes('OLD'));

    // Blocks installing directly onto OR inside the source repository (including antigravity workspace self-nesting!)
    const selfPlan = resolveInstallPlan({ target: 'universal', scope: 'workspace', workspace: REPO_ROOT, repoRoot: REPO_ROOT });
    assert.throws(() => executeInstallPlan(selfPlan), /Refusing to install WPReplica inside its own source repository/);
    const nestedSelf = resolveInstallPlan({ target: 'antigravity', scope: 'workspace', workspace: REPO_ROOT, repoRoot: REPO_ROOT });
    assert.throws(() => executeInstallPlan(nestedSelf), /Refusing to install WPReplica inside its own source repository/);
  } finally {
    fs.rmSync(tmpBase, { recursive: true, force: true });
  }
});
