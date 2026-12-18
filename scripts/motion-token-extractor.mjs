#!/usr/bin/env node
/**
 * Live WordPress Design-Token & Animation Telemetry Extractor (Playwright).
 *
 * Visits the online WordPress site to capture:
 * 1. `design-tokens.json`: loaded web fonts, typography scale, CSS :root variables,
 *    computed brand color palette, border radii, box shadows, and container widths.
 * 2. `motion-telemetry.json`: stylesheet @keyframes, active CSS transitions,
 *    detected animation/carousel/Lottie libraries, scroll-reveal transforms/opacity
 *    deltas, and sticky header behavior.
 */

import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

function parseArgs(argv) {
  const args = { routes: ['/'], out: '.wpreplica/manifests' };
  for (let i = 2; i < argv.length; i += 1) {
    const a = argv[i];
    if (a === '--url') args.url = argv[++i];
    else if (a === '--routes') args.routesFile = argv[++i];
    else if (a === '--route') args.routes = [argv[++i]];
    else if (a === '--out') args.out = argv[++i];
    else if (a === '--help' || a === '-h') args.help = true;
  }
  return args;
}

async function extractPageTelemetry(page, targetUrl) {
  await page.goto(targetUrl, { waitUntil: 'networkidle', timeout: 45_000 });
  await page.waitForTimeout(800);

  // Initial snapshot before scrolling
  const initial = await page.evaluate(() => {
    // 1. Loaded fonts & font links
    const loadedFonts = Array.from(document.fonts || [])
      .filter((f) => f.status === 'loaded')
      .map((f) => ({ family: f.family, weight: f.weight, style: f.style }));

    const fontLinks = Array.from(document.querySelectorAll('link[rel="stylesheet"]'))
      .map((l) => l.href)
      .filter((href) => /fonts\.googleapis|typekit|use\.fontawesome|fonts/i.test(href));

    // 2. :root CSS custom properties
    const rootStyle = getComputedStyle(document.documentElement);
    const cssVars = {};
    for (const sheet of Array.from(document.styleSheets)) {
      try {
        for (const rule of Array.from(sheet.cssRules || [])) {
          if (rule.selectorText === ':root' || rule.selectorText === 'body') {
            for (let i = 0; i < rule.style.length; i += 1) {
              const prop = rule.style[i];
              if (prop.startsWith('--')) {
                cssVars[prop] = rootStyle.getPropertyValue(prop).trim();
              }
            }
          }
        }
      } catch {
        // cross-origin stylesheet
      }
    }

    // 3. Typography scale
    const typography = {};
    for (const sel of ['body', 'h1', 'h2', 'h3', 'h4', 'p', 'a', 'button']) {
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

    // 4. Color palette & radii/shadows histogram
    const bgColors = new Map();
    const textColors = new Map();
    const radii = new Set();
    const shadows = new Set();
    const nodes = Array.from(document.querySelectorAll('body, header, nav, main, section, article, footer, button, a, .card, [class*="btn"]')).slice(0, 250);
    for (const el of nodes) {
      const cs = getComputedStyle(el);
      if (cs.backgroundColor && cs.backgroundColor !== 'rgba(0, 0, 0, 0)') {
        bgColors.set(cs.backgroundColor, (bgColors.get(cs.backgroundColor) || 0) + 1);
      }
      if (cs.color) {
        textColors.set(cs.color, (textColors.get(cs.color) || 0) + 1);
      }
      if (cs.borderRadius && cs.borderRadius !== '0px') radii.add(cs.borderRadius);
      if (cs.boxShadow && cs.boxShadow !== 'none') shadows.add(cs.boxShadow);
    }

    // 5. Keyframes & transition inventory
    const keyframes = [];
    for (const sheet of Array.from(document.styleSheets)) {
      try {
        for (const rule of Array.from(sheet.cssRules || [])) {
          if (rule.type === CSSRule.KEYFRAMES_RULE) {
            keyframes.push({ name: rule.name, cssText: rule.cssText.slice(0, 800) });
          }
        }
      } catch {
        // cross-origin stylesheet
      }
    }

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

    // 6. Motion libraries & attributes detected
    const libraries = {
      gsap: Boolean(window.gsap),
      scrollTrigger: Boolean(window.ScrollTrigger),
      aos: Boolean(window.AOS || document.querySelector('[data-aos]')),
      wow: Boolean(window.WOW || document.querySelector('.wow')),
      swiper: Boolean(window.Swiper || document.querySelector('.swiper, .swiper-container')),
      slick: Boolean(document.querySelector('.slick-slider')),
      owlCarousel: Boolean(document.querySelector('.owl-carousel')),
      lottie: Boolean(document.querySelector('lottie-player, dotlottie-player, [data-widget_type*="lottie"]')),
      elementorMotion: Boolean(document.querySelector('[data-settings*="motion_fx"], [data-settings*="_animation"], .elementor-invisible'))
    };

    // 7. Header initial state
    const header = document.querySelector('header');
    const headerBefore = header
      ? {
          height: header.getBoundingClientRect().height,
          position: getComputedStyle(header).position,
          backgroundColor: getComputedStyle(header).backgroundColor,
          className: header.className
        }
      : null;

    // 8. Candidate animated elements snapshot at y=0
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
        cssVariables: cssVars,
        typography,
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
  });

  // Progressive scroll to trigger scroll-reveal & sticky header mutations
  const totalHeight = await page.evaluate(() => document.body.scrollHeight);
  for (const frac of [0.25, 0.5, 0.75, 1.0]) {
    await page.evaluate((y) => window.scrollTo({ top: y, behavior: 'instant' }), Math.floor(totalHeight * frac));
    await page.waitForTimeout(450);
  }

  const afterScroll = await page.evaluate(() => {
    const header = document.querySelector('header');
    const headerAfter = header
      ? {
          height: header.getBoundingClientRect().height,
          position: getComputedStyle(header).position,
          backgroundColor: getComputedStyle(header).backgroundColor,
          className: header.className
        }
      : null;

    const trackedAfter = Array.from(document.querySelectorAll('[data-wpreplica-track]')).map((el) => {
      const cs = getComputedStyle(el);
      return {
        idx: Number(el.getAttribute('data-wpreplica-track')),
        opacity: cs.opacity,
        transform: cs.transform
      };
    });

    return { headerAfter, trackedAfter };
  });

  // Compute scroll-triggered transitions
  const scrollMutatedElements = [];
  const afterMap = new Map(afterScroll.trackedAfter.map((x) => [x.idx, x]));
  for (const before of initial.motionInitial.beforeScroll) {
    const after = afterMap.get(before.idx);
    if (!after) continue;
    if (before.opacity !== after.opacity || before.transform !== after.transform) {
      scrollMutatedElements.push({
        tag: before.tag,
        className: before.className,
        aos: before.aos,
        from: { opacity: before.opacity, transform: before.transform },
        to: { opacity: after.opacity, transform: after.transform }
      });
    }
  }

  const headerChangedOnScroll = Boolean(
    initial.motionInitial.headerBefore &&
    afterScroll.headerAfter &&
    (initial.motionInitial.headerBefore.backgroundColor !== afterScroll.headerAfter.backgroundColor ||
      initial.motionInitial.headerBefore.height !== afterScroll.headerAfter.height ||
      initial.motionInitial.headerBefore.className !== afterScroll.headerAfter.className)
  );

  return {
    routeUrl: targetUrl,
    designTokens: initial.designTokens,
    motionTelemetry: {
      libraries: initial.motionInitial.libraries,
      keyframesCount: initial.motionInitial.keyframesCount,
      keyframes: initial.motionInitial.keyframes,
      transitionsSample: initial.motionInitial.transitionsSample,
      stickyHeaderMutatesOnScroll: headerChangedOnScroll,
      headerBefore: initial.motionInitial.headerBefore,
      headerAfter: afterScroll.headerAfter,
      scrollMutatedElements
    }
  };
}

async function main() {
  const args = parseArgs(process.argv);
  if (args.help || !args.url) {
    console.log('Usage: node scripts/motion-token-extractor.mjs --url <https://site.com> [--routes routes.json | --route /] [--out .wpreplica/manifests]');
    process.exit(args.help ? 0 : 1);
  }

  let routes = args.routes;
  if (args.routesFile && fs.existsSync(args.routesFile)) {
    const raw = JSON.parse(fs.readFileSync(args.routesFile, 'utf8'));
    routes = Array.isArray(raw) ? raw : raw.routes || ['/'];
  }

  const { chromium } = await import('playwright');
  const browser = await chromium.launch({ headless: true });
  const context = await browser.newContext({ viewport: { width: 1440, height: 900 } });
  const page = await context.newPage();

  const designByRoute = [];
  const motionByRoute = [];

  try {
    const base = args.url.replace(/\/+$/, '');
    for (const r of routes) {
      const routePath = r.startsWith('/') ? r : `/${r}`;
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

  fs.writeFileSync(designOut, `${JSON.stringify({ extractedAt: new Date().toISOString(), baseUrl: args.url, routes: designByRoute }, null, 2)}\n`, 'utf8');
  fs.writeFileSync(motionOut, `${JSON.stringify({ extractedAt: new Date().toISOString(), baseUrl: args.url, routes: motionByRoute }, null, 2)}\n`, 'utf8');

  console.log(`Design tokens saved -> ${designOut}`);
  console.log(`Motion telemetry saved -> ${motionOut}`);
}

if (import.meta.url === pathToFileURL(process.argv[1] || '').href) {
  main().catch((err) => {
    console.error(`Error: ${err.message}`);
    process.exit(1);
  });
}
