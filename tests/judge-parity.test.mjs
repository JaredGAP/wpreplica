import test from 'node:test';
import assert from 'node:assert/strict';
import { PNG } from 'pngjs';
import { comparePngBuffers, evaluateParityRubric, slugifyRoute } from '../scripts/judge-parity.mjs';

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

test('evaluateParityRubric rejects empty results, NaN threshold, font drift, and desktop/tablet overflow', () => {
  // Empty audit MUST FAIL
  const emptyVerdict = evaluateParityRubric([], { minSimilarity: 95, phase: 5 });
  assert.equal(emptyVerdict.verdict, 'FAIL');
  assert.equal(emptyVerdict.defects[0].category, 'empty-audit');

  // NaN / out-of-range threshold MUST throw
  assert.throws(() => evaluateParityRubric([], { minSimilarity: Number.NaN }), RangeError);
  assert.throws(() => evaluateParityRubric([], { minSimilarity: 150 }), RangeError);

  // Font drift + tablet overflow MUST FAIL even when screenshots look 99% similar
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

  // NaN similarity and missing local <h1> must FAIL without crashing on missing optional arrays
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

test('slugifyRoute avoids collisions between /a-b and /a/b', () => {
  assert.equal(slugifyRoute('/'), 'home');
  assert.notEqual(slugifyRoute('/a-b'), slugifyRoute('/a/b'));
});
