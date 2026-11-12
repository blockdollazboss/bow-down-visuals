/**
 * Central transactional email helper (Resend).
 *
 * Fail-open by design: if RESEND_API_KEY is not configured, sends are
 * skipped with a warning log and { sent: false, reason: "no-provider" }.
 * Email must NEVER throw and NEVER break the request that triggered it
 * (purchases, invites, payouts all continue without the email).
 *
 * Env:
 *   RESEND_API_KEY  — Resend API key (secret; set on Render, never in chat)
 *   EMAIL_FROM      — sender address, default noreply@bowdownvisuals.com
 */
import { Resend } from "resend";
import { logger } from "./logger.js";
import {
  recordEmailThemeSent,
  resolveEmailThemeForRecipient,
  type EmailTheme,
} from "./email-theme-rotation.js";

export type { EmailTheme } from "./email-theme-rotation.js";

const RESEND_API_KEY = process.env.RESEND_API_KEY ?? "";
const EMAIL_FROM = process.env.EMAIL_FROM ?? "noreply@bowdownvisuals.com";

/** Display name every house send carries. Mail from this platform is
    Thy Cheat Code speaking — a bare address reads as a robot. */
export const EMAIL_FROM_NAME = "Thy Cheat Code";

/**
 * Compose the From header. If the configured value already carries a
 * display name ("Some Name <addr>") it is respected untouched; a bare
 * address gets the house name. (Staging's EMAIL_FROM is a bare address,
 * which is why sends arrived with no sender name at all.)
 */
export function houseFromAddress(raw: string): string {
  const value = raw.trim();
  if (value.includes("<")) return value;
  return `${EMAIL_FROM_NAME} <${value}>`;
}

/**
 * The brand mark rendered in the email header: the owner's REAL logo —
 * the full illustrated lockup (King Shark over the BOW DOWN VISUALS
 * banner, "THE CONTENT CREATOR'S CHEAT CODE"), exported from
 * public/logo-static.webp as public/logo-email.png (600×600). The app
 * icon (public/icon-192.png) is NOT the logo and must never stand in
 * for it. Also NOT an emoji: mail clients render a raw 🦈 as a stock
 * cartoon shark, which is how a stock graphic ended up in the owner's
 * inbox.
 *
 * The URL must be absolute and anonymously reachable by mail clients.
 * bowdownvisuals.com is suspended-dark until launch (503) and the
 * staging host is password-gated (401), so the asset lives in its
 * PERMANENT home: the R2 media bucket alongside the rest of the site's
 * media, as logo-email.png (600×600, the same export as the repo file
 * artifacts/bow-down-visuals/public/logo-email.png, sha256 1c583113…).
 * It previously served from the owner's public repo via the jsDelivr
 * CDN (@main) as an interim home; that default retired in the R2 flip
 * (Oct 26, 2026). The EMAIL_LOGO_URL env var still overrides this
 * default when set.
 */
export const EMAIL_LOGO_URL =
  process.env.EMAIL_LOGO_URL ??
  "https://pub-424304b1e8d24fa28e3a072be022c74b.r2.dev/logo-email.png";

/**
 * The LIGHT send's lockup: the light-theme export of the same full
 * illustrated lockup (from public/logo-light.webp), hosted in the
 * approved automatic-email design (artifact
 * "automatic-emails-company-theme", owner-approved Nov 7 + Nov 11,
 * 2026 — its exported template carries this exact hosted asset).
 * The EMAIL_LOGO_LIGHT_URL env var overrides it, mirroring
 * EMAIL_LOGO_URL. The dark send keeps EMAIL_LOGO_URL above (the
 * permanent R2 home of the dark lockup) — same artwork family, the
 * dark email export of public/logo-static.webp.
 */
export const EMAIL_LOGO_LIGHT_URL =
  process.env.EMAIL_LOGO_LIGHT_URL ??
  "https://cdn.jsdelivr.net/gh/blockdollazboss/bow-down-visuals@theme-asset/theme/logo-email-light-transparent.png";

/** The lockup a themed send carries — dark logo on the dark send,
    light logo on the light send, header crest and signature alike. */
export function emailLogoUrlForTheme(theme: EmailTheme): string {
  return theme === "dark" ? EMAIL_LOGO_URL : EMAIL_LOGO_LIGHT_URL;
}

/**
 * The marble splash stones, exactly as the approved design's export
 * carries them (same hosted masters the Brevo sends use): black
 * marble for the dark send, golden marble for the light send. The
 * stone appears ONLY in the hero (baked into the composite —
 * EMAIL_HERO_COMPOSITE_URLS below) and the 30px foot strip (these
 * URLs) — a splash, never a ground or a frame.
 *
 * The foot URLs are the masters' purpose-cropped foot banners
 * (marble-*-banner-foot.jpg, 1200×60 — the strip's own 20:1 ratio,
 * veining defined at strip height). The wide v3 masters they
 * replace read as pale straw streaks when squashed into 30px (the
 * Nov 12, 2026 phone-width check of the delivered email).
 */
