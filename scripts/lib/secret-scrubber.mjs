/**
 * Recursive secret & credential redactor with cycle detection, array propagation,
 * and zero false positives on technical metadata fields (e.g. `passwordAlgo`,
 * `passwordPresent`, `designTokens`, `colorTokens`, `bypassCache`).
 */

// Explicit metadata keys that contain words like "password" or "token" but hold non-secret metadata
const SAFE_METADATA_KEYS = new Set([
  'passwordalgo',
  'passwordpresent',
  'passwordresetrequired',
  'passwordreseturl',
  'passwordprotected',
  'designtokens',
  'colortokens',
  'motiontokens',
  'maxtokens',
  'totaltokens',
  'passrate',
  'passstatus',
  'bypasscache',
  'loggedinonly',
  'loggedinredirect',
  'userpresent',
  'author',
  'authorid'
]);

const SENSITIVE_KEY_PATTERN = new RegExp(
  [
    // Explicit password/pwd/pass keys (separated or exact, avoiding `passRate`/`bypass*`)
    '(?:^|[_-])(?:pass(?:word|wd)?|pwd)(?:$|[_-])',
    '(?:db|ftp|sftp|smtp|wp|mail|admin|user|mysql|redis|proxy)_?pass(?:word|wd)?$',
    '^db_user$',
    // Secrets, tokens, private/api/auth keys & WP salts
    '(?:^|[_-])secret(?:s)?(?:$|[_-])',
    '(?:^|[_-])(?:api|access|private|encryption|signing|license|consumer|webhook|transaction|auth|nonce|secure_auth|logged_in)[_-]?(?:key|keys|token|tokens|salt|secret|signature|code)(?:$|[_-])',
    '(?:^|[_-])salt$',
    '(?:^|[_-])(?:access|refresh|id|bearer|oauth|session|csrf|auth)[_-]?token(?:s)?(?:$|[_-])',
    '^token$',
    // Payment gateway secrets (Redsys, PayPal, Stripe, etc.)
    '(?:^|[_-])(?:clave256|clave|stripe_sk|api_signature)(?:$|[_-])'
  ].join('|'),
  'i'
);

const SECRET_VALUE_PATTERNS = [
  // Credentials embedded inside URLs: protocol://user:password@host (handles `@` inside passwords; ignores already-redacted)
  { pattern: /\b([a-z][a-z0-9+.-]*:\/\/[^:\s/@]+):(?!\[REDACTED\]@)([^\s/]+)@([^\s/@]+)/gi, replace: '$1:[REDACTED]@$3' },
  // Stripe live/test/restricted/webhook secrets
  { pattern: /\b((?:sk|rk)_(?:live|test)_[A-Za-z0-9]{16,})\b/g, replace: '[REDACTED_STRIPE_KEY]' },
  { pattern: /\b(whsec_[A-Za-z0-9]{16,})\b/g, replace: '[REDACTED_WEBHOOK_SECRET]' },
  // GitHub PATs / OAuth tokens
  { pattern: /\b((?:ghp|gho|ghu|ghs|ghr)_[A-Za-z0-9]{20,}|github_pat_[A-Za-z0-9_]{20,})\b/g, replace: '[REDACTED_GITHUB_TOKEN]' },
  // AWS access keys
  { pattern: /\b(AKIA[0-9A-Z]{16})\b/g, replace: '[REDACTED_AWS_KEY]' },
  // SendGrid / Resend API keys
  { pattern: /\b(SG\.[A-Za-z0-9_-]{16,}\.[A-Za-z0-9_-]{16,})\b/g, replace: '[REDACTED_SENDGRID_KEY]' },
  { pattern: /\b(re_[A-Za-z0-9_]{16,})\b/g, replace: '[REDACTED_RESEND_KEY]' },
  // HTTP Authorization headers (ignores already-redacted)
  { pattern: /\b(Bearer\s+(?!\[REDACTED\])[A-Za-z0-9._~+/=-]{16,})\b/gi, replace: 'Bearer [REDACTED]' },
  { pattern: /\b(Basic\s+(?!\[REDACTED\])[A-Za-z0-9+/=]{12,})\b/gi, replace: 'Basic [REDACTED]' },
  // Private PEM blocks (bounded to prevent polynomial backtracking)
  { pattern: /-----BEGIN [A-Z0-9 ]{1,40}PRIVATE KEY-----[\s\S]{1,16384}?-----END [A-Z0-9 ]{1,40}PRIVATE KEY-----/g, replace: '[REDACTED_PRIVATE_KEY]' }
];

const EXACT_REDACTED_MARKER = /^\[REDACTED(?:_[A-Z0-9_]+)?\]$/;

export function isSensitiveKey(key) {
  if (typeof key !== 'string' || key.length === 0) return false;
  const normalized = key.toLowerCase().replace(/[^a-z0-9]/g, '');
  if (SAFE_METADATA_KEYS.has(normalized)) return false;
  return SENSITIVE_KEY_PATTERN.test(key);
}

export function scrubString(input) {
  if (typeof input !== 'string') return input;
  let result = input;
  for (const { pattern, replace } of SECRET_VALUE_PATTERNS) {
    result = result.replace(pattern, replace);
  }
  return result;
}

export function scrubSecrets(value, parentKey = '', seen = new WeakSet()) {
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

  if (typeof value !== 'object') {
    return value;
  }

  if (seen.has(value)) {
    return '[Circular]';
  }
  seen.add(value);

  if (Array.isArray(value)) {
    // Propagate parentKey so `{ api_keys: ['raw1', 'raw2'] }` is redacted cleanly
    return value.map((item) => scrubSecrets(item, parentKey, seen));
  }

  const clean = {};
  for (const [k, v] of Object.entries(value)) {
    clean[k] = scrubSecrets(v, k, seen);
  }
  return clean;
}

function hasSecretValuePattern(str) {
  if (typeof str !== 'string' || str.length < 8) return false;
  for (const { pattern } of SECRET_VALUE_PATTERNS) {
    pattern.lastIndex = 0;
    if (pattern.test(str)) {
      pattern.lastIndex = 0;
      return true;
    }
  }
  return false;
}

export function assertNoRawSecrets(obj) {
  const violations = [];
  const seen = new WeakSet();

  function inspect(node, keyPath, parentKey) {
    if (node === null || node === undefined) return;

    if (typeof node === 'string') {
      if (isSensitiveKey(parentKey) && node !== '' && !EXACT_REDACTED_MARKER.test(node)) {
        violations.push(keyPath || parentKey);
        return;
      }
      if (hasSecretValuePattern(node)) {
        violations.push(`${keyPath || '(root)'}[value-pattern]`);
      }
      return;
    }

    if (typeof node !== 'object') return;
    if (seen.has(node)) return;
    seen.add(node);

    if (Array.isArray(node)) {
      for (let i = 0; i < node.length; i += 1) {
        inspect(node[i], `${keyPath}[${i}]`, parentKey);
      }
      return;
    }

    for (const [k, v] of Object.entries(node)) {
      const nextPath = keyPath ? `${keyPath}.${k}` : k;
      inspect(v, nextPath, k);
    }
  }

  inspect(obj, '', '');
  if (violations.length > 0) {
    throw new Error(`Security guardrail violation: unredacted secret(s) detected in: ${violations.join(', ')}`);
  }
}
