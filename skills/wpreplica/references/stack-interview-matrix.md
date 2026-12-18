# Phase 2 Interactive Stack Interview Matrix

During Phase 2, present the Phase 1 `triage-summary.json` and `wp-config-sanitized.json` findings first, then ask ONLY the questions relevant to the discovered site using your harness's structured question prompt or concise numbered choices in chat (group 2–4 questions per round so the user is not overwhelmed).

## Round 1 — Core Architecture & Visual Fidelity (Always Ask)

1. **Visual Fidelity Mode**:
   - `(Recommended) 1:1 Pixel-Exact Clone` — Preserve exact computed geometry, section heights, wave/shape dividers, absolute-positioned hotspots/illustrations, carousel slide order + initial active slide, breakpoints, and interactive behaviors using Phase 3 `.wpreplica/refs/` screenshots & DOM blueprints.
   - `Modernized Faithful Redesign` — Keep brand identity, typography, palette, and content structure while normalizing spacing and components into a clean modern design system.
2. **Target Frontend / Full-Stack Framework**:
   - `(Recommended) Next.js (App Router, React, TypeScript, Tailwind CSS)`
   - `Astro + React/Svelte Islands + TypeScript + Tailwind CSS`
   - `Nuxt 3 (Vue 3, TypeScript, Tailwind CSS)`
   - `SvelteKit (TypeScript, Tailwind CSS)`
   - `Remix / React Router v7 (React, TypeScript, Tailwind CSS)`
   - `React + Vite SPA with Node.js (Fastify/Express) API`
   - `Laravel + Blade/Inertia (PHP)`
3. **Database Engine & ORM**:
   - `(Recommended) PostgreSQL + Prisma ORM (Docker-ready local dev)`
   - `PostgreSQL + Drizzle ORM`
   - `Supabase (PostgreSQL + Auth + Storage)`
   - `SQLite / LibSQL (zero-config local file, Turso-ready)`
   - `MySQL 8 + Prisma/Drizzle`
   - `MongoDB + Mongoose`
4. **Media Library Storage**:
   - `(Recommended) Local filesystem (/public/uploads + dynamic /api/uploads/[...path] runtime handler in Next.js) ready for S3/R2`
   - `Cloudflare R2 (S3-compatible)`
   - `AWS S3`
   - `Supabase Storage`
   - `Vercel Blob`

## Round 2 — Users, Forms, SMTP & Motion (Ask Based on Triage)

4. **WordPress User Accounts & Password Strategy** *(if >1 user or WooCommerce customers exist)*:
   - `(Recommended) Seamless Dual-Hash Upgrade (verify legacy WP phpass/$wp$2y$ on login, transparently upgrade to Argon2id)`
   - `Forced Password Reset Email (existing users set a new password via migrated SMTP)`
   - `Admin-only accounts (skip migrating public subscriber accounts)`
5. **Forms & SMTP Delivery** *(if forms or SMTP plugins detected)*:
   - `(Recommended) Preserve exact detected SMTP config via Nodemailer + store submissions in DB + local capture sink for QA`
   - `Migrate transactional email to Resend API + store submissions in DB`
   - `Migrate transactional email to Postmark / AWS SES + store submissions in DB`
6. **Animation & Motion Engine** *(if animations, Elementor motion, GSAP, AOS, sliders, or Lottie detected)*:
   - `(Recommended) CSS Keyframes/WAAPI + Motion (Framer Motion) + Embla Carousel`
   - `GSAP + ScrollTrigger (exact timeline parity for heavy scroll-choreographed sites)`
   - `Pure CSS + lightweight IntersectionObserver (minimal JS bundle)`

## Round 3 — WooCommerce & Admin Control Panel *(Ask if WooCommerce OR Admin CMS Needed)*

7. **Custom Admin Panel (`/admin`) Scope**:
   - `(Recommended) Full Store + CMS Control Panel (Product Studio with image/variation uploader, Orders, Coupons, News/Pages CMS, Media Library, Form Inbox, Users & SMTP Settings)`
   - `WooCommerce Product & Order Manager only`
   - `Headless CMS content manager only (News, Pages, Media, Forms)`
8. **Payment Gateway Adapters** *(if WooCommerce detected)*:
   - `(Recommended) Stripe Checkout / Payment Elements + Bank Transfer / Cash on Delivery`
   - `Stripe + PayPal`
   - `Redsys / Bizum + Stripe (Spain/EU)`
   - `Mock/Test Checkout only for now (wire live gateway later)`

## Round 4 — Content Hygiene & Scope

9. **Data & SEO Migration Options** *(multi-select)*:
   - `(Recommended) Migrate all published Pages, News/Blog Posts, and Custom Post Types`
   - `(Recommended) Preserve exact URL slugs, SEO meta (Yoast/RankMath/OG/JSON-LD) and generate 301 redirect rules`
   - `Include historical WooCommerce Orders and Customer Reviews`
   - `Skip post revisions, trashed items, and spam comments`
## Template Archetype Batching Note (For Large / Bilingual Sites)

When triage or SQL extraction reveals many pages sharing a single layout template (for example, 24 product/variety detail pages or bilingual ES/EN mirrors), structure Phase 5 batches in `MIGRATION_PLAN.md` by **Template Archetype**:
1. Clone and 1:1-validate one canonical archetype route first via `wpreplica-judge`.
2. Bind all remaining instances dynamically to the validated template and run data/image/translation parity verification across all instances instead of creating 24 slow redundant batches.
