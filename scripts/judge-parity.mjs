#!/usr/bin/env node
/**
 * WPReplica Adversarial QA Judge — Visual, Token, Runtime & Motion Parity Runner (wpreplica-judge).
 *
 * Opens BOTH the live online WordPress site and the local cloned app across
 * Desktop (1440x900), Tablet (768x1024), and Mobile (390x844), computes
 * pixel-diff similarity via pixelmatch + pngjs, detects JS console errors,
 * failed network requests, broken images, horizontal overflow on ALL viewports,
 * primary font family drift (live vs local), and stuck scroll animations.
 *
 * Emits the single canonical Verdict JSON schema shared by `state-store.mjs`
 * and `parity-rubric.md`.
 */

import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import pixelmatch from 'pixelmatch';
import { PNG } from 'pngjs';
import { isMainEntrypoint, loadPlaywright, requireFlagValue } from './lib/cli-utils.mjs';
import { scrubString } from './lib/secret-scrubber.mjs';

export const VIEWPORTS = [
  { name: 'desktop', width: 1440, height: 900 },
  { name: 'tablet', width: 768, height: 1024 },
  { name: 'mobile', width: 390, height: 844 }
];

/**
 * Pads shorter canvas with an opaque high-contrast magenta sentinel (255,0,255,255)
 * instead of white/transparent (pixelmatch blends alpha=0 over white) so missing
 * white-background page sections CANNOT hide as 0-diff pixels!
 */
function padPngToCanvas(png, targetWidth, targetHeight) {
  if (png.width === targetWidth && png.height === targetHeight) return png;
  const out = new PNG({ width: targetWidth, height: targetHeight });
  for (let i = 0; i < out.data.length; i += 4) {
    out.data[i] = 255;
    out.data[i + 1] = 0;
    out.data[i + 2] = 255;
    out.data[i + 3] = 255;
  }
  PNG.bitblt(png, out, 0, 0, png.width, png.height, 0, 0);
  return out;
}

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
    ? 0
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

