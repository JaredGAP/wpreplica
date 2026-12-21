#!/usr/bin/env node
/**
 * WPReplica Adversarial QA Judge — Multi-Mode Parity & Functional Verification Runner (wpreplica-judge).
 *
 * Modes (`--mode`):
 * - `visual` (default, Phases 5 & 9): Live WordPress vs localhost side-by-side comparison across
 *   Desktop (1440x900), Tablet (768x1024), and Mobile (390x844). Clamps live-site horizontal
 *   overflow cleanly to viewport width (recording a live overflow warning instead of imposing an
 *   artificial ceiling on a clean local clone) while enforcing `localAudit.horizontalOverflowPx === 0`,
 *   normalizing `next/font` generated family names, verifying loaded fonts via `document.fonts`,
 *   hard-dismissing overlays (`display: none !important`), and checking runtime/motion/asset integrity.
 * - `auth` (Phase 4): Deterministic login, invalid-password rejection, HttpOnly cookie/token check,
 *   authenticated `/me` check, and transparent repeat-login check after dual-hash upgrade.
 * - `seo` (Phase 6): Verifies `/sitemap.xml`, `/robots.txt`, HTTP 301/308 redirect parity from
 *   `redirects.json`, `<head>` SEO/hreflang parity, and optional search endpoint.
 * - `forms` (Phase 7): Verifies validation rejection, honeypot spam defense, valid submission,
 *   and local SMTP sink arrival (Mailpit API or local JSONL capture file).
 * - `admin` (Phase 8): Verifies unauthenticated 401/403 guard, admin login, POST/GET/PATCH/DELETE
 *   CRUD lifecycle, and runtime media upload + HTTP 200 fetchability (catching Next.js `public/` 404s).
 *
 * All modes emit the canonical Verdict JSON schema validated by `state-store.mjs`.
 */

import fs from 'node:fs';
import path from 'node:path';
import pixelmatch from 'pixelmatch';
import { PNG } from 'pngjs';
import {
  DEFAULT_OVERLAY_SELECTORS,
  VIEWPORTS,
  isMainEntrypoint,
  loadPlaywright,
  normalizeRouteList,
  parseStrictInt,
  requireFlagValue,
  slugifyRoute
} from './lib/cli-utils.mjs';
import { scrubSecrets, scrubString } from './lib/secret-scrubber.mjs';
import { extractHeadMetadata } from './wp-rest-sync.mjs';

export { DEFAULT_OVERLAY_SELECTORS, VIEWPORTS, slugifyRoute };

const GENERIC_FONT_FAMILIES = new Set([
  'sans-serif', 'serif', 'monospace', 'cursive', 'fantasy', 'system-ui',
  'ui-sans-serif', 'ui-serif', 'ui-monospace', 'ui-rounded',
  'arial', 'helvetica', 'helvetica neue', 'times new roman', 'times', 'georgia', 'courier new', 'verdana', 'tahoma'
]);

/**
 * Exact, sentinel-free PNG comparison:
 * - When `clipLiveWidth` is provided and `live` has horizontal overflow wider than the viewport
 *   (a common live WordPress/Elementor bug), crops ONLY the live buffer to `clipLiveWidth` so a
 *   clean local clone is not mathematically blocked from >= 95% similarity. Local is NEVER cropped.
 * - Compares the exact overlapping `(minW, minH)` region with `pixelmatch`.
 * - Deterministically marks EVERY pixel outside `(minW, minH)` in the `(maxW, maxH)` bounding
 *   canvas as a 100% diff pixel (bright red in `diffPngBuffer`).
 */
export function comparePngBuffers(
  livePngBuffer,
  localPngBuffer,
  { threshold = 0.12, clipLiveWidth = null } = {}
) {
  const rawA = PNG.sync.read(livePngBuffer);
  const imgB = PNG.sync.read(localPngBuffer);

  let imgA = rawA;
  let liveCroppedOverflowPx = 0;
  let croppedLivePngBuffer = livePngBuffer;

  if (Number.isInteger(clipLiveWidth) && clipLiveWidth > 0 && rawA.width > clipLiveWidth) {
    liveCroppedOverflowPx = rawA.width - clipLiveWidth;
    const clipped = new PNG({ width: clipLiveWidth, height: rawA.height });
    PNG.bitblt(rawA, clipped, 0, 0, clipLiveWidth, rawA.height, 0, 0);
    imgA = clipped;
    croppedLivePngBuffer = PNG.sync.write(clipped);
  }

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
    liveCroppedOverflowPx,
    diffPixels,
    totalPixels,
    similarityPercent,
    diffPngBuffer: PNG.sync.write(fullDiff),
    croppedLivePngBuffer
  };
}

/**
 * Normalizes a CSS font token, unwrapping Next.js `next/font` mangled hashes:
 * - `"__Archivo_8b9e12"` -> `"archivo"`
 * - `"__Open_Sans_Fallback_a1b2c3"` -> `"open sans"`
 * - `"'Plus Jakarta Sans', sans-serif"` -> `"plus jakarta sans"`
 */
