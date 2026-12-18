/**
 * Byte-accurate UTF-8 PHP `serialize()` parser for WordPress metadata,
 * options (WP Mail SMTP, FluentSMTP, CPT UI, WooCommerce attributes, Elementor,
 * ACF, and widget arrays).
 *
 * PHP serializes string lengths in UTF-8 BYTES, not JS UTF-16 code units.
 * Operating directly on a Buffer avoids multibyte corruption (accents, CJK, emoji).
 */

export function isPhpSerialized(value) {
  if (typeof value !== 'string') return false;
  const trimmed = value.trim();
  if (trimmed === 'N;') return true;
  return /^(b:[01];|i:-?\d+;|d:[^;]+;|s:\d+:"|a:\d+:\{|O:\d+:"|C:\d+:")/.test(trimmed);
}

export function phpUnserialize(input) {
  if (typeof input !== 'string') {
    throw new TypeError('phpUnserialize expects a string');
  }
  const buf = Buffer.from(input.trim(), 'utf8');
  let offset = 0;
  const refs = [null]; // 1-indexed PHP reference table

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
    if (buf[offset] !== code) {
      const actual = offset < buf.length ? String.fromCharCode(buf[offset]) : 'EOF';
      throw new SyntaxError(`Expected "${expected}" at byte ${offset}, got "${actual}"`);
    }
    offset += 1;
  }

  function parseStringPayload() {
    const byteLen = Number.parseInt(readUntil(0x3a /* : */), 10);
    if (!Number.isFinite(byteLen) || byteLen < 0) {
      throw new SyntaxError(`Invalid string length at byte ${offset}`);
    }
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

  function parsePairs(count, containerRefIndex) {
    const entries = [];
    let isSequentialArray = true;
    for (let i = 0; i < count; i += 1) {
      const key = parseValue(false);
      const val = parseValue(true);
      if (key !== i) isSequentialArray = false;
      entries.push([key, val]);
    }
    if (containerRefIndex !== null && isSequentialArray) {
      const arr = entries.map(([, v]) => v);
      refs[containerRefIndex] = arr;
      return arr;
    }
    const obj = {};
    for (const [k, v] of entries) {
      // Clean PHP private/protected property null-byte prefixes (\0Class\0prop or \0*\0prop)
      const cleanKey = typeof k === 'string' && k.includes('\u0000')
        ? k.slice(k.lastIndexOf('\u0000') + 1)
        : String(k);
      obj[cleanKey] = v;
    }
    if (containerRefIndex !== null) {
      refs[containerRefIndex] = obj;
    }
    return obj;
  }

  function parseValue(registerRef = true) {
    if (offset >= buf.length) {
      throw new SyntaxError(`Unexpected EOF at byte ${offset}`);
    }
    const type = String.fromCharCode(buf[offset]);
    offset += 1;

    let refIdx = null;
    if (registerRef && type !== 'r' && type !== 'R') {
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
        const val = raw === '1';
        if (refIdx !== null) refs[refIdx] = val;
        return val;
      }
      case 'i': {
        expectChar(':');
        const raw = readUntil(0x3b /* ; */);
        const val = Number.parseInt(raw, 10);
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
        else val = Number.parseFloat(raw);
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
      case 'a': {
        expectChar(':');
        const count = Number.parseInt(readUntil(0x3a /* : */), 10);
        expectChar('{');
        const result = parsePairs(count, refIdx);
        expectChar('}');
        return result;
      }
      case 'O': {
        expectChar(':');
        const className = parseStringPayload();
        expectChar(':');
        const propCount = Number.parseInt(readUntil(0x3a /* : */), 10);
        expectChar('{');
        const props = parsePairs(propCount, null);
        expectChar('}');
        const obj = { __phpClass: className, ...props };
        if (refIdx !== null) refs[refIdx] = obj;
        return obj;
      }
      case 'C': {
        expectChar(':');
        const className = parseStringPayload();
        expectChar(':');
        const dataLen = Number.parseInt(readUntil(0x3a /* : */), 10);
        expectChar('{');
        const rawData = buf.subarray(offset, offset + dataLen).toString('utf8');
        offset += dataLen;
        expectChar('}');
        const obj = { __phpClass: className, __rawSerializable: rawData };
        if (refIdx !== null) refs[refIdx] = obj;
        return obj;
      }
      case 'r':
      case 'R': {
        expectChar(':');
        const target = Number.parseInt(readUntil(0x3b /* ; */), 10);
        return refs[target];
      }
      default:
        throw new SyntaxError(`Unsupported PHP serialized token "${type}" at byte ${offset - 1}`);
    }
  }

  return parseValue(true);
}

export function tryPhpUnserialize(value) {
  if (!isPhpSerialized(value)) return value;
  try {
    return phpUnserialize(value);
  } catch {
    return value;
  }
}