function normalizePrimaryFont(fontStack) {
  if (!fontStack || typeof fontStack !== 'string') return null;
  const first = fontStack.split(',')[0]?.trim().replace(/^["']|["']$/g, '').toLowerCase();
  return first || null;
}

/**
 * Evaluates quantitative metrics against WPReplica's binding Judge rubric.
 * Never returns PASS on empty results or NaN threshold.
 */
export function evaluateParityRubric(
  results,
  { minSimilarity = 95.0, phase = null, batchId = null, cycle = 1 } = {}
) {
  if (!Number.isFinite(minSimilarity) || minSimilarity < 0 || minSimilarity > 100) {
    throw new RangeError(`Invalid minSimilarity threshold: ${minSimilarity} (must be between 0 and 100)`);
  }

  const defects = [];
  let defectCounter = 1;
  const nextId = () => `DEF-${phase ?? 'X'}-${String(defectCounter++).padStart(3, '0')}`;

  if (!Array.isArray(results) || results.length === 0) {
    defects.push({
      id: nextId(),
      severity: 'critical',
      owner: 'wpreplica-orchestrator',
      route: '*',
      viewport: '*',
      category: 'empty-audit',
      description: 'No routes or viewports were audited; an empty audit cannot pass a Judge gate.',
      evidence: {},
      remediation: 'Provide a non-empty routes list via --routes or --route and re-run wpreplica-judge.'
    });
  }

  let minObservedSimilarity = 100;
  let totalConsoleErrors = 0;
  let totalBrokenAssets = 0;
  let maxOverflowPx = 0;
  let maxMobileOverflowPx = 0;
  const routesSet = new Set();

  for (const r of results || []) {
    routesSet.add(r.route);
    if (r.similarityPercent < minObservedSimilarity) {
      minObservedSimilarity = r.similarityPercent;
    }

    const consoleCount = (r.localAudit.consoleErrors?.length || 0) + (r.localAudit.pageErrors?.length || 0);
    const brokenCount =
      (r.localAudit.brokenImages?.length || 0) +
      (r.localAudit.httpFailures?.length || 0) +
      (r.localAudit.failedRequests?.length || 0);
    const overflow = r.localAudit.horizontalOverflowPx || 0;

    totalConsoleErrors += consoleCount;
    totalBrokenAssets += brokenCount;
    if (overflow > maxOverflowPx) maxOverflowPx = overflow;
    if (r.viewport === 'mobile' && overflow > maxMobileOverflowPx) maxMobileOverflowPx = overflow;

    if (consoleCount > 0) {
      defects.push({
        id: nextId(),
        severity: 'critical',
        owner: 'wpreplica-frontend',
        route: r.route,
        viewport: r.viewport,
        category: 'console-error',
        description: `Detected ${r.localAudit.consoleErrors.length} console errors and ${r.localAudit.pageErrors.length} uncaught page errors.`,
        evidence: {
          consoleErrors: r.localAudit.consoleErrors.slice(0, 5),
          pageErrors: r.localAudit.pageErrors.slice(0, 5)
        },
        remediation: 'Resolve all uncaught exceptions and runtime console errors on the route.'
      });
    }

    if (brokenCount > 0) {
      defects.push({
        id: nextId(),
        severity: 'critical',
        owner: 'wpreplica-frontend',
        route: r.route,
        viewport: r.viewport,
        category: 'broken-asset',
        description: `Found ${r.localAudit.brokenImages.length} broken images, ${r.localAudit.httpFailures.length} HTTP >= 400 assets, and ${r.localAudit.failedRequests?.length || 0} failed network requests.`,
        evidence: {
          brokenImages: r.localAudit.brokenImages.slice(0, 10),
          httpFailures: r.localAudit.httpFailures.slice(0, 10),
          failedRequests: (r.localAudit.failedRequests || []).slice(0, 10)
        },
        remediation: 'Verify migrated media paths and API routes return HTTP 200 and valid image binaries.'
      });
    }

    if (r.similarityPercent < minSimilarity) {
      defects.push({
        id: nextId(),
        severity: 'high',
        owner: 'wpreplica-frontend',
        route: r.route,
        viewport: r.viewport,
        category: 'visual-parity',
        description: `Visual similarity ${r.similarityPercent}% is below required threshold ${minSimilarity}% (height delta: ${r.heightDeltaPx}px).`,
        evidence: {
          liveScreenshot: r.screenshots?.live || null,
          localScreenshot: r.screenshots?.local || null,
          diffScreenshot: r.screenshots?.diff || null
        },
        remediation: 'Inspect diff screenshot and align layout spacing, sections, typography, and colors against the live WordPress site.'
      });
    }

    if (overflow > 0) {
      defects.push({
        id: nextId(),
        severity: 'high',
        owner: 'wpreplica-frontend',
        route: r.route,
        viewport: r.viewport,
        category: 'horizontal-overflow',
        description: `Horizontal overflow of ${overflow}px detected on ${r.viewport} viewport.`,
        evidence: { overflowPx: overflow },
        remediation: 'Constrain wide grid/flex/media/code children (min-width: 0; max-width: 100%) to eliminate horizontal scrolling.'
      });
    }

    // Font family parity check (compare live vs local primary computed fonts when available)
    if (r.liveAudit?.fonts && r.localAudit?.fonts) {
      const liveBody = normalizePrimaryFont(r.liveAudit.fonts.bodyFont);
      const localBody = normalizePrimaryFont(r.localAudit.fonts.bodyFont);
      const liveH1 = normalizePrimaryFont(r.liveAudit.fonts.h1Font);
      const localH1 = normalizePrimaryFont(r.localAudit.fonts.h1Font);
      if ((liveBody && localBody && liveBody !== localBody) || (liveH1 && localH1 && liveH1 !== localH1)) {
        defects.push({
          id: nextId(),
          severity: 'high',
          owner: 'wpreplica-frontend',
          route: r.route,
          viewport: r.viewport,
          category: 'font-drift',
          description: `Primary typography mismatch (body: live "${liveBody}" vs local "${localBody}"; h1: live "${liveH1}" vs local "${localH1}").`,
          evidence: { liveFonts: r.liveAudit.fonts, localFonts: r.localAudit.fonts },
          remediation: 'Load and apply the exact extracted web font families from design-tokens.json.'
        });
      }
    }

    if ((r.localAudit.stuckInvisibleCount || 0) > 0) {
      defects.push({
        id: nextId(),
        severity: 'high',
        owner: 'wpreplica-frontend',
        route: r.route,
        viewport: r.viewport,
        category: 'animation-stuck',
        description: `${r.localAudit.stuckInvisibleCount} visible-viewport section(s) remained stuck at opacity: 0 after scrolling into view.`,
        evidence: { stuckInvisibleCount: r.localAudit.stuckInvisibleCount },
        remediation: 'Ensure scroll-reveal observers trigger cleanly and elements settle at opacity: 1.'
      });
    }
  }

  return {
    phase,
    batchId,
    cycle,
    timestamp: new Date().toISOString(),
    verdict: defects.length === 0 ? 'PASS' : 'FAIL',
    summary: {
      routesChecked: routesSet.size,
      checksExecuted: (results || []).length,
      minVisualSimilarity: (results || []).length > 0 ? minObservedSimilarity : 0,
      requiredVisualSimilarity: minSimilarity,
      consoleErrors: totalConsoleErrors,
      brokenAssets: totalBrokenAssets,
      maxOverflowPx,
      maxMobileOverflowPx
    },
    defects
  };
}

async function auditSingleUrl(context, url, viewport, maskSelectors) {
  const page = await context.newPage();
  try {
    await page.setViewportSize({ width: viewport.width, height: viewport.height });

    const consoleErrors = [];
    const pageErrors = [];
    const httpFailures = [];
    const failedRequests = [];

    page.on('console', (msg) => {
      if (msg.type() === 'error') consoleErrors.push(msg.text());
    });
    page.on('pageerror', (err) => {
      pageErrors.push(err.message);
    });
    page.on('response', (res) => {
      if (res.status() >= 400) {
        httpFailures.push({ url: scrubString(res.url()), status: res.status() });
      }
    });
    page.on('requestfailed', (req) => {
      failedRequests.push({
        url: scrubString(req.url()),
        reason: req.failure()?.errorText || 'requestfailed'
      });
    });

    await page.goto(url, { waitUntil: 'domcontentloaded', timeout: 45_000 });
    try {
      await page.waitForLoadState('networkidle', { timeout: 6_000 });
    } catch {
      // Live WordPress sites with persistent analytics/chat scripts may never hit networkidle
    }

    // Viewport-step incremental scroll so lazy-loaded images and scroll reveals trigger on every viewport
    const docHeight = await page.evaluate(() => (document.body ? document.body.scrollHeight : 0));
    const step = Math.max(300, Math.floor(viewport.height * 0.85));
    let stuckInvisibleCount = 0;

    for (let y = 0; y <= docHeight; y += step) {
      await page.evaluate((pos) => window.scrollTo({ top: pos, behavior: 'instant' }), y);
      await page.waitForTimeout(250);

      // Check only sections currently inside the viewport (avoids false positives on reversible scroll reveals or closed modals)
      const stuckHere = await page.evaluate(() => {
        const candidates = Array.from(document.querySelectorAll('[data-aos], [data-motion], .animate-on-scroll, main section'));
        let count = 0;
        for (const el of candidates) {
          if (el.closest('[hidden], [aria-hidden="true"], [role="dialog"]')) continue;
          const rect = el.getBoundingClientRect();
          const inView = rect.top < window.innerHeight * 0.85 && rect.bottom > window.innerHeight * 0.15;
          if (!inView || rect.width < 40 || rect.height < 40) continue;
          const cs = getComputedStyle(el);
          if (cs.display !== 'none' && cs.visibility !== 'hidden' && Number.parseFloat(cs.opacity) === 0) {
            count += 1;
          }
        }
        return count;
      });
      if (stuckHere > stuckInvisibleCount) stuckInvisibleCount = stuckHere;
    }

    await page.evaluate(() => window.scrollTo({ top: 0, behavior: 'instant' }));
    await page.waitForTimeout(400);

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
        .filter((img) => {
          const cs = getComputedStyle(img);
          if (cs.display === 'none' || cs.visibility === 'hidden') return false;
          return !img.complete || img.naturalWidth === 0;
        })
        .map((img) => img.currentSrc || img.src || '(empty src)');

      const horizontalOverflowPx = Math.max(0, document.documentElement.scrollWidth - window.innerWidth);
      const bodyFont = document.body ? getComputedStyle(document.body).fontFamily : null;
      const h1El = document.querySelector('h1');
      const h1Font = h1El ? getComputedStyle(h1El).fontFamily : null;

      return {
        title: document.title,
        brokenImages,
        horizontalOverflowPx,
        fonts: { bodyFont, h1Font }
      };
    });

    const screenshot = await page.screenshot({ fullPage: true, type: 'png' });

    return {
      screenshot,
      audit: {
        ...domAudit,
        stuckInvisibleCount,
        consoleErrors,
        pageErrors,
        httpFailures,
        failedRequests
      }
    };
  } finally {
    await page.close();
  }
}

