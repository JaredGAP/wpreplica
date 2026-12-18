# WordPress Page Builders & Content Extraction Map

Different WordPress themes and builders store layout trees, styling, and animations in very different places. Identify the exact builder during Phase 1 Triage so Phase 3 extracts complete truth.

| Builder / Authoring System | Detection Markers | Where Layout & Content Live | Where Styles & Animations Live |
| :--- | :--- | :--- | :--- |
| **Gutenberg / Full-Site Editing (FSE)** | Block theme (`theme.json`, `templates/*.html`) or `<!-- wp:* -->` comments in `post_content` | `wp_posts.post_content` (`<!-- wp:group -->`, `wp:columns`, `wp:cover`, reusable `wp_block` CPTs) | `theme.json` design tokens, `wp_global_styles` CPT, block CSS, theme CSS |
| **Elementor / Elementor Pro** | `wp-content/plugins/elementor` | `wp_postmeta` key `_elementor_data` (JSON widget tree), `_elementor_template_type` (header/footer/popup/single/archive) | `_elementor_page_settings`, `wp-content/uploads/elementor/css/post-*.css`, `_animation`, `motion_fx_*` keys inside `_elementor_data` |
| **Divi Builder** | Theme `Divi` or plugin `divi-builder` | Shortcode tree in `post_content` (`[et_pb_section]`, `[et_pb_row]`, `[et_pb_column]`, `[et_pb_text]`, etc.) | Shortcode attributes (`animation_style`, `scroll_vertical_motion`, `background_color`), `wp_options` (`et_divi`) |
| **WPBakery / Visual Composer** | `wp-content/plugins/js_composer` | Shortcode tree in `post_content` (`[vc_row]`, `[vc_column]`, `[vc_single_image]`) | `_wpb_shortcodes_custom_css` in `wp_postmeta`, `css_animation` attributes |
| **Bricks Builder** | Theme `bricks` | `wp_postmeta` key `_bricks_page_content_2` (PHP serialized array of elements & settings) | `_bricks_page_settings`, global classes in `wp_options` (`bricks_global_classes`), interaction triggers in element settings |
| **ACF / ACF Pro + Classic PHP Templates** | `wp-content/plugins/advanced-custom-fields*` | `wp_postmeta` custom field pairs (`field_name` + `_field_name`), `acf-json/` directory in theme, `wp_posts` (`post_type = 'acf-field-group'`) | Theme PHP templates (`page-*.php`, `single-*.php`, `front-page.php`, `template-parts/`) and compiled theme CSS/JS |
| **Custom Post Types (CPT UI / MetaBox / Pods)** | `custom-post-type-ui`, `meta-box`, `pods` | `wp_options` (`cptui_post_types`, `cptui_taxonomies`) + rows in `wp_posts` matching custom `post_type` | Custom template files `archive-<cpt>.php`, `single-<cpt>.php` |

## Practical Rule for Pixel-Perfect Fidelity

Never rely on raw PHP templates or shortcodes alone—always pair **structured DB extraction** (clean content, fields, relationships) with **live browser DOM + computed style + animation telemetry** (`scripts/motion-token-extractor.mjs`) so dynamically computed classes, responsive rules, and JS-driven animations are captured with 100% fidelity.
