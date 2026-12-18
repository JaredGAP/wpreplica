import test from 'node:test';
import assert from 'node:assert/strict';
import { extractWordPressSql } from '../scripts/wp-sql-extractor.mjs';

const SYNTHETIC_STRIPE_SECRET = ['sk', 'live', '999999999999999999999999'].join('_');

const SYNTHETIC_WP_SQL = `
INSERT INTO \`wp_options\` (\`option_id\`, \`option_name\`, \`option_value\`, \`autoload\`) VALUES
(1, 'siteurl', 'https://acme-store.example', 'yes'),
(2, 'home', 'https://acme-store.example', 'yes'),
(3, 'blogname', 'Acme Store', 'yes'),
(4, 'woocommerce_version', '9.4.1', 'yes'),
(5, 'woocommerce_currency', 'EUR', 'yes'),
(6, 'wp_mail_smtp', 'a:2:{s:4:"mail";a:2:{s:10:"from_email";s:23:"noreply@acme-store.test";s:9:"from_name";s:10:"Acme Store";}s:4:"smtp";a:3:{s:4:"host";s:19:"smtp.acme-store.net";s:4:"port";i:587;s:4:"pass";s:18:"SUPER_SECRET_SMTP!";}}', 'yes'),
(7, 'woocommerce_stripe_settings', 'a:2:{s:7:"enabled";s:3:"yes";s:10:"secret_key";s:32:"${SYNTHETIC_STRIPE_SECRET}";}', 'yes');

INSERT INTO \`wp_users\` (\`ID\`, \`user_login\`, \`user_pass\`, \`user_nicename\`, \`user_email\`, \`user_url\`, \`user_registered\`, \`user_activation_key\`, \`user_status\`, \`display_name\`) VALUES
(1, 'admin', '$P$B123456789012345678901234567890', 'admin', 'admin@acme-store.test', '', '2024-01-01 00:00:00', '', 0, 'Store Admin'),
(2, 'clara', '$wp$2y$10$abcdefghijklmnopqrstuv12345678901234567890123456789', 'clara', 'clara@acme-store.test', '', '2025-02-01 12:00:00', '', 0, 'Clara Buyer');

INSERT INTO \`wp_usermeta\` (\`umeta_id\`, \`user_id\`, \`meta_key\`, \`meta_value\`) VALUES
(1, 1, 'wp_capabilities', 'a:1:{s:13:"administrator";b:1;}'),
(2, 2, 'wp_capabilities', 'a:1:{s:8:"customer";b:1;}');

INSERT INTO \`wp_terms\` (\`term_id\`, \`name\`, \`slug\`, \`term_group\`) VALUES
(10, 'News', 'news', 0),
(11, 'Variable', 'variable', 0),
(12, 'Sneakers', 'sneakers', 0);

INSERT INTO \`wp_term_taxonomy\` (\`term_taxonomy_id\`, \`term_id\`, \`taxonomy\`, \`description\`, \`parent\`, \`count\`) VALUES
(10, 10, 'category', 'Latest news', 0, 1),
(11, 11, 'product_type', '', 0, 1),
(12, 12, 'product_cat', 'Footwear', 0, 1);

INSERT INTO \`wp_posts\` (\`ID\`, \`post_author\`, \`post_date\`, \`post_date_gmt\`, \`post_content\`, \`post_title\`, \`post_excerpt\`, \`post_status\`, \`comment_status\`, \`ping_status\`, \`post_password\`, \`post_name\`, \`to_ping\`, \`pinged\`, \`post_modified\`, \`post_modified_gmt\`, \`post_content_filtered\`, \`post_parent\`, \`guid\`, \`menu_order\`, \`post_type\`, \`post_mime_type\`, \`comment_count\`) VALUES
(100, 1, '2025-01-01 10:00:00', '2025-01-01 10:00:00', '<!-- wp:heading --><h1>Welcome</h1><!-- /wp:heading -->', 'Home', '', 'publish', 'closed', 'closed', '', 'home', '', '', '2025-01-01 10:00:00', '2025-01-01 10:00:00', '', 0, 'https://acme-store.example/', 0, 'page', '', 0),
(101, 1, '2025-03-10 10:00:00', '2025-03-10 10:00:00', '<p>Big launch announcement!</p>', 'Spring Collection Launch', 'Launch summary', 'publish', 'open', 'open', '', 'spring-collection-launch', '', '', '2025-03-10 10:00:00', '2025-03-10 10:00:00', '', 0, 'https://acme-store.example/?p=101', 0, 'post', '', 0),
(102, 1, '2025-03-10 10:05:00', '2025-03-10 10:05:00', '', 'Hero Banner', 'Banner caption', 'inherit', 'open', 'closed', '', 'hero-banner', '', '', '2025-03-10 10:05:00', '2025-03-10 10:05:00', '', 100, 'https://acme-store.example/wp-content/uploads/2025/03/hero.webp', 0, 'attachment', 'image/webp', 0),
(200, 1, '2025-03-11 09:00:00', '2025-03-11 09:00:00', '', 'Contact Us', '', 'publish', 'closed', 'closed', '', 'contact-us', '', '', '2025-03-11 09:00:00', '2025-03-11 09:00:00', '', 0, '', 0, 'wpcf7_contact_form', '', 0),
(300, 1, '2025-03-12 09:00:00', '2025-03-12 09:00:00', '<p>Lightweight runner.</p>', 'Aero Runner Sneaker', 'Fast sneaker', 'publish', 'open', 'closed', '', 'aero-runner', '', '', '2025-03-12 09:00:00', '2025-03-12 09:00:00', '', 0, '', 0, 'product', '', 0),
(301, 1, '2025-03-12 09:01:00', '2025-03-12 09:01:00', '', 'Aero Runner - Size 42', '', 'publish', 'closed', 'closed', '', 'aero-runner-42', '', '', '2025-03-12 09:01:00', '2025-03-12 09:01:00', '', 300, '', 0, 'product_variation', '', 0),
(400, 1, '2025-03-15 09:00:00', '2025-03-15 09:00:00', '', 'WELCOME15', '15 percent off', 'publish', 'closed', 'closed', '', 'welcome15', '', '', '2025-03-15 09:00:00', '2025-03-15 09:00:00', '', 0, '', 0, 'shop_coupon', '', 0);

INSERT INTO \`wp_term_relationships\` (\`object_id\`, \`term_taxonomy_id\`, \`term_order\`) VALUES
(101, 10, 0),
(300, 11, 0),
(300, 12, 0);

INSERT INTO \`wp_postmeta\` (\`meta_id\`, \`post_id\`, \`meta_key\`, \`meta_value\`) VALUES
(1, 101, '_yoast_wpseo_title', 'Spring Launch | Acme'),
(2, 102, '_wp_attached_file', '2025/03/hero.webp'),
(3, 102, '_wp_attachment_image_alt', 'Acme Hero Sneaker'),
(4, 200, '_form', '[text* your-name] [email* your-email] [submit "Send"]'),
(5, 200, '_mail', 'a:2:{s:9:"recipient";s:20:"info@acme-store.test";s:7:"subject";s:11:"New Inquiry";}'),
(6, 300, '_sku', 'AERO-001'),
(7, 300, '_price', '129.00'),
(8, 300, '_product_image_gallery', '102'),
(9, 301, '_sku', 'AERO-001-42'),
(10, 301, '_regular_price', '129.00'),
(11, 301, '_stock', '14'),
(12, 301, '_manage_stock', 'yes'),
(13, 301, 'attribute_pa_size', '42'),
(14, 400, 'discount_type', 'percent'),
(15, 400, 'coupon_amount', '15');
`;

