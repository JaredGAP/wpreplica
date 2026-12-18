import test from 'node:test';
import assert from 'node:assert/strict';
import { isPhpSerialized, phpUnserialize, tryPhpUnserialize } from '../scripts/lib/php-unserialize.mjs';

test('deserializes primitive PHP scalar types', () => {
  assert.equal(phpUnserialize('N;'), null);
  assert.equal(phpUnserialize('b:1;'), true);
  assert.equal(phpUnserialize('b:0;'), false);
  assert.equal(phpUnserialize('i:42;'), 42);
  assert.equal(phpUnserialize('i:-19;'), -19);
  assert.equal(phpUnserialize('d:3.14;'), 3.14);
  assert.equal(phpUnserialize('s:9:"WPReplica";'), 'WPReplica');
});

test('handles UTF-8 multibyte byte lengths accurately (accents, euro, emoji)', () => {
  const sample = 'Diseño €19 🚀';
  const byteLen = Buffer.byteLength(sample, 'utf8');
  assert.notEqual(byteLen, sample.length); // ensure multibyte test actually differs
  const serialized = `s:${byteLen}:"${sample}";`;
  assert.equal(phpUnserialize(serialized), sample);
});

test('deserializes sequential arrays and nested associative arrays (WP Mail SMTP / WooCommerce)', () => {
  const sequential = 'a:3:{i:0;s:5:"small";i:1;s:6:"medium";i:2;s:5:"large";}';
  assert.deepEqual(phpUnserialize(sequential), ['small', 'medium', 'large']);

  const nested =
    'a:2:{s:4:"mail";a:2:{s:10:"from_email";s:16:"shop@example.com";s:9:"from_name";s:9:"Acme Shop";}s:4:"smtp";a:2:{s:4:"host";s:16:"smtp.example.com";s:4:"port";i:587;}}';
  assert.deepEqual(phpUnserialize(nested), {
    mail: { from_email: 'shop@example.com', from_name: 'Acme Shop' },
    smtp: { host: 'smtp.example.com', port: 587 }
  });
});

test('deserializes PHP objects and cleans null-byte private property prefixes', () => {
  const obj = 'O:8:"stdClass":2:{s:4:"role";s:13:"administrator";s:10:"\u0000*\u0000enabled";b:1;}';
  assert.deepEqual(phpUnserialize(obj), {
    __phpClass: 'stdClass',
    role: 'administrator',
    enabled: true
  });
});

test('tryPhpUnserialize safely passes through plain non-serialized strings', () => {
  assert.equal(isPhpSerialized('plain text'), false);
  assert.equal(tryPhpUnserialize('plain text'), 'plain text');
  assert.equal(tryPhpUnserialize('a:2:{broken'), 'a:2:{broken');
});
