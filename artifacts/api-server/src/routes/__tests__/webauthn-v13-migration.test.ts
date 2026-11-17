/**
 * SimpleWebAuthn v12 → v13 migration pins (final stack lane 08).
 *
 * GHSA-6hxq-p678-4hr2 (low): v12's verifyRegistrationResponse did not
 * sufficiently ensure attestation certificates chain to a trust anchor —
 * a self-signed cert inside the attestation `x5c` could terminate the
 * chain early. Fixed upstream in @simplewebauthn/server 13.3.2.
 *
 * v13's breaking changes, and how this codebase absorbs them:
 *  - @simplewebauthn/types is RETIRED; its types (incl. WebAuthnCredential)
 *    are exported from @simplewebauthn/server itself. webauthn.ts used to
 *    hand-roll a local WebAuthnCredential interface — it now imports the
 *    type from the server package.
 *  - generateRegistrationOptions' attestationType no longer accepts
 *    'indirect' — not used here (options are built by hand in the route).
 *  - VerifiedRegistrationResponse is a discriminated union in v13:
 *    registrationInfo exists only when verified is true. The route's
 *    guard + destructure follows that shape.
 *
 * Credential storage did NOT change: v13's WebAuthnCredential is still
 * { id: Base64URLString, publicKey: Uint8Array, counter: number }, so
 * rows written by v12 (base64url id, base64url COSE public key, numeric
 * counter in webauthn_credentials) verify under v13 with no migration.
 * These pins hold all of that: the version floor, the v13 call shapes,
 * and the stored-row → WebAuthnCredential conversion byte-for-byte.
 *
 * A real passkey ceremony cannot run headless — the post-push staging
 * auth retest with a real authenticator is still owed.
 */
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import {
  verifyAuthenticationResponse,
  verifyRegistrationResponse,
} from "@simplewebauthn/server";
import { storedCredentialToWebAuthnCredential } from "../webauthn";

const serverPkg = JSON.parse(
  readFileSync(
    new URL("../../../node_modules/@simplewebauthn/server/package.json", import.meta.url),
    "utf8",
  ),
) as { version: string };

function semverGte(a: string, b: string): boolean {
  const pa = a.split(".").map(Number);
  const pb = b.split(".").map(Number);
  for (let i = 0; i < 3; i++) {
    if (pa[i] !== pb[i]) return pa[i] > pb[i];
  }
  return true;
}

describe("@simplewebauthn/server v13 migration", () => {
  it("resolves v13 at or above the GHSA-6hxq-p678-4hr2 fix floor (13.3.2)", () => {
    expect(serverPkg.version.startsWith("13.")).toBe(true);
    expect(semverGte(serverPkg.version, "13.3.2")).toBe(true);
  });

  it("exposes the two verify functions the routes call", () => {
    expect(typeof verifyRegistrationResponse).toBe("function");
    expect(typeof verifyAuthenticationResponse).toBe("function");
  });

  it("converts a v12-stored credential row to the v13 WebAuthnCredential shape byte-for-byte", () => {
    // A COSE public key's raw bytes, stored exactly as register-verify
    // writes them: bufferToBase64url(Buffer.from(credentialPublicKey)).
    const rawKey = Buffer.from([
      0xa5, 0x01, 0x02, 0x03, 0x26, 0x20, 0x01, 0x21, 0x58, 0x20, 0xde, 0xad,
      0xbe, 0xef, 0x00, 0x11, 0x22, 0x33, 0x44, 0x55, 0x66, 0x77, 0x88, 0x99,
    ]);
    const storedBase64url = rawKey
      .toString("base64")
      .replace(/\+/g, "-")
      .replace(/\//g, "_")
      .replace(/=/g, "");

    const cred = storedCredentialToWebAuthnCredential(
      "dGVzdC1jcmVkZW50aWFsLWlk",
      storedBase64url,
      "7", // pg returns BIGINT as a string
    );

    expect(cred.id).toBe("dGVzdC1jcmVkZW50aWFsLWlk");
    expect(cred.publicKey).toBeInstanceOf(Uint8Array);
    expect(Buffer.from(cred.publicKey).equals(rawKey)).toBe(true);
    expect(cred.counter).toBe(7);
  });

  it("defaults a missing counter to 0, matching the pre-v13 route behavior", () => {
    const cred = storedCredentialToWebAuthnCredential("abc", "aGVsbG8", null);
    expect(cred.counter).toBe(0);
    const credUndef = storedCredentialToWebAuthnCredential("abc", "aGVsbG8", undefined);
    expect(credUndef.counter).toBe(0);
  });

  it("v13 verifyAuthenticationResponse accepts the route's call shape and reaches real WebAuthn validation", async () => {
    const credential = storedCredentialToWebAuthnCredential(
      "test-cred-id",
      "aGVsbG8td29ybGQtcHVibGljLWtleQ",
      3,
    );
    const junkResponse = {
      id: "test-cred-id",
      rawId: "test-cred-id",
      type: "public-key",
      response: {
        clientDataJSON: Buffer.from(
          JSON.stringify({
            type: "webauthn.get",
            challenge: "abc",
            origin: "https://bowdownvisuals.com",
          }),
        ).toString("base64url"),
        authenticatorData: Buffer.alloc(37).toString("base64url"),
        signature: Buffer.alloc(64).toString("base64url"),
      },
      clientExtensionResults: {},
    } as any;

    // The junk assertion must fail — but as a WebAuthn validation error
    // (RP ID hash mismatch from the zeroed authenticatorData), never as
    // a TypeError about the v13 argument/credential shape.
    const err = await verifyAuthenticationResponse({
      response: junkResponse,
      expectedChallenge: "abc",
      expectedOrigin: "https://bowdownvisuals.com",
      expectedRPID: "bowdownvisuals.com",
      credential,
    }).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(Error);
    expect(err).not.toBeInstanceOf(TypeError);
    expect((err as Error).message).toMatch(/RP ID hash/i);
  });

  it("v13 verifyRegistrationResponse accepts the route's call shape and reaches real WebAuthn validation", async () => {
    const junkResponse = {
      id: "test-cred-id",
      rawId: "test-cred-id",
      type: "public-key",
      response: {
        clientDataJSON: Buffer.from(
          JSON.stringify({
            type: "webauthn.get",
            challenge: "abc",
            origin: "https://bowdownvisuals.com",
          }),
        ).toString("base64url"),
        attestationObject: Buffer.alloc(10).toString("base64url"),
      },
      clientExtensionResults: {},
    } as any;

    const err = await verifyRegistrationResponse({
      response: junkResponse,
      expectedChallenge: "abc",
      expectedOrigin: "https://bowdownvisuals.com",
      expectedRPID: "bowdownvisuals.com",
    }).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(Error);
    expect((err as Error).message).toMatch(/registration response type/i);
  });
});