export const EMAIL_MARBLE_URLS: Record<EmailTheme, string> = {
  dark: "https://cdn.jsdelivr.net/gh/blockdollazboss/bow-down-visuals@theme-asset/theme/marble-black-banner-foot.jpg",
  light: "https://cdn.jsdelivr.net/gh/blockdollazboss/bow-down-visuals@theme-asset/theme/marble-gold-banner-foot.jpg",
};

export function emailMarbleUrlForTheme(theme: EmailTheme): string {
  return EMAIL_MARBLE_URLS[theme];
}

/**
 * The HERO composite (Nov 12, 2026, delivered-proof fix): the tall
 * pre-cropped marble banner (the masters' marble-*-banner-tall.jpg,
 * 1200×236) with the theme's full 240px lockup BAKED INTO it as ONE
 * image (1200×618) at the exact owner-approved promo v7 geometry —
 * the lockup straddles the band by 68px, the rest floating on the
 * theme's panel ground, which the composite paints itself.
 *
 * Why a composite instead of the banner <img> + a lockup pulled up
 * over it by a negative top margin: the delivered proof run of
 * Nov 12, 2026 (a real confirmation email read in a real Gmail
 * inbox) showed Gmail IGNORES negative margins — the lockup seated
 * itself entirely below the band and the approved overlapping hero
 * flattened into three stacked bands. Baking the straddle into a
 * single image is the only construction no client can flatten:
 * every inbox renders the approved geometry pixel-for-pixel.
 * Hosted on the same jsDelivr theme-asset permanent home as the
 * stones above (theme-asset branch, verified live). The foot strip
 * keeps EMAIL_MARBLE_URLS — it is already the slim splash the
 * design wants at the foot.
 */
export const EMAIL_HERO_COMPOSITE_URLS: Record<EmailTheme, string> = {
  dark: "https://cdn.jsdelivr.net/gh/blockdollazboss/bow-down-visuals@theme-asset/theme/hero-lockup-black.jpg",
  light: "https://cdn.jsdelivr.net/gh/blockdollazboss/bow-down-visuals@theme-asset/theme/hero-lockup-gold.jpg",
};

export function emailHeroCompositeUrlForTheme(theme: EmailTheme): string {
  return EMAIL_HERO_COMPOSITE_URLS[theme];
}

/**
 * The SIGNATURE image (owner ruling Nov 12, 2026, ~13:19 EST —
 * supersedes this morning's F6 King-only signature mark): the
 * REAL LOGO LOCKUP for the email's theme, in the same 160px slot.
 * The owner ordered the full lockup back in the closing signature
 * ("Get it fixed everywhere"), so the King-only cropped mark
 * (signature-king-*.png) is retired from this slot and its
 * constant is removed — no other consumer existed. Both lockups
 * are the theme-asset branch's 880×880 transparent masters,
 * verified live before wiring (jsDelivr HTTP 200: light
 * 1,169,755 bytes, dark 1,004,061 bytes, Nov 12, 2026).
 */
export const EMAIL_SIGNATURE_LOCKUP_URLS: Record<EmailTheme, string> = {
  dark: "https://cdn.jsdelivr.net/gh/blockdollazboss/bow-down-visuals@theme-asset/theme/logo-email-dark-transparent.png",
  light: "https://cdn.jsdelivr.net/gh/blockdollazboss/bow-down-visuals@theme-asset/theme/logo-email-light-transparent.png",
};

export function emailSignatureLockupUrlForTheme(theme: EmailTheme): string {
  return EMAIL_SIGNATURE_LOCKUP_URLS[theme];
}

let client: Resend | null = null;
function getClient(): Resend | null {
  if (!RESEND_API_KEY) return null;
  if (!client) client = new Resend(RESEND_API_KEY);
  return client;
}

/** True when a provider key is configured. Safe to call at boot. */
export function isEmailConfigured(): boolean {
  return RESEND_API_KEY.length > 0;
}

interface SendEmailOpts {
  to: string | string[];
  subject: string;
  html: string;
  text?: string;
  replyTo?: string;
  /** Provider tags (Resend carries them back on webhook events, which
     is one of the joins the engagement recorder uses). */
  tags?: Array<{ name: string; value: string }>;
  /** Extra RFC headers (e.g. List-Unsubscribe for bulk/list mail). */
  headers?: Record<string, string>;
  /**
   * Theme-rotation bookkeeping: when both are set and the send is
   * VERIFIED sent, the customer's rotation flips past `theme`
   * (see lib/email-theme-rotation.ts). A failed or skipped send
   * records nothing, so a retry keeps its assigned theme.
   */
  theme?: EmailTheme;
  themeRecipient?: string;
}

export interface SendEmailResult {
  sent: boolean;
  id?: string;
  reason?: string;
}

function isValidEmail(email: string): boolean {
  return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email.trim());
}