export function slugifyRoute(route) {
  if (route === '/' || !route) return 'home';
  const base = route.replace(/^\/+|\/+$/g, '').replace(/[^a-z0-9]+/gi, '-').toLowerCase() || 'route';
  const hash = crypto.createHash('sha1').update(route).digest('hex').slice(0, 6);
  return `${base}-${hash}`;
}

function parseArgs(argv) {
  const args = {
    routes: [],
    minSimilarity: 95.0,
    maskSelectors: [],
    out: '.wpreplica/reports/parity',
    phase: null,
    batchId: null,
    cycle: 1
  };
  for (let i = 2; i < argv.length; i += 1) {
    const a = argv[i];
    if (a === '--live') { args.live = requireFlagValue(argv, i, a); i += 1; }
    else if (a === '--local') { args.local = requireFlagValue(argv, i, a); i += 1; }
    else if (a === '--routes') { args.routesFile = requireFlagValue(argv, i, a); i += 1; }
    else if (a === '--route') { args.routes.push(requireFlagValue(argv, i, a)); i += 1; }
    else if (a === '--out') { args.out = requireFlagValue(argv, i, a); i += 1; }
    else if (a === '--verdict-out') { args.verdictOut = requireFlagValue(argv, i, a); i += 1; }
    else if (a === '--phase') { args.phase = Number.parseInt(requireFlagValue(argv, i, a), 10); i += 1; }
    else if (a === '--batch') { args.batchId = requireFlagValue(argv, i, a); i += 1; }
    else if (a === '--cycle') { args.cycle = Number.parseInt(requireFlagValue(argv, i, a), 10); i += 1; }
    else if (a === '--min-similarity') {
      const val = Number.parseFloat(requireFlagValue(argv, i, a));
      if (!Number.isFinite(val) || val < 0 || val > 100) {
        throw new Error(`--min-similarity must be a number between 0 and 100, got "${argv[i + 1]}"`);
      }
      args.minSimilarity = val;
      i += 1;
    } else if (a === '--mask-selectors') {
      args.maskSelectors = requireFlagValue(argv, i, a).split(',').map((s) => s.trim()).filter(Boolean);
      i += 1;
    } else if (a === '--help' || a === '-h') { args.help = true; }
    else { throw new Error(`Unknown flag: ${a}`); }
  }
  return args;
}

