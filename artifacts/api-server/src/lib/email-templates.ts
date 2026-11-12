/**
 * Supabase Auth email templates — the auth family (signup confirmation,
 * password reset, magic link, invite, email change) is sent by Supabase
 * Auth, NOT by this server, so these templates live in the Supabase
 * dashboard (Authentication → Email Templates), not in a send path here.
 *
 * This module is the source of truth: each builder returns the exact
 * subject + full HTML document for one dashboard template, carrying
 * Supabase's own merge variables ({{ .ConfirmationURL }} etc.) verbatim —
 * behavior is unchanged, only the presentation is rebuilt to the house
 * design system (see email.ts). The rendered documents are also checked
 * in as standalone files under lib/email-templates/*.html for direct
 * paste-in; email-templates.test.ts pins files ↔ builders so they can
 * never drift apart silently.
 *
 * The markup is composed from the very same mini-website frame
 * builders emailShell uses (site header/nav, marble King hero, info
 * strip, step strip, sitemap footer, foot strip — Nov 12, 2026
 * design) but is fully static: a dashboard template cannot call
 * our code at send time, so it ships as ONE fixed member of the
 * design pair — the LIGHT (Ivory) send (golden marble, ivory panel,
 * light lockup in the crest and the signature alike). Theme rotation
 * (dark, light, dark, light per customer) applies to the server-sent
 * families, whose code resolves a theme per recipient; a pasted
 * dashboard template has no send-time code, so it cannot rotate —
 * the light member is its honest fixed form, and its body copy's
 * EMAIL_COLORS tokens are the light-surface tokens by design.
 * The color-scheme metas declare "light" only for the same reason:
 * declaring "dark" too would invite dark-mode clients to invent
 * an inversion of this fixed ivory design.
 */
import {
  EMAIL_COLORS,
  EMAIL_GOLD_GRADIENT,
  EMAIL_THEME_COLORS,
  emailFootStripHtml,
  emailHeroHtml,
  emailInfoStripHtml,
  emailSignatureHtml,
  emailSiteHeaderHtml,
  emailSitemapFooterHtml,
  emailStepStripHtml,
} from "./email";

const SERIF = "Georgia,'Times New Roman',Times,serif";
const SANS =
  "-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,Helvetica,Arial,sans-serif";
const SITE = "https://bowdownvisuals.com";
const C = EMAIL_COLORS;

function authButton(href: string, label: string): string {
  /* Same primary-CTA treatment as emailButton (email.ts): the gold
     gradient over the flat house gold fallback, centered in its
     column (align + auto margins — the delivered Nov 12, 2026
     confirmation rendered the uncentered table flush left under
     its centered headline). */
  return `<table role="presentation" align="center" cellpadding="0" cellspacing="0" border="0" style="margin:8px auto 4px;"><tr><td align="center" bgcolor="${EMAIL_THEME_COLORS.goldButton}" style="border-radius:10px;background:${EMAIL_THEME_COLORS.goldButton};background:${EMAIL_GOLD_GRADIENT};"><a href="${href}" style="display:inline-block;padding:16px 38px;font-family:${SANS};font-size:16px;font-weight:700;letter-spacing:0.2px;color:${EMAIL_THEME_COLORS.buttonInk};text-decoration:none;border-radius:10px;">${label}</a></td></tr></table>`;
}

function authDetailBox(innerHtml: string): string {
  /* Same rule as emailDetailBox (email.ts): the box is a light surface,
     so it declares its own text colour — uncoloured content inherits the
     box's dark body token, never a shell colour. */
  return `<div style="background:${C.box};border:1px solid ${C.boxBorder};border-radius:10px;padding:18px 20px;margin:0 0 18px;color:${C.body};">${innerHtml}</div>`;
}

/** Static LIGHT twin of emailShell for dashboard-pasted templates —
    the same shared frame builders, the fixed site base, Ivory only. */
