#!/usr/bin/env node
/**
 * Safe `wp-config.php` parser.
 * Extracts table prefix, DB host/name (with password REDACTED), multisite flags,
 * SMTP constants (WPMS_*), WooCommerce/cache flags, and custom defines into a
 * scrubbed JSON manifest so raw credentials never enter LLM context.
 */

import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { scrubSecrets } from './lib/secret-scrubber.mjs';

export function parseWpConfigContent(phpSource) {
  if (typeof phpSource !== 'string') {
    throw new TypeError('parseWpConfigContent expects a string');
  }

  // Strip block comments and single-line // or # comments (preserving URLs inside quotes)
  const stripped = stripPhpComments(phpSource);

  const constants = {};
  const defineRegex = /define\s*\(\s*['"]([^'"]+)['"]\s*,\s*([^)]+?)\s*\)\s*;/g;
  let match;
  while ((match = defineRegex.exec(stripped)) !== null) {
    const [, name, rawVal] = match;
    constants[name] = parsePhpScalar(rawVal.trim());
  }

  let tablePrefix = 'wp_';
  const prefixMatch = stripped.match(/\$table_prefix\s*=\s*['"]([^'"]+)['"]\s*;/);
  if (prefixMatch) {
    tablePrefix = prefixMatch[1];
  }

  const dbHost = String(constants.DB_HOST ?? '');
  const isLocalhostDb = /^(localhost|127\.0\.0\.1|::1)(:\d+)?(\/.*)?$/i.test(dbHost) || dbHost.includes('.sock');

  const smtpConstants = {};
  for (const [k, v] of Object.entries(constants)) {
    if (/^(WPMS_|SMTP_|FLUENTMAIL_|POSTMAN_)/i.test(k)) {
      smtpConstants[k] = v;
    }
  }

  const rawSummary = {
    tablePrefix,
    database: {
      name: constants.DB_NAME ?? null,
      host: dbHost || null,
      charset: constants.DB_CHARSET ?? 'utf8mb4',
      collate: constants.DB_COLLATE ?? '',
      userPresent: Boolean(constants.DB_USER),
      passwordPresent: Boolean(constants.DB_PASSWORD),
      isLocalhostOnly: isLocalhostDb
    },
    multisite: {
      enabled: Boolean(constants.MULTISITE),
      subdomainInstall: Boolean(constants.SUBDOMAIN_INSTALL),
      domainCurrentSite: constants.DOMAIN_CURRENT_SITE ?? null,
      pathCurrentSite: constants.PATH_CURRENT_SITE ?? null
    },
    urls: {
      wpHome: constants.WP_HOME ?? null,
      wpSiteUrl: constants.WP_SITEURL ?? null,
      wpContentUrl: constants.WP_CONTENT_URL ?? null
    },
    flags: {
      wpDebug: Boolean(constants.WP_DEBUG),
      wpCache: Boolean(constants.WP_CACHE),
      forceSslAdmin: Boolean(constants.FORCE_SSL_ADMIN),
      disallowFileEdit: Boolean(constants.DISALLOW_FILE_EDIT)
    },
    smtpConstants,
    constantsCount: Object.keys(constants).length,
    constants
  };

  return scrubSecrets(rawSummary);
}

function stripPhpComments(code) {
  let out = '';
  let i = 0;
  let inSingle = false;
  let inDouble = false;

  while (i < code.length) {
    const ch = code[i];
    const next = code[i + 1];

    if (!inSingle && !inDouble) {
      if (ch === '/' && next === '*') {
        const end = code.indexOf('*/', i + 2);
        i = end === -1 ? code.length : end + 2;
        continue;
      }
      if ((ch === '/' && next === '/') || ch === '#') {
        const nl = code.indexOf('\n', i);
        i = nl === -1 ? code.length : nl;
        continue;
      }
      if (ch === "'") inSingle = true;
      else if (ch === '"') inDouble = true;
      out += ch;
      i += 1;
    } else {
      if (ch === '\\' && i + 1 < code.length) {
        out += ch + next;
        i += 2;
        continue;
      }
      if (inSingle && ch === "'") inSingle = false;
      if (inDouble && ch === '"') inDouble = false;
      out += ch;
      i += 1;
    }
  }
  return out;
}

function parsePhpScalar(expr) {
  if (/^true$/i.test(expr)) return true;
  if (/^false$/i.test(expr)) return false;
  if (/^null$/i.test(expr)) return null;
  if (/^-?\d+$/.test(expr)) return Number.parseInt(expr, 10);
  if (/^-?\d+\.\d+$/.test(expr)) return Number.parseFloat(expr);
  if ((expr.startsWith("'") && expr.endsWith("'")) || (expr.startsWith('"') && expr.endsWith('"'))) {
    return expr.slice(1, -1).replace(/\\(['"\\])/g, '$1');
  }
  return expr;
}

function parseArgs(argv) {
  const args = {};
  for (let i = 2; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--input' || arg === '-i') args.input = argv[++i];
    else if (arg === '--out' || arg === '-o') args.out = argv[++i];
    else if (arg === '--help' || arg === '-h') args.help = true;
  }
  return args;
}

async function main() {
  const args = parseArgs(process.argv);
  if (args.help || !args.input) {
    console.log('Usage: node scripts/wp-config-parser.mjs --input <wp-config.php> [--out <sanitized.json>]');
    process.exit(args.help ? 0 : 1);
  }
  const source = fs.readFileSync(args.input, 'utf8');
  const parsed = parseWpConfigContent(source);
  const json = `${JSON.stringify(parsed, null, 2)}\n`;
  if (args.out) {
    fs.mkdirSync(path.dirname(args.out), { recursive: true });
    fs.writeFileSync(args.out, json, 'utf8');
    console.log(`Sanitized wp-config written to ${args.out} (tablePrefix=${parsed.tablePrefix}, isLocalhostOnly=${parsed.database.isLocalhostOnly})`);
  } else {
    process.stdout.write(json);
  }
}

if (import.meta.url === pathToFileURL(process.argv[1] || '').href) {
  main().catch((err) => {
    console.error(`Error: ${err.message}`);
    process.exit(1);
  });
}
