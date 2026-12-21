/**
 * Shared CLI utilities for all WPReplica Node.js ESM entrypoints.
 * Handles POSIX symlinks, Windows 8.3 short paths & drive-letter casing,
 * strict argument parsing (accepting negative numbers & dash-prefixed values
 * while blocking accidental flag-swallowing), and optional Playwright loading.
 */

import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const VIEWPORTS = Object.freeze([
  Object.freeze({ name: 'desktop', width: 1440, height: 900 }),
  Object.freeze({ name: 'tablet', width: 768, height: 1024 }),
  Object.freeze({ name: 'mobile', width: 390, height: 844 })
]);

export const DEFAULT_OVERLAY_SELECTORS = Object.freeze([
  '.cky-consent-container',
  '.cky-overlay',
  '.cmplz-cookiebanner',
  '#CybotCookiebotDialog',
  '#CybotCookiebotDialogBodyUnderlay',
  '#loftloader-wrapper',
  '#cookie-notice',
  '.cookie-notice-container',
  '.cli-bar-container',
  '#cookie-law-info-bar',
  '#moove_gdpr_cookie_info_bar',
  '.cc-window',
  '.borlabs-cookie',
  '.mk-body-loader-overlay',
  '.mk-page-preloader',
  '.wp-preloader',
  '.preloader'
]);

export function slugifyRoute(route) {
  if (route === '/' || !route) return 'home';
  const base = route.replace(/^\/+|\/+$/g, '').replace(/[^a-z0-9]+/gi, '-').toLowerCase() || 'route';
  const hash = crypto.createHash('sha1').update(route).digest('hex').slice(0, 6);
  return `${base}-${hash}`;
}

function realpathSafe(targetPath) {
  if (typeof fs.realpathSync.native === 'function') {
    return fs.realpathSync.native(targetPath);
  }
  return fs.realpathSync(targetPath);
}

export function isMainEntrypoint(importMetaUrl, argv1 = process.argv[1]) {
  if (!argv1) return false;
  try {
    const resolvedSelf = realpathSafe(fileURLToPath(importMetaUrl));
    const resolvedArgv = realpathSafe(path.resolve(argv1));
    if (process.platform === 'win32') {
      return resolvedSelf.toLowerCase() === resolvedArgv.toLowerCase();
    }
    return resolvedSelf === resolvedArgv;
  } catch {
    return false;
  }
}

/**
 * Reads a flag's required value while allowing negative numeric literals (`-5`)
 * and single `-`, while rejecting missing values or a subsequent `--flag` / short flag.
 */
export function requireFlagValue(argv, index, flagName, { allowDashValue = false } = {}) {
  const next = argv[index + 1];
  if (next === undefined || next === '') {
    throw new Error(`Missing value for flag ${flagName}`);
  }
  if (!allowDashValue) {
    const isNegativeNumber = /^-\d+(?:\.\d+)?$/.test(next);
    const looksLikeFlag = /^--[A-Za-z]/.test(next) || /^-[A-Za-z]$/.test(next);
    if (looksLikeFlag && !isNegativeNumber) {
      throw new Error(`Missing value for flag ${flagName}`);
    }
  }
  return next;
}

export function parseStrictInt(raw, flagName, { min = Number.MIN_SAFE_INTEGER, max = Number.MAX_SAFE_INTEGER } = {}) {
  if (typeof raw !== 'string' || !/^-?\d+$/.test(raw.trim())) {
    throw new Error(`${flagName} must be an integer, got "${raw}"`);
  }
  const num = Number.parseInt(raw.trim(), 10);
  if (!Number.isSafeInteger(num) || num < min || num > max) {
    throw new Error(`${flagName} must be between ${min} and ${max}, got "${raw}"`);
  }
  return num;
}

export function normalizeRouteList(rawRoutes) {
  const list = Array.isArray(rawRoutes) ? rawRoutes : (rawRoutes?.routes || []);
  const unique = new Set();
  for (const entry of list) {
    let raw = null;
    if (typeof entry === 'string') raw = entry;
    else if (entry && typeof entry === 'object') raw = entry.route || entry.path || entry.url || null;
    if (typeof raw !== 'string') continue;
    let routePath = raw.trim();
    if (!routePath) continue;
    if (/^https?:\/\//i.test(routePath)) {
      try {
        const u = new URL(routePath);
        routePath = `${u.pathname}${u.search}`;
      } catch {
        continue;
      }
    }
    if (!routePath.startsWith('/')) routePath = `/${routePath}`;
    unique.add(routePath);
  }
  return [...unique];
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
