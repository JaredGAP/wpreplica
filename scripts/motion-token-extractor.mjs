#!/usr/bin/env node
/**
 * Live WordPress Design-Token & Animation Telemetry Extractor (wpreplica-motion).
 *
 * Uses Playwright against the live online site to extract:
 * 1. `design-tokens.json`: deduplicated loaded web fonts, full typography scale
 *    (body, h1..h6, p, small, a, button), CSS custom properties from :root, body,
 *    and Elementor `.elementor-kit-*` (including inside @layer/@media/@supports),
 *    brand palette, radii, shadows, container widths, and header/footer heights.
 * 2. `motion-telemetry.json`: @keyframes (recursing nested CSS rules), transitions,
 *    animation/carousel/smooth-scroll libraries (GSAP, ScrollTrigger, AOS, WOW,
 *    Swiper, Slick, Owl, Lottie, Lenis, Locomotive Scroll, Elementor Motion),
 *    per-stop scroll-reveal deltas, and sticky header mutations.
 */

import fs from 'node:fs';
import path from 'node:path';
import { isMainEntrypoint, loadPlaywright, normalizeRouteList, requireFlagValue } from './lib/cli-utils.mjs';
import { scrubString } from './lib/secret-scrubber.mjs';

export { normalizeRouteList };

export const CSS_TOKEN_SELECTOR_PATTERNS = {
  root: '(?:^|[\\s,>+~(]|html):root(?=$|[\\s,:{.[>+~)])',
  body: '(?:^|[\\s,>+~(])body(?=$|[\\s,:{.[>+~)])',
  kit: '\\.elementor-kit-'
};

export function parseArgs(argv) {
  const args = { routes: [], out: '.wpreplica/manifests' };
  for (let i = 2; i < argv.length; i += 1) {
    const a = argv[i];
    if (a === '--url') { args.url = requireFlagValue(argv, i, a); i += 1; }
    else if (a === '--routes') { args.routesFile = requireFlagValue(argv, i, a); i += 1; }
    else if (a === '--route') { args.routes.push(requireFlagValue(argv, i, a)); i += 1; }
    else if (a === '--out') { args.out = requireFlagValue(argv, i, a); i += 1; }
    else if (a === '--help' || a === '-h') { args.help = true; }
    else { throw new Error(`Unknown flag: ${a}`); }
  }
  return args;
}

async function navigateResilient(page, targetUrl) {
  await page.goto(targetUrl, { waitUntil: 'domcontentloaded', timeout: 45_000 });
  try {
    await page.waitForLoadState('networkidle', { timeout: 6_000 });
  } catch {
    // Live WP sites with persistent analytics/chat sockets may never reach networkidle
  }
  await page.waitForTimeout(600);
}

