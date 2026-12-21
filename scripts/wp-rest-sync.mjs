#!/usr/bin/env node
/**
 * WPReplica Hybrid SQL + Live WordPress REST API & <head> SEO Reconciler (wpreplica-rest-sync).
 *
 * Strictly READ-ONLY (HTTP GET only).
 * Solves stale SQL snapshots on localhost-only shared hosting by combining:
 * - Private SQL-only data (users + legacy hashes, CF7/Gravity forms, redirects, SMTP, comments, options)
 * - Live public `/wp-json/wp/v2/{pages,posts,categories,tags,media}` collections (paginated)
 * - Live rendered HTML `<head>` metadata (`<title>`, `meta description`, `canonical`, `hreflang`, JSON-LD)
 */

import fs from 'node:fs';
import path from 'node:path';
import { isMainEntrypoint, normalizeRouteList, parseStrictInt, requireFlagValue } from './lib/cli-utils.mjs';
import { scrubSecrets, scrubString } from './lib/secret-scrubber.mjs';

export function parseLocaleUrls(raw, existing = {}) {
  const result = { ...existing };
  for (const entry of String(raw || '').split(',')) {
    const trimmed = entry.trim();
    if (!trimmed) continue;
    const eqIdx = trimmed.indexOf('=');
    if (eqIdx === -1) {
      throw new Error(`Invalid --locale-urls entry "${trimmed}" (expected <lang>=<url>)`);
    }
    const lang = trimmed.slice(0, eqIdx).trim().toLowerCase();
    const rawUrl = trimmed.slice(eqIdx + 1).trim();
    if (!/^[a-z0-9_-]+$/.test(lang)) {
      throw new Error(`Invalid locale code "${lang}" in --locale-urls entry "${trimmed}"`);
    }
    let parsed;
    try {
      parsed = new URL(rawUrl);
    } catch {
      throw new Error(`Invalid URL "${rawUrl}" for locale "${lang}" in --locale-urls`);
    }
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
      throw new Error(`Unsupported protocol "${parsed.protocol}" for locale "${lang}" in --locale-urls (expected http or https)`);
    }
    result[lang] = parsed.toString().replace(/\/+$/, '');
  }
  return result;
}

export function parseArgs(argv) {
  const args = {
    out: '.wpreplica/manifests',
    sqlManifests: '.wpreplica/manifests',
    routes: [],
    langs: [],
    postTypes: [],
    maxHeadRoutes: 60,
    timeoutMs: 45_000,
    retries: 2,
    concurrency: 1,
    localeUrls: {}
  };
  for (let i = 2; i < argv.length; i += 1) {
    const a = argv[i];
    if (a === '--url') { args.url = requireFlagValue(argv, i, a); i += 1; }
    else if (a === '--sql-manifests') { args.sqlManifests = requireFlagValue(argv, i, a); i += 1; }
    else if (a === '--out') { args.out = requireFlagValue(argv, i, a); i += 1; }
    else if (a === '--routes') { args.routesFile = requireFlagValue(argv, i, a); i += 1; }
    else if (a === '--route') { args.routes.push(requireFlagValue(argv, i, a)); i += 1; }
    else if (a === '--langs') {
      args.langs.push(...requireFlagValue(argv, i, a).split(',').map((s) => s.trim()).filter(Boolean));
      i += 1;
    } else if (a === '--locale-urls') {
      args.localeUrls = parseLocaleUrls(requireFlagValue(argv, i, a), args.localeUrls);
      i += 1;
    } else if (a === '--post-types') {
      args.postTypes.push(...requireFlagValue(argv, i, a).split(',').map((s) => s.trim()).filter(Boolean));
      i += 1;
    } else if (a === '--max-head-routes') {
      const n = Number.parseInt(requireFlagValue(argv, i, a), 10);
      if (!Number.isFinite(n) || n < 0) throw new Error('--max-head-routes must be a non-negative integer');
      args.maxHeadRoutes = n;
      i += 1;
    } else if (a === '--timeout-ms') {
      args.timeoutMs = parseStrictInt(requireFlagValue(argv, i, a), '--timeout-ms', { min: 100, max: 600_000 });
      i += 1;
    } else if (a === '--retries') {
      args.retries = parseStrictInt(requireFlagValue(argv, i, a), '--retries', { min: 0, max: 10 });
      i += 1;
    } else if (a === '--concurrency') {
      args.concurrency = parseStrictInt(requireFlagValue(argv, i, a), '--concurrency', { min: 1, max: 16 });
      i += 1;
    } else if (a === '--help' || a === '-h') { args.help = true; }
    else { throw new Error(`Unknown flag: ${a}`); }
  }
  return args;
}

