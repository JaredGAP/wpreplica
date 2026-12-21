#!/usr/bin/env node
/**
 * Deterministic WordPress & WooCommerce SQL Dump Extractor (wpreplica-sql).
 *
 * Parses standard MySQL / MariaDB `.sql` or `.sql.gz` dumps (including
 * `INSERT`, `INSERT IGNORE`, `REPLACE INTO`, schema-qualified tables,
 * and dynamic `CREATE TABLE` column lists) into compact, PHP-unserialized,
 * secret-scrubbed JSON manifests under `.wpreplica/manifests/`.
 */

import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import { isMainEntrypoint, requireFlagValue } from './lib/cli-utils.mjs';
import { tryPhpUnserialize } from './lib/php-unserialize.mjs';
import { scrubSecrets, scrubString } from './lib/secret-scrubber.mjs';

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
  termmeta: ['meta_id', 'term_id', 'meta_key', 'meta_value'],
  term_taxonomy: ['term_taxonomy_id', 'term_id', 'taxonomy', 'description', 'parent', 'count'],
  term_relationships: ['object_id', 'term_taxonomy_id', 'term_order'],
  comments: [
    'comment_ID', 'comment_post_ID', 'comment_author', 'comment_author_email',
    'comment_author_url', 'comment_author_IP', 'comment_date', 'comment_date_gmt',
    'comment_content', 'comment_karma', 'comment_approved', 'comment_agent',
    'comment_type', 'comment_parent', 'user_id'
  ],
  commentmeta: ['meta_id', 'comment_id', 'meta_key', 'meta_value'],
  options: ['option_id', 'option_name', 'option_value', 'autoload'],
  woocommerce_attribute_taxonomies: [
    'attribute_id', 'attribute_name', 'attribute_label', 'attribute_type', 'attribute_orderby', 'attribute_public'
  ],
  woocommerce_shipping_zones: ['zone_id', 'zone_name', 'zone_order'],
  woocommerce_shipping_zone_methods: ['zone_id', 'instance_id', 'method_id', 'method_order', 'is_enabled'],
  woocommerce_tax_rates: [
    'tax_rate_id', 'tax_rate_country', 'tax_rate_state', 'tax_rate', 'tax_rate_name',
    'tax_rate_priority', 'tax_rate_compound', 'tax_rate_shipping', 'tax_rate_order', 'tax_rate_class'
  ],
  woocommerce_order_items: ['order_item_id', 'order_item_name', 'order_item_type', 'order_id'],
  woocommerce_order_itemmeta: ['meta_id', 'order_item_id', 'meta_key', 'meta_value'],
  wc_orders: [
    'id', 'status', 'currency', 'type', 'tax_amount', 'total_amount', 'customer_id',
    'billing_email', 'date_created_gmt', 'date_updated_gmt', 'parent_order_id',
    'payment_method', 'payment_method_title', 'transaction_id', 'ip_address',
    'user_agent', 'customer_note'
  ],
  wc_orders_meta: ['id', 'order_id', 'meta_key', 'meta_value'],
  wc_order_addresses: [
    'id', 'order_id', 'address_type', 'first_name', 'last_name', 'company',
    'address_1', 'address_2', 'city', 'state', 'postcode', 'country', 'email', 'phone'
  ],
  gf_form: ['id', 'title', 'date_created', 'date_updated', 'is_active', 'is_trash'],
  gf_form_meta: ['form_id', 'display_meta', 'entries_grid_meta', 'confirmations', 'notifications'],
  fluentform_forms: ['id', 'title', 'status', 'appearance_settings', 'form_fields', 'has_payment', 'type', 'conditions', 'created_by', 'created_at', 'updated_at'],
  nf3_forms: ['id', 'title', 'key', 'created_at', 'updated_at'],
  nf3_fields: ['id', 'label', 'key', 'type', 'parent_id', 'created_at', 'updated_at'],
  frm_forms: ['id', 'form_key', 'name', 'description', 'parent_form_id', 'logged_in', 'editable', 'is_template', 'default_template', 'status', 'options', 'created_at'],
  redirection_items: [
    'id', 'url', 'match_url', 'match_data', 'regex', 'position', 'last_count',
    'last_access', 'group_id', 'status', 'action_type', 'action_code', 'action_data',
    'match_type', 'title'
  ],
  icl_translations: [
    'translation_id', 'element_type', 'element_id', 'trid', 'language_code', 'source_language_code'
  ],
  rank_math_redirections: ['id', 'sources', 'url_to', 'header_code', 'status'],
  aioseo_posts: [
    'id', 'post_id', 'title', 'description', 'keywords', 'keyphrases', 'page_analysis',
    'primary_term', 'canonical_url', 'og_title', 'og_description', 'og_object_type',
    'og_image_type', 'og_image_url', 'og_image_width', 'og_image_height',
    'og_image_custom_url', 'og_image_custom_fields', 'og_video', 'og_custom_url',
    'og_article_section', 'og_article_tags', 'twitter_use_og', 'twitter_card',
    'twitter_image_type', 'twitter_image_url', 'twitter_image_custom_url',
    'twitter_image_custom_fields', 'twitter_title', 'twitter_description',
    'seo_score', 'schema', 'schema_type', 'schema_type_options'
  ],
  revslider_sliders: ['id', 'title', 'alias', 'params', 'settings', 'type'],
  revslider_slides: ['id', 'slider_id', 'slide_order', 'params', 'layers', 'settings'],
  revslider_css: ['id', 'handle', 'settings', 'hover', 'advanced', 'params'],
  snippets: [
    'id', 'name', 'description', 'code', 'tags', 'scope', 'priority',
    'active', 'modified', 'revision', 'cloud_id'
  ],
  cky_banners: [
    'banner_id', 'name', 'slug', 'status', 'settings', 'contents',
    'banner_default', 'properties', 'date_created', 'date_modified'
  ],
  cky_cookie_categories: [
    'category_id', 'name', 'slug', 'description', 'prior_consent',
    'visibility', 'sell_personal_data', 'meta', 'date_created', 'date_modified'
  ]
};

const INTERNAL_POST_TYPES = new Set([
  'revision', 'attachment', 'page', 'post', 'nav_menu_item',
  'wpcf7_contact_form', 'wpforms', 'product', 'product_variation',
  'shop_coupon', 'shop_order', 'shop_order_placehold', 'shop_order_refund',
  'acf-field', 'acf-field-group', 'acf-post-type', 'acf-taxonomy',
  'custom_css', 'customize_changeset', 'wp_global_styles', 'wp_navigation',
  'wp_template', 'wp_template_part', 'wp_block', 'oembed_cache',
  'user_request', 'scheduled-action', 'elementor_library', 'e-landing-page',
  'elementskit_template', 'et_header_layout', 'et_footer_layout', 'et_body_layout',
  'mfn_template', 'flamingo_contact', 'flamingo_inbound', 'flamingo_outbound'
]);

const BUILDER_TEMPLATE_POST_TYPES = new Set([
  'elementskit_template', 'elementor_library', 'et_header_layout', 'et_footer_layout', 'et_body_layout', 'mfn_template'
]);

