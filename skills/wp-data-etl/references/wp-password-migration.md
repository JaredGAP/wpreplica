# WordPress Password Migration & Dual-Hash Upgrade Strategy

WordPress uses two main password hash formats depending on core version:

1. **Legacy WordPress `phpass` (Portable MD5 stretched hash)**:
   - Prefix: `$P$B...` (or `$H$B...`)
   - Length: 34 characters (`$P$` + 1 char iteration log2 count + 8 char salt + 22 char encoded hash using `./0-9A-Za-z` alphabet).
2. **Modern WordPress 6.8+ `bcrypt` (HMAC-SHA384 pre-hashed)**:
   - Prefix: `$wp$2y$...`
   - WordPress strips `$wp`, pre-hashes the plaintext password with `base64(hmac_sha384(password, "wp-sha384"))`, and verifies against standard `$2y$` bcrypt.

## Strategy A — Seamless Transparent Dual-Hash Upgrade (Recommended Default)

Allows every existing WordPress administrator, editor, and WooCommerce customer to log in with their **exact existing password** with zero disruption, while silently upgrading their stored hash to modern **Argon2id** (or bcrypt) on first login.

### Database Columns on `users` Table
```sql
password_hash      TEXT,          -- Current active hash
password_algo      TEXT NOT NULL, -- 'argon2id' | 'bcrypt' | 'wp_phpass' | 'wp_bcrypt' | 'reset_required'
```

### Login Verification Flow
1. Fetch user by `email` or `username`.
2. Branch on `user.password_algo`:
   - `'argon2id'` / `'bcrypt'`: verify directly with modern verifier (`argon2.verify` / `bcryptjs.compare`).
   - `'wp_phpass'`: verify with constant-time portable `phpass` verifier (`MD5(salt + password)` iterated `1 << countLog2` times).
   - `'wp_bcrypt'`: compute `const prehash = crypto.createHmac('sha384', 'wp-sha384').update(password.trim()).digest('base64')` (WordPress 6.8 trims passwords before pre-hashing) and verify that base64 string against `hash.replace(/^\$wp/, '')` via standard bcrypt compare.
   - `'reset_required'`: reject login and prompt user to click "Send password reset link".
3. **Automatic Transparent Upgrade**: Immediately upon a valid legacy match (`wp_phpass` or `wp_bcrypt`), compute a fresh `argon2id` hash of the verified password, update `password_hash` and `password_algo = 'argon2id'` atomically, and issue the session token.

### Zero-Addon Native Argon2id on Node.js 24.7+ / 26+ (Windows-Friendly)
On **Node.js 24.7+ / 26+**, `node:crypto` ships built-in **`crypto.argon2Sync`** — eliminating `node-gyp` / C++ compiler failures on Windows while outputting standard PHC format (`$argon2id$v=19$m=65536,t=3,p=4$<salt_b64>$<hash_b64>`):
```js
import crypto from 'node:crypto';

export function hashArgon2idNative(password) {
  const nonce = crypto.randomBytes(16);
  const memory = 65536; // 64 MiB
  const passes = 3;
  const parallelism = 4;
  const tagLength = 32;
  const derived = crypto.argon2Sync('argon2id', {
    message: password,
    nonce,
    parallelism,
    tagLength,
    memory,
    passes
  });
  const saltB64 = nonce.toString('base64').replace(/=+$/, '');
  const hashB64 = derived.toString('base64').replace(/=+$/, '');
  return `$argon2id$v=19$m=${memory},t=${passes},p=${parallelism}$${saltB64}$${hashB64}`;
}
```
Verify using `crypto.argon2Sync` + `crypto.timingSafeEqual` (falling back to `@node-rs/argon2` or `argon2` on Node 20–22).

## Strategy B — Forced Password Reset Flow

Use when the user chooses maximum simplicity or when the SQL dump was unavailable (WP REST/WXR fallback):
1. Import all users with `password_hash = null` and `password_algo = 'reset_required'`.
2. Show a clear banner on `/login` for migrated customers: *"We upgraded our platform—enter your email to set a new password in seconds."*
3. Generate single-use, 30-minute expiring SHA-256-hashed reset tokens and send them via the migrated SMTP service.

## Security Non-Negotiables
- Always apply constant-time string comparisons (`crypto.timingSafeEqual`).
- Rate-limit login & password-reset endpoints per IP and per account.
- Never log plaintext passwords or legacy hashes.
