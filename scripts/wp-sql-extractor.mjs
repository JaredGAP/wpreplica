#!/usr/bin/env node
/**
 * Deterministic WordPress & WooCommerce SQL Dump Extractor.
 *
 * Parses standard MySQL / MariaDB `.sql` or `.sql.gz` dumps into compact,
 * normalized, PHP-unserialized, secret-scrubbed JSON manifests under
 * `.wpreplica/manifests/` so agents never read raw SQL dumps into context.
 */

import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import { pathToFileURL } from 'node:url';
import { tryPhpUnserialize } from './lib/php-unserialize.mjs';
import { scrubSecrets } from './lib/secret-scrubber.mjs';

const DEFAULT_TABLE_COLUMNS = {
  posts: [
    'ID', 'post_author', 'post_date', 'post_date_gmt', 'post_content', 'post_title',
    'post_excerpt', 'post_status', 'comment_status', 'ping_status', 'post_password',
    'post_name', 'to_ping', 'pinged', 'post_modified', 'post_modified_gmt',
    'post_content_filtered', 'post_parent', 'guid', 'menu_order', 'post_type',
    'post_mime_type', 'comment_count'
  ],
  postmeta: ['meta_id', 'post_id', 'meta_key', 'meta_value'],
  users: [
    'ID', 'user_login', 'user_pass', 'user_nicename', 'user_email', 'user_url',
    'user_registered', 'user_activation_key', 'user_status', 'display_name'
  ],
  usermeta: ['umeta_id', 'user_id', 'meta_key', 'meta_value'],
  terms: ['term_id', 'name', 'slug', 'term_group'],
  term_taxonomy: ['term_taxonomy_id', 'term_id', 'taxonomy', 'description', 'parent', 'count'],
  term_relationships: ['object_id', 'term_taxonomy_id', 'term_order'],
  options: ['option_id', 'option_name', 'option_value', 'autoload'],
  woocommerce_attribute_taxonomies: [
    'attribute_id', 'attribute_name', 'attribute_label', 'attribute_type', 'attribute_orderby', 'attribute_public'
  ],
  woocommerce_shipping_zones: ['zone_id', 'zone_name', 'zone_order'],
  woocommerce_shipping_zone_methods: ['zone_id', 'instance_id', 'method_id', 'method_order', 'is_enabled'],
  woocommerce_tax_rates: [
    'tax_rate_id', 'tax_rate_country', 'tax_rate_state', 'tax_rate', 'tax_rate_name',
    'tax_rate_priority', 'tax_rate_compound', 'tax_rate_shipping', 'tax_rate_order', 'tax_rate_class'
  ]
};

/**
 * Character-level SQL VALUES tuple parser supporting single-quoted MySQL strings,
 * backslash escapes, NULL, booleans, and numeric literals.
 */
export function parseInsertValues(valuesBlock) {
  const rows = [];
  let i = 0;
  const len = valuesBlock.length;

  while (i < len) {
    while (i < len && valuesBlock[i] !== '(') i += 1;
    if (i >= len) break;
    i += 1; // skip '('

    const row = [];
    while (i < len) {
      while (i < len && /\s/.test(valuesBlock[i])) i += 1;
      if (valuesBlock[i] === ')') {
        i += 1;
        break;
      }

      if (valuesBlock[i] === "'") {
        i += 1;
        let str = '';
        while (i < len) {
          const ch = valuesBlock[i];
          if (ch === '\\' && i + 1 < len) {
            const next = valuesBlock[i + 1];
            if (next === 'n') str += '\n';
            else if (next === 'r') str += '\r';
            else if (next === 't') str += '\t';
            else if (next === '0') str += '\u0000';
            else str += next;
            i += 2;
            continue;
          }
          if (ch === "'" && valuesBlock[i + 1] === "'") {
            str += "'";
            i += 2;
            continue;
          }
          if (ch === "'") {
            i += 1;
            break;
          }
          str += ch;
          i += 1;
        }
        row.push(str);
      } else {
        let token = '';
        while (i < len && valuesBlock[i] !== ',' && valuesBlock[i] !== ')') {
          token += valuesBlock[i];
          i += 1;
        }
        const trimmed = token.trim();
        if (/^NULL$/i.test(trimmed)) row.push(null);
        else if (/^-?\d+$/.test(trimmed)) row.push(Number.parseInt(trimmed, 10));
        else if (/^-?\d+\.\d+$/.test(trimmed)) row.push(Number.parseFloat(trimmed));
        else row.push(trimmed);
      }

      while (i < len && /\s/.test(valuesBlock[i])) i += 1;
      if (valuesBlock[i] === ',') i += 1;
      else if (valuesBlock[i] === ')') {
        i += 1;
        break;
      }
    }
    rows.push(row);
  }
  return rows;
}

