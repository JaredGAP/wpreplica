import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { PNG } from 'pngjs';
import {
  DEFAULT_OVERLAY_SELECTORS,
  comparePngBuffers,
  evaluateParityRubric,
  normalizeFontToken,
  normalizePrimaryFont,
  parseArgs,
  runAdminMode,
  runAuthMode,
  runFormsMode,
  runSeoMode,
  selectRedirectsForSeoAudit,
  slugifyRoute
} from '../scripts/judge-parity.mjs';

function makeSolidPng(width, height, [r, g, b, a = 255]) {
  const png = new PNG({ width, height });
  for (let i = 0; i < png.data.length; i += 4) {
    png.data[i] = r;
    png.data[i + 1] = g;
    png.data[i + 2] = b;
    png.data[i + 3] = a;
  }
  return PNG.sync.write(png);
}

function startMockServer(handler) {
  return new Promise((resolve) => {
    const server = http.createServer(handler);
    server.listen(0, '127.0.0.1', () => {
      const { port } = server.address();
      resolve({ server, baseUrl: `http://127.0.0.1:${port}` });
    });
  });
}

function readBody(req) {
  return new Promise((resolve) => {
    const chunks = [];
    req.on('data', (c) => chunks.push(c));
    req.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
  });
}

test('comparePngBuffers computes exact overlap diff on white, solid magenta, and differing width+height with zero sentinel collisions', () => {
  const whiteShort = makeSolidPng(40, 40, [255, 255, 255]);
  const whiteTall = makeSolidPng(40, 80, [255, 255, 255]);
  const cmpWhite = comparePngBuffers(whiteTall, whiteShort);
  assert.equal(cmpWhite.heightDeltaPx, 40);
  assert.equal(cmpWhite.similarityPercent, 50);

  // Solid magenta page truncated by 50% MUST ALSO report 50% (zero magenta sentinel collision!)
  const magShort = makeSolidPng(40, 40, [255, 0, 255]);
  const magTall = makeSolidPng(40, 80, [255, 0, 255]);
  assert.equal(comparePngBuffers(magTall, magShort).similarityPercent, 50);

  // Differing width AND height (20x40 vs 40x20 -> 20x20 overlap = 400 of 1600 pixels = 25% exact!)
  const tall = makeSolidPng(20, 40, [37, 99, 235]);
  const wide = makeSolidPng(40, 20, [37, 99, 235]);
  const cmpBoth = comparePngBuffers(tall, wide);
  assert.equal(cmpBoth.widthDeltaPx, 20);
  assert.equal(cmpBoth.heightDeltaPx, 20);
  assert.equal(cmpBoth.similarityPercent, 25);
});

test('comparePngBuffers clamps live-site horizontal overflow to viewport width while still penalizing local overflow', () => {
  // Simulates live WordPress Elementor footer overflowing 1440px viewport by +176px (1616px) vs clean 1440px local clone
  const liveOverflow = makeSolidPng(1616, 40, [240, 245, 250]);
  const localClean = makeSolidPng(1440, 40, [240, 245, 250]);

  const cmp = comparePngBuffers(liveOverflow, localClean, { clipLiveWidth: 1440 });
  assert.equal(cmp.similarityPercent, 100);
  assert.equal(cmp.liveCroppedOverflowPx, 176);
  assert.equal(cmp.widthDeltaPx, 0);

  // Local overflow MUST NEVER be cropped — penalizes similarity strictly!
  const liveClean = makeSolidPng(1440, 40, [240, 245, 250]);
  const localOverflow = makeSolidPng(1616, 40, [240, 245, 250]);
  const cmpLocalBad = comparePngBuffers(liveClean, localOverflow, { clipLiveWidth: 1440 });
  assert.equal(cmpLocalBad.liveCroppedOverflowPx, 0);
  assert.ok(cmpLocalBad.similarityPercent < 90);

  // Rubric MUST PASS clean local clone with live-site overflow and record a non-blocking warning
  const verdict = evaluateParityRubric([
    {
      route: '/',
      viewport: 'desktop',
      similarityPercent: cmp.similarityPercent,
      heightDeltaPx: 0,
      liveSiteHorizontalOverflowPx: 176,
      liveAudit: { horizontalOverflowPx: 176, fonts: { bodyFont: 'Archivo, sans-serif', h1Font: 'Archivo, sans-serif' } },
      localAudit: {
        horizontalOverflowPx: 0,
        fonts: { bodyFont: '"__Archivo_8b9e12", sans-serif', h1Font: '"__Archivo_8b9e12", sans-serif', loadedFonts: ['__Archivo_8b9e12'] },
        consoleErrors: [],
        pageErrors: [],
        brokenImages: [],
        httpFailures: [],
        failedRequests: [],
        stuckInvisibleCount: 0
      }
    }
  ], { minSimilarity: 95, phase: 5 });

  assert.equal(verdict.verdict, 'PASS');
  assert.equal(verdict.warnings.length, 1);
  assert.equal(verdict.warnings[0].type, 'live-site-horizontal-overflow');
  assert.equal(verdict.summary.maxLiveSiteHorizontalOverflowPx, 176);
});

