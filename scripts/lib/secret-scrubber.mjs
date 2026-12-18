/**
 * Recursive secret & credential redactor.
 * Ensures passwords, WP auth salts, SMTP credentials, API keys, and DSN
 * passwords never leak into JSON manifests, logs, or agent context.
 */

const SENSITIVE_KEY_PATTERN = /(pass(word|wd)?|secret|token|api[_-]?key|private[_-]?key|auth[_-]?key|auth[_-]?salt|secure[_-]?auth|logged[_-]?in|nonce[_-]?key|nonce[_-]?salt|client[_-]?secret|webhook[_-]?secret|consumer[_-]?secret|stripe[_-]?sk|encryption[_-]?key|license[_-]?key|db_password|smtp_pass|wp_pass|ftp_pass)/i;

const SECRET_VALUE_PATTERNS = [
  // Credentials embedded inside URLs: protocol://user:password@host
  { pattern: /\b([a-z][a-z0-9+.-]*:\/\/[^:\s/@]+):([^@\s/]+)@/gi, replace: '$1:[REDACTED]@' },
  // Live/test Stripe secret keys
  { pattern: /\b(sk_(?:live|test)_[A-Za-z0-9]{16,})\b/g, replace: '[REDACTED_STRIPE_KEY]' },
  // AWS access/secret patterns
  { pattern: /\b(AKIA[0-9A-Z]{16})\b/g, replace: '[REDACTED_AWS_KEY]' },
  // SendGrid / Mailgun / Resend API keys
  { pattern: /\b(SG\.[A-Za-z0-9_-]{16,}\.[A-Za-z0-9_-]{16,})\b/g, replace: '[REDACTED_SENDGRID_KEY]' },
  { pattern: /\b(re_[A-Za-z0-9_]{16,})\b/g, replace: '[REDACTED_RESEND_KEY]' },
  // Generic Bearer tokens
  { pattern: /\b(Bearer\s+[A-Za-z0-9._~+/=-]{16,})\b/gi, replace: 'Bearer [REDACTED]' },
  // Private PEM blocks
  { pattern: /-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*?-----END [A-Z ]*PRIVATE KEY-----/g, replace: '[REDACTED_PRIVATE_KEY]' }
];

export function isSensitiveKey(key) {
  return typeof key === 'string' && SENSITIVE_KEY_PATTERN.test(key);
}

export function scrubString(input) {
  if (typeof input !== 'string') return input;
  let result = input;
  for (const { pattern, replace } of SECRET_VALUE_PATTERNS) {
    result = result.replace(pattern, replace);
  }
  return result;
}

export function scrubSecrets(value, parentKey = '') {
  if (value === null || value === undefined) return value;

  if (isSensitiveKey(parentKey)) {
    if (typeof value === 'boolean' || typeof value === 'number') {
      return value;
    }
    if (typeof value === 'string') {
      return value.length === 0 ? '' : '[REDACTED]';
    }
  }

  if (typeof value === 'string') {
    return scrubString(value);
  }

  if (Array.isArray(value)) {
    return value.map((item) => scrubSecrets(item));
  }

  if (typeof value === 'object') {
    const clean = {};
    for (const [k, v] of Object.entries(value)) {
      clean[k] = scrubSecrets(v, k);
    }
    return clean;
  }

  return value;
}

export function assertNoRawSecrets(obj) {
  const serialized = JSON.stringify(obj);
  const violations = [];
  for (const [key, val] of walkEntries(obj)) {
    if (isSensitiveKey(key) && typeof val === 'string' && val !== '' && !val.startsWith('[REDACTED')) {
      violations.push(key);
    }
  }
  if (/-----BEGIN [A-Z ]*PRIVATE KEY-----/.test(serialized)) {
    violations.push('PRIVATE_KEY_PEM');
  }
  if (violations.length > 0) {
    throw new Error(`Security guardrail violation: unredacted secret(s) detected in keys: ${violations.join(', ')}`);
  }
}

function* walkEntries(node) {
  if (!node || typeof node !== 'object') return;
  if (Array.isArray(node)) {
    for (const item of node) yield* walkEntries(item);
    return;
  }
  for (const [k, v] of Object.entries(node)) {
    yield [k, v];
    if (v && typeof v === 'object') yield* walkEntries(v);
  }
}
