/**
 * Recursive secret & credential redactor with camelCase normalization, cycle detection,
 * nested array/object subtree propagation, and zero false positives on non-secret metadata.
 */

const SAFE_METADATA_KEYS = new Set([
  'passwordalgo',
  'passwordpresent',
  'passwordresetrequired',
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
    // Explicit password / pwd / passphrase / pass / prikey keys (post camelCase->snake_case split)
    '(?:^|[_-])(?:pass(?:word|wd|phrase)?|pwd|prikey|db_user)(?:$|[_-])',
    '(?:^|[_-])secret(?:s|sha256)?(?:$|[_-])',
    '(?:^|[_-])(?:api|access|private|encryption|signing|license|consumer|webhook|transaction|auth|nonce|secure_auth|logged_in)[_-]?(?:key|keys|token|tokens|salt|secret|signature|code)(?:$|[_-])',
    '(?:^|[_-])(?:key|salt)$',
    '(?:^|[_-])(?:access|refresh|id|bearer|oauth|session|csrf|auth|reset|github|gitlab|slack|stripe|openai|anthropic|gemini)[_-]?token(?:s)?(?:$|[_-])',
    '^token$',
    '(?:^|[_-])(?:clave(?:256|sha256)?|stripe_sk|api_signature)(?:$|[_-])'
  ].join('|'),
  'i'
);

const SECRET_VALUE_PATTERNS = [
  // Credentials embedded inside URLs: supports user:pass@host AND password-only redis://:pass@host
  {
    pattern: /(?<![A-Za-z0-9+.-])([a-z][a-z0-9+.-]*:\/\/[^:\s/?#@]*):(?!\[REDACTED\]@)([^\s/?#]+)@([^\s/?#@]+)/gi,
    replace: '$1:[REDACTED]@$3'
  },
  // Stripe live/test/restricted/webhook secrets
  { pattern: /\b((?:sk|rk)_(?:live|test)_[A-Za-z0-9]{16,})\b/g, replace: '[REDACTED_STRIPE_KEY]' },
  { pattern: /\b(whsec_[A-Za-z0-9]{16,})\b/g, replace: '[REDACTED_WEBHOOK_SECRET]' },
  // GitHub PATs / OAuth tokens
  { pattern: /\b((?:ghp|gho|ghu|ghs|ghr)_[A-Za-z0-9]{20,}|github_pat_[A-Za-z0-9_]{20,})\b/g, replace: '[REDACTED_GITHUB_TOKEN]' },
  // AWS access keys
  { pattern: /\b(AKIA[0-9A-Z]{16})\b/g, replace: '[REDACTED_AWS_KEY]' },
  // SendGrid / Resend API keys (Resend uses alphanumeric tokens without snake_case words)
  { pattern: /\b(SG\.[A-Za-z0-9_-]{16,}\.[A-Za-z0-9_-]{16,})\b/g, replace: '[REDACTED_SENDGRID_KEY]' },
  { pattern: /\b(re_[A-Za-z0-9]{20,})\b/g, replace: '[REDACTED_RESEND_KEY]' },
  // Raw JWT tokens (catches standalone JWTs or trailing JWT after `[REDACTED]`)
  { pattern: /\b(eyJ[A-Za-z0-9_-]{8,}\.eyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,})\b/g, replace: '[REDACTED_JWT]' },
  // HTTP Authorization headers (handles Base64 `=` padding cleanly without trailing `\b`)
  { pattern: /\bBearer\s+(?!\[REDACTED\](?=$|[\s"'`,;)}\]]))[A-Za-z0-9._~+/=-]{12,}(?=$|[\s"'`,;)}\]])/gi, replace: 'Bearer [REDACTED]' },
  { pattern: /\bBasic\s+(?!\[REDACTED\](?=$|[\s"'`,;)}\]]))[A-Za-z0-9+/=]{12,}(?=$|[\s"'`,;)}\]])/gi, replace: 'Basic [REDACTED]' },
  // Private PEM blocks (bounded to prevent polynomial backtracking)
  { pattern: /-----BEGIN [A-Z0-9 ]{1,40}PRIVATE KEY-----[\s\S]{1,16384}?-----END [A-Z0-9 ]{1,40}PRIVATE KEY-----/g, replace: '[REDACTED_PRIVATE_KEY]' }
];

const EXACT_REDACTED_MARKER = /^\[REDACTED(?:_[A-Z0-9_]+)?\]$/;

export function isSensitiveKey(key) {
  if (typeof key !== 'string' || key.length === 0) return false;
  const compact = key.toLowerCase().replace(/[^a-z0-9]/g, '');
  if (SAFE_METADATA_KEYS.has(compact)) return false;
  // Split camelCase / PascalCase into snake_case so `secretKey`, `clientSecret`, `awsSecretAccessKey` match cleanly
  const snake = key.replace(/([a-z0-9])([A-Z])/g, '$1_$2').replace(/([A-Z]+)([A-Z][a-z])/g, '$1_$2');
  return SENSITIVE_KEY_PATTERN.test(snake);
}

export function scrubString(input) {
  if (typeof input !== 'string') return input;
  let result = input;
  for (const { pattern, replace } of SECRET_VALUE_PATTERNS) {
    result = result.replace(pattern, replace);
  }
  return result;
}

export function scrubSecrets(value, parentKey = '', seen = new WeakSet(), inSensitiveSubtree = false) {
  if (value === null || value === undefined) return value;

  const sensitiveHere = inSensitiveSubtree || isSensitiveKey(parentKey);
  if (sensitiveHere) {
    if (typeof value === 'boolean') return value;
    if (typeof value === 'number') return '[REDACTED]';
    if (typeof value === 'string') return value.length === 0 ? '' : '[REDACTED]';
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
    return value.map((item) => scrubSecrets(item, parentKey, seen, sensitiveHere));
  }

  const clean = {};
  for (const [k, v] of Object.entries(value)) {
    clean[k] = scrubSecrets(v, k, seen, sensitiveHere);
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

  function inspect(node, keyPath, parentKey, inSensitiveSubtree) {
    if (node === null || node === undefined) return;
    const sensitiveHere = inSensitiveSubtree || isSensitiveKey(parentKey);

    if (typeof node === 'number' && sensitiveHere) {
      violations.push(keyPath || parentKey);
      return;
    }

    if (typeof node === 'string') {
      if (sensitiveHere && node !== '' && !EXACT_REDACTED_MARKER.test(node)) {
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
        inspect(node[i], `${keyPath}[${i}]`, parentKey, sensitiveHere);
      }
      return;
    }

    for (const [k, v] of Object.entries(node)) {
      const nextPath = keyPath ? `${keyPath}.${k}` : k;
      inspect(v, nextPath, k, sensitiveHere);
    }
  }

  inspect(obj, '', '', false);
  if (violations.length > 0) {
    throw new Error(`Security guardrail violation: unredacted secret(s) detected in: ${violations.join(', ')}`);
  }
}