export async function sendEmail(opts: SendEmailOpts): Promise<SendEmailResult> {
  const to = (Array.isArray(opts.to) ? opts.to : [opts.to])
    .map((e) => e.trim())
    .filter((e) => e.length > 0 && isValidEmail(e));

  if (to.length === 0) {
    logger.warn({ subject: opts.subject }, "[email] skipped: no valid recipient");
    return { sent: false, reason: "no-recipient" };
  }

  const resend = getClient();
  if (!resend) {
    logger.warn(
      { to, subject: opts.subject },
      "[email] skipped: RESEND_API_KEY not configured (fail-open)"
    );
    return { sent: false, reason: "no-provider" };
  }

  try {
    const { data, error } = await resend.emails.send({
      from: houseFromAddress(EMAIL_FROM),
      to,
      subject: opts.subject,
      html: opts.html,
      ...(opts.text ? { text: opts.text } : {}),
      ...(opts.replyTo ? { replyTo: opts.replyTo } : {}),
      ...(opts.tags && opts.tags.length > 0 ? { tags: opts.tags } : {}),
      ...(opts.headers ? { headers: opts.headers } : {}),
    });
    if (error) {
      logger.warn({ to, subject: opts.subject, error }, "[email] provider error (fail-open)");
      return { sent: false, reason: "provider-error" };
    }
    logger.info({ to, subject: opts.subject, id: data?.id }, "[email] sent");
    if (opts.theme && opts.themeRecipient) {
      /* Verified sent — the ONLY moment a customer's theme flips. */
      void recordEmailThemeSent(opts.themeRecipient, opts.theme).catch(
        () => undefined,
      );
    }
    return { sent: true, id: data?.id };
  } catch (err) {
    // Never throw — email must not break the triggering request.
    logger.warn({ to, subject: opts.subject, err }, "[email] exception (fail-open)");
    return { sent: false, reason: "exception" };
  }
}

/**
 * ── Bow Down Visuals email design system ───────────────────────────────────
 *
 * MINI-WEBSITE DESIGN (owner-approved Nov 12, 2026 — artifact
 * "email-template-company-theme" rebuilt as a mini website and
 * approved by the owner in his Business chat: "now thats nice we
 * have to upgrade all of our emails"; frame geometry + palette taken
 * from that artifact and from the email masters it produced,
 * goals/new-year-promo-list-stack/files/email-template-master.html
 * v6). Every automatic email is a 620px table shell that reads like
 * a little website, in order: a SITE HEADER/NAV (brand line +
 * tagline + Studio / The World links and a single MY ACCOUNT pill —
 * transactional readers already have accounts, so the promo's Join
 * List pill never appears here), a marble KING HERO (a tall
 * pre-cropped stone banner, 620×118, as a foreground image layer +
 * the full illustrated lockup at the ruled email size, 240px,
 * STRADDLING the band — 68px over the stone, the rest floating on
 * the panel below; never cropped, never boxed, never the app icon,
 * never an emoji),
 * the masters' gold hairline stack, a slim INFO STRIP, the email's
 * own title + body in their unchanged slot, the CREATE → BRAND →
 * PROMOTE → GET PAID step strip, the closing SIGNATURE whose lockup
 * matches the send, a 3-column SITEMAP FOOTER, and a slim 30px
 * stone strip at the foot. Marble is a splash only (~15%): hero
 * strip + foot strip, as foreground <img> layers with flat bgcolor
 * fallbacks — no marble ground, no marble frames, no text on the
 * stone.
 *
 * PROMO-ONLY BLOCKS STAY OUT of transactional mail by design: no
 * Inside the Studio card grid, no Starter Pack 10+10 panel, no
 * claim buttons, no promo headline/dual-CTA hero copy — those
 * belong to the promo master the Business side sends. The info
 * strip's cells are the design's own words, member-true: the
 * launch date, the profile-is-your-website spotlight line, and
 * The World line — no offers, no figures.
 *
 * PHONE WIDTH: the approved design stacks its header at ≤560px
 * (brand on its own line, nav centered below, pill on one line
 * inside the card). Email clients strip <style> blocks and media
 * queries, so the shell gets the same result BY CONSTRUCTION —
 * the header is stacked rows at every width, exactly as the
 * owner's own email master v6 builds it.
 *
 * BOTH THEMES, AS A DESIGNED PAIR (not an inversion): MIDNIGHT
 * (dark — black marble, near-black panel, warm gold) and IVORY
 * (light — golden marble, ivory panel; its site header bar stays
 * the design's deep-brown bar in both themes). Which theme a
 * customer gets alternates per customer in strict rotation
 * (dark, light, dark, light — lib/email-theme-rotation.ts); callers
 * resolve the theme for their recipient and pass it to emailShell,
 * or use emailShellForRecipient(). With no theme passed, the shell
 * renders LIGHT — the token-native theme every existing call-site
 * body (EMAIL_COLORS below) was written against.
 *
 * Client-proofing choice: every surface carries its own explicit
 * background (page, header bar, strip, panel, plate, footer,
 * signature plate), so a themed send renders as designed on light
 * and dark client canvases alike — no reliance on client dark-mode
 * behaviour.
 *
 * Contrast (email-theme-truth.test.ts): every shell text token in
 * EMAIL_THEME_COLORS clears WCAG AA (≥4.5:1) on the surface it sits
 * on, in BOTH themes — the Nov 12 frame tokens included (header,
 * info strip, step plate, sitemap footer pairs are pinned there);
 * the shared EMAIL_COLORS body tokens below keep their Oct 30,
 * 2026 AA pins on the light panel and the detail box. Call-site
 * body copy follows the same split (completed in the
 * email-company-theme-2 follow-on): accents placed DIRECTLY on the
 * panel ride the themed EMAIL_THEME_COLORS tokens (muted / goldText)
 * of the send's theme, while accents inside the ivory detail box
 * keep the EMAIL_COLORS box tokens — correct on ivory in both
 * themes. Every customer send resolves its recipient's theme
 * (emailShellForRecipient or a builder's theme param); the one
 * deliberate exception is internal operator mail (the DMCA alert,
 * signoff: false), which is not a customer send and renders in the
 * light theme, where its accents are AA-pinned.
 */

