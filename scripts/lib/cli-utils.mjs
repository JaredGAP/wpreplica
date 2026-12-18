/**
 * Shared CLI utilities for all WPReplica Node.js ESM entrypoints.
 * Fixes bin symlink resolution on POSIX, drive-letter casing on Windows,
 * strict argument parsing (prevents flag-swallowing), and optional Playwright loading.
 */

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export function isMainEntrypoint(importMetaUrl, argv1 = process.argv[1]) {
  if (!argv1) return false;
  try {
    const resolvedSelf = fs.realpathSync(fileURLToPath(importMetaUrl));
    const resolvedArgv = fs.realpathSync(path.resolve(argv1));
    if (process.platform === 'win32') {
      return resolvedSelf.toLowerCase() === resolvedArgv.toLowerCase();
    }
    return resolvedSelf === resolvedArgv;
  } catch {
    return false;
  }
}

export function requireFlagValue(argv, index, flagName) {
  const next = argv[index + 1];
  if (next === undefined || next === '' || (next.startsWith('-') && next !== '-')) {
    throw new Error(`Missing value for flag ${flagName}`);
  }
  return next;
}

export async function loadPlaywright() {
  try {
    return await import('playwright');
  } catch (err) {
    throw new Error(
      'Playwright is required for live browser telemetry and QA Judge parity runs.\n' +
      'Install it once with:\n' +
      '  npm install playwright && npx playwright install chromium\n' +
      `(Original error: ${err.message})`
    );
  }
}