/**
 * Splits a SQL script into top-level INSERT INTO statements cleanly without
 * breaking on semicolons inside single-quoted string literals.
 */
function* iterateInsertStatements(sqlText) {
  let i = 0;
  const len = sqlText.length;

  while (i < len) {
    const start = sqlText.indexOf('INSERT INTO', i);
    if (start === -1) break;

    let j = start;
    let inQuote = false;
    while (j < len) {
      const ch = sqlText[j];
      if (inQuote) {
        if (ch === '\\') {
          j += 2;
          continue;
        }
        if (ch === "'" && sqlText[j + 1] === "'") {
          j += 2;
          continue;
        }
        if (ch === "'") inQuote = false;
      } else {
        if (ch === "'") inQuote = true;
        else if (ch === ';') {
          yield sqlText.slice(start, j + 1);
          j += 1;
          break;
        }
      }
      j += 1;
    }
    i = j;
  }
}

function parseInsertStatement(stmt) {
  const headerMatch = stmt.match(/^INSERT\s+INTO\s+`?([A-Za-z0-9_]+)`?\s*(?:\(([^)]+)\))?\s*VALUES\s*/i);
  if (!headerMatch) return null;
  const table = headerMatch[1];
  const columns = headerMatch[2]
    ? headerMatch[2].split(',').map((c) => c.trim().replace(/^`|`$/g, ''))
    : null;
  const valuesPart = stmt.slice(headerMatch[0].length, stmt.endsWith(';') ? -1 : undefined);
  const tuples = parseInsertValues(valuesPart);
  return { table, columns, tuples };
}

function detectPasswordAlgo(hash) {
  if (!hash || typeof hash !== 'string') return 'unknown';
  if (/^\$[PH]\$/.test(hash)) return 'wp_phpass';
  if (/^\$wp\$2[aby]\$/.test(hash)) return 'wp_bcrypt';
  if (/^\$2[aby]\$/.test(hash)) return 'bcrypt';
  if (/^\$argon2/.test(hash)) return 'argon2';
  return 'unknown';
}

function detectPageBuilder(content, metaMap) {
  if (metaMap._elementor_data) return 'elementor';
  if (metaMap._bricks_page_content_2) return 'bricks';
  if (typeof content === 'string') {
    if (content.includes('[et_pb_section')) return 'divi';
    if (content.includes('[vc_row')) return 'wpbakery';
    if (content.includes('<!-- wp:')) return 'gutenberg';
  }
  return 'classic';
}

function extractElementorForms(node, acc = []) {
  if (!node) return acc;
  if (Array.isArray(node)) {
    for (const item of node) extractElementorForms(item, acc);
    return acc;
  }
  if (typeof node === 'object') {
    if (node.widgetType === 'form' && node.settings) {
      acc.push({
        source: 'elementor-pro',
        id: node.id || null,
        name: node.settings.form_name || 'Elementor Form',
        fields: node.settings.form_fields || [],
        emailTo: node.settings.email_to || null,
        emailSubject: node.settings.email_subject || null,
        submitActions: node.settings.submit_actions || []
      });
    }
    if (Array.isArray(node.elements)) extractElementorForms(node.elements, acc);
  }
  return acc;
}