function sleepMs(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

export async function fetchWithRetry(
  url,
  fetchOptions = {},
  { timeoutMs = 45_000, retries = 2, baseDelayMs = 500, fetchImpl = fetch } = {}
) {
  const maxAttempts = Math.max(0, retries) + 1;
  let lastError;
  for (let attempt = 0; attempt < maxAttempts; attempt += 1) {
    try {
      const res = await fetchImpl(url, {
        ...fetchOptions,
        signal: AbortSignal.timeout(timeoutMs)
      });
      const retryableStatus = res.status === 429 || (res.status >= 500 && res.status <= 599);
      if (!retryableStatus || attempt === maxAttempts - 1) {
        return res;
      }
      const retryAfterRaw = res.headers?.get?.('retry-after');
      const retryAfterSec = retryAfterRaw && /^\d+(?:\.\d+)?$/.test(retryAfterRaw.trim())
        ? Number.parseFloat(retryAfterRaw.trim())
        : null;
      await res.body?.cancel?.().catch(() => {});
      const delay = retryAfterSec !== null
        ? Math.min(30_000, Math.round(retryAfterSec * 1000))
        : Math.min(30_000, baseDelayMs * (2 ** attempt));
      if (delay > 0) await sleepMs(delay);
    } catch (err) {
      lastError = err;
      if (attempt === maxAttempts - 1) throw err;
      const delay = Math.min(30_000, baseDelayMs * (2 ** attempt));
      if (delay > 0) await sleepMs(delay);
    }
  }
  throw lastError;
}

export async function runWithConcurrency(items, concurrency, worker) {
  const list = Array.from(items || []);
  const limit = Math.max(1, Math.min(limitVal(concurrency), list.length || 1));
  const results = new Array(list.length);
  let nextIdx = 0;

  async function pump() {
    while (nextIdx < list.length) {
      const idx = nextIdx;
      nextIdx += 1;
      results[idx] = await worker(list[idx], idx);
    }
  }

  const runners = Array.from({ length: limit }, () => pump());
  await Promise.all(runners);
  return results;
}

function limitVal(n) {
  return Number.isFinite(n) && n >= 1 ? Math.floor(n) : 1;
}

export function buildSyncTargets({ baseUrl, langs = [], localeUrls = {}, sqlTranslations = null }) {
  const entries = Object.entries(localeUrls || {});
  if (entries.length > 0) {
    return entries.map(([lang, url]) => ({
      lang,
      baseUrl: String(url).replace(/\/+$/, ''),
      useLangQueryParam: false
    }));
  }
  const cleanBaseUrl = String(baseUrl || '').replace(/\/+$/, '');
  const langsToQuery = Array.isArray(langs) && langs.length > 0
    ? langs
    : (Array.isArray(sqlTranslations?.languages) && sqlTranslations.languages.length > 0
      ? sqlTranslations.languages.map((l) => l.slug || l).filter(Boolean)
      : [null]);
  return langsToQuery.map((lang) => ({
    lang,
    baseUrl: cleanBaseUrl,
    useLangQueryParam: Boolean(lang)
  }));
}

function decodeHtmlEntities(str) {
  return String(str || '')
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#0*39;|&apos;/g, "'")
    .replace(/&#8211;/g, '–')
    .replace(/&#8212;/g, '—')
    .replace(/&#8217;/g, '’')
    .trim();
}

function parseTagAttributes(attrString) {
  const attrs = Object.create(null);
  const re = /([a-zA-Z0-9_:-]+)\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>`]+))/g;
  let m;
  while ((m = re.exec(attrString)) !== null) {
    attrs[m[1].toLowerCase()] = decodeHtmlEntities(m[2] ?? m[3] ?? m[4] ?? '');
  }
  return attrs;
}

/**
 * Pure deterministic extractor for HTML `<head>` SEO metadata:
 * `<title>`, `<meta name="description">`, `<meta name="robots">`, OpenGraph tags,
 * `<link rel="canonical">`, `<link rel="alternate" hreflang="...">`, and JSON-LD scripts.
 */
export function extractHeadMetadata(html, route = '/') {
  const text = String(html || '');
  const headMatch = text.match(/<head\b[^>]*>([\s\S]*?)<\/head>/i);
  const head = headMatch ? headMatch[1] : text.slice(0, 65_536);

  const titleMatch = head.match(/<title\b[^>]*>([\s\S]*?)<\/title>/i);
  const title = titleMatch ? decodeHtmlEntities(titleMatch[1].replace(/\s+/g, ' ')) : null;

  let description = null;
  let robots = null;
  const openGraph = {};

  for (const m of head.matchAll(/<meta\b([^>]*?)\/?>/gi)) {
    const attrs = parseTagAttributes(m[1]);
    const name = (attrs.name || '').toLowerCase();
    const prop = (attrs.property || '').toLowerCase();
    if (name === 'description' && attrs.content) description = attrs.content;
    else if (name === 'robots' && attrs.content) robots = attrs.content;
    else if (prop.startsWith('og:') && attrs.content) openGraph[prop] = attrs.content;
  }

  let canonical = null;
  const hreflang = [];
  for (const m of head.matchAll(/<link\b([^>]*?)\/?>/gi)) {
    const attrs = parseTagAttributes(m[1]);
    const rel = (attrs.rel || '').toLowerCase().split(/\s+/);
    if (rel.includes('canonical') && attrs.href) {
      canonical = attrs.href;
    } else if (rel.includes('alternate') && attrs.hreflang && attrs.href) {
      hreflang.push({ lang: attrs.hreflang, href: attrs.href });
    }
  }

  const jsonLd = [];
  for (const m of head.matchAll(/<script\b([^>]*)>([\s\S]*?)<\/script>/gi)) {
    const attrs = parseTagAttributes(m[1]);
    if ((attrs.type || '').toLowerCase().includes('ld+json')) {
      const rawJson = m[2].trim();
      if (!rawJson) continue;
      try {
        jsonLd.push(JSON.parse(rawJson));
      } catch {
        jsonLd.push({ rawParseError: true, snippet: rawJson.slice(0, 200) });
      }
    }
  }

  const htmlLangMatch = text.match(/<html\b[^>]*\blang=["']([^"']+)["']/i);

  return scrubSecrets({
    route,
    htmlLang: htmlLangMatch ? htmlLangMatch[1] : null,
    title,
    description,
    robots,
    canonical,
    hreflang,
    openGraph: Object.keys(openGraph).length > 0 ? openGraph : undefined,
    jsonLd
  });
}

function normalizeRestItem(item, type) {
  let routePath = null;
  if (item.link) {
    try {
      const u = new URL(item.link);
      routePath = u.pathname || '/';
    } catch {
      routePath = null;
    }
  }
  return {
    legacyWpId: item.id,
    postType: item.type || type,
    slug: item.slug,
    status: item.status || 'publish',
    route: routePath,
    title: decodeHtmlEntities(item.title?.rendered || ''),
    excerpt: item.excerpt?.rendered || '',
    content: item.content?.rendered || '',
    parentId: item.parent ?? 0,
    featuredImageId: item.featured_media || null,
    template: item.template || 'default',
    lang: item.lang || null,
    translations: item.translations || undefined,
    publishedAt: item.date_gmt || item.date || null,
    modifiedAt: item.modified_gmt || item.modified || null,
    source: 'wp-rest-api'
  };
}

/**
 * Pure reconciliation between SQL-extracted items and live WP REST API items.
 * Live REST wins for newer modified dates or pages/posts missing from an older SQL dump,
 * while retaining SQL-only records (e.g. drafts, private items, builder metadata) cleanly.
 */
export function reconcileSqlAndRest(sqlItems, restItems, itemType = 'page') {
  const sqlById = new Map((sqlItems || []).map((it) => [Number(it.legacyWpId), it]));
  const merged = new Map(sqlById);

  const addedInLive = [];
  const updatedInLive = [];
  const restIds = new Set();

  for (const raw of restItems || []) {
    const live = raw.source === 'wp-rest-api' ? raw : normalizeRestItem(raw, itemType);
    const id = Number(live.legacyWpId);
    restIds.add(id);

    const existing = sqlById.get(id);
    if (!existing) {
      addedInLive.push({ legacyWpId: id, slug: live.slug, route: live.route, title: live.title });
      merged.set(id, live);
    } else {
      const sqlMod = String(existing.modifiedAt || '').replace('T', ' ').slice(0, 19);
      const liveMod = String(live.modifiedAt || '').replace('T', ' ').slice(0, 19);
      const contentChanged = liveMod > sqlMod || (live.title && live.title !== existing.title);
      if (contentChanged) {
        updatedInLive.push({
          legacyWpId: id,
          slug: live.slug,
          route: live.route,
          sqlModifiedAt: existing.modifiedAt || null,
          liveModifiedAt: live.modifiedAt || null
        });
      }
      // Preserve SQL-only metadata (`elementorData`, `customFields`, `builder`, `template`)
      // while adopting live rendered title/content/route/modifiedAt when newer
      merged.set(id, {
        ...existing,
        ...(contentChanged ? {
          title: live.title || existing.title,
          slug: live.slug || existing.slug,
          content: live.content || existing.content,
          excerpt: live.excerpt ?? existing.excerpt,
          featuredImageId: live.featuredImageId ?? existing.featuredImageId,
          modifiedAt: live.modifiedAt || existing.modifiedAt
        } : {}),
        liveRoute: live.route || existing.liveRoute || null,
        liveSynced: true
      });
    }
  }

  const onlyInSql = [];
  for (const [id, item] of sqlById.entries()) {
    if (item.status === 'publish' && !restIds.has(id)) {
      onlyInSql.push({ legacyWpId: id, slug: item.slug, title: item.title });
    }
  }

  return {
    items: Array.from(merged.values()),
    diff: {
      sqlCount: sqlById.size,
      liveRestCount: restIds.size,
      addedInLiveCount: addedInLive.length,
      updatedInLiveCount: updatedInLive.length,
      onlyInSqlPublishedCount: onlyInSql.length,
      addedInLive,
      updatedInLive,
      onlyInSql
    }
  };
}

async function fetchPaginatedWpRest(baseUrl, endpoint, { lang = null, timeoutMs = 45_000, retries = 2 } = {}) {
  const items = [];
  let page = 1;
  let totalPages = 1;
  const maxPages = 50;

  while (page <= totalPages && page <= maxPages) {
    const sep = endpoint.includes('?') ? '&' : '?';
    const langParam = lang ? `&lang=${encodeURIComponent(lang)}` : '';
    const url = `${baseUrl}/wp-json/wp/v2/${endpoint}${sep}per_page=100&page=${page}${langParam}`;
    const res = await fetchWithRetry(
      url,
      { headers: { Accept: 'application/json', 'User-Agent': 'WPReplica-RestSync/1.4 (read-only)' } },
      { timeoutMs, retries }
    );
    if (res.status === 400 || res.status === 404 || res.status === 401 || res.status === 403) {
      return { ok: false, status: res.status, items };
    }
    if (!res.ok) {
      throw new Error(`WP REST request failed (${res.status}) for ${scrubString(url)}`);
    }
    const headerTotal = Number.parseInt(res.headers.get('x-wp-totalpages') || '1', 10);
    if (Number.isFinite(headerTotal) && headerTotal > 0) totalPages = headerTotal;
    const batch = await res.json();
    if (!Array.isArray(batch) || batch.length === 0) break;
    items.push(...batch);
    page += 1;
  }
  return { ok: true, status: 200, items };
}

function readJsonIfExists(filePath, fallback) {
  if (!filePath || !fs.existsSync(filePath)) return fallback;
  try {
    return JSON.parse(fs.readFileSync(filePath, 'utf8'));
  } catch {
    return fallback;
  }
}

async function main() {
  const args = parseArgs(process.argv);
  const hasLocaleUrls = Object.keys(args.localeUrls).length > 0;
  if (args.help || (!args.url && !hasLocaleUrls)) {
    console.log([
      'WPReplica Hybrid SQL + Live WP REST API & <head> SEO Reconciler (wpreplica-rest-sync)',
      '',
      'Usage:',
      '  wpreplica-rest-sync --url <https://site.com> [--sql-manifests .wpreplica/manifests]',
      '                      [--out .wpreplica/manifests] [--routes .wpreplica/manifests/routes.json]',
      '                      [--langs es,en] [--locale-urls "es=https://site.es,en=https://site.co.uk"]',
      '                      [--post-types product,portfolio] [--max-head-routes 60]',
      '                      [--timeout-ms 45000] [--retries 2] [--concurrency 1]'
    ].join('\n'));
    process.exit(args.help ? 0 : 1);
  }

  const baseUrl = (args.url || Object.values(args.localeUrls)[0]).replace(/\/+$/, '');
  const sqlPages = readJsonIfExists(path.join(args.sqlManifests, 'pages.json'), []);
  const sqlPosts = readJsonIfExists(path.join(args.sqlManifests, 'posts.json'), []);
  const sqlMedia = readJsonIfExists(path.join(args.sqlManifests, 'media-manifest.json'), { items: [] });
  const sqlRoutesRaw = readJsonIfExists(args.routesFile || path.join(args.sqlManifests, 'routes.json'), { routes: [] });
  const sqlTranslations = readJsonIfExists(path.join(args.sqlManifests, 'translations.json'), null);

  const targets = buildSyncTargets({
    baseUrl,
    langs: args.langs,
    localeUrls: args.localeUrls,
    sqlTranslations
  });

  const fetchCollectionAllLangs = async (endpoint) => {
    const byId = new Map();
    let anyOk = false;
    let lastStatus = null;
    const responses = await runWithConcurrency(targets, args.concurrency, async (target) => {
      const r = await fetchPaginatedWpRest(target.baseUrl, endpoint, {
        lang: target.useLangQueryParam ? target.lang : null,
        timeoutMs: args.timeoutMs,
        retries: args.retries
      });
      return { target, r };
    });
    for (const { target, r } of responses) {
      lastStatus = r.status;
      if (r.ok) {
        anyOk = true;
        for (const it of r.items) {
          const tagged = target.lang && !it.lang ? { ...it, lang: target.lang } : it;
          byId.set(tagged.id, tagged);
        }
      }
    }
    return { ok: anyOk, status: lastStatus, items: Array.from(byId.values()) };
  };

  const livePagesRes = await fetchCollectionAllLangs('pages');
  const livePostsRes = await fetchCollectionAllLangs('posts');
  const liveCatsRes = await fetchCollectionAllLangs('categories');
  const liveTagsRes = await fetchCollectionAllLangs('tags');
  const liveMediaRes = await fetchCollectionAllLangs('media');

  const customCollections = {};
  for (const cpt of args.postTypes) {
    const res = await fetchCollectionAllLangs(cpt);
    if (res.ok) customCollections[cpt] = res.items.map((it) => normalizeRestItem(it, cpt));
  }

  const pagesReconciled = reconcileSqlAndRest(sqlPages, livePagesRes.items, 'page');
  const postsReconciled = reconcileSqlAndRest(sqlPosts, livePostsRes.items, 'post');

  // Build union of routes from SQL + live REST + CLI args
  const discoveredRoutes = normalizeRouteList([
    ...normalizeRouteList(sqlRoutesRaw),
    ...normalizeRouteList(args.routes),
    ...pagesReconciled.items.map((p) => p.liveRoute || p.route).filter(Boolean),
    ...postsReconciled.items.map((p) => p.liveRoute || p.route).filter(Boolean)
  ]);

  // Build <head> extraction tasks respecting multi-domain WPML localeUrls when configured
  const headTasks = [];
  const seenHeadKeys = new Set();
  const pushHeadTask = (targetBaseUrl, routePath, locale = null) => {
    const cleanBase = String(targetBaseUrl || baseUrl).replace(/\/+$/, '');
    const cleanRoute = routePath.startsWith('/') ? routePath : `/${routePath}`;
    const key = `${cleanBase}${cleanRoute}`;
    if (seenHeadKeys.has(key)) return;
    seenHeadKeys.add(key);
    headTasks.push({ baseUrl: cleanBase, routePath: cleanRoute, locale });
  };

  if (hasLocaleUrls) {
    const localeOriginMap = new Map();
    for (const [lang, locUrl] of Object.entries(args.localeUrls)) {
      pushHeadTask(locUrl, '/', lang);
      try {
        localeOriginMap.set(new URL(locUrl).origin, { lang, baseUrl: locUrl });
      } catch { /* ignore */ }
    }
    const routeLocaleByPath = new Map();
    for (const item of [...livePagesRes.items, ...livePostsRes.items]) {
      let itemRoute = null;
      let originMatch = null;
      if (item.link) {
        try {
          const u = new URL(item.link);
          itemRoute = `${u.pathname}${u.search}` || '/';
          originMatch = localeOriginMap.get(u.origin) || null;
        } catch { /* ignore */ }
      }
      if (!originMatch && item.lang && args.localeUrls[String(item.lang).toLowerCase()]) {
        const langKey = String(item.lang).toLowerCase();
        originMatch = { lang: langKey, baseUrl: args.localeUrls[langKey] };
      }
      if (itemRoute && originMatch) {
        pushHeadTask(originMatch.baseUrl, itemRoute, originMatch.lang);
        routeLocaleByPath.set(itemRoute, originMatch);
      }
    }
    for (const item of [...pagesReconciled.items, ...postsReconciled.items]) {
      const r = item.liveRoute || item.route;
      const langKey = String(item.lang || item.language || '').toLowerCase();
      if (r && langKey && args.localeUrls[langKey]) {
        pushHeadTask(args.localeUrls[langKey], r, langKey);
        if (!routeLocaleByPath.has(r)) routeLocaleByPath.set(r, { lang: langKey, baseUrl: args.localeUrls[langKey] });
      }
    }
    for (const routePath of discoveredRoutes) {
      const match = routeLocaleByPath.get(routePath);
      pushHeadTask(match ? match.baseUrl : baseUrl, routePath, match ? match.lang : null);
    }
  } else {
    for (const routePath of discoveredRoutes) {
      pushHeadTask(baseUrl, routePath, null);
    }
  }

  // Fetch live HTML <head> metadata (including discovering extra hreflang alternates)
  const hreflangDiscovered = new Set();
  const headResults = await runWithConcurrency(
    headTasks.slice(0, args.maxHeadRoutes),
    args.concurrency,
    async (task) => {
      try {
        const res = await fetchWithRetry(
          `${task.baseUrl}${task.routePath}`,
          { headers: { Accept: 'text/html', 'User-Agent': 'WPReplica-RestSync/1.4 (read-only)' } },
          { timeoutMs: args.timeoutMs, retries: args.retries }
        );
        if (!res.ok) return null;
        const html = await res.text();
        const meta = extractHeadMetadata(html, task.routePath);
        if (hasLocaleUrls) {
          meta.baseUrl = scrubString(task.baseUrl);
          if (task.locale) meta.locale = task.locale;
        }
        return meta;
      } catch {
        // Non-fatal: record what succeeded
        return null;
      }
    }
  );
  const seoHeadLive = headResults.filter(Boolean);
  for (const meta of seoHeadLive) {
    for (const alt of meta.hreflang || []) {
      if (alt.href) hreflangDiscovered.add(alt.href);
    }
  }

  const finalRoutes = normalizeRouteList([...discoveredRoutes, ...hreflangDiscovered]);

  fs.mkdirSync(args.out, { recursive: true });
  const writeJson = (name, data) => {
    fs.writeFileSync(path.join(args.out, name), `${JSON.stringify(scrubSecrets(data), null, 2)}\n`, 'utf8');
  };

  writeJson('pages-live.json', pagesReconciled.items);
  writeJson('posts-live.json', postsReconciled.items);
  writeJson('taxonomies-live.json', { categories: liveCatsRes.items, tags: liveTagsRes.items });
  writeJson('media-live.json', {
    sqlTotal: (sqlMedia.items || []).length,
    liveRestTotal: liveMediaRes.items.length,
    items: liveMediaRes.items.map((m) => ({
      legacyWpId: m.id,
      slug: m.slug,
      mimeType: m.mime_type,
      sourceUrl: m.source_url,
      altText: m.alt_text || '',
      title: decodeHtmlEntities(m.title?.rendered || ''),
      width: m.media_details?.width ?? null,
      height: m.media_details?.height ?? null,
      attachedFile: m.media_details?.file || null
    }))
  });
  if (Object.keys(customCollections).length > 0) {
    writeJson('cpts-live.json', customCollections);
  }
  writeJson('seo-head-live.json', seoHeadLive);
  writeJson('routes-live.json', { generatedAt: new Date().toISOString(), routes: finalRoutes });

  const report = {
    syncedAt: new Date().toISOString(),
    baseUrl: scrubString(baseUrl),
    timeoutMs: args.timeoutMs,
    retries: args.retries,
    concurrency: args.concurrency,
    ...(hasLocaleUrls ? { localeUrls: args.localeUrls } : {}),
    restApiStatus: {
      pages: { ok: livePagesRes.ok, status: livePagesRes.status, count: livePagesRes.items.length },
      posts: { ok: livePostsRes.ok, status: livePostsRes.status, count: livePostsRes.items.length },
      categories: { ok: liveCatsRes.ok, status: liveCatsRes.status, count: liveCatsRes.items.length },
      tags: { ok: liveTagsRes.ok, status: liveTagsRes.status, count: liveTagsRes.items.length },
      media: { ok: liveMediaRes.ok, status: liveMediaRes.status, count: liveMediaRes.items.length }
    },
    reconciliation: {
      pages: pagesReconciled.diff,
      posts: postsReconciled.diff
    },
    routesLiveCount: finalRoutes.length,
    seoHeadExtractedCount: seoHeadLive.length,
    preservedSqlOnlyManifests: ['users.json', 'forms.json', 'smtp.json', 'redirects.json', 'comments.json', 'site-options.json']
  };
  writeJson('rest-sync-report.json', report);

  console.log(`Reconciled live WP REST API + <head> SEO into ${args.out}:`);
  console.log(JSON.stringify({
    pagesAddedInLive: pagesReconciled.diff.addedInLiveCount,
    pagesUpdatedInLive: pagesReconciled.diff.updatedInLiveCount,
    postsAddedInLive: postsReconciled.diff.addedInLiveCount,
    postsUpdatedInLive: postsReconciled.diff.updatedInLiveCount,
    seoHeadExtracted: seoHeadLive.length,
    routesLiveCount: finalRoutes.length
  }, null, 2));
}

if (isMainEntrypoint(import.meta.url)) {
  main().catch((err) => {
    console.error(`Error: ${err.message}`);
    process.exit(1);
  });
}