/** Palette tokens shared by the shell and call-site email bodies. */
export const EMAIL_COLORS = {
  /** Deep warm black of the outer canvas. */
  canvas: "#12100b",
  /** Black-marble header band. */
  band: "#0c0a07",
  bandBorder: "#2b2416",
  /** Golden-marble ivory of the body card. */
  card: "#faf7f0",
  cardBorder: "#e2d3a7",
  /** Inset detail box (receipts, amounts, codes) on the card. */
  box: "#f3ecdb",
  boxBorder: "#d9c68d",
  /** Main text on the card. */
  ink: "#221c0e",
  /** Secondary text on the card. */
  body: "#4a4230",
  /** Muted small print on the card. (≥4.5:1 on card AND box.) */
  muted: "#71644a",
  /** Antique gold — accents, links and strong text ON the ivory card.
      (≥4.5:1 on card AND box.) */
  goldDeep: "#856010",
  /** Bright gold — on the dark band/canvas, and the button fill. */
  gold: "#d4af37",
  goldDim: "#9a8c6a",
  /** Small legal print on the dark canvas footer. (≥4.5:1 on canvas.) */
  footerInk: "#8d8271",
} as const;

/**
 * Per-theme shell tokens for the mini-website design. Every text
 * token here is pinned ≥4.5:1 on its own surface by
 * email-theme-truth.test.ts. Values are the approved design's own
 * (artifact "email-template-company-theme" mini-website rebuild +
 * the v6 email master), with house-token reconciliations: the light
 * panel is the house golden-marble ivory (EMAIL_COLORS.card,
 * #faf7f0), the dark send's crest is EMAIL_LOGO_URL (the R2
 * permanent home), and the light sitemap footer's brand gold is
 * the house AA-proven goldDeep #856010 — the artifact's #926e28
 * reads 4.12:1 on the footer ground (the Oct 30, 2026
 * token-darkening precedent, same as sigName below).
 */
export const EMAIL_THEME_COLORS = {
  /** The gold of hairlines and the call-to-action fill, both themes. */
  goldHairline: "#c9a227",
  goldButton: "#c9a227",
  /**
   * The primary CTA's gold gradient (owner-approved promo v7,
   * Nov 12, 2026): linear-gradient(165deg, light, EMAIL_COLORS.gold
   * 45%, deep). The flat goldButton stays as the background-color
   * fallback for clients that ignore gradients.
   */
  goldGradientLight: "#f4de85",
  goldGradientDeep: "#a37e22",
  /** Label ink on the gold button (the approved treatment's ink —
      the promo's CTA and Join pill alike). */
  buttonInk: "#171106",
  dark: {
    /** Outer page ground. */
    page: "#0b0b0b",
    /** The one calm panel the words sit on. */
    panel: "#111111",
    ink: "#f2f2f2",
    body: "#d9d4c7",
    muted: "#a99e83",
    /** Gold for text on the panel / page (wordmark sub, links). */
    goldText: "#e9c860",
    /** Flat stone tone behind the marble images if they fail. */
    frame: "#060606",
    /** The signature plate's own ground. */
    sigBg: "#0b0b0b",
    sigName: "#e9c860",
    sigInk: "#f2f2f2",
    sigSub: "#bcbcbc",
    /** Mini-website frame (Nov 12, 2026) — card outline. */
    frameLine: "#3a2f18",
    /** Site header bar + its text (the bar is dark in both themes). */
    headBg: "#000000",
    headBrand: "#f0d47a",
    headInk: "#e9dfc4",
    headMuted: "#b8ab8a",
    /** Slim info strip under the hero. */
    stripBg: "#0f0e0a",
    stripLine: "#2e2512",
    stripValue: "#f5edd8",
    stripLabel: "#bfae87",
    /** Create → Brand → Promote → Get Paid step plate. */
    plateBg: "#121013",
    plateLine: "#8a6d1f",
    plateInk: "#e8cf7a",
    /** Sitemap footer block. */
    footBg: "#060606",
    footLine: "#3a2f18",
    footBrand: "#f0d47a",
    footHead: "#e6d9b8",
    footLink: "#bfae87",
    footMuted: "#9c8c64",
  },
  light: {
    page: "#f3ecda",
    panel: "#faf7f0",
    ink: "#241f12",
    body: "#4a4230",
    muted: "#71644a",
    goldText: "#7c5c0a",
    frame: "#e7d9b4",
    sigBg: "#faf5ea",
    /* The design export's #97700d reads 4.16:1 on this plate — the
       signature name is set in the house AA-proven goldDeep instead
       (the Oct 30, 2026 token-darkening precedent; pinned in
       email-theme-truth.test.ts). */
    sigName: "#856010",
    sigInk: "#241f12",
    sigSub: "#5d543c",
    frameLine: "#cdb87e",
    /* The Ivory send's header bar is the design's deep-brown bar —
       the dark bar is part of the design in BOTH themes, so the
       head* text tokens are the same light-on-dark pair. */
    headBg: "#241d10",
    headBrand: "#f0d47a",
    headInk: "#e9dfc4",
    headMuted: "#b8ab8a",
    stripBg: "#f8f0da",
    stripLine: "#d9c48c",
    stripValue: "#241d10",
    stripLabel: "#6d6249",
    plateBg: "#fffdf6",
    plateLine: "#b08d2e",
    plateInk: "#7a5c14",
    footBg: "#f8f0da",
    footLine: "#d9c48c",
    /* House goldDeep, AA-fixed from the artifact's #926e28 (4.12:1
       on this ground) — see the palette note above. */
    footBrand: "#856010",
    footHead: "#241d10",
    footLink: "#6d6249",
    footMuted: "#6d6249",
  },
} as const;

