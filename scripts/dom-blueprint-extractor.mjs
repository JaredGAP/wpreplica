#!/usr/bin/env node
/**
 * WPReplica Computed DOM Geometry Blueprint & Reference Screenshot Extractor (wpreplica-blueprint).
 *
 * Captures live ground-truth visual assets & structured layout blueprints during Phase 3
 * so `wpreplica-frontend` NEVER codes blind from raw text/HTML:
 * 1. Viewport-width-clamped reference screenshots in `.wpreplica/refs/<slug>-{desktop,tablet,mobile}.png`
 *    captured AFTER full incremental scroll, font/image readiness wait, and overlay dismissal.
 * 2. Per-route, per-viewport Layout Blueprint JSON in `.wpreplica/manifests/blueprints/<slug>.json`
 *    containing explicit Header/Footer templates (Elementor, ElementsKit, Divi, Betheme, semantic),
 *    shape dividers, ordered visible sections with computed boundingBox/padding/margin/gap/grid/
 *    surface styles, interactive widgets (carousels with slide order & initial active slide,
 *    video embeds, absolute-positioned hotspots/cutouts), and visible text/image/button typography.
 */

import fs from 'node:fs';
import path from 'node:path';
import { PNG } from 'pngjs';
import {
  DEFAULT_OVERLAY_SELECTORS,
  VIEWPORTS,
  isMainEntrypoint,
  loadPlaywright,
  normalizeRouteList,
  requireFlagValue,
  slugifyRoute
} from './lib/cli-utils.mjs';
import { scrubSecrets, scrubString } from './lib/secret-scrubber.mjs';

export { DEFAULT_OVERLAY_SELECTORS, VIEWPORTS };

export function parseArgs(argv) {
  const args = {
    routes: [],
    hideSelectors: [],
    dismissOverlays: true,
    refsOut: '.wpreplica/refs',
    out: '.wpreplica/manifests'
  };
  for (let i = 2; i < argv.length; i += 1) {
    const a = argv[i];
    if (a === '--url') { args.url = requireFlagValue(argv, i, a); i += 1; }
    else if (a === '--routes') { args.routesFile = requireFlagValue(argv, i, a); i += 1; }
    else if (a === '--route') { args.routes.push(requireFlagValue(argv, i, a)); i += 1; }
    else if (a === '--refs-out') { args.refsOut = requireFlagValue(argv, i, a); i += 1; }
    else if (a === '--out') { args.out = requireFlagValue(argv, i, a); i += 1; }
    else if (a === '--hide-selectors' || a === '--mask-selectors') {
      args.hideSelectors.push(
        ...requireFlagValue(argv, i, a).split(',').map((s) => s.trim()).filter(Boolean)
      );
      i += 1;
    } else if (a === '--no-dismiss-overlays') { args.dismissOverlays = false; }
    else if (a === '--help' || a === '-h') { args.help = true; }
    else { throw new Error(`Unknown flag: ${a}`); }
  }
  return args;
}

/**
 * Crops a PNG buffer cleanly to `maxWidth` pixels when the live WordPress site
 * has horizontal overflow wider than the target viewport.
 */
export function cropPngToWidth(pngBuffer, maxWidth) {
  const img = PNG.sync.read(pngBuffer);
  if (!Number.isInteger(maxWidth) || maxWidth <= 0 || img.width <= maxWidth) {
    return {
      buffer: pngBuffer,
      width: img.width,
      height: img.height,
      croppedOverflowPx: 0
    };
  }
  const cropped = new PNG({ width: maxWidth, height: img.height });
  PNG.bitblt(img, cropped, 0, 0, maxWidth, img.height, 0, 0);
  return {
    buffer: PNG.sync.write(cropped),
    width: maxWidth,
    height: img.height,
    croppedOverflowPx: img.width - maxWidth
  };
}

/**
 * Classifies the WordPress template builder backing a header or footer DOM container.
 */
