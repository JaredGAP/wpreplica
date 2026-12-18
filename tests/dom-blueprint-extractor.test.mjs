import test from 'node:test';
import assert from 'node:assert/strict';
import { PNG } from 'pngjs';
import {
  DEFAULT_OVERLAY_SELECTORS,
  buildBlueprintIndex,
  cropPngToWidth,
  detectTemplateSource,
  parseArgs,
  summarizeBlueprintSections
} from '../scripts/dom-blueprint-extractor.mjs';

function makePng(width, height, [r, g, b]) {
  const png = new PNG({ width, height });
  for (let i = 0; i < png.data.length; i += 4) {
    png.data[i] = r;
    png.data[i + 1] = g;
    png.data[i + 2] = b;
    png.data[i + 3] = 255;
  }
  return PNG.sync.write(png);
}

test('cropPngToWidth clamps live-site horizontal overflow PNGs to viewport width cleanly', () => {
  const wideLive = makePng(1616, 120, [20, 40, 80]);
  const cropped = cropPngToWidth(wideLive, 1440);
  assert.equal(cropped.width, 1440);
  assert.equal(cropped.height, 120);
  assert.equal(cropped.croppedOverflowPx, 176);

  const parsed = PNG.sync.read(cropped.buffer);
  assert.equal(parsed.width, 1440);
  assert.equal(parsed.height, 120);

  // Within viewport -> untouched
  const clean = cropPngToWidth(makePng(390, 100, [10, 20, 30]), 390);
  assert.equal(clean.croppedOverflowPx, 0);
  assert.equal(clean.width, 390);
});

test('detectTemplateSource identifies ElementsKit, Elementor Theme Builder, Betheme, Divi, and semantic wrappers', () => {
  assert.equal(detectTemplateSource({ className: 'ekit-template-content-header ekit-template-content-markup' }), 'elementskit');
  assert.equal(detectTemplateSource({ className: 'elementor elementor-12 elementor-location-footer' }), 'elementor-theme-builder');
  assert.equal(detectTemplateSource({ id: 'Header_wrapper', className: 'bg-parallax' }), 'betheme');
  assert.equal(detectTemplateSource({ id: 'main-header', className: 'et-l--header' }), 'divi-theme-builder');
  assert.equal(detectTemplateSource({ tagName: 'HEADER', className: 'site-header' }), 'semantic-header');
});

test('summarizeBlueprintSections filters hidden/zero-area sections and builds route blueprint index', () => {
  const summary = summarizeBlueprintSections([
    {
      tag: 'section',
      boundingBox: { x: 0.4, y: 100.6, width: 1440.2, height: 620.8 },
      shapeDividers: [{ position: 'bottom', shapeType: 'waves' }],
      interactiveWidgets: {
        sliders: [{ library: 'swiper', slideCount: 4, initialActiveIndex: 1 }],
        videos: [{ tag: 'video', src: '/intro.mp4' }],
        absoluteHotspots: [{ tag: 'button', text: '+' }]
      }
    },
    { tag: 'section', hidden: true, boundingBox: { x: 0, y: 0, width: 1440, height: 400 } },
    { tag: 'section', boundingBox: { x: 0, y: 0, width: 0, height: 0 } }
  ]);

  assert.equal(summary.sectionCount, 1);
  assert.equal(summary.shapeDividerCount, 1);
  assert.equal(summary.interactiveWidgetCount, 3);
  assert.deepEqual(summary.sections[0].boundingBox, { x: 0, y: 101, width: 1440, height: 621 });

  const idx = buildBlueprintIndex([
    {
      route: '/',
      slug: 'home',
      blueprintFile: '.wpreplica/manifests/blueprints/home.json',
      screenshots: { desktop: '.wpreplica/refs/home-desktop.png', tablet: '.wpreplica/refs/home-tablet.png', mobile: '.wpreplica/refs/home-mobile.png' },
      viewports: {
        desktop: { sectionCount: 6, header: { templateSource: 'elementskit' }, footer: { templateSource: 'elementskit' }, liveHorizontalOverflowPx: 176 },
        tablet: { sectionCount: 6, liveHorizontalOverflowPx: 176 },
        mobile: { sectionCount: 6, liveHorizontalOverflowPx: 0 }
      }
    }
  ], 'https://acme-orchard.example');

  assert.equal(idx.totalRoutes, 1);
  assert.equal(idx.routes[0].headerTemplateSource, 'elementskit');
  assert.equal(idx.routes[0].liveHorizontalOverflowPx.desktop, 176);
});

test('dom-blueprint-extractor parseArgs and DEFAULT_OVERLAY_SELECTORS cover common cookie/preloader widgets', () => {
  assert.ok(DEFAULT_OVERLAY_SELECTORS.includes('.cky-consent-container'));
  assert.ok(DEFAULT_OVERLAY_SELECTORS.includes('#loftloader-wrapper'));

  const args = parseArgs([
    'node', 'dom-blueprint-extractor.mjs',
    '--url', 'https://example.com',
    '--route', '/',
    '--route', '/en/',
    '--hide-selectors', '.custom-popup, #promo-bar',
    '--no-dismiss-overlays'
  ]);
  assert.equal(args.url, 'https://example.com');
  assert.deepEqual(args.routes, ['/', '/en/']);
  assert.deepEqual(args.hideSelectors, ['.custom-popup', '#promo-bar']);
  assert.equal(args.dismissOverlays, false);
});
