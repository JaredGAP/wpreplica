import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import {
  buildSyncTargets,
  extractHeadMetadata,
  fetchWithRetry,
  parseArgs,
  parseLocaleUrls,
  reconcileSqlAndRest,
  runWithConcurrency
} from '../scripts/wp-rest-sync.mjs';

test('extractHeadMetadata parses title, description, canonical, ES/EN hreflang, OpenGraph, and JSON-LD cleanly', () => {
  const html = `<!doctype html>
  <html lang="es-ES">
    <head>
      <title>Acme Orchard &amp; Fresh Harvest</title>
      <meta name="description" content="Organic fruit cooperative.">
      <meta name="robots" content="index, follow">
      <meta property="og:title" content="Acme Orchard">
      <link rel="canonical" href="https://example.com/nosotros/" />
      <link rel="alternate" hreflang="es" href="https://example.com/nosotros/" />
      <link rel="alternate" hreflang="en" href="https://example.com/en/about-us/" />
      <script type="application/ld+json">{"@context":"https://schema.org","@type":"Organization","name":"Acme Orchard"}</script>
    </head>
    <body><h1>Hola</h1></body>
  </html>`;

  const meta = extractHeadMetadata(html, '/nosotros');
  assert.equal(meta.htmlLang, 'es-ES');
  assert.equal(meta.title, 'Acme Orchard & Fresh Harvest');
  assert.equal(meta.canonical, 'https://example.com/nosotros/');
  assert.equal(meta.hreflang.length, 2);
  assert.deepEqual(meta.hreflang[1], { lang: 'en', href: 'https://example.com/en/about-us/' });
  assert.equal(meta.openGraph['og:title'], 'Acme Orchard');
  assert.equal(meta.jsonLd[0]['@type'], 'Organization');
});

test('reconcileSqlAndRest adopts newer live WP REST content while preserving SQL builder metadata', () => {
  const sqlPages = [
    {
      legacyWpId: 10,
      slug: 'nosotros',
      title: 'Old Title',
      status: 'publish',
      template: 'page-about.php',
      elementorData: [{ id: 'el1' }],
      modifiedAt: '2025-01-01 10:00:00'
    },
    {
      legacyWpId: 99,
      slug: 'removed-in-live',
      title: 'Archived Page',
      status: 'publish',
      modifiedAt: '2024-06-01 10:00:00'
    }
  ];

  const restPages = [
    {
      id: 10,
      slug: 'nosotros',
      status: 'publish',
      link: 'https://example.com/nosotros/',
      title: { rendered: 'Updated Live Title' },
      content: { rendered: '<p>Fresh copy</p>' },
      modified_gmt: '2026-04-15T12:00:00'
    },
    {
      id: 25,
      slug: 'about-us',
      status: 'publish',
      link: 'https://example.com/en/about-us/',
      title: { rendered: 'About Us' },
      content: { rendered: '<p>New EN page added after SQL dump</p>' },
      modified_gmt: '2026-05-01T08:00:00'
    }
  ];

  const res = reconcileSqlAndRest(sqlPages, restPages, 'page');
  assert.equal(res.diff.addedInLiveCount, 1);
  assert.equal(res.diff.updatedInLiveCount, 1);
  assert.equal(res.diff.onlyInSqlPublishedCount, 1);

  const updated = res.items.find((p) => p.legacyWpId === 10);
  assert.equal(updated.title, 'Updated Live Title');
  assert.equal(updated.template, 'page-about.php'); // preserved from SQL!
  assert.deepEqual(updated.elementorData, [{ id: 'el1' }]); // preserved from SQL!

  const added = res.items.find((p) => p.legacyWpId === 25);
  assert.equal(added.route, '/en/about-us/');
  assert.equal(added.source, 'wp-rest-api');
});

test('wp-rest-sync parseArgs parses langs, post-types, and max-head-routes cleanly', () => {
  const args = parseArgs([
    'node', 'wp-rest-sync.mjs',
    '--url', 'https://example.com',
    '--langs', 'es,en',
    '--post-types', 'fruit,news',
    '--max-head-routes', '25'
  ]);
  assert.deepEqual(args.langs, ['es', 'en']);
  assert.deepEqual(args.postTypes, ['fruit', 'news']);
  assert.equal(args.maxHeadRoutes, 25);
  assert.equal(args.timeoutMs, 45_000);
  assert.equal(args.retries, 2);
  assert.equal(args.concurrency, 1);
  assert.deepEqual(args.localeUrls, {});
});

