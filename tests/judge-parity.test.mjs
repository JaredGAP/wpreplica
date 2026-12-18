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

test('comparePngBuffers detects missing white sections on height delta instead of masking with white padding', () => {
  const whiteShort = makeSolidPng(40, 40, [255, 255, 255]);
  const whiteTall = makeSolidPng(40, 80, [255, 255, 255]);
  const cmp = comparePngBuffers(whiteTall, whiteShort);
  assert.equal(cmp.heightDeltaPx, 40);
  // Half the tall white page is missing -> must report ~50% similarity, NOT 100%!
  assert.ok(cmp.similarityPercent <= 55, `Expected <=55% similarity on 50% missing white footer, got ${cmp.similarityPercent}%`);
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
});

test('slugifyRoute avoids collisions between /a-b and /a/b', () => {
  assert.equal(slugifyRoute('/'), 'home');
  assert.notEqual(slugifyRoute('/a-b'), slugifyRoute('/a/b'));
});
