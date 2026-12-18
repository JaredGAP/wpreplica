import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { parseWpConfigContent, isLocalhostDbHost } from '../scripts/wp-config-parser.mjs';
import { loadEnvFile } from '../scripts/ftp-inspector.mjs';
import { scrubSecrets, assertNoRawSecrets } from '../scripts/lib/secret-scrubber.mjs';

const SAMPLE_WP_CONFIG = `<?php
// Database configuration with ')' inside password and WP salt
define( 'DB_NAME', 'acme_wp_prod' );
define( 'DB_USER', 'acme_db_user' );
define( 'DB_PASSWORD', 'Super)Secret(DBPass!99' );
define( 'DB_HOST', 'localhost:/var/run/mysqld/mysqld.socket' );
define( 'DB_CHARSET', 'utf8mb4' );

/* Dynamic nested expression and legacy 3-arg define */
define( 'WP_ENV_HOST', getenv('APP_HOST') );
define( 'LEGACY_FLAG', true, true );
define( 'CONCAT_VAL', 'part1' . "part2" );
define( 'HEREDOC_DB', <<<EOT
flex_prod_db
EOT);
$obj->define('DB_NAME', 'hijacked_db');
define( 'FAKE_PREFIX_NOTE', "Do not use \$table_prefix = 'wp_fake_';" );
define( 'WP_CACHE_KEY_SALT', 'cache-salt-secret-value' );
define( 'FTP_PRIKEY', 'ssh-private-key-secret' );
define( 'AUTH_KEY', 'salt-with-)-paren-and-quote' );
define( 'SECURE_AUTH_SALT', 'very-secret-salt-value' );

// Heredoc with apostrophe shouldn't break comment stripping
$note = <<<EOT
don't break define('FAKE_IN_HEREDOC', 'nope');
EOT;

define( 'WPMS_ON', true );
define( 'WPMS_SMTP_HOST', 'smtp.mailgun.org' );
define( 'WPMS_SMTP_PORT', 587 );
define( 'WPMS_SMTP_PASS', 'smtp-super-secret-pass' );

$table_prefix = 'wp_old_';
$table_prefix = 'wp_acme_';
`;

test('parses wp-config.php with parens in passwords, nested calls, heredocs, last prefix, and redacts all secrets', () => {
  const parsed = parseWpConfigContent(SAMPLE_WP_CONFIG);

  assert.equal(parsed.tablePrefix, 'wp_acme_');
  assert.equal(parsed.database.name, 'acme_wp_prod');
  assert.equal(parsed.database.isLocalhostOnly, true);
  assert.equal(parsed.database.passwordPresent, true);
  assert.equal(parsed.database.userPresent, true);
  assert.equal(parsed.constants.WP_ENV_HOST, "getenv('APP_HOST')");
  assert.equal(parsed.constants.LEGACY_FLAG, true);
  assert.equal(parsed.constants.CONCAT_VAL, 'part1part2');
  assert.equal(parsed.constants.HEREDOC_DB, 'flex_prod_db');
  assert.equal(parsed.constants.FTP_PRIKEY, '[REDACTED]');
  assert.equal(parsed.constants.FAKE_IN_HEREDOC, undefined);

  // Every secret including DB_USER & WP_CACHE_KEY_SALT must be redacted
  assert.equal(parsed.constants.DB_USER, '[REDACTED]');
  assert.equal(parsed.constants.DB_PASSWORD, '[REDACTED]');
  assert.equal(parsed.constants.AUTH_KEY, '[REDACTED]');
  assert.equal(parsed.constants.SECURE_AUTH_SALT, '[REDACTED]');
  assert.equal(parsed.constants.WP_CACHE_KEY_SALT, '[REDACTED]');
  assert.equal(parsed.smtpConstants.WPMS_SMTP_PASS, '[REDACTED]');
  assert.equal(parsed.smtpConstants.WPMS_SMTP_HOST, 'smtp.mailgun.org');

  const dumped = JSON.stringify(parsed);
  assert.equal(dumped.includes('Super)Secret(DBPass!99'), false);
  assert.equal(dumped.includes('acme_db_user'), false);
  assert.equal(dumped.includes('cache-salt-secret-value'), false);
  assert.doesNotThrow(() => assertNoRawSecrets(parsed));

  // IPv6 & socket localhost detection
  assert.equal(isLocalhostDbHost('[::1]:3306'), true);
  assert.equal(isLocalhostDbHost('localhost:/tmp/mysql.sock'), true);
  assert.equal(isLocalhostDbHost('db.prod.example.com:3306'), false);
});