export function detectTemplateSource({ id = '', className = '', tagName = '' } = {}) {
  const cls = String(className || '').toLowerCase();
  const elId = String(id || '').toLowerCase();
  if (cls.includes('ekit-template-content') || cls.includes('elementskit')) return 'elementskit';
  if (cls.includes('elementor-location-header') || cls.includes('elementor-location-footer') || cls.includes('elementor-')) {
    return 'elementor-theme-builder';
  }
  if (elId === 'header_wrapper' || elId === 'footer' || cls.includes('mcb-section')) return 'betheme';
  if (elId === 'main-header' || cls.includes('et-l--header') || cls.includes('et-l--footer') || cls.includes('et_pb_')) {
    return 'divi-theme-builder';
  }
  return `semantic-${String(tagName || 'section').toLowerCase()}`;
}

/**
 * Pure post-processor that filters zero-area or hidden sections, clamps bounding
 * values to clean integers, and derives a compact structural summary for an archetype index.
 */
export function summarizeBlueprintSections(sections) {
  const visible = (Array.isArray(sections) ? sections : []).filter((s) => {
    const box = s?.boundingBox;
    if (!box) return false;
    return Number(box.width) > 0 && Number(box.height) > 0 && !s.hidden;
  });

  const normalized = visible.map((s, idx) => ({
    ...s,
    index: idx,
    boundingBox: {
      x: Math.round(Number(s.boundingBox.x) || 0),
      y: Math.round(Number(s.boundingBox.y) || 0),
      width: Math.round(Number(s.boundingBox.width) || 0),
      height: Math.round(Number(s.boundingBox.height) || 0)
    }
  }));

  const interactiveCount = normalized.reduce((acc, s) => {
    const w = s.interactiveWidgets || {};
    return acc + (w.sliders?.length || 0) + (w.videos?.length || 0) + (w.absoluteHotspots?.length || 0);
  }, 0);

  const shapeDividerCount = normalized.reduce((acc, s) => acc + (s.shapeDividers?.length || 0), 0);

  return {
    sectionCount: normalized.length,
    interactiveWidgetCount: interactiveCount,
    shapeDividerCount,
    sections: normalized
  };
}

/**
 * Builds the top-level `.wpreplica/manifests/layout-blueprints.json` index across routes.
 */
export function buildBlueprintIndex(routeBlueprints, baseUrl) {
  return scrubSecrets({
    extractedAt: new Date().toISOString(),
    baseUrl: scrubString(baseUrl || ''),
    totalRoutes: routeBlueprints.length,
    routes: routeBlueprints.map((rb) => ({
      route: rb.route,
      slug: rb.slug,
      blueprintFile: rb.blueprintFile,
      screenshots: rb.screenshots,
      desktopSections: rb.viewports?.desktop?.sectionCount ?? 0,
      tabletSections: rb.viewports?.tablet?.sectionCount ?? 0,
      mobileSections: rb.viewports?.mobile?.sectionCount ?? 0,
      headerTemplateSource: rb.viewports?.desktop?.header?.templateSource ?? null,
      footerTemplateSource: rb.viewports?.desktop?.footer?.templateSource ?? null,
      liveHorizontalOverflowPx: {
        desktop: rb.viewports?.desktop?.liveHorizontalOverflowPx ?? 0,
        tablet: rb.viewports?.tablet?.liveHorizontalOverflowPx ?? 0,
        mobile: rb.viewports?.mobile?.liveHorizontalOverflowPx ?? 0
      }
    }))
  });
}

