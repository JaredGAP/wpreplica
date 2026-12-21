import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { extractWordPressSql, resolvePostPermalink } from '../scripts/wp-sql-extractor.mjs';

const SYNTHETIC_STRIPE_SECRET = ['sk', 'live', '999999999999999999999999'].join('_');

const SYNTHETIC_WP_SQL = `
--No-space-comment with 'apostrophe' and 'INSERT INTO fake' that must NOT desync parser
CREATE TABLE \`acme-prod\`.\`wp_options\` (option_id int, option_name varchar(191), option_value longtext, autoload varchar(20));
CREATE TABLE \`wp_redirection_items\` (
  \`id\` int NOT NULL,
  \`url\` text,
  \`match_url\` text,
  \`match_data\` text,
  \`regex\` int,
  \`position\` int,
  \`last_count\` int,
  \`last_access\` datetime,
  \`group_id\` int,
  \`status\` varchar(20),
  \`action_type\` varchar(20),
  \`action_code\` int,
  \`action_data\` text,
  \`match_type\` varchar(20),
  \`title\` text
);

insert /*+ NO_MERGE() */ ignore into \`acme-prod\`.\`wp_options\` VALUES
(1, 'siteurl', 'https://acme-store.example', 'yes'),
(2, 'home', 'https://acme-store.example', 'yes'),
(3, 'blogname', 0x41636d652053746f7265, 'yes'),
(4, 'show_on_front', 'page', 'yes'),
(5, 'page_on_front', '100', 'yes'),
(6, 'woocommerce_version', '9.4.1', 'yes'),
(7, 'woocommerce_currency', 'EUR', 'yes'),
(8, 'active_plugins', 'a:2:{i:0;s:27:"woocommerce/woocommerce.php";i:3;s:23:"elementor/elementor.php";}', 'yes'),
(9, 'wp_mail_smtp', 'a:2:{s:4:"mail";a:2:{s:10:"from_email";s:23:"noreply@acme-store.test";s:9:"from_name";s:10:"Acme Store";}s:4:"smtp";a:3:{s:4:"host";s:19:"smtp.acme-store.net";s:4:"port";i:587;s:4:"pass";s:18:"SUPER_SECRET_SMTP!";}}', 'yes'),
(10, 'woocommerce_stripe_settings', 'a:2:{s:7:"enabled";s:3:"yes";s:10:"secret_key";s:32:"${SYNTHETIC_STRIPE_SECRET}";}', 'yes'),
(11, 'woocommerce-ppcp-settings', 'a:2:{s:7:"enabled";s:3:"yes";s:13:"client_secret";s:20:"paypal-client-secret";}', 'yes');

REPLACE INTO \`wp_users\` (\`ID\`, \`user_login\`, \`user_pass\`, \`user_nicename\`, \`user_email\`, \`user_url\`, \`user_registered\`, \`user_activation_key\`, \`user_status\`, \`display_name\`) VALUES
(1, 'admin', '$P$B123456789012345678901234567890', 'admin', 'admin@acme-store.test', '', '2024-01-01 00:00:00', '', 0, 'Store Admin'),
(2, 'clara', '$wp$2y$10$abcdefghijklmnopqrstuv12345678901234567890123456789', 'clara', 'clara@acme-store.test', '', '2025-02-01 12:00:00', '', 0, 'Clara Buyer');

INSERT INTO \`wp_usermeta\` (\`umeta_id\`, \`user_id\`, \`meta_key\`, \`meta_value\`) VALUES
(1, 1, 'wp_capabilities', 'a:1:{s:13:"administrator";b:1;}'),
(2, 2, 'wp_capabilities', 'a:1:{s:8:"customer";b:1;}'),
(3, 2, 'billing_city', 'Madrid');

INSERT INTO \`wp_terms\` (\`term_id\`, \`name\`, \`slug\`, \`term_group\`) VALUES
(10, 'News', 'news', 0),
(11, 'Variable', 'variable', 0),
(12, 'Sneakers', 'sneakers', 0);

INSERT INTO \`wp_termmeta\` (\`meta_id\`, \`term_id\`, \`meta_key\`, \`meta_value\`) VALUES
(1, 12, 'thumbnail_id', '102');

INSERT INTO \`wp_term_taxonomy\` (\`term_taxonomy_id\`, \`term_id\`, \`taxonomy\`, \`description\`, \`parent\`, \`count\`) VALUES
(10, 10, 'category', 'Latest news', 0, 1),
(11, 11, 'product_type', '', 0, 1),
(12, 12, 'product_cat', 'Footwear', 0, 1);

INSERT INTO \`wp_posts\` (\`ID\`, \`post_author\`, \`post_date\`, \`post_date_gmt\`, \`post_content\`, \`post_title\`, \`post_excerpt\`, \`post_status\`, \`comment_status\`, \`ping_status\`, \`post_password\`, \`post_name\`, \`to_ping\`, \`pinged\`, \`post_modified\`, \`post_modified_gmt\`, \`post_content_filtered\`, \`post_parent\`, \`guid\`, \`menu_order\`, \`post_type\`, \`post_mime_type\`, \`comment_count\`) VALUES
(100, 1, '2025-01-01 10:00:00', '2025-01-01 10:00:00', _utf8mb4'<!-- wp:heading --><h1>Welcome</h1><img src="https://acme-store.example/wp-content/uploads/2025/03/hero-300x200.webp"><!-- /wp:heading -->', 'Home', '', 'publish', 'closed', 'closed', '', 'home', '', '', '2025-01-01 10:00:00', '2025-01-01 10:00:00', '', 0, 'https://acme-store.example/', 0, 'page', '', 0),
(105, 1, '2025-01-02 10:00:00', '2025-01-02 10:00:00', '<p>Company</p>', 'Company', '', 'publish', 'closed', 'closed', '', 'company', '', '', '2025-01-02 10:00:00', '2025-01-02 10:00:00', '', 0, '', 0, 'page', '', 0),
(106, 1, '2025-01-02 10:05:00', '2025-01-02 10:05:00', '<p>Team</p>', 'Team', '', 'publish', 'closed', 'closed', '', 'team', '', '', '2025-01-02 10:05:00', '2025-01-02 10:05:00', '', 105, '', 0, 'page', '', 0),
(107, 1, '2025-01-02 10:10:00', '2025-01-02 10:10:00', '<p>Secret draft</p>', 'Draft Page', '', 'draft', 'closed', 'closed', '', 'secret-draft', '', '', '2025-01-02 10:10:00', '2025-01-02 10:10:00', '', 0, '', 0, 'page', '', 0),
(101, 1, '2025-03-10 10:00:00', '2025-03-10 10:00:00', '<p>Big launch announcement!</p>', 'Spring Collection Launch', 'Launch summary', 'publish', 'open', 'open', '', 'spring-collection-launch', '', '', '2025-03-10 10:00:00', '2025-03-10 10:00:00', '', 0, 'https://acme-store.example/?p=101', 0, 'post', '', 0),
(102, 1, '2025-03-10 10:05:00', '2025-03-10 10:05:00', '', 'Hero Banner', 'Banner caption', 'inherit', 'open', 'closed', '', 'hero-banner', '', '', '2025-03-10 10:05:00', '2025-03-10 10:05:00', '', 100, 'https://acme-store.example/wp-content/uploads/2025/03/hero.webp', 0, 'attachment', 'image/webp', 0),
(200, 1, '2025-03-11 09:00:00', '2025-03-11 09:00:00', '', 'Contact Us', '', 'publish', 'closed', 'closed', '', 'contact-us', '', '', '2025-03-11 09:00:00', '2025-03-11 09:00:00', '', 0, '', 0, 'wpcf7_contact_form', '', 0),
(300, 1, '2025-03-12 09:00:00', '2025-03-12 09:00:00', '<p>Lightweight runner.</p>', 'Aero Runner Sneaker', 'Fast sneaker', 'publish', 'open', 'closed', '', 'aero-runner', '', '', '2025-03-12 09:00:00', '2025-03-12 09:00:00', '', 0, '', 0, 'product', '', 0),
(301, 1, '2025-03-12 09:01:00', '2025-03-12 09:01:00', '', 'Aero Runner - Size 42', '', 'publish', 'closed', 'closed', '', 'aero-runner-42', '', '', '2025-03-12 09:01:00', '2025-03-12 09:01:00', '', 300, '', 0, 'product_variation', '', 0),
(400, 1, '2025-03-15 09:00:00', '2025-03-15 09:00:00', '', 'WELCOME15', '15 percent off', 'publish', 'closed', 'closed', '', 'welcome15', '', '', '2025-03-15 09:00:00', '2025-03-15 09:00:00', '', 0, '', 0, 'shop_coupon', '', 0),
(501, 1, '2025-03-16 09:00:00', '2025-03-16 09:00:00', '', 'HPOS Placeholder', '', 'draft', 'closed', 'closed', '', 'hpos-placeholder', '', '', '2025-03-16 09:00:00', '2025-03-16 09:00:00', '', 0, '', 0, 'shop_order_placehold', '', 0);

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
(8, 300, '_stock', ''),
(9, 300, '_product_image_gallery', '102'),
(10, 300, '_thumbnail_id', '102'),
(11, 300, '_thumbnail_id', '102'),
(12, 301, '_sku', 'AERO-001-42'),
(13, 301, '_regular_price', '129.00'),
(14, 301, '_stock', '14'),
(15, 301, '_manage_stock', 'yes'),
(16, 301, 'attribute_pa_size', '42'),
(17, 400, 'discount_type', 'percent'),
(18, 400, 'coupon_amount', '15'),
(19, 105, 'hero_subtitle', 'Built in Madrid');

INSERT INTO \`wp_wc_orders\` (\`id\`, \`status\`, \`currency\`, \`type\`, \`tax_amount\`, \`total_amount\`, \`customer_id\`, \`billing_email\`, \`date_created_gmt\`, \`date_updated_gmt\`, \`parent_order_id\`, \`payment_method\`, \`payment_method_title\`, \`transaction_id\`, \`ip_address\`, \`user_agent\`, \`customer_note\`) VALUES
(501, 'wc-completed', 'EUR', 'shop_order', 22.39, 129.00, 2, 'clara@acme-store.test', '2025-03-16 09:00:00', '2025-03-16 09:05:00', 0, 'stripe', 'Card', 'pi_123', '', '', '');

INSERT INTO \`wp_woocommerce_order_items\` VALUES (900, 'Aero Runner - Size 42', 'line_item', 501);
INSERT INTO \`wp_gf_form\` VALUES (1, 'Wholesale Inquiry', '2025-01-01', '2025-01-01', 1, 0);
INSERT INTO \`wp_gf_form_meta\` VALUES (1, '{"fields":[]}', '{}', '{"default":{"type":"message"}}', '{"admin":{"to":"sales@acme-store.test"}}');
INSERT INTO \`wp_fluentform_forms\` VALUES (2, 'Support Ticket', 'published', '{}', '{"fields":[{"name":"email"}]}', 0, 'form', '{}', 1, '2025-01-01', '2025-01-01');
INSERT INTO \`wp_nf3_forms\` VALUES (3, 'Newsletter', 'newsletter', '2025-01-01', '2025-01-01');
INSERT INTO \`wp_nf3_fields\` VALUES (10, 'Email', 'email', 'email', 3, '2025-01-01', '2025-01-01');
INSERT INTO \`wp_toString\` (\`id\`) VALUES (1);
INSERT INTO \`wp_comments\` VALUES (700, 300, 'Clara', 'clara@acme-store.test', '', '', '2025-03-17 10:00:00', '2025-03-17 10:00:00', 'Love these sneakers!', 0, '1', '', 'review', 0, 2);
INSERT INTO \`wp_commentmeta\` VALUES (1, 700, 'rating', '5');
INSERT INTO \`wp_redirection_items\` VALUES (1, '/old-promo', '/old-promo', NULL, 0, 0, 12, '2025-03-01', 1, 'enabled', 'url', 301, '/product/aero-runner', 'url', 'Promo');
`;

