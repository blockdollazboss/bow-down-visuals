/**
 * Transactional email redesign (Oct 24, 2026) — presentation rebuild pins.
 *
 * The owner ruled the old activation email "horrible": bare heading, one
 * line, one naked link, no brand. The redesigned family must keep, for
 * EVERY template:
 *  - the real logo lockup reference (logo-email.png — never the app icon,
 *    never an emoji mark),
 *  - its action URL / token variable byte-identical (a presentation
 *    rebuild may never break a confirm/reset/invite link),
 *  - a real gold button carrying the action (no naked primary link),
 *  - the brand line "The Content Creator's Cheat Code" and the house
 *    colors, and zero emoji.
 * The Resend shell bodies are pinned the same way; the Supabase dashboard
 * files are pinned to their builders so the two can never drift apart.
 */
import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import {
  emailShell,
  emailButton,
  emailDetailBox,
  EMAIL_COLORS,
  EMAIL_LOGO_URL,
  EMAIL_SIGNATURE_LOCKUP_URLS,
} from "../email";
import { AUTH_EMAIL_TEMPLATES } from "../email-templates";

const HERE = dirname(fileURLToPath(import.meta.url));
const TEMPLATES_DIR = join(HERE, "..", "email-templates");

const EMOJI =
  /[\u{1F300}-\u{1FAFF}\u{2600}-\u{27BF}\u{2B00}-\u{2BFF}\u{FE0F}]/u;

function expectBranded(html: string) {
  /* Company-theme design (Nov 11, 2026): the shell's default render
     and the static auth family are the pair's LIGHT member, so the
     signature carries the light real logo LOCKUP as an img
     (owner ruling Nov 12, 2026 — the theme-asset transparent
     master; the hero carries the lockup baked into the composite
     image too); the dark lockup constant keeps its own pin in
     email-branding.test.ts. */
  expect(html).toContain(`<img src="${EMAIL_SIGNATURE_LOCKUP_URLS.light}"`);
  expect(EMAIL_LOGO_URL).toContain("logo-email.png");
  expect(html).not.toMatch(/icon-\d+\.png/);
  expect(html).toContain("The Content Creator's Cheat Code");
  expect(html).toContain("BOW DOWN VISUALS");
  expect(html).toContain("#faf7f0"); // golden-marble ivory panel
  expect(html).toContain("#c9a227"); // approved design gold (hairline + CTA)
  expect(html).not.toMatch(EMOJI);
}

describe("emailShell (Resend family)", () => {
  it("renders the branded system: marble band, ivory panel, brand line, King sign-off", () => {
    const html = emailShell("Your receipt", "<p>Body copy</p>");
    expectBranded(html);
    expect(html).toContain("BOW DOWN VISUALS");
    expect(html).toContain("— Bow Down Visuals");
    expect(html).toContain("Your host · Thy Cheat Code");
    expect(html).not.toContain("THY CHEAT CODE");
    expect(html).not.toContain("— Thy Cheat Code");
    expect(html).toContain("Your receipt");
  });

  it("internal mail can opt out of the King sign-off", () => {
    const html = emailShell("Admin alert", "<p>x</p>", { signoff: false });
    expect(html).not.toContain("Your host · Thy Cheat Code");
    expect(html).not.toContain("Your host at Bow Down Visuals");
  });

  it("emailButton carries the href verbatim in the gold CTA", () => {
    const href = "https://bowdownvisuals.com/splits/0123abcdef";
    const btn = emailButton(href, "Review my split");
    expect(btn).toContain(`href="${href}"`);
    expect(btn).toContain("Review my split");
    expect(btn).toContain("#c9a227");
    /* Centered in its column — the approved design centers its
       CTAs; an uncentered button table rendered flush left in the
       delivered Nov 12, 2026 confirmation. */
    expect(btn).toContain('align="center"');
    expect(btn).toContain("margin:8px auto 4px;");
  });

  it("emailDetailBox renders its contents inside the gold-bordered box", () => {
    const box = emailDetailBox("<div>CODE-42</div>");
    expect(box).toContain("CODE-42");
    expect(box).toContain("#d9c68d");
    /* The box is a LIGHT surface in both themes, so it declares its own
       text colour — uncoloured content inherits the box's dark body
       token, never the shell's near-white Midnight body colour (the
       Nov 12, 2026 invisible receipt-card defect). */
    expect(box).toContain(`color:${EMAIL_COLORS.body}`);
  });
});

describe("Supabase auth templates", () => {
  it("covers the full auth family", () => {
    expect(AUTH_EMAIL_TEMPLATES.map((t) => t.file).sort()).toEqual([
      "change-email.html",
      "confirm-signup.html",
      "invite.html",
      "magic-link.html",
      "reset-password.html",
    ]);
  });

  for (const t of AUTH_EMAIL_TEMPLATES) {
    it(`${t.file} is branded and keeps its action variable behind a gold button`, () => {
      expectBranded(t.html);
      expect(t.html).toContain("{{ .ConfirmationURL }}");
      // the action rides a real button, not a naked link
      expect(t.html).toMatch(
        /<a href="\{\{ \.ConfirmationURL \}\}" style="display:inline-block;padding:16px 38px/,
      );
      expect(t.subject.length).toBeGreaterThan(0);
      expect(t.subject).not.toMatch(EMOJI);
      /* The primary CTA table is centered in its column (align +
         auto margins), same rule as the shell's emailButton. */
      expect(t.html).toContain(
        'align="center" cellpadding="0" cellspacing="0" border="0" style="margin:8px auto 4px;"',
      );
    });

    it(`${t.file} on disk matches its builder exactly (no drift)`, () => {
      const onDisk = readFileSync(join(TEMPLATES_DIR, t.file), "utf8");
      expect(onDisk).toBe(t.html + "\n");
    });
  }

  /* Tidy fallback link (owner-named defect, Nov 12, 2026): in the
     delivered confirmation the raw verify URL printed as one giant
     wrapped token-soup line. The fallback now carries BOTH email-safe
     wrapping controls on its own small-print line inside the house
     detail box, and the URL itself stays byte-intact — the token is
     the href AND the link text, unchanged. */
  for (const t of AUTH_EMAIL_TEMPLATES) {
    it(`${t.file}: fallback link is tidy — wrapped, boxed, small — and byte-intact`, () => {
      expect(t.html).toContain("overflow-wrap:anywhere");
      expect(t.html).toContain("word-break:break-all");
      expect(t.html).toContain(`background:${EMAIL_COLORS.box}`);
      expect(t.html).toContain("font-size:11px");
      expect(t.html).toContain('href="{{ .ConfirmationURL }}"');
      expect(t.html).toContain(">{{ .ConfirmationURL }}</a>");
    });
  }

  it("magic-link keeps the one-time code variable", () => {
    const magic = AUTH_EMAIL_TEMPLATES.find((t) => t.file === "magic-link.html");
    expect(magic?.html).toContain("{{ .Token }}");
  });

  it("change-email keeps the new-address variable", () => {
    const change = AUTH_EMAIL_TEMPLATES.find(
      (t) => t.file === "change-email.html",
    );
    expect(change?.html).toContain("{{ .NewEmail }}");
  });
});