export function extractWordPressSql(sqlText, { prefix = 'wp_', includePasswordHashes = false } = {}) {
  const tables = {};

  for (const stmt of iterateInsertStatements(sqlText)) {
    const parsed = parseInsertStatement(stmt);
    if (!parsed) continue;
    if (!parsed.table.startsWith(prefix)) continue;

    const shortName = parsed.table.slice(prefix.length);
    const cols = parsed.columns || DEFAULT_TABLE_COLUMNS[shortName];
    if (!cols) continue;

    if (!tables[shortName]) tables[shortName] = [];
    for (const tuple of parsed.tuples) {
      const obj = {};
      for (let idx = 0; idx < cols.length; idx += 1) {
        obj[cols[idx]] = tuple[idx] ?? null;
      }
      tables[shortName].push(obj);
    }
  }

  // Group postmeta by post_id
  const postMetaByPost = new Map();
  for (const row of tables.postmeta || []) {
    if (!postMetaByPost.has(row.post_id)) postMetaByPost.set(row.post_id, {});
    const map = postMetaByPost.get(row.post_id);
    const parsedVal = tryPhpUnserialize(row.meta_value);
    if (map[row.meta_key] !== undefined) {
      map[row.meta_key] = Array.isArray(map[row.meta_key])
        ? [...map[row.meta_key], parsedVal]
        : [map[row.meta_key], parsedVal];
    } else {
      map[row.meta_key] = parsedVal;
    }
  }

  // Group usermeta by user_id
  const userMetaByUser = new Map();
  for (const row of tables.usermeta || []) {
    if (!userMetaByUser.has(row.user_id)) userMetaByUser.set(row.user_id, {});
    userMetaByUser.get(row.user_id)[row.meta_key] = tryPhpUnserialize(row.meta_value);
  }

  // Options map
  const optionsMap = {};
  for (const row of tables.options || []) {
    optionsMap[row.option_name] = tryPhpUnserialize(row.option_value);
  }

  // Taxonomies
  const termsById = new Map((tables.terms || []).map((t) => [t.term_id, t]));
  const taxByTtid = new Map();
  const taxonomies = {};
  for (const tt of tables.term_taxonomy || []) {
    const term = termsById.get(tt.term_id);
    if (!term) continue;
    const entry = {
      termId: tt.term_id,
      termTaxonomyId: tt.term_taxonomy_id,
      taxonomy: tt.taxonomy,
      name: term.name,
      slug: term.slug,
      description: tt.description,
      parentTermId: tt.parent,
      count: tt.count
    };
    taxByTtid.set(tt.term_taxonomy_id, entry);
    if (!taxonomies[tt.taxonomy]) taxonomies[tt.taxonomy] = [];
    taxonomies[tt.taxonomy].push(entry);
  }

  const termsByObject = new Map();
  for (const rel of tables.term_relationships || []) {
    const t = taxByTtid.get(rel.term_taxonomy_id);
    if (!t) continue;
    if (!termsByObject.has(rel.object_id)) termsByObject.set(rel.object_id, []);
    termsByObject.get(rel.object_id).push({
      taxonomy: t.taxonomy,
      termId: t.termId,
      slug: t.slug,
      name: t.name
    });
  }

  // Classify posts
  const pages = [];
  const posts = [];
  const cpts = [];
  const media = [];
  const forms = [];
  const seo = [];
  const wcProducts = [];
  const wcVariations = [];
  const wcCoupons = [];
  const wcOrders = [];
  const navMenuItems = [];

  for (const p of tables.posts || []) {
    const meta = postMetaByPost.get(p.ID) || {};
    const assignedTerms = termsByObject.get(p.ID) || [];
    if (p.post_type === 'revision' || p.post_status === 'auto-draft' || p.post_status === 'trash') {
      continue;
    }

    // Collect Yoast / RankMath SEO metadata
    const seoEntry = {
      legacyWpId: p.ID,
      postType: p.post_type,
      slug: p.post_name,
      title: meta._yoast_wpseo_title || meta.rank_math_title || null,
      description: meta._yoast_wpseo_metadesc || meta.rank_math_description || null,
      canonical: meta._yoast_wpseo_canonical || meta.rank_math_canonical_url || null,
      ogTitle: meta['_yoast_wpseo_opengraph-title'] || meta.rank_math_facebook_title || null,
      ogDescription: meta['_yoast_wpseo_opengraph-description'] || meta.rank_math_facebook_description || null,
      ogImage: meta['_yoast_wpseo_opengraph-image'] || meta.rank_math_facebook_image || null
    };
    if (Object.values(seoEntry).slice(3).some(Boolean)) {
      seo.push(seoEntry);
    }

    // Check embedded Elementor forms
    if (typeof meta._elementor_data === 'string') {
      try {
        const elTree = JSON.parse(meta._elementor_data);
        const found = extractElementorForms(elTree);
        for (const f of found) forms.push({ ...f, pageId: p.ID, pageSlug: p.post_name });
      } catch {
        // ignore malformed json
      }
    }

    if (p.post_type === 'attachment') {
      media.push({
        legacyWpId: p.ID,
        title: p.post_title,
        caption: p.post_excerpt,
        description: p.post_content,
        mimeType: p.post_mime_type,
        guid: p.guid,
        attachedFile: meta._wp_attached_file || null,
        altText: meta._wp_attachment_image_alt || '',
        metadata: meta._wp_attachment_metadata || null
      });
    } else if (p.post_type === 'page') {
      pages.push({
        legacyWpId: p.ID,
        title: p.post_title,
        slug: p.post_name,
        status: p.post_status,
        parentId: p.post_parent,
        menuOrder: p.menu_order,
        builder: detectPageBuilder(p.post_content, meta),
        featuredImageId: meta._thumbnail_id ? Number(meta._thumbnail_id) : null,
        template: meta._wp_page_template || 'default',
        content: p.post_content,
        publishedAt: p.post_date_gmt,
        modifiedAt: p.post_modified_gmt
      });
    } else if (p.post_type === 'post') {
      posts.push({
        legacyWpId: p.ID,
        title: p.post_title,
        slug: p.post_name,
        status: p.post_status,
        authorId: p.post_author,
        excerpt: p.post_excerpt,
        content: p.post_content,
        featuredImageId: meta._thumbnail_id ? Number(meta._thumbnail_id) : null,
        terms: assignedTerms,
        publishedAt: p.post_date_gmt,
        modifiedAt: p.post_modified_gmt
      });
    } else if (p.post_type === 'wpcf7_contact_form') {
      forms.push({
        source: 'contact-form-7',
        legacyWpId: p.ID,
        title: p.post_title,
        slug: p.post_name,
        template: meta._form || '',
        mail: scrubSecrets(meta._mail || {}),
        mail2: scrubSecrets(meta._mail_2 || {}),
        messages: meta._messages || {}
      });
    } else if (p.post_type === 'wpforms') {
      let wpformsData = {};
      try {
        wpformsData = JSON.parse(p.post_content || '{}');
      } catch {
        wpformsData = { raw: p.post_content };
      }
      forms.push({
        source: 'wpforms',
        legacyWpId: p.ID,
        title: p.post_title,
        config: scrubSecrets(wpformsData)
      });
    } else if (p.post_type === 'product') {
      const productTypeTerm = assignedTerms.find((t) => t.taxonomy === 'product_type');
      wcProducts.push({
        legacyWpId: p.ID,
        title: p.post_title,
        slug: p.post_name,
        status: p.post_status,
        productType: productTypeTerm ? productTypeTerm.slug : 'simple',
        shortDescription: p.post_excerpt,
        description: p.post_content,
        sku: meta._sku || null,
        regularPrice: meta._regular_price ?? null,
        salePrice: meta._sale_price ?? null,
        price: meta._price ?? null,
        manageStock: meta._manage_stock === 'yes',
        stockQuantity: meta._stock !== undefined && meta._stock !== null ? Number(meta._stock) : null,
        stockStatus: meta._stock_status || 'instock',
        virtual: meta._virtual === 'yes',
        downloadable: meta._downloadable === 'yes',
        downloadableFiles: meta._downloadable_files || null,
        weight: meta._weight || null,
        dimensions: {
          length: meta._length || null,
          width: meta._width || null,
          height: meta._height || null
        },
        featuredImageId: meta._thumbnail_id ? Number(meta._thumbnail_id) : null,
        galleryImageIds: typeof meta._product_image_gallery === 'string' && meta._product_image_gallery
          ? meta._product_image_gallery.split(',').map((id) => Number(id.trim())).filter(Boolean)
          : [],
        attributes: meta._product_attributes || {},
        terms: assignedTerms,
        variations: []
      });
    } else if (p.post_type === 'product_variation') {
      const variationAttributes = {};
      for (const [k, v] of Object.entries(meta)) {
        if (k.startsWith('attribute_')) {
          variationAttributes[k.slice('attribute_'.length)] = v;
        }
      }
      wcVariations.push({
        legacyWpId: p.ID,
        parentProductId: p.post_parent,
        status: p.post_status,
        sku: meta._sku || null,
        regularPrice: meta._regular_price ?? null,
        salePrice: meta._sale_price ?? null,
        price: meta._price ?? null,
        manageStock: meta._manage_stock === 'yes',
        stockQuantity: meta._stock !== undefined && meta._stock !== null ? Number(meta._stock) : null,
        stockStatus: meta._stock_status || 'instock',
        imageId: meta._thumbnail_id ? Number(meta._thumbnail_id) : null,
        attributes: variationAttributes
      });
    } else if (p.post_type === 'shop_coupon') {
      wcCoupons.push({
        legacyWpId: p.ID,
        code: p.post_title,
        description: p.post_excerpt,
        discountType: meta.discount_type || 'fixed_cart',
        amount: meta.coupon_amount || '0',
        freeShipping: meta.free_shipping === 'yes',
        minimumAmount: meta.minimum_amount || null,
        usageLimit: meta.usage_limit ? Number(meta.usage_limit) : null,
        expiryDate: meta.date_expires || null
      });
    } else if (p.post_type === 'shop_order') {
      wcOrders.push({
        legacyWpId: p.ID,
        status: p.post_status,
        createdAt: p.post_date_gmt,
        currency: meta._order_currency || optionsMap.woocommerce_currency || 'USD',
        total: meta._order_total || '0',
        customerUserId: meta._customer_user ? Number(meta._customer_user) : null,
        paymentMethod: meta._payment_method || null
      });
    } else if (p.post_type === 'nav_menu_item') {
      navMenuItems.push({
        legacyWpId: p.ID,
        title: p.post_title,
        menuOrder: p.menu_order,
        parentItemId: Number(meta._menu_item_menu_item_parent || 0),
        itemType: meta._menu_item_type || null,
        objectType: meta._menu_item_object || null,
        objectId: meta._menu_item_object_id ? Number(meta._menu_item_object_id) : null,
        customUrl: meta._menu_item_url || null,
        menus: assignedTerms.filter((t) => t.taxonomy === 'nav_menu').map((t) => t.slug)
      });
    } else if (!['acf-field', 'acf-field-group', 'custom_css', 'customize_changeset', 'wp_global_styles'].includes(p.post_type)) {
      cpts.push({
        legacyWpId: p.ID,
        postType: p.post_type,
        title: p.post_title,
        slug: p.post_name,
        status: p.post_status,
        excerpt: p.post_excerpt,
        content: p.post_content,
        featuredImageId: meta._thumbnail_id ? Number(meta._thumbnail_id) : null,
        terms: assignedTerms,
        publishedAt: p.post_date_gmt
      });
    }
  }

  // Attach variations to their parent WooCommerce products
  const productsById = new Map(wcProducts.map((pr) => [pr.legacyWpId, pr]));
  for (const v of wcVariations) {
    const parent = productsById.get(v.parentProductId);
    if (parent) parent.variations.push(v);
  }

  // Users
  const capKey = `${prefix}capabilities`;
  const users = (tables.users || []).map((u) => {
    const um = userMetaByUser.get(u.ID) || {};
    const caps = um[capKey] && typeof um[capKey] === 'object' ? Object.keys(um[capKey]).filter((k) => um[capKey][k]) : [];
    const base = {
      legacyWpId: u.ID,
      username: u.user_login,
      email: u.user_email,
      displayName: u.display_name,
      nicename: u.user_nicename,
      registeredAt: u.user_registered,
      roles: caps,
      firstName: um.first_name || '',
      lastName: um.last_name || '',
      passwordAlgo: detectPasswordAlgo(u.user_pass)
    };
    if (includePasswordHashes) {
      base.legacyPasswordHash = u.user_pass;
    }
    return base;
  });

  // SMTP Configuration (strictly scrubbed)
  const smtp = scrubSecrets({
    detectedProvider: optionsMap.wp_mail_smtp
      ? 'wp-mail-smtp'
      : optionsMap['fluentmail-settings']
        ? 'fluent-smtp'
        : optionsMap.postman_options
          ? 'post-smtp'
          : optionsMap.swpsmtp_options
            ? 'easy-wp-smtp'
            : 'wp-default',
    siteAdminEmail: optionsMap.admin_email || null,
    blogName: optionsMap.blogname || null,
    wpMailSmtp: optionsMap.wp_mail_smtp || null,
    fluentSmtp: optionsMap['fluentmail-settings'] || null,
    postSmtp: optionsMap.postman_options || null,
    easyWpSmtp: optionsMap.swpsmtp_options || null
  });

  // Payment Gateways detected in wp_options (scrubbed!)
  const paymentGateways = {};
  for (const [k, v] of Object.entries(optionsMap)) {
    if (/^woocommerce_.*_settings$/.test(k) && v && typeof v === 'object') {
      paymentGateways[k] = scrubSecrets(v);
    }
  }

  const woocommerce = {
    detected: wcProducts.length > 0 || Boolean(optionsMap.woocommerce_version),
    version: optionsMap.woocommerce_version || null,
    currency: optionsMap.woocommerce_currency || 'USD',
    pricesIncludeTax: optionsMap.woocommerce_prices_include_tax === 'yes',
    attributeTaxonomies: tables.woocommerce_attribute_taxonomies || [],
    shippingZones: tables.woocommerce_shipping_zones || [],
    shippingMethods: tables.woocommerce_shipping_zone_methods || [],
    taxRates: tables.woocommerce_tax_rates || [],
    paymentGateways,
    products: wcProducts,
    orphanVariationsCount: wcVariations.filter((v) => !productsById.has(v.parentProductId)).length,
    coupons: wcCoupons,
    ordersSummary: {
      totalOrders: wcOrders.length,
      recentOrders: wcOrders.slice(0, 50)
    }
  };

  const siteOptions = {
    siteUrl: optionsMap.siteurl || null,
    homeUrl: optionsMap.home || null,
    blogName: optionsMap.blogname || null,
    blogDescription: optionsMap.blogdescription || null,
    stylesheet: optionsMap.stylesheet || null,
    template: optionsMap.template || null,
    permalinkStructure: optionsMap.permalink_structure || null,
    showOnFront: optionsMap.show_on_front || 'posts',
    pageOnFront: optionsMap.page_on_front ? Number(optionsMap.page_on_front) : null,
    pageForPosts: optionsMap.page_for_posts ? Number(optionsMap.page_for_posts) : null,
    activePlugins: Array.isArray(optionsMap.active_plugins) ? optionsMap.active_plugins : []
  };

  const redirects = [];
  for (const p of [...pages, ...posts]) {
    if (p.slug) {
      redirects.push({
        from: `/?p=${p.legacyWpId}`,
        to: p.post_type === 'page' ? `/${p.slug}` : `/blog/${p.slug}`,
        status: 301
      });
    }
  }

  const stats = {
    extractedAt: new Date().toISOString(),
    prefix,
    counts: {
      pages: pages.length,
      posts: posts.length,
      cpts: cpts.length,
      media: media.length,
      users: users.length,
      forms: forms.length,
      seoEntries: seo.length,
      menus: (taxonomies.nav_menu || []).length,
      menuItems: navMenuItems.length,
      wcProducts: wcProducts.length,
      wcVariations: wcVariations.length,
      wcCoupons: wcCoupons.length,
      wcOrders: wcOrders.length
    }
  };

  return {
    pages,
    posts,
    cpts,
    taxonomies,
    menus: {
      menus: taxonomies.nav_menu || [],
      items: navMenuItems.sort((a, b) => a.menuOrder - b.menuOrder)
    },
    media: {
      total: media.length,
      items: media
    },
    users,
    forms,
    smtp,
    woocommerce,
    seo,
    redirects,
    siteOptions,
    stats
  };
}