test('next/font generated font names normalize cleanly while real font drift and unloaded fonts still FAIL', () => {
  assert.equal(normalizeFontToken('"__Archivo_8b9e12"'), 'archivo');
  assert.equal(normalizeFontToken('"__Open_Sans_Fallback_a1b2c3"'), 'open sans');
  assert.equal(normalizePrimaryFont('"__Plus_Jakarta_Sans_9a8b7c", sans-serif'), 'plus jakarta sans');
  assert.equal(normalizePrimaryFont("'Archivo', sans-serif"), 'archivo');

  // Matching via next/font + loadedFonts -> PASS
  const passVerdict = evaluateParityRubric([
    {
      route: '/',
      viewport: 'desktop',
      similarityPercent: 98.5,
      liveAudit: { fonts: { bodyFont: '"Open Sans", sans-serif', h1Font: 'Archivo, sans-serif', loadedFonts: ['Open Sans', 'Archivo'] } },
      localAudit: {
        fonts: {
          bodyFont: '"__Open_Sans_12ab34", "__Open_Sans_Fallback_12ab34", sans-serif',
          h1Font: '"__Archivo_8b9e12", sans-serif',
          loadedFonts: ['__Open_Sans_12ab34', '__Archivo_8b9e12']
        },
        horizontalOverflowPx: 0
      }
    }
  ], { minSimilarity: 95, phase: 5 });
  assert.equal(passVerdict.verdict, 'PASS');

  // Declared in CSS as Archivo, but document.fonts only loaded Roboto (unloaded webfont!) -> MUST FAIL
  const unloadedVerdict = evaluateParityRubric([
    {
      route: '/',
      viewport: 'desktop',
      similarityPercent: 98.5,
      liveAudit: { fonts: { bodyFont: 'Archivo, sans-serif', h1Font: 'Archivo, sans-serif', loadedFonts: ['Archivo'] } },
      localAudit: {
        fonts: { bodyFont: 'Archivo, sans-serif', h1Font: 'Archivo, sans-serif', loadedFonts: ['Roboto'] },
        horizontalOverflowPx: 0
      }
    }
  ], { minSimilarity: 95, phase: 5 });
  assert.equal(unloadedVerdict.verdict, 'FAIL');
  assert.ok(unloadedVerdict.defects.some((d) => d.category === 'font-drift'));
});

