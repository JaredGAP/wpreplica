import test from 'node:test';
import assert from 'node:assert/strict';
import { PNG } from 'pngjs';
import { comparePngBuffers, evaluateParityRubric } from '../scripts/judge-parity.mjs';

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

test('comparePngBuffers computes 100% for identical PNGs and pads differing heights safely', () => {
  const blueA = makeSolidPng(40, 40, [37, 99, 235]);
  const blueB = makeSolidPng(40, 40, [37, 99, 235]);
  const identical = comparePngBuffers(blueA, blueB);
  assert.equal(identical.similarityPercent, 100);
  assert.equal(identical.heightDeltaPx, 0);

  const tallerBlue = makeSolidPng(40, 60, [37, 99, 235]);
  const diffHeight = comparePngBuffers(blueA, tallerBlue);
  assert.equal(diffHeight.heightDeltaPx, 20);
  assert.ok(diffHeight.similarityPercent < 100 && diffHeight.similarityPercent > 50);
});

test('evaluateParityRubric returns PASS when all gates meet thresholds and FAIL on any defect', () => {
  const cleanResult = [
    {
      route: '/',
      viewport: 'mobile',
      similarityPercent: 98.4,
      heightDeltaPx: 0,
      screenshots: { live: 'a.png', local: 'b.png', diff: 'c.png' },
      localAudit: {
        consoleErrors: [],
        pageErrors: [],
        brokenImages: [],
        httpFailures: [],
        horizontalOverflowPx: 0,
        stuckInvisibleCount: 0
      }
    }
  ];
  assert.equal(evaluateParityRubric(cleanResult, { minSimilarity: 95 }).verdict, 'PASS');

  const failingResult = [
    {
      route: '/shop',
      viewport: 'mobile',
      similarityPercent: 89.2,
      heightDeltaPx: 120,
      screenshots: { live: 'a.png', local: 'b.png', diff: 'c.png' },
      localAudit: {
        consoleErrors: ['TypeError: Cannot read properties of undefined'],
        pageErrors: [],
        brokenImages: ['http://localhost:3000/uploads/missing.jpg'],
        httpFailures: [{ url: 'http://localhost:3000/uploads/missing.jpg', status: 404 }],
        horizontalOverflowPx: 18,
        stuckInvisibleCount: 2
      }
    }
  ];
  const evalFail = evaluateParityRubric(failingResult, { minSimilarity: 95 });
  assert.equal(evalFail.verdict, 'FAIL');
  assert.equal(evalFail.defects.length, 5); // console, broken-asset, visual-parity, mobile-overflow, animation-stuck
});
