/**
 * Email branding fixes — the owner's inbox is the spec:
 *
 * 1. The email header rendered a raw 🦈 emoji, which mail clients show
 *    as a STOCK cartoon shark — not the owner's logo. The shell must
 *    render the real logo — the full illustrated lockup
 *    (public/logo-email.png, exported from public/logo-static.webp).
 *    The app icon (public/icon-*.png) is NOT the logo and must never
 *    stand in for it. Zero emoji anywhere in the shell.
 * 2. Sends arrived from a bare address with no display name. House
 *    sends must read "Thy Cheat Code" — houseFromAddress composes it
 *    when the configured From is bare and respects an env value that
 *    already carries a name.
 * 3. Welcome deliveries prepended "Hi," above templates that open
 *    with their own greeting ("Yo — welcome to the cheat code."),
 *    producing a double greeting. withWelcomeGreeting skips the
 *    prepend for self-greeted bodies.
 */
import { describe, expect, it } from "vitest";
import { emailShell, houseFromAddress, EMAIL_LOGO_URL, EMAIL_LOGO_LIGHT_URL, EMAIL_HERO_COMPOSITE_URLS, EMAIL_SIGNATURE_LOCKUP_URLS, EMAIL_FROM_NAME } from "../email";
import { withWelcomeGreeting } from "../email-campaign-sender";

describe("email shell brand mark", () => {
  it("renders the real logo lockup as an image, not an emoji or the app icon", () => {
    /* Company-theme pair (Nov 11, 2026): the real lockup reaches
       the inbox as IMAGES — baked into the hero composite (the
       theme's banner + lockup as one image) and as the theme's
       real logo lockup in the signature — never an emoji, never the app icon
       (Nov 12, 2026 construction). The standalone lockup exports
       keep their own truth below: they are the masters these
       images were built from. */
    const dark = emailShell("Subject line", "<p>Body</p>", { theme: "dark" });
    expect(dark).toContain(`<img src="${EMAIL_HERO_COMPOSITE_URLS.dark}"`);
    expect(dark).toContain(`<img src="${EMAIL_SIGNATURE_LOCKUP_URLS.dark}"`);
    expect(EMAIL_LOGO_URL).toContain("logo-email.png");
    expect(EMAIL_LOGO_URL).not.toMatch(/icon-\d+\.png/);
    expect(dark).not.toContain("🦈");
    const light = emailShell("Subject line", "<p>Body</p>", { theme: "light" });
    expect(light).toContain(`<img src="${EMAIL_HERO_COMPOSITE_URLS.light}"`);
    expect(light).toContain(`<img src="${EMAIL_SIGNATURE_LOCKUP_URLS.light}"`);
    expect(EMAIL_LOGO_LIGHT_URL).not.toMatch(/icon-\d+\.png/);
    expect(light).not.toContain("🦈");
  });

  it("default logo URL is the permanent R2 home — the jsDelivr interim default is retired (Oct 26, 2026 flip)", () => {
    /* Only meaningful when the env override is unset in the test env:
       EMAIL_LOGO_URL is captured at module import. */
    if (!process.env.EMAIL_LOGO_URL) {
      expect(EMAIL_LOGO_URL).toBe(
        "https://pub-424304b1e8d24fa28e3a072be022c74b.r2.dev/logo-email.png",
      );
    }
    expect(EMAIL_LOGO_URL).not.toContain("@staging");
    expect(EMAIL_LOGO_URL).not.toContain("jsdelivr");
  });

  it("keeps the BOW DOWN VISUALS / Your host · Thy Cheat Code signature text in both themes (owner ruling Nov 12, 2026)", () => {
    for (const theme of ["dark", "light"] as const) {
      const html = emailShell("Subject line", "<p>Body</p>", { theme });
      expect(html).toContain("BOW DOWN VISUALS");
      expect(html).toContain("Your host · Thy Cheat Code");
      expect(html).toContain("— Bow Down Visuals");
      expect(html).not.toContain("THY CHEAT CODE");
      expect(html).not.toContain("— Thy Cheat Code");
      expect(html).not.toContain("Your host at Bow Down Visuals");
    }
  });
});

describe("houseFromAddress", () => {
  it("adds the Thy Cheat Code display name to a bare address", () => {
    expect(houseFromAddress("noreply@bowdownvisuals.com")).toBe(
      `${EMAIL_FROM_NAME} <noreply@bowdownvisuals.com>`,
    );
    expect(EMAIL_FROM_NAME).toBe("Thy Cheat Code");
  });

  it("respects a configured value that already carries a display name", () => {
    expect(houseFromAddress("Studio Desk <desk@example.com>")).toBe(
      "Studio Desk <desk@example.com>",
    );
  });
});

describe("withWelcomeGreeting", () => {
  it("never double-greets a body that opens with its own greeting", () => {
    const body = "Yo — welcome to the cheat code.\n\nYour pack is here.";
    expect(withWelcomeGreeting("Fan", body)).toBe(body);
    expect(withWelcomeGreeting(null, "Hello there — big news.")).toBe(
      "Hello there — big news.",
    );
    expect(withWelcomeGreeting("Fan", "Welcome in. Start here.")).toBe(
      "Welcome in. Start here.",
    );
  });

  it("still greets a body that opens cold", () => {
    expect(withWelcomeGreeting("Fan", "Your pack is ready.")).toBe(
      "Hi Fan,\n\nYour pack is ready.",
    );
    expect(withWelcomeGreeting(null, "Your pack is ready.")).toBe(
      "Hi,\n\nYour pack is ready.",
    );
  });
});
