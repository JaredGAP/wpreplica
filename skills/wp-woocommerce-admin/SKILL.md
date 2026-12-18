---
name: wp-woocommerce-admin
description: >-
  Full WooCommerce storefront cloning and custom Admin Control Panel (/admin)
  engineering for uploading/managing products (simple, variable, grouped,
  digital/downloadable), attributes, variations matrix, media galleries, stock,
  coupons, shipping, taxes, orders, customers, and CMS content. Use during Phases
  3, 4, and 8 whenever WooCommerce or a custom Admin CMS is in scope.
---

# WooCommerce Total Clone & Custom Admin Panel

Use this skill to migrate **everything** in a WooCommerce installation—both the public Storefront and a modern, fast, RBAC-protected **Admin Control Panel (`/admin`)** that lets store owners upload products, manage variations/stock/images, process orders, and publish news/pages with zero WordPress dependency.

## Complete WooCommerce Data Parity Checklist

Extract from `.wpreplica/manifests/woocommerce.json` (tables `wp_posts` (`product`, `product_variation`, `shop_order`, `shop_coupon`), `wp_postmeta`, `wp_termmeta`, `wp_wc_orders` (HPOS), `wp_wc_orders_meta`, `wp_wc_order_addresses`, `wp_woocommerce_attribute_taxonomies`, `wp_woocommerce_shipping_zones`, `wp_woocommerce_shipping_zone_methods`, `wp_woocommerce_tax_rates`, `wp_woocommerce_order_items`, `wp_woocommerce_order_itemmeta`, and `wp_comments`/`wp_commentmeta` for product reviews):

- **Product Types**: Simple, Variable (with full `pa_*` attribute definitions & variation matrix), Grouped, External/Affiliate, Virtual, and Downloadable (with secure gated download URLs).
- **Pricing & Inventory**: Regular price, sale price, scheduled sale `from`/`to` dates, SKU, stock quantity, `manage_stock`, `stock_status` (`instock`, `outofstock`, `onbackorder`), low-stock threshold, weight & dimensions (`L × W × H`).
- **Media**: Featured image + ordered product gallery + per-variation image overrides + alt text.
- **Taxonomies & Discovery**: Hierarchical `product_cat` (with category thumbnails), `product_tag`, brands, custom global attributes (`pa_color`, `pa_size`, etc.), upsells, cross-sells, featured flag, average rating & customer reviews.
- **Commerce Rules**: Coupons (`percent`, `fixed_cart`, `fixed_product`, min/max spend, expiry, usage limits, product/category inclusions & exclusions), Shipping Zones/Classes/Methods (Flat Rate, Free Shipping threshold, Local Pickup), Tax Classes & Rates (prices entered inclusive vs exclusive of tax, currency symbol/position/decimals).
- **Orders & Customers**: Supports both WooCommerce HPOS (`wp_wc_orders`, `wp_wc_orders_meta`, `wp_wc_order_addresses` — preferred in dual-write Compatibility Mode) AND legacy `shop_order` posts with line items (`wp_woocommerce_order_items`/`itemmeta`). `ordersSummary.recentOrders` caps inline LLM context at the 50 newest orders while `ordersSummary.totalOrders` reports the full order count; for full historical order ETL beyond 50 orders, stream directly from the source `.sql` dump in your ETL script.
- **Payment Gateways**: Inspect enabled gateways (`stripe`, `ppcp-gateway`/PayPal, `redsys`, `bizum`, `bacs`, `cod`, `cheque`) and wire modern SDK adapters using env vars (sandbox/test keys during dev & QA).

## Storefront Capabilities (Subphase 8A)

1. **Shop & Category Archives**: Faceted filtering by category, price slider, global attributes (`pa_*`), in-stock toggle, search, sorting (default, popularity, rating, latest, price asc/desc), pagination, sale/out-of-stock badges.
2. **Product Detail Page (PDP)**: Interactive zoomable gallery, live variation attribute selectors updating price/sale/SKU/stock/gallery image dynamically, quantity stepper, Add-to-Cart feedback, Description/Specs/Reviews tabs, and Related/Upsell carousels.
3. **Cart & Checkout**: Persistent cart (DB/cookie synced on login), slide-over cart drawer + full `/cart` page, coupon code application & live recalculation, shipping zone calculator, tax preview, checkout form (billing + optional different shipping address), payment gateway widget, atomic DB stock reservation/decrement, order confirmation page + order confirmation email via migrated SMTP.
4. **Customer My Account (`/my-account`)**: Dashboard, Orders history & detail, Downloads (if digital products), Saved Addresses, Account Details.

## Full Custom Admin Panel (Subphase 8B)

Read [Admin Panel Functional Specification](./references/admin-panel-spec.md) for the exact modules, screens, Product Studio variation-matrix builder, drag-and-drop image uploader, and RBAC rules required before Judge Gate #5.

### Mandatory Next.js Production Runtime Media Upload Rule
In Next.js production (`next start`), static assets inside `public/` are indexed strictly at `next build` time—meaning any product image or downloadable file uploaded at runtime via `/admin` into `public/uploads/` returns **HTTP 404**!
- **Required Implementation (Local Storage Mode)**: Write runtime uploads to a persistent directory (e.g., `storage/uploads/` or `public/uploads/`) and serve them via a dynamic API route handler (`/api/uploads/[...path]/route.ts`) enforcing canonical path-traversal guards (`path.resolve` + `path.relative` + symlink verification) and strict MIME allowlisting, OR upload directly to external object storage (Cloudflare R2, AWS S3, Supabase Storage).
- Verified automatically by `wpreplica-judge --mode admin --upload-path /api/admin/upload`.
