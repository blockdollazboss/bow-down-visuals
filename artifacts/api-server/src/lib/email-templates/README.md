# Supabase Auth email templates — Bow Down Visuals design system

The auth emails (signup confirmation, password reset, magic link, invite,
email change) are sent by **Supabase Auth**, not by the api-server — their
templates live in the Supabase dashboard. The files in this folder are the
dashboard-ready versions of the mini-website email design (owner-approved
Nov 12, 2026, upgrading the Nov 7 + Nov 11, 2026 company-theme design),
generated from the source-of-truth builders in `../email-templates.ts`.
Do not hand-edit the `.html` files — edit the builder and regenerate
(`email-templates.test.ts` fails if a file drifts from its builder).

> **Status:** the Nov 12 mini-website files **were pasted into the live
> Supabase dashboard on Nov 12, 2026** and verified with a delivered
> proof send. That proof caught one defect — Gmail ignores the
> negative-margin straddle, so the hero lockup rendered below the
> marble banner instead of overlapping it — and the hero is now a
> single composite image with the straddle baked in (see
> `EMAIL_HERO_COMPOSITE_URLS` in `../email.ts`). **This branch's
> composite-hero revision must be re-pasted into the dashboard after
> it lands**; until then the dashboard sends the pre-composite
> revision of this same design.
>
> **Sign-off revision (owner ruling Nov 12, 2026, ~13:19 EST):** the
> closing sign-off and signature plate were corrected everywhere —
> the sign-off now reads "— Bow Down Visuals" over "Your host ·
> Thy Cheat Code", the signature plate's big line is "BOW DOWN
> VISUALS" over "Your host · Thy Cheat Code", and the signature
> image is the REAL LOGO LOCKUP for the email's theme
> (`EMAIL_SIGNATURE_LOCKUP_URLS` in `../email.ts`). This ruling
> supersedes the same morning's F6 King-only signature mark, which
> is retired. **This sign-off revision must be re-pasted into the
> dashboard after it lands** (it rides the same re-paste as the
> composite-hero revision above).

## How to apply (dashboard step — owner/admin)

Supabase Dashboard → **Authentication → Email Templates**, one template
at a time: set the subject below, replace the body with the matching
file's full contents, save.

| Dashboard template | File | Subject |
|---|---|---|
| Confirm signup | `confirm-signup.html` | Confirm your email — welcome to Bow Down Visuals |
| Reset password | `reset-password.html` | Reset your Bow Down Visuals password |
| Magic Link | `magic-link.html` | Your Bow Down Visuals sign-in link |
| Invite user | `invite.html` | You've been invited to Bow Down Visuals |
| Change email address | `change-email.html` | Confirm your new email address — Bow Down Visuals |

## Rules baked into these files

- **Merge variables are Supabase's own and unchanged** — `{{ .ConfirmationURL }}`
  drives every action button and fallback link; `{{ .Token }}` (magic link)
  and `{{ .NewEmail }}` (change email) render exactly as before the redesign.
  Presentation only; no flow, trigger, or token behavior changes.
- **The design** is the mini-website pair's LIGHT (Ivory) member, fixed:
  a dashboard-pasted template has no send-time code, so it cannot take
  part in the per-customer theme rotation the server-sent families
  run (see `../email-theme-rotation.ts`). The frame is the same one
  `emailShell` renders, composed from the shared builders in
  `../email.ts`: site header/nav (brand, Studio / The World, one
  MY ACCOUNT pill — no Join List pill), marble King hero (ONE
  composite foreground image: the tall golden stone banner with
  the light lockup baked in at 240px, straddling the band — whole,
  never cropped, never the app icon, no
  emoji anywhere in the family), the gold hairline stack, a slim
  info strip, the template's own title + body, the Create → Brand →
  Promote → Get Paid step strip, the themed closing signature (the
  real logo lockup at 160px beside the plate — restored by the
  owner's Nov 12, 2026 ruling, superseding the morning's King-only
  signature mark), a
  3-column sitemap footer, and a 30px marble strip
  at the foot — marble is a splash only, never a ground.
- **Client-proofing:** every surface carries its own explicit
  background (page, band fallback, panel, signature plate), so the
  template renders as designed on light and dark client canvases.
- The hero composite and the signature lockup are hosted assets on
  the theme-asset branch (`EMAIL_HERO_COMPOSITE_URLS` /
  `EMAIL_SIGNATURE_LOCKUP_URLS` in `../email.ts`): the composite is
  built from the approved design's hosted light lockup export
  (`EMAIL_LOGO_LIGHT_URL`, from `public/logo-light.webp`), and the
  signature image IS the theme's transparent lockup master
  (`logo-email-light-transparent.png` here; the dark sends use the
  dark master); if the lockup ever changes, rebuild the composite
  from it and re-publish both.