const THUMBNAIL_URL_REGEX = /wp-content\/uploads\/([^\s"'()<>]+?-\d{2,4}x\d{2,4}(?:@2x)?\.(?:jpe?g|png|webp|gif|avif))/gi;
const CSS_URL_REGEX = /url\(\s*['"]?([^'")\s]+)['"]?\s*\)/gi;
const UPLOAD_ASSET_REGEX = /wp-content\/uploads\/([^\s"'()<>?#]+)/i;
const THEME_ASSET_REGEX = /wp-content\/themes\/([^\s"'()<>?#]+)/i;

/**
 * Helper to read a single scalar safely even when WordPress stored duplicate postmeta rows.
 */
function firstScalar(value) {
  if (Array.isArray(value)) return value.length > 0 ? value[0] : null;
  return value;
}

function parseOptionalNumber(val) {
  const s = firstScalar(val);
  if (s === null || s === undefined || s === '') return null;
  const n = Number(s);
  return Number.isFinite(n) ? n : null;
}

function parseJsonOrPhp(val) {
  if (val === null || val === undefined) return null;
  if (typeof val !== 'string') return val;
  const trimmed = val.trim();
  if (!trimmed) return null;
  if (trimmed.startsWith('{') || trimmed.startsWith('[')) {
    try {
      return JSON.parse(trimmed);
    } catch {
      /* fall through to PHP unserialize */
    }
  }
  return tryPhpUnserialize(trimmed);
}

function scrubSnippetCode(code) {
  if (typeof code !== 'string') return '';
  return scrubString(code)
    .replace(
      /(define\s*\(\s*['"][A-Z0-9_]*(?:PASS(?:WORD)?|SECRET|KEY|TOKEN)[A-Z0-9_]*['"]\s*,\s*)(['"])(?:\\.|(?!\2)[^\\])*\2/gi,
      '$1$2[REDACTED]$2'
    )
    .replace(
      /(['"](?:password|passwd|pwd|secret|api_?key|access_?key|private_?key|token)['"]\s*=>\s*)(['"])(?:\\.|(?!\2)[^\\])*\2/gi,
      '$1$2[REDACTED]$2'
    );
}

/**
 * Splits a SQL dump cleanly into top-level statements while respecting quotes
 * and `--`, `#`, and `/* ... *\/` comments so keywords inside strings/comments
 * never desynchronize parsing.
 */
function* iterateSqlStatements(sqlText) {
  const len = sqlText.length;
  let i = 0;
  let start = 0;
  let inSingle = false;
  let inDouble = false;
  let inBacktick = false;

  while (i < len) {
    const ch = sqlText[i];
    const next = sqlText[i + 1];

    if (inSingle) {
      if (ch === '\\') { i += 2; continue; }
      if (ch === "'" && next === "'") { i += 2; continue; }
      if (ch === "'") inSingle = false;
      i += 1;
      continue;
    }
    if (inDouble) {
      if (ch === '\\') { i += 2; continue; }
      if (ch === '"' && next === '"') { i += 2; continue; }
      if (ch === '"') inDouble = false;
      i += 1;
      continue;
    }
    if (inBacktick) {
      if (ch === '`') inBacktick = false;
      i += 1;
      continue;
    }

    // Comments outside quotes (supports `--` with or without trailing space, `#`, and `/* ... */`)
    if (ch === '/' && next === '*') {
      // Handle conditional `/*! ... */` containing quoted strings safely
      let j = i + 2;
      let q = null;
      while (j < len) {
        if (q) {
          if (sqlText[j] === '\\') { j += 2; continue; }
          if (sqlText[j] === q) q = null;
          j += 1;
          continue;
        }
        if (sqlText[j] === "'" || sqlText[j] === '"') { q = sqlText[j]; j += 1; continue; }
        if (sqlText[j] === '*' && sqlText[j + 1] === '/') { j += 2; break; }
        j += 1;
      }
      i = j;
      continue;
    }
    if ((ch === '-' && next === '-') || ch === '#') {
      const nl = sqlText.indexOf('\n', i);
      i = nl === -1 ? len : nl + 1;
      continue;
    }

    if (ch === "'") { inSingle = true; i += 1; continue; }
    if (ch === '"') { inDouble = true; i += 1; continue; }
    if (ch === '`') { inBacktick = true; i += 1; continue; }

    if (ch === ';') {
      const stmt = sqlText.slice(start, i + 1).trim();
      if (stmt.length > 0) yield stmt;
      i += 1;
      start = i;
      continue;
    }

    i += 1;
  }

  // Yield final trailing statement even if missing trailing semicolon
  const tail = sqlText.slice(start).trim();
  if (tail.length > 0) yield tail;
}

function stripLeadingSqlComments(stmt) {
  let s = stmt.trim();
  while (s.length > 0) {
    if (s.startsWith('/*')) {
      const end = s.indexOf('*/', 2);
      if (end === -1) return '';
      s = s.slice(end + 2).trim();
    } else if (s.startsWith('--') || s.startsWith('#')) {
      const nl = s.indexOf('\n');
      if (nl === -1) return '';
      s = s.slice(nl + 1).trim();
    } else {
      break;
    }
  }
  return s;
}

function splitTopLevelCommas(body) {
  const items = [];
  let cur = '';
  let depth = 0;
  let quote = null;
  for (let i = 0; i < body.length; i += 1) {
    const ch = body[i];
    if (quote) {
      cur += ch;
      if (ch === '\\' && i + 1 < body.length) { cur += body[i + 1]; i += 1; }
      else if (ch === quote) quote = null;
      continue;
    }
    if (ch === "'" || ch === '"' || ch === '`') { quote = ch; cur += ch; }
    else if (ch === '(') { depth += 1; cur += ch; }
    else if (ch === ')') {
      if (depth === 0) break; // end of CREATE TABLE (...)
      depth -= 1;
      cur += ch;
    } else if (ch === ',' && depth === 0) {
      items.push(cur.trim());
      cur = '';
    } else {
      cur += ch;
    }
  }
  if (cur.trim()) items.push(cur.trim());
  return items;
}

function parseCreateTableColumns(stmt) {
  const clean = stripLeadingSqlComments(stmt);
  const m = clean.match(/^CREATE\s+TABLE\s+(?:IF\s+NOT\s+EXISTS\s+)?(?:`?([A-Za-z0-9_-]+)`?\.)?`?([A-Za-z0-9_-]+)`?\s*\(/i);
  if (!m) return null;
  const table = m[2];
  const body = clean.slice(m[0].length);
  const cols = [];
  for (const rawItem of splitTopLevelCommas(body)) {
    const item = stripLeadingSqlComments(rawItem);
    if (!item) continue;
    if (/^(PRIMARY|UNIQUE|KEY|INDEX|CONSTRAINT|FULLTEXT|SPATIAL|FOREIGN|CHECK)\b/i.test(item)) continue;
    const colMatch = item.match(/^`?([A-Za-z0-9_]+)`?\s+/);
    if (colMatch) cols.push(colMatch[1]);
  }
  return cols.length > 0 ? { table, columns: cols } : null;
}

/**
 * Character-level SQL VALUES tuple parser supporting single-quoted MySQL strings,
 * charset prefixes (`_utf8mb4'...'`, `_binary'...'`), hex literals (`X'...'`),
 * backslash escapes (`\n`, `\r`, `\t`, `\0`, `\b`, `\Z`, `\'`), NULL, numbers,
 * scientific floats, and stopping cleanly before `ON DUPLICATE KEY UPDATE`.
 */
export function parseInsertValues(valuesBlock) {
  const rows = [];
  let i = 0;
  const len = valuesBlock.length;

  while (i < len) {
    while (i < len) {
      if (/\s/.test(valuesBlock[i]) || valuesBlock[i] === ',') { i += 1; continue; }
      if (valuesBlock[i] === '/' && valuesBlock[i + 1] === '*') {
        const end = valuesBlock.indexOf('*/', i + 2);
        i = end === -1 ? len : end + 2;
        continue;
      }
      if ((valuesBlock[i] === '-' && valuesBlock[i + 1] === '-') || valuesBlock[i] === '#') {
        const nl = valuesBlock.indexOf('\n', i);
        i = nl === -1 ? len : nl + 1;
        continue;
      }
      break;
    }
    if (i >= len) break;
    // Stop before trailing ON DUPLICATE KEY UPDATE (handles arbitrary whitespace/newlines)
    if (/^ON\s+DUPLICATE\s+KEY\s+UPDATE\b/i.test(valuesBlock.slice(i, i + 40))) break;
    if (valuesBlock[i] !== '(') {
      i += 1;
      continue;
    }
    i += 1; // skip '('

    const row = [];
    while (i < len) {
      while (i < len && /\s/.test(valuesBlock[i])) i += 1;
      if (valuesBlock[i] === ')') {
        i += 1;
        break;
      }

      // Bounded slice (O(1)) for optional charset / binary / hex / bit introducers
      let isHex = false;
      let isBit = false;
      const ahead = valuesBlock.slice(i, i + 32);
      if (valuesBlock[i] === '_' || valuesBlock[i] === 'N' || valuesBlock[i] === 'n') {
        const intro = ahead.match(/^(?:_[A-Za-z0-9_]+|[Nn])\s*(?=')/);
        if (intro) i += intro[0].length;
      } else if ((valuesBlock[i] === 'X' || valuesBlock[i] === 'x') && valuesBlock[i + 1] === "'") {
        isHex = true;
        i += 1;
      } else if ((valuesBlock[i] === 'b' || valuesBlock[i] === 'B') && valuesBlock[i + 1] === "'") {
        isBit = true;
        i += 1;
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
            else if (next === 'b') str += '\b';
            else if (next === 'Z') str += '\u001a';
            else if (next === '%' || next === '_') str += `\\${next}`;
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
        if (isHex) row.push(Buffer.from(str, 'hex').toString('utf8'));
        else if (isBit) row.push(Number.parseInt(str, 2));
        else row.push(str);
      } else {
        let token = '';
        let parenDepth = 0;
        let inQ = false;
        while (i < len) {
          const c = valuesBlock[i];
          if (inQ) {
            token += c;
            if (c === '\\' && i + 1 < len) { token += valuesBlock[i + 1]; i += 2; continue; }
            if (c === "'") inQ = false;
            i += 1;
            continue;
          }
          if (c === "'") { inQ = true; token += c; i += 1; continue; }
          if (c === '(') { parenDepth += 1; token += c; i += 1; continue; }
          if (c === ')') {
            if (parenDepth === 0) break;
            parenDepth -= 1;
            token += c;
            i += 1;
            continue;
          }
          if (c === ',' && parenDepth === 0) break;
          token += c;
          i += 1;
        }
        const trimmed = token.trim();
        if (/^NULL$/i.test(trimmed)) row.push(null);
        else if (/^0x[0-9a-fA-F]+$/.test(trimmed) && trimmed.length % 2 === 0) {
          row.push(Buffer.from(trimmed.slice(2), 'hex').toString('utf8'));
        } else if (/^-?\d+$/.test(trimmed)) {
          const n = Number(trimmed);
          row.push(Number.isSafeInteger(n) ? n : trimmed);
        } else if (/^-?(?:\d+\.\d*|\.\d+)(?:[eE][+-]?\d+)?$/.test(trimmed) || /^-?\d+[eE][+-]?\d+$/.test(trimmed)) {
          row.push(Number.parseFloat(trimmed));
        } else {
          row.push(trimmed);
        }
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

function parseInsertStatement(stmt) {
  const clean = stripLeadingSqlComments(stmt);
  const headerMatch = clean.match(
    /^(?:INSERT(?:\s+\/\*[\s\S]*?\*\/)?(?:\s+LOW_PRIORITY|\s+DELAYED|\s+HIGH_PRIORITY)?(?:\s+IGNORE)?\s+INTO|REPLACE(?:\s+\/\*[\s\S]*?\*\/)?(?:\s+LOW_PRIORITY|\s+DELAYED)?\s+INTO)\s+(?:`?([A-Za-z0-9_-]+)`?\.)?`?([A-Za-z0-9_-]+)`?\s*(?:\(([^)]+)\))?\s*VALUES\s*/i
  );
  if (!headerMatch) return null;
  const table = headerMatch[2];
  const columns = headerMatch[3]
    ? headerMatch[3].split(',').map((c) => c.trim().replace(/^`|`$/g, ''))
    : null;
  const valuesPart = clean.slice(headerMatch[0].length, clean.endsWith(';') ? -1 : undefined);
  const tuples = parseInsertValues(valuesPart);
  return { table, columns, tuples };
}

function detectPasswordAlgo(hash) {
  if (!hash || typeof hash !== 'string') return 'unknown';
  if (/^\$[PH]\$/.test(hash)) return 'wp_phpass';
  if (/^\$wp\$2[aby]\$/.test(hash)) return 'wp_bcrypt';
  if (/^\$2[aby]\$/.test(hash)) return 'bcrypt';
  if (/^\$argon2/.test(hash)) return 'argon2id';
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

function parseElementorTree(rawVal) {
  const val = firstScalar(rawVal);
  if (!val) return null;
  if (Array.isArray(val) || typeof val === 'object') return val;
  if (typeof val === 'string') {
    try {
      return JSON.parse(val);
    } catch {
      return null;
    }
  }
  return null;
}

function extractElementorForms(node, acc = []) {
  if (!node) return acc;
  if (Array.isArray(node)) {
    for (const item of node) extractElementorForms(item, acc);
    return acc;
  }
  if (typeof node === 'object') {
    if (node.widgetType === 'form' && node.settings) {
      acc.push(scrubSecrets({
        source: 'elementor-pro',
        id: node.id || null,
        name: node.settings.form_name || 'Elementor Form',
        fields: node.settings.form_fields || [],
        emailTo: node.settings.email_to || null,
        emailSubject: node.settings.email_subject || null,
        submitActions: node.settings.submit_actions || []
      }));
    }
    if (Array.isArray(node.elements)) extractElementorForms(node.elements, acc);
  }
  return acc;
}

function extractCustomFields(meta) {
  const custom = {};
  for (const [k, v] of Object.entries(meta)) {
    if (k.startsWith('_')) continue; // skip WP/Woo/Elementor private keys
    custom[k] = v;
  }
  return Object.keys(custom).length > 0 ? scrubSecrets(custom) : null;
}

function collectThumbnailRefs(text, refSet) {
  if (typeof text !== 'string' || !text.includes('wp-content/uploads/')) return;
  THUMBNAIL_URL_REGEX.lastIndex = 0;
  let m;
  while ((m = THUMBNAIL_URL_REGEX.exec(text)) !== null) {
    refSet.add(m[1].replace(/\\/g, '/').replace(/^\/+/, ''));
  }
}

function collectCssUrlsFromText(cssText, sourceLabel, cssAssetMap, refSet) {
  if (typeof cssText !== 'string' || !cssText.includes('url(')) return;
  CSS_URL_REGEX.lastIndex = 0;
  let m;
  while ((m = CSS_URL_REGEX.exec(cssText)) !== null) {
    const rawUrl = m[1].trim();
    if (!rawUrl || rawUrl.startsWith('data:') || rawUrl.startsWith('#')) continue;
    collectThumbnailRefs(rawUrl, refSet);
    const upMatch = rawUrl.match(UPLOAD_ASSET_REGEX);
    const thMatch = rawUrl.match(THEME_ASSET_REGEX);
    const key = upMatch
      ? `wp-content/uploads/${upMatch[1].replace(/\\/g, '/').replace(/^\/+/, '')}`
      : (thMatch ? `wp-content/themes/${thMatch[1].replace(/\\/g, '/').replace(/^\/+/, '')}` : rawUrl);
    if (!cssAssetMap.has(key)) {
      cssAssetMap.set(key, {
        assetPath: key,
        uploadRelativePath: upMatch ? upMatch[1].replace(/\\/g, '/').replace(/^\/+/, '') : null,
        sourceCss: sourceLabel
      });
    }
  }
}

/**
 * Recursively scans Elementor (`uploads/elementor/css/post-*.css`), Yellow Pencil,
 * and active theme CSS directories for `background-image: url(...)` / `@font-face`
 * asset references so no builder-only asset is missed by `media-manifest.json`.
 */
export function scanCssDirectoriesForAssets(cssDirs = []) {
  const cssAssetMap = new Map();
  const referencedThumbnails = new Set();

  function walk(dir, rootDir) {
    if (!fs.existsSync(dir)) return;
    const entries = fs.readdirSync(dir, { withFileTypes: true });
    for (const entry of entries) {
      if (entry.name.startsWith('.') || entry.name === 'node_modules') continue;
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        walk(full, rootDir);
      } else if (entry.isFile() && /\.css$/i.test(entry.name)) {
        try {
          const css = fs.readFileSync(full, 'utf8');
          const relLabel = path.relative(rootDir, full).replace(/\\/g, '/') || entry.name;
          collectCssUrlsFromText(css, relLabel, cssAssetMap, referencedThumbnails);
        } catch { /* ignore unreadable css */ }
      }
    }
  }

  for (const dir of cssDirs || []) {
    if (!dir || !fs.existsSync(dir)) continue;
    const stat = fs.statSync(dir);
    if (stat.isFile() && /\.css$/i.test(dir)) {
      const css = fs.readFileSync(dir, 'utf8');
      collectCssUrlsFromText(css, path.basename(dir), cssAssetMap, referencedThumbnails);
    } else if (stat.isDirectory()) {
      walk(dir, dir);
    }
  }

  return {
    cssReferencedAssets: [...cssAssetMap.values()].sort((a, b) => a.assetPath.localeCompare(b.assetPath)),
    referencedThumbnails: [...referencedThumbnails].sort()
  };
}

/**
 * Resolves a WordPress post permalink using `wp_options.permalink_structure`
 * (e.g. `/%postname%/`, `/blog/%postname%/`, `/%year%/%monthnum%/%postname%/`,
 * `/%category%/%postname%/`) and optional i18n language prefix.
 */
export function resolvePostPermalink(post, permalinkStructure, langPrefix = '') {
  const cleanSlug = String(post.slug || '').replace(/^\/+|\/+$/g, '');
  if (!cleanSlug) return null;

  const prefixClean = langPrefix ? `/${String(langPrefix).replace(/^\/+|\/+$/g, '')}` : '';
  const rawStruct = typeof permalinkStructure === 'string' ? permalinkStructure.trim() : '';

  if (!rawStruct) {
    return `${prefixClean}/blog/${cleanSlug}`;
  }

  const dateStr = String(post.publishedAt || '1970-01-01');
  const dm = dateStr.match(/^(\d{4})-(\d{2})-(\d{2})/);
  const year = dm ? dm[1] : '1970';
  const monthnum = dm ? dm[2] : '01';
  const day = dm ? dm[3] : '01';
  const firstCat = (post.terms || []).find((t) => t.taxonomy === 'category')?.slug || 'uncategorized';

  let resolved = rawStruct
    .replace(/%postname%/g, cleanSlug)
    .replace(/%post_id%/g, String(post.legacyWpId ?? ''))
    .replace(/%year%/g, year)
    .replace(/%monthnum%/g, monthnum)
    .replace(/%day%/g, day)
    .replace(/%category%/g, firstCat)
    .replace(/%author%/g, String(post.authorId ?? 'author'))
    .replace(/\/+/g, '/');

  if (!resolved.startsWith('/')) resolved = `/${resolved}`;
  resolved = resolved.replace(/\/+$/, '') || '/';
  return `${prefixClean}${resolved}`.replace(/\/+/g, '/');
}

export function extractWordPressSql(sqlText, { prefix = 'wp_', includePasswordHashes = false, cssDirs = [] } = {}) {
  const tables = Object.create(null);
  const dynamicColumns = Object.create(null);
  const observedTables = new Set();

  for (const stmt of iterateSqlStatements(sqlText)) {
    const created = parseCreateTableColumns(stmt);
    if (created) {
      dynamicColumns[created.table] = created.columns;
      observedTables.add(created.table);
      continue;
    }

    const parsed = parseInsertStatement(stmt);
    if (!parsed) continue;
    observedTables.add(parsed.table);
    if (!parsed.table.startsWith(prefix)) continue;

    const shortName = parsed.table.slice(prefix.length);
    const cols = parsed.columns || dynamicColumns[parsed.table] || DEFAULT_TABLE_COLUMNS[shortName];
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

  const warnings = [];
  if (Object.keys(tables).length === 0 && observedTables.size > 0) {
    const guesses = [...observedTables]
      .filter((t) => /_(posts|options|users)$/.test(t))
      .map((t) => t.replace(/(posts|options|users)$/, ''));
    const uniqueGuesses = [...new Set(guesses)];
    warnings.push(
      `No tables matched --prefix "${prefix}". Observed tables in dump: ${[...observedTables].slice(0, 8).join(', ')}` +
      (uniqueGuesses.length > 0 ? `. Did you mean --prefix "${uniqueGuesses[0]}"?` : '')
    );
  }

  // Group postmeta by post_id
  const postMetaByPost = new Map();
  for (const row of tables.postmeta || []) {
    if (!postMetaByPost.has(row.post_id)) postMetaByPost.set(row.post_id, {});
    const map = postMetaByPost.get(row.post_id);
    const parsedVal = tryPhpUnserialize(row.meta_value);
    if (Object.hasOwn(map, row.meta_key)) {
      map[row.meta_key] = Array.isArray(map[row.meta_key])
        ? [...map[row.meta_key], parsedVal]
        : [map[row.meta_key], parsedVal];
    } else {
      map[row.meta_key] = parsedVal;
    }
  }

  // Group termmeta by term_id (WooCommerce category thumbnails & ACF term fields)
  const termMetaByTerm = new Map();
  for (const row of tables.termmeta || []) {
    if (!termMetaByTerm.has(row.term_id)) termMetaByTerm.set(row.term_id, {});
    termMetaByTerm.get(row.term_id)[row.meta_key] = tryPhpUnserialize(row.meta_value);
  }

  // Group usermeta by user_id
  const userMetaByUser = new Map();
  for (const row of tables.usermeta || []) {
    if (!userMetaByUser.has(row.user_id)) userMetaByUser.set(row.user_id, {});
    userMetaByUser.get(row.user_id)[row.meta_key] = tryPhpUnserialize(row.meta_value);
  }

  // Group commentmeta by comment_id (WooCommerce product review ratings)
  const commentMetaById = new Map();
  for (const row of tables.commentmeta || []) {
    if (!commentMetaById.has(row.comment_id)) commentMetaById.set(row.comment_id, {});
    commentMetaById.get(row.comment_id)[row.meta_key] = tryPhpUnserialize(row.meta_value);
  }

  // Options map (null-prototype to avoid Object.prototype collisions)
  const optionsMap = Object.create(null);
  for (const row of tables.options || []) {
    optionsMap[row.option_name] = tryPhpUnserialize(row.option_value);
  }

  // Taxonomies (with termmeta e.g. thumbnail_id)
  const termsById = new Map((tables.terms || []).map((t) => [t.term_id, t]));
  const taxByTtid = new Map();
  const taxonomies = Object.create(null);
  for (const tt of tables.term_taxonomy || []) {
    const term = termsById.get(tt.term_id);
    if (!term) continue;
    const tmeta = termMetaByTerm.get(tt.term_id) || {};
    const entry = {
      termId: tt.term_id,
      termTaxonomyId: tt.term_taxonomy_id,
      taxonomy: tt.taxonomy,
      name: term.name,
      slug: term.slug,
      description: tt.description,
      parentTermId: tt.parent,
      count: tt.count,
      thumbnailId: parseOptionalNumber(tmeta.thumbnail_id)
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

  // Order items grouped by order_id (legacy + HPOS)
  const orderItemMetaById = new Map();
  for (const row of tables.woocommerce_order_itemmeta || []) {
    if (!orderItemMetaById.has(row.order_item_id)) orderItemMetaById.set(row.order_item_id, {});
    orderItemMetaById.get(row.order_item_id)[row.meta_key] = tryPhpUnserialize(row.meta_value);
  }
  const orderItemsByOrder = new Map();
  for (const item of tables.woocommerce_order_items || []) {
    if (!orderItemsByOrder.has(item.order_id)) orderItemsByOrder.set(item.order_id, []);
    orderItemsByOrder.get(item.order_id).push({
      itemId: item.order_item_id,
      name: item.order_item_name,
      type: item.order_item_type,
      meta: scrubSecrets(orderItemMetaById.get(item.order_item_id) || {})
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
  const builderTemplates = [];
  const referencedThumbnails = new Set();
  const cssAssetMap = new Map();

  // Index All in One SEO v4+ rows by post_id (optional table)
  const aioseoByPostId = new Map();
  for (const row of tables.aioseo_posts || []) {
    const pid = parseOptionalNumber(row.post_id);
    if (pid !== null) aioseoByPostId.set(pid, row);
  }
  const seenSeoPostIds = new Set();

  // Scan external builder / theme CSS directories if provided (`--css-dir`)
  if (Array.isArray(cssDirs) && cssDirs.length > 0) {
    const scanned = scanCssDirectoriesForAssets(cssDirs);
    for (const t of scanned.referencedThumbnails) referencedThumbnails.add(t);
    for (const a of scanned.cssReferencedAssets) cssAssetMap.set(a.assetPath, a);
  }

  for (const p of tables.posts || []) {
    const meta = postMetaByPost.get(p.ID) || {};
    const assignedTerms = termsByObject.get(p.ID) || [];
    if (p.post_type === 'revision' || p.post_status === 'auto-draft' || p.post_status === 'trash') {
      continue;
    }

    // Track thumbnail & CSS background-image URL references across content, Elementor, WPBakery, Yellow Pencil & custom CSS
    collectThumbnailRefs(p.post_content, referencedThumbnails);
    const elRaw = firstScalar(meta._elementor_data);
    if (typeof elRaw === 'string') collectThumbnailRefs(elRaw, referencedThumbnails);
    const wpbCss = firstScalar(meta._wpb_shortcodes_custom_css);
    if (typeof wpbCss === 'string') collectCssUrlsFromText(wpbCss, `post:${p.ID}:wpb_css`, cssAssetMap, referencedThumbnails);
    const ypCss = firstScalar(meta._wt_css) || firstScalar(meta._yp_page_css);
    if (typeof ypCss === 'string') collectCssUrlsFromText(ypCss, `post:${p.ID}:yellow_pencil`, cssAssetMap, referencedThumbnails);
    if (p.post_type === 'custom_css' && typeof p.post_content === 'string') {
      collectCssUrlsFromText(p.post_content, `custom_css:${p.post_name || p.ID}`, cssAssetMap, referencedThumbnails);
    }
    const elTree = parseElementorTree(meta._elementor_data);
    if (elTree) {
      collectThumbnailRefs(JSON.stringify(elTree), referencedThumbnails);
      for (const f of extractElementorForms(elTree)) {
        forms.push({ ...f, status: p.post_status, pageId: p.ID, pageSlug: p.post_name });
      }
    }

    // Collect Yoast / RankMath / All in One SEO v4+ metadata
    const aio = aioseoByPostId.get(Number(p.ID)) || null;
    const aioSchema = aio
      ? (parseJsonOrPhp(aio.schema) || (aio.schema_type ? { type: aio.schema_type, options: parseJsonOrPhp(aio.schema_type_options) } : null))
      : null;
    const seoEntry = {
      legacyWpId: p.ID,
      postType: p.post_type,
      status: p.post_status,
      slug: p.post_name,
      title: firstScalar(meta._yoast_wpseo_title) || firstScalar(meta.rank_math_title) || aio?.title || null,
      description: firstScalar(meta._yoast_wpseo_metadesc) || firstScalar(meta.rank_math_description) || aio?.description || null,
      canonical: firstScalar(meta._yoast_wpseo_canonical) || firstScalar(meta.rank_math_canonical_url) || aio?.canonical_url || null,
      ogTitle: firstScalar(meta['_yoast_wpseo_opengraph-title']) || firstScalar(meta.rank_math_facebook_title) || aio?.og_title || null,
      ogDescription: firstScalar(meta['_yoast_wpseo_opengraph-description']) || firstScalar(meta.rank_math_facebook_description) || aio?.og_description || null,
      ogImage: firstScalar(meta['_yoast_wpseo_opengraph-image']) || firstScalar(meta.rank_math_facebook_image) || aio?.og_image_custom_url || aio?.og_image_url || null,
      ...(aio?.og_object_type ? { ogObjectType: aio.og_object_type } : {}),
      ...(aioSchema ? { schema: aioSchema } : {})
    };
    if ([
      seoEntry.title, seoEntry.description, seoEntry.canonical,
      seoEntry.ogTitle, seoEntry.ogDescription, seoEntry.ogImage,
      seoEntry.schema
    ].some(Boolean)) {
      seo.push(seoEntry);
      seenSeoPostIds.add(Number(p.ID));
    }

    if (p.post_type === 'attachment') {
      media.push({
        legacyWpId: p.ID,
        title: p.post_title,
        caption: p.post_excerpt,
        description: p.post_content,
        mimeType: p.post_mime_type,
        guid: p.guid,
        attachedFile: firstScalar(meta._wp_attached_file) || null,
        altText: firstScalar(meta._wp_attachment_image_alt) || '',
        metadata: firstScalar(meta._wp_attachment_metadata) || null
      });
    } else if (p.post_type === 'page') {
      const pageTemplate = firstScalar(meta._wp_page_template) || 'default';
      pages.push(scrubSecrets({
        legacyWpId: p.ID,
        title: p.post_title,
        slug: p.post_name,
        status: p.post_status,
        passwordProtected: Boolean(p.post_password),
        parentId: p.post_parent,
        menuOrder: p.menu_order,
        builder: detectPageBuilder(p.post_content, meta),
        featuredImageId: parseOptionalNumber(meta._thumbnail_id),
        template: pageTemplate,
        usesCustomPhpTemplate: pageTemplate !== 'default' && !/^(elementor_header_footer|elementor_canvas)$/i.test(pageTemplate),
        hasEmptyPostContent: !String(p.post_content || '').trim() && !elTree,
        content: p.post_content,
        elementorData: elTree || undefined,
        bricksData: meta._bricks_page_content_2 || undefined,
        wpbakeryCustomCss: firstScalar(meta._wpb_shortcodes_custom_css) || undefined,
        customFields: extractCustomFields(meta) || undefined,
        publishedAt: p.post_date_gmt,
        modifiedAt: p.post_modified_gmt
      }));
    } else if (BUILDER_TEMPLATE_POST_TYPES.has(p.post_type)) {
      builderTemplates.push(scrubSecrets({
        legacyWpId: p.ID,
        postType: p.post_type,
        title: p.post_title,
        slug: p.post_name,
        status: p.post_status,
        templateType: firstScalar(meta.elementskit_template_type) || firstScalar(meta._elementor_template_type) || p.post_type,
        condition: firstScalar(meta.elementskit_template_condition_a) || firstScalar(meta._elementor_conditions) || null,
        hasElementorData: Boolean(elTree)
      }));
    } else if (p.post_type === 'post') {
      posts.push(scrubSecrets({
        legacyWpId: p.ID,
        title: p.post_title,
        slug: p.post_name,
        status: p.post_status,
        passwordProtected: Boolean(p.post_password),
        authorId: p.post_author,
        excerpt: p.post_excerpt,
        content: p.post_content,
        builder: detectPageBuilder(p.post_content, meta),
        featuredImageId: parseOptionalNumber(meta._thumbnail_id),
        terms: assignedTerms,
        customFields: extractCustomFields(meta) || undefined,
        publishedAt: p.post_date_gmt,
        modifiedAt: p.post_modified_gmt
      }));
    } else if (p.post_type === 'wpcf7_contact_form') {
      forms.push(scrubSecrets({
        source: 'contact-form-7',
        legacyWpId: p.ID,
        status: p.post_status,
        title: p.post_title,
        slug: p.post_name,
        template: firstScalar(meta._form) || '',
        mail: firstScalar(meta._mail) || {},
        mail2: firstScalar(meta._mail_2) || {},
        messages: firstScalar(meta._messages) || {}
      }));
    } else if (p.post_type === 'wpforms') {
      let wpformsData = {};
      try {
        wpformsData = JSON.parse(p.post_content || '{}');
      } catch {
        wpformsData = { raw: p.post_content };
      }
      forms.push(scrubSecrets({
        source: 'wpforms',
        legacyWpId: p.ID,
        status: p.post_status,
        title: p.post_title,
        config: wpformsData
      }));
    } else if (p.post_type === 'product') {
      const productTypeTerm = assignedTerms.find((t) => t.taxonomy === 'product_type');
      const galleryRaw = firstScalar(meta._product_image_gallery);
      wcProducts.push(scrubSecrets({
        legacyWpId: p.ID,
        title: p.post_title,
        slug: p.post_name,
        status: p.post_status,
        productType: productTypeTerm ? productTypeTerm.slug : 'simple',
        shortDescription: p.post_excerpt,
        description: p.post_content,
        sku: firstScalar(meta._sku) || null,
        regularPrice: firstScalar(meta._regular_price) ?? null,
        salePrice: firstScalar(meta._sale_price) ?? null,
        salePriceDatesFrom: firstScalar(meta._sale_price_dates_from) || null,
        salePriceDatesTo: firstScalar(meta._sale_price_dates_to) || null,
        price: firstScalar(meta._price) ?? null,
        manageStock: firstScalar(meta._manage_stock) === 'yes',
        stockQuantity: parseOptionalNumber(meta._stock),
        lowStockAmount: parseOptionalNumber(meta._low_stock_amount),
        backorders: firstScalar(meta._backorders) || 'no',
        stockStatus: firstScalar(meta._stock_status) || 'instock',
        virtual: firstScalar(meta._virtual) === 'yes',
        downloadable: firstScalar(meta._downloadable) === 'yes',
        downloadableFiles: firstScalar(meta._downloadable_files) || null,
        externalUrl: firstScalar(meta._product_url) || null,
        weight: firstScalar(meta._weight) || null,
        dimensions: {
          length: firstScalar(meta._length) || null,
          width: firstScalar(meta._width) || null,
          height: firstScalar(meta._height) || null
        },
        upsellIds: Array.isArray(meta._upsell_ids) ? meta._upsell_ids : [],
        crosssellIds: Array.isArray(meta._crosssell_ids) ? meta._crosssell_ids : [],
        featuredImageId: parseOptionalNumber(meta._thumbnail_id),
        galleryImageIds: typeof galleryRaw === 'string' && galleryRaw
          ? galleryRaw.split(',').map((id) => Number(id.trim())).filter(Number.isFinite)
          : [],
        attributes: firstScalar(meta._product_attributes) || {},
        terms: assignedTerms,
        variations: []
      }));
    } else if (p.post_type === 'product_variation') {
      const variationAttributes = {};
      for (const [k, v] of Object.entries(meta)) {
        if (k.startsWith('attribute_')) {
          variationAttributes[k.slice('attribute_'.length)] = firstScalar(v);
        }
      }
      wcVariations.push({
        legacyWpId: p.ID,
        parentProductId: p.post_parent,
        status: p.post_status,
        sku: firstScalar(meta._sku) || null,
        regularPrice: firstScalar(meta._regular_price) ?? null,
        salePrice: firstScalar(meta._sale_price) ?? null,
        price: firstScalar(meta._price) ?? null,
        manageStock: firstScalar(meta._manage_stock) === 'yes',
        stockQuantity: parseOptionalNumber(meta._stock),
        stockStatus: firstScalar(meta._stock_status) || 'instock',
        imageId: parseOptionalNumber(meta._thumbnail_id),
        attributes: variationAttributes
      });
    } else if (p.post_type === 'shop_coupon') {
      wcCoupons.push({
        legacyWpId: p.ID,
        status: p.post_status,
        code: p.post_title,
        description: p.post_excerpt,
        discountType: firstScalar(meta.discount_type) || 'fixed_cart',
        amount: firstScalar(meta.coupon_amount) || '0',
        freeShipping: firstScalar(meta.free_shipping) === 'yes',
        minimumAmount: firstScalar(meta.minimum_amount) || null,
        maximumAmount: firstScalar(meta.maximum_amount) || null,
        productIds: firstScalar(meta.product_ids) || null,
        excludeProductIds: firstScalar(meta.exclude_product_ids) || null,
        usageLimit: parseOptionalNumber(meta.usage_limit),
        expiryDate: firstScalar(meta.date_expires) || null
      });
    } else if (p.post_type === 'shop_order') {
      wcOrders.push({
        source: 'legacy-post',
        legacyWpId: p.ID,
        status: p.post_status,
        createdAt: p.post_date_gmt,
        currency: firstScalar(meta._order_currency) || optionsMap.woocommerce_currency || 'USD',
        total: firstScalar(meta._order_total) || '0',
        customerUserId: parseOptionalNumber(meta._customer_user),
        paymentMethod: firstScalar(meta._payment_method) || null,
        items: orderItemsByOrder.get(p.ID) || []
      });
    } else if (p.post_type === 'nav_menu_item') {
      navMenuItems.push({
        legacyWpId: p.ID,
        title: p.post_title,
        menuOrder: p.menu_order,
        parentItemId: parseOptionalNumber(meta._menu_item_menu_item_parent) || 0,
        itemType: firstScalar(meta._menu_item_type) || null,
        objectType: firstScalar(meta._menu_item_object) || null,
        objectId: parseOptionalNumber(meta._menu_item_object_id),
        customUrl: firstScalar(meta._menu_item_url) || null,
        menus: assignedTerms.filter((t) => t.taxonomy === 'nav_menu').map((t) => t.slug)
      });
    } else if (!INTERNAL_POST_TYPES.has(p.post_type)) {
      cpts.push(scrubSecrets({
        legacyWpId: p.ID,
        postType: p.post_type,
        title: p.post_title,
        slug: p.post_name,
        status: p.post_status,
        passwordProtected: Boolean(p.post_password),
        excerpt: p.post_excerpt,
        content: p.post_content,
        featuredImageId: parseOptionalNumber(meta._thumbnail_id),
        terms: assignedTerms,
        customFields: extractCustomFields(meta) || undefined,
        publishedAt: p.post_date_gmt
      }));
    }
  }

  // WooCommerce HPOS Orders (wp_wc_orders — preferred over legacy stubs in dual-write Compatibility Mode)
  const hposMetaByOrder = new Map();
  for (const hm of tables.wc_orders_meta || []) {
    const oid = String(hm.order_id);
    if (!hposMetaByOrder.has(oid)) hposMetaByOrder.set(oid, {});
    hposMetaByOrder.get(oid)[hm.meta_key] = tryPhpUnserialize(hm.meta_value);
  }
  const hposAddressesByOrder = new Map();
  for (const addr of tables.wc_order_addresses || []) {
    const oid = String(addr.order_id);
    if (!hposAddressesByOrder.has(oid)) hposAddressesByOrder.set(oid, {});
    hposAddressesByOrder.get(oid)[addr.address_type] = {
      firstName: addr.first_name,
      lastName: addr.last_name,
      city: addr.city,
      state: addr.state,
      postcode: addr.postcode,
      country: addr.country
    };
  }
  const ordersById = new Map(wcOrders.map((o) => [String(o.legacyWpId), o]));
  for (const ho of tables.wc_orders || []) {
    if (ho.type === 'shop_order_refund' || ho.status === 'trash' || ho.status === 'auto-draft') continue;
    const oid = String(ho.id);
    // HPOS row supersedes legacy `shop_order` stub when both exist
    ordersById.set(oid, {
      source: 'hpos',
      legacyWpId: ho.id,
      status: ho.status,
      createdAt: ho.date_created_gmt,
      currency: ho.currency || optionsMap.woocommerce_currency || 'USD',
      total: String(ho.total_amount ?? '0'),
      taxAmount: String(ho.tax_amount ?? '0'),
      customerUserId: parseOptionalNumber(ho.customer_id),
      billingEmail: ho.billing_email || null,
      customerNote: ho.customer_note || null,
      paymentMethod: ho.payment_method || null,
      addresses: hposAddressesByOrder.get(oid) || undefined,
      meta: hposMetaByOrder.get(oid) || undefined,
      items: orderItemsByOrder.get(ho.id) || orderItemsByOrder.get(Number(ho.id)) || []
    });
  }
  const mergedOrders = Array.from(ordersById.values());
  mergedOrders.sort((a, b) => String(b.createdAt || '').localeCompare(String(a.createdAt || '')));

  // Additional Form Plugins: Gravity Forms, Fluent Forms, Ninja Forms (with fields), Formidable
  const gfMetaById = new Map((tables.gf_form_meta || []).map((m) => [m.form_id, m]));
  for (const gf of tables.gf_form || []) {
    if (gf.is_trash) continue;
    const gfm = gfMetaById.get(gf.id) || {};
    const parseJsonMaybe = (v) => {
      if (typeof v !== 'string') return v ?? null;
      try { return JSON.parse(v); } catch { return v; }
    };
    forms.push(scrubSecrets({
      source: 'gravity-forms',
      legacyWpId: gf.id,
      status: gf.is_active ? 'publish' : 'inactive',
      title: gf.title,
      config: parseJsonMaybe(gfm.display_meta),
      confirmations: parseJsonMaybe(gfm.confirmations),
      notifications: parseJsonMaybe(gfm.notifications)
    }));
  }
  for (const ff of tables.fluentform_forms || []) {
    const parseJsonMaybe = (v) => {
      if (typeof v !== 'string') return v ?? null;
      try { return JSON.parse(v); } catch { return v; }
    };
    forms.push(scrubSecrets({
      source: 'fluent-forms',
      legacyWpId: ff.id,
      status: ff.status || 'published',
      title: ff.title,
      fields: parseJsonMaybe(ff.form_fields),
      appearanceSettings: parseJsonMaybe(ff.appearance_settings),
      conditions: parseJsonMaybe(ff.conditions)
    }));
  }
  const nfFieldsByForm = new Map();
  for (const f of tables.nf3_fields || []) {
    const pid = String(f.parent_id);
    if (!nfFieldsByForm.has(pid)) nfFieldsByForm.set(pid, []);
    nfFieldsByForm.get(pid).push({ id: f.id, label: f.label, key: f.key, type: f.type });
  }
  for (const nf of tables.nf3_forms || []) {
    forms.push(scrubSecrets({
      source: 'ninja-forms',
      legacyWpId: nf.id,
      status: 'publish',
      title: nf.title,
      key: nf.key,
      fields: nfFieldsByForm.get(String(nf.id)) || []
    }));
  }
  for (const frm of tables.frm_forms || []) {
    forms.push(scrubSecrets({
      source: 'formidable',
      legacyWpId: frm.id,
      status: frm.status || 'published',
      title: frm.name,
      key: frm.form_key,
      options: tryPhpUnserialize(frm.options)
    }));
  }

  // Comments & WooCommerce Product Reviews
  const comments = [];
  const productReviews = [];
  for (const c of tables.comments || []) {
    if (c.comment_approved === 'spam' || c.comment_approved === 'trash') continue;
    const cmeta = commentMetaById.get(c.comment_ID) || {};
    const entry = {
      legacyWpId: c.comment_ID,
      postId: c.comment_post_ID,
      author: c.comment_author,
      date: c.comment_date_gmt,
      content: c.comment_content,
      approved: c.comment_approved === '1' || c.comment_approved === 1,
      type: c.comment_type || 'comment',
      rating: parseOptionalNumber(cmeta.rating),
      verifiedOwner: cmeta.verified === '1' || cmeta.verified === 1
    };
    if (entry.type === 'review' || entry.rating !== null) {
      productReviews.push(entry);
    } else {
      comments.push(entry);
    }
  }

  // Attach variations to their parent WooCommerce products
  const productsById = new Map(wcProducts.map((pr) => [pr.legacyWpId, pr]));
  for (const v of wcVariations) {
    const parent = productsById.get(v.parentProductId);
    if (parent) parent.variations.push(v);
  }

  // Users (including non-sensitive billing/shipping profile metadata)
  const capKey = `${prefix}capabilities`;
  const users = (tables.users || []).map((u) => {
    const um = userMetaByUser.get(u.ID) || {};
    const caps = um[capKey] && typeof um[capKey] === 'object' ? Object.keys(um[capKey]).filter((k) => um[capKey][k]) : [];
    const billing = {};
    const shipping = {};
    for (const [mk, mv] of Object.entries(um)) {
      if (mk.startsWith('billing_') && mv) billing[mk.slice(8)] = mv;
      else if (mk.startsWith('shipping_') && mv) shipping[mk.slice(9)] = mv;
    }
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
      billing: Object.keys(billing).length > 0 ? billing : undefined,
      shipping: Object.keys(shipping).length > 0 ? shipping : undefined,
      passwordAlgo: detectPasswordAlgo(u.user_pass)
    };
    if (includePasswordHashes) {
      base.legacyPasswordHash = u.user_pass;
    }
    return base;
  });

  // SMTP Configuration (supports Easy WP SMTP v1 `swpsmtp_options` AND v2+ `easy_wp_smtp`)
  const easyWpSmtpOpt = optionsMap.easy_wp_smtp || optionsMap.swpsmtp_options || null;
  const smtp = scrubSecrets({
    detectedProvider: optionsMap.wp_mail_smtp
      ? 'wp-mail-smtp'
      : optionsMap['fluentmail-settings']
        ? 'fluent-smtp'
        : optionsMap.postman_options
          ? 'post-smtp'
          : easyWpSmtpOpt
            ? 'easy-wp-smtp'
            : 'wp-default',
    siteAdminEmail: optionsMap.admin_email || null,
    blogName: optionsMap.blogname || null,
    wpMailSmtp: optionsMap.wp_mail_smtp || null,
    fluentSmtp: optionsMap['fluentmail-settings'] || null,
    postSmtp: optionsMap.postman_options || null,
    easyWpSmtp: easyWpSmtpOpt
  });

  // Payment Gateways detected in wp_options (including hyphenated `woocommerce-ppcp-settings`, strictly scrubbed)
  const paymentGateways = {};
  for (const [k, v] of Object.entries(optionsMap)) {
    if (/^woocommerce[_-].*[_-]settings$/.test(k) && v && typeof v === 'object') {
      paymentGateways[k] = scrubSecrets(v);
    }
  }

  const woocommerce = {
    detected: wcProducts.length > 0 || mergedOrders.length > 0 || Boolean(optionsMap.woocommerce_version),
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
    coupons: scrubSecrets(wcCoupons),
    reviews: scrubSecrets(productReviews),
    ordersSummary: {
      totalOrders: mergedOrders.length,
      recentOrders: scrubSecrets(mergedOrders.slice(0, 50))
    }
  };

  // Handle sparse PHP active_plugins arrays (object with non-contiguous int keys after plugin deactivation)
  const rawActivePlugins = optionsMap.active_plugins;
  const activePlugins = Array.isArray(rawActivePlugins)
    ? rawActivePlugins
    : (rawActivePlugins && typeof rawActivePlugins === 'object' ? Object.values(rawActivePlugins) : []);

  const showOnFront = optionsMap.show_on_front || 'posts';
  const pageOnFront = parseOptionalNumber(optionsMap.page_on_front);

  // Polylang & WPML i18n language & translation-pair extraction
  const polylangOpt = optionsMap.polylang && typeof optionsMap.polylang === 'object' ? optionsMap.polylang : null;
  const wpmlOpt = optionsMap.icl_sitepress_settings && typeof optionsMap.icl_sitepress_settings === 'object'
    ? optionsMap.icl_sitepress_settings
    : null;
  const i18nPlugin = (polylangOpt || (taxonomies.language && taxonomies.language.length > 0))
    ? 'polylang'
    : ((wpmlOpt || (tables.icl_translations && tables.icl_translations.length > 0)) ? 'wpml' : null);

  const langByPostId = new Map();
  const translationPairMapByPost = new Map(); // postId -> { es: 10, en: 20 }
  const rawTranslationGroups = [];

  // 1. Polylang `language` taxonomy -> postId language assignment
  for (const [objId, objTerms] of termsByObject.entries()) {
    const langTerm = objTerms.find((t) => t.taxonomy === 'language');
    if (langTerm && langTerm.slug) {
      langByPostId.set(Number(objId), langTerm.slug.toLowerCase());
    }
  }
  // 2. Polylang `post_translations` taxonomy (`description` = serialized PHP `a:2:{s:2:"es";i:10;s:2:"en";i:20;}`)
  for (const pt of taxonomies.post_translations || []) {
    const parsedMap = tryPhpUnserialize(pt.description);
    if (!parsedMap || typeof parsedMap !== 'object' || Array.isArray(parsedMap)) continue;
    const cleanPair = {};
    for (const [langCode, targetPostId] of Object.entries(parsedMap)) {
      const pid = parseOptionalNumber(targetPostId);
      if (pid === null) continue;
      const code = String(langCode).toLowerCase();
      cleanPair[code] = pid;
      if (!langByPostId.has(pid)) langByPostId.set(pid, code);
    }
    if (Object.keys(cleanPair).length > 0) {
      rawTranslationGroups.push({ groupId: pt.slug || `pll-${pt.termId}`, byLang: cleanPair });
      for (const pid of Object.values(cleanPair)) {
        translationPairMapByPost.set(pid, cleanPair);
      }
    }
  }
  // 3. WPML `icl_translations` fallback
  if (tables.icl_translations && tables.icl_translations.length > 0) {
    const wpmlGroups = new Map();
    for (const row of tables.icl_translations) {
      if (!String(row.element_type || '').startsWith('post_')) continue;
      const pid = parseOptionalNumber(row.element_id);
      const code = String(row.language_code || '').toLowerCase();
      if (pid === null || !code) continue;
      langByPostId.set(pid, code);
      const trid = String(row.trid);
      if (!wpmlGroups.has(trid)) wpmlGroups.set(trid, {});
      wpmlGroups.get(trid)[code] = pid;
    }
    for (const [trid, byLang] of wpmlGroups.entries()) {
      rawTranslationGroups.push({ groupId: `wpml-${trid}`, byLang });
      for (const pid of Object.values(byLang)) {
        translationPairMapByPost.set(pid, byLang);
      }
    }
  }

  const detectedLanguages = (taxonomies.language || []).map((l) => ({
    slug: l.slug.toLowerCase(),
    name: l.name
  }));
  if (detectedLanguages.length === 0 && langByPostId.size > 0) {
    for (const slug of new Set(langByPostId.values())) {
      detectedLanguages.push({ slug, name: slug.toUpperCase() });
    }
  }
  const defaultLang = String(
    polylangOpt?.default_lang ||
    wpmlOpt?.default_language ||
    detectedLanguages[0]?.slug ||
    ''
  ).toLowerCase() || null;
  const hideDefaultLang = polylangOpt
    ? (polylangOpt.hide_default === undefined ? true : Boolean(Number(polylangOpt.hide_default)))
    : true;

  // Identify front-page IDs across all translated languages (e.g. ES home = 10 -> '/', EN home = 20 -> '/en/')
  const frontPageIds = new Set();
  if (showOnFront === 'page' && pageOnFront) {
    frontPageIds.add(pageOnFront);
    const homeTranslations = translationPairMapByPost.get(pageOnFront);
    if (homeTranslations) {
      for (const pid of Object.values(homeTranslations)) frontPageIds.add(pid);
    }
  }

  function langPrefixForPost(postId) {
    const lang = langByPostId.get(Number(postId));
    if (!lang) return '';
    if (hideDefaultLang && defaultLang && lang === defaultLang) return '';
    return lang;
  }

  // Build accurate hierarchical paths for published pages + real post permalinks + Polylang/WPML prefixes
  const cleanSlug = (s) => String(s || '').replace(/^\/+|\/+$/g, '');
  const pagesById = new Map(pages.map((pg) => [pg.legacyWpId, pg]));
  function resolvePagePath(pg) {
    const langPrefix = langPrefixForPost(pg.legacyWpId);
    if (frontPageIds.has(pg.legacyWpId)) {
      return langPrefix ? `/${langPrefix}/` : '/';
    }
    const segments = [];
    const visited = new Set();
    let cur = pg;
    while (cur && !visited.has(cur.legacyWpId)) {
      visited.add(cur.legacyWpId);
      const seg = cleanSlug(cur.slug);
      if (seg) segments.unshift(seg);
      cur = cur.parentId ? pagesById.get(cur.parentId) : null;
    }
    const basePath = `/${segments.join('/')}`;
    return langPrefix ? `/${langPrefix}${basePath}` : basePath;
  }

  const routeByPostId = new Map();
  for (const pg of pages) {
    const pgRoute = resolvePagePath(pg);
    pg.route = pgRoute;
    const lang = langByPostId.get(Number(pg.legacyWpId)) || defaultLang || null;
    if (lang) pg.language = lang;
    routeByPostId.set(Number(pg.legacyWpId), pgRoute);
  }
  for (const post of posts) {
    const postRoute = resolvePostPermalink(post, optionsMap.permalink_structure, langPrefixForPost(post.legacyWpId));
    post.route = postRoute;
    const lang = langByPostId.get(Number(post.legacyWpId)) || defaultLang || null;
    if (lang) post.language = lang;
    if (postRoute) routeByPostId.set(Number(post.legacyWpId), postRoute);
  }

  // Resolve full route-level translation pairs for `translations.json`, `hreflang`, and language switchers
  const resolvedTranslationGroups = rawTranslationGroups.map((grp) => {
    const entries = {};
    for (const [langCode, pid] of Object.entries(grp.byLang)) {
      entries[langCode] = {
        legacyWpId: pid,
        route: routeByPostId.get(pid) || null
      };
    }
    return { groupId: grp.groupId, translations: entries };
  });

  // Attach route-level `translations` map to each page & post
  for (const pg of pages) {
    const pair = translationPairMapByPost.get(Number(pg.legacyWpId));
    if (pair) {
      const map = {};
      for (const [code, pid] of Object.entries(pair)) {
        map[code] = { legacyWpId: pid, route: routeByPostId.get(pid) || null };
      }
      pg.translations = map;
    }
  }
  for (const post of posts) {
    const pair = translationPairMapByPost.get(Number(post.legacyWpId));
    if (pair) {
      const map = {};
      for (const [code, pid] of Object.entries(pair)) {
        map[code] = { legacyWpId: pid, route: routeByPostId.get(pid) || null };
      }
      post.translations = map;
    }
  }

  // Group custom PHP page templates (`page-*.php`) so Phase 3 pulls their PHP & theme assets
  const customTemplatesMap = new Map();
  for (const pg of pages) {
    if (!pg.usesCustomPhpTemplate) continue;
    if (!customTemplatesMap.has(pg.template)) customTemplatesMap.set(pg.template, []);
    customTemplatesMap.get(pg.template).push({
      legacyWpId: pg.legacyWpId,
      slug: pg.slug,
      route: pg.route,
      hasEmptyPostContent: pg.hasEmptyPostContent
    });
  }
  const customPageTemplates = [...customTemplatesMap.entries()].map(([templateFile, tplPages]) => ({
    templateFile,
    pages: tplPages
  }));

  const siteOptions = scrubSecrets({
    siteUrl: optionsMap.siteurl || null,
    homeUrl: optionsMap.home || null,
    blogName: optionsMap.blogname || null,
    blogDescription: optionsMap.blogdescription || null,
    stylesheet: optionsMap.stylesheet || null,
    template: optionsMap.template || null,
    permalinkStructure: optionsMap.permalink_structure || null,
    showOnFront,
    pageOnFront,
    pageForPosts: parseOptionalNumber(optionsMap.page_for_posts),
    i18n: {
      plugin: i18nPlugin,
      defaultLang,
      hideDefaultLang,
      languages: detectedLanguages
    },
    customPageTemplates,
    builderTemplates,
    activePlugins
  });

  // Include orphan AIOSEO rows whose post wasn't present in wp_posts
  for (const [postId, aio] of aioseoByPostId.entries()) {
    if (seenSeoPostIds.has(postId)) continue;
    const aioSchema = parseJsonOrPhp(aio.schema) || (aio.schema_type ? { type: aio.schema_type, options: parseJsonOrPhp(aio.schema_type_options) } : null);
    const entry = {
      legacyWpId: postId,
      postType: null,
      status: null,
      slug: null,
      source: 'aioseo',
      title: aio.title || null,
      description: aio.description || null,
      canonical: aio.canonical_url || null,
      ogTitle: aio.og_title || null,
      ogDescription: aio.og_description || null,
      ogImage: aio.og_image_custom_url || aio.og_image_url || null,
      ...(aio.og_object_type ? { ogObjectType: aio.og_object_type } : {}),
      ...(aioSchema ? { schema: aioSchema } : {})
    };
    if ([
      entry.title, entry.description, entry.canonical,
      entry.ogTitle, entry.ogDescription, entry.ogImage,
      entry.schema
    ].some(Boolean)) {
      seo.push(entry);
    }
  }

  // Optional Plugin Extras: Slider Revolution, active Code Snippets, and CookieYes
  const revSlidesBySlider = new Map();
  for (const slide of tables.revslider_slides || []) {
    if (typeof slide.params === 'string') collectThumbnailRefs(slide.params, referencedThumbnails);
    if (typeof slide.layers === 'string') collectThumbnailRefs(slide.layers, referencedThumbnails);
    if (typeof slide.settings === 'string') collectThumbnailRefs(slide.settings, referencedThumbnails);
    const sid = Number(slide.slider_id);
    if (!revSlidesBySlider.has(sid)) revSlidesBySlider.set(sid, []);
    revSlidesBySlider.get(sid).push({
      id: slide.id,
      sliderId: slide.slider_id,
      slideOrder: parseOptionalNumber(slide.slide_order) ?? 0,
      params: parseJsonOrPhp(slide.params),
      layers: parseJsonOrPhp(slide.layers),
      settings: parseJsonOrPhp(slide.settings)
    });
  }
  for (const arr of revSlidesBySlider.values()) {
    arr.sort((a, b) => a.slideOrder - b.slideOrder);
  }
  const revSliders = (tables.revslider_sliders || []).map((sl) => {
    if (typeof sl.params === 'string') collectThumbnailRefs(sl.params, referencedThumbnails);
    if (typeof sl.settings === 'string') collectThumbnailRefs(sl.settings, referencedThumbnails);
    return {
      id: sl.id,
      title: sl.title || '',
      alias: sl.alias || '',
      type: sl.type || null,
      params: parseJsonOrPhp(sl.params),
      settings: parseJsonOrPhp(sl.settings),
      slides: revSlidesBySlider.get(Number(sl.id)) || []
    };
  });
  const revSliderCss = (tables.revslider_css || []).map((cssRow) => ({
    id: cssRow.id,
    handle: cssRow.handle || '',
    settings: parseJsonOrPhp(cssRow.settings),
    hover: parseJsonOrPhp(cssRow.hover),
    advanced: parseJsonOrPhp(cssRow.advanced),
    params: parseJsonOrPhp(cssRow.params)
  }));
  const revsliderDetected = Boolean(
    (tables.revslider_sliders && tables.revslider_sliders.length > 0) ||
    (tables.revslider_slides && tables.revslider_slides.length > 0) ||
    (tables.revslider_css && tables.revslider_css.length > 0)
  );

  const rawSnippets = tables.snippets || [];
  const activeSnippets = rawSnippets
    .filter((row) => Number(row.active) === 1 || row.active === true || row.active === '1')
    .map((row) => ({
      id: row.id,
      name: row.name || '',
      description: row.description || '',
      scope: row.scope || 'global',
      priority: parseOptionalNumber(row.priority) ?? 10,
      tags: row.tags || '',
      active: true,
      modified: row.modified || null,
      code: scrubSnippetCode(row.code || '')
    }));

  const ckyBanners = (tables.cky_banners || []).map((b) => ({
    bannerId: b.banner_id,
    name: b.name || '',
    slug: b.slug || '',
    status: b.status || null,
    isDefault: Number(b.banner_default) === 1 || b.banner_default === true || b.banner_default === '1',
    settings: parseJsonOrPhp(b.settings),
    contents: parseJsonOrPhp(b.contents),
    properties: parseJsonOrPhp(b.properties)
  }));
  const ckyCategories = (tables.cky_cookie_categories || []).map((c) => ({
    categoryId: c.category_id,
    name: c.name || '',
    slug: c.slug || '',
    description: c.description || '',
    priorConsent: Number(c.prior_consent) === 1 || c.prior_consent === true || c.prior_consent === '1',
    visibility: Number(c.visibility) === 1 || c.visibility === true || c.visibility === '1',
    sellPersonalData: Number(c.sell_personal_data) === 1 || c.sell_personal_data === true || c.sell_personal_data === '1',
    meta: parseJsonOrPhp(c.meta)
  }));
  const cookieYesDetected = ckyBanners.length > 0 || ckyCategories.length > 0;

  const pluginExtras = scrubSecrets({
    revslider: {
      detected: revsliderDetected,
      sliders: revSliders,
      css: revSliderCss
    },
    codeSnippets: {
      detected: rawSnippets.length > 0,
      totalInTable: rawSnippets.length,
      activeCount: activeSnippets.length,
      activeSnippets
    },
    cookieYes: {
      detected: cookieYesDetected,
      banners: ckyBanners,
      categories: ckyCategories
    }
  });

  // Redirects: emit explicit plugin rules FIRST (Redirection, Yoast Premium, RankMath),
  // then synthetic /?page_id= and /?p= fallback redirects so limited SEO audits test real rules first.
  const pluginRedirects = [];
  for (const redir of tables.redirection_items || []) {
    if (redir.status !== 'enabled') continue;
    const rawTarget = tryPhpUnserialize(redir.action_data);
    const targetUrl = typeof rawTarget === 'string'
      ? rawTarget
      : (rawTarget && typeof rawTarget === 'object' ? rawTarget.url || rawTarget.url_from || null : null);
    if (!targetUrl && redir.action_type === 'url') continue;
    pluginRedirects.push({
      from: redir.url,
      to: targetUrl,
      actionType: redir.action_type || 'url',
      status: Number(redir.action_code) || 301,
      regex: Boolean(redir.regex),
      source: 'redirection-plugin'
    });
  }
  const yoastRedirects = optionsMap['wpseo-premium-redirects-base'];
  if (Array.isArray(yoastRedirects)) {
    for (const yr of yoastRedirects) {
      if (!yr || !yr.origin || !yr.url) continue;
      pluginRedirects.push({
        from: yr.origin,
        to: yr.url,
        actionType: 'url',
        status: Number(yr.type) || 301,
        regex: yr.format === 'regex',
        source: 'yoast-premium'
      });
    }
  }
  for (const rm of tables.rank_math_redirections || []) {
    if (rm.status !== 'active' || !rm.url_to) continue;
    const sources = parseJsonOrPhp(rm.sources);
    if (!Array.isArray(sources)) continue;
    for (const src of sources) {
      if (!src || !src.pattern) continue;
      pluginRedirects.push({
        from: src.pattern,
        to: rm.url_to,
        actionType: 'url',
        status: Number(rm.header_code) || 301,
        regex: src.comparison === 'regex',
        source: 'rank-math'
      });
    }
  }

  const syntheticRedirects = [];
  for (const pg of pages) {
    if (pg.status !== 'publish' || !cleanSlug(pg.slug)) continue;
    const targetPath = pg.route;
    syntheticRedirects.push({ from: `/?page_id=${pg.legacyWpId}`, to: targetPath, status: 301, source: 'wordpress-page' });
    syntheticRedirects.push({ from: `/?p=${pg.legacyWpId}`, to: targetPath, status: 301, source: 'wordpress-page' });
  }
  for (const post of posts) {
    const slug = cleanSlug(post.slug);
    if (post.status !== 'publish' || !slug || !post.route) continue;
    syntheticRedirects.push({ from: `/?p=${post.legacyWpId}`, to: post.route, status: 301, source: 'wordpress-post' });
  }
  const redirects = [...pluginRedirects, ...syntheticRedirects];

  // Generate routes.json automatically for blueprint, motion-token-extractor & judge-parity
  const routeSet = new Set(['/']);
  for (const pg of pages.filter((x) => x.status === 'publish' && cleanSlug(x.slug))) {
    routeSet.add(pg.route);
  }
  for (const post of posts.filter((x) => x.status === 'publish' && cleanSlug(x.slug)).slice(0, 20)) {
    if (post.route) routeSet.add(post.route);
  }
  if (woocommerce.detected) {
    routeSet.add('/shop');
    for (const prod of wcProducts.filter((x) => x.status === 'publish' && cleanSlug(x.slug)).slice(0, 10)) {
      routeSet.add(`/product/${cleanSlug(prod.slug)}`);
    }
  }
  const routes = {
    generatedAt: new Date().toISOString(),
    permalinkStructure: optionsMap.permalink_structure || null,
    i18nPlugin,
    defaultLang,
    routes: [...routeSet]
  };

  const translations = scrubSecrets({
    plugin: i18nPlugin,
    defaultLang,
    hideDefaultLang,
    languages: detectedLanguages,
    groups: resolvedTranslationGroups
  });

  const countPublished = (arr) => arr.filter((x) => x.status === 'publish').length;
  const stats = {
    extractedAt: new Date().toISOString(),
    prefix,
    warnings,
    counts: {
      pages: pages.length,
      pagesPublished: countPublished(pages),
      posts: posts.length,
      postsPublished: countPublished(posts),
      cpts: cpts.length,
      media: media.length,
      referencedThumbnails: referencedThumbnails.size,
      cssReferencedAssets: cssAssetMap.size,
      customPageTemplates: customPageTemplates.length,
      builderTemplates: builderTemplates.length,
      translationGroups: resolvedTranslationGroups.length,
      users: users.length,
      forms: forms.length,
      comments: comments.length,
      productReviews: productReviews.length,
      seoEntries: seo.length,
      aioseoEntries: aioseoByPostId.size,
      revSliders: revSliders.length,
      revSlides: (tables.revslider_slides || []).length,
      activeCodeSnippets: activeSnippets.length,
      cookieYesBanners: ckyBanners.length,
      cookieYesCategories: ckyCategories.length,
      redirects: redirects.length,
      menus: (taxonomies.nav_menu || []).length,
      menuItems: navMenuItems.length,
      wcProducts: wcProducts.length,
      wcProductsPublished: countPublished(wcProducts),
      wcVariations: wcVariations.length,
      wcCoupons: wcCoupons.length,
      wcOrders: mergedOrders.length
    }
  };

  // Preserve `legacyPasswordHash` cleanly when explicitly requested, while scrubbing all other strings
  const safeUsers = users.map((u) => {
    const hash = u.legacyPasswordHash;
    const scrubbed = scrubSecrets({ ...u, legacyPasswordHash: undefined });
    if (includePasswordHashes && hash !== undefined) {
      scrubbed.legacyPasswordHash = hash;
    } else {
      delete scrubbed.legacyPasswordHash;
    }
    return scrubbed;
  });

  return {
    pages,
    posts,
    cpts,
    taxonomies: scrubSecrets({ ...taxonomies }),
    menus: scrubSecrets({
      menus: taxonomies.nav_menu || [],
      items: navMenuItems.sort((a, b) => a.menuOrder - b.menuOrder)
    }),
    media: scrubSecrets({
      total: media.length,
      referencedThumbnails: [...referencedThumbnails].sort(),
      cssReferencedAssets: [...cssAssetMap.values()].sort((a, b) => a.assetPath.localeCompare(b.assetPath)),
      items: media
    }),
    users: safeUsers,
    forms,
    comments: scrubSecrets(comments),
    smtp,
    woocommerce,
    seo: scrubSecrets(seo),
    pluginExtras,
    redirects: scrubSecrets(redirects),
    routes,
    translations,
    siteOptions,
    stats
  };
}

function parseArgs(argv) {
  const args = { prefix: 'wp_', includePasswordHashes: false, cssDirs: [] };
  for (let i = 2; i < argv.length; i += 1) {
    const a = argv[i];
    if (a === '--input' || a === '-i') { args.input = requireFlagValue(argv, i, a); i += 1; }
    else if (a === '--out' || a === '-o') { args.out = requireFlagValue(argv, i, a); i += 1; }
    else if (a === '--prefix' || a === '-p') { args.prefix = requireFlagValue(argv, i, a); i += 1; }
    else if (a === '--css-dir') { args.cssDirs.push(requireFlagValue(argv, i, a)); i += 1; }
    else if (a === '--include-password-hashes') { args.includePasswordHashes = true; }
    else if (a === '--help' || a === '-h') { args.help = true; }
    else { throw new Error(`Unknown flag: ${a}`); }
  }
  return args;
}

async function main() {
  const args = parseArgs(process.argv);
  if (args.help || !args.input || !args.out) {
    console.log([
      'WPReplica WordPress/WooCommerce SQL Extractor (wpreplica-sql)',
      '',
      'Usage:',
      '  wpreplica-sql --input <dump.sql|dump.sql.gz> --out <.wpreplica/manifests> [--prefix wp_] [--css-dir <dir>] [--include-password-hashes]'
    ].join('\n'));
    process.exit(args.help ? 0 : 1);
  }

  const rawBuf = fs.readFileSync(args.input);
  const sqlText = /\.gz$/i.test(args.input)
    ? zlib.gunzipSync(rawBuf).toString('utf8')
    : rawBuf.toString('utf8');

  const extracted = extractWordPressSql(sqlText, {
    prefix: args.prefix,
    includePasswordHashes: args.includePasswordHashes,
    cssDirs: args.cssDirs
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
    'comments.json': extracted.comments,
    'smtp.json': extracted.smtp,
    'woocommerce.json': extracted.woocommerce,
    'seo.json': extracted.seo,
    'redirects.json': extracted.redirects,
    'routes.json': extracted.routes,
    'translations.json': extracted.translations,
    'site-options.json': extracted.siteOptions,
    'extraction-stats.json': extracted.stats
  };
  if (
    extracted.pluginExtras?.revslider?.detected ||
    extracted.pluginExtras?.codeSnippets?.detected ||
    extracted.pluginExtras?.cookieYes?.detected
  ) {
    fileMap['plugin-extras.json'] = extracted.pluginExtras;
  }

  for (const [filename, payload] of Object.entries(fileMap)) {
    const mode = filename === 'users.json' && args.includePasswordHashes ? 0o600 : undefined;
    fs.writeFileSync(path.join(args.out, filename), `${JSON.stringify(payload, null, 2)}\n`, { encoding: 'utf8', mode });
  }

  for (const w of extracted.stats.warnings) {
    console.error(`Warning: ${w}`);
  }
  console.log(`Extracted WordPress SQL into ${args.out}:`);
  console.log(JSON.stringify(extracted.stats.counts, null, 2));
}

if (isMainEntrypoint(import.meta.url)) {
  main().catch((err) => {
    console.error(`Error: ${err.message}`);
    process.exit(1);
  });
}