async function preparePageForBlueprint(page, url, viewport, dismissSelectors) {
  await page.setViewportSize({ width: viewport.width, height: viewport.height });
  await page.goto(url, { waitUntil: 'domcontentloaded', timeout: 45_000 });
  try {
    await page.waitForLoadState('networkidle', { timeout: 6_000 });
  } catch {
    // Analytics/chat sockets on live WP sites may never become idle
  }

  // Inject hard CSS dismissal (`display: none !important`) so cookie banners & preloaders
  // neither obscure content nor shift vertical geometry.
  if (dismissSelectors.length > 0) {
    const cssText = `${dismissSelectors.join(', ')} { display: none !important; visibility: hidden !important; opacity: 0 !important; pointer-events: none !important; }`;
    await page.addStyleTag({ content: cssText }).catch(() => {});
  }

  // Incremental full-page scroll to trigger lazy-loaded images, Elementor reveals, and sliders
  const docHeight = await page.evaluate(() => (document.body ? document.body.scrollHeight : 0));
  const step = Math.max(300, Math.floor(viewport.height * 0.85));
  for (let y = 0; y <= docHeight; y += step) {
    await page.evaluate((pos) => window.scrollTo({ top: pos, behavior: 'instant' }), y);
    await page.waitForTimeout(220);
  }
  await page.evaluate(() => window.scrollTo({ top: 0, behavior: 'instant' }));

  // Wait for fonts + visible lazy-loaded images to finish decoding (bounded 4s)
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
}

