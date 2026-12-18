#!/usr/bin/env node
/**
 * WPReplica Adversarial QA Judge — Visual, Runtime & Motion Parity Runner.
 *
 * Opens BOTH the live online WordPress site and the local cloned app across
 * Desktop (1440x900), Tablet (768x1024), and Mobile (390x844), computes
 * pixel-diff similarity via pixelmatch + pngjs, detects JS console errors,
 * broken images, HTTP >= 400 responses, mobile horizontal overflow, and
 * scroll-animation elements stuck at opacity: 0.
 */

import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import pixelmatch from 'pixelmatch';
import { PNG } from 'pngjs';

export const VIEWPORTS = [
  { name: 'desktop', width: 1440, height: 900 },
  { name: 'tablet', width: 768, height: 1024 },
  { name: 'mobile', width: 390, height: 844 }
];

function padPngToCanvas(png, targetWidth, targetHeight) {
  if (png.width === targetWidth && png.height === targetHeight) return png;
  const out = new PNG({ width: targetWidth, height: targetHeight });
  out.data.fill(255); // neutral white canvas padding for height delta detection
  PNG.bitblt(png, out, 0, 0, png.width, png.height, 0, 0);
  return out;
}

/**
 * Pure PNG buffer comparison helper (unit-testable without launching a browser).
 */
export function comparePngBuffers(livePngBuffer, localPngBuffer, { threshold = 0.12 } = {}) {
  const imgA = PNG.sync.read(livePngBuffer);
  const imgB = PNG.sync.read(localPngBuffer);

  const width = Math.max(imgA.width, imgB.width);
  const height = Math.max(imgA.height, imgB.height);

  const normA = padPngToCanvas(imgA, width, height);
  const normB = padPngToCanvas(imgB, width, height);
  const diff = new PNG({ width, height });

  const diffPixels = pixelmatch(normA.data, normB.data, diff.data, width, height, {
    threshold,
    includeAA: false
  });
  const totalPixels = width * height;
  const similarityPercent = totalPixels === 0
    ? 100
    : Number((((totalPixels - diffPixels) / totalPixels) * 100).toFixed(2));

  return {
    width,
    height,
    heightDeltaPx: Math.abs(imgA.height - imgB.height),
    diffPixels,
    totalPixels,
    similarityPercent,
    diffPngBuffer: PNG.sync.write(diff)
  };
}

/**
 * Evaluates quantitative metrics against WPReplica's binding Judge rubric.
 */
export function evaluateParityRubric(results, { minSimilarity = 95.0 } = {}) {
  const defects = [];
  let minObservedSimilarity = 100;
  let totalConsoleErrors = 0;
  let totalBrokenAssets = 0;
  let maxMobileOverflowPx = 0;

  for (const r of results) {
    if (r.similarityPercent < minObservedSimilarity) {
      minObservedSimilarity = r.similarityPercent;
    }
    totalConsoleErrors += r.localAudit.consoleErrors.length + r.localAudit.pageErrors.length;
    totalBrokenAssets += r.localAudit.brokenImages.length + r.localAudit.httpFailures.length;
    if (r.viewport === 'mobile' && r.localAudit.horizontalOverflowPx > maxMobileOverflowPx) {
      maxMobileOverflowPx = r.localAudit.horizontalOverflowPx;
    }

    if (r.localAudit.consoleErrors.length > 0 || r.localAudit.pageErrors.length > 0) {
      defects.push({
        severity: 'critical',
        owner: 'wpreplica-frontend',
        route: r.route,
        viewport: r.viewport,
        category: 'console-error',
        description: `Detected ${r.localAudit.consoleErrors.length} console errors and ${r.localAudit.pageErrors.length} uncaught page errors.`,
        evidence: {
          consoleErrors: r.localAudit.consoleErrors.slice(0, 5),
          pageErrors: r.localAudit.pageErrors.slice(0, 5)
        }
      });
    }

    if (r.localAudit.brokenImages.length > 0 || r.localAudit.httpFailures.length > 0) {
      defects.push({
        severity: 'critical',
        owner: 'wpreplica-frontend',
        route: r.route,
        viewport: r.viewport,
        category: 'broken-asset',
        description: `Found ${r.localAudit.brokenImages.length} broken images and ${r.localAudit.httpFailures.length} HTTP >= 400 assets.`,
        evidence: {
          brokenImages: r.localAudit.brokenImages.slice(0, 10),
          httpFailures: r.localAudit.httpFailures.slice(0, 10)
        }
      });
    }

    if (r.similarityPercent < minSimilarity) {
      defects.push({
        severity: 'high',
        owner: 'wpreplica-frontend',
        route: r.route,
        viewport: r.viewport,
        category: 'visual-parity',
        description: `Visual similarity ${r.similarityPercent}% is below required threshold ${minSimilarity}% (height delta: ${r.heightDeltaPx}px).`,
        evidence: {
          liveScreenshot: r.screenshots.live,
          localScreenshot: r.screenshots.local,
          diffScreenshot: r.screenshots.diff
        }
      });
    }

    if (r.viewport === 'mobile' && r.localAudit.horizontalOverflowPx > 0) {
      defects.push({
        severity: 'high',
        owner: 'wpreplica-frontend',
        route: r.route,
        viewport: r.viewport,
        category: 'mobile-overflow',
        description: `Horizontal overflow of ${r.localAudit.horizontalOverflowPx}px detected on 390px mobile viewport.`
      });
    }

    if (r.localAudit.stuckInvisibleCount > 0) {
      defects.push({
        severity: 'high',
        owner: 'wpreplica-frontend',
        route: r.route,
        viewport: r.viewport,
        category: 'animation-stuck',
        description: `${r.localAudit.stuckInvisibleCount} animated section(s) remained stuck at opacity: 0 after full-page scroll.`
      });
    }
  }

  return {
    verdict: defects.length === 0 ? 'PASS' : 'FAIL',
    summary: {
      checksExecuted: results.length,
      minVisualSimilarity: results.length > 0 ? minObservedSimilarity : 0,
      requiredVisualSimilarity: minSimilarity,
      consoleErrors: totalConsoleErrors,
      brokenAssets: totalBrokenAssets,
      maxMobileOverflowPx
    },
    defects
  };
}

