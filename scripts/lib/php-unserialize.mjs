/**
 * Hardened, byte-accurate UTF-8 PHP `serialize()` parser for WordPress metadata,
 * options (WP Mail SMTP, FluentSMTP, CPT UI, WooCommerce attributes, Elementor,
 * Bricks, ACF, and widget arrays).
 *
 * Security & correctness invariants:
 * - Operates on raw UTF-8 Buffer byte offsets (PHP `s:N` counts UTF-8 bytes).
 * - Validates strict integer counts, bounds, and recursion depth (prevents rewind DoS).
 * - Requires exact full-payload consumption (`offset === buf.length`).
 * - Uses `Object.defineProperty` to prevent `__proto__` prototype mutation.
 * - Supports PHP 8.1+ Enums (`E:...`), nested circular references, and accurate `r:`/`R:` indexing.
 */

const MAX_DEPTH = 128;

export function isPhpSerialized(value) {
  if (typeof value !== 'string') return false;
  const trimmed = value.trim();
  if (trimmed === 'N;') return true;
  if (/^b:[01];$/.test(trimmed)) return true;
  if (/^i:-?\d+;$/.test(trimmed)) return true;
  if (/^d:(?:INF|-INF|NAN|-?(?:\d+\.?\d*|\.\d+)(?:[eE][+-]?\d+)?);$/.test(trimmed)) return true;
  if (/^s:\d+:"[\s\S]*";$/.test(trimmed)) return true;
  if (/^a:\d+:\{[\s\S]*\}$/.test(trimmed)) return true;
  if (/^O:\d+:"[^"]*":\d+:\{[\s\S]*\}$/.test(trimmed)) return true;
  if (/^C:\d+:"[^"]*":\d+:\{[\s\S]*\}$/.test(trimmed)) return true;
  if (/^E:\d+:"[^"]*";$/.test(trimmed)) return true;
  return false;
}

function parseStrictNonNegativeInt(raw, label, offset) {
  if (!/^\d+$/.test(raw)) {
    throw new SyntaxError(`Invalid ${label} "${raw}" at byte ${offset}`);
  }
  const num = Number.parseInt(raw, 10);
  if (!Number.isSafeInteger(num) || num < 0) {
    throw new SyntaxError(`Out-of-range ${label} "${raw}" at byte ${offset}`);
  }
  return num;
}

