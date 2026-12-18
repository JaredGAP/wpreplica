#!/usr/bin/env node
/**
 * Hardened, quote- & parenthesis-balanced `wp-config.php` parser.
 *
 * Properly handles:
 * - Passwords and WordPress salts containing `)` characters
 * - Nested PHP expressions (`getenv('DB_HOST')`, `dirname(__FILE__) . '/'`)
 * - Legacy 3-argument `define('KEY', 'value', true)`
 * - Multiline `define(...)`, single/double quotes, comments, and heredocs/nowdocs
 * - Last-wins `$table_prefix` assignment & IPv6/socket `isLocalhostOnly` detection
 * - Automatic secret redaction via `secret-scrubber.mjs` (including `DB_USER`)
 * - Optional `--sync-db-env <path>` to write DB credentials directly into gitignored
 *   `.wpreplica/.env.local` without ever printing them to stdout.
 */

import fs from 'node:fs';
import path from 'node:path';
import { isMainEntrypoint, requireFlagValue } from './lib/cli-utils.mjs';
import { scrubSecrets } from './lib/secret-scrubber.mjs';

function stripPhpCommentsAndPreserveStrings(code) {
  let out = '';
  let i = 0;
  const len = code.length;

  while (i < len) {
    const ch = code[i];
    const next = code[i + 1];

    // Heredoc / Nowdoc: <<<EOT or <<<'EOT' or <<<"EOT" (supports PHP 7.3+ flexible closing like `EOT);` or `EOT,`)
    if (ch === '<' && code.slice(i, i + 3) === '<<<') {
      const m = code.slice(i).match(/^<<<[ \t]*(['"]?)([A-Za-z_][A-Za-z0-9_]*)\1[ \t]*\r?\n/);
      if (m) {
        const tag = m[2];
        const bodyStart = i + m[0].length;
        const endRegex = new RegExp(`^[ \\t]*${tag}(?![A-Za-z0-9_])`, 'm');
        const rest = code.slice(bodyStart);
        const endMatch = endRegex.exec(rest);
        if (endMatch) {
          const bodyText = rest.slice(0, endMatch.index).replace(/\r?\n$/, '');
          out += JSON.stringify(bodyText);
          i = bodyStart + endMatch.index + endMatch[0].length;
        } else {
          out += '""';
          i = len;
        }
        continue;
      }
    }

    // Block comment /* ... */
    if (ch === '/' && next === '*') {
      const end = code.indexOf('*/', i + 2);
      out += ' ';
      i = end === -1 ? len : end + 2;
      continue;
    }

    // Single-line comment // or #
    if ((ch === '/' && next === '/') || ch === '#') {
      const nl = code.indexOf('\n', i);
      i = nl === -1 ? len : nl;
      continue;
    }

    // Single-quoted string literal
    if (ch === "'") {
      let j = i + 1;
      while (j < len) {
        if (code[j] === '\\' && j + 1 < len) {
          j += 2;
          continue;
        }
        if (code[j] === "'") {
          j += 1;
          break;
        }
        j += 1;
      }
      out += code.slice(i, j);
      i = j;
      continue;
    }

    // Double-quoted string literal
    if (ch === '"') {
      let j = i + 1;
      while (j < len) {
        if (code[j] === '\\' && j + 1 < len) {
          j += 2;
          continue;
        }
        if (code[j] === '"') {
          j += 1;
          break;
        }
        j += 1;
      }
      out += code.slice(i, j);
      i = j;
      continue;
    }

    out += ch;
    i += 1;
  }

  return out;
}

function unescapeDoubleQuotedPhp(raw) {
  return raw.replace(/\\(["\\$nrt]|x[0-9a-fA-F]{2})/g, (_, seq) => {
    if (seq === 'n') return '\n';
    if (seq === 'r') return '\r';
    if (seq === 't') return '\t';
    if (seq.startsWith('x')) return String.fromCharCode(Number.parseInt(seq.slice(1), 16));
    return seq;
  });
}

function parsePhpExpression(expr) {
  const trimmed = expr.trim();
  if (/^true$/i.test(trimmed)) return true;
  if (/^false$/i.test(trimmed)) return false;
  if (/^null$/i.test(trimmed)) return null;
  if (/^-?\d+$/.test(trimmed)) return Number.parseInt(trimmed, 10);
  if (/^-?\d+\.\d+$/.test(trimmed)) return Number.parseFloat(trimmed);

  // Exact single-quoted literal
  if (trimmed.startsWith("'") && trimmed.endsWith("'") && isSingleStringToken(trimmed, "'")) {
    return trimmed.slice(1, -1).replace(/\\(['\\])/g, '$1');
  }
  // Exact double-quoted literal
  if (trimmed.startsWith('"') && trimmed.endsWith('"') && isSingleStringToken(trimmed, '"')) {
    return unescapeDoubleQuotedPhp(trimmed.slice(1, -1));
  }
  // Simple PHP string literal concatenation (`'part1' . "part2"`)
  const concatParts = splitTopLevelDotConcat(trimmed);
  if (concatParts && concatParts.length > 1) {
    const resolved = [];
    let allStrings = true;
    for (const part of concatParts) {
      const p = part.trim();
      if (p.startsWith("'") && p.endsWith("'") && isSingleStringToken(p, "'")) {
        resolved.push(p.slice(1, -1).replace(/\\(['\\])/g, '$1'));
      } else if (p.startsWith('"') && p.endsWith('"') && isSingleStringToken(p, '"')) {
        resolved.push(unescapeDoubleQuotedPhp(p.slice(1, -1)));
      } else {
        allStrings = false;
        break;
      }
    }
    if (allStrings) return resolved.join('');
  }
  return trimmed;
}

function splitTopLevelDotConcat(expr) {
  const parts = [];
  let cur = '';
  let quote = null;
  let depth = 0;
  for (let i = 0; i < expr.length; i += 1) {
    const c = expr[i];
    if (quote) {
      cur += c;
      if (c === '\\' && i + 1 < expr.length) { cur += expr[i + 1]; i += 1; }
      else if (c === quote) quote = null;
      continue;
    }
    if (c === "'" || c === '"') { quote = c; cur += c; }
    else if (c === '(' || c === '[') { depth += 1; cur += c; }
    else if (c === ')' || c === ']') { depth = Math.max(0, depth - 1); cur += c; }
    else if (c === '.' && depth === 0) { parts.push(cur); cur = ''; }
    else { cur += c; }
  }
  if (parts.length === 0) return null;
  parts.push(cur);
  return parts;
}

function isSingleStringToken(str, quote) {
  let i = 1;
  while (i < str.length - 1) {
    if (str[i] === '\\') {
      i += 2;
      continue;
    }
    if (str[i] === quote) return false;
    i += 1;
  }
  return true;
}

function splitTopLevelArgs(argStr) {
  const args = [];
  let cur = '';
  let depth = 0;
  let quote = null;

  for (let i = 0; i < argStr.length; i += 1) {
    const ch = argStr[i];
    if (quote) {
      cur += ch;
      if (ch === '\\' && i + 1 < argStr.length) {
        cur += argStr[i + 1];
        i += 1;
      } else if (ch === quote) {
        quote = null;
      }
      continue;
    }

    if (ch === "'" || ch === '"') {
      quote = ch;
      cur += ch;
    } else if (ch === '(' || ch === '[' || ch === '{') {
      depth += 1;
      cur += ch;
    } else if (ch === ')' || ch === ']' || ch === '}') {
      depth = Math.max(0, depth - 1);
      cur += ch;
    } else if (ch === ',' && depth === 0) {
      args.push(cur.trim());
      cur = '';
    } else {
      cur += ch;
    }
  }
  if (cur.trim().length > 0) args.push(cur.trim());
  return args;
}

function extractDefines(code) {
  const constants = {};
  const len = code.length;
  let i = 0;

  while (i < len) {
    const ch = code[i];

    // Skip string literals outside define() calls
    if (ch === "'" || ch === '"') {
      const q = ch;
      i += 1;
      while (i < len) {
        if (code[i] === '\\') { i += 2; continue; }
        if (code[i] === q) { i += 1; break; }
        i += 1;
      }
      continue;
    }

    // Match word-bounded standalone `define(` (ignoring `$obj->define(` and `Foo::define(`)
    if (
      (ch === 'd' || ch === 'D') &&
      code.slice(i, i + 6).toLowerCase() === 'define' &&
      (i === 0 || !/[A-Za-z0-9_$]/.test(code[i - 1]))
    ) {
      let prevIdx = i - 1;
      while (prevIdx >= 0 && /\s/.test(code[prevIdx])) prevIdx -= 1;
      const prevTwo = prevIdx >= 1 ? code.slice(prevIdx - 1, prevIdx + 1) : '';
      if (prevTwo === '->' || prevTwo === '::') {
        i += 6;
        continue;
      }
      let j = i + 6;
      while (j < len && /\s/.test(code[j])) j += 1;
      if (code[j] === '(') {
        const argStart = j + 1;
        let depth = 1;
        let quote = null;
        let k = argStart;
        while (k < len && depth > 0) {
          const c = code[k];
          if (quote) {
            if (c === '\\') { k += 2; continue; }
            if (c === quote) quote = null;
          } else {
            if (c === "'" || c === '"') quote = c;
            else if (c === '(') depth += 1;
            else if (c === ')') depth -= 1;
          }
          k += 1;
        }
        if (depth === 0) {
          const rawArgs = code.slice(argStart, k - 1);
          const parts = splitTopLevelArgs(rawArgs);
          if (parts.length >= 2) {
            const key = parsePhpExpression(parts[0]);
            const val = parsePhpExpression(parts[1]);
            if (typeof key === 'string' && key.length > 0) {
              constants[key] = val;
            }
          }
          i = k;
          continue;
        }
      }
    }
    i += 1;
  }

  return constants;
}

function extractTablePrefix(code) {
  let prefix = 'wp_';
  const len = code.length;
  let i = 0;
  while (i < len) {
    const ch = code[i];
    // Skip string literals so `$table_prefix = '...'` inside notes/strings is ignored
    if (ch === "'" || ch === '"') {
      const q = ch;
      i += 1;
      while (i < len) {
        if (code[i] === '\\') { i += 2; continue; }
        if (code[i] === q) { i += 1; break; }
        i += 1;
      }
      continue;
    }
    if (ch === '$' && code.startsWith('$table_prefix', i)) {
      const rest = code.slice(i);
      const m = rest.match(/^\$table_prefix\s*=\s*(['"])([^'"]+)\1\s*;/);
      if (m) {
        prefix = m[2]; // last real assignment wins
        i += m[0].length;
        continue;
      }
    }
    i += 1;
  }
  return prefix;
}

export function isLocalhostDbHost(dbHost) {
  if (!dbHost || typeof dbHost !== 'string') return false;
  const trimmed = dbHost.trim();
  return (
    /^(localhost|127\.0\.0\.1|::1|\[::1\])(?::(?:\d+|\/.*))?$/i.test(trimmed) ||
    /\.sock(?:et)?$/i.test(trimmed)
  );
}

export function extractRawWpConfig(phpSource) {
  if (typeof phpSource !== 'string') {
    throw new TypeError('parseWpConfigContent expects a string');
  }
  const stripped = stripPhpCommentsAndPreserveStrings(phpSource);
  const constants = extractDefines(stripped);
  const tablePrefix = extractTablePrefix(stripped);
  return { constants, tablePrefix };
}

export function parseWpConfigContent(phpSource) {
  const { constants, tablePrefix } = extractRawWpConfig(phpSource);

  const dbHost = typeof constants.DB_HOST === 'string' ? constants.DB_HOST : String(constants.DB_HOST ?? '');
  const isLocalhostDb = isLocalhostDbHost(dbHost);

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

/**
 * Safely writes extracted DB credentials directly into gitignored `.wpreplica/.env.local`
 * without exposing passwords in stdout or manifests.
 */
function syncDbCredentialsToEnv(envPath, { constants, tablePrefix }) {
  fs.mkdirSync(path.dirname(envPath), { recursive: true });
  const existing = fs.existsSync(envPath) ? fs.readFileSync(envPath, 'utf8') : '';
  const updates = {
    WP_DB_HOST: constants.DB_HOST ?? '',
    WP_DB_NAME: constants.DB_NAME ?? '',
    WP_DB_USER: constants.DB_USER ?? '',
    WP_DB_PASS: constants.DB_PASSWORD ?? '',
    WP_TABLE_PREFIX: tablePrefix
  };
  const lines = existing ? existing.split(/\r?\n/) : [];
  const seen = new Set();
  const nextLines = lines.map((line) => {
    const eq = line.indexOf('=');
    if (eq === -1) return line;
    const key = line.slice(0, eq).trim();
    if (Object.hasOwn(updates, key)) {
      seen.add(key);
      return `${key}=${JSON.stringify(String(updates[key]))}`;
    }
    return line;
  });
  for (const [key, val] of Object.entries(updates)) {
    if (!seen.has(key)) {
      nextLines.push(`${key}=${JSON.stringify(String(val))}`);
    }
  }
  fs.writeFileSync(envPath, `${nextLines.filter((l, idx) => idx < nextLines.length - 1 || l !== '').join('\n')}\n`, { encoding: 'utf8', mode: 0o600 });
}

function parseArgs(argv) {
  const args = {};
  for (let i = 2; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--input' || arg === '-i') { args.input = requireFlagValue(argv, i, arg); i += 1; }
    else if (arg === '--out' || arg === '-o') { args.out = requireFlagValue(argv, i, arg); i += 1; }
    else if (arg === '--sync-db-env') { args.syncDbEnv = requireFlagValue(argv, i, arg); i += 1; }
    else if (arg === '--help' || arg === '-h') { args.help = true; }
    else { throw new Error(`Unknown flag: ${arg}`); }
  }
  return args;
}

async function main() {
  const args = parseArgs(process.argv);
  if (args.help || !args.input) {
    console.log([
      'WPReplica Safe wp-config.php Parser (wpreplica-wpconfig)',
      '',
      'Usage:',
      '  wpreplica-wpconfig --input <wp-config.php> [--out <sanitized.json>] [--sync-db-env .wpreplica/.env.local]'
    ].join('\n'));
    process.exit(args.help ? 0 : 1);
  }
  const source = fs.readFileSync(args.input, 'utf8');
  const raw = extractRawWpConfig(source);
  if (args.syncDbEnv) {
    syncDbCredentialsToEnv(args.syncDbEnv, raw);
  }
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

if (isMainEntrypoint(import.meta.url)) {
  main().catch((err) => {
    console.error(`Error: ${err.message}`);
    process.exit(1);
  });
}
