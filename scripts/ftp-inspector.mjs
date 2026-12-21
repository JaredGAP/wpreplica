#!/usr/bin/env node
/**
 * Strictly READ-ONLY WordPress FTP / FTPS / SFTP Forensic Inspector.
 *
 * SECURITY DESIGN:
 * - Exposes ZERO remote write, upload, rename, chmod, mkdir, or delete primitives.
 * - Strictly allowlists `WP_PROTOCOL` (`sftp`, `ftps`, `ftps-implicit`, `ftp`) —
 *   no silent plaintext downgrade on typos.
 * - Enforces strict local path containment (`resolveSafeLocalPath`) blocking path
 *   traversal (`../`, `..\\`, Windows drive-letter prefixes `C:...`, control chars).
 * - Skips remote symlinks on both FTP and SFTP.
 * - Reads text files purely in-memory via Node Writable streams (zero temp files in CWD).
 */

import fs from 'node:fs';
import path from 'node:path';
import { Writable } from 'node:stream';
import { isMainEntrypoint, requireFlagValue } from './lib/cli-utils.mjs';
import { scrubSecrets } from './lib/secret-scrubber.mjs';

const ALLOWED_PROTOCOLS = new Set(['sftp', 'ftps', 'ftps-implicit', 'ftp']);
const WP_THUMBNAIL_REGEX = /^(.+)-(\d{2,4})x(\d{2,4})(?:@2x)?(\.(?:jpe?g|png|webp|gif|avif))$/i;
const WINDOWS_RESERVED_NAME = /^(?:CON|PRN|AUX|NUL|COM[1-9]|LPT[1-9]|CONIN\$|CONOUT\$|CLOCK\$)(?:\.|$)/i;
const WINDOWS_ILLEGAL_CHARS = /[<>:"|?*\x7f]/;
const BIDI_OVERRIDE_CHARS = /[\u202A-\u202E\u2066-\u2069\u200E\u200F]/;

const PLUGIN_SIGNATURES = {
  pageBuilders: [
    'elementor', 'elementor-pro', 'elementskit-lite', 'elementskit',
    'divi-builder', 'js_composer', 'waspthemes-yellow-pencil', 'yellow-pencil-visual-theme-customizer',
    'beaver-builder-lite-version', 'bb-plugin', 'oxygen', 'breakdance',
    'brizy', 'siteorigin-panels', 'kadence-blocks', 'generateblocks', 'spectra'
  ],
  ecommerce: [
    'woocommerce', 'woocommerce-subscriptions', 'woocommerce-bookings',
    'woocommerce-payments', 'woocommerce-gateway-stripe', 'woocommerce-paypal-payments',
    'redsys', 'woocommerce-redsys-gateway', 'woo-variation-swatches', 'yith-woocommerce-wishlist'
  ],
  forms: [
    'contact-form-7', 'wpforms-lite', 'wpforms', 'gravityforms',
    'fluentform', 'fluentformpro', 'ninja-forms', 'formidable', 'forminator', 'ws-form'
  ],
  smtp: [
    'wp-mail-smtp', 'wp-mail-smtp-pro', 'fluent-smtp',
    'post-smtp', 'easy-wp-smtp', 'smtp-mailer'
  ],
  seo: [
    'wordpress-seo', 'wordpress-seo-premium', 'seo-by-rank-math',
    'seo-by-rank-math-pro', 'wp-seopress', 'all-in-one-seo-pack', 'redirection'
  ],
  i18n: [
    'sitepress-multilingual-cms', 'polylang', 'polylang-pro',
    'translatepress-multilingual', 'weglot'
  ],
  customFields: [
    'advanced-custom-fields', 'advanced-custom-fields-pro',
    'custom-post-type-ui', 'meta-box', 'pods', 'jet-engine'
  ],
  animationOrSliders: [
    'revslider', 'smart-slider-3', 'ml-slider', 'gsap', 'lottiefiles',
    'essential-addons-for-elementor-lite', 'happy-elementor-addons', 'unlimited-elements-for-elementor'
  ],
  backups: [
    'updraftplus', 'all-in-one-wp-migration', 'duplicator', 'duplicator-pro',
    'backwpup', 'wpvivid-backuprestore'
  ]
};

const THEME_BUILDERS = new Set(['bricks', 'divi', 'avada', 'enfold', 'salient', 'flatsome', 'betheme']);

const BACKUP_SCAN_PATHS = [
  'wp-content/updraft',
  'wp-content/backups-dup-lite',
  'wp-content/backups-dup-pro',
  'wp-content/backups',
  'wp-content/ai1wm-backups'
];

const ROOT_MEDIA_EXT_REGEX = /\.(?:mp4|webm|mov|m4v|pdf|svg|webp|png|jpe?g|gif|avif|woff2?)$/i;

/**
 * Extracts hardcoded media & cross-theme asset references from custom PHP page templates
 * (e.g. `page-about.php` loading assets from `wp-content/themes/<other-theme>/assets/`
 * or root-level `/video.mp4` / `/brochure.pdf`).
 */
export function extractPhpTemplateAssetRefs(phpText) {
  const text = String(phpText || '');
  const themeRefs = new Set();
  const uploadRefs = new Set();
  const rootMediaRefs = new Set();

  for (const m of text.matchAll(/wp-content\/themes\/([A-Za-z0-9_./-]+\.(?:png|jpe?g|webp|gif|svg|avif|mp4|webm|pdf|css|woff2?))/gi)) {
    themeRefs.add(`wp-content/themes/${m[1]}`);
  }
  for (const m of text.matchAll(/wp-content\/uploads\/([A-Za-z0-9_./-]+\.(?:png|jpe?g|webp|gif|svg|avif|mp4|webm|pdf|css))/gi)) {
    uploadRefs.add(`wp-content/uploads/${m[1]}`);
  }
  for (const m of text.matchAll(/(?:src|href|poster)\s*=\s*['"](?:https?:\/\/[^/'"]+)?\/([^/'"]+\.(?:mp4|webm|mov|pdf|svg))['"]/gi)) {
    rootMediaRefs.add(m[1]);
  }

  return {
    themeAssets: [...themeRefs].sort(),
    uploadAssets: [...uploadRefs].sort(),
    rootMediaFiles: [...rootMediaRefs].sort()
  };
}

/**
 * Validates that a remote entry name maps strictly inside `baseDir` without
 * path traversal, drive-letter injection, null bytes, or Windows trailing dots/spaces.
 */
export function resolveSafeLocalPath(baseDir, entryName) {
  if (typeof entryName !== 'string' || entryName.length === 0) {
    throw new Error('Rejected empty remote entry name');
  }
  if (/[\x00-\x1f]/.test(entryName)) {
    throw new Error(`Rejected remote entry containing control characters: ${JSON.stringify(entryName)}`);
  }
  if (entryName.includes('/') || entryName.includes('\\')) {
    throw new Error(`Rejected remote entry containing path separator: ${entryName}`);
  }
  if (WINDOWS_ILLEGAL_CHARS.test(entryName)) {
    throw new Error(`Rejected remote entry containing illegal filename/ADS character: ${JSON.stringify(entryName)}`);
  }
  if (BIDI_OVERRIDE_CHARS.test(entryName)) {
    throw new Error(`Rejected remote entry containing Unicode Bidi override: ${JSON.stringify(entryName)}`);
  }
  if (WINDOWS_RESERVED_NAME.test(entryName)) {
    throw new Error(`Rejected Windows reserved device filename: ${entryName}`);
  }
  if (entryName === '.' || entryName === '..' || /[. ]$/.test(entryName)) {
    throw new Error(`Rejected unsafe remote entry name: ${JSON.stringify(entryName)}`);
  }

  const absBase = path.resolve(baseDir);
  const absTarget = path.resolve(absBase, entryName);
  const rel = path.relative(absBase, absTarget);
  if (!rel || rel.startsWith('..') || path.isAbsolute(rel)) {
    throw new Error(`Path traversal blocked for remote entry: ${entryName}`);
  }
  return absTarget;
}

/**
 * Detects WordPress auto-generated thumbnail crops (`-300x200.webp`).
 * When `siblingFileNames` (Set of lowercase filenames in the same directory) is provided,
 * only treats a file as a generated thumbnail if an unsuffixed original (`base.ext` or
 * `base-scaled.ext`) also exists—preventing accidental skipping of original images named
 * e.g. `hero-1920x1080.webp`.
 */
export function isWpGeneratedThumbnail(filePath, siblingFileNames = null) {
  const base = path.basename(filePath);
  const match = base.match(WP_THUMBNAIL_REGEX);
  if (!match) return false;
  if (!siblingFileNames) return true;
  const [, stem, , , ext] = match;
  const lower = (s) => s.toLowerCase();
  return (
    siblingFileNames.has(lower(`${stem}${ext}`)) ||
    siblingFileNames.has(lower(`${stem}-scaled${ext}`))
  );
}

export function parseWpVersionPhp(phpText) {
  const match = String(phpText).match(/\$wp_version\s*=\s*['"]([^'"]+)['"]\s*;/);
  return match ? match[1] : null;
}

export function parseThemeStyleHeader(cssText, slug = '') {
  const headerBlock = String(cssText).slice(0, 4096);
  const extract = (label) => {
    const m = headerBlock.match(new RegExp(`^[ \\t/*#@]*${label}:[ \\t]*(.+)$`, 'mi'));
    return m ? m[1].trim() : null;
  };
  return {
    slug,
    name: extract('Theme Name') || slug,
    version: extract('Version'),
    template: extract('Template'),
    textDomain: extract('Text Domain'),
    author: extract('Author')
  };
}

export function classifyWordPressPlugins(slugs, themeSlugs = []) {
  const uniqueSlugs = [...new Set(slugs)].sort();
  const lowerSet = new Set(uniqueSlugs.map((s) => s.toLowerCase()));
  const detected = {};
  for (const [category, knownList] of Object.entries(PLUGIN_SIGNATURES)) {
    detected[category] = knownList.filter((sig) => lowerSet.has(sig));
  }
  for (const t of themeSlugs) {
    const low = t.toLowerCase();
    if (THEME_BUILDERS.has(low) && !detected.pageBuilders.includes(`theme:${low}`)) {
      detected.pageBuilders.push(`theme:${low}`);
    }
  }
  return {
    totalPlugins: uniqueSlugs.length,
    slugs: uniqueSlugs,
    detected,
    hasWooCommerce: lowerSet.has('woocommerce'),
    hasFormPlugin: detected.forms.length > 0 || lowerSet.has('elementor-pro'),
    hasSmtpPlugin: detected.smtp.length > 0
  };
}

export function validateProtocol(rawProtocol) {
  const protocol = String(rawProtocol || 'ftps').trim().toLowerCase();
  if (!ALLOWED_PROTOCOLS.has(protocol)) {
    throw new Error(
      `Unsupported WP_PROTOCOL "${rawProtocol}". Allowed protocols: ${[...ALLOWED_PROTOCOLS].join(', ')}. ` +
      'Refusing to silently downgrade to plaintext FTP.'
    );
  }
  return protocol;
}

export function joinRemote(root, ...parts) {
  const rawRoot = String(root || '/').replace(/\\/g, '/').trim();
  const isAbsolute = rawRoot.startsWith('/');
  const segments = [rawRoot, ...parts]
    .filter(Boolean)
    .flatMap((p) => String(p).replace(/\\/g, '/').split('/'))
    .filter((seg) => seg && seg !== '.');

  if (segments.includes('..')) {
    throw new Error(`Remote path traversal ("..") is not permitted: ${parts.join('/')}`);
  }
  if (segments.length === 0) return isAbsolute ? '/' : '.';
  return isAbsolute ? `/${segments.join('/')}` : segments.join('/');
}

function parseEnvValue(rawVal) {
  const trimmed = rawVal.trim();
  if (trimmed.startsWith('"')) {
    // Parse double-quoted string with JSON/dotenv escape sequences; ignore trailing `# comment` after closing quote
    let out = '';
    for (let i = 1; i < trimmed.length; i += 1) {
      const ch = trimmed[i];
      if (ch === '\\' && i + 1 < trimmed.length) {
        const next = trimmed[i + 1];
        if (next === 'n') out += '\n';
        else if (next === 'r') out += '\r';
        else if (next === 't') out += '\t';
        else out += next;
        i += 1;
        continue;
      }
      if (ch === '"') return out;
      out += ch;
    }
    return out;
  }
  if (trimmed.startsWith("'")) {
    const endQuote = trimmed.indexOf("'", 1);
    return endQuote === -1 ? trimmed.slice(1) : trimmed.slice(1, endQuote);
  }
  const hashIdx = trimmed.indexOf(' #');
  return hashIdx !== -1 ? trimmed.slice(0, hashIdx).trim() : trimmed;
}

export function loadEnvFile(envPath, { required = false } = {}) {
  const env = { ...process.env };
  if (envPath) {
    if (!fs.existsSync(envPath)) {
      if (required) throw new Error(`Env file not found: ${envPath}`);
      return env;
    }
    const lines = fs.readFileSync(envPath, 'utf8').split(/\r?\n/);
    for (const line of lines) {
      let trimmed = line.trim();
      if (!trimmed || trimmed.startsWith('#')) continue;
      if (trimmed.startsWith('export ')) trimmed = trimmed.slice(7).trim();
      const eq = trimmed.indexOf('=');
      if (eq === -1) continue;
      const key = trimmed.slice(0, eq).trim();
      env[key] = parseEnvValue(trimmed.slice(eq + 1));
    }
  }
  return env;
}

/**
 * Factory returning a STRICTLY READ-ONLY remote filesystem adapter.
 * Exposes ONLY: protocol, list(dir), downloadToFile(remote, local), readText(remote), close().
 */
async function createReadOnlyRemoteClient(env) {
  const protocol = validateProtocol(env.WP_PROTOCOL);
  const host = env.WP_HOST?.trim();
  const user = env.WP_USER?.trim();
  const password = env.WP_PASS;

  const defaultPort = protocol === 'sftp' ? 22 : (protocol === 'ftps-implicit' ? 990 : 21);
  let port = defaultPort;
  if (env.WP_PORT !== undefined && env.WP_PORT !== '') {
    if (!/^\d+$/.test(String(env.WP_PORT).trim())) {
      throw new Error(`Invalid WP_PORT "${env.WP_PORT}"`);
    }
    port = Number.parseInt(String(env.WP_PORT).trim(), 10);
  }
  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    throw new Error(`Invalid WP_PORT "${env.WP_PORT}"`);
  }
  if (!host || !user) {
    throw new Error('Missing WP_HOST or WP_USER in env file.');
  }

  if (protocol === 'sftp') {
    const { default: SftpClient } = await import('ssh2-sftp-client');
    const sftp = new SftpClient();
    const connectOpts = { host, port, username: user };
    if (env.WP_PRIVATE_KEY_PATH) {
      if (!fs.existsSync(env.WP_PRIVATE_KEY_PATH)) {
        throw new Error(`WP_PRIVATE_KEY_PATH does not exist: ${env.WP_PRIVATE_KEY_PATH}`);
      }
      connectOpts.privateKey = fs.readFileSync(env.WP_PRIVATE_KEY_PATH);
      if (env.WP_PRIVATE_KEY_PASSPHRASE) {
        connectOpts.passphrase = env.WP_PRIVATE_KEY_PASSPHRASE;
      }
    } else {
      connectOpts.password = password;
    }
    await sftp.connect(connectOpts);

    return Object.freeze({
      protocol,
      async list(remoteDir) {
        const items = await sftp.list(remoteDir);
        return items.map((it) => ({
          name: it.name,
          isDirectory: it.type === 'd',
          isSymbolicLink: it.type === 'l',
          size: Number(it.size || 0)
        }));
      },
      async downloadToFile(remoteFile, localFile) {
        fs.mkdirSync(path.dirname(localFile), { recursive: true });
        await sftp.fastGet(remoteFile, localFile);
      },
      async readText(remoteFile) {
        const buf = await sftp.get(remoteFile);
        return Buffer.isBuffer(buf) ? buf.toString('utf8') : String(buf);
      },
      async close() {
        await sftp.end();
      }
    });
  }

  const { Client } = await import('basic-ftp');
  const client = new Client(30_000);
  client.ftp.verbose = false;
  if (env.WP_ALLOW_SEPARATE_TRANSFER_HOST === 'true') {
    client.allowSeparateTransferHost = true;
  }
  const secureMode = protocol === 'ftps-implicit' ? 'implicit' : (protocol === 'ftps' ? true : false);
  await client.access({
    host,
    port,
    user,
    password,
    secure: secureMode,
    secureOptions: secureMode ? { rejectUnauthorized: env.WP_TLS_INSECURE !== 'true' } : undefined
  });

  return Object.freeze({
    protocol,
    async list(remoteDir) {
      const items = await client.list(remoteDir);
      return items.map((it) => ({
        name: it.name,
        isDirectory: Boolean(it.isDirectory),
        isSymbolicLink: Boolean(it.isSymbolicLink),
        size: Number(it.size || 0)
      }));
    },
    async downloadToFile(remoteFile, localFile) {
      fs.mkdirSync(path.dirname(localFile), { recursive: true });
      await client.downloadTo(localFile, remoteFile);
    },
    async readText(remoteFile) {
      const chunks = [];
      const sink = new Writable({
        write(chunk, _enc, cb) {
          chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
          cb();
        }
      });
      await client.downloadTo(sink, remoteFile);
      return Buffer.concat(chunks).toString('utf8');
    },
    async close() {
      client.close();
    }
  });
}

async function safeList(client, dir) {
  try {
    return await client.list(dir);
  } catch {
    return null;
  }
}

async function cmdTest(client, root) {
  const entries = await client.list(root);
  const names = new Set(entries.map((e) => e.name));
  let wpVersion = null;
  let hasVersionPhp = false;
  if (names.has('wp-includes')) {
    try {
      const txt = await client.readText(joinRemote(root, 'wp-includes/version.php'));
      wpVersion = parseWpVersionPhp(txt);
      hasVersionPhp = Boolean(wpVersion);
    } catch {
      hasVersionPhp = false;
    }
  }
  const markers = {
    wpConfig: names.has('wp-config.php'),
    wpContent: names.has('wp-content'),
    wpIncludes: names.has('wp-includes'),
    wpVersionPhp: hasVersionPhp
  };
  return {
    connected: true,
    mode: 'READ_ONLY',
    protocol: client.protocol,
    remoteRoot: root,
    isWordPressRoot: markers.wpConfig && markers.wpContent && markers.wpIncludes,
    wordpressVersion: wpVersion,
    markers,
    rootEntryCount: entries.length
  };
}

async function cmdTriage(client, root) {
  const rootEntries = await client.list(root);
  const rootNames = rootEntries.map((e) => e.name);

  let wpVersion = null;
  try {
    const versionPhp = await client.readText(joinRemote(root, 'wp-includes/version.php'));
    wpVersion = parseWpVersionPhp(versionPhp);
  } catch {
    wpVersion = null;
  }

  // Installed themes (style.css header + custom PHP page templates `page-*.php` / `template-*.php`)
  const themeEntries = (await safeList(client, joinRemote(root, 'wp-content/themes'))) || [];
  const themes = [];
  const customPageTemplates = [];
  for (const entry of themeEntries.filter((e) => e.isDirectory && !e.isSymbolicLink && !e.name.startsWith('.'))) {
    try {
      const css = await client.readText(joinRemote(root, 'wp-content/themes', entry.name, 'style.css'));
      themes.push(parseThemeStyleHeader(css, entry.name));
    } catch {
      themes.push({ slug: entry.name, name: entry.name, version: null, template: null });
    }
    const themeRootFiles = (await safeList(client, joinRemote(root, 'wp-content/themes', entry.name))) || [];
    for (const tf of themeRootFiles) {
      if (!tf.isDirectory && !tf.isSymbolicLink && /^(?:page-|template-).+\.php$/i.test(tf.name)) {
        customPageTemplates.push(`wp-content/themes/${entry.name}/${tf.name}`);
      }
    }
  }

  // Plugins & mu-plugins (directory slugs)
  const pluginEntries = (await safeList(client, joinRemote(root, 'wp-content/plugins'))) || [];
  const muPluginEntries = (await safeList(client, joinRemote(root, 'wp-content/mu-plugins'))) || [];
  const pluginSlugs = pluginEntries
    .filter((e) => !e.name.startsWith('.') && e.name !== 'index.php')
    .map((e) => e.name.replace(/\.php$/i, ''));
  const muPlugins = muPluginEntries
    .filter((e) => !e.name.startsWith('.') && e.name !== 'index.php')
    .map((e) => e.name);
  const plugins = classifyWordPressPlugins(pluginSlugs, themes.map((t) => t.slug));

  // Root-level media files (e.g. `/httpdocs/*.mp4`, `*.pdf`) & backup candidates (read-only listing)
  const backupCandidates = [];
  const rootMediaFiles = [];
  for (const e of rootEntries) {
    if (!e.isDirectory && !e.isSymbolicLink && /\.(sql|sql\.gz|wpress|zip|tar\.gz)$/i.test(e.name)) {
      backupCandidates.push({ path: e.name, sizeBytes: e.size });
    }
    if (!e.isDirectory && !e.isSymbolicLink && ROOT_MEDIA_EXT_REGEX.test(e.name)) {
      rootMediaFiles.push({ path: e.name, sizeBytes: e.size });
    }
  }
  for (const rel of BACKUP_SCAN_PATHS) {
    const list = await safeList(client, joinRemote(root, rel));
    if (!list) continue;
    for (const item of list) {
      if (!item.isDirectory && !item.isSymbolicLink && /\.(sql|gz|zip|wpress)$/i.test(item.name)) {
        backupCandidates.push({ path: `${rel}/${item.name}`, sizeBytes: item.size });
      }
    }
  }

  // Bounded uploads inventory (covers both YYYY/MM and flat top-level files without downloading binaries)
  const uploadsRoot = (await safeList(client, joinRemote(root, 'wp-content/uploads'))) || [];
  const uploadYears = uploadsRoot.filter((e) => e.isDirectory && /^\d{4}$/.test(e.name)).map((e) => e.name).sort();
  let estimatedFiles = 0;
  let estimatedBytes = 0;
  let scannedDirs = 0;
  const MAX_TRIAGE_DIRS = 120;

  for (const entry of uploadsRoot) {
    if (!entry.isDirectory && !entry.isSymbolicLink) {
      estimatedFiles += 1;
      estimatedBytes += entry.size;
    }
  }
  for (const yr of uploadYears) {
    if (scannedDirs >= MAX_TRIAGE_DIRS) break;
    const months = (await safeList(client, joinRemote(root, 'wp-content/uploads', yr))) || [];
    for (const mo of months.filter((m) => m.isDirectory && /^\d{2}$/.test(m.name))) {
      if (scannedDirs >= MAX_TRIAGE_DIRS) break;
      scannedDirs += 1;
      const files = (await safeList(client, joinRemote(root, 'wp-content/uploads', yr, mo.name))) || [];
      for (const f of files) {
        if (!f.isDirectory && !f.isSymbolicLink) {
          estimatedFiles += 1;
          estimatedBytes += f.size;
        }
      }
    }
  }

  const elementorCssDir = await safeList(client, joinRemote(root, 'wp-content/uploads/elementor/css'));
  const hasElementorCss = Array.isArray(elementorCssDir) && elementorCssDir.some((e) => /\.css$/i.test(e.name));

  return scrubSecrets({
    inspectedAt: new Date().toISOString(),
    mode: 'READ_ONLY_TRIAGE',
    remoteRoot: root,
    wordpressVersion: wpVersion,
    rootEntries: rootNames.sort(),
    rootMediaFiles,
    installedThemes: themes,
    customPageTemplates: customPageTemplates.sort(),
    hasElementorCss,
    muPlugins,
    plugins,
    uploadsEstimate: {
      yearFolders: uploadYears,
      scannedMonthDirs: scannedDirs,
      truncatedByDirCap: scannedDirs >= MAX_TRIAGE_DIRS,
      estimatedFiles,
      estimatedSizeMB: Number((estimatedBytes / (1024 * 1024)).toFixed(2))
    },
    backupCandidates
  });
}

const HEAVY_MEDIA_SUGGESTION = 'Serve this large binary via S3/Cloudflare R2 or a mounted static volume instead of bundling it into the repository.';

function computeRelativeUploadKey(remotePath, uploadsBase = null) {
  const normalizedRemote = remotePath.replace(/\\/g, '/');
  const normalizedBase = uploadsBase ? `${uploadsBase.replace(/\\/g, '/').replace(/\/+$/, '')}/` : null;
  return normalizedBase && normalizedRemote.startsWith(normalizedBase)
    ? normalizedRemote.slice(normalizedBase.length)
    : normalizedRemote.replace(/^(?:.*\/)?wp-content\/uploads\//i, '');
}

async function pullDirRecursive(
  client,
  remoteDir,
  localDir,
  {
    dedupeThumbnails = false,
    keepSet = null,
    uploadsBase = null,
    maxFileBytes = null,
    skippedHeavy = null,
    stats
  }
) {
  // Propagate listing errors instead of silently succeeding with 0 files
  const entries = await client.list(remoteDir);
  fs.mkdirSync(localDir, { recursive: true });

  const siblingFiles = new Set(
    entries.filter((e) => !e.isDirectory && !e.isSymbolicLink).map((e) => e.name.toLowerCase())
  );

  for (const item of entries) {
    if (item.name === '.' || item.name === '..' || item.name === 'node_modules' || item.name === '.git') continue;
    if (item.isSymbolicLink) {
      stats.skippedSymlinks += 1;
      continue;
    }

    const localPath = resolveSafeLocalPath(localDir, item.name);
    const remotePath = joinRemote(remoteDir, item.name);

    if (item.isDirectory) {
      await pullDirRecursive(client, remotePath, localPath, {
        dedupeThumbnails,
        keepSet,
        uploadsBase,
        maxFileBytes,
        skippedHeavy,
        stats
      });
    } else {
      const relKey = computeRelativeUploadKey(remotePath, uploadsBase);
      if (dedupeThumbnails && isWpGeneratedThumbnail(item.name, siblingFiles)) {
        if (!keepSet || !keepSet.has(relKey)) {
          stats.skippedThumbnails += 1;
          continue;
        }
      }
      if (maxFileBytes !== null && item.size > maxFileBytes) {
        stats.skippedHeavyFiles = (stats.skippedHeavyFiles || 0) + 1;
        stats.skippedHeavyBytes = (stats.skippedHeavyBytes || 0) + item.size;
        if (Array.isArray(skippedHeavy)) {
          skippedHeavy.push({
            remotePath,
            relativePath: relKey,
            sizeBytes: item.size,
            sizeMB: Number((item.size / (1024 * 1024)).toFixed(2)),
            suggestion: HEAVY_MEDIA_SUGGESTION
          });
        }
        continue;
      }
      if (fs.existsSync(localPath) && fs.statSync(localPath).size === item.size && item.size > 0) {
        stats.resumedExisting += 1;
        continue;
      }
      await client.downloadToFile(remotePath, localPath);
      stats.downloaded += 1;
      stats.bytes += item.size;
    }
  }
}

export async function syncMedia({
  client,
  root = '/',
  dest,
  manifestPath = null,
  dedupeThumbnails = false,
  includeRootMedia = false,
  maxFileMb = null,
  heavyManifestPath = null
}) {
  if (!dest) throw new Error('sync-media requires --dest');
  let keepSet = null;
  if (manifestPath) {
    if (!fs.existsSync(manifestPath)) {
      throw new Error(`Media manifest not found: ${manifestPath}`);
    }
    const m = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
    keepSet = new Set();
    for (const entry of (m.referencedThumbnails || [])) {
      const clean = String(entry).replace(/\\/g, '/').replace(/^\/+/, '');
      keepSet.add(clean);
      try { keepSet.add(decodeURIComponent(clean)); } catch { /* ignore invalid URI sequence */ }
    }
    for (const entry of (m.cssReferencedAssets || [])) {
      const rel = entry?.uploadRelativePath;
      if (!rel) continue;
      const clean = String(rel).replace(/\\/g, '/').replace(/^\/+/, '');
      keepSet.add(clean);
      try { keepSet.add(decodeURIComponent(clean)); } catch { /* ignore invalid URI sequence */ }
    }
  }

  const maxFileBytes = Number.isFinite(maxFileMb) && maxFileMb > 0
    ? Math.floor(maxFileMb * 1024 * 1024)
    : null;
  const skippedHeavy = [];
  const uploadsRemote = joinRemote(root, 'wp-content/uploads');
  const stats = {
    downloaded: 0,
    resumedExisting: 0,
    skippedThumbnails: 0,
    skippedSymlinks: 0,
    skippedHeavyFiles: 0,
    skippedHeavyBytes: 0,
    rootMediaDownloaded: 0,
    bytes: 0
  };

  await pullDirRecursive(client, uploadsRemote, dest, {
    dedupeThumbnails,
    keepSet,
    uploadsBase: uploadsRemote,
    maxFileBytes,
    skippedHeavy,
    stats
  });

  if (includeRootMedia) {
    const rootEntries = (await safeList(client, root)) || [];
    const rootDest = path.join(dest, '_root-media');
    for (const item of rootEntries) {
      if (item.isDirectory || item.isSymbolicLink || !ROOT_MEDIA_EXT_REGEX.test(item.name)) continue;
      const localPath = resolveSafeLocalPath(rootDest, item.name);
      const remotePath = joinRemote(root, item.name);
      if (maxFileBytes !== null && item.size > maxFileBytes) {
        stats.skippedHeavyFiles += 1;
        stats.skippedHeavyBytes += item.size;
        skippedHeavy.push({
          remotePath,
          relativePath: `_root-media/${item.name}`,
          sizeBytes: item.size,
          sizeMB: Number((item.size / (1024 * 1024)).toFixed(2)),
          suggestion: HEAVY_MEDIA_SUGGESTION
        });
        continue;
      }
      if (fs.existsSync(localPath) && fs.statSync(localPath).size === item.size && item.size > 0) {
        stats.resumedExisting += 1;
        continue;
      }
      await client.downloadToFile(remotePath, localPath);
      stats.rootMediaDownloaded += 1;
      stats.bytes += item.size;
    }
  }

  let writtenHeavyManifest = null;
  if (maxFileBytes !== null && skippedHeavy.length > 0) {
    writtenHeavyManifest = heavyManifestPath || (
      manifestPath
        ? path.join(path.dirname(manifestPath), 'heavy-media-skipped.json')
        : '.wpreplica/manifests/heavy-media-skipped.json'
    );
    const totalSkippedBytes = skippedHeavy.reduce((acc, it) => acc + it.sizeBytes, 0);
    const payload = scrubSecrets({
      generatedAt: new Date().toISOString(),
      maxFileMb,
      maxFileBytes,
      totalSkipped: skippedHeavy.length,
      totalSkippedBytes,
      totalSkippedMB: Number((totalSkippedBytes / (1024 * 1024)).toFixed(2)),
      recommendation: HEAVY_MEDIA_SUGGESTION,
      items: skippedHeavy
    });
    fs.mkdirSync(path.dirname(writtenHeavyManifest), { recursive: true });
    fs.writeFileSync(writtenHeavyManifest, `${JSON.stringify(payload, null, 2)}\n`, 'utf8');
  }

  return {
    dest,
    dedupeThumbnails,
    includeRootMedia,
    maxFileMb: maxFileMb ?? null,
    heavyMediaManifest: writtenHeavyManifest,
    stats
  };
}

export function parseArgs(argv) {
  const command = argv[2];
  const args = { command, dedupeThumbnails: false, includeRootMedia: false, maxFileMb: null, envExplicit: false };
  for (let i = 3; i < argv.length; i += 1) {
    const a = argv[i];
    if (a === '--env') { args.env = requireFlagValue(argv, i, a); args.envExplicit = true; i += 1; }
    else if (a === '--out') { args.out = requireFlagValue(argv, i, a); i += 1; }
    else if (a === '--remote') { args.remote = requireFlagValue(argv, i, a); i += 1; }
    else if (a === '--dest') { args.dest = requireFlagValue(argv, i, a); i += 1; }
    else if (a === '--manifest') { args.manifest = requireFlagValue(argv, i, a); i += 1; }
    else if (a === '--heavy-manifest') { args.heavyManifest = requireFlagValue(argv, i, a); i += 1; }
    else if (a === '--max-file-mb') {
      const val = Number.parseFloat(requireFlagValue(argv, i, a));
      if (!Number.isFinite(val) || val <= 0) {
        throw new Error(`--max-file-mb must be a positive number, got "${argv[i + 1]}"`);
      }
      args.maxFileMb = val;
      i += 1;
    }
    else if (a === '--dedupe-thumbnails') { args.dedupeThumbnails = true; }
    else if (a === '--include-root-media') { args.includeRootMedia = true; }
    else if (a === '--help' || a === '-h') { args.help = true; }
    else { throw new Error(`Unknown flag: ${a}`); }
  }
  return args;
}

async function main() {
  const args = parseArgs(process.argv);
  if (!args.command || args.help || args.command === '--help' || args.command === '-h') {
    console.log([
      'WPReplica Strictly Read-Only FTP / FTPS / SFTP Inspector (wpreplica-ftp)',
      '',
      'Commands (ALL strictly read-only — zero write/delete methods exist):',
      '  test       --env .wpreplica/.env.local',
      '  triage     --env .wpreplica/.env.local --out .wpreplica/manifests/triage-summary.json',
      '  read-file  --env .wpreplica/.env.local --remote wp-config.php --out .wpreplica/tmp/wp-config.php',
      '  pull-dir   --env .wpreplica/.env.local --remote wp-content/themes/<slug> --dest .wpreplica/source/theme/<slug>',
      '  sync-media --env .wpreplica/.env.local --dest .wpreplica/source/uploads [--manifest media-manifest.json] [--dedupe-thumbnails] [--include-root-media] [--max-file-mb <N>]'
    ].join('\n'));
    process.exit(0);
  }

  const env = loadEnvFile(args.env || '.wpreplica/.env.local', { required: args.envExplicit });
  const root = env.WP_REMOTE_ROOT || '/';
  const client = await createReadOnlyRemoteClient(env);

  try {
    let result;
    if (args.command === 'test') {
      result = await cmdTest(client, root);
    } else if (args.command === 'triage') {
      result = await cmdTriage(client, root);
    } else if (args.command === 'read-file') {
      if (!args.remote || !args.out) throw new Error('read-file requires --remote and --out');
      await client.downloadToFile(joinRemote(root, args.remote), args.out);
      result = { downloaded: args.remote, out: args.out };
    } else if (args.command === 'pull-dir') {
      if (!args.remote || !args.dest) throw new Error('pull-dir requires --remote and --dest');
      const stats = { downloaded: 0, resumedExisting: 0, skippedThumbnails: 0, skippedSymlinks: 0, bytes: 0 };
      await pullDirRecursive(client, joinRemote(root, args.remote), args.dest, { stats });
      result = { remote: args.remote, dest: args.dest, stats };
    } else if (args.command === 'sync-media') {
      result = await syncMedia({
        client,
        root,
        dest: args.dest,
        manifestPath: args.manifest || null,
        dedupeThumbnails: args.dedupeThumbnails,
        includeRootMedia: args.includeRootMedia,
        maxFileMb: args.maxFileMb,
        heavyManifestPath: args.heavyManifest || null
      });
    } else {
      throw new Error(`Unknown command "${args.command}". Only read-only commands are permitted.`);
    }

    const json = `${JSON.stringify(result, null, 2)}\n`;
    if (args.out && args.command !== 'read-file') {
      fs.mkdirSync(path.dirname(args.out), { recursive: true });
      fs.writeFileSync(args.out, json, 'utf8');
      console.log(`Saved ${args.command} output to ${args.out}`);
    } else {
      process.stdout.write(json);
    }
  } finally {
    try {
      await client.close();
    } catch {
      /* do not mask primary error */
    }
  }
}

if (isMainEntrypoint(import.meta.url)) {
  main().catch((err) => {
    console.error(`Error: ${err.message}`);
    process.exit(1);
  });
}