function parseArgs(argv) {
  const args = { prefix: 'wp_', includePasswordHashes: false };
  for (let i = 2; i < argv.length; i += 1) {
    const a = argv[i];
    if (a === '--input' || a === '-i') args.input = argv[++i];
    else if (a === '--out' || a === '-o') args.out = argv[++i];
    else if (a === '--prefix' || a === '-p') args.prefix = argv[++i];
    else if (a === '--include-password-hashes') args.includePasswordHashes = true;
    else if (a === '--help' || a === '-h') args.help = true;
  }
  return args;
}

async function main() {
  const args = parseArgs(process.argv);
  if (args.help || !args.input || !args.out) {
    console.log('Usage: node scripts/wp-sql-extractor.mjs --input <dump.sql|dump.sql.gz> --out <.wpreplica/manifests> [--prefix wp_] [--include-password-hashes]');
    process.exit(args.help ? 0 : 1);
  }

  const rawBuf = fs.readFileSync(args.input);
  const sqlText = args.input.endsWith('.gz')
    ? zlib.gunzipSync(rawBuf).toString('utf8')
    : rawBuf.toString('utf8');

  const extracted = extractWordPressSql(sqlText, {
    prefix: args.prefix,
    includePasswordHashes: args.includePasswordHashes
  });

  fs.mkdirSync(args.out, { recursive: true });
  const fileMap = {
    'pages.json': extracted.pages,
    'posts.json': extracted.posts,
    'cpts.json': extracted.cpts,
    'taxonomies.json': extracted.taxonomies,
    'menus.json': extracted.menus,
    'media-manifest.json': extracted.media,
    'users.json': extracted.users,
    'forms.json': extracted.forms,
    'smtp.json': extracted.smtp,
    'woocommerce.json': extracted.woocommerce,
    'seo.json': extracted.seo,
    'redirects.json': extracted.redirects,
    'site-options.json': extracted.siteOptions,
    'extraction-stats.json': extracted.stats
  };

  for (const [filename, payload] of Object.entries(fileMap)) {
    fs.writeFileSync(path.join(args.out, filename), `${JSON.stringify(payload, null, 2)}\n`, 'utf8');
  }

  console.log(`Extracted WordPress SQL into ${args.out}:`);
  console.log(JSON.stringify(extracted.stats.counts, null, 2));
}

if (import.meta.url === pathToFileURL(process.argv[1] || '').href) {
  main().catch((err) => {
    console.error(`Error: ${err.message}`);
    process.exit(1);
  });
}