test('secret-scrubber catches camelCase, password-only Redis DSN, Base64 = padding, nested objects, numeric secrets, and avoids Resend false positives', () => {
  const syntheticStripe = ['sk', 'live', '1234567890abcdefghijklmnop'].join('_');
  const syntheticResend = ['re', 'AbCdEf1234567890AbCdEf12'].join('_');
  const dirty = {
    dsn: 'mysql://admin:Top@Secret123@db.example.com:3306/wp',
    redisUrl: 'redis://:SuperSecretRedisPass@127.0.0.1:6379/0',
    basicAuth: 'Basic dXNlcjpwYXM=',
    stripe: syntheticStripe,
    resend: syntheticResend,
    smtp_password: 'my-smtp-password',
    secretKey: 'camel-case-secret',
    clientSecret: 'oauth-client-secret',
    awsSecretAccessKey: 'aws-secret-key',
    passphrase: 'ssh-key-passphrase',
    clavesha256: 'redsys-sha256-secret',
    WP_DB_USER: 'root_user',
    numericPin: { db_password: 123456 },
    nestedSecret: { secret: { value: 'deep-secret' } },
    api_keys: ['raw-key-one', 'raw-key-two'],
    // Non-secret technical metadata & snake_case identifiers MUST NOT be redacted
    passwordAlgo: 'wp_phpass',
    passwordPresent: true,
    designTokens: 'tokens-loaded',
    bypassCache: 'enabled',
    loggedInOnly: 'no',
    hookName: 're_render_component_state'
  };
  const clean = scrubSecrets(dirty);
  assert.equal(clean.dsn, 'mysql://admin:[REDACTED]@db.example.com:3306/wp');
  assert.equal(clean.redisUrl, 'redis://:[REDACTED]@127.0.0.1:6379/0');
  assert.equal(clean.basicAuth, 'Basic [REDACTED]');
  assert.equal(clean.stripe, '[REDACTED_STRIPE_KEY]');
  assert.equal(clean.resend, '[REDACTED_RESEND_KEY]');
  assert.equal(clean.secretKey, '[REDACTED]');
  assert.equal(clean.clientSecret, '[REDACTED]');
  assert.equal(clean.awsSecretAccessKey, '[REDACTED]');
  assert.equal(clean.passphrase, '[REDACTED]');
  assert.equal(clean.clavesha256, '[REDACTED]');
  assert.equal(clean.WP_DB_USER, '[REDACTED]');
  assert.equal(clean.numericPin.db_password, '[REDACTED]');
  assert.equal(clean.nestedSecret.secret.value, '[REDACTED]');
  assert.deepEqual(clean.api_keys, ['[REDACTED]', '[REDACTED]']);

  // Zero false positives
  assert.equal(clean.passwordAlgo, 'wp_phpass');
  assert.equal(clean.designTokens, 'tokens-loaded');
  assert.equal(clean.hookName, 're_render_component_state');
  assert.doesNotThrow(() => assertNoRawSecrets(clean));

  assert.throws(() => assertNoRawSecrets({ redis: 'redis://:RawPass@localhost:6379' }), /value-pattern/);
  assert.throws(() => assertNoRawSecrets({ hdr: 'Basic dXNlcjpwYXM=' }), /value-pattern/);
  assert.throws(() => assertNoRawSecrets({ secret: { value: 'raw-nested' } }), /secret\.value/);
  assert.throws(() => assertNoRawSecrets({ db_password: 999999 }), /db_password/);
  assert.throws(() => assertNoRawSecrets({ smtp_password: '[REDACTED] sneaky-tail' }), /smtp_password/);
});

test('wp-config-parser --sync-db-env round-trips quotes, backslashes, and # cleanly through loadEnvFile', () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'wpreplica-wpcfg-'));
  try {
    const trickyPass = 'My"Pass\\word #1)test';
    const cfgSrc = `<?php\ndefine('DB_HOST', 'localhost');\ndefine('DB_NAME', 'db1');\ndefine('DB_USER', 'u1');\ndefine('DB_PASSWORD', ${JSON.stringify(trickyPass)});\n$table_prefix = 'wp_acme_';\n`;
    const cfgPath = path.join(tmpDir, 'wp-config.php');
    const envPath = path.join(tmpDir, '.env.local');
    const outPath = path.join(tmpDir, 'sanitized.json');
    fs.writeFileSync(cfgPath, cfgSrc, 'utf8');

    const stdout = execFileSync(process.execPath, [
      'scripts/wp-config-parser.mjs',
      '--input', cfgPath,
      '--out', outPath,
      '--sync-db-env', envPath
    ], { encoding: 'utf8' });

    assert.equal(stdout.includes('My"Pass'), false);
    const loaded = loadEnvFile(envPath, { required: true });
    assert.equal(loaded.WP_DB_PASS, trickyPass);
    assert.equal(loaded.WP_TABLE_PREFIX, 'wp_acme_');
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});