export type EmailThemePalette =
  (typeof EMAIL_THEME_COLORS)[EmailTheme];

const EMAIL_SERIF = "Georgia,'Times New Roman',Times,serif";
const EMAIL_SANS =
  "-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,Helvetica,Arial,sans-serif";

interface EmailShellOpts {
  /**
   * Sign-off rendered under the body. Defaults to the King's sign-off —
   * pass a string to override it, or `false` for internal mail (admin
   * alerts) that should not speak in the King's voice (no sign-off
   * line and no signature block).
   */
  signoff?: string | false;
  /** Hidden inbox preview line shown by mail clients next to the subject. */
  preheader?: string;
  /**
   * The send's theme (company-theme pair). Defaults to "light" — the
   * token-native theme; rotation-aware callers pass the theme
   * resolved for their recipient (see emailShellForRecipient).
   */
  theme?: EmailTheme;
}

/** The approved primary-CTA gradient (promo v7): light gold →
    house gold at 45% → deep gold, at 165deg. */
export const EMAIL_GOLD_GRADIENT = `linear-gradient(165deg, ${EMAIL_THEME_COLORS.goldGradientLight}, ${EMAIL_COLORS.gold} 45%, ${EMAIL_THEME_COLORS.goldGradientDeep})`;

/**
 * The approved design's rich gold call-to-action (table-based so
 * Outlook renders it too): the gold GRADIENT over the flat house
 * gold (the flat fill is the fallback background-color — clients
 * that ignore gradients, Outlook included, render the flat gold),
 * 10px radius, generous padding — one clear action per send.
 * Presentation only — `href` is used verbatim as the anchor target.
 */
export function emailButton(href: string, label: string): string {
  /* Centered in its column (align + auto margins): the approved
     design centers its CTAs — a bare table seats flush left in
     several clients (the delivered Nov 12, 2026 confirmation
     showed exactly that under its centered headline). */
  return `<table role="presentation" align="center" cellpadding="0" cellspacing="0" border="0" style="margin:8px auto 4px;"><tr><td align="center" bgcolor="${EMAIL_THEME_COLORS.goldButton}" style="border-radius:10px;background:${EMAIL_THEME_COLORS.goldButton};background:${EMAIL_GOLD_GRADIENT};"><a href="${href}" style="display:inline-block;padding:16px 38px;font-family:${EMAIL_SANS};font-size:16px;font-weight:700;letter-spacing:0.2px;color:${EMAIL_THEME_COLORS.buttonInk};text-decoration:none;border-radius:10px;">${label}</a></td></tr></table>`;
}

/**
 * The closing signature — the approved design's signature block,
 * themed to the send it rides in: its image is the theme's REAL
 * LOGO LOCKUP (EMAIL_SIGNATURE_LOCKUP_URLS, restored by the
 * owner's Nov 12, 2026 ruling — superseding the morning's
 * King-only mark), its plate is the theme's calm ground, set off
 * from the body only by a hairline gold rule above it. No marble
 * anywhere near it — the splash lives only at the email's very
 * top and foot. The lockup sits at the ruled modest size (160px),
 * floating, never boxed.
 */