async function extractPageTelemetry(page, targetUrl) {
  await navigateResilient(page, targetUrl);

  const initial = await page.evaluate((patterns) => {
    const rootRe = new RegExp(patterns.root);
    const bodyRe = new RegExp(patterns.body);
    const kitRe = new RegExp(patterns.kit);

    // 1. Deduplicated loaded fonts
    const fontSeen = new Set();
    const loadedFonts = [];
    for (const f of Array.from(document.fonts || [])) {
      if (f.status !== 'loaded') continue;
      const key = `${f.family}|${f.weight}|${f.style}`;
      if (fontSeen.has(key)) continue;
      fontSeen.add(key);
      loadedFonts.push({ family: f.family, weight: f.weight, style: f.style });
    }

    const fontLinks = Array.from(document.querySelectorAll('link[rel="stylesheet"]'))
      .map((l) => l.href)
      .filter((href) => /fonts\.googleapis|typekit|use\.fontawesome|fonts/i.test(href));

    // 2. Recursive stylesheet traversal (@layer, @media, @supports, :root, body, .elementor-kit-*)
    const rootStyle = getComputedStyle(document.documentElement);
    const bodyStyle = document.body ? getComputedStyle(document.body) : rootStyle;
    const kitEl = document.querySelector('[class*="elementor-kit-"]');
    const kitStyle = kitEl ? getComputedStyle(kitEl) : null;

    const cssVars = {};
    const keyframes = [];
    const fontFaceUrls = new Set();

    function walkRules(ruleList) {
      for (const rule of Array.from(ruleList || [])) {
        if (rule.type === CSSRule.KEYFRAMES_RULE) {
          keyframes.push({ name: rule.name, cssText: rule.cssText.slice(0, 800) });
          continue;
        }
        if (rule.type === CSSRule.FONT_FACE_RULE && rule.style) {
          const src = rule.style.getPropertyValue('src') || '';
          for (const m of src.matchAll(/url\((['"]?)([^'")]+)\1\)/g)) {
            if (m[2] && !m[2].startsWith('data:')) fontFaceUrls.add(m[2]);
          }
          continue;
        }
        // Extract style props first (handles modern CSS Nesting rules having BOTH style and cssRules!)
        const sel = rule.selectorText || '';
        const isRoot = rootRe.test(sel);
        const isBody = bodyRe.test(sel);
        const isKit = kitRe.test(sel);
        if (rule.style && (isRoot || isBody || isKit)) {
          const targetStyle = isKit && kitStyle ? kitStyle : (isBody && !isRoot ? bodyStyle : rootStyle);
          for (let i = 0; i < rule.style.length; i += 1) {
            const prop = rule.style[i];
            if (prop.startsWith('--')) {
              const val = targetStyle.getPropertyValue(prop).trim() || rule.style.getPropertyValue(prop).trim();
              if (val) cssVars[prop] = val;
            }
          }
        }
        if (rule.cssRules && rule.cssRules.length > 0) {
          walkRules(rule.cssRules);
        }
      }
    }

    for (const sheet of Array.from(document.styleSheets)) {
      try {
        walkRules(sheet.cssRules);
      } catch {
        // cross-origin stylesheet
      }
    }

    // 3. Full typography scale (body, h1..h6, p, small, a, button)
    const typography = {};
    for (const sel of ['body', 'h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'p', 'small', 'a', 'button']) {
      const el = document.querySelector(sel);
      if (!el) continue;
      const cs = getComputedStyle(el);
      typography[sel] = {
        fontFamily: cs.fontFamily,
        fontSize: cs.fontSize,
        fontWeight: cs.fontWeight,
        lineHeight: cs.lineHeight,
        letterSpacing: cs.letterSpacing,
        color: cs.color
      };
    }

    // 4. Layout dimensions & palette histogram
    const bgColors = new Map();
    const textColors = new Map();
    const radii = new Set();
    const shadows = new Set();
    const maxWidths = new Set();

    const nodes = Array.from(
      document.querySelectorAll('body, header, nav, main, section, article, footer, button, a, .container, [class*="container"], [class*="wrapper"], [class*="btn"]')
    ).slice(0, 250);
    for (const el of nodes) {
      const cs = getComputedStyle(el);
      if (cs.backgroundColor && cs.backgroundColor !== 'rgba(0, 0, 0, 0)') {
        bgColors.set(cs.backgroundColor, (bgColors.get(cs.backgroundColor) || 0) + 1);
      }
      if (cs.color) textColors.set(cs.color, (textColors.get(cs.color) || 0) + 1);
      if (cs.borderRadius && cs.borderRadius !== '0px') radii.add(cs.borderRadius);
      if (cs.boxShadow && cs.boxShadow !== 'none') shadows.add(cs.boxShadow);
      if (cs.maxWidth && cs.maxWidth !== 'none' && cs.maxWidth !== '100%') maxWidths.add(cs.maxWidth);
    }

    const header = document.querySelector('header');
    const footer = document.querySelector('footer');
    const layout = {
      containerMaxWidths: Array.from(maxWidths).slice(0, 8),
      headerHeightPx: header ? Math.round(header.getBoundingClientRect().height) : null,
      footerHeightPx: footer ? Math.round(footer.getBoundingClientRect().height) : null
    };

    const transitions = [];
    for (const el of Array.from(document.querySelectorAll('a, button, header, nav, img, section, [class*="card"]')).slice(0, 120)) {
      const cs = getComputedStyle(el);
      if (cs.transitionDuration && cs.transitionDuration !== '0s') {
        transitions.push({
          tag: el.tagName.toLowerCase(),
          className: typeof el.className === 'string' ? el.className.slice(0, 80) : '',
          property: cs.transitionProperty,
          duration: cs.transitionDuration,
          timingFunction: cs.transitionTimingFunction
        });
      }
    }

    // 5. Motion, carousel & smooth-scroll libraries
    const libraries = {
      gsap: Boolean(window.gsap),
      scrollTrigger: Boolean(window.ScrollTrigger),
      aos: Boolean(window.AOS || document.querySelector('[data-aos]')),
      wow: Boolean(window.WOW || document.querySelector('.wow')),
      swiper: Boolean(window.Swiper || document.querySelector('.swiper, .swiper-container')),
      slick: Boolean(document.querySelector('.slick-slider')),
      owlCarousel: Boolean(document.querySelector('.owl-carousel')),
      lottie: Boolean(document.querySelector('lottie-player, dotlottie-player, [data-widget_type*="lottie"]')),
      lenis: Boolean(window.Lenis || document.documentElement.classList.contains('lenis')),
      locomotiveScroll: Boolean(window.LocomotiveScroll || document.querySelector('[data-scroll-container]')),
      elementorMotion: Boolean(document.querySelector('[data-settings*="motion_fx"], [data-settings*="_animation"], .elementor-invisible'))
    };

    const headerBefore = header
      ? {
          height: header.getBoundingClientRect().height,
          position: getComputedStyle(header).position,
          backgroundColor: getComputedStyle(header).backgroundColor,
          className: header.className
        }
      : null;

    const tracked = Array.from(document.querySelectorAll('[data-aos], .wow, .elementor-invisible, [data-settings*="_animation"], section, article')).slice(0, 60);
    const beforeScroll = tracked.map((el, idx) => {
      el.setAttribute('data-wpreplica-track', String(idx));
      const cs = getComputedStyle(el);
      return {
        idx,
        tag: el.tagName.toLowerCase(),
        className: typeof el.className === 'string' ? el.className.slice(0, 80) : '',
        aos: el.getAttribute('data-aos'),
        opacity: cs.opacity,
        transform: cs.transform
      };
    });

    const sortTop = (map) => Array.from(map.entries()).sort((a, b) => b[1] - a[1]).slice(0, 16).map(([value, count]) => ({ value, count }));

    return {
      designTokens: {
        loadedFonts,
        fontLinks,
        fontFaceUrls: Array.from(fontFaceUrls).slice(0, 40),
        cssVariables: cssVars,
        typography,
        layout,
        palette: {
          backgrounds: sortTop(bgColors),
          textColors: sortTop(textColors)
        },
        radii: Array.from(radii).slice(0, 12),
        shadows: Array.from(shadows).slice(0, 12)
      },
      motionInitial: {
        libraries,
        keyframesCount: keyframes.length,
        keyframes: keyframes.slice(0, 40),
        transitionsSample: transitions.slice(0, 30),
        headerBefore,
        beforeScroll
      }
    };
  }, CSS_TOKEN_SELECTOR_PATTERNS);

  // Sample mutations at EACH scroll checkpoint so reversible animations are captured
  const totalHeight = await page.evaluate(() => (document.body ? document.body.scrollHeight : 0));
  const mutatedByIdx = new Map();
  let headerAfter = null;
  let headerChangedOnScroll = false;

  for (const frac of [0.25, 0.5, 0.75, 1.0]) {
    await page.evaluate((y) => window.scrollTo({ top: y, behavior: 'instant' }), Math.floor(totalHeight * frac));
    await page.waitForTimeout(450);

    const snap = await page.evaluate(() => {
      const header = document.querySelector('header');
      const h = header
        ? {
            height: header.getBoundingClientRect().height,
            position: getComputedStyle(header).position,
            backgroundColor: getComputedStyle(header).backgroundColor,
            className: header.className
          }
        : null;
      const items = Array.from(document.querySelectorAll('[data-wpreplica-track]')).map((el) => {
        const cs = getComputedStyle(el);
        return { idx: Number(el.getAttribute('data-wpreplica-track')), opacity: cs.opacity, transform: cs.transform };
      });
      return { h, items };
    });

    if (snap.h) {
      const beforeH = initial.motionInitial.headerBefore;
      const mutatedNow = Boolean(
        beforeH &&
        (beforeH.backgroundColor !== snap.h.backgroundColor ||
          beforeH.height !== snap.h.height ||
          beforeH.className !== snap.h.className ||
          beforeH.position !== snap.h.position)
      );
      if (mutatedNow && !headerChangedOnScroll) {
        headerChangedOnScroll = true;
        headerAfter = snap.h;
      } else if (!headerChangedOnScroll) {
        headerAfter = snap.h;
      }
    }
    for (const before of initial.motionInitial.beforeScroll) {
      const cur = snap.items.find((x) => x.idx === before.idx);
      if (!cur) continue;
      if (before.opacity !== cur.opacity || before.transform !== cur.transform) {
        if (!mutatedByIdx.has(before.idx)) {
          mutatedByIdx.set(before.idx, {
            tag: before.tag,
            className: before.className,
            aos: before.aos,
            triggeredAtScrollFraction: frac,
            from: { opacity: before.opacity, transform: before.transform },
            to: { opacity: cur.opacity, transform: cur.transform }
          });
        }
      }
    }
  }

  return {
    routeUrl: scrubString(targetUrl),
    designTokens: initial.designTokens,
    motionTelemetry: {
      libraries: initial.motionInitial.libraries,
      keyframesCount: initial.motionInitial.keyframesCount,
      keyframes: initial.motionInitial.keyframes,
      transitionsSample: initial.motionInitial.transitionsSample,
      stickyHeaderMutatesOnScroll: headerChangedOnScroll,
      headerBefore: initial.motionInitial.headerBefore,
      headerAfter,
      scrollMutatedElements: Array.from(mutatedByIdx.values())
    }
  };
}

async function main() {
  const args = parseArgs(process.argv);
  if (args.help || !args.url) {
    console.log([
      'WPReplica Live Design Token & Motion Telemetry Extractor (wpreplica-motion)',
      '',
      'Usage:',
      '  wpreplica-motion --url <https://site.com> [--routes .wpreplica/manifests/routes.json | --route /] [--out .wpreplica/manifests]'
    ].join('\n'));
    process.exit(args.help ? 0 : 1);
  }

  let routes = normalizeRouteList(args.routes);
  if (args.routesFile) {
    if (!fs.existsSync(args.routesFile)) {
      throw new Error(`Routes manifest not found: ${args.routesFile}`);
    }
    const raw = JSON.parse(fs.readFileSync(args.routesFile, 'utf8'));
    routes = normalizeRouteList([...normalizeRouteList(raw), ...routes]);
    if (routes.length === 0) {
      throw new Error(`Routes manifest ${args.routesFile} contains 0 routes.`);
    }
  }
  if (routes.length === 0) routes = ['/'];

  const { chromium } = await loadPlaywright();
  const browser = await chromium.launch({ headless: true });
  const context = await browser.newContext({ viewport: { width: 1440, height: 900 } });
  const page = await context.newPage();

  const designByRoute = [];
  const motionByRoute = [];

  try {
    const base = args.url.replace(/\/+$/, '');
    for (const routePath of routes) {
      const telemetry = await extractPageTelemetry(page, `${base}${routePath}`);
      designByRoute.push({ route: routePath, ...telemetry.designTokens });
      motionByRoute.push({ route: routePath, ...telemetry.motionTelemetry });
    }
  } finally {
    await browser.close();
  }

  fs.mkdirSync(args.out, { recursive: true });
  const designOut = path.join(args.out, 'design-tokens.json');
  const motionOut = path.join(args.out, 'motion-telemetry.json');
  const safeBaseUrl = scrubString(args.url);

  fs.writeFileSync(designOut, `${JSON.stringify({ extractedAt: new Date().toISOString(), baseUrl: safeBaseUrl, routes: designByRoute }, null, 2)}\n`, 'utf8');
  fs.writeFileSync(motionOut, `${JSON.stringify({ extractedAt: new Date().toISOString(), baseUrl: safeBaseUrl, routes: motionByRoute }, null, 2)}\n`, 'utf8');

  console.log(`Design tokens saved -> ${designOut}`);
  console.log(`Motion telemetry saved -> ${motionOut}`);
}

if (isMainEntrypoint(import.meta.url)) {
  main().catch((err) => {
    console.error(`Error: ${err.message}`);
    process.exit(1);
  });
}
