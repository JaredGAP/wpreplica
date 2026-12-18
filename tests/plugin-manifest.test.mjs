import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { classifyWordPressPlugins, isWpGeneratedThumbnail, parseThemeStyleHeader } from '../scripts/ftp-inspector.mjs';

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

const ALLOWED_PLUGIN_JSON_KEYS = new Set([
  'name',
  'displayName',
  'version',
  'description',
  'logo',
  'suggestedPrompts',
  'author',
  'homepage',
  'repository',
  'disabled'
]);

test('plugin.json strictly adheres to Antigravity schema and logo exists', () => {
  const manifestPath = path.join(REPO_ROOT, 'plugin.json');
  const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));

  assert.equal(manifest.name, 'wpreplica');
  assert.ok(manifest.description.length > 20);
  assert.ok(Array.isArray(manifest.suggestedPrompts) && manifest.suggestedPrompts.length <= 3);

  for (const key of Object.keys(manifest)) {
    assert.ok(ALLOWED_PLUGIN_JSON_KEYS.has(key), `Disallowed top-level key in plugin.json: ${key}`);
  }

  assert.ok(manifest.logo && !manifest.logo.startsWith('http'), 'plugin.json logo must be a relative path');
  assert.ok(fs.existsSync(path.join(REPO_ROOT, manifest.logo)), `Missing logo file: ${manifest.logo}`);
});

test('all 5 agents exist with valid frontmatter and Judge lacks code-editing tools', () => {
  const expectedAgents = [
    'wpreplica-orchestrator.md',
    'wpreplica-inspector.md',
    'wpreplica-backend.md',
    'wpreplica-frontend.md',
    'wpreplica-judge.md'
  ];

  for (const file of expectedAgents) {
    const content = fs.readFileSync(path.join(REPO_ROOT, 'agents', file), 'utf8');
    assert.ok(content.startsWith('---\n') || content.startsWith('---\r\n'), `${file} must start with YAML frontmatter`);
    assert.match(content, /^name:\s+wpreplica-/m);
    assert.match(content, /^description:/m);
    assert.match(content, /^mainAgent:\s+true/m);
    assert.match(content, /^subagent:\s+true/m);
  }

  // Enforce separation of powers: Judge must NOT have replace_file_content tools
  const judgeMd = fs.readFileSync(path.join(REPO_ROOT, 'agents', 'wpreplica-judge.md'), 'utf8');
  assert.equal(judgeMd.includes('replace_file_content'), false, 'wpreplica-judge must not have replace_file_content');
  assert.equal(judgeMd.includes('multi_replace_file_content'), false, 'wpreplica-judge must not have multi_replace_file_content');
});

test('all 7 skills exist with required frontmatter and rules/AGENTS.md is plain markdown under 24KB', () => {
  const expectedSkills = [
    'wpreplica',
    'wp-ftp-forensics',
    'wp-data-etl',
    'wp-forms-smtp',
    'wp-woocommerce-admin',
    'wp-frontend-motion',
    'wp-parity-judge'
  ];

  for (const slug of expectedSkills) {
    const skillPath = path.join(REPO_ROOT, 'skills', slug, 'SKILL.md');
    assert.ok(fs.existsSync(skillPath), `Missing skill: ${skillPath}`);
    const md = fs.readFileSync(skillPath, 'utf8');
    assert.match(md, /^---\r?\nname:\s+/);
    assert.match(md, /^description:/m);
  }

  const rulesPath = path.join(REPO_ROOT, 'rules', 'AGENTS.md');
  const rulesBytes = fs.statSync(rulesPath).size;
  const rulesContent = fs.readFileSync(rulesPath, 'utf8');
  assert.ok(rulesBytes < 24_000, 'rules/AGENTS.md must stay under 24KB');
  assert.equal(rulesContent.startsWith('---'), false, 'Plugin rules/AGENTS.md must be plain markdown without frontmatter');
});

test('ftp-inspector.mjs enforces read-only surface (zero remote write/delete calls) and classifies WP plugins', () => {
  const ftpSrc = fs.readFileSync(path.join(REPO_ROOT, 'scripts', 'ftp-inspector.mjs'), 'utf8');
  const forbiddenRemoteOps = ['uploadFrom', 'fastPut', 'removeDir', 'client.remove(', 'sftp.delete(', 'sftp.put(', 'sftp.rmdir(', 'client.rename('];
  for (const op of forbiddenRemoteOps) {
    assert.equal(ftpSrc.includes(op), false, `Forbidden remote mutation primitive found in ftp-inspector.mjs: ${op}`);
  }

  assert.equal(isWpGeneratedThumbnail('2025/01/shoe-300x200.webp'), true);
  assert.equal(isWpGeneratedThumbnail('2025/01/shoe.webp'), false);

  const classified = classifyWordPressPlugins(['woocommerce', 'elementor', 'contact-form-7', 'wp-mail-smtp', 'wordpress-seo']);
  assert.equal(classified.hasWooCommerce, true);
  assert.equal(classified.hasFormPlugin, true);
  assert.equal(classified.hasSmtpPlugin, true);

  const header = parseThemeStyleHeader('/*\nTheme Name: Astra Child\nTemplate: astra\nVersion: 1.2.0\n*/', 'astra-child');
  assert.equal(header.name, 'Astra Child');
  assert.equal(header.template, 'astra');
});
