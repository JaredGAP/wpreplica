---
name: wp-forms-smtp
description: >-
  Complete migration of WordPress forms (Contact Form 7, WPForms, Gravity Forms,
  Fluent Forms, Ninja Forms, Formidable, Elementor Pro Forms) and SMTP mail configurations
  (WP Mail SMTP, FluentSMTP, Post SMTP, Easy WP SMTP, wp-config constants) into
  typed backend endpoints, submission storage, spam protection, and safe SMTP
  delivery with local QA sink testing. Use during Phases 3 and 7.
---

# WordPress Forms & SMTP Configuration Migration

Use this skill to clone every interactive form and its exact email delivery pipeline—without leaking SMTP secrets or sending test spam to real addresses.

## Supported WordPress Form Plugins

| Source Plugin | Extraction Source in `.wpreplica/manifests/forms.json` | Key Metadata Preserved |
| :--- | :--- | :--- |
| **Contact Form 7** | `wp_posts` (`post_type='wpcf7_contact_form'`) + `_form`, `_mail`, `_mail_2`, `_messages` | Field shortcodes (`[text* your-name]`), required flags, mail recipient/subject/body templates, autoresponder (`_mail_2`), localized status messages |
| **WPForms** | `wp_posts` (`post_type='wpforms'`) JSON `post_content` | Multi-column layouts, field types, conditional logic, notifications, confirmation message/redirect URL |
| **Gravity Forms** | `wp_gf_form` + `wp_gf_form_meta` | Form display config, fields, conditional logic, confirmations, notifications |
| **Fluent Forms** | `wp_fluentform_forms` | Form fields JSON, appearance settings, conditional rules |
| **Elementor Pro Forms** | `_elementor_data` widgets with `widgetType === "form"` | Fields, column widths, email/email2 actions, webhook URLs, redirect action, custom messages |
| **Ninja Forms / Formidable** | `wp_nf3_forms` + `wp_nf3_fields` / `wp_frm_forms` | Form metadata, field definitions (`nf3_fields`), and Formidable options |

## Supported WordPress SMTP Plugins

Check `.wpreplica/manifests/smtp.json` extracted from `wp_options` and `wp-config.php`:
- **WP Mail SMTP** (`wp_mail_smtp` option + `WPMS_*` constants in `wp-config.php`)
- **FluentSMTP** (`fluentmail-settings` option)
- **Post SMTP** (`postman_options` option)
- **Easy WP SMTP** (`swpsmtp_options` / `easy_wp_smtp` option)

Extract strictly into `.env.example` (keys only) and `.env.local` (actual values—prompt the user if the plugin stored an encrypted/masked password):
```env
SMTP_HOST=smtp.example.com
SMTP_PORT=587
SMTP_SECURE=false
SMTP_USER=noreply@example.com
SMTP_PASS=
SMTP_FROM_NAME="Site Name"
SMTP_FROM_EMAIL=noreply@example.com
SMTP_DEFAULT_TO=info@example.com
SMTP_CAPTURE_MODE=local
```

## Target Architecture (Phase 7)

1. **Typed Validation Schema**: Generate shared client + server validation schemas (e.g., Zod) mirroring exact required fields, email/phone/file-type/max-size rules, and conditional field visibility.
2. **Spam & Abuse Defense**:
   - Hidden honeypot field + minimum submit timing check.
   - Server-side rate limiting per IP.
   - Turnstile / reCAPTCHA v3 hook if the original site used CAPTCHA (configured via env vars, cleanly bypassable in automated local QA via test key).
3. **Database Submission Inbox**: Persist every submission into `form_submissions` (`id`, `formSlug`, `payloadJson`, `attachmentsJson`, `ipHash`, `userAgent`, `status`, `emailDelivered`, `createdAt`) and expose it inside `/admin/forms`.
4. **Email Transport & Autoresponder**:
   - Use Nodemailer (when preserving exact SMTP) or Resend/Postmark/SES SDK (when chosen in Phase 2).
   - Replicate both the primary admin notification email (`Reply-To` set to submitter email) AND any secondary customer autoresponder (`_mail_2`).
5. **Safe QA Capture Mode**:
   - When `SMTP_CAPTURE_MODE=local`, write every outgoing email envelope (to, from, replyTo, subject, html, text, attachments) to `.wpreplica/tmp/mail-capture.jsonl` (or forward to local Mailpit `localhost:1025`) instead of external SMTP.
   - `wpreplica-judge` inspects the captured email payload during Judge Gate #4 to verify 100% delivery accuracy with zero real-world spam.
6. **EU / GDPR Mandatory `[acceptance]` Checkboxes**:
   - Contact Form 7 and European corporate forms frequently require a privacy/GDPR consent checkbox (`[acceptance]`, `privacyAccepted`, `rgpd`, etc.). The default payload in `wpreplica-judge --mode forms` omits that field and will legitimately receive HTTP `400`/`422`.
   - Always pass `--valid-payload-json` including the acceptance checkbox when running Judge Gate #4 (or allow omitting it only on dedicated programmatic test endpoints when appropriate):
   ```bash
   wpreplica-judge --mode forms --local "http://localhost:3000" \
     --form-path "/api/forms/contact" \
     --valid-payload-json '{"name":"WPReplica QA","email":"qa@example.test","message":"Phase 7 check","acceptance":true}' \
     --honeypot-field "website" \
     --smtp-capture-file ".wpreplica/tmp/mail-capture.jsonl" \
     --phase 7 --verdict-out ".wpreplica/reports/phase-7-verdict.json"
   ```
