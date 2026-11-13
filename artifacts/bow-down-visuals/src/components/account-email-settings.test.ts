/**
 * account-email-settings.test.ts — EMAIL DOORS (Nov 13): the
 * change-email door in Settings.
 *
 * Settings carried zero email controls, so the (delivered-proven)
 * change-email confirmation template could never fire for a real
 * member. These source pins keep the door in place: the card is docked
 * in settings.tsx, shows the current email, saves through
 * supabase.auth.updateUser({ email }), and answers honestly — pending
 * state after a save, plain errors for same-as-current / bad format /
 * update refusal.
 */
import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";

const card = readFileSync(join(__dirname, "AccountEmailSettings.tsx"), "utf8");
const settings = readFileSync(
  join(__dirname, "../pages/settings.tsx"),
  "utf8",
);

describe("AccountEmailSettings — the change-email door", () => {
  it("is docked in settings.tsx behind its own boundary", () => {
    expect(settings).toContain(
      '<SettingsCardBoundary name="account-email">',
    );
    expect(settings).toContain("<AccountEmailSettings />");
  });

  it("shows the member's current email", () => {
    expect(card).toContain("user.email ?? profile?.email");
    expect(card).toContain('data-testid="account-email-current"');
  });

  it("saves through supabase.auth.updateUser({ email })", () => {
    expect(card).toContain("getSupabase().auth.updateUser({ email })");
    expect(card).toContain('data-testid="input-new-email"');
    expect(card).toContain('data-testid="btn-change-email"');
  });

  it("refuses the current email and bad formats before any call", () => {
    const same = card.indexOf("settings.emailSameAsCurrent");
    const call = card.indexOf("getSupabase().auth.updateUser({ email })");
    expect(card).toContain("email.toLowerCase() === currentEmail.toLowerCase()");
    expect(card).toContain('setError(t("auth.invalidEmail"))');
    expect(same).toBeGreaterThan(-1);
    expect(call).toBeGreaterThan(same);
  });

  it("lands in a pending state naming the new address after a save", () => {
    expect(card).toContain("setSentTo(email)");
    expect(card).toContain('data-testid="account-email-pending"');
    expect(card).toContain("We sent a confirmation email to {{email}}");
    /* A change started elsewhere still reads as pending here. */
    expect(card).toContain("user.new_email");
  });

  it("surfaces update refusals verbatim, never a fake success", () => {
    expect(card).toContain("setError(error.message)");
    expect(card).toContain('data-testid="account-email-error"');
  });
});