export function normalizeFontToken(token) {
  if (!token || typeof token !== 'string') return null;
  let clean = token.trim().replace(/^["']+|["']+$/g, '').trim();
  if (!clean) return null;
  const nextFontMatch = clean.match(/^__([a-z0-9_]+?)(?:_Fallback)?_[a-f0-9]{6,}$/i);
  if (nextFontMatch) {
    clean = nextFontMatch[1].replace(/_/g, ' ');
  }
  return clean.replace(/\s+/g, ' ').trim().toLowerCase() || null;
}

export function normalizePrimaryFont(fontStack) {
  if (!fontStack || typeof fontStack !== 'string') return null;
  const first = fontStack.split(',')[0];
  return normalizeFontToken(first);
}

function normalizeFontStackTokens(fontStack) {
  if (!fontStack || typeof fontStack !== 'string') return [];
  return fontStack.split(',').map((t) => normalizeFontToken(t)).filter(Boolean);
}

function fontsMatch(liveStack, localStack, liveLoadedFonts = null, localLoadedFonts = null) {
  const livePrimary = normalizePrimaryFont(liveStack);
  const localPrimary = normalizePrimaryFont(localStack);
  if (!livePrimary) return true;
  if (!localPrimary) return false;

  const localLoadedSet = Array.isArray(localLoadedFonts)
    ? new Set(localLoadedFonts.map((f) => normalizeFontToken(f)).filter(Boolean))
    : null;
  const liveLoadedSet = Array.isArray(liveLoadedFonts)
    ? new Set(liveLoadedFonts.map((f) => normalizeFontToken(f)).filter(Boolean))
    : null;

  const primaryMatches = livePrimary === localPrimary;
  const stackTokens = normalizeFontStackTokens(localStack);
  const loadedAndInStack = Boolean(
    localLoadedSet &&
    localLoadedSet.has(livePrimary) &&
    stackTokens.includes(livePrimary)
  );

  if (!primaryMatches && !loadedAndInStack) return false;

  // Guard against declared-but-unloaded web fonts when both sides report document.fonts
  if (
    !GENERIC_FONT_FAMILIES.has(livePrimary) &&
    liveLoadedSet && liveLoadedSet.has(livePrimary) &&
    localLoadedSet && localLoadedSet.size > 0 &&
    !localLoadedSet.has(livePrimary)
  ) {
    return false;
  }

  return true;
}

function validateSimilarityThreshold(val, label) {
  if (!Number.isFinite(val) || val < 0 || val > 100) {
    throw new RangeError(`Invalid ${label} threshold: ${val} (must be between 0 and 100)`);
  }
  return val;
}

/**
 * Evaluates quantitative metrics against WPReplica's binding Judge rubric (visual mode).
 * Never returns PASS on empty results or NaN threshold.
 */
export function evaluateParityRubric(
  results,
  {
    minSimilarity = 95.0,
    minSimilarityByViewport = null,
    minSimilarityDesktop = null,
    minSimilarityTablet = null,
    minSimilarityMobile = null,
    phase = null,
    batchId = null,
    cycle = 1
  } = {}
) {
  validateSimilarityThreshold(minSimilarity, 'minSimilarity');
  const rawDesktop = minSimilarityByViewport?.desktop ?? minSimilarityDesktop;
  const rawTablet = minSimilarityByViewport?.tablet ?? minSimilarityTablet;
  const rawMobile = minSimilarityByViewport?.mobile ?? minSimilarityMobile;
  const viewportThresholds = {
    desktop: rawDesktop !== null && rawDesktop !== undefined
      ? validateSimilarityThreshold(rawDesktop, 'minSimilarityDesktop')
      : minSimilarity,
    tablet: rawTablet !== null && rawTablet !== undefined
      ? validateSimilarityThreshold(rawTablet, 'minSimilarityTablet')
      : minSimilarity,
    mobile: rawMobile !== null && rawMobile !== undefined
      ? validateSimilarityThreshold(rawMobile, 'minSimilarityMobile')
      : minSimilarity
  };

  const defects = [];
  const warnings = [];
  const advisories = [];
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
  let maxHeightDeltaPx = 0;
  let maxLiveOverflowPx = 0;
  let liveOverflowWarningsCount = 0;
  let liveBrokenImagesWarningsCount = 0;
  let liveRuntimeErrorsWarningsCount = 0;
  let verticalShiftWarningsCount = 0;
  const routesSet = new Set();

  for (const r of results || []) {
    routesSet.add(r.route);
    const sim = Number.isFinite(r.similarityPercent) ? r.similarityPercent : 0;
    const heightDelta = Number.isFinite(r.heightDeltaPx) ? r.heightDeltaPx : 0;
    const requiredSim = Object.hasOwn(viewportThresholds, r.viewport) ? viewportThresholds[r.viewport] : minSimilarity;
    if (sim < minObservedSimilarity) {
      minObservedSimilarity = sim;
    }
    if (heightDelta > maxHeightDeltaPx) {
      maxHeightDeltaPx = heightDelta;
    }

    const consoleErrs = r.localAudit?.consoleErrors || [];
    const pageErrs = r.localAudit?.pageErrors || [];
    const brokenImgs = r.localAudit?.brokenImages || [];
    const httpFails = r.localAudit?.httpFailures || [];
    const failedReqs = r.localAudit?.failedRequests || [];
    const overflow = r.localAudit?.horizontalOverflowPx || 0;
    const liveOverflow = Math.max(
      r.liveAudit?.horizontalOverflowPx || 0,
      r.liveSiteHorizontalOverflowPx || 0,
      r.liveCroppedOverflowPx || 0
    );

    if (liveOverflow > 0) {
      if (liveOverflow > maxLiveOverflowPx) maxLiveOverflowPx = liveOverflow;
      liveOverflowWarningsCount += 1;
      warnings.push({
        type: 'live-site-horizontal-overflow',
        route: r.route,
        viewport: r.viewport,
        liveSiteHorizontalOverflowPx: liveOverflow,
        note: `Original live WordPress site overflowed viewport by ${liveOverflow}px; live screenshot was clamped to viewport width so the clean local clone is scored fairly.`
      });
    }

    const consoleCount = consoleErrs.length + pageErrs.length;
    const brokenCount = brokenImgs.length + httpFails.length + failedReqs.length;
    const liveBrokenImgs = r.liveAudit?.brokenImages || [];
    const liveConsoleErrs = r.liveAudit?.consoleErrors || [];
    const livePageErrs = r.liveAudit?.pageErrors || [];
    const liveConsoleCount = liveConsoleErrs.length + livePageErrs.length;

    if (liveBrokenImgs.length > 0 && brokenImgs.length === 0) {
      liveBrokenImagesWarningsCount += 1;
      const note = `Live site reported ${liveBrokenImgs.length} broken image(s) while local clone had 0; pixelmatch score may be skewed downward by broken live assets.`;
      warnings.push({
        type: 'live-site-broken-images',
        route: r.route,
        viewport: r.viewport,
        liveBrokenImagesCount: liveBrokenImgs.length,
        liveBrokenImages: liveBrokenImgs.slice(0, 10),
        note
      });
      advisories.push(`${r.route} (${r.viewport}): ${note}`);
    }

    if (liveConsoleCount > 0 && consoleCount === 0) {
      liveRuntimeErrorsWarningsCount += 1;
      const note = `Live site reported ${liveConsoleErrs.length} console error(s) and ${livePageErrs.length} page error(s) while local clone had 0; inspect whether live runtime errors disrupted layout or widgets.`;
      warnings.push({
        type: 'live-site-runtime-errors',
        route: r.route,
        viewport: r.viewport,
        liveConsoleErrorsCount: liveConsoleErrs.length,
        livePageErrorsCount: livePageErrs.length,
        liveConsoleErrors: liveConsoleErrs.slice(0, 5),
        livePageErrors: livePageErrs.slice(0, 5),
        note
      });
      advisories.push(`${r.route} (${r.viewport}): ${note}`);
    }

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

    if (!Number.isFinite(r.similarityPercent) || sim < requiredSim) {
      defects.push({
        id: nextId(),
        severity: 'high',
        owner: 'wpreplica-frontend',
        route: r.route,
        viewport: r.viewport,
        category: 'visual-parity',
        description: `Visual similarity ${Number.isFinite(r.similarityPercent) ? `${sim}%` : 'NaN'} is below required threshold ${requiredSim}% (height delta: ${heightDelta}px).`,
        evidence: {
          similarityPercent: Number.isFinite(r.similarityPercent) ? sim : null,
          requiredSimilarity: requiredSim,
          heightDeltaPx: heightDelta,
          liveScreenshot: r.screenshots?.live || null,
          localScreenshot: r.screenshots?.local || null,
          diffScreenshot: r.screenshots?.diff || null
        },
        remediation: 'Inspect diff screenshot and align layout spacing, sections, typography, and colors against the live WordPress site.'
      });

      if (Number.isFinite(r.similarityPercent) && heightDelta > 0 && heightDelta <= 250) {
        verticalShiftWarningsCount += 1;
        const note = `Small height delta of ${heightDelta}px may explain the pixelmatch drop (${sim}% vs ${requiredSim}%) via vertical offset across lower sections.`;
        warnings.push({
          type: 'vertical-shift-pixelmatch-drop',
          route: r.route,
          viewport: r.viewport,
          similarityPercent: sim,
          requiredSimilarity: requiredSim,
          heightDeltaPx: heightDelta,
          note
        });
        advisories.push(`${r.route} (${r.viewport}): ${note}`);
      }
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

    // Font family parity check (normalizes next/font hashes, checks loadedFonts, catches missing local <h1>)
    if (r.liveAudit?.fonts && r.localAudit?.fonts) {
      const liveBody = normalizePrimaryFont(r.liveAudit.fonts.bodyFont);
      const localBody = normalizePrimaryFont(r.localAudit.fonts.bodyFont);
      const liveH1 = normalizePrimaryFont(r.liveAudit.fonts.h1Font);
      const localH1 = normalizePrimaryFont(r.localAudit.fonts.h1Font);

      const bodyOk = !liveBody || fontsMatch(
        r.liveAudit.fonts.bodyFont,
        r.localAudit.fonts.bodyFont,
        r.liveAudit.fonts.loadedFonts,
        r.localAudit.fonts.loadedFonts
      );
      const h1Ok = !liveH1 || (
        Boolean(localH1) &&
        fontsMatch(
          r.liveAudit.fonts.h1Font,
          r.localAudit.fonts.h1Font,
          r.liveAudit.fonts.loadedFonts,
          r.localAudit.fonts.loadedFonts
        )
      );

      if (!bodyOk || !h1Ok) {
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
    mode: 'visual',
    timestamp: new Date().toISOString(),
    verdict: defects.length === 0 ? 'PASS' : 'FAIL',
    summary: {
      routesChecked: routesSet.size,
      checksExecuted: (results || []).length,
      minVisualSimilarity: (results || []).length > 0 ? minObservedSimilarity : 0,
      requiredVisualSimilarity: minSimilarity,
      requiredVisualSimilarityByViewport: viewportThresholds,
      consoleErrors: totalConsoleErrors,
      brokenAssets: totalBrokenAssets,
      maxOverflowPx,
      maxMobileOverflowPx,
      maxHeightDeltaPx,
      maxLiveSiteHorizontalOverflowPx: maxLiveOverflowPx,
      liveSiteOverflowWarningsCount: liveOverflowWarningsCount,
      liveSiteBrokenImagesWarningsCount: liveBrokenImagesWarningsCount,
      liveSiteRuntimeErrorsWarningsCount: liveRuntimeErrorsWarningsCount,
      verticalShiftWarningsCount,
      warningsCount: warnings.length,
      advisories
    },
    warnings,
    defects
  };
}

async function auditSingleUrl(context, url, viewport, hideSelectors) {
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

    // Hard-dismiss overlays & mask selectors via `display: none !important` so cookie banners
    // and preloaders neither obscure visuals nor inflate document height
    if (hideSelectors.length > 0) {
      const css = `${hideSelectors.join(', ')} { display: none !important; visibility: hidden !important; opacity: 0 !important; pointer-events: none !important; }`;
      await page.addStyleTag({ content: css }).catch(() => {});
    }

    // Viewport-step incremental scroll so lazy-loaded images and scroll reveals trigger on every viewport
    const docHeight = await page.evaluate(() => (document.body ? document.body.scrollHeight : 0));
    const step = Math.max(300, Math.floor(viewport.height * 0.85));
    let stuckInvisibleCount = 0;

    for (let y = 0; y <= docHeight; y += step) {
      await page.evaluate((pos) => window.scrollTo({ top: pos, behavior: 'instant' }), y);
      await page.waitForTimeout(250);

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

    // Wait for document.fonts.ready AND all visible lazy-loaded images to complete before capturing
    await page.evaluate(async () => {
      try {
        await Promise.race([
          document.fonts?.ready || Promise.resolve(),
          new Promise((r) => setTimeout(r, 3000))
        ]);
      } catch { /* ignore */ }

      const imgs = Array.from(document.querySelectorAll('img')).filter((img) => {
        const rect = img.getBoundingClientRect();
        return rect.width > 0 || rect.height > 0;
      });
      await Promise.race([
        Promise.all(
          imgs.map((img) => {
            if (img.complete && img.naturalWidth > 0) return Promise.resolve();
            return new Promise((resolve) => {
              const done = () => resolve();
              img.addEventListener('load', done, { once: true });
              img.addEventListener('error', done, { once: true });
              setTimeout(done, 3500);
            });
          })
        ),
        new Promise((r) => setTimeout(r, 4000))
      ]);
    });

    await page.waitForTimeout(300);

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
      const loadedFonts = [...new Set(
        Array.from(document.fonts || [])
          .filter((f) => f.status === 'loaded')
          .map((f) => f.family)
      )];

      return {
        title: document.title,
        brokenImages,
        horizontalOverflowPx,
        fonts: { bodyFont, h1Font, loadedFonts }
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

// ---------------------------------------------------------------------------
// Deterministic Non-Visual Functional QA Suites (Phases 4, 6, 7, 8)
// ---------------------------------------------------------------------------

function extractCookieHeader(res) {
  const getSetCookie = typeof res.headers.getSetCookie === 'function'
    ? res.headers.getSetCookie()
    : (res.headers.get('set-cookie') ? [res.headers.get('set-cookie')] : []);
  const cookies = getSetCookie.map((c) => c.split(';')[0].trim()).filter(Boolean);
  const hasHttpOnly = getSetCookie.some((c) => /;\s*httponly\b/i.test(c));
  return { cookieHeader: cookies.join('; '), hasHttpOnly, rawSetCookies: getSetCookie };
}

function buildFunctionalVerdict({ mode, phase, batchId, cycle, checks, defects, extraSummary = {} }) {
  const passed = checks.filter((c) => c.passed).length;
  return scrubSecrets({
    phase,
    batchId,
    cycle,
    mode,
    timestamp: new Date().toISOString(),
    verdict: defects.length === 0 && checks.length > 0 ? 'PASS' : 'FAIL',
    summary: {
      checksExecuted: checks.length,
      passedChecks: passed,
      failedChecks: checks.length - passed,
      ...extraSummary
    },
    checks,
    defects
  });
}

function makeDefect(phase, idx, { severity = 'critical', owner = 'wpreplica-backend', route, category, description, evidence = {}, remediation }) {
  return {
    id: `DEF-${phase ?? 'X'}-${String(idx).padStart(3, '0')}`,
    severity,
    owner,
    route,
    viewport: 'api',
    category,
    description,
    evidence,
    remediation
  };
}

/**
 * Phase 4 Deterministic Auth & Dual-Hash Upgrade QA (`--mode auth`).
 */
export async function runAuthMode({
  localBase,
  loginPath = '/api/auth/login',
  mePath = '/api/auth/me',
  email,
  password,
  badPassword = '__wpreplica_invalid_pass__',
  phase = 4,
  batchId = null,
  cycle = 1
}) {
  if (!localBase || !email || !password) {
    throw new Error('--mode auth requires --local, --test-email, and --test-password');
  }
  const base = localBase.replace(/\/+$/, '');
  const checks = [];
  const defects = [];

  // 1. Unauthenticated access to profile endpoint must be rejected
  const unauthRes = await fetch(`${base}${mePath}`, { headers: { Accept: 'application/json' } });
  const unauthOk = unauthRes.status === 401 || unauthRes.status === 403;
  checks.push({ name: 'unauthenticated-me-rejected', status: unauthRes.status, passed: unauthOk });
  if (!unauthOk) {
    defects.push(makeDefect(phase, defects.length + 1, {
      route: mePath,
      category: 'auth-guard-missing',
      description: `Unauthenticated GET ${mePath} returned HTTP ${unauthRes.status} (expected 401 or 403).`,
      remediation: 'Protect authenticated session endpoints so unauthenticated requests receive HTTP 401.'
    }));
  }

  // 2. Wrong password must be rejected
  const badRes = await fetch(`${base}${loginPath}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
    body: JSON.stringify({ email, password: badPassword })
  });
  const badOk = badRes.status === 401 || badRes.status === 403;
  checks.push({ name: 'invalid-password-rejected', status: badRes.status, passed: badOk });
  if (!badOk) {
    defects.push(makeDefect(phase, defects.length + 1, {
      route: loginPath,
      category: 'auth-invalid-password-accepted',
      description: `POST ${loginPath} with wrong password returned HTTP ${badRes.status} (expected 401 or 403).`,
      remediation: 'Verify password hash verification rejects mismatched passwords strictly.'
    }));
  }

  // 3. Valid login (triggers legacy WP hash -> Argon2id transparent upgrade on first login)
  const loginRes = await fetch(`${base}${loginPath}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
    body: JSON.stringify({ email, password })
  });
  const loginBody = await loginRes.json().catch(() => ({}));
  const { cookieHeader, hasHttpOnly } = extractCookieHeader(loginRes);
  const bearerToken = loginBody.token || loginBody.accessToken || null;
  const loginOk = (loginRes.status === 200 || loginRes.status === 201) && Boolean(cookieHeader || bearerToken);
  checks.push({ name: 'valid-login-first-attempt', status: loginRes.status, hasHttpOnlyCookie: hasHttpOnly, hasBearer: Boolean(bearerToken), passed: loginOk });
  if (!loginOk) {
    defects.push(makeDefect(phase, defects.length + 1, {
      route: loginPath,
      category: 'auth-login-failed',
      description: `POST ${loginPath} with valid credentials returned HTTP ${loginRes.status} or issued neither session cookie nor token.`,
      remediation: 'Ensure migrated WordPress password verifier accepts legacy phpass/bcrypt hashes and issues a session cookie or token.'
    }));
  }

  if (cookieHeader && !hasHttpOnly) {
    checks.push({ name: 'session-cookie-httponly', passed: false });
    defects.push(makeDefect(phase, defects.length + 1, {
      severity: 'high',
      route: loginPath,
      category: 'cookie-not-httponly',
      description: 'Session Set-Cookie header is missing the HttpOnly flag.',
      remediation: 'Set HttpOnly and SameSite=Lax on authentication session cookies.'
    }));
  } else if (cookieHeader) {
    checks.push({ name: 'session-cookie-httponly', passed: true });
  }

  // 4. Authenticated /me check
  const authHeaders = { Accept: 'application/json' };
  if (cookieHeader) authHeaders.Cookie = cookieHeader;
  if (bearerToken) authHeaders.Authorization = `Bearer ${bearerToken}`;
  const meRes = await fetch(`${base}${mePath}`, { headers: authHeaders });
  const meOk = meRes.status === 200;
  checks.push({ name: 'authenticated-me-succeeds', status: meRes.status, passed: meOk });
  if (!meOk) {
    defects.push(makeDefect(phase, defects.length + 1, {
      route: mePath,
      category: 'auth-session-invalid',
      description: `Authenticated GET ${mePath} returned HTTP ${meRes.status} (expected 200).`,
      remediation: 'Verify session token/cookie verification succeeds on subsequent authenticated requests.'
    }));
  }

  // 5. Repeat login verifies seamless transparent re-hash to Argon2id
  const login2Res = await fetch(`${base}${loginPath}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
    body: JSON.stringify({ email, password })
  });
  const login2Ok = login2Res.status === 200 || login2Res.status === 201;
  checks.push({ name: 'post-upgrade-second-login', status: login2Res.status, passed: login2Ok });
  if (!login2Ok) {
    defects.push(makeDefect(phase, defects.length + 1, {
      route: loginPath,
      category: 'auth-rehash-broken',
      description: `Second login after password upgrade failed with HTTP ${login2Res.status}.`,
      remediation: 'Ensure the newly upgraded Argon2id hash persists cleanly and verifies on subsequent logins.'
    }));
  }

  return buildFunctionalVerdict({ mode: 'auth', phase, batchId, cycle, checks, defects });
}

const SYNTHETIC_QUERY_REDIRECT_RE = /^\/?\?(?:page_id|p)=\d+/i;

/**
 * Selects a balanced mix of redirects for `--mode seo` audits:
 * prioritizes explicit non-query rules (up to 70% of `maxRedirects`), fills remaining
 * slots with synthetic `/?page_id=` / `/?p=` rules, and backfills any unused slots
 * with remaining explicit rules.
 */
export function selectRedirectsForSeoAudit(rawRedirects, maxRedirects = 25) {
  const eligible = (Array.isArray(rawRedirects) ? rawRedirects : [])
    .filter((r) => r && r.from && r.to && !r.regex && (!r.actionType || r.actionType === 'url'));

  const explicitRules = [];
  const syntheticRules = [];
  for (const r of eligible) {
    if (SYNTHETIC_QUERY_REDIRECT_RE.test(String(r.from).trim())) {
      syntheticRules.push(r);
    } else {
      explicitRules.push(r);
    }
  }

  if (eligible.length <= maxRedirects) {
    return [...explicitRules, ...syntheticRules];
  }

  const explicitQuota = Math.max(1, Math.floor(maxRedirects * 0.7));
  const explicitChosen = explicitRules.slice(0, explicitQuota);
  const syntheticChosen = syntheticRules.slice(0, Math.max(0, maxRedirects - explicitChosen.length));

  if (explicitChosen.length + syntheticChosen.length < maxRedirects) {
    const remaining = maxRedirects - (explicitChosen.length + syntheticChosen.length);
    explicitChosen.push(...explicitRules.slice(explicitChosen.length, explicitChosen.length + remaining));
  }

  return [...explicitChosen, ...syntheticChosen];
}

/**
 * Phase 6 Deterministic SEO, 301 Redirects, Sitemap & Search QA (`--mode seo`).
 */
export async function runSeoMode({
  localBase,
  liveBase = null,
  routes = ['/'],
  redirectsFile = null,
  maxRedirects = 25,
  searchPath = null,
  phase = 6,
  batchId = null,
  cycle = 1
}) {
  if (!localBase) throw new Error('--mode seo requires --local');
  const base = localBase.replace(/\/+$/, '');
  const live = liveBase ? liveBase.replace(/\/+$/, '') : null;
  const checks = [];
  const defects = [];

  // 1. /sitemap.xml
  const smRes = await fetch(`${base}/sitemap.xml`);
  const smBody = await smRes.text().catch(() => '');
  const smOk = smRes.status === 200 && /<(urlset|sitemapindex)\b/i.test(smBody);
  checks.push({ name: 'sitemap-xml', status: smRes.status, passed: smOk });
  if (!smOk) {
    defects.push(makeDefect(phase, defects.length + 1, {
      severity: 'high',
      route: '/sitemap.xml',
      category: 'seo-sitemap-invalid',
      description: `GET /sitemap.xml returned HTTP ${smRes.status} or invalid XML sitemap body.`,
      remediation: 'Serve a valid XML sitemap at /sitemap.xml listing all migrated public routes.'
    }));
  }

  // 2. /robots.txt
  const rbRes = await fetch(`${base}/robots.txt`);
  const rbBody = await rbRes.text().catch(() => '');
  const rbOk = rbRes.status === 200 && rbBody.trim().length > 0;
  checks.push({ name: 'robots-txt', status: rbRes.status, passed: rbOk });
  if (!rbOk) {
    defects.push(makeDefect(phase, defects.length + 1, {
      severity: 'medium',
      route: '/robots.txt',
      category: 'seo-robots-missing',
      description: `GET /robots.txt returned HTTP ${rbRes.status} or empty content.`,
      remediation: 'Provide /robots.txt referencing the sitemap URL.'
    }));
  }

  // 3. 301/308 Redirects parity (balanced mix: explicit business rules up to 70%, then /?page_id= / /?p=)
  let redirectsSelected = 0;
  let explicitRedirectsTested = 0;
  let syntheticRedirectsTested = 0;
  if (redirectsFile) {
    if (!fs.existsSync(redirectsFile)) {
      throw new Error(`Redirects file not found: ${redirectsFile}`);
    }
    const rawRedirects = JSON.parse(fs.readFileSync(redirectsFile, 'utf8'));
    const testable = selectRedirectsForSeoAudit(rawRedirects, maxRedirects);
    redirectsSelected = testable.length;

    for (const redir of testable) {
      if (SYNTHETIC_QUERY_REDIRECT_RE.test(String(redir.from).trim())) syntheticRedirectsTested += 1;
      else explicitRedirectsTested += 1;
      const fromPath = redir.from.startsWith('/') ? redir.from : `/${redir.from}`;
      const res = await fetch(`${base}${fromPath}`, { redirect: 'manual' });
      const loc = res.headers.get('location') || '';
      const normPath = (u) => {
        try { return new URL(u, base).pathname.replace(/\/+$/, '') || '/'; } catch { return String(u).replace(/\/+$/, '') || '/'; }
      };
      const statusOk = res.status === 301 || res.status === 308 || res.status === Number(redir.status);
      const targetOk = normPath(loc) === normPath(redir.to);
      const ok = statusOk && targetOk;
      checks.push({ name: `redirect:${fromPath}`, status: res.status, location: loc, expectedTo: redir.to, passed: ok });
      if (!ok) {
        defects.push(makeDefect(phase, defects.length + 1, {
          severity: 'high',
          route: fromPath,
          category: 'redirect-mismatch',
          description: `Redirect ${fromPath} returned HTTP ${res.status} -> "${loc}" (expected ${redir.status || 301} -> "${redir.to}").`,
          remediation: 'Configure exact 301 redirects in Next.js/Astro/server middleware matching redirects.json.'
        }));
      }
    }
  }

  // 4. <head> SEO & hreflang checks per route
  for (const r of routes) {
    const routePath = r.startsWith('/') ? r : `/${r}`;
    const localRes = await fetch(`${base}${routePath}`);
    const localHtml = await localRes.text().catch(() => '');
    const localMeta = extractHeadMetadata(localHtml, routePath);
    const hasTitle = localRes.status === 200 && Boolean(localMeta.title);
    checks.push({ name: `head:${routePath}`, status: localRes.status, title: localMeta.title, passed: hasTitle });
    if (!hasTitle) {
      defects.push(makeDefect(phase, defects.length + 1, {
        severity: 'high',
        owner: 'wpreplica-frontend',
        route: routePath,
        category: 'seo-head-missing',
        description: `Route ${routePath} returned HTTP ${localRes.status} or lacked a non-empty <title>.`,
        remediation: 'Render accurate <title>, meta description, canonical, and hreflang metadata on every migrated route.'
      }));
      continue;
    }

    if (live) {
      try {
        const liveRes = await fetch(`${live}${routePath}`);
        if (liveRes.ok) {
          const liveMeta = extractHeadMetadata(await liveRes.text(), routePath);
          const missingDesc = Boolean(liveMeta.description && !localMeta.description);
          const missingHreflang = Boolean((liveMeta.hreflang || []).length > 0 && (localMeta.hreflang || []).length === 0);
          checks.push({
            name: `head-parity:${routePath}`,
            passed: !missingDesc && !missingHreflang,
            liveHreflangCount: (liveMeta.hreflang || []).length,
            localHreflangCount: (localMeta.hreflang || []).length
          });
          if (missingDesc || missingHreflang) {
            defects.push(makeDefect(phase, defects.length + 1, {
              severity: 'high',
              owner: 'wpreplica-frontend',
              route: routePath,
              category: 'seo-metadata-parity',
              description: `SEO <head> parity gap on ${routePath}: ${missingDesc ? 'missing meta description' : ''}${missingDesc && missingHreflang ? '; ' : ''}${missingHreflang ? 'missing hreflang alternates' : ''}.`,
              remediation: 'Populate meta description and Polylang/WPML hreflang links from seo.json / seo-head-live.json and translations.json.'
            }));
          }
        }
      } catch { /* live unreachable ignored here */ }
    }
  }

  // 5. Optional search check
  if (searchPath) {
    const sRes = await fetch(`${base}${searchPath.startsWith('/') ? searchPath : `/${searchPath}`}`);
    const sBody = await sRes.text().catch(() => '');
    const sOk = sRes.status === 200 && sBody.trim().length > 0;
    checks.push({ name: `search:${searchPath}`, status: sRes.status, passed: sOk });
    if (!sOk) {
      defects.push(makeDefect(phase, defects.length + 1, {
        severity: 'high',
        route: searchPath,
        category: 'search-failed',
        description: `Search endpoint ${searchPath} returned HTTP ${sRes.status} or empty response.`,
        remediation: 'Verify migrated blog/CPT search endpoint executes queries and returns results cleanly.'
      }));
    }
  }

  return buildFunctionalVerdict({
    mode: 'seo',
    phase,
    batchId,
    cycle,
    checks,
    defects,
    extraSummary: {
      redirectsSelected,
      explicitRedirectsTested,
      syntheticRedirectsTested
    }
  });
}

async function countSmtpCapturedMessages({ smtpCaptureUrl, smtpCaptureFile }) {
  if (smtpCaptureUrl) {
    const res = await fetch(smtpCaptureUrl, { headers: { Accept: 'application/json' } });
    if (!res.ok) throw new Error(`SMTP capture API ${smtpCaptureUrl} returned HTTP ${res.status}`);
    const data = await res.json();
    if (Array.isArray(data)) return data.length;
    if (typeof data.total === 'number') return data.total;
    if (Array.isArray(data.messages)) return data.messages.length;
    return 0;
  }
  if (smtpCaptureFile) {
    if (!fs.existsSync(smtpCaptureFile)) return 0;
    const raw = fs.readFileSync(smtpCaptureFile, 'utf8').trim();
    if (!raw) return 0;
    if (raw.startsWith('[')) return JSON.parse(raw).length;
    return raw.split(/\r?\n/).filter((l) => l.trim().length > 0).length;
  }
  return null;
}

/**
 * Phase 7 Deterministic Forms & Local SMTP Sink QA (`--mode forms`).
 */
export async function runFormsMode({
  localBase,
  formPath = '/api/forms/contact',
  validPayload = { name: 'WPReplica QA', email: 'qa@example.test', message: 'Automated Phase 7 QA verification' },
  invalidPayload = {},
  honeypotField = null,
  smtpCaptureUrl = null,
  smtpCaptureFile = null,
  phase = 7,
  batchId = null,
  cycle = 1
}) {
  if (!localBase) throw new Error('--mode forms requires --local');
  const base = localBase.replace(/\/+$/, '');
  const checks = [];
  const defects = [];

  // 1. Invalid payload rejected with 400 or 422
  const invRes = await fetch(`${base}${formPath}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
    body: JSON.stringify(invalidPayload)
  });
  const invOk = invRes.status === 400 || invRes.status === 422;
  checks.push({ name: 'invalid-payload-rejected', status: invRes.status, passed: invOk });
  if (!invOk) {
    defects.push(makeDefect(phase, defects.length + 1, {
      severity: 'high',
      route: formPath,
      category: 'form-validation-missing',
      description: `POST ${formPath} with invalid payload returned HTTP ${invRes.status} (expected 400 or 422).`,
      remediation: 'Add server-side schema validation (Zod/Valibot) rejecting empty/malformed form fields.'
    }));
  }

  const beforeCount = await countSmtpCapturedMessages({ smtpCaptureUrl, smtpCaptureFile });

  // 2. Optional honeypot spam defense
  if (honeypotField) {
    const spamRes = await fetch(`${base}${formPath}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
      body: JSON.stringify({ ...validPayload, [honeypotField]: 'http://spam-bot.invalid' })
    });
    const afterSpamCount = await countSmtpCapturedMessages({ smtpCaptureUrl, smtpCaptureFile });
    const rejectedOrDropped = (spamRes.status === 400 || spamRes.status === 422) ||
      (beforeCount !== null && afterSpamCount === beforeCount);
    checks.push({ name: 'honeypot-spam-blocked', status: spamRes.status, passed: rejectedOrDropped });
    if (!rejectedOrDropped) {
      defects.push(makeDefect(phase, defects.length + 1, {
        severity: 'high',
        route: formPath,
        category: 'form-honeypot-bypass',
        description: `Honeypot submission with "${honeypotField}" populated was neither rejected nor dropped before SMTP delivery.`,
        remediation: 'Drop or reject form submissions when the hidden honeypot field is non-empty.'
      }));
    }
  }

  const preValidCount = await countSmtpCapturedMessages({ smtpCaptureUrl, smtpCaptureFile });

  // 3. Valid form submission succeeds
  const validRes = await fetch(`${base}${formPath}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
    body: JSON.stringify(validPayload)
  });
  const validOk = validRes.status === 200 || validRes.status === 201;
  checks.push({ name: 'valid-submission-accepted', status: validRes.status, passed: validOk });
  if (!validOk) {
    defects.push(makeDefect(phase, defects.length + 1, {
      route: formPath,
      category: 'form-submission-failed',
      description: `Valid POST ${formPath} returned HTTP ${validRes.status} (expected 200 or 201).`,
      remediation: 'Fix form handler submission persistence and local SMTP transport wiring.'
    }));
  }

  // 4. Local SMTP sink verification
  if (smtpCaptureUrl || smtpCaptureFile) {
    const afterValidCount = await countSmtpCapturedMessages({ smtpCaptureUrl, smtpCaptureFile });
    const delivered = preValidCount !== null && afterValidCount > preValidCount;
    checks.push({ name: 'smtp-local-sink-captured', before: preValidCount, after: afterValidCount, passed: delivered });
    if (!delivered) {
      defects.push(makeDefect(phase, defects.length + 1, {
        route: formPath,
        category: 'smtp-delivery-missing',
        description: `No email captured in local SMTP sink after valid submission (before=${preValidCount}, after=${afterValidCount}).`,
        remediation: 'Verify SMTP_CAPTURE_MODE=local routes outbound form notifications to Mailpit or the local JSONL sink.'
      }));
    }
  }

  return buildFunctionalVerdict({ mode: 'forms', phase, batchId, cycle, checks, defects });
}

/**
 * Phase 8 Deterministic Admin CRUD & Runtime Media Upload QA (`--mode admin`).
 */
export async function runAdminMode({
  localBase,
  adminLoginPath = '/api/auth/login',
  adminEmail,
  adminPassword,
  crudPath = '/api/admin/products',
  createPayload = { title: 'WPReplica QA Product', slug: 'wpreplica-qa-product', price: 19.99 },
  updatePayload = { price: 24.99 },
  uploadPath = null,
  phase = 8,
  batchId = null,
  cycle = 1
}) {
  if (!localBase || !adminEmail || !adminPassword) {
    throw new Error('--mode admin requires --local, --admin-email, and --admin-password');
  }
  const base = localBase.replace(/\/+$/, '');
  const checks = [];
  const defects = [];

  // 1. Unauthenticated guard on /admin CRUD API
  const guardRes = await fetch(`${base}${crudPath}`, { headers: { Accept: 'application/json' } });
  const guardOk = guardRes.status === 401 || guardRes.status === 403;
  checks.push({ name: 'admin-unauthenticated-blocked', status: guardRes.status, passed: guardOk });
  if (!guardOk) {
    defects.push(makeDefect(phase, defects.length + 1, {
      route: crudPath,
      category: 'admin-auth-guard-missing',
      description: `Unauthenticated GET ${crudPath} returned HTTP ${guardRes.status} (expected 401 or 403).`,
      remediation: 'Require authenticated administrator role on every /api/admin/* endpoint.'
    }));
  }

  // 2. Admin login
  const loginRes = await fetch(`${base}${adminLoginPath}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
    body: JSON.stringify({ email: adminEmail, password: adminPassword })
  });
  const loginBody = await loginRes.json().catch(() => ({}));
  const { cookieHeader } = extractCookieHeader(loginRes);
  const bearerToken = loginBody.token || loginBody.accessToken || null;
  const authOk = (loginRes.status === 200 || loginRes.status === 201) && Boolean(cookieHeader || bearerToken);
  checks.push({ name: 'admin-login', status: loginRes.status, passed: authOk });
  if (!authOk) {
    defects.push(makeDefect(phase, defects.length + 1, {
      route: adminLoginPath,
      category: 'admin-login-failed',
      description: `Admin login at ${adminLoginPath} failed with HTTP ${loginRes.status}.`,
      remediation: 'Ensure migrated administrator account can sign in and receive an admin session.'
    }));
    return buildFunctionalVerdict({ mode: 'admin', phase, batchId, cycle, checks, defects });
  }

  const authHeaders = { Accept: 'application/json' };
  if (cookieHeader) authHeaders.Cookie = cookieHeader;
  if (bearerToken) authHeaders.Authorization = `Bearer ${bearerToken}`;

  // 3. Create record (POST)
  const createRes = await fetch(`${base}${crudPath}`, {
    method: 'POST',
    headers: { ...authHeaders, 'Content-Type': 'application/json' },
    body: JSON.stringify(createPayload)
  });
  const createBody = await createRes.json().catch(() => ({}));
  const createdId = createBody.id ?? createBody.data?.id ?? createBody.product?.id ?? createBody.item?.id ?? null;
  const createOk = (createRes.status === 200 || createRes.status === 201) && createdId !== null && createdId !== undefined;
  checks.push({ name: 'admin-crud-create', status: createRes.status, createdId, passed: createOk });
  if (!createOk) {
    defects.push(makeDefect(phase, defects.length + 1, {
      route: crudPath,
      category: 'admin-crud-create-failed',
      description: `POST ${crudPath} returned HTTP ${createRes.status} or omitted created record id.`,
      remediation: 'Return HTTP 201 with `{ id, ... }` from admin POST creation endpoints.'
    }));
  }

  if (createdId !== null && createdId !== undefined) {
    const itemUrl = `${base}${crudPath.replace(/\/+$/, '')}/${encodeURIComponent(String(createdId))}`;

    // 4. Read record (GET)
    const getRes = await fetch(itemUrl, { headers: authHeaders });
    const getOk = getRes.status === 200;
    checks.push({ name: 'admin-crud-read', status: getRes.status, passed: getOk });
    if (!getOk) {
      defects.push(makeDefect(phase, defects.length + 1, {
        route: `${crudPath}/${createdId}`,
        category: 'admin-crud-read-failed',
        description: `GET ${crudPath}/${createdId} returned HTTP ${getRes.status} after creation.`,
        remediation: 'Verify created records persist to the database and are immediately readable.'
      }));
    }

    // 5. Update record (PATCH fallback PUT)
    let updRes = await fetch(itemUrl, {
      method: 'PATCH',
      headers: { ...authHeaders, 'Content-Type': 'application/json' },
      body: JSON.stringify(updatePayload)
    });
    if (updRes.status === 405) {
      updRes = await fetch(itemUrl, {
        method: 'PUT',
        headers: { ...authHeaders, 'Content-Type': 'application/json' },
        body: JSON.stringify({ ...createPayload, ...updatePayload })
      });
    }
    const updOk = updRes.status === 200 || updRes.status === 204;
    checks.push({ name: 'admin-crud-update', status: updRes.status, passed: updOk });
    if (!updOk) {
      defects.push(makeDefect(phase, defects.length + 1, {
        route: `${crudPath}/${createdId}`,
        category: 'admin-crud-update-failed',
        description: `PATCH/PUT ${crudPath}/${createdId} returned HTTP ${updRes.status}.`,
        remediation: 'Ensure admin update endpoint saves edits cleanly.'
      }));
    }

    // 6. Optional runtime media upload + HTTP 200 fetchability test (catches Next.js `public/` 404 trap!)
    if (uploadPath) {
      const tinyPng = new PNG({ width: 1, height: 1 });
      tinyPng.data[0] = 34; tinyPng.data[1] = 197; tinyPng.data[2] = 94; tinyPng.data[3] = 255;
      const pngBuf = PNG.sync.write(tinyPng);
      const fd = new FormData();
      fd.append('file', new Blob([pngBuf], { type: 'image/png' }), 'wpreplica-qa-upload.png');

      const upRes = await fetch(`${base}${uploadPath}`, {
        method: 'POST',
        headers: authHeaders,
        body: fd
      });
      const upBody = await upRes.json().catch(() => ({}));
      const uploadedUrl = upBody.url || upBody.path || upBody.data?.url || null;
      let fetchOk = false;
      let fetchStatus = null;
      if ((upRes.status === 200 || upRes.status === 201) && uploadedUrl) {
        const target = /^https?:\/\//i.test(uploadedUrl) ? uploadedUrl : `${base}${uploadedUrl.startsWith('/') ? '' : '/'}${uploadedUrl}`;
        const assetRes = await fetch(target);
        fetchStatus = assetRes.status;
        const assetBuf = Buffer.from(await assetRes.arrayBuffer());
        fetchOk = assetRes.status === 200 && assetBuf.length > 0;
      }
      checks.push({ name: 'admin-runtime-upload-fetchable', uploadStatus: upRes.status, uploadedUrl, fetchStatus, passed: fetchOk });
      if (!fetchOk) {
        defects.push(makeDefect(phase, defects.length + 1, {
          route: uploadPath,
          category: 'runtime-upload-404',
          description: `Uploaded image at ${uploadPath} (status=${upRes.status}, url=${uploadedUrl}) failed runtime fetch (status=${fetchStatus}). In Next.js production, files written to public/ after build return 404 unless served via /api/uploads/[...path] or external S3/R2 storage.`,
          remediation: 'Serve runtime-uploaded media via a dynamic API route (/api/uploads/[...path]) with path-traversal guards or S3/R2 storage.'
        }));
      }
    }

    // 7. Delete record & confirm cleanup
    const delRes = await fetch(itemUrl, { method: 'DELETE', headers: authHeaders });
    const delOk = delRes.status === 200 || delRes.status === 204;
    checks.push({ name: 'admin-crud-delete', status: delRes.status, passed: delOk });
    if (!delOk) {
      defects.push(makeDefect(phase, defects.length + 1, {
        route: `${crudPath}/${createdId}`,
        category: 'admin-crud-delete-failed',
        description: `DELETE ${crudPath}/${createdId} returned HTTP ${delRes.status}.`,
        remediation: 'Implement clean record deletion in /admin CRUD API.'
      }));
    }
  }

  return buildFunctionalVerdict({ mode: 'admin', phase, batchId, cycle, checks, defects });
}

function parseSimilarityArg(argv, i, flagName) {
  const val = Number.parseFloat(requireFlagValue(argv, i, flagName));
  if (!Number.isFinite(val) || val < 0 || val > 100) {
    throw new Error(`${flagName} must be a number between 0 and 100, got "${argv[i + 1]}"`);
  }
  return val;
}

export function parseArgs(argv) {
  const args = {
    mode: 'visual',
    routes: [],
    minSimilarity: 95.0,
    minSimilarityDesktop: null,
    minSimilarityTablet: null,
    minSimilarityMobile: null,
    maskSelectors: [],
    dismissOverlays: true,
    out: '.wpreplica/reports/parity',
    phase: null,
    batchId: null,
    cycle: 1,
    maxRedirects: 25
  };
  for (let i = 2; i < argv.length; i += 1) {
    const a = argv[i];
    if (a === '--mode') { args.mode = requireFlagValue(argv, i, a).toLowerCase(); i += 1; }
    else if (a === '--live') { args.live = requireFlagValue(argv, i, a); i += 1; }
    else if (a === '--local') { args.local = requireFlagValue(argv, i, a); i += 1; }
    else if (a === '--routes') { args.routesFile = requireFlagValue(argv, i, a); i += 1; }
    else if (a === '--route') { args.routes.push(requireFlagValue(argv, i, a)); i += 1; }
    else if (a === '--out') { args.out = requireFlagValue(argv, i, a); i += 1; }
    else if (a === '--verdict-out') { args.verdictOut = requireFlagValue(argv, i, a); i += 1; }
    else if (a === '--phase') { args.phase = parseStrictInt(requireFlagValue(argv, i, a), '--phase', { min: 0, max: 9 }); i += 1; }
    else if (a === '--batch') { args.batchId = requireFlagValue(argv, i, a); i += 1; }
    else if (a === '--cycle') { args.cycle = parseStrictInt(requireFlagValue(argv, i, a), '--cycle', { min: 1, max: 99 }); i += 1; }
    else if (a === '--min-similarity') {
      args.minSimilarity = parseSimilarityArg(argv, i, a);
      i += 1;
    } else if (a === '--min-similarity-desktop') {
      args.minSimilarityDesktop = parseSimilarityArg(argv, i, a);
      i += 1;
    } else if (a === '--min-similarity-tablet') {
      args.minSimilarityTablet = parseSimilarityArg(argv, i, a);
      i += 1;
    } else if (a === '--min-similarity-mobile') {
      args.minSimilarityMobile = parseSimilarityArg(argv, i, a);
      i += 1;
    } else if (a === '--mask-selectors' || a === '--hide-selectors') {
      args.maskSelectors.push(...requireFlagValue(argv, i, a).split(',').map((s) => s.trim()).filter(Boolean));
      i += 1;
    } else if (a === '--no-dismiss-overlays') { args.dismissOverlays = false; }
    // Auth mode flags
    else if (a === '--login-path') { args.loginPath = requireFlagValue(argv, i, a); i += 1; }
    else if (a === '--me-path') { args.mePath = requireFlagValue(argv, i, a); i += 1; }
    else if (a === '--test-email') { args.testEmail = requireFlagValue(argv, i, a); i += 1; }
    else if (a === '--test-password') { args.testPassword = requireFlagValue(argv, i, a); i += 1; }
    else if (a === '--bad-password') { args.badPassword = requireFlagValue(argv, i, a); i += 1; }
    // SEO mode flags
    else if (a === '--redirects-file') { args.redirectsFile = requireFlagValue(argv, i, a); i += 1; }
    else if (a === '--max-redirects') { args.maxRedirects = parseStrictInt(requireFlagValue(argv, i, a), '--max-redirects', { min: 1, max: 500 }); i += 1; }
    else if (a === '--search-path') { args.searchPath = requireFlagValue(argv, i, a); i += 1; }
    // Forms mode flags
    else if (a === '--form-path') { args.formPath = requireFlagValue(argv, i, a); i += 1; }
    else if (a === '--valid-payload-json') { args.validPayloadJson = requireFlagValue(argv, i, a); i += 1; }
    else if (a === '--invalid-payload-json') { args.invalidPayloadJson = requireFlagValue(argv, i, a); i += 1; }
    else if (a === '--honeypot-field') { args.honeypotField = requireFlagValue(argv, i, a); i += 1; }
    else if (a === '--smtp-capture-url') { args.smtpCaptureUrl = requireFlagValue(argv, i, a); i += 1; }
    else if (a === '--smtp-capture-file') { args.smtpCaptureFile = requireFlagValue(argv, i, a); i += 1; }
    // Admin mode flags
    else if (a === '--admin-login-path') { args.adminLoginPath = requireFlagValue(argv, i, a); i += 1; }
    else if (a === '--admin-email') { args.adminEmail = requireFlagValue(argv, i, a); i += 1; }
    else if (a === '--admin-password') { args.adminPassword = requireFlagValue(argv, i, a); i += 1; }
    else if (a === '--crud-path') { args.crudPath = requireFlagValue(argv, i, a); i += 1; }
    else if (a === '--create-payload-json') { args.createPayloadJson = requireFlagValue(argv, i, a); i += 1; }
    else if (a === '--update-payload-json') { args.updatePayloadJson = requireFlagValue(argv, i, a); i += 1; }
    else if (a === '--upload-path') { args.uploadPath = requireFlagValue(argv, i, a); i += 1; }
    else if (a === '--help' || a === '-h') { args.help = true; }
    else { throw new Error(`Unknown flag: ${a}`); }
  }
  const allowedModes = new Set(['visual', 'auth', 'seo', 'forms', 'admin']);
  if (!args.help && !allowedModes.has(args.mode)) {
    throw new Error(`Unsupported --mode "${args.mode}". Allowed modes: ${[...allowedModes].join(', ')}`);
  }
  return args;
}

function writeVerdictOutputs(args, evaluation, extraPayload = {}) {
  fs.mkdirSync(args.out, { recursive: true });
  const metricsFile = path.join(args.out, 'metrics.json');
  fs.writeFileSync(metricsFile, `${JSON.stringify({ ...extraPayload, ...evaluation }, null, 2)}\n`, 'utf8');
  if (args.verdictOut) {
    fs.mkdirSync(path.dirname(args.verdictOut), { recursive: true });
    fs.writeFileSync(args.verdictOut, `${JSON.stringify(evaluation, null, 2)}\n`, 'utf8');
  }
  console.log(`Judge (${evaluation.mode}) Verdict: ${evaluation.verdict} (checks=${evaluation.summary.checksExecuted}, defects=${evaluation.defects.length})`);
  console.log(`Detailed report saved -> ${metricsFile}`);
  process.exit(evaluation.verdict === 'PASS' ? 0 : 2);
}

async function main() {
  const args = parseArgs(process.argv);
  if (args.help || !args.local || (args.mode === 'visual' && !args.live)) {
    console.log([
      'WPReplica Adversarial QA Judge Runner (wpreplica-judge)',
      '',
      'Usage:',
      '  Visual (default): wpreplica-judge --mode visual --live https://example.com --local http://localhost:3000 [--routes routes.json | --route /] [--out dir] [--verdict-out verdict.json] [--phase 5] [--min-similarity 95] [--min-similarity-desktop N] [--min-similarity-tablet N] [--min-similarity-mobile N] [--mask-selectors ".banner"] [--no-dismiss-overlays]',
      '  Auth (Phase 4):   wpreplica-judge --mode auth --local http://localhost:3000 --test-email u@example.com --test-password secret [--login-path /api/auth/login] [--me-path /api/auth/me] --phase 4 --verdict-out verdict.json',
      '  SEO (Phase 6):    wpreplica-judge --mode seo --local http://localhost:3000 [--live https://example.com] [--redirects-file .wpreplica/manifests/redirects.json] [--routes routes.json] [--search-path "/api/search?q=test"] --phase 6 --verdict-out verdict.json',
      '  Forms (Phase 7):  wpreplica-judge --mode forms --local http://localhost:3000 [--form-path /api/forms/contact] [--honeypot-field website] [--smtp-capture-url http://localhost:8025/api/v1/messages | --smtp-capture-file sink.jsonl] --phase 7 --verdict-out verdict.json',
      '  Admin (Phase 8):  wpreplica-judge --mode admin --local http://localhost:3000 --admin-email admin@example.com --admin-password secret [--crud-path /api/admin/products] [--upload-path /api/admin/upload] --phase 8 --verdict-out verdict.json'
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

  if (args.mode === 'auth') {
    const ev = await runAuthMode({
      localBase: args.local,
      loginPath: args.loginPath,
      mePath: args.mePath,
      email: args.testEmail,
      password: args.testPassword,
      badPassword: args.badPassword,
      phase: args.phase ?? 4,
      batchId: args.batchId,
      cycle: args.cycle
    });
    return writeVerdictOutputs(args, ev, { localUrl: scrubString(args.local) });
  }

  if (args.mode === 'seo') {
    const ev = await runSeoMode({
      localBase: args.local,
      liveBase: args.live || null,
      routes,
      redirectsFile: args.redirectsFile || null,
      maxRedirects: args.maxRedirects,
      searchPath: args.searchPath || null,
      phase: args.phase ?? 6,
      batchId: args.batchId,
      cycle: args.cycle
    });
    return writeVerdictOutputs(args, ev, { localUrl: scrubString(args.local), liveUrl: args.live ? scrubString(args.live) : null });
  }

  if (args.mode === 'forms') {
    const ev = await runFormsMode({
      localBase: args.local,
      formPath: args.formPath,
      validPayload: args.validPayloadJson ? JSON.parse(args.validPayloadJson) : undefined,
      invalidPayload: args.invalidPayloadJson ? JSON.parse(args.invalidPayloadJson) : undefined,
      honeypotField: args.honeypotField || null,
      smtpCaptureUrl: args.smtpCaptureUrl || null,
      smtpCaptureFile: args.smtpCaptureFile || null,
      phase: args.phase ?? 7,
      batchId: args.batchId,
      cycle: args.cycle
    });
    return writeVerdictOutputs(args, ev, { localUrl: scrubString(args.local) });
  }

  if (args.mode === 'admin') {
    const ev = await runAdminMode({
      localBase: args.local,
      adminLoginPath: args.adminLoginPath,
      adminEmail: args.adminEmail,
      adminPassword: args.adminPassword,
      crudPath: args.crudPath,
      createPayload: args.createPayloadJson ? JSON.parse(args.createPayloadJson) : undefined,
      updatePayload: args.updatePayloadJson ? JSON.parse(args.updatePayloadJson) : undefined,
      uploadPath: args.uploadPath || null,
      phase: args.phase ?? 8,
      batchId: args.batchId,
      cycle: args.cycle
    });
    return writeVerdictOutputs(args, ev, { localUrl: scrubString(args.local) });
  }

  // Visual parity mode
  const hideSelectors = [
    ...(args.dismissOverlays ? DEFAULT_OVERLAY_SELECTORS : []),
    ...args.maskSelectors
  ];

  fs.mkdirSync(args.out, { recursive: true });
  const { chromium } = await loadPlaywright();
  const browser = await chromium.launch({ headless: true });
  const context = await browser.newContext();

  const routeResults = [];
  const liveBase = args.live.replace(/\/+$/, '');
  const localBase = args.local.replace(/\/+$/, '');

  try {
    for (const routePath of routes) {
      const slug = slugifyRoute(routePath);

      for (const vp of VIEWPORTS) {
        const liveRes = await auditSingleUrl(context, `${liveBase}${routePath}`, vp, hideSelectors);
        const localRes = await auditSingleUrl(context, `${localBase}${routePath}`, vp, hideSelectors);

        // Clamp live screenshot width to vp.width when the live WP site overflows horizontally
        const cmp = comparePngBuffers(liveRes.screenshot, localRes.screenshot, { clipLiveWidth: vp.width });

        const liveFile = path.join(args.out, `live-${slug}-${vp.name}.png`);
        const localFile = path.join(args.out, `local-${slug}-${vp.name}.png`);
        const diffFile = path.join(args.out, `diff-${slug}-${vp.name}.png`);

        fs.writeFileSync(liveFile, cmp.croppedLivePngBuffer);
        fs.writeFileSync(localFile, localRes.screenshot);
        fs.writeFileSync(diffFile, cmp.diffPngBuffer);

        routeResults.push({
          route: routePath,
          viewport: vp.name,
          similarityPercent: cmp.similarityPercent,
          heightDeltaPx: cmp.heightDeltaPx,
          liveSiteHorizontalOverflowPx: Math.max(liveRes.audit.horizontalOverflowPx || 0, cmp.liveCroppedOverflowPx),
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
    minSimilarityByViewport: {
      desktop: args.minSimilarityDesktop,
      tablet: args.minSimilarityTablet,
      mobile: args.minSimilarityMobile
    },
    phase: args.phase,
    batchId: args.batchId,
    cycle: args.cycle
  });

  writeVerdictOutputs(args, evaluation, {
    liveUrl: scrubString(args.live),
    localUrl: scrubString(args.local),
    results: routeResults
  });
}

if (isMainEntrypoint(import.meta.url)) {
  main().catch((err) => {
    console.error(`Error: ${err.message}`);
    process.exit(1);
  });
}
