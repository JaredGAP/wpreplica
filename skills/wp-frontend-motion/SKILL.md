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

## Phase 3 — Live Design Token & Motion Telemetry Extraction

Never eyeball colors, fonts, or animation curves. Run the Playwright extractor against the live WordPress URL:
```bash
node scripts/motion-token-extractor.mjs \
  --url https://example.com \
  --routes .wpreplica/manifests/routes.json \
  --out .wpreplica/manifests
```
This outputs two authoritative manifests:
1. **`.wpreplica/manifests/design-tokens.json`**:
   - Exact loaded font families (`document.fonts`), Google Fonts / `@font-face` URLs, and weights.
   - Computed typography scale (`h1`–`h6`, `body`, `small`, `button` — font-size, line-height, letter-spacing, font-weight).
   - Palette tokens (background, surface, primary, secondary, accent, text primary/muted, borders, CSS custom properties `--*` from `:root`).
   - Layout container max-widths, header/footer heights, border radii, box shadows.
2. **`.wpreplica/manifests/motion-telemetry.json`**:
   - All stylesheet `@keyframes` definitions (exact keyframe stops, durations, easing curves).
   - Active CSS `transition` and `animation` declarations on interactive elements.
   - Detected JavaScript motion libraries (`gsap`, `ScrollTrigger`, `aos`, `wow`, `swiper`, `slick`, `owl.carousel`, `lottie`, `elementor-motion`, `locomotive-scroll`, `lenis`).
   - Scroll-trigger inventory: elements whose computed `opacity` or `transform` mutates between initial load (`y = 0`) and scrolled viewport positions (`25%`, `50%`, `75%`, `100%`).
   - Sticky/shrinking header transitions on scroll.

## Phase 4 & 5 — Implementation Standards

### Typography & Tokens First
- Load every extracted web font cleanly (Next.js `next/font`, self-hosted `.woff2`, or `@font-face` with `font-display: swap`) before cloning any page sections.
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

### Mandatory Responsive & Accessibility Guardrails
- Check `390px` mobile width for **zero horizontal overflow** (`document.documentElement.scrollWidth <= window.innerWidth`).
- Wrap non-essential motion in `@media (prefers-reduced-motion: reduce)` fallbacks so accessibility stays first-class.
- Always set explicit `width`/`height` or `aspect-ratio` on migrated images so Layout Shift (CLS) stays near `0`.
