# Custom Admin Control Panel Specification (`/admin`)

The `/admin` application replaces `wp-admin` completely with a clean, fast, responsive, RBAC-protected management console built natively in the user's chosen tech stack.

## Access Control (RBAC)

- Protected at BOTH middleware/layout level AND every `/api/admin/*` route handler.
- Roles:
  - `ADMIN`: Full access (Products, Orders, Coupons, CMS, Media, Forms, Users, SMTP/Store Settings).
  - `SHOP_MANAGER`: Products, Categories/Attributes, Orders, Customers, Coupons, Shipping/Taxes, Media.
  - `EDITOR` / `AUTHOR`: News/Blog Posts, Pages, Media Library, Form Submissions Inbox.
  - `CUSTOMER` / Unauthenticated: Redirect to `/login` (HTTP `401`/`403` on API).

## Required Modules

### 1. Overview Dashboard (`/admin`)
- KPI cards: Total Revenue, Orders (with status breakdown), Published Products, Low-Stock Alerts, Unread Form Submissions, Published News/Posts.
- Quick actions: `+ New Product`, `+ New News Post`, `View Live Store`.

### 2. Product Studio (`/admin/products` & `/admin/products/new` & `/admin/products/[id]`)
Must provide 100% parity with WooCommerce product publishing and management:
- **Catalog List**: Search by title/SKU, filter by category/type/stock/status, inline quick-edit (price, stock, published toggle), duplicate product, bulk delete/publish, CSV Export & CSV Import wizard.
- **Product Editor**:
  - **General**: Title, editable URL slug (auto-generated with uniqueness check), status (`Draft`, `Published`, `Archived`), Featured toggle, Product Type (`Simple`, `Variable`, `Grouped`, `External`, `Downloadable`).
  - **Content**: Rich text description editor + Short description.
  - **Media Gallery Uploader**: Drag-and-drop multi-image upload directly to configured storage (`/public/uploads` or S3/R2/Supabase), pick Featured Image, drag-to-reorder gallery thumbnails, edit `alt` text, remove images.
  - **Pricing & Inventory**: Regular price, Sale price + Sale schedule (`from` / `to` dates), Tax class, SKU, `Manage Stock` toggle, Stock quantity, Low-stock threshold, Allow backorders (`No`, `Notify`, `Yes`), Weight & Dimensions (`L × W × H`), Shipping class.
  - **Attributes & Variations Matrix** *(for Variable products)*:
    - Select existing global attributes (e.g., `Size`, `Color`) or create custom per-product attributes with tag chips.
    - One-click **"Generate All Variations"** button creating the Cartesian combinations.
    - Inline editable Variations Table: toggle enabled, per-variation SKU, Regular/Sale price, Stock quantity, and Variation Image picker.
  - **Downloadable Files** *(for Digital/Downloadable products)*: Upload file(s), download limit, download expiry days.
  - **Organization & SEO**: Hierarchical Category tree checkboxes, Tag multi-select, Upsells/Cross-sells selector, SEO Title, Meta Description, OG Image.

### 3. Categories, Tags & Global Attributes (`/admin/taxonomies`)
- Full CRUD for Product Categories (with parent selector & thumbnail uploader), Tags, and Global Attributes (`pa_*` + terms/color swatches).

### 4. Orders & Customers (`/admin/orders`, `/admin/customers`)
- Searchable/filterable Order list; Order detail page with line items, variation attributes, pricing/tax/shipping/coupon breakdown, billing/shipping addresses, status transition dropdown (optionally triggering status-update email via SMTP), internal/customer order notes, and printable invoice view.
- Customer directory with lifetime spend, order count, and address history.

### 5. Coupons, Shipping & Taxes (`/admin/coupons`, `/admin/settings/commerce`)
- Full CRUD for discount coupons, shipping zones/methods, tax rates, and currency/store settings.

### 6. CMS Manager (`/admin/posts`, `/admin/pages`, `/admin/media`, `/admin/forms`, `/admin/users`, `/admin/settings`)
- **News / Blog Posts & CPTs**: Create/edit/schedule/publish articles, featured image, categories/tags, author, SEO fields.
- **Pages & Menus**: Edit page metadata/content and drag-to-reorder navigation menus.
- **Media Library**: Grid view of all uploaded/migrated assets, search, upload new files, edit alt/caption, inspect usage, delete unused files.
- **Form Submissions Inbox**: View every contact/lead form submission, filter by form, mark read/archived/spam, export CSV.
- **Users & Roles**: List users, change roles, trigger password reset email.
- **Site & SMTP Settings**: Display configured SMTP status (secrets masked), edit sender name/email/recipients, and click **"Send Test Email"** to verify live delivery.
