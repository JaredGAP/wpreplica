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
import { isMainEntrypoint, loadPlaywright, normalizeRouteList, parseStrictInt, requireFlagValue } from './lib/cli-utils.mjs';
import { scrubString } from './lib/secret-scrubber.mjs';

export const VIEWPORTS = [
  { name: 'desktop', width: 1440, height: 900 },
  { name: 'tablet', width: 768, height: 1024 },
  { name: 'mobile', width: 390, height: 844 }
];

/**
 * Exact, sentinel-free PNG comparison:
 * - Compares the exact overlapping `(minW, minH)` region with `pixelmatch`.
 * - Deterministically marks EVERY pixel outside `(minW, minH)` in the `(maxW, maxH)`
 *   bounding canvas as a 100% diff pixel (bright red in `diffPngBuffer`).
 * Zero padding-color collisions — works identically on white, black, and `#FF00FF` pages,
 * and handles differing widths AND heights without inflating similarity!
 */
export function comparePngBuffers(livePngBuffer, localPngBuffer, { threshold = 0.12 } = {}) {
  const imgA = PNG.sync.read(livePngBuffer);
  const imgB = PNG.sync.read(localPngBuffer);

  const minW = Math.min(imgA.width, imgB.width);
  const minH = Math.min(imgA.height, imgB.height);
  const maxW = Math.max(imgA.width, imgB.width);
  const maxH = Math.max(imgA.height, imgB.height);

  const cropA = new PNG({ width: minW, height: minH });
  const cropB = new PNG({ width: minW, height: minH });
  const cropDiff = new PNG({ width: minW, height: minH });

  if (minW > 0 && minH > 0) {
    PNG.bitblt(imgA, cropA, 0, 0, minW, minH, 0, 0);
    PNG.bitblt(imgB, cropB, 0, 0, minW, minH, 0, 0);
  }

  const overlapDiffPixels = (minW > 0 && minH > 0)
    ? pixelmatch(cropA.data, cropB.data, cropDiff.data, minW, minH, { threshold, includeAA: false })
    : 0;

  const totalPixels = maxW * maxH;
  const overlapPixels = minW * minH;
  const nonOverlapPixels = totalPixels - overlapPixels;
  const diffPixels = overlapDiffPixels + nonOverlapPixels;

  // Build full (maxW x maxH) diff PNG highlighting every non-overlapping pixel in red
  const fullDiff = new PNG({ width: maxW, height: maxH });
  for (let i = 0; i < fullDiff.data.length; i += 4) {
    fullDiff.data[i] = 255;
    fullDiff.data[i + 1] = 0;
    fullDiff.data[i + 2] = 0;
    fullDiff.data[i + 3] = 255;
  }
  if (minW > 0 && minH > 0) {
    PNG.bitblt(cropDiff, fullDiff, 0, 0, minW, minH, 0, 0);
  }

  const similarityPercent = totalPixels === 0
    ? 0
    : Number((((totalPixels - diffPixels) / totalPixels) * 100).toFixed(2));

  return {
    width: maxW,
    height: maxH,
    widthDeltaPx: Math.abs(imgA.width - imgB.width),
    heightDeltaPx: Math.abs(imgA.height - imgB.height),
    diffPixels,
    totalPixels,
    similarityPercent,
    diffPngBuffer: PNG.sync.write(fullDiff)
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
    const sim = Number.isFinite(r.similarityPercent) ? r.similarityPercent : 0;
    if (sim < minObservedSimilarity) {
      minObservedSimilarity = sim;
    }

    const consoleErrs = r.localAudit?.consoleErrors || [];
    const pageErrs = r.localAudit?.pageErrors || [];
    const brokenImgs = r.localAudit?.brokenImages || [];
    const httpFails = r.localAudit?.httpFailures || [];
    const failedReqs = r.localAudit?.failedRequests || [];
    const overflow = r.localAudit?.horizontalOverflowPx || 0;

    const consoleCount = consoleErrs.length + pageErrs.length;
    const brokenCount = brokenImgs.length + httpFails.length + failedReqs.length;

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
        description: `Detected ${consoleErrs.length} console error(s) and ${pageErrs.length} uncaught page error(s).`,
        evidence: {
          consoleErrors: consoleErrs.slice(0, 5),
          pageErrors: pageErrs.slice(0, 5)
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
        description: `Found ${brokenImgs.length} broken image(s), ${httpFails.length} HTTP >= 400 asset(s), and ${failedReqs.length} failed network request(s).`,
        evidence: {
          brokenImages: brokenImgs.slice(0, 10),
          httpFailures: httpFails.slice(0, 10),
          failedRequests: failedReqs.slice(0, 10)
        },
        remediation: 'Verify migrated media paths and API routes return HTTP 200 and valid image binaries.'
      });
    }

    if (!Number.isFinite(r.similarityPercent) || sim < minSimilarity) {
      defects.push({
        id: nextId(),
        severity: 'high',
        owner: 'wpreplica-frontend',
        route: r.route,
        viewport: r.viewport,
        category: 'visual-parity',
        description: `Visual similarity ${Number.isFinite(r.similarityPercent) ? `${sim}%` : 'NaN'} is below required threshold ${minSimilarity}% (height delta: ${r.heightDeltaPx ?? 0}px).`,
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

    // Font family parity check (catches both font mismatches AND missing local <h1>)
    if (r.liveAudit?.fonts && r.localAudit?.fonts) {
      const liveBody = normalizePrimaryFont(r.liveAudit.fonts.bodyFont);
      const localBody = normalizePrimaryFont(r.localAudit.fonts.bodyFont);
      const liveH1 = normalizePrimaryFont(r.liveAudit.fonts.h1Font);
      const localH1 = normalizePrimaryFont(r.localAudit.fonts.h1Font);
      const bodyMismatch = Boolean(liveBody && localBody && liveBody !== localBody);
      const h1Mismatch = Boolean(liveH1 && (!localH1 || liveH1 !== localH1));
      if (bodyMismatch || h1Mismatch) {
        defects.push({
          id: nextId(),
          severity: 'high',
          owner: 'wpreplica-frontend',
          route: r.route,
          viewport: r.viewport,
          category: 'font-drift',
          description: `Primary typography mismatch (body: live "${liveBody}" vs local "${localBody}"; h1: live "${liveH1}" vs local "${localH1 ?? 'missing'}").`,
          evidence: { liveFonts: r.liveAudit.fonts, localFonts: r.localAudit.fonts },
          remediation: 'Load and apply the exact extracted web font families from design-tokens.json and ensure heading hierarchy matches live site.'
        });
      }
    }

    if ((r.localAudit?.stuckInvisibleCount || 0) > 0) {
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
      if (msg.type() === 'error') consoleErrors.push(scrubString(msg.text()));
    });
    page.on('pageerror', (err) => {
      pageErrors.push(scrubString(err.message));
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
      const isEffectivelyHidden = (el) => {
        let cur = el;
        while (cur && cur.nodeType === 1) {
          const cs = getComputedStyle(cur);
          if (cs.display === 'none' || cs.visibility === 'hidden') return true;
          cur = cur.parentElement;
        }
        return false;
      };
      const brokenImages = Array.from(document.querySelectorAll('img'))
        .filter((img) => !isEffectivelyHidden(img) && (!img.complete || img.naturalWidth === 0))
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
        brokenImages: domAudit.brokenImages.map((u) => scrubString(u)),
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
    else if (a === '--phase') { args.phase = parseStrictInt(requireFlagValue(argv, i, a), '--phase', { min: 0, max: 9 }); i += 1; }
    else if (a === '--batch') { args.batchId = requireFlagValue(argv, i, a); i += 1; }
    else if (a === '--cycle') { args.cycle = parseStrictInt(requireFlagValue(argv, i, a), '--cycle', { min: 1, max: 99 }); i += 1; }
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

  let routes = normalizeRouteList(args.routes);
  if (args.routesFile) {
    if (!fs.existsSync(args.routesFile)) {
      throw new Error(`Routes file not found: ${args.routesFile}`);
    }
    const raw = JSON.parse(fs.readFileSync(args.routesFile, 'utf8'));
    routes = normalizeRouteList([...normalizeRouteList(raw), ...routes]);
    if (routes.length === 0) {
      throw new Error(`Routes file ${args.routesFile} contains 0 routes.`);
    }
  }
  if (routes.length === 0) routes = ['/'];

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
