import test from 'node:test';
import assert from 'node:assert/strict';
import { isPhpSerialized, phpUnserialize, tryPhpUnserialize } from '../scripts/lib/php-unserialize.mjs';

test('deserializes primitive PHP scalar types, empty values, scientific floats, and enums', () => {
  assert.equal(phpUnserialize('N;'), null);
  assert.equal(phpUnserialize('b:1;'), true);
  assert.equal(phpUnserialize('b:0;'), false);
  assert.equal(phpUnserialize('i:42;'), 42);
  assert.equal(phpUnserialize('i:-19;'), -19);
  assert.equal(phpUnserialize('d:3.14;'), 3.14);
  assert.equal(phpUnserialize('d:1.5E-5;'), 1.5e-5);
  assert.equal(phpUnserialize('d:INF;'), Infinity);
  assert.equal(phpUnserialize('d:-INF;'), -Infinity);
  assert.ok(Number.isNaN(phpUnserialize('d:NAN;')));
  assert.equal(phpUnserialize('s:0:"";'), '');
  assert.deepEqual(phpUnserialize('a:0:{}'), []);
  assert.equal(phpUnserialize('s:9:"WPReplica";'), 'WPReplica');
  assert.deepEqual(phpUnserialize('E:13:"Status:Active";'), { __phpEnum: 'Status:Active' });
});

test('handles UTF-8 multibyte byte lengths accurately in both values and keys', () => {
  const sample = 'Diseño €19 🚀';
  const byteLen = Buffer.byteLength(sample, 'utf8');
  assert.notEqual(byteLen, sample.length);
  assert.equal(phpUnserialize(`s:${byteLen}:"${sample}";`), sample);

  const keyStr = 'categoría';
  const keyBytes = Buffer.byteLength(keyStr, 'utf8');
  const mapStr = `a:1:{s:${keyBytes}:"${keyStr}";s:${byteLen}:"${sample}";}`;
  assert.deepEqual(phpUnserialize(mapStr), { [keyStr]: sample });
});

test('deserializes sequential arrays, nested associative arrays, objects, and references', () => {
  assert.deepEqual(phpUnserialize('a:3:{i:0;s:5:"small";i:1;s:6:"medium";i:2;s:5:"large";}'), ['small', 'medium', 'large']);

  const obj = 'O:8:"stdClass":2:{s:4:"role";s:13:"administrator";s:10:"\u0000*\u0000enabled";b:1;}';
  assert.deepEqual(phpUnserialize(obj), {
    __phpClass: 'stdClass',
    role: 'administrator',
    enabled: true
  });

  // Circular self-reference & nested circular reference inside sequential array preserve identity
  const circular = phpUnserialize('a:1:{s:4:"self";R:1;}');
  assert.equal(circular.self, circular);

  const nestedCirc = phpUnserialize('a:1:{i:0;a:1:{s:6:"parent";R:1;}}');
  assert.equal(nestedCirc['0'].parent, nestedCirc);

  // Uninitialized self-ref must throw RangeError
  assert.throws(() => phpUnserialize('r:1;'), RangeError);

  // Value reference `r:` allocates a reference slot so subsequent refs stay aligned
  const withR = phpUnserialize('a:3:{s:1:"a";O:3:"Foo":0:{}s:1:"b";r:2;s:1:"c";r:3;}');
  assert.equal(withR.b, withR.a);
  assert.equal(withR.c, withR.a);
});

test('defends against rewind DoS, trailing garbage corruption, loose scalars, and __proto__ mutation', () => {
  // Negative dataLen in C: must throw instead of rewinding offset
  assert.throws(() => phpUnserialize('C:3:"Foo":-5:{}'), SyntaxError);
  assert.throws(() => phpUnserialize('a:-2:{}'), SyntaxError);
  assert.throws(() => phpUnserialize('b:banana;'), SyntaxError);
  assert.throws(() => phpUnserialize('i:42abc;'), SyntaxError);
  assert.throws(() => phpUnserialize('i:10; trailing'), SyntaxError);

  // Plain strings starting with scalar-like prefixes must NEVER be corrupted
  assert.equal(isPhpSerialized('d:2025-01-01; invoice'), false);
  assert.equal(tryPhpUnserialize('d:2025-01-01; invoice'), 'd:2025-01-01; invoice');
  assert.equal(tryPhpUnserialize('i:10; pixels'), 'i:10; pixels');
  assert.equal(tryPhpUnserialize('b:1; note'), 'b:1; note');

  // __proto__ must be stored as an own property without mutating [[Prototype]]
  const protoPayload = phpUnserialize('a:1:{s:9:"__proto__";a:1:{s:8:"polluted";b:1;}}');
  assert.equal(({}).polluted, undefined);
  assert.equal(Object.hasOwn(protoPayload, '__proto__'), true);
});
