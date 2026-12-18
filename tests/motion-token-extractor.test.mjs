import test from 'node:test';
import assert from 'node:assert/strict';
import {
  CSS_TOKEN_SELECTOR_PATTERNS,
  normalizeRouteList,
  parseArgs
} from '../scripts/motion-token-extractor.mjs';

test('CSS_TOKEN_SELECTOR_PATTERNS matches :root, html:root, :where(:root), body, and Elementor kits cleanly', () => {
  const rootRe = new RegExp(CSS_TOKEN_SELECTOR_PATTERNS.root);
  const bodyRe = new RegExp(CSS_TOKEN_SELECTOR_PATTERNS.body);
  const kitRe = new RegExp(CSS_TOKEN_SELECTOR_PATTERNS.kit);

  assert.equal(rootRe.test(':root'), true);
  assert.equal(rootRe.test(':root, :host'), true);
  assert.equal(rootRe.test('html:root'), true);
  assert.equal(rootRe.test(':where(:root)'), true);
  assert.equal(rootRe.test(':root[data-theme="dark"]'), true);
  assert.equal(rootRe.test('.my-root-box'), false);
  assert.equal(rootRe.test('::root'), false);

  assert.equal(bodyRe.test('body'), true);
  assert.equal(bodyRe.test('html body.home'), true);
  assert.equal(bodyRe.test(':where(body)'), true);
  assert.equal(bodyRe.test('.card-body'), false);
  assert.equal(bodyRe.test('.body-wrapper'), false);

  assert.equal(kitRe.test('.elementor-kit-14'), true);
  assert.equal(kitRe.test('body.elementor-kit-42'), true);
  assert.equal(kitRe.test('.not-a-kit'), false);
});

test('normalizeRouteList deduplicates paths, extracts pathname+search from full URLs, and skips blanks', () => {
  const routes = normalizeRouteList({
    routes: [
      '/',
      '  ',
      'about',
      '/about',
      'https://example.com/shop?category=shoes#top',
      { path: '/blog/post-1' },
      { url: 'https://example.com/contact' },
      { route: '/blog/post-1' },
      null
    ]
  });

  assert.deepEqual(routes, [
    '/',
    '/about',
    '/shop?category=shoes',
    '/blog/post-1',
    '/contact'
  ]);
});

test('motion-token-extractor parseArgs supports repeated --route alongside --routes and rejects flag-swallowing', () => {
  const parsed = parseArgs([
    'node',
    'motion-token-extractor.mjs',
    '--url',
    'https://example.com',
    '--routes',
    '.wpreplica/manifests/routes.json',
    '--route',
    '/pricing',
    '--route',
    '/contact',
    '--out',
    'out-dir'
  ]);

  assert.equal(parsed.url, 'https://example.com');
  assert.equal(parsed.routesFile, '.wpreplica/manifests/routes.json');
  assert.deepEqual(parsed.routes, ['/pricing', '/contact']);
  assert.equal(parsed.out, 'out-dir');

  assert.throws(
    () => parseArgs(['node', 'motion-token-extractor.mjs', '--url', '--out', 'dir']),
    /Missing value for flag --url/
  );
  assert.throws(
    () => parseArgs(['node', 'motion-token-extractor.mjs', '--unknown']),
    /Unknown flag/
  );
});