async function auditSingleUrl(context, url, viewport, maskSelectors) {
  const page = await context.newPage();
  await page.setViewportSize({ width: viewport.width, height: viewport.height });

  const consoleErrors = [];
  const pageErrors = [];
  const httpFailures = [];

  page.on('console', (msg) => {
    if (msg.type() === 'error') consoleErrors.push(msg.text());
  });
  page.on('pageerror', (err) => {
    pageErrors.push(err.message);
  });
  page.on('response', (res) => {
    if (res.status() >= 400) {
      httpFailures.push({ url: res.url(), status: res.status() });
    }
  });

  await page.goto(url, { waitUntil: 'networkidle', timeout: 45_000 });

  // Scroll through entire page to trigger lazy images & scroll animations
  const docHeight = await page.evaluate(() => document.body.scrollHeight);
  for (const frac of [0.25, 0.5, 0.75, 1.0]) {
    await page.evaluate((y) => window.scrollTo(0, y), Math.floor(docHeight * frac));
    await page.waitForTimeout(300);
  }
  await page.evaluate(() => window.scrollTo(0, 0));
  await page.waitForTimeout(400);

  // Mask volatile dynamic selectors if specified
  if (maskSelectors.length > 0) {
    await page.evaluate((sels) => {
      for (const s of sels) {
        for (const el of document.querySelectorAll(s)) {
          el.style.visibility = 'hidden';
        }
      }
    }, maskSelectors);
  }

  const domAudit = await page.evaluate(() => {
    const brokenImages = Array.from(document.querySelectorAll('img'))
      .filter((img) => !img.complete || img.naturalWidth === 0)
      .map((img) => img.currentSrc || img.src || '(empty src)');

    const horizontalOverflowPx = Math.max(0, document.documentElement.scrollWidth - window.innerWidth);
    const bodyFont = getComputedStyle(document.body).fontFamily;
    const h1El = document.querySelector('h1');
    const h1Font = h1El ? getComputedStyle(h1El).fontFamily : null;

    // Detect animated blocks stuck invisible after full scroll
    const animatedCandidates = Array.from(document.querySelectorAll('[data-aos], [data-motion], .animate-on-scroll, section, main > div'));
    const stuckInvisibleCount = animatedCandidates.filter((el) => {
      const rect = el.getBoundingClientRect();
      const cs = getComputedStyle(el);
      return rect.width > 40 && rect.height > 40 && cs.display !== 'none' && cs.visibility !== 'hidden' && Number.parseFloat(cs.opacity) === 0;
    }).length;

    return {
      title: document.title,
      brokenImages,
      horizontalOverflowPx,
      fonts: { bodyFont, h1Font },
      stuckInvisibleCount
    };
  });

  const screenshot = await page.screenshot({ fullPage: true, type: 'png' });
  await page.close();

  return {
    screenshot,
    audit: {
      ...domAudit,
      consoleErrors,
      pageErrors,
      httpFailures
    }
  };
}

