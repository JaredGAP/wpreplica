import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  resolveSafeLocalPath,
  validateProtocol,
  joinRemote,
  isWpGeneratedThumbnail,
  classifyWordPressPlugins,
  parseThemeStyleHeader,
  extractPhpTemplateAssetRefs,
  loadEnvFile
} from '../scripts/ftp-inspector.mjs';

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

test('resolveSafeLocalPath blocks path traversal, drive prefixes, control chars, and trailing dots/spaces', () => {
  const base = path.join(os.tmpdir(), 'wpreplica-safe-base');
  assert.equal(resolveSafeLocalPath(base, 'hero.webp'), path.resolve(base, 'hero.webp'));

  const malicious = [
    '../evil.txt',
    '..\\evil.txt',
    'sub/file.txt',
    'sub\\file.txt',
    'C:evil.txt',
    'D:..\\evil.cmd',
    'CON',
    'CON.jpg',
    'NUL.webp',
    'COM1.png',
    'LPT9',
    'photo:evil.exe',
    'bad*name.jpg',
    'hero\u202Egpj.exe',
    '..',
    '.',
    'file ',
    'file.',
    'bad\x00name.png'
  ];
  for (const name of malicious) {
    assert.throws(() => resolveSafeLocalPath(base, name), `Expected rejection for ${JSON.stringify(name)}`);
  }
});

test('validateProtocol enforces strict allowlist and refuses silent plaintext FTP downgrade', () => {
  assert.equal(validateProtocol('sftp'), 'sftp');
  assert.equal(validateProtocol('FTPS'), 'ftps');
  assert.equal(validateProtocol('ftps-implicit'), 'ftps-implicit');
  assert.equal(validateProtocol('ftp'), 'ftp');

  for (const typo of ['stfp', 'ssh', 'ftpes', 'http', 'sftp2']) {
    assert.throws(() => validateProtocol(typo), /Unsupported WP_PROTOCOL/);
  }
});

test('joinRemote preserves relative WP_REMOTE_ROOT vs absolute paths cleanly', () => {
  assert.equal(joinRemote('/public_html', 'wp-content/themes', 'astra'), '/public_html/wp-content/themes/astra');
  assert.equal(joinRemote('public_html', 'wp-content/themes', 'astra'), 'public_html/wp-content/themes/astra');
  assert.equal(joinRemote('.', 'wp-config.php'), 'wp-config.php');
  assert.throws(() => joinRemote('/public_html', '../../etc/passwd'), /Remote path traversal/);
});

test('sibling-aware isWpGeneratedThumbnail preserves original images and rejects empty stems', () => {
  const siblingsWithOriginal = new Set(['hero.webp', 'hero-300x200.webp']);
  const siblingsWithoutOriginal = new Set(['hero-1920x1080.webp']);

  assert.equal(isWpGeneratedThumbnail('hero-300x200.webp', siblingsWithOriginal), true);
  assert.equal(isWpGeneratedThumbnail('hero-1920x1080.webp', siblingsWithoutOriginal), false);
  assert.equal(isWpGeneratedThumbnail('-300x200.jpg'), false);
});

test('ftp-inspector.mjs contains ZERO remote mutation primitives and detects theme-based builders', () => {
  const ftpSrc = fs.readFileSync(path.join(REPO_ROOT, 'scripts', 'ftp-inspector.mjs'), 'utf8');
  const forbidden = [
    'uploadFrom', 'fastPut', 'removeDir', 'removeEmptyDir', 'ensureDir',
    'clearWorkingDir', 'appendFrom', 'client.send(', 'client.remove(', 'client.rename(',
    'sftp.delete(', 'sftp.put(', 'sftp.rmdir(', 'sftp.mkdir(', 'sftp.chmod(', 'sftp.rename(', 'sftp.uploadDir('
  ];
  for (const op of forbidden) {
    assert.equal(ftpSrc.includes(op), false, `Forbidden remote mutation primitive found: ${op}`);
  }

  const classified = classifyWordPressPlugins(['woocommerce', 'woocommerce', 'wp-mail-smtp'], ['bricks']);
  assert.equal(classified.totalPlugins, 2); // deduplicated
  assert.ok(classified.detected.pageBuilders.includes('theme:bricks'));

  const header = parseThemeStyleHeader('/*\nTheme Name: Astra Child\nTemplate: astra\n*/', 'astra-child');
  assert.equal(header.template, 'astra');
});

test('loadEnvFile strips export prefix & inline comments and rejects missing required env file', () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'wpreplica-env-'));
  try {
    const envPath = path.join(tmpDir, '.env.local');
    fs.writeFileSync(envPath, 'export WP_PROTOCOL=sftp # secure\nWP_HOST="ftp.example.com" # prod\nWP_PASS="sec #1 \\"quoted\\"" # inline\n', 'utf8');
    const env = loadEnvFile(envPath, { required: true });
    assert.equal(env.WP_PROTOCOL, 'sftp');
    assert.equal(env.WP_HOST, 'ftp.example.com');
    assert.equal(env.WP_PASS, 'sec #1 "quoted"');
    assert.throws(() => loadEnvFile(path.join(tmpDir, 'missing.env'), { required: true }), /Env file not found/);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});


test('extractPhpTemplateAssetRefs detects cross-theme assets, uploads, and root media, and classifies ElementsKit & Yellow Pencil', () => {
  const php = `
    <video src="/hero-company.mp4" poster="https://site.test/wp-content/themes/betheme-child/assets/poster.jpg"></video>
    <img src="/wp-content/themes/legacy-theme/assets/timeline-fruit.png" />
    <a href="/catalog-2026.pdf">Download PDF</a>
    <img src="https://site.test/wp-content/uploads/2025/01/coop.webp" />
  `;
  const refs = extractPhpTemplateAssetRefs(php);
  assert.deepEqual(refs.themeAssets, [
    'wp-content/themes/betheme-child/assets/poster.jpg',
    'wp-content/themes/legacy-theme/assets/timeline-fruit.png'
  ]);
  assert.deepEqual(refs.uploadAssets, ['wp-content/uploads/2025/01/coop.webp']);
  assert.deepEqual(refs.rootMediaFiles, ['catalog-2026.pdf', 'hero-company.mp4']);

  const classified = classifyWordPressPlugins(['elementskit-lite', 'waspthemes-yellow-pencil', 'polylang'], ['betheme']);
  assert.ok(classified.detected.pageBuilders.includes('elementskit-lite'));
  assert.ok(classified.detected.pageBuilders.includes('waspthemes-yellow-pencil'));
  assert.ok(classified.detected.pageBuilders.includes('theme:betheme'));
  assert.ok(classified.detected.i18n.includes('polylang'));
});
