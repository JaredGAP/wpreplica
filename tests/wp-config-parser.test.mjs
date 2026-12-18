import test from 'node:test';
import assert from 'node:assert/strict';
import { parseWpConfigContent } from '../scripts/wp-config-parser.mjs';
import { scrubSecrets, assertNoRawSecrets } from '../scripts/lib/secret-scrubber.mjs';

const SAMPLE_WP_CONFIG = `<?php
// Database configuration
define( 'DB_NAME', 'acme_wp_prod' );
define( 'DB_USER', 'acme_db_user' );
define( 'DB_PASSWORD', 'SuperSecretDBPass!99' );
define( 'DB_HOST', 'localhost' );
define( 'DB_CHARSET', 'utf8mb4' );

/* Auth salts */
define( 'AUTH_KEY', 'very-secret-auth-key-value' );
define( 'SECURE_AUTH_SALT', 'very-secret-salt-value' );

// WP Mail SMTP constants
define( 'WPMS_ON', true );
define( 'WPMS_SMTP_HOST', 'smtp.mailgun.org' );
define( 'WPMS_SMTP_PORT', 587 );
define( 'WPMS_SMTP_PASS', 'smtp-super-secret-pass' );

define( 'WP_DEBUG', false );
define( 'FORCE_SSL_ADMIN', true );

$table_prefix = 'wp_acme_';
`;

test('parses wp-config.php cleanly and redacts every sensitive secret', () => {
  const parsed = parseWpConfigContent(SAMPLE_WP_CONFIG);

  assert.equal(parsed.tablePrefix, 'wp_acme_');
  assert.equal(parsed.database.name, 'acme_wp_prod');
  assert.equal(parsed.database.host, 'localhost');
  assert.equal(parsed.database.isLocalhostOnly, true);
  assert.equal(parsed.database.passwordPresent, true);
  assert.equal(parsed.flags.forceSslAdmin, true);
  assert.equal(parsed.flags.wpDebug, false);

  // Verify secrets are strictly redacted
  assert.equal(parsed.constants.DB_PASSWORD, '[REDACTED]');
  assert.equal(parsed.constants.AUTH_KEY, '[REDACTED]');
  assert.equal(parsed.constants.SECURE_AUTH_SALT, '[REDACTED]');
  assert.equal(parsed.smtpConstants.WPMS_SMTP_PASS, '[REDACTED]');

  // Non-sensitive SMTP config remains readable
  assert.equal(parsed.smtpConstants.WPMS_SMTP_HOST, 'smtp.mailgun.org');
  assert.equal(parsed.smtpConstants.WPMS_SMTP_PORT, 587);

  // Ensure zero raw secret substrings survive anywhere in JSON output
  const dumped = JSON.stringify(parsed);
  assert.equal(dumped.includes('SuperSecretDBPass!99'), false);
  assert.equal(dumped.includes('very-secret-auth-key-value'), false);
  assert.equal(dumped.includes('smtp-super-secret-pass'), false);

  assert.doesNotThrow(() => assertNoRawSecrets(parsed));
});

test('secret-scrubber redacts embedded URL passwords and provider API keys', () => {
  const syntheticStripe = ['sk', 'live', '1234567890abcdefghijklmnop'].join('_');
  const syntheticResend = ['re', 'abcdef1234567890abcdef'].join('_');
  const dirty = {
    dsn: 'mysql://admin:TopSecret123@db.example.com:3306/wp',
    stripe: syntheticStripe,
    resend: syntheticResend,
    smtp_password: 'my-smtp-password'
  };
  const clean = scrubSecrets(dirty);
  assert.equal(clean.dsn, 'mysql://admin:[REDACTED]@db.example.com:3306/wp');
  assert.equal(clean.stripe, '[REDACTED_STRIPE_KEY]');
  assert.equal(clean.resend, '[REDACTED_RESEND_KEY]');
  assert.equal(clean.smtp_password, '[REDACTED]');
});
