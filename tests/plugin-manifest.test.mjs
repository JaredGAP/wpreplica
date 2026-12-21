import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

const ALLOWED_PLUGIN_JSON_KEYS = new Set([
  'name', 'displayName', 'version', 'description', 'logo',
  'suggestedPrompts', 'author', 'homepage', 'repository', 'disabled'
]);

test('all multi-harness manifests (plugin.json, .claude-plugin, gemini-extension, package.json bins, AGENTS.md) are valid and synced', () => {
  // 1. Antigravity plugin.json (strict schema + value types — wrong repository type breaks loading!)
  const manifest = JSON.parse(fs.readFileSync(path.join(REPO_ROOT, 'plugin.json'), 'utf8'));
  assert.equal(manifest.name, 'wpreplica');
  assert.equal(typeof manifest.repository, 'string', 'Antigravity plugin.json repository MUST be a plain URL string');
  assert.ok(manifest.repository.startsWith('https://'));
  assert.ok(Array.isArray(manifest.suggestedPrompts) && manifest.suggestedPrompts.length <= 3);
  for (const key of Object.keys(manifest)) {
    assert.ok(ALLOWED_PLUGIN_JSON_KEYS.has(key), `Disallowed key in plugin.json: ${key}`);
  }
  assert.ok(fs.existsSync(path.join(REPO_ROOT, manifest.logo)), `Missing logo: ${manifest.logo}`);

  // 2. Claude Code .claude-plugin/plugin.json
  const claudeManifest = JSON.parse(fs.readFileSync(path.join(REPO_ROOT, '.claude-plugin', 'plugin.json'), 'utf8'));
  assert.equal(claudeManifest.name, 'wpreplica');
  assert.equal(claudeManifest.license, 'MIT');

  // 3. Gemini CLI gemini-extension.json
  const geminiExt = JSON.parse(fs.readFileSync(path.join(REPO_ROOT, 'gemini-extension.json'), 'utf8'));
  assert.equal(geminiExt.name, 'wpreplica');
  assert.ok(fs.existsSync(path.join(REPO_ROOT, geminiExt.contextFileName)));

  // 4. package.json bin entries all exist and all manifests share identical version
  const pkg = JSON.parse(fs.readFileSync(path.join(REPO_ROOT, 'package.json'), 'utf8'));
  assert.equal(manifest.version, pkg.version, 'plugin.json version must match package.json');
  assert.equal(claudeManifest.version, pkg.version, '.claude-plugin/plugin.json version must match package.json');
  assert.equal(geminiExt.version, pkg.version, 'gemini-extension.json version must match package.json');
  for (const [binName, relPath] of Object.entries(pkg.bin)) {
    assert.ok(fs.existsSync(path.join(REPO_ROOT, relPath)), `Missing bin target for ${binName}: ${relPath}`);
  }

  // 5. Root AGENTS.md and rules/AGENTS.md exist, are synced, plain markdown, under 24KB
  const rootAgents = fs.readFileSync(path.join(REPO_ROOT, 'AGENTS.md'), 'utf8');
  const rulesAgents = fs.readFileSync(path.join(REPO_ROOT, 'rules', 'AGENTS.md'), 'utf8');
  assert.equal(rootAgents, rulesAgents, 'AGENTS.md and rules/AGENTS.md must stay in sync');
  assert.equal(rulesAgents.startsWith('---'), false);
  assert.ok(Buffer.byteLength(rulesAgents, 'utf8') < 24_000);
});

test('all 5 agents and 7 skills have valid frontmatter and zero Antigravity-only prose lock-in', () => {
  const expectedAgents = [
    'wpreplica-orchestrator.md',
    'wpreplica-inspector.md',
    'wpreplica-backend.md',
    'wpreplica-frontend.md',
    'wpreplica-judge.md'
  ];

  for (const file of expectedAgents) {
    const content = fs.readFileSync(path.join(REPO_ROOT, 'agents', file), 'utf8');
    assert.match(content, /^---\r?\nname:\s+wpreplica-/);
    assert.match(content, /^description:/m);
    const fmMatch = content.match(/^---([\s\S]*?)---/);
    const frontmatter = fmMatch ? fmMatch[1] : '';
    // Root agents/*.md must NOT contain Antigravity-only frontmatter that breaks Claude Code / Gemini CLI
    assert.equal(/\btools:/m.test(frontmatter), false, `${file} frontmatter must omit Antigravity-only tools: list for cross-harness compatibility`);
    assert.equal(/\bmainAgent:/m.test(frontmatter), false, `${file} frontmatter must omit Antigravity-only mainAgent:`);
    assert.equal(/\bcommandExecutionPolicy:/m.test(frontmatter), false, `${file} frontmatter must omit Antigravity-only commandExecutionPolicy:`);

    const body = content.replace(/^---[\s\S]*?---/, '');
    assert.equal(body.includes('Model: "flash"'), false, `${file} prose must not hardcode Model: "flash"`);
    assert.equal(body.includes('staged under the artifact references'), false, `${file} prose must stay harness-agnostic`);
  }

  const expectedSkills = [
    'wpreplica', 'wp-ftp-forensics', 'wp-data-etl',
    'wp-forms-smtp', 'wp-woocommerce-admin', 'wp-frontend-motion', 'wp-parity-judge'
  ];
  for (const slug of expectedSkills) {
    const md = fs.readFileSync(path.join(REPO_ROOT, 'skills', slug, 'SKILL.md'), 'utf8');
    assert.match(md, /^---\r?\nname:\s+/);
    assert.match(md, /^description:/m);
  }
});