test('evaluateParityRubric rejects empty results, NaN threshold, font drift, and desktop/tablet overflow', () => {
  const emptyVerdict = evaluateParityRubric([], { minSimilarity: 95, phase: 5 });
  assert.equal(emptyVerdict.verdict, 'FAIL');
  assert.equal(emptyVerdict.defects[0].category, 'empty-audit');

  assert.throws(() => evaluateParityRubric([], { minSimilarity: Number.NaN }), RangeError);
  assert.throws(() => evaluateParityRubric([], { minSimilarity: 150 }), RangeError);

  const driftVerdict = evaluateParityRubric([
    {
      route: '/about',
      viewport: 'tablet',
      similarityPercent: 99.1,
      heightDeltaPx: 0,
      screenshots: { live: 'a.png', local: 'b.png', diff: 'c.png' },
      liveAudit: { fonts: { bodyFont: '"Inter", sans-serif', h1Font: '"Playfair Display", serif' } },
      localAudit: {
        fonts: { bodyFont: 'Arial, sans-serif', h1Font: '"Playfair Display", serif' },
        consoleErrors: [],
        pageErrors: [],
        brokenImages: [],
        httpFailures: [],
        failedRequests: [],
        horizontalOverflowPx: 12,
        stuckInvisibleCount: 0
      }
    }
  ], { minSimilarity: 95, phase: 5 });

  assert.equal(driftVerdict.verdict, 'FAIL');
  const cats = driftVerdict.defects.map((d) => d.category);
  assert.ok(cats.includes('font-drift'));
  assert.ok(cats.includes('horizontal-overflow'));
  assert.ok(driftVerdict.defects.every((d) => d.id.startsWith('DEF-5-') && d.remediation));

  const nanVerdict = evaluateParityRubric([
    {
      route: '/',
      viewport: 'desktop',
      similarityPercent: Number.NaN,
      liveAudit: { fonts: { bodyFont: 'Inter', h1Font: 'Playfair Display' } },
      localAudit: { fonts: { bodyFont: 'Inter', h1Font: null }, consoleErrors: ['boom'] }
    }
  ], { minSimilarity: 95, phase: 5 });
  assert.equal(nanVerdict.verdict, 'FAIL');
  assert.ok(nanVerdict.defects.some((d) => d.category === 'visual-parity'));
  assert.ok(nanVerdict.defects.some((d) => d.category === 'font-drift'));
  assert.ok(nanVerdict.defects.some((d) => d.category === 'console-error'));
});