function slugifyRoute(route) {
  if (route === '/' || !route) return 'home';
  return route.replace(/^\/+|\/+$/g, '').replace(/[^a-z0-9]+/gi, '-').toLowerCase();
}

function parseArgs(argv) {
  const args = { routes: ['/'], minSimilarity: 95.0, maskSelectors: [], out: '.wpreplica/reports/parity' };
  for (let i = 2; i < argv.length; i += 1) {
    const a = argv[i];
    if (a === '--live') args.live = argv[++i];
    else if (a === '--local') args.local = argv[++i];
    else if (a === '--routes') args.routesFile = argv[++i];
    else if (a === '--route') args.routes = [argv[++i]];
    else if (a === '--out') args.out = argv[++i];
    else if (a === '--min-similarity') args.minSimilarity = Number.parseFloat(argv[++i]);
    else if (a === '--mask-selectors') args.maskSelectors = argv[++i].split(',').map((s) => s.trim()).filter(Boolean);
    else if (a === '--help' || a === '-h') args.help = true;
  }
  return args;
}

async function main() {
  const args = parseArgs(process.argv);
  if (args.help || !args.live || !args.local) {
    console.log([
      'WPReplica Adversarial QA Judge Parity Runner',
      '',
      'Usage:',
      '  node scripts/judge-parity.mjs --live https://example.com --local http://localhost:3000 [--routes routes.json | --route /] [--out .wpreplica/reports/phase-5] [--min-similarity 95] [--mask-selectors ".cookie-banner,.ad"]'
    ].join('\n'));
    process.exit(args.help ? 0 : 1);
  }

  let routes = args.routes;
  if (args.routesFile && fs.existsSync(args.routesFile)) {
    const raw = JSON.parse(fs.readFileSync(args.routesFile, 'utf8'));
    routes = Array.isArray(raw) ? raw : raw.routes || ['/'];
  }

  fs.mkdirSync(args.out, { recursive: true });
  const { chromium } = await import('playwright');
  const browser = await chromium.launch({ headless: true });
  const context = await browser.newContext();

  const routeResults = [];
  const liveBase = args.live.replace(/\/+$/, '');
  const localBase = args.local.replace(/\/+$/, '');

  try {
    for (const r of routes) {
      const routePath = r.startsWith('/') ? r : `/${r}`;
      const slug = slugifyRoute(routePath);

      for (const vp of VIEWPORTS) {
        const liveRes = await auditSingleUrl(context, `${liveBase}${routePath}`, vp, args.maskSelectors);
        const localRes = await auditSingleUrl(context, `${localBase}${routePath}`, vp, args.maskSelectors);

        const cmp = comparePngBuffers(liveRes.screenshot, localRes.screenshot);

        const liveFile = path.join(args.out, `live-${slug}-${vp.name}.png`);
        const localFile = path.join(args.out, `local-${slug}-${vp.name}.png`);
        const diffFile = path.join(args.out, `diff-${slug}-${vp.name}.png`);

        fs.writeFileSync(liveFile, liveRes.screenshot);
        fs.writeFileSync(localFile, localRes.screenshot);
        fs.writeFileSync(diffFile, cmp.diffPngBuffer);

        routeResults.push({
          route: routePath,
          viewport: vp.name,
          similarityPercent: cmp.similarityPercent,
          heightDeltaPx: cmp.heightDeltaPx,
          screenshots: { live: liveFile, local: localFile, diff: diffFile },
          liveAudit: liveRes.audit,
          localAudit: localRes.audit
        });
      }
    }
  } finally {
    await browser.close();
  }

  const evaluation = evaluateParityRubric(routeResults, { minSimilarity: args.minSimilarity });
  const payload = {
    executedAt: new Date().toISOString(),
    liveUrl: args.live,
    localUrl: args.local,
    ...evaluation,
    results: routeResults
  };

  const outFile = path.join(args.out, 'metrics.json');
  fs.writeFileSync(outFile, `${JSON.stringify(payload, null, 2)}\n`, 'utf8');
  console.log(`Judge Parity Verdict: ${evaluation.verdict} (minSimilarity=${evaluation.summary.minVisualSimilarity}%, defects=${evaluation.defects.length})`);
  console.log(`Detailed report saved -> ${outFile}`);
  process.exit(evaluation.verdict === 'PASS' ? 0 : 2);
}

if (import.meta.url === pathToFileURL(process.argv[1] || '').href) {
  main().catch((err) => {
    console.error(`Error: ${err.message}`);
    process.exit(1);
  });
}
