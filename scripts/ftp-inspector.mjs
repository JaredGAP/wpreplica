#!/usr/bin/env node
/**
 * Strictly READ-ONLY WordPress FTP / FTPS / SFTP Forensic Inspector.
 *
 * SECURITY DESIGN:
 * This module intentionally contains ZERO write, upload, rename, chmod, or
 * delete operations against the remote server.
 */

import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { scrubSecrets } from './lib/secret-scrubber.mjs';

const WP_THUMBNAIL_REGEX = /-\d{2,4}x\d{2,4}(?:@2x)?\.(jpe?g|png|webp|gif|avif)$/i;

const PLUGIN_SIGNATURES = {
  pageBuilders: [
    'elementor', 'elementor-pro', 'divi-builder', 'js_composer',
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

const BACKUP_SCAN_PATHS = [
  'wp-content/updraft',
  'wp-content/backups-dup-lite',
  'wp-content/backups-dup-pro',
  'wp-content/backups',
  'wp-content/ai1wm-backups'
];

export function isWpGeneratedThumbnail(filePath) {
  return WP_THUMBNAIL_REGEX.test(path.basename(filePath));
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
    template: extract('Template'), // Non-null means this is a child theme
    textDomain: extract('Text Domain'),
    author: extract('Author')
  };
}

export function classifyWordPressPlugins(slugs) {
  const lowerSet = new Set(slugs.map((s) => s.toLowerCase()));
  const detected = {};
  for (const [category, knownList] of Object.entries(PLUGIN_SIGNATURES)) {
    detected[category] = knownList.filter((sig) => lowerSet.has(sig));
  }
  return {
    totalPlugins: slugs.length,
    slugs: [...slugs].sort(),
    detected,
    hasWooCommerce: lowerSet.has('woocommerce'),
    hasFormPlugin: detected.forms.length > 0 || lowerSet.has('elementor-pro'),
    hasSmtpPlugin: detected.smtp.length > 0
  };
}

export function loadEnvFile(envPath) {
  const env = { ...process.env };
  if (envPath && fs.existsSync(envPath)) {
    const lines = fs.readFileSync(envPath, 'utf8').split(/\r?\n/);
    for (const line of lines) {
      const trimmed = line.trim();
      if (!trimmed || trimmed.startsWith('#')) continue;
      const eq = trimmed.indexOf('=');
      if (eq === -1) continue;
      const key = trimmed.slice(0, eq).trim();
      let val = trimmed.slice(eq + 1).trim();
      if ((val.startsWith('"') && val.endsWith('"')) || (val.startsWith("'") && val.endsWith("'"))) {
        val = val.slice(1, -1);
      }
      env[key] = val;
    }
  }
  return env;
}

function joinRemote(...parts) {
  const cleaned = parts
    .filter(Boolean)
    .map((p) => String(p).replace(/\\/g, '/').replace(/^\/+|\/+$/g, ''))
    .filter(Boolean);
  return `/${cleaned.join('/')}`;
}

/**
 * Factory returning a STRICTLY READ-ONLY remote filesystem adapter.
 * Exposes ONLY: list(dir), downloadToFile(remote, local), readText(remote), close().
 */
async function createReadOnlyRemoteClient(env) {
  const protocol = (env.WP_PROTOCOL || 'ftps').toLowerCase();
  const host = env.WP_HOST;
  const user = env.WP_USER;
  const password = env.WP_PASS;
  const port = env.WP_PORT ? Number.parseInt(env.WP_PORT, 10) : (protocol === 'sftp' ? 22 : 21);

  if (!host || !user) {
    throw new Error('Missing WP_HOST or WP_USER in env file.');
  }

  if (protocol === 'sftp') {
    const { default: SftpClient } = await import('ssh2-sftp-client');
    const sftp = new SftpClient();
    const connectOpts = { host, port, username: user };
    if (env.WP_PRIVATE_KEY_PATH && fs.existsSync(env.WP_PRIVATE_KEY_PATH)) {
      connectOpts.privateKey = fs.readFileSync(env.WP_PRIVATE_KEY_PATH);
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

  // FTP / FTPS via basic-ftp
  const { Client } = await import('basic-ftp');
  const client = new Client(30_000);
  client.ftp.verbose = false;
  await client.access({
    host,
    port,
    user,
    password,
    secure: protocol === 'ftps' ? true : false,
    secureOptions: protocol === 'ftps' ? { rejectUnauthorized: env.WP_TLS_INSECURE !== 'true' } : undefined
  });

  return Object.freeze({
    protocol,
    async list(remoteDir) {
      const items = await client.list(remoteDir);
      return items.map((it) => ({
        name: it.name,
        isDirectory: it.isDirectory,
        size: Number(it.size || 0)
      }));
    },
    async downloadToFile(remoteFile, localFile) {
      fs.mkdirSync(path.dirname(localFile), { recursive: true });
      await client.downloadTo(localFile, remoteFile);
    },
    async readText(remoteFile) {
      const tmp = path.join(process.cwd(), '.wpreplica', 'tmp', `read-${Date.now()}-${Math.random().toString(16).slice(2)}.tmp`);
      fs.mkdirSync(path.dirname(tmp), { recursive: true });
      try {
        await client.downloadTo(tmp, remoteFile);
        return fs.readFileSync(tmp, 'utf8');
      } finally {
        if (fs.existsSync(tmp)) fs.unlinkSync(tmp);
      }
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
  const markers = {
    wpConfig: names.has('wp-config.php'),
    wpContent: names.has('wp-content'),
    wpIncludes: names.has('wp-includes')
  };
  return {
    connected: true,
    mode: 'READ_ONLY',
    protocol: client.protocol,
    remoteRoot: root,
    isWordPressRoot: markers.wpConfig && markers.wpContent,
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

  // Themes (read style.css header only — lightweight!)
  const themeEntries = (await safeList(client, joinRemote(root, 'wp-content/themes'))) || [];
  const themes = [];
  for (const entry of themeEntries.filter((e) => e.isDirectory && !e.name.startsWith('.'))) {
    try {
      const css = await client.readText(joinRemote(root, 'wp-content/themes', entry.name, 'style.css'));
      themes.push(parseThemeStyleHeader(css, entry.name));
    } catch {
      themes.push({ slug: entry.name, name: entry.name, version: null, template: null });
    }
  }

  // Plugins (slugs only — lightweight!)
  const pluginEntries = (await safeList(client, joinRemote(root, 'wp-content/plugins'))) || [];
  const pluginSlugs = pluginEntries
    .filter((e) => !e.name.startsWith('.') && e.name !== 'index.php')
    .map((e) => e.name.replace(/\.php$/i, ''));
  const plugins = classifyWordPressPlugins(pluginSlugs);

  // Check backup candidates (read-only listing)
  const backupCandidates = [];
  for (const e of rootEntries) {
    if (!e.isDirectory && /\.(sql|sql\.gz|wpress)$/i.test(e.name)) {
      backupCandidates.push({ path: e.name, sizeBytes: e.size });
    }
  }
  for (const rel of BACKUP_SCAN_PATHS) {
    const list = await safeList(client, joinRemote(root, rel));
    if (!list) continue;
    for (const item of list) {
      if (!item.isDirectory && /\.(sql|gz|zip|wpress)$/i.test(item.name)) {
        backupCandidates.push({ path: `${rel}/${item.name}`, sizeBytes: item.size });
      }
    }
  }

  // Shallow uploads inventory (year folders -> count sample without downloading binaries)
  const uploadsRoot = (await safeList(client, joinRemote(root, 'wp-content/uploads'))) || [];
  const uploadYears = uploadsRoot.filter((e) => e.isDirectory && /^\d{4}$/.test(e.name)).map((e) => e.name).sort();
  let estimatedFiles = 0;
  let estimatedBytes = 0;
  for (const yr of uploadYears) {
    const months = (await safeList(client, joinRemote(root, 'wp-content/uploads', yr))) || [];
    for (const mo of months.filter((m) => m.isDirectory && /^\d{2}$/.test(m.name))) {
      const files = (await safeList(client, joinRemote(root, 'wp-content/uploads', yr, mo.name))) || [];
      for (const f of files) {
        if (!f.isDirectory) {
          estimatedFiles += 1;
          estimatedBytes += f.size;
        }
      }
    }
  }

  return scrubSecrets({
    inspectedAt: new Date().toISOString(),
    mode: 'READ_ONLY_TRIAGE',
    remoteRoot: root,
    wordpressVersion: wpVersion,
    rootEntries: rootNames.sort(),
    themes,
    plugins,
    uploadsEstimate: {
      yearFolders: uploadYears,
      estimatedFiles,
      estimatedSizeMB: Number((estimatedBytes / (1024 * 1024)).toFixed(2))
    },
    backupCandidates
  });
}

async function pullDirRecursive(client, remoteDir, localDir, { dedupeThumbnails = false, keepSet = null, stats }) {
  const entries = (await safeList(client, remoteDir)) || [];
  fs.mkdirSync(localDir, { recursive: true });
  for (const item of entries) {
    if (item.name === '.' || item.name === '..' || item.name === 'node_modules' || item.name === '.git') continue;
    const remotePath = joinRemote(remoteDir, item.name);
    const localPath = path.join(localDir, item.name);
    if (item.isDirectory) {
      await pullDirRecursive(client, remotePath, localPath, { dedupeThumbnails, keepSet, stats });
    } else {
      if (dedupeThumbnails && isWpGeneratedThumbnail(item.name)) {
        const relKey = remotePath.replace(/^.*\/wp-content\/uploads\//i, '');
        if (!keepSet || !keepSet.has(relKey)) {
          stats.skippedThumbnails += 1;
          continue;
        }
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

function parseArgs(argv) {
  const command = argv[2];
  const args = { command, dedupeThumbnails: false };
  for (let i = 3; i < argv.length; i += 1) {
    const a = argv[i];
    if (a === '--env') args.env = argv[++i];
    else if (a === '--out') args.out = argv[++i];
    else if (a === '--remote') args.remote = argv[++i];
    else if (a === '--dest') args.dest = argv[++i];
    else if (a === '--manifest') args.manifest = argv[++i];
    else if (a === '--dedupe-thumbnails') args.dedupeThumbnails = true;
    else if (a === '--help' || a === '-h') args.help = true;
  }
  return args;
}

async function main() {
  const args = parseArgs(process.argv);
  if (!args.command || args.help || args.command === '--help') {
    console.log([
      'WPReplica Read-Only FTP / FTPS / SFTP Inspector',
      '',
      'Commands (ALL strictly read-only):',
      '  test       --env .wpreplica/.env.local',
      '  triage     --env .wpreplica/.env.local --out .wpreplica/manifests/triage-summary.json',
      '  read-file  --env .wpreplica/.env.local --remote wp-config.php --out .wpreplica/tmp/wp-config.php',
      '  pull-dir   --env .wpreplica/.env.local --remote wp-content/themes/<slug> --dest .wpreplica/source/theme/<slug>',
      '  sync-media --env .wpreplica/.env.local --dest .wpreplica/source/uploads [--manifest media-manifest.json] [--dedupe-thumbnails]'
    ].join('\n'));
    process.exit(0);
  }

  const env = loadEnvFile(args.env || '.wpreplica/.env.local');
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
      const stats = { downloaded: 0, resumedExisting: 0, skippedThumbnails: 0, bytes: 0 };
      await pullDirRecursive(client, joinRemote(root, args.remote), args.dest, { stats });
      result = { remote: args.remote, dest: args.dest, stats };
    } else if (args.command === 'sync-media') {
      if (!args.dest) throw new Error('sync-media requires --dest');
      let keepSet = null;
      if (args.manifest && fs.existsSync(args.manifest)) {
        const m = JSON.parse(fs.readFileSync(args.manifest, 'utf8'));
        keepSet = new Set((m.referencedThumbnails || []).map(String));
      }
      const stats = { downloaded: 0, resumedExisting: 0, skippedThumbnails: 0, bytes: 0 };
      await pullDirRecursive(client, joinRemote(root, 'wp-content/uploads'), args.dest, {
        dedupeThumbnails: args.dedupeThumbnails,
        keepSet,
        stats
      });
      result = { dest: args.dest, dedupeThumbnails: args.dedupeThumbnails, stats };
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
    await client.close();
  }
}

if (import.meta.url === pathToFileURL(process.argv[1] || '').href) {
  main().catch((err) => {
    console.error(`Error: ${err.message}`);
    process.exit(1);
  });
}