test('deterministic functional QA modes (auth, seo, forms, admin including runtime upload 200 vs 404 trap) pass & catch defects', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'wpreplica-judge-modes-'));
  const smtpSink = path.join(tmpDir, 'mail-capture.jsonl');
  const redirectsFile = path.join(tmpDir, 'redirects.json');
  fs.writeFileSync(redirectsFile, JSON.stringify([{ from: '/?p=10', to: '/about', status: 301 }]));

  const items = new Map();
  let nextId = 1;
  let serveUploaded = true;
  const uploadedBlobs = new Map();

  const { server, baseUrl } = await startMockServer(async (req, res) => {
    const u = new URL(req.url, 'http://127.0.0.1');
    const authCookie = req.headers.cookie || '';

    if (u.pathname === '/api/auth/login' && req.method === 'POST') {
      const body = JSON.parse(await readBody(req));
      if (body.email === 'admin@site.test' && body.password === 'CorrectPass!') {
        res.writeHead(200, { 'Content-Type': 'application/json', 'Set-Cookie': 'sid=ok123; HttpOnly; Path=/' });
        return res.end(JSON.stringify({ ok: true }));
      }
      res.writeHead(401, { 'Content-Type': 'application/json' });
      return res.end(JSON.stringify({ error: 'invalid' }));
    }
    if (u.pathname === '/api/auth/me') {
      if (authCookie.includes('sid=ok123')) {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        return res.end(JSON.stringify({ email: 'admin@site.test' }));
      }
      res.writeHead(401);
      return res.end();
    }
    if (u.pathname === '/sitemap.xml') {
      res.writeHead(200, { 'Content-Type': 'application/xml' });
      return res.end('<urlset><url><loc>http://localhost/</loc></url></urlset>');
    }
    if (u.pathname === '/robots.txt') {
      res.writeHead(200, { 'Content-Type': 'text/plain' });
      return res.end('User-agent: *\nAllow: /');
    }
    if (u.pathname === '/' && u.search === '?p=10') {
      res.writeHead(301, { Location: '/about' });
      return res.end();
    }
    if (u.pathname === '/' || u.pathname === '/about') {
      res.writeHead(200, { 'Content-Type': 'text/html' });
      return res.end('<html><head><title>Site</title><meta name="description" content="Desc"><link rel="alternate" hreflang="es" href="/"><link rel="alternate" hreflang="en" href="/en/"></head><body>Hi</body></html>');
    }
    if (u.pathname === '/api/forms/contact' && req.method === 'POST') {
      const body = JSON.parse(await readBody(req));
      if (!body.email) { res.writeHead(422); return res.end(); }
      if (body.website) { res.writeHead(200); return res.end(JSON.stringify({ ok: true })); } // silent honeypot drop
      fs.appendFileSync(smtpSink, `${JSON.stringify({ to: 'owner@site.test', from: body.email })}\n`);
      res.writeHead(201, { 'Content-Type': 'application/json' });
      return res.end(JSON.stringify({ ok: true }));
    }
    if (u.pathname === '/api/admin/products') {
      if (!authCookie.includes('sid=ok123')) { res.writeHead(401); return res.end(); }
      if (req.method === 'POST') {
        const body = JSON.parse(await readBody(req));
        const id = nextId++;
        items.set(String(id), { id, ...body });
        res.writeHead(201, { 'Content-Type': 'application/json' });
        return res.end(JSON.stringify({ id }));
      }
      res.writeHead(200, { 'Content-Type': 'application/json' });
      return res.end(JSON.stringify([...items.values()]));
    }
    if (u.pathname.startsWith('/api/admin/products/')) {
      if (!authCookie.includes('sid=ok123')) { res.writeHead(401); return res.end(); }
      const id = u.pathname.split('/').pop();
      if (!items.has(id)) { res.writeHead(404); return res.end(); }
      if (req.method === 'GET') { res.writeHead(200); return res.end(JSON.stringify(items.get(id))); }
      if (req.method === 'PATCH') {
        const patch = JSON.parse(await readBody(req));
        items.set(id, { ...items.get(id), ...patch });
        res.writeHead(200); return res.end(JSON.stringify(items.get(id)));
      }
      if (req.method === 'DELETE') { items.delete(id); res.writeHead(204); return res.end(); }
    }
    if (u.pathname === '/api/admin/upload' && req.method === 'POST') {
      if (!authCookie.includes('sid=ok123')) { res.writeHead(401); return res.end(); }
      await readBody(req);
      uploadedBlobs.set('qa.png', Buffer.from([137, 80, 78, 71]));
      res.writeHead(201, { 'Content-Type': 'application/json' });
      return res.end(JSON.stringify({ url: '/api/uploads/qa.png' }));
    }
    if (u.pathname === '/api/uploads/qa.png') {
      if (serveUploaded && uploadedBlobs.has('qa.png')) {
        res.writeHead(200, { 'Content-Type': 'image/png' });
        return res.end(uploadedBlobs.get('qa.png'));
      }
      res.writeHead(404);
      return res.end();
    }
    res.writeHead(404);
    res.end();
  });

  try {
    const authRes = await runAuthMode({ localBase: baseUrl, email: 'admin@site.test', password: 'CorrectPass!' });
    assert.equal(authRes.verdict, 'PASS');
    assert.ok(authRes.summary.checksExecuted >= 5);

    const seoRes = await runSeoMode({ localBase: baseUrl, liveBase: baseUrl, routes: ['/'], redirectsFile });
    assert.equal(seoRes.verdict, 'PASS');

    const formsRes = await runFormsMode({ localBase: baseUrl, honeypotField: 'website', smtpCaptureFile: smtpSink });
    assert.equal(formsRes.verdict, 'PASS');

    const adminPass = await runAdminMode({ localBase: baseUrl, adminEmail: 'admin@site.test', adminPassword: 'CorrectPass!', uploadPath: '/api/admin/upload' });
    assert.equal(adminPass.verdict, 'PASS');

    // Simulate Next.js `public/` build-time 404 trap -> MUST FAIL with runtime-upload-404!
    serveUploaded = false;
    const adminFail404 = await runAdminMode({ localBase: baseUrl, adminEmail: 'admin@site.test', adminPassword: 'CorrectPass!', uploadPath: '/api/admin/upload' });
    assert.equal(adminFail404.verdict, 'FAIL');
    assert.ok(adminFail404.defects.some((d) => d.category === 'runtime-upload-404'));
  } finally {
    server.close();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('slugifyRoute avoids collisions between /a-b and /a/b', () => {
  assert.equal(slugifyRoute('/'), 'home');
  assert.notEqual(slugifyRoute('/a-b'), slugifyRoute('/a/b'));
});

test('DEFAULT_OVERLAY_SELECTORS includes Jupiter preloaders and evaluateParityRubric reports live defects, per-viewport thresholds, and heightDeltaPx advisories', () => {
  assert.ok(DEFAULT_OVERLAY_SELECTORS.includes('.mk-body-loader-overlay'));
  assert.ok(DEFAULT_OVERLAY_SELECTORS.includes('.mk-page-preloader'));

  const parsed = parseArgs([
    'node', 'judge-parity.mjs',
    '--mode', 'visual',
    '--live', 'https://live.example',
    '--local', 'http://localhost:3000',
    '--min-similarity', '95',
    '--min-similarity-desktop', '94',
    '--min-similarity-tablet', '92',
    '--min-similarity-mobile', '90'
  ]);
  assert.equal(parsed.minSimilarityDesktop, 94);
  assert.equal(parsed.minSimilarityTablet, 92);
  assert.equal(parsed.minSimilarityMobile, 90);

  // Per-viewport thresholds pass clean local clone while emitting live-site warnings only when live is broken & local is clean
  const passVerdict = evaluateParityRubric([
    {
      route: '/',
      viewport: 'desktop',
      similarityPercent: 94.5,
      heightDeltaPx: 12,
      liveAudit: {
        brokenImages: ['https://live.example/404.jpg'],
        consoleErrors: ['TypeError: live script boom'],
        pageErrors: ['Uncaught ReferenceError: wp']
      },
      localAudit: { brokenImages: [], consoleErrors: [], pageErrors: [], horizontalOverflowPx: 0 }
    },
    {
      route: '/',
      viewport: 'tablet',
      similarityPercent: 92.2,
      heightDeltaPx: 8,
      liveAudit: { brokenImages: ['https://live.example/still-broken.jpg'], consoleErrors: [] },
      localAudit: { brokenImages: ['http://localhost:3000/also-broken.jpg'], consoleErrors: ['local err'], horizontalOverflowPx: 0 }
    },
    {
      route: '/',
      viewport: 'mobile',
      similarityPercent: 90.5,
      heightDeltaPx: 4,
      liveAudit: { brokenImages: [], consoleErrors: [] },
      localAudit: { brokenImages: [], consoleErrors: [], pageErrors: [], horizontalOverflowPx: 0 }
    }
  ], {
    minSimilarity: 95,
    minSimilarityByViewport: { desktop: 94, tablet: 92, mobile: 90 },
    phase: 5
  });

  // Desktop passes (94.5 >= 94) with BOTH live warnings; tablet fails only on local errors (no live-site warnings because local also errored!)
  const warningTypes = passVerdict.warnings.map((w) => w.type);
  assert.equal(warningTypes.filter((t) => t === 'live-site-broken-images').length, 1);
  assert.equal(warningTypes.filter((t) => t === 'live-site-runtime-errors').length, 1);
  assert.equal(passVerdict.summary.liveSiteBrokenImagesWarningsCount, 1);
  assert.equal(passVerdict.summary.liveSiteRuntimeErrorsWarningsCount, 1);
  assert.equal(passVerdict.summary.maxHeightDeltaPx, 12);
  assert.equal(passVerdict.defects.some((d) => d.category === 'visual-parity'), false);
  assert.deepEqual(passVerdict.summary.requiredVisualSimilarityByViewport, { desktop: 94, tablet: 92, mobile: 90 });

  // Vertical shift advisory emitted when similarity falls below viewport threshold with a small heightDeltaPx
  const shiftVerdict = evaluateParityRubric([
    {
      route: '/services',
      viewport: 'mobile',
      similarityPercent: 86.4,
      heightDeltaPx: 42,
      liveAudit: { brokenImages: [], consoleErrors: [] },
      localAudit: { brokenImages: [], consoleErrors: [], pageErrors: [], horizontalOverflowPx: 0 }
    }
  ], { minSimilarity: 95, minSimilarityMobile: 91, phase: 5 });
  assert.equal(shiftVerdict.verdict, 'FAIL');
  assert.equal(shiftVerdict.summary.verticalShiftWarningsCount, 1);
  assert.ok(shiftVerdict.warnings.some((w) => w.type === 'vertical-shift-pixelmatch-drop' && w.heightDeltaPx === 42));
  assert.ok(shiftVerdict.summary.advisories.some((a) => a.includes('42px')));

  assert.throws(() => evaluateParityRubric([], { minSimilarity: 95, minSimilarityMobile: 120 }), RangeError);
});

test('selectRedirectsForSeoAudit returns a balanced 70/30 mix of explicit and synthetic redirects and runSeoMode reports counts', async () => {
  const manyRedirects = [
    ...Array.from({ length: 12 }, (_, i) => ({ from: `/old-biz-${i + 1}`, to: `/new-biz-${i + 1}`, status: 301, source: 'redirection-plugin' })),
    ...Array.from({ length: 20 }, (_, i) => ({ from: `/?page_id=${i + 1}`, to: `/page-${i + 1}`, status: 301, source: 'wordpress-page' }))
  ];
  const selected = selectRedirectsForSeoAudit(manyRedirects, 10);
  assert.equal(selected.length, 10);
  assert.equal(selected.filter((r) => !r.from.startsWith('/?page_id=')).length, 7);
  assert.equal(selected.filter((r) => r.from.startsWith('/?page_id=')).length, 3);

  // Backfills unused synthetic quota with remaining explicit rules
  const mostlyExplicit = [
    ...Array.from({ length: 12 }, (_, i) => ({ from: `/old-${i + 1}`, to: `/new-${i + 1}`, status: 301 })),
    { from: '/?p=1', to: '/post-1', status: 301 }
  ];
  const backfilled = selectRedirectsForSeoAudit(mostlyExplicit, 10);
  assert.equal(backfilled.length, 10);
  assert.equal(backfilled.filter((r) => !r.from.startsWith('/?p=')).length, 9);
  assert.equal(backfilled.filter((r) => r.from.startsWith('/?p=')).length, 1);

  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'wpreplica-seo-mix-'));
  const redirFile = path.join(tmpDir, 'redirects.json');
  fs.writeFileSync(redirFile, JSON.stringify(manyRedirects));
  const { server, baseUrl } = await startMockServer((req, res) => {
    const u = new URL(req.url, 'http://127.0.0.1');
    if (u.pathname === '/sitemap.xml') { res.writeHead(200); return res.end('<urlset></urlset>'); }
    if (u.pathname === '/robots.txt') { res.writeHead(200); return res.end('User-agent: *\nAllow: /'); }
    if (u.pathname.startsWith('/old-biz-')) {
      const n = u.pathname.replace('/old-biz-', '');
      res.writeHead(301, { Location: `/new-biz-${n}` });
      return res.end();
    }
    if (u.pathname === '/' && u.search.startsWith('?page_id=')) {
      const n = u.search.replace('?page_id=', '');
      res.writeHead(301, { Location: `/page-${n}` });
      return res.end();
    }
    if (u.pathname === '/') { res.writeHead(200); return res.end('<html><head><title>Home</title></head></html>'); }
    res.writeHead(404); res.end();
  });
  try {
    const seoRes = await runSeoMode({ localBase: baseUrl, routes: ['/'], redirectsFile: redirFile, maxRedirects: 10 });
    assert.equal(seoRes.verdict, 'PASS');
    assert.equal(seoRes.summary.redirectsSelected, 10);
    assert.equal(seoRes.summary.explicitRedirectsTested, 7);
    assert.equal(seoRes.summary.syntheticRedirectsTested, 3);
  } finally {
    server.close();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});