test('extracts real-world WP + WooCommerce HPOS + Gravity Forms + Redirection + referencedThumbnails accurately', () => {
  const res = extractWordPressSql(SYNTHETIC_WP_SQL, { prefix: 'wp_' });

  // Sparse active_plugins PHP array preserved
  assert.deepEqual(res.siteOptions.activePlugins, ['woocommerce/woocommerce.php', 'elementor/elementor.php']);

  // Hierarchical page redirects fixed (NOT /blog/home!), drafts excluded, Redirection plugin imported FIRST (before /?page_id= / /?p=)
  assert.equal(res.redirects[0].source, 'redirection-plugin');
  assert.equal(res.redirects[0].from, '/old-promo');
  const firstSyntheticIdx = res.redirects.findIndex((r) => r.from.startsWith('/?page_id=') || r.from.startsWith('/?p='));
  assert.ok(firstSyntheticIdx > 0, 'Plugin redirects must precede synthetic /?page_id= and /?p= rules');
  assert.ok(res.redirects.some((r) => r.from === '/?p=100' && r.to === '/'));
  assert.ok(res.redirects.some((r) => r.from === '/?page_id=106' && r.to === '/company/team'));
  assert.ok(res.redirects.some((r) => r.from === '/?p=101' && r.to === '/blog/spring-collection-launch'));
  assert.ok(res.redirects.some((r) => r.from === '/old-promo' && r.to === '/product/aero-runner' && r.source === 'redirection-plugin'));
  assert.equal(res.redirects.some((r) => r.to.includes('secret-draft')), false);
  // Missing optional plugin tables do not error and report detected: false
  assert.equal(res.pluginExtras.revslider.detected, false);
  assert.equal(res.pluginExtras.codeSnippets.detected, false);
  assert.equal(res.pluginExtras.cookieYes.detected, false);

  // referencedThumbnails populated from page HTML for sync-media dedupe contract
  assert.deepEqual(res.media.referencedThumbnails, ['2025/03/hero-300x200.webp']);

  // routes.json generated automatically
  assert.ok(res.routes.routes.includes('/'));
  assert.ok(res.routes.routes.includes('/company/team'));
  assert.ok(res.routes.routes.includes('/shop'));

  // ACF customFields preserved on pages
  const companyPage = res.pages.find((p) => p.slug === 'company');
  assert.equal(companyPage.customFields.hero_subtitle, 'Built in Madrid');

  // HPOS shop_order_placehold NOT leaked into cpts.json
  assert.equal(res.cpts.length, 0);

  // WooCommerce: empty _stock -> null (not 0), duplicate _thumbnail_id coerced cleanly, HPOS order + items + reviews + category thumbnail
  const prod = res.woocommerce.products[0];
  assert.equal(prod.stockQuantity, null);
  assert.equal(prod.featuredImageId, 102);
  assert.equal(res.woocommerce.ordersSummary.totalOrders, 1);
  assert.equal(res.woocommerce.ordersSummary.recentOrders[0].source, 'hpos');
  assert.equal(res.woocommerce.ordersSummary.recentOrders[0].items[0].name, 'Aero Runner - Size 42');
  assert.equal(res.woocommerce.reviews.length, 1);
  assert.equal(res.woocommerce.reviews[0].rating, 5);
  assert.equal(res.taxonomies.product_cat[0].thumbnailId, 102);

  // Forms: CF7 + Gravity (with notifications/confirmations) + Fluent Forms + Ninja Forms (with fields)
  assert.equal(res.siteOptions.blogName, 'Acme Store'); // decoded from 0x41636d652053746f7265 hex blob
  assert.ok(res.forms.some((f) => f.source === 'contact-form-7'));
  const gf = res.forms.find((f) => f.source === 'gravity-forms' && f.title === 'Wholesale Inquiry');
  assert.ok(gf && gf.notifications?.admin?.to === 'sales@acme-store.test');
  assert.ok(res.forms.some((f) => f.source === 'fluent-forms' && f.title === 'Support Ticket'));
  const nf = res.forms.find((f) => f.source === 'ninja-forms' && f.title === 'Newsletter');
  assert.equal(nf.fields.length, 1);

  // User billing metadata preserved; raw password hashes omitted by default
  assert.equal(res.users[1].billing.city, 'Madrid');
  assert.equal(res.users[0].legacyPasswordHash, undefined);

  // Secrets scrubbed including hyphenated PayPal Payments gateway
  assert.equal(res.smtp.wpMailSmtp.smtp.pass, '[REDACTED]');
  assert.equal(res.woocommerce.paymentGateways.woocommerce_stripe_settings.secret_key, '[REDACTED]');
  assert.equal(res.woocommerce.paymentGateways['woocommerce-ppcp-settings'].client_secret, '[REDACTED]');
});