test('wp-rest-sync parses --locale-urls, --timeout-ms, --retries, --concurrency and builds multi-domain targets without ?lang=', () => {
  const args = parseArgs([
    'node', 'wp-rest-sync.mjs',
    '--url', 'https://www.unexport.es',
    '--locale-urls', 'es=https://www.unexport.es/,en=https://www.unexport.co.uk,de=https://www.unexport.de/',
    '--timeout-ms', '60000',
    '--retries', '3',
    '--concurrency', '2'
  ]);
  assert.equal(args.timeoutMs, 60_000);
  assert.equal(args.retries, 3);
  assert.equal(args.concurrency, 2);
  assert.deepEqual(args.localeUrls, {
    es: 'https://www.unexport.es',
    en: 'https://www.unexport.co.uk',
    de: 'https://www.unexport.de'
  });

  const targets = buildSyncTargets({
    baseUrl: 'https://www.unexport.es',
    langs: ['es', 'en', 'de'],
    localeUrls: args.localeUrls
  });
  assert.deepEqual(targets, [
    { lang: 'es', baseUrl: 'https://www.unexport.es', useLangQueryParam: false },
    { lang: 'en', baseUrl: 'https://www.unexport.co.uk', useLangQueryParam: false },
    { lang: 'de', baseUrl: 'https://www.unexport.de', useLangQueryParam: false }
  ]);

  const singleDomain = buildSyncTargets({ baseUrl: 'https://example.com/', langs: ['es', 'en'] });
  assert.deepEqual(singleDomain, [
    { lang: 'es', baseUrl: 'https://example.com', useLangQueryParam: true },
    { lang: 'en', baseUrl: 'https://example.com', useLangQueryParam: true }
  ]);

  assert.throws(() => parseLocaleUrls('bad-entry'), /expected <lang>=<url>/);
  assert.throws(() => parseLocaleUrls('es=ftp://example.com'), /Unsupported protocol/);
  assert.throws(() => parseArgs(['node', 'wp-rest-sync.mjs', '--url', 'https://example.com', '--timeout-ms', '10']), /between 100 and 600000/);
  assert.throws(() => parseArgs(['node', 'wp-rest-sync.mjs', '--url', 'https://example.com', '--concurrency', '0']), /between 1 and 16/);
});

test('fetchWithRetry retries HTTP 503/429 with backoff, skips retry on 404, and runWithConcurrency enforces limit', async () => {
  let retryHits = 0;
  let notFoundHits = 0;
  const server = http.createServer((req, res) => {
    if (req.url === '/flaky') {
      retryHits += 1;
      if (retryHits === 1) { res.writeHead(503); return res.end('busy'); }
      if (retryHits === 2) { res.writeHead(429, { 'Retry-After': '0' }); return res.end('rate limited'); }
      res.writeHead(200, { 'Content-Type': 'application/json' });
      return res.end(JSON.stringify({ ok: true }));
    }
    if (req.url === '/missing') {
      notFoundHits += 1;
      res.writeHead(404);
      return res.end('not found');
    }
    res.writeHead(200);
    res.end('ok');
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address();
  const base = `http://127.0.0.1:${port}`;
  try {
    const okRes = await fetchWithRetry(`${base}/flaky`, {}, { timeoutMs: 2000, retries: 2, baseDelayMs: 5 });
    assert.equal(okRes.status, 200);
    assert.equal(retryHits, 3);

    const missRes = await fetchWithRetry(`${base}/missing`, {}, { timeoutMs: 2000, retries: 2, baseDelayMs: 5 });
    assert.equal(missRes.status, 404);
    assert.equal(notFoundHits, 1);

    let active = 0;
    let peak = 0;
    const out = await runWithConcurrency([1, 2, 3, 4], 2, async (n) => {
      active += 1;
      if (active > peak) peak = active;
      await new Promise((r) => setTimeout(r, 15));
      active -= 1;
      return n * 10;
    });
    assert.deepEqual(out, [10, 20, 30, 40]);
    assert.ok(peak <= 2);
  } finally {
    server.close();
  }
});