export function phpUnserialize(input) {
  if (typeof input !== 'string') {
    throw new TypeError('phpUnserialize expects a string');
  }
  const buf = Buffer.from(input.trim(), 'utf8');
  if (buf.length === 0) {
    throw new SyntaxError('Empty PHP serialized input');
  }

  let offset = 0;
  const refs = [null]; // 1-indexed PHP reference table
  const referencedSlots = new Set();

  function readUntil(byteChar) {
    const idx = buf.indexOf(byteChar, offset);
    if (idx === -1) {
      throw new SyntaxError(`Unexpected end of serialized data at byte ${offset}, expected "${String.fromCharCode(byteChar)}"`);
    }
    const slice = buf.subarray(offset, idx).toString('utf8');
    offset = idx + 1;
    return slice;
  }

  function expectChar(expected) {
    const code = expected.charCodeAt(0);
    if (offset >= buf.length || buf[offset] !== code) {
      const actual = offset < buf.length ? String.fromCharCode(buf[offset]) : 'EOF';
      throw new SyntaxError(`Expected "${expected}" at byte ${offset}, got "${actual}"`);
    }
    offset += 1;
  }

  function parseStringPayload() {
    const rawLen = readUntil(0x3a /* : */);
    const byteLen = parseStrictNonNegativeInt(rawLen, 'string length', offset);
    expectChar('"');
    const end = offset + byteLen;
    if (end > buf.length) {
      throw new SyntaxError(`Truncated serialized string at byte ${offset} (need ${byteLen} bytes)`);
    }
    const str = buf.subarray(offset, end).toString('utf8');
    offset = end;
    expectChar('"');
    return str;
  }

  function parseKey(depth) {
    const key = parseValue(false, depth);
    if (typeof key !== 'number' && typeof key !== 'string') {
      throw new SyntaxError(`Invalid PHP array/object key type "${typeof key}" at byte ${offset}`);
    }
    return key;
  }

  function defineSafeProp(target, key, val) {
    const cleanKey = typeof key === 'string' && key.includes('\u0000')
      ? key.slice(key.lastIndexOf('\u0000') + 1)
      : String(key);
    Object.defineProperty(target, cleanKey, {
      value: val,
      enumerable: true,
      writable: true,
      configurable: true
    });
  }

  function parseValue(registerRef = true, depth = 0) {
    if (depth > MAX_DEPTH) {
      throw new RangeError(`Maximum PHP unserialize nesting depth (${MAX_DEPTH}) exceeded`);
    }
    if (offset >= buf.length) {
      throw new SyntaxError(`Unexpected EOF at byte ${offset}`);
    }
    const type = String.fromCharCode(buf[offset]);
    offset += 1;

    // In PHP var_unserializer: R: (by-ref alias) does NOT allocate a slot; r: (value ref) DOES.
    let refIdx = null;
    if (registerRef && type !== 'R') {
      refIdx = refs.length;
      refs.push(undefined);
    }

    switch (type) {
      case 'N': {
        expectChar(';');
        if (refIdx !== null) refs[refIdx] = null;
        return null;
      }
      case 'b': {
        expectChar(':');
        const raw = readUntil(0x3b /* ; */);
        if (raw !== '0' && raw !== '1') {
          throw new SyntaxError(`Invalid boolean token "${raw}" at byte ${offset}`);
        }
        const val = raw === '1';
        if (refIdx !== null) refs[refIdx] = val;
        return val;
      }
      case 'i': {
        expectChar(':');
        const raw = readUntil(0x3b /* ; */);
        if (!/^-?\d+$/.test(raw)) {
          throw new SyntaxError(`Invalid integer token "${raw}" at byte ${offset}`);
        }
        const num = Number(raw);
        const val = Number.isSafeInteger(num) ? num : raw;
        if (refIdx !== null) refs[refIdx] = val;
        return val;
      }
      case 'd': {
        expectChar(':');
        const raw = readUntil(0x3b /* ; */);
        let val;
        if (raw === 'INF') val = Infinity;
        else if (raw === '-INF') val = -Infinity;
        else if (raw === 'NAN') val = Number.NaN;
        else if (/^-?(?:\d+\.?\d*|\.\d+)(?:[eE][+-]?\d+)?$/.test(raw)) {
          val = Number.parseFloat(raw);
        } else {
          throw new SyntaxError(`Invalid float token "${raw}" at byte ${offset}`);
        }
        if (refIdx !== null) refs[refIdx] = val;
        return val;
      }
      case 's': {
        expectChar(':');
        const val = parseStringPayload();
        expectChar(';');
        if (refIdx !== null) refs[refIdx] = val;
        return val;
      }
      case 'E': {
        expectChar(':');
        const enumSpec = parseStringPayload();
        expectChar(';');
        const val = { __phpEnum: enumSpec };
        if (refIdx !== null) refs[refIdx] = val;
        return val;
      }
      case 'a': {
        expectChar(':');
        const rawCount = readUntil(0x3a /* : */);
        const count = parseStrictNonNegativeInt(rawCount, 'array length', offset);
        expectChar('{');

        // Pre-allocate object container in reference table to preserve identity across nested circular refs
        const container = {};
        if (refIdx !== null) refs[refIdx] = container;

        let isSequential = true;
        const orderedValues = [];

        for (let i = 0; i < count; i += 1) {
          const key = parseKey(depth + 1);
          const val = parseValue(true, depth + 1);
          if (key !== i) isSequential = false;
          orderedValues.push(val);
          defineSafeProp(container, key, val);
        }
        expectChar('}');

        // Convert to JS Array ONLY when sequential AND no inner/nested ref bound to `refIdx`
        if (isSequential && (refIdx === null || !referencedSlots.has(refIdx))) {
          if (refIdx !== null) refs[refIdx] = orderedValues;
          return orderedValues;
        }
        return container;
      }
      case 'O': {
        expectChar(':');
        const className = parseStringPayload();
        expectChar(':');
        const rawCount = readUntil(0x3a /* : */);
        const propCount = parseStrictNonNegativeInt(rawCount, 'object property count', offset);
        expectChar('{');

        const obj = { __phpClass: className };
        if (refIdx !== null) refs[refIdx] = obj;

        for (let i = 0; i < propCount; i += 1) {
          const key = parseKey(depth + 1);
          const val = parseValue(true, depth + 1);
          defineSafeProp(obj, key, val);
        }
        expectChar('}');
        return obj;
      }
      case 'C': {
        expectChar(':');
        const className = parseStringPayload();
        expectChar(':');
        const rawLen = readUntil(0x3a /* : */);
        const dataLen = parseStrictNonNegativeInt(rawLen, 'custom serializable length', offset);
        expectChar('{');
        const end = offset + dataLen;
        if (end > buf.length) {
          throw new SyntaxError(`Truncated custom serializable payload at byte ${offset} (need ${dataLen} bytes)`);
        }
        const rawData = buf.subarray(offset, end).toString('utf8');
        offset = end;
        expectChar('}');
        const obj = { __phpClass: className, __rawSerializable: rawData };
        if (refIdx !== null) refs[refIdx] = obj;
        return obj;
      }
      case 'r':
      case 'R': {
        expectChar(':');
        const rawTarget = readUntil(0x3b /* ; */);
        const target = parseStrictNonNegativeInt(rawTarget, 'reference index', offset);
        if (target < 1 || target >= refs.length || refs[target] === undefined) {
          throw new RangeError(`Invalid or uninitialized PHP reference index ${target}`);
        }
        referencedSlots.add(target);
        const resolved = refs[target];
        if (refIdx !== null) refs[refIdx] = resolved;
        return resolved;
      }
      default:
        throw new SyntaxError(`Unsupported PHP serialized token "${type}" at byte ${offset - 1}`);
    }
  }

  const parsed = parseValue(true, 0);
  if (offset !== buf.length) {
    throw new SyntaxError(`Unexpected trailing bytes at offset ${offset} of ${buf.length}`);
  }
  return parsed;
}

export function tryPhpUnserialize(value) {
  if (!isPhpSerialized(value)) return value;
  try {
    return phpUnserialize(value);
  } catch {
    return value;
  }
}
