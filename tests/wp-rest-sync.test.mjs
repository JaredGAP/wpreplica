import test from 'node:test';
import assert from 'node:assert/strict';
import { extractHeadMetadata, parseArgs, reconcileSqlAndRest } from '../scripts/wp-rest-sync.mjs';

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
});