function authShell(title: string, bodyHtml: string, preheader: string): string {
  const t = EMAIL_THEME_COLORS.light;
  return `<!DOCTYPE html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="color-scheme" content="light"><meta name="supported-color-schemes" content="light"><title>${title}</title></head>
<body style="margin:0;padding:0;background:${t.page};">
<div style="display:none;max-height:0;overflow:hidden;mso-hide:all;font-size:1px;line-height:1px;color:${t.page};">${preheader}</div>
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="background:${t.page};">
<tr><td align="center" style="padding:28px 12px;">
<table role="presentation" width="620" cellpadding="0" cellspacing="0" border="0" style="width:100%;max-width:620px;background:${t.panel};border:1px solid ${t.frameLine};border-radius:14px;">
${emailSiteHeaderHtml("light", SITE)}
${emailHeroHtml("light")}
${emailInfoStripHtml("light")}
<tr><td style="padding:24px 42px 0;">
<div style="font-family:${SERIF};font-size:32px;line-height:1.25;font-weight:700;color:${t.ink};text-align:center;">${title}</div>
</td></tr>
<tr><td bgcolor="${t.panel}" style="background:${t.panel};padding:14px 42px 6px;font-family:${SANS};font-size:15px;line-height:1.65;color:${t.body};">
${bodyHtml}
</td></tr>
${emailStepStripHtml("light")}
<tr><td style="padding:26px 42px 0;">
<div style="font-family:${SERIF};font-style:italic;font-size:16px;color:${t.goldText};">— Thy Cheat Code</div>
<div style="font-family:${SANS};font-size:12px;color:${t.muted};margin-top:3px;">Your host at Bow Down Visuals</div>
</td></tr>
<tr><td style="padding:18px 42px 0;">
${emailSignatureHtml("light")}
</td></tr>
<tr><td style="height:26px;line-height:26px;font-size:0;">&nbsp;</td></tr>
${emailSitemapFooterHtml("light", SITE)}
${emailFootStripHtml("light")}
</table>
</td></tr>
</table>
</body></html>`;
}

/**
 * Small-print fallback link under the gold button (never the naked
 * primary). TIDY by construction (owner-named defect, Nov 12, 2026:
 * in the delivered confirmation the raw verify URL printed as one
 * giant wrapped token-soup line): the label sits on its own line
 * and the URL gets its own small-print (11px) line inside the house
 * detail box, with BOTH email-safe wrapping controls
 * (word-break:break-all + overflow-wrap:anywhere) on the wrapper
 * and the anchor — clients honor one or the other. The URL itself
 * is byte-intact in href and text alike; only its presentation is
 * contained.
 */
function fallbackLink(url: string): string {
  return `<p style="margin:14px 0 0;color:${C.muted};font-size:12px;line-height:1.6;">Button not working? Paste this link into your browser:</p>
<p style="margin:6px 0 0;background:${C.box};border:1px solid ${C.boxBorder};border-radius:8px;padding:10px 12px;font-size:11px;line-height:1.5;word-break:break-all;overflow-wrap:anywhere;"><a href="${url}" style="color:${C.goldDeep};text-decoration:underline;word-break:break-all;overflow-wrap:anywhere;">${url}</a></p>`;
}

interface AuthEmailTemplate {
  /** Dashboard file name (lib/email-templates/<file>). */
  file: string;
  /** Recommended subject line to set in the dashboard. */
  subject: string;
  html: string;
}

function confirmSignupTemplate(): AuthEmailTemplate {
  const url = "{{ .ConfirmationURL }}";
  return {
    file: "confirm-signup.html",
    subject: "Confirm your email — welcome to Bow Down Visuals",
    html: authShell(
      "One last step — confirm it's you",
      `<p style="margin:0 0 12px;">Welcome to Bow Down Visuals. Tap the button below to confirm this email address and finish signing up — then the whole studio is yours: make it, brand it, promote it, sell it, all in one place.</p>
${authButton(url, "Confirm email address")}
${fallbackLink(url)}
<p style="margin:14px 0 0;color:${C.muted};font-size:12px;">Didn't sign up for Bow Down Visuals? Ignore this email — nothing happens without the tap.</p>`,
      "Confirm your email address to finish signing up for Bow Down Visuals.",
    ),
  };
}