export function emailSignatureHtml(theme: EmailTheme): string {
  const t = EMAIL_THEME_COLORS[theme];
  const base = baseUrlForEmail().replace(/\/$/, "");
  return `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="border-collapse:collapse;background:${t.sigBg};max-width:600px;">
<tr><td style="padding:20px 20px 0;"><div style="height:1px;background:${EMAIL_THEME_COLORS.goldHairline};font-size:0;line-height:0;">&nbsp;</div></td></tr>
<tr><td style="padding:18px 20px 22px;">
<table role="presentation" cellpadding="0" cellspacing="0" border="0" style="border-collapse:collapse;">
<tr>
<td style="vertical-align:middle;padding-right:18px;"><img src="${emailSignatureLockupUrlForTheme(theme)}" width="160" alt="Bow Down Visuals — The Content Creator's Cheat Code" style="display:block;width:160px;height:auto;border:0;"></td>
<td style="vertical-align:middle;">
<div style="font-family:${EMAIL_SERIF};font-size:23px;font-weight:700;letter-spacing:2px;color:${t.sigName};">BOW DOWN VISUALS</div>
<div style="font-family:${EMAIL_SANS};font-size:12px;font-weight:700;letter-spacing:3px;color:${t.sigInk};padding-top:5px;">Your host · Thy Cheat Code</div>
<div style="font-family:${EMAIL_SANS};font-size:13px;font-style:italic;color:${t.sigSub};padding-top:4px;">The Content Creation Cheat Code</div>
<div style="font-family:${EMAIL_SANS};font-size:13px;font-weight:700;padding-top:9px;"><a href="${base}" style="color:${t.sigName};text-decoration:none;">bowdownvisuals.com</a><span style="color:${t.sigSub};">&nbsp;&nbsp;·&nbsp;&nbsp;</span><a href="mailto:hello@bowdownvisuals.com" style="color:${t.sigName};text-decoration:none;">hello@bowdownvisuals.com</a></div>
</td>
</tr>
</table>
</td></tr>
</table>`;
}

/**
 * Gold-bordered inset box for receipts / amounts / codes / report details.
 * The box is a LIGHT surface (ivory) in BOTH themes, so it declares its
 * own text colour: content without an explicit colour inherits the box's
 * dark body token — never the shell's themed body colour, which is
 * near-white in the Midnight send and would vanish on the ivory box
 * (the Nov 12, 2026 receipt-card defect: byline + Paid lines invisible
 * in the dark send). Lines inside still set their own box tokens
 * (goldDeep / muted / ink) where they carry them.
 */
export function emailDetailBox(innerHtml: string): string {
  return `<div style="background:${EMAIL_COLORS.box};border:1px solid ${EMAIL_COLORS.boxBorder};border-radius:10px;padding:18px 20px;margin:0 0 18px;color:${EMAIL_COLORS.body};">${innerHtml}</div>`;
}

/**
 * ── Mini-website frame sections ────────────────────────────────────────────
 * The frame the Nov 12, 2026 mini-website design wraps around every
 * automatic email, built as email-safe tables + inline styles (no
 * <style> block, no media queries — the header stacks BY
 * CONSTRUCTION, the way the owner's email master v6 builds it).
 * emailShell composes these around the send's own title + body; the
 * static Supabase auth family (lib/email-templates.ts) composes the
 * very same builders, so the two can never drift into different
 * frames. `base` is the site's public base URL (no trailing slash).
 */

/** Site header/nav: brand line, tagline, then the nav row — Studio,
    The World, and the single account pill (transactional readers
    already have accounts; the promo's Join List pill stays out). */
export function emailSiteHeaderHtml(theme: EmailTheme, base: string): string {
  const t = EMAIL_THEME_COLORS[theme];
  /* The header cell opens the card: it carries the card's top
     corner radius itself, so its square dark ground can never poke
     past the card table's rounded gold border as corner notches
     (the Nov 12, 2026 phone-width proof defect). */
  return `<tr><td bgcolor="${t.headBg}" style="background:${t.headBg};padding:18px 20px 14px;border-top-left-radius:14px;border-top-right-radius:14px;">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0">
<tr><td align="center" style="font-family:${EMAIL_SERIF};font-size:15px;font-weight:700;letter-spacing:4px;color:${t.headBrand};">BOW DOWN VISUALS</td></tr>
<tr><td align="center" style="padding-top:5px;font-family:${EMAIL_SANS};font-size:9px;font-weight:700;letter-spacing:3px;color:${t.headMuted};">THE CONTENT CREATOR'S CHEAT CODE</td></tr>
<tr><td align="center" style="padding-top:13px;font-family:${EMAIL_SANS};font-size:12px;letter-spacing:2px;color:${t.headMuted};">
<a href="${base}" style="color:${t.headInk};text-decoration:none;">STUDIO</a>
&nbsp;&nbsp;&middot;&nbsp;&nbsp;
<a href="${base}/world" style="color:${t.headInk};text-decoration:none;">THE WORLD</a>
&nbsp;&nbsp;&middot;&nbsp;&nbsp;
<a href="${base}/dashboard" style="display:inline-block;background:${EMAIL_THEME_COLORS.goldButton};color:${EMAIL_THEME_COLORS.buttonInk};font-weight:700;letter-spacing:1px;text-decoration:none;padding:7px 16px;border-radius:999px;white-space:nowrap;">MY ACCOUNT</a>
</td></tr>
</table>
</td></tr>`;
}

/**
 * Marble King hero — the owner-approved promo v7 geometry (Nov 12,
 * 2026 hero-parity fix) carried as ONE composite image (Nov 12,
 * 2026 delivered-proof fix; see EMAIL_HERO_COMPOSITE_URLS): the
 * tall marble banner with the theme's full lockup baked in at the
 * ruled email size (240px), STRADDLING the band — 68px over the
 * stone, the rest floating on the panel ground the composite
 * paints — then the masters' gold hairline stack (3px gold / 3px
 * ground / 1px gold). A single foreground <img>: no negative
 * margins for a client to ignore (Gmail ignored them in the
 * delivered proof and flattened the hero), no CSS background.
 */