test('extracts pages, news posts, media, users, CF7 forms, scrubbed SMTP, SEO, and variable WooCommerce catalog', () => {
  const res = extractWordPressSql(SYNTHETIC_WP_SQL, { prefix: 'wp_' });

  assert.equal(res.stats.counts.pages, 1);
  assert.equal(res.pages[0].builder, 'gutenberg');
  assert.equal(res.stats.counts.posts, 1);
  assert.equal(res.posts[0].terms[0].slug, 'news');

  // Media
  assert.equal(res.media.total, 1);
  assert.equal(res.media.items[0].attachedFile, '2025/03/hero.webp');
  assert.equal(res.media.items[0].altText, 'Acme Hero Sneaker');

  // Users & password algorithm detection (without leaking raw hashes by default)
  assert.equal(res.users.length, 2);
  assert.deepEqual(res.users[0].roles, ['administrator']);
  assert.equal(res.users[0].passwordAlgo, 'wp_phpass');
  assert.equal(res.users[0].legacyPasswordHash, undefined);
  assert.equal(res.users[1].passwordAlgo, 'wp_bcrypt');

  // Contact Form 7
  assert.equal(res.forms.length, 1);
  assert.equal(res.forms[0].source, 'contact-form-7');
  assert.equal(res.forms[0].mail.recipient, 'info@acme-store.test');

  // SMTP scrubbed
  assert.equal(res.smtp.detectedProvider, 'wp-mail-smtp');
  assert.equal(res.smtp.wpMailSmtp.smtp.host, 'smtp.acme-store.net');
  assert.equal(res.smtp.wpMailSmtp.smtp.pass, '[REDACTED]');

  // WooCommerce variable product + attached variation + coupon + scrubbed Stripe secret
  assert.equal(res.woocommerce.detected, true);
  assert.equal(res.woocommerce.currency, 'EUR');
  assert.equal(res.woocommerce.products.length, 1);
  assert.equal(res.woocommerce.products[0].productType, 'variable');
  assert.equal(res.woocommerce.products[0].variations.length, 1);
  assert.equal(res.woocommerce.products[0].variations[0].attributes.pa_size, '42');
  assert.equal(res.woocommerce.products[0].variations[0].stockQuantity, 14);
  assert.equal(res.woocommerce.coupons[0].code, 'WELCOME15');
  assert.equal(res.woocommerce.paymentGateways.woocommerce_stripe_settings.secret_key, '[REDACTED]');

  // SEO
  assert.equal(res.seo.length, 1);
  assert.equal(res.seo[0].title, 'Spring Launch | Acme');
});
