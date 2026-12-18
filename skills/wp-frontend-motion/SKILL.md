---
name: wp-frontend-motion
description: >-
  Pixel-accurate frontend design-token extraction, typography loading, responsive
  layout cloning, and faithful replication of all WordPress animations and
  micro-interactions (CSS keyframes, transitions, Elementor motion effects,
  AOS/WOW scroll reveals, GSAP/ScrollTrigger, parallax, sticky headers,
  sliders/carousels, and Lottie). Use during Phases 3, 4, and 5.
---

# Frontend Design System & Animation Cloning

Use this skill to guarantee that the cloned codebase looks, scales, and **moves** identically to the live WordPress website across Desktop (`1440px`), Tablet (`768px`), and Mobile (`390px`).

## Phase 3 — Live Reference Blueprints, Design Tokens & Motion Extraction

Never code blind from raw HTML or eyeball colors, fonts, spacing, or animation curves. Run **both** live Playwright extractors against the live WordPress URL using `.wpreplica/manifests/routes.json` (or `routes-live.json`):

```bash
# 1. Computed DOM Geometry Blueprints & Viewport-Clamped Reference Screenshots
wpreplica-blueprint \
  --url https://example.com \
  --routes .wpreplica/manifests/routes.json \
  --refs-out .wpreplica/refs \
  --out .wpreplica/manifests

# 2. Global Design Tokens & Animation Telemetry
wpreplica-motion \
  --url https://example.com \
  --routes .wpreplica/manifests/routes.json \
  --out .wpreplica/manifests
```

This produces three authoritative visual ground-truth sources:
1. **`.wpreplica/refs/<slug>-{desktop,tablet,mobile}.png`** & **`.wpreplica/manifests/blueprints/<slug>.json`**:
   - Viewport-width-clamped screenshots captured AFTER full incremental scroll, `document.fonts.ready`, lazy `<img>` decode wait, and hard cookie/preloader dismissal (`display: none !important`).
   - Explicit Header & Footer templates (Elementor Theme Builder, ElementsKit `elementskit_template`, Divi Theme Builder, Betheme, semantic `<header>`/`<footer>`) with active nav colors, language switchers, social icons, and wave/shape dividers.
   - Ordered visible sections with computed `boundingBox`, `padding`, `margin`, `gap`, `display`, `gridTemplateColumns`, `backgroundColor`/`backgroundImage`, `borderRadius`, `boxShadow`, `zIndex`, `position`, shape dividers, sliders (exact slide order + initial active slide index), video embeds, absolute-positioned interactive hotspots (`⊕` annotated diagrams, arrows, cutouts), and visible text/image/button typography + post-lazy-load `currentSrc`.
2. **`.wpreplica/manifests/design-tokens.json`**:
   - Exact deduplicated loaded font families (`document.fonts`), Google Fonts `<link>` URLs (`fontLinks`), `@font-face` `src` URLs (`fontFaceUrls`), typography scale (`body`, `h1`–`h6`, `p`, `small`, `a`, `button`), `:root`/Elementor CSS variables, palette, radii, shadows, container widths.
3. **`.wpreplica/manifests/motion-telemetry.json`**:
   - `@keyframes`, transitions, detected motion/carousel libraries (`gsap`, `scrollTrigger`, `aos`, `wow`, `swiper`, `slick`, `owlCarousel`, `lottie`, `lenis`, `locomotiveScroll`, `elementorMotion`), per-stop scroll-reveal deltas, and sticky header mutations.

## Phase 4 & 5 — Mandatory "Inspect-Before-Code" & "Pixel-Diff Loop" Standards

### Inspect-Before-Code Rule (Zero Blind Maquetación)
- **NEVER write JSX/CSS for a batch until you have viewed `.wpreplica/refs/<slug>-{desktop,tablet,mobile}.png` AND read `.wpreplica/manifests/blueprints/<slug>.json`.**
- Follow the user's Phase 2 **Visual Fidelity Mode**:
  - In `1:1 Pixel-Exact Clone` mode, match exact computed section heights, padding/margins, wave/shape dividers, overlapping cutouts, absolute-positioned clickable hotspots (`⊕` diagrams/arrows), slider slide ordering & initial active slide, and embedded `<video>`/`<iframe>` elements.
  - For large sites with repetitive templates (e.g., 24 fruit/product pages or ES/EN bilingual pairs), use **Template Archetype Grouping**: clone and pass `wpreplica-judge` on the canonical archetype first, then bind all remaining instances dynamically and verify data/image parity.