export function emailHeroHtml(theme: EmailTheme): string {
  const t = EMAIL_THEME_COLORS[theme];
  const hero = emailHeroCompositeUrlForTheme(theme);
  return `<tr><td bgcolor="${t.frame}" style="background:${t.frame};padding:0;font-size:0;line-height:0;"><img src="${hero}" width="620" alt="Bow Down Visuals — The Content Creator's Cheat Code" style="display:block;width:100%;height:auto;border:0;"></td></tr>
<tr><td bgcolor="${EMAIL_THEME_COLORS.goldHairline}" style="background:${EMAIL_THEME_COLORS.goldHairline};height:3px;line-height:3px;font-size:0;">&nbsp;</td></tr>
<tr><td bgcolor="${t.panel}" style="background:${t.panel};height:3px;line-height:3px;font-size:0;">&nbsp;</td></tr>
<tr><td bgcolor="${EMAIL_THEME_COLORS.goldHairline}" style="background:${EMAIL_THEME_COLORS.goldHairline};height:1px;line-height:1px;font-size:0;">&nbsp;</td></tr>`;
}

/** Slim info strip: the design's three cells, member-true — the
    launch date, the profile spotlight line, The World line. No
    offers, no figures (the promo's Free/10+10 cells stay promo-only). */
export function emailInfoStripHtml(theme: EmailTheme): string {
  const t = EMAIL_THEME_COLORS[theme];
  const cell = (
    value: string,
    label: string,
    dividers: boolean,
  ): string => `<td width="33%" align="center" style="font-family:${EMAIL_SANS};padding:13px 6px;${dividers ? `border-left:1px solid ${t.stripLine};border-right:1px solid ${t.stripLine};` : ""}">
<div style="font-family:${EMAIL_SERIF};font-size:15px;font-weight:700;letter-spacing:1px;color:${t.stripValue};">${value}</div>
<div style="font-size:10px;letter-spacing:2px;color:${t.stripLabel};padding-top:3px;">${label}</div>
</td>`;
  return `<tr><td align="center" style="padding:18px 30px 0;">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="background:${t.stripBg};border:1px solid ${t.stripLine};border-radius:8px;">
<tr>${cell("JAN 1, 2027", "LAUNCH DAY", false)}${cell("YOUR PROFILE", "IS YOUR WEBSITE", true)}${cell("THE WORLD", "YOUR VIRTUAL PALACE", false)}</tr>
</table>
</td></tr>`;
}

/** The workflow step strip: Create → Brand → Promote → Get Paid. */
export function emailStepStripHtml(theme: EmailTheme): string {
  const t = EMAIL_THEME_COLORS[theme];
  return `<tr><td style="padding:22px 42px 0;">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="background:${t.plateBg};border:1px solid ${t.plateLine};border-radius:8px;">
<tr><td align="center" style="padding:13px 16px;font-family:${EMAIL_SANS};font-size:12px;font-weight:700;letter-spacing:3px;color:${t.plateInk};">CREATE &nbsp;&#8594;&nbsp; BRAND &nbsp;&#8594;&nbsp; PROMOTE &nbsp;&#8594;&nbsp; GET PAID</td></tr>
</table>
</td></tr>`;
}

/** Sitemap footer: brand column, Explore, Account — real site
    links — over the honest sent-by line the shell has always
    carried. */
export function emailSitemapFooterHtml(theme: EmailTheme, base: string): string {
  const t = EMAIL_THEME_COLORS[theme];
  const head = (label: string): string =>
    `<div style="font-family:${EMAIL_SANS};font-size:11px;font-weight:700;letter-spacing:3px;color:${t.footHead};">${label}</div>`;
  const links = (items: Array<[string, string]>): string =>
    `<div style="font-family:${EMAIL_SANS};font-size:13px;line-height:2;padding-top:6px;">${items
      .map(
        ([href, label]) =>
          `<a href="${href}" style="color:${t.footLink};text-decoration:none;">${label}</a>`,
      )
      .join("<br>")}</div>`;
  return `<tr><td bgcolor="${t.footBg}" style="background:${t.footBg};border-top:1px solid ${t.footLine};padding:24px 28px 6px;">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0">
<tr>
<td width="42%" valign="top" style="padding-right:12px;">
<div style="font-family:${EMAIL_SERIF};font-size:13px;font-weight:700;letter-spacing:2px;color:${t.footBrand};">BOW DOWN VISUALS</div>
<div style="font-family:${EMAIL_SANS};font-size:12.5px;line-height:1.55;color:${t.footMuted};padding-top:8px;">The content creator's cheat code. One studio: Create &#8594; Brand &#8594; Promote &#8594; Get Paid.</div>
</td>
<td width="29%" valign="top">
${head("EXPLORE")}
${links([
  [base, "The Studio"],
  [`${base}/world`, "The World"],
  [`${base}/arcade`, "The Arcade"],
])}
</td>
<td width="29%" valign="top">
${head("ACCOUNT")}
${links([
  [`${base}/dashboard`, "My Dashboard"],
  ["mailto:hello@bowdownvisuals.com", "Talk to us"],
  [base, "bowdownvisuals.com"],
])}
</td>
</tr>
</table>
<div style="border-top:1px solid ${t.footLine};margin-top:18px;padding:12px 0 14px;text-align:center;font-family:${EMAIL_SANS};">
<div style="font-size:12px;color:${t.footMuted};line-height:1.6;">This email was sent by Bow Down Visuals.<br><a href="${base}" style="color:${t.footLink};text-decoration:none;">bowdownvisuals.com</a></div>
</div>
</td></tr>`;
}