async function captureViewportBlueprint(context, url, viewport, dismissSelectors, screenshotOutPath) {
  const page = await context.newPage();
  try {
    await preparePageForBlueprint(page, url, viewport, dismissSelectors);

    const domData = await page.evaluate((vpName) => {
      const round = (n) => Math.round(Number(n) || 0);
      const isVisible = (el) => {
        if (!el || el.nodeType !== 1) return false;
        let cur = el;
        while (cur && cur.nodeType === 1) {
          const cs = getComputedStyle(cur);
          if (cs.display === 'none' || cs.visibility === 'hidden' || Number.parseFloat(cs.opacity) === 0) {
            return false;
          }
          cur = cur.parentElement;
        }
        const rect = el.getBoundingClientRect();
        return rect.width > 0 && rect.height > 0;
      };

      const boxOf = (el) => {
        const r = el.getBoundingClientRect();
        return {
          x: round(r.left + window.scrollX),
          y: round(r.top + window.scrollY),
          width: round(r.width),
          height: round(r.height)
        };
      };

      const detectSource = (el) => {
        const cls = (typeof el.className === 'string' ? el.className : '').toLowerCase();
        const id = (el.id || '').toLowerCase();
        if (cls.includes('ekit-template-content') || cls.includes('elementskit')) return 'elementskit';
        if (cls.includes('elementor-location-') || cls.includes('elementor-')) return 'elementor-theme-builder';
        if (id === 'header_wrapper' || id === 'footer' || cls.includes('mcb-section')) return 'betheme';
        if (id === 'main-header' || cls.includes('et-l--') || cls.includes('et_pb_')) return 'divi-theme-builder';
        return `semantic-${el.tagName.toLowerCase()}`;
      };

      const extractShapeDividers = (rootEl) => {
        const shapes = [];
        const nodes = rootEl.querySelectorAll(
          '.elementor-shape, .elementor-shape-top, .elementor-shape-bottom, [class*="shape-divider"], [class*="wave-divider"]'
        );
        for (const el of Array.from(nodes).slice(0, 8)) {
          if (!isVisible(el)) continue;
          const svg = el.querySelector('svg');
          const pathEl = svg?.querySelector('path, polygon, rect');
          const img = el.querySelector('img');
          const cs = getComputedStyle(el);
          shapes.push({
            position: el.className.includes('top') ? 'top' : (el.className.includes('bottom') ? 'bottom' : 'inline'),
            shapeType: el.getAttribute('data-shape') || null,
            boundingBox: boxOf(el),
            fillColor: pathEl ? getComputedStyle(pathEl).fill : null,
            backgroundImage: cs.backgroundImage !== 'none' ? cs.backgroundImage.slice(0, 300) : null,
            imgSrc: img ? (img.currentSrc || img.src || null) : null
          });
        }
        return shapes;
      };

      const extractHeaderOrFooter = (selectors) => {
        let el = null;
        let matchedSelector = null;
        for (const sel of selectors) {
          const found = document.querySelector(sel);
          if (found && isVisible(found)) {
            el = found;
            matchedSelector = sel;
            break;
          }
        }
        if (!el) return null;
        const cs = getComputedStyle(el);

        const navLinks = [];
        for (const a of Array.from(el.querySelectorAll('a')).slice(0, 60)) {
          if (!isVisible(a)) continue;
          const acs = getComputedStyle(a);
          const text = (a.textContent || '').replace(/\s+/g, ' ').trim();
          const li = a.closest('li');
          const isActive = Boolean(
            a.getAttribute('aria-current') === 'page' ||
            a.classList.contains('active') ||
            a.classList.contains('elementor-item-active') ||
            li?.classList.contains('current-menu-item') ||
            li?.classList.contains('current_page_item')
          );
          const isLang = Boolean(
            a.hasAttribute('hreflang') ||
            li?.classList.contains('lang-item') ||
            a.closest('.pll-parent-menu-item, .wpml-ls, [class*="lang-switcher"], [class*="polylang"]')
          );
          const isSocial = /facebook\.com|instagram\.com|twitter\.com|x\.com|linkedin\.com|youtube\.com|tiktok\.com|wa\.me|whatsapp/i.test(a.href || '') ||
            Boolean(a.querySelector('i[class*="fa-"], svg[class*="social"]'));

          navLinks.push({
            text: text.slice(0, 100),
            href: a.getAttribute('href') || '',
            isActive,
            isLang,
            isSocial,
            boundingBox: boxOf(a),
            fontFamily: acs.fontFamily,
            fontSize: acs.fontSize,
            fontWeight: acs.fontWeight,
            color: acs.color,
            backgroundColor: acs.backgroundColor !== 'rgba(0, 0, 0, 0)' ? acs.backgroundColor : null
          });
        }

        const logos = Array.from(el.querySelectorAll('img')).filter(isVisible).slice(0, 6).map((img) => ({
          src: img.currentSrc || img.src || '',
          alt: img.alt || '',
          boundingBox: boxOf(img)
        }));

        return {
          matchedSelector,
          templateSource: detectSource(el),
          id: el.id || null,
          className: typeof el.className === 'string' ? el.className.slice(0, 200) : '',
          boundingBox: boxOf(el),
          styles: {
            position: cs.position,
            zIndex: cs.zIndex,
            display: cs.display,
            padding: cs.padding,
            backgroundColor: cs.backgroundColor,
            backgroundImage: cs.backgroundImage !== 'none' ? cs.backgroundImage.slice(0, 300) : null,
            boxShadow: cs.boxShadow !== 'none' ? cs.boxShadow : null,
            borderBottom: cs.borderBottomWidth !== '0px' ? cs.borderBottom : null,
            borderTop: cs.borderTopWidth !== '0px' ? cs.borderTop : null
          },
          logos,
          navLinks: navLinks.filter((l) => !l.isSocial && !l.isLang).slice(0, 35),
          languageSwitcher: navLinks.filter((l) => l.isLang).slice(0, 12),
          socialLinks: navLinks.filter((l) => l.isSocial).slice(0, 12),
          shapeDividers: extractShapeDividers(el)
        };
      };

      const header = extractHeaderOrFooter([
        '.ekit-template-content-header',
        '.elementor-location-header',
        '#Header_wrapper',
        '#main-header',
        '.et-l--header',
        'header',
        '[role="banner"]'
      ]);

      const footer = extractHeaderOrFooter([
        '.ekit-template-content-footer',
        '.elementor-location-footer',
        '#Footer',
        '.et-l--footer',
        'footer',
        '[role="contentinfo"]'
      ]);

      // Discover ordered visible sections in main document flow (filtering builder responsive hidden copies)
      const hiddenClassForVp = vpName === 'desktop'
        ? 'elementor-hidden-desktop'
        : (vpName === 'tablet' ? 'elementor-hidden-tablet' : 'elementor-hidden-mobile');

      const sectionCandidates = [
        ...document.querySelectorAll('.elementor-top-section, .e-con.e-parent, .section.mcb-section, .et_pb_section, main > section, #Content section')
      ];
      const uniqueSections = [];
      for (const el of sectionCandidates) {
        if (!isVisible(el)) continue;
        if (el.classList.contains(hiddenClassForVp)) continue;
        // Skip header/footer wrappers already extracted explicitly
        if (el.closest('.ekit-template-content-header, .elementor-location-header, .ekit-template-content-footer, .elementor-location-footer')) {
          continue;
        }
        // Skip nested sections whose parent is already in uniqueSections
        if (uniqueSections.some((parent) => parent.contains(el))) continue;
        uniqueSections.push(el);
      }

      // Fallback to direct children of main / article if no builder section selectors matched
      if (uniqueSections.length === 0) {
        const container = document.querySelector('main, #Content, article, body');
        if (container) {
          for (const child of Array.from(container.children)) {
            if (isVisible(child) && !['HEADER', 'FOOTER', 'SCRIPT', 'STYLE', 'NOSCRIPT'].includes(child.tagName)) {
              uniqueSections.push(child);
            }
          }
        }
      }

      const sections = uniqueSections.slice(0, 45).map((sec, idx) => {
        const cs = getComputedStyle(sec);

        // Extract visible content atoms (headings, paragraphs, links, buttons, images)
        const elements = [];
        const atomNodes = sec.querySelectorAll('h1, h2, h3, h4, h5, h6, p, a, button, img, [role="button"]');
        for (const node of Array.from(atomNodes).slice(0, 80)) {
          if (!isVisible(node)) continue;
          if (node.closest(`.${hiddenClassForVp}`)) continue;
          const ncs = getComputedStyle(node);
          const tag = node.tagName.toLowerCase();
          if (tag === 'img') {
            elements.push({
              tag: 'img',
              boundingBox: boxOf(node),
              src: node.currentSrc || node.src || '',
              alt: (node.alt || '').slice(0, 120),
              naturalWidth: node.naturalWidth || 0,
              naturalHeight: node.naturalHeight || 0,
              objectFit: ncs.objectFit,
              aspectRatio: ncs.aspectRatio,
              borderRadius: ncs.borderRadius !== '0px' ? ncs.borderRadius : null
            });
          } else {
            const text = (node.textContent || '').replace(/\s+/g, ' ').trim();
            if (!text && tag !== 'a' && tag !== 'button') continue;
            elements.push({
              tag,
              text: text.slice(0, 160),
              href: tag === 'a' ? (node.getAttribute('href') || null) : undefined,
              boundingBox: boxOf(node),
              fontFamily: ncs.fontFamily,
              fontSize: ncs.fontSize,
              fontWeight: ncs.fontWeight,
              lineHeight: ncs.lineHeight,
              color: ncs.color,
              textAlign: ncs.textAlign,
              backgroundColor: ncs.backgroundColor !== 'rgba(0, 0, 0, 0)' ? ncs.backgroundColor : null,
              borderRadius: ncs.borderRadius !== '0px' ? ncs.borderRadius : null
            });
          }
        }

        // Interactive widgets inside this section: sliders, video embeds, absolute hotspots/cutouts
        const sliders = [];
        for (const sl of Array.from(sec.querySelectorAll('.swiper, .swiper-container, .slick-slider, .owl-carousel')).slice(0, 5)) {
          if (!isVisible(sl)) continue;
          const slideNodes = Array.from(
            sl.querySelectorAll('.swiper-slide:not(.swiper-slide-duplicate), .slick-slide:not(.slick-cloned), .owl-item:not(.cloned)')
          );
          const activeIdx = slideNodes.findIndex(
            (s) => s.classList.contains('swiper-slide-active') || s.classList.contains('slick-current') || s.classList.contains('active')
          );
          sliders.push({
            library: sl.classList.contains('slick-slider') ? 'slick' : (sl.classList.contains('owl-carousel') ? 'owl' : 'swiper'),
            boundingBox: boxOf(sl),
            slideCount: slideNodes.length,
            initialActiveIndex: activeIdx >= 0 ? activeIdx : 0,
            slides: slideNodes.slice(0, 16).map((sn, si) => {
              const sImg = sn.querySelector('img');
              const sHeading = sn.querySelector('h1, h2, h3, h4, h5, p');
              return {
                index: si,
                title: sHeading ? (sHeading.textContent || '').replace(/\s+/g, ' ').trim().slice(0, 100) : null,
                imgSrc: sImg ? (sImg.currentSrc || sImg.src || null) : null
              };
            })
          });
        }

        const videos = Array.from(sec.querySelectorAll('video, iframe[src*="youtube"], iframe[src*="vimeo"]'))
          .filter(isVisible)
          .slice(0, 6)
          .map((v) => ({
            tag: v.tagName.toLowerCase(),
            src: v.currentSrc || v.getAttribute('src') || v.querySelector('source')?.getAttribute('src') || null,
            poster: v.getAttribute('poster') || null,
            boundingBox: boxOf(v)
          }));

        const absoluteHotspots = [];
        for (const el of Array.from(sec.querySelectorAll('*')).slice(0, 220)) {
          if (!isVisible(el)) continue;
          const ecs = getComputedStyle(el);
          if (ecs.position !== 'absolute') continue;
          const cls = typeof el.className === 'string' ? el.className : '';
          const isInteractiveOrDecor = Boolean(
            el.matches('a, button, [role="button"], img, [class*="hotspot"], [class*="marker"], [class*="pin"], [class*="arrow"], [class*="badge"]') ||
            el.querySelector('a, button, [role="button"]')
          );
          if (!isInteractiveOrDecor) continue;
          absoluteHotspots.push({
            tag: el.tagName.toLowerCase(),
            className: cls.slice(0, 100),
            text: (el.textContent || '').replace(/\s+/g, ' ').trim().slice(0, 80),
            boundingBox: boxOf(el),
            top: ecs.top,
            left: ecs.left,
            right: ecs.right,
            bottom: ecs.bottom,
            zIndex: ecs.zIndex
          });
          if (absoluteHotspots.length >= 25) break;
        }

        return {
          index: idx,
          tag: sec.tagName.toLowerCase(),
          id: sec.id || null,
          className: typeof sec.className === 'string' ? sec.className.slice(0, 200) : '',
          boundingBox: boxOf(sec),
          layout: {
            display: cs.display,
            flexDirection: cs.flexDirection,
            gridTemplateColumns: cs.gridTemplateColumns,
            gap: cs.gap,
            padding: cs.padding,
            margin: cs.margin,
            position: cs.position,
            zIndex: cs.zIndex,
            overflow: cs.overflow
          },
          surface: {
            backgroundColor: cs.backgroundColor,
            backgroundImage: cs.backgroundImage !== 'none' ? cs.backgroundImage.slice(0, 400) : null,
            backgroundSize: cs.backgroundSize,
            backgroundPosition: cs.backgroundPosition,
            borderRadius: cs.borderRadius !== '0px' ? cs.borderRadius : null,
            boxShadow: cs.boxShadow !== 'none' ? cs.boxShadow : null
          },
          shapeDividers: extractShapeDividers(sec),
          interactiveWidgets: {
            sliders,
            videos,
            absoluteHotspots
          },
          elements
        };
      });

      return {
        title: document.title,
        documentHeight: document.body ? document.body.scrollHeight : 0,
        liveHorizontalOverflowPx: Math.max(0, document.documentElement.scrollWidth - window.innerWidth),
        header,
        footer,
        sections
      };
    }, viewport.name);

    const rawPng = await page.screenshot({ fullPage: true, type: 'png' });
    const cropped = cropPngToWidth(rawPng, viewport.width);
    fs.mkdirSync(path.dirname(screenshotOutPath), { recursive: true });
    fs.writeFileSync(screenshotOutPath, cropped.buffer);

    const summary = summarizeBlueprintSections(domData.sections);

    return {
      viewport,
      screenshot: screenshotOutPath,
      screenshotDimensions: { width: cropped.width, height: cropped.height },
      title: domData.title,
      documentHeight: domData.documentHeight,
      liveHorizontalOverflowPx: Math.max(domData.liveHorizontalOverflowPx, cropped.croppedOverflowPx),
      header: domData.header,
      footer: domData.footer,
      ...summary
    };
  } finally {
    await page.close();
  }
}