- **Avoiding Hidden Responsive Duplicate Bugs**: Elementor commonly duplicates whole sections with `elementor-hidden-desktop` / `elementor-hidden-mobile` (e.g., 12-month harvest calendars or visual tables). Never extract structured widget data with naive first-match `<img>` regex—always parse `_elementor_data` JSON (respecting `hide_desktop`/`hide_mobile`) or read the visible desktop DOM from `.wpreplica/manifests/blueprints/<slug>.json`.

### Typography, `next/font` & Tokens First
- Load every extracted web font cleanly (`next/font/google`, self-hosted `.woff2`, or `@font-face` with `font-display: swap`) before cloning any page sections.
- **Next.js `next/font` Note**: `next/font/google` emits mangled runtime font-family names (e.g., `"__Archivo_8b9e12"`, `"__Open_Sans_Fallback_a1b2c3"`). `wpreplica-judge` automatically normalizes `next/font` prefixes/hashes AND validates against `document.fonts` (`status === 'loaded'`), so keep using `next/font` cleanly without hacks—just make sure the font actually loads and is applied to `body` and `h1`.
- Mirror all extracted `:root` design tokens in the target framework's theme config (`globals.css` / Tailwind `@theme`).

### Replicating Every Animation Pattern Cleanly

| WordPress Source Motion | Modern Target Equivalent | Parity Check |
| :--- | :--- | :--- |
| CSS `@keyframes` & hover transitions | Direct CSS `@keyframes` + GPU-composited `transform`/`opacity` transitions | Match exact duration (`ms`), `cubic-bezier(...)` curve, and hover target |
| AOS (`data-aos="fade-up"`) / WOW.js / Elementor Entrance Animations | Reusable `<ScrollReveal variant="..." delay={...} duration={...} />` using `IntersectionObserver` or Motion (`whileInView` with `viewport={{ once: true, amount: 0.15 }}`) | Must NEVER stay stuck at `opacity: 0` if already in viewport on load or when `prefers-reduced-motion: reduce` is active |
| GSAP / ScrollTrigger / Elementor Motion Parallax | GSAP `ScrollTrigger` (when heavy choreography exists) or Motion `useScroll` + `useTransform` | Verify smooth 60fps scroll scrub and cleanup on route unmount |
| Sliders (Swiper, Slick, Owl, Elementor Carousel) | Embla Carousel or Swiper React/Vue/Svelte with matching `slidesPerView` breakpoints, arrows, pagination dots, loop, and autoplay speed | Verify drag/swipe, arrow clicks, and responsive column count |
| Sticky / Transparent-to-Solid Header | Scroll-threshold listener (`window.scrollY > threshold`) toggling background, shadow, logo variant, and compact height smoothly | Verify zero layout jump when header switches state |
| Lottie JSON (`lottie-player` / Elementor Lottie) | Migrate the actual `.json` animation file into local assets and render with `lottie-react` / `@lottiefiles/dotlottie-react` | Verify autoplay/loop/hover/scroll trigger matches live site |
| Counters & Number Tickers | Viewport-triggered `requestAnimationFrame` counter preserving exact prefix/suffix/decimal formatting | Verify final number matches live site |

### Mandatory Responsive, Windows/SMB & Accessibility Guardrails
- Check `1440px`, `768px`, and `390px` widths for **zero horizontal overflow** (`document.documentElement.scrollWidth <= window.innerWidth`).
- Wrap non-essential motion in `@media (prefers-reduced-motion: reduce)` fallbacks so accessibility stays first-class.
- Always set explicit `width`/`height` or `aspect-ratio` on migrated images so Layout Shift (CLS) stays near `0`.
- **Windows / NAS / SMB + Tailwind CSS v4 Compatibility**:
  - In `postcss.config.mjs`, pass explicit `base: process.cwd()` to `@tailwindcss/postcss`, and add explicit `@source "../src";` directives in `globals.css` so Tailwind v4 never compiles an empty stylesheet on Windows mapped network drives (`Z:\...` or UNC `\\server\share`).
  - Avoid `next dev` on SMB/UNC network shares (Watchpack file watchers fail on network drives); build and serve via `next build && next start` (invoking `node ./node_modules/next/dist/bin/next` directly if `.bin` shims misbehave on UNC paths).