function resetPasswordTemplate(): AuthEmailTemplate {
  const url = "{{ .ConfirmationURL }}";
  return {
    file: "reset-password.html",
    subject: "Reset your Bow Down Visuals password",
    html: authShell(
      "Reset your password",
      `<p style="margin:0 0 12px;">Somebody asked to reset the password for this Bow Down Visuals account. If that was you, tap below — the link takes you straight to setting a new one.</p>
${authButton(url, "Set a new password")}
${fallbackLink(url)}
<p style="margin:14px 0 0;color:${C.muted};font-size:12px;">Didn't ask? Ignore this email — your password stays exactly as it is.</p>`,
      "Set a new password for your Bow Down Visuals account.",
    ),
  };
}

function magicLinkTemplate(): AuthEmailTemplate {
  const url = "{{ .ConfirmationURL }}";
  return {
    file: "magic-link.html",
    subject: "Your Bow Down Visuals sign-in link",
    html: authShell(
      "Your sign-in link",
      `<p style="margin:0 0 12px;">Tap below to sign in to Bow Down Visuals — no password needed. The link works once, so use it now.</p>
${authButton(url, "Sign in to Bow Down Visuals")}
${authDetailBox(`<div style="color:${C.muted};font-size:12px;letter-spacing:2px;text-align:center;">OR ENTER THIS CODE</div><div style="color:${C.goldDeep};font-weight:700;font-size:24px;letter-spacing:3px;text-align:center;margin-top:6px;">{{ .Token }}</div>`)}
${fallbackLink(url)}
<p style="margin:14px 0 0;color:${C.muted};font-size:12px;">Didn't ask to sign in? Ignore this email — nobody gets in without it.</p>`,
      "Tap to sign in to Bow Down Visuals — no password needed.",
    ),
  };
}

function inviteTemplate(): AuthEmailTemplate {
  const url = "{{ .ConfirmationURL }}";
  return {
    file: "invite.html",
    subject: "You've been invited to Bow Down Visuals",
    html: authShell(
      "You've been invited",
      `<p style="margin:0 0 12px;">You've been invited to join Bow Down Visuals — the studio where creators make, brand, promote, and sell in one place. Tap below to accept and set up your account.</p>
${authButton(url, "Accept the invite")}
${fallbackLink(url)}
<p style="margin:14px 0 0;color:${C.muted};font-size:12px;">Not expecting this? You can ignore it — the invite expires on its own.</p>`,
      "Accept your invite to Bow Down Visuals.",
    ),
  };
}

function changeEmailTemplate(): AuthEmailTemplate {
  const url = "{{ .ConfirmationURL }}";
  return {
    file: "change-email.html",
    subject: "Confirm your new email address — Bow Down Visuals",
    html: authShell(
      "Confirm your new email",
      `<p style="margin:0 0 12px;">You asked to change the email on your Bow Down Visuals account to <strong style="color:${C.goldDeep};">{{ .NewEmail }}</strong>. Tap below to confirm the switch.</p>
${authButton(url, "Confirm new email")}
${fallbackLink(url)}
<p style="margin:14px 0 0;color:${C.muted};font-size:12px;">Didn't ask for this? Ignore this email and your address stays unchanged.</p>`,
      "Confirm the new email address for your Bow Down Visuals account.",
    ),
  };
}

export const AUTH_EMAIL_TEMPLATES: AuthEmailTemplate[] = [
  confirmSignupTemplate(),
  resetPasswordTemplate(),
  magicLinkTemplate(),
  inviteTemplate(),
  changeEmailTemplate(),
];