async function main() {
  const args = parseArgs(process.argv);
  if (args.help || !args.live || !args.local) {
    console.log([
      'WPReplica Adversarial QA Judge Parity Runner (wpreplica-judge)',
      '',
      'Usage:',
      '  wpreplica-judge --live https://example.com --local http://localhost:3000 [--routes routes.json | --route /] [--out .wpreplica/reports/phase-5] [--verdict-out .wpreplica/reports/phase-5-verdict.json] [--phase 5] [--min-similarity 95] [--mask-selectors ".cookie-banner,.ad"]'
    ].join('\n'));
    process.exit(args.help ? 0 : 1);
  }

  let routes = args.routes.length > 0 ? args.routes : ['/'];
  if (args.routesFile) {
    if (!fs.existsSync(args.routesFile)) {
      throw new Error(`Routes file not found: ${args.routesFile}`);
    }
    const raw = JSON.parse(fs.readFileSync(args.routesFile, 'utf8'));
    const list = Array.isArray(raw) ? raw : (raw.routes || []);
    routes = list.map((r) => (typeof r === 'string' ? r : r?.route || r?.path)).filter(Boolean);
  }

  fs.mkdirSync(args.out, { recursive: true });
  const { chromium } = await loadPlaywright();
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

  const evaluation = evaluateParityRubric(routeResults, {
    minSimilarity: args.minSimilarity,
    phase: args.phase,
    batchId: args.batchId,
    cycle: args.cycle
  });

  const payload = {
    liveUrl: scrubString(args.live),
    localUrl: scrubString(args.local),
    ...evaluation,
    results: routeResults
  };

  const metricsFile = path.join(args.out, 'metrics.json');
  fs.writeFileSync(metricsFile, `${JSON.stringify(payload, null, 2)}\n`, 'utf8');

  if (args.verdictOut) {
    fs.mkdirSync(path.dirname(args.verdictOut), { recursive: true });
    fs.writeFileSync(args.verdictOut, `${JSON.stringify(evaluation, null, 2)}\n`, 'utf8');
  }

  console.log(`Judge Parity Verdict: ${evaluation.verdict} (minSimilarity=${evaluation.summary.minVisualSimilarity}%, defects=${evaluation.defects.length})`);
  console.log(`Detailed report saved -> ${metricsFile}`);
  process.exit(evaluation.verdict === 'PASS' ? 0 : 2);
}

if (isMainEntrypoint(import.meta.url)) {
  main().catch((err) => {
    console.error(`Error: ${err.message}`);
    process.exit(1);
  });
}