test('emits diagnostic warning when --prefix matches zero tables', () => {
  const res = extractWordPressSql(SYNTHETIC_WP_SQL, { prefix: 'wrong_' });
  assert.equal(res.stats.warnings.length, 1);
  assert.match(res.stats.warnings[0], /Did you mean --prefix "wp_"/);
});


test('extracts Polylang ES/EN translations, /%postname%/ permalinks, custom PHP templates, builder templates, and Elementor/Yellow Pencil CSS background-images', () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'wpreplica-css-scan-'));
  try {
    const elCssDir = path.join(tmpDir, 'elementor-css');
    fs.mkdirSync(elCssDir, { recursive: true });
    fs.writeFileSync(
      path.join(elCssDir, 'post-14.css'),
      `.hero-carousel { background-image: url("https://acme-orchard.example/wp-content/uploads/2025/02/peach-bg-1024x680.jpg"); }\n.calendar-dot { background: url('/wp-content/uploads/2025/02/cal-icon.svg'); }\n`,
      'utf8'
    );

    const polylangSql = `
INSERT INTO \`wp_options\` VALUES
(1, 'permalink_structure', '/%postname%/', 'yes'),
(2, 'show_on_front', 'page', 'yes'),
(3, 'page_on_front', '10', 'yes'),
(4, 'polylang', 'a:2:{s:12:"default_lang";s:2:"es";s:12:"hide_default";i:1;}', 'yes');

INSERT INTO \`wp_terms\` VALUES
(1, 'Español', 'es', 0),
(2, 'English', 'en', 0),
(3, 'pll_home', 'pll_home', 0),
(4, 'pll_about', 'pll_about', 0),
(5, 'Actualidad', 'actualidad', 0);

INSERT INTO \`wp_term_taxonomy\` VALUES
(1, 1, 'language', '', 0, 2),
(2, 2, 'language', '', 0, 2),
(3, 3, 'post_translations', 'a:2:{s:2:"es";i:10;s:2:"en";i:20;}', 0, 2),
(4, 4, 'post_translations', 'a:2:{s:2:"es";i:11;s:2:"en";i:21;}', 0, 2),
(5, 5, 'category', '', 0, 1);

INSERT INTO \`wp_posts\` VALUES
(10, 1, '2025-01-01 10:00:00', '2025-01-01 10:00:00', '<p>Inicio</p>', 'Inicio', '', 'publish', 'closed', 'closed', '', 'inicio', '', '', '2025-01-01 10:00:00', '2025-01-01 10:00:00', '', 0, '', 0, 'page', '', 0),
(20, 1, '2025-01-01 10:00:00', '2025-01-01 10:00:00', '<p>Home</p>', 'Home', '', 'publish', 'closed', 'closed', '', 'home', '', '', '2025-01-01 10:00:00', '2025-01-01 10:00:00', '', 0, '', 0, 'page', '', 0),
(11, 1, '2025-01-02 10:00:00', '2025-01-02 10:00:00', '', 'Nosotros', '', 'publish', 'closed', 'closed', '', 'nosotros', '', '', '2025-01-02 10:00:00', '2025-01-02 10:00:00', '', 0, '', 0, 'page', '', 0),
(21, 1, '2025-01-02 10:00:00', '2025-01-02 10:00:00', '<p>About</p>', 'About Us', '', 'publish', 'closed', 'closed', '', 'about-us', '', '', '2025-01-02 10:00:00', '2025-01-02 10:00:00', '', 0, '', 0, 'page', '', 0),
(30, 1, '2025-04-12 09:00:00', '2025-04-12 09:00:00', '<p>Cosecha</p>', 'Nueva Cosecha', '', 'publish', 'open', 'open', '', 'nueva-cosecha', '', '', '2025-04-12 09:00:00', '2025-04-12 09:00:00', '', 0, '', 0, 'post', '', 0),
(31, 1, '2025-04-12 09:00:00', '2025-04-12 09:00:00', '<p>Harvest</p>', 'New Harvest', '', 'publish', 'open', 'open', '', 'new-harvest', '', '', '2025-04-12 09:00:00', '2025-04-12 09:00:00', '', 0, '', 0, 'post', '', 0),
(40, 1, '2025-01-01 09:00:00', '2025-01-01 09:00:00', '', 'Global Header', '', 'publish', 'closed', 'closed', '', 'global-header', '', '', '2025-01-01 09:00:00', '2025-01-01 09:00:00', '', 0, '', 0, 'elementskit_template', '', 0);

INSERT INTO \`wp_term_relationships\` VALUES
(10, 1, 0),
(20, 2, 0),
(11, 1, 0),
(21, 2, 0),
(30, 1, 0),
(30, 5, 0),
(31, 2, 0);

INSERT INTO \`wp_postmeta\` VALUES
(1, 11, '_wp_page_template', 'page-about.php'),
(2, 40, 'elementskit_template_type', 'header');
`;

    const res = extractWordPressSql(polylangSql, { prefix: 'wp_', cssDirs: [elCssDir] });

    // Polylang routes + translations.json ES <-> EN pairing
    assert.equal(res.translations.plugin, 'polylang');
    assert.equal(res.translations.defaultLang, 'es');
    assert.ok(res.routes.routes.includes('/'));
    assert.ok(res.routes.routes.includes('/en/'));
    assert.ok(res.routes.routes.includes('/nosotros'));
    assert.ok(res.routes.routes.includes('/en/about-us'));

    const aboutEs = res.pages.find((p) => p.legacyWpId === 11);
    assert.equal(aboutEs.route, '/nosotros');
    assert.equal(aboutEs.language, 'es');
    assert.equal(aboutEs.translations.en.route, '/en/about-us');
    assert.equal(aboutEs.usesCustomPhpTemplate, true);
    assert.equal(aboutEs.hasEmptyPostContent, true);
    assert.equal(res.siteOptions.customPageTemplates.length, 1);
    assert.equal(res.siteOptions.customPageTemplates[0].templateFile, 'page-about.php');

    // ElementsKit header template captured in builderTemplates, NOT leaked into cpts
    assert.equal(res.cpts.length, 0);
    assert.equal(res.siteOptions.builderTemplates.length, 1);
    assert.equal(res.siteOptions.builderTemplates[0].templateType, 'header');

    // Real `/%postname%/` permalinks (NOT hardcoded `/blog/...`) + language prefix for EN post
    assert.ok(res.routes.routes.includes('/nueva-cosecha'));
    assert.ok(res.routes.routes.includes('/en/new-harvest'));
    assert.equal(res.routes.routes.includes('/blog/nueva-cosecha'), false);
    assert.equal(
      resolvePostPermalink({ slug: 'nueva-cosecha', publishedAt: '2025-04-12 09:00:00' }, '/%year%/%monthnum%/%postname%/'),
      '/2025/04/nueva-cosecha'
    );

    // Elementor CSS `background-image: url(...)` captured into BOTH referencedThumbnails AND cssReferencedAssets
    assert.ok(res.media.referencedThumbnails.includes('2025/02/peach-bg-1024x680.jpg'));
    assert.ok(res.media.cssReferencedAssets.some((a) => a.uploadRelativePath === '2025/02/cal-icon.svg'));
    assert.ok(res.media.cssReferencedAssets.some((a) => a.uploadRelativePath === '2025/02/peach-bg-1024x680.jpg'));
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('extracts AIOSEO v4+, RevSlider, active Code Snippets (scrubbed), CookieYes, and prioritizes Yoast/RankMath redirects ahead of /?page_id=', () => {
  const extrasSql = `
CREATE TABLE \`wp_options\` (option_id int, option_name varchar(191), option_value longtext, autoload varchar(20));
CREATE TABLE \`wp_posts\` (
  ID int, post_author int, post_date datetime, post_date_gmt datetime, post_content longtext,
  post_title text, post_excerpt text, post_status varchar(20), comment_status varchar(20),
  ping_status varchar(20), post_password varchar(255), post_name varchar(200), to_ping text,
  pinged text, post_modified datetime, post_modified_gmt datetime, post_content_filtered longtext,
  post_parent int, guid varchar(255), menu_order int, post_type varchar(20),
  post_mime_type varchar(100), comment_count int
);
CREATE TABLE \`wp_aioseo_posts\` (
  id int, post_id int, title text, description text, canonical_url text,
  og_title text, og_description text, og_object_type varchar(64), og_image_url text,
  og_image_custom_url text, \`schema\` longtext, schema_type varchar(64), schema_type_options longtext
);
CREATE TABLE \`wp_rank_math_redirections\` (
  id int, sources longtext, url_to text, header_code int, status varchar(20)
);
CREATE TABLE \`wp_revslider_sliders\` (id int, title text, alias text, params longtext, settings longtext, type varchar(50));
CREATE TABLE \`wp_revslider_slides\` (id int, slider_id int, slide_order int, params longtext, layers longtext, settings longtext);
CREATE TABLE \`wp_revslider_css\` (id int, handle varchar(128), settings longtext, hover longtext, advanced longtext, params longtext);
CREATE TABLE \`wp_snippets\` (id int, name text, description text, code longtext, tags text, scope varchar(32), priority int, active tinyint, modified datetime);
CREATE TABLE \`wp_cky_banners\` (banner_id int, name text, slug text, status tinyint, settings longtext, contents longtext, banner_default tinyint, properties longtext);
CREATE TABLE \`wp_cky_cookie_categories\` (category_id int, name text, slug text, description text, prior_consent tinyint, visibility tinyint, sell_personal_data tinyint, meta longtext);

INSERT INTO \`wp_options\` VALUES
(1, 'wpseo-premium-redirects-base', 'a:1:{i:0;a:3:{s:6:"origin";s:11:"/old-yoast/";s:3:"url";s:10:"/new-page/";s:4:"type";i:301;}}', 'no');

INSERT INTO \`wp_posts\` VALUES
(50, 1, '2026-01-01 10:00:00', '2026-01-01 10:00:00', '<p>Hello</p>', 'About', '', 'publish', 'closed', 'closed', '', 'about', '', '', '2026-01-01 10:00:00', '2026-01-01 10:00:00', '', 0, '', 0, 'page', '', 0);

INSERT INTO \`wp_aioseo_posts\` VALUES
(1, 50, 'About | AIOSEO', 'AIOSEO desc', 'https://example.test/about/', 'About OG', 'About OG desc', 'article', 'https://example.test/og.jpg', NULL, '{"@type":"AboutPage"}', 'WebPage', '{}'),
(2, 999, 'Orphan AIOSEO', 'Orphan desc', 'https://example.test/orphan/', NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL);

INSERT INTO \`wp_rank_math_redirections\` VALUES
(1, 'a:1:{i:0;a:2:{s:7:"pattern";s:13:"/legacy-offer";s:10:"comparison";s:5:"exact";}}', '/offers', 301, 'active');

INSERT INTO \`wp_revslider_sliders\` VALUES
(1, 'Hero Slider', 'hero-slider', '{"layout":"fullwidth"}', '{"type":"hero"}', 'standard');
INSERT INTO \`wp_revslider_slides\` VALUES
(11, 1, 2, '{"bg":"https://example.test/wp-content/uploads/2026/01/slide2-800x400.jpg"}', '[]', '{}'),
(10, 1, 1, '{"bg":"https://example.test/wp-content/uploads/2026/01/slide1.jpg"}', '[]', '{}');
INSERT INTO \`wp_revslider_css\` VALUES
(1, '.tp-caption.hero', '{"color":"#fff"}', '{}', '{}', '{}');

INSERT INTO \`wp_snippets\` VALUES
(1, 'Header Helper', 'Adds body class', 'define(\\'MY_API_KEY\\', \\'top-secret-value\\'); $cfg = [\\'password\\' => \\'hunter2\\'];', 'theme', 'front-end', 10, 1, '2026-01-02 00:00:00'),
(2, 'Disabled Snippet', 'Should be skipped', 'echo 1;', 'misc', 'global', 10, 0, '2026-01-02 00:00:00');

INSERT INTO \`wp_cky_banners\` VALUES
(1, 'GDPR EU', 'gdpr-eu', 1, '{"layout":"box"}', '{"title":"Cookies"}', 1, '{"region":"eu"}');
INSERT INTO \`wp_cky_cookie_categories\` VALUES
(1, 'Necessary', 'necessary', 'Required cookies', 1, 1, 0, '{}');
`;

  const res = extractWordPressSql(extrasSql, { prefix: 'wp_' });

  // Plugin redirects (Yoast + RankMath) come strictly before synthetic /?page_id= / /?p=
  assert.equal(res.redirects[0].source, 'yoast-premium');
  assert.equal(res.redirects[1].source, 'rank-math');
  assert.equal(res.redirects[2].from, '/?page_id=50');
  assert.equal(res.redirects[3].from, '/?p=50');

  // AIOSEO merged into seo.json + orphan AIOSEO row captured
  const aboutSeo = res.seo.find((s) => s.legacyWpId === 50);
  assert.equal(aboutSeo.title, 'About | AIOSEO');
  assert.equal(aboutSeo.description, 'AIOSEO desc');
  assert.equal(aboutSeo.canonical, 'https://example.test/about/');
  assert.equal(aboutSeo.ogTitle, 'About OG');
  assert.equal(aboutSeo.ogImage, 'https://example.test/og.jpg');
  assert.equal(aboutSeo.ogObjectType, 'article');
  assert.deepEqual(aboutSeo.schema, { '@type': 'AboutPage' });
  assert.ok(res.seo.some((s) => s.legacyWpId === 999 && s.source === 'aioseo'));

  // RevSlider slides ordered by slide_order + CSS extracted + thumbnail ref captured
  assert.equal(res.pluginExtras.revslider.detected, true);
  assert.equal(res.pluginExtras.revslider.sliders.length, 1);
  assert.deepEqual(res.pluginExtras.revslider.sliders[0].slides.map((s) => s.id), [10, 11]);
  assert.equal(res.pluginExtras.revslider.css[0].handle, '.tp-caption.hero');
  assert.ok(res.media.referencedThumbnails.includes('2026/01/slide2-800x400.jpg'));

  // Active Code Snippets only + hardcoded secrets scrubbed
  assert.equal(res.pluginExtras.codeSnippets.detected, true);
  assert.equal(res.pluginExtras.codeSnippets.totalInTable, 2);
  assert.equal(res.pluginExtras.codeSnippets.activeCount, 1);
  assert.equal(res.pluginExtras.codeSnippets.activeSnippets[0].name, 'Header Helper');
  assert.equal(res.pluginExtras.codeSnippets.activeSnippets[0].code.includes('top-secret-value'), false);
  assert.equal(res.pluginExtras.codeSnippets.activeSnippets[0].code.includes('hunter2'), false);
  assert.match(res.pluginExtras.codeSnippets.activeSnippets[0].code, /\[REDACTED\]/);

  // CookieYes banners & categories extracted
  assert.equal(res.pluginExtras.cookieYes.detected, true);
  assert.equal(res.pluginExtras.cookieYes.banners[0].slug, 'gdpr-eu');
  assert.equal(res.pluginExtras.cookieYes.categories[0].slug, 'necessary');
  assert.equal(res.stats.counts.aioseoEntries, 2);
  assert.equal(res.stats.counts.revSliders, 1);
  assert.equal(res.stats.counts.activeCodeSnippets, 1);
  assert.equal(res.stats.counts.cookieYesBanners, 1);
  assert.equal(res.stats.counts.cookieYesCategories, 1);
});
