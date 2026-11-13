/**
 * login-magic-link.test.ts — EMAIL DOORS (Nov 13): the magic-link
 * sign-in door.
 *
 * The dashboard's Magic Link template was delivered-proven on Nov 12
 * but no customer could ever trigger it: AuthContext had no OTP
 * function and the login page offered only Google / Apple / Facebook /
 * QR / Passkey / email+password. These source pins keep the door from
 * silently disappearing again: the context function, the toolbar mode,
 * and the honest states (bad format, send failure, sent).
 */
import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";

const login = readFileSync(join(__dirname, "login.tsx"), "utf8");
const authContext = readFileSync(
  join(__dirname, "../contexts/AuthContext.tsx"),
  "utf8",
);

describe("AuthContext — signInWithOtp exists and rides Supabase OTP", () => {
  it("declares the function on the context value", () => {
    expect(authContext).toContain(
      "signInWithOtp: (email: string) => Promise<{ error: string | null }>;",
    );
    expect(authContext).toContain("signInWithOtp, signOut, refreshProfile");
  });

  it("sends via signInWithOtp with the shared session landing", () => {
    expect(authContext).toContain("client.auth.signInWithOtp({");
    expect(authContext).toContain(
      "emailRedirectTo: `${window.location.origin}/choose-artist`",
    );
  });
});

describe("login.tsx — the magic-link toolbar mode", () => {
  it("offers the door in the under-form link row", () => {
    expect(login).toContain('data-testid="link-magic-link"');
    expect(login).toContain(
      't("auth.magicLink", { defaultValue: "Email me a sign-in link" })',
    );
    expect(login).toContain("setMagicMode(true)");
  });

  it("swaps the toolbar to an email field + send button", () => {
    expect(login).toContain('data-testid="input-magic-email"');
    expect(login).toContain('data-testid="btn-magic-link"');
    expect(login).toContain("await signInWithOtp(email)");
  });

  it("answers a bad email format before any send", () => {
    const guard = login.indexOf("setMagicError(t(\"auth.invalidEmail\"))");
    const send = login.indexOf("await signInWithOtp(email)");
    expect(guard).toBeGreaterThan(-1);
    expect(send).toBeGreaterThan(guard);
  });

  it("surfaces send failures in place and never fakes the sent state", () => {
    expect(login).toContain("setMagicError(error)");
    expect(login).toContain("{magicError &&");
    expect(login).toContain('data-testid="magic-link-sent"');
    expect(login).toContain("Sign-in link sent — check {{email}}");
  });

  it("keeps the resend panel out of magic mode", () => {
    expect(login).toContain("!resetMode && !magicMode &&");
  });
});