async function main() {
  const args = parseArgs(process.argv);
  if (args.help || !args.url) {
    console.log([
      'WPReplica Computed DOM Geometry Blueprint & Reference Screenshot Extractor (wpreplica-blueprint)',
      '',
      'Usage:',
      '  wpreplica-blueprint --url <https://site.com> [--routes .wpreplica/manifests/routes.json | --route /]',
      '                      [--refs-out .wpreplica/refs] [--out .wpreplica/manifests]',
      '                      [--hide-selectors ".cookie-bar,.preloader"] [--no-dismiss-overlays]'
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

  const dismissSelectors = [
    ...(args.dismissOverlays ? DEFAULT_OVERLAY_SELECTORS : []),
    ...args.hideSelectors
  ];

  const { chromium } = await loadPlaywright();
  const browser = await chromium.launch({ headless: true });
  const context = await browser.newContext();

  const blueprintsDir = path.join(args.out, 'blueprints');
  fs.mkdirSync(blueprintsDir, { recursive: true });
  fs.mkdirSync(args.refsOut, { recursive: true });

  const base = args.url.replace(/\/+$/, '');
  const routeBlueprints = [];

  try {
    for (const routePath of routes) {
      const slug = slugifyRoute(routePath);
      const viewportsData = {};
      const screenshots = {};

      for (const vp of VIEWPORTS) {
        const refFile = path.join(args.refsOut, `${slug}-${vp.name}.png`);
        const vpData = await captureViewportBlueprint(
          context,
          `${base}${routePath}`,
          vp,
          dismissSelectors,
          refFile
        );
        viewportsData[vp.name] = vpData;
        screenshots[vp.name] = refFile;
      }

      const blueprintPath = path.join(blueprintsDir, `${slug}.json`);
      const routePayload = scrubSecrets({
        extractedAt: new Date().toISOString(),
        route: routePath,
        slug,
        url: scrubString(`${base}${routePath}`),
        screenshots,
        viewports: viewportsData
      });
      fs.writeFileSync(blueprintPath, `${JSON.stringify(routePayload, null, 2)}\n`, 'utf8');

      routeBlueprints.push({
        route: routePath,
        slug,
        blueprintFile: blueprintPath,
        screenshots,
        viewports: viewportsData
      });
    }
  } finally {
    await browser.close();
  }

  const indexPath = path.join(args.out, 'layout-blueprints.json');
  const indexPayload = buildBlueprintIndex(routeBlueprints, args.url);
  fs.writeFileSync(indexPath, `${JSON.stringify(indexPayload, null, 2)}\n`, 'utf8');

  console.log(`Captured ${routeBlueprints.length} route blueprint(s) & ${routeBlueprints.length * VIEWPORTS.length} reference screenshots.`);
  console.log(`Blueprint index saved -> ${indexPath}`);
}

if (isMainEntrypoint(import.meta.url)) {
  main().catch((err) => {
    console.error(`Error: ${err.message}`);
    process.exit(1);
  });
}
