#!/usr/bin/env node
/**
 * Cross-platform installer for WPReplica into Antigravity.
 * Copies the clean plugin bundle (excluding node_modules, .git, .wpreplica)
 * into `~/.gemini/config/plugins/wpreplica` (global) or `<workspace>/.agents/plugins/wpreplica`.
 */

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const PLUGIN_ITEMS = [
  'plugin.json',
  'package.json',
  'README.md',
  'LICENSE',
  'SECURITY.md',
  'assets',
  'rules',
  'agents',
  'skills',
  'scripts'
];

function parseArgs(argv) {
  const args = { scope: 'global', target: null, dryRun: false };
  for (let i = 2; i < argv.length; i += 1) {
    const a = argv[i];
    if (a === '--workspace') {
      args.scope = 'workspace';
      args.target = argv[++i];
    } else if (a === '--global') {
      args.scope = 'global';
    } else if (a === '--dry-run') {
      args.dryRun = true;
    } else if (a === '--help' || a === '-h') {
      args.help = true;
    }
  }
  return args;
}

export function resolveInstallDir({ scope = 'global', target = null } = {}) {
  if (scope === 'workspace') {
    const base = target ? path.resolve(target) : process.cwd();
    return path.join(base, '.agents', 'plugins', 'wpreplica');
  }
  return path.join(os.homedir(), '.gemini', 'config', 'plugins', 'wpreplica');
}

function main() {
  const args = parseArgs(process.argv);
  if (args.help) {
    console.log([
      'WPReplica Plugin Installer for Antigravity',
      '',
      'Usage:',
      '  node scripts/install-plugin.mjs --global',
      '  node scripts/install-plugin.mjs --workspace /path/to/your/project',
      '  node scripts/install-plugin.mjs --dry-run'
    ].join('\n'));
    process.exit(0);
  }

  const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
  const destDir = resolveInstallDir(args);

  if (args.dryRun) {
    console.log(`[dry-run] Would install WPReplica from ${repoRoot} -> ${destDir}`);
    console.log(`[dry-run] Items: ${PLUGIN_ITEMS.join(', ')}`);
    return;
  }

  fs.mkdirSync(destDir, { recursive: true });
  for (const item of PLUGIN_ITEMS) {
    const src = path.join(repoRoot, item);
    if (!fs.existsSync(src)) continue;
    const dst = path.join(destDir, item);
    fs.cpSync(src, dst, { recursive: true, force: true });
  }

  console.log(`WPReplica installed successfully to:\n  ${destDir}`);
  console.log('\nNext step: install CLI dependencies inside the plugin folder if not already present:');
  console.log(`  cd "${destDir}" && npm install`);
}

if (import.meta.url === pathToFileURL(process.argv[1] || '').href) {
  main();
}