/** The slim stone strip at the foot of the card — the theme's
    marble as a foreground image, flat fallback behind it. The cell
    closes the card, so cell AND image carry the card's bottom
    corner radius (the header cell carries the top pair) — square
    corners never notch past the rounded gold border. */
export function emailFootStripHtml(theme: EmailTheme): string {
  const t = EMAIL_THEME_COLORS[theme];
  const marble = emailMarbleUrlForTheme(theme);
  return `<tr><td bgcolor="${t.frame}" style="background:${t.frame};padding:0;font-size:0;line-height:0;border-bottom-left-radius:14px;border-bottom-right-radius:14px;"><img src="${marble}" width="620" height="30" alt="" style="display:block;width:100%;height:30px;border:0;border-bottom-left-radius:14px;border-bottom-right-radius:14px;"></td></tr>`;
}

export function emailShell(
  title: string,
  bodyHtml: string,
  opts: EmailShellOpts = {},
): string {
  const theme: EmailTheme = opts.theme ?? "light";
  const t = EMAIL_THEME_COLORS[theme];
  const base = baseUrlForEmail().replace(/\/$/, "");
  const signoff =
    opts.signoff === false
      ? ""
      : `<tr><td style="padding:26px 42px 0;">
<div style="font-family:${EMAIL_SERIF};font-style:italic;font-size:16px;color:${t.goldText};">${opts.signoff ?? "— Bow Down Visuals"}</div>
<div style="font-family:${EMAIL_SANS};font-size:12px;color:${t.muted};margin-top:3px;">Your host · Thy Cheat Code</div>
</td></tr>
<tr><td style="padding:18px 42px 0;">
${emailSignatureHtml(theme)}
</td></tr>`;
  const preheader = opts.preheader
    ? `<div style="display:none;max-height:0;overflow:hidden;mso-hide:all;font-size:1px;line-height:1px;color:${t.page};">${opts.preheader}</div>`
    : "";
  /* The color-scheme metas declare THIS send's own theme only:
     each send is one fixed design, and declaring the other scheme
     invites dark-mode clients to invent an inversion of it (the
     Nov 12, 2026 phone-width proof fix). */
  return `<!DOCTYPE html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="color-scheme" content="${theme}"><meta name="supported-color-schemes" content="${theme}"><title>${title}</title></head>
<body style="margin:0;padding:0;background:${t.page};">
${preheader}
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="background:${t.page};">
<tr><td align="center" style="padding:28px 12px;">
<table role="presentation" width="620" cellpadding="0" cellspacing="0" border="0" style="width:100%;max-width:620px;background:${t.panel};border:1px solid ${t.frameLine};border-radius:14px;">
${emailSiteHeaderHtml(theme, base)}
${emailHeroHtml(theme)}
${emailInfoStripHtml(theme)}
<tr><td style="padding:24px 42px 0;">
<div style="font-family:${EMAIL_SERIF};font-size:32px;line-height:1.25;font-weight:700;color:${t.ink};text-align:center;">${title}</div>
</td></tr>
<tr><td bgcolor="${t.panel}" style="background:${t.panel};padding:14px 42px 6px;font-family:${EMAIL_SANS};font-size:15px;line-height:1.65;color:${t.body};">
${bodyHtml}
</td></tr>
${emailStepStripHtml(theme)}
${signoff}
<tr><td style="height:26px;line-height:26px;font-size:0;">&nbsp;</td></tr>
${emailSitemapFooterHtml(theme, base)}
${emailFootStripHtml(theme)}
</table>
</td></tr>
</table>
</body></html>`;
}

/**
 * Rotation-aware shell: resolves the theme this recipient's next
 * send carries (dark, light, dark, light — per customer) and renders
 * the shell in it. Resolving PEEKS only; the flip is recorded by
 * sendEmail when the send is verified sent and the caller passes
 * { theme, themeRecipient } through (this helper returns both).
 */
export async function emailShellForRecipient(
  recipient: string,
  title: string,
  bodyHtml: string,
  opts: EmailShellOpts = {},
): Promise<{ html: string; theme: EmailTheme }> {
  const theme = opts.theme ?? (await resolveEmailThemeForRecipient(recipient));
  return { html: emailShell(title, bodyHtml, { ...opts, theme }), theme };
}

export function money(cents: number): string {
  return `$${(cents / 100).toFixed(2)}`;
}

/** Escape user-controlled strings before interpolating into email HTML. */
export function escapeHtml(s: string): string {
  return s
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

/**
 * Public site URL for email links. Prefers explicit env, then the request
 * host is handled by callers; falls back to the production domain.
 */
export function baseUrlForEmail(): string {
  return (
    process.env["PUBLIC_BASE_URL"] ??
    process.env["SITE_URL"] ??
    "https://bowdownvisuals.com"
  );
}
