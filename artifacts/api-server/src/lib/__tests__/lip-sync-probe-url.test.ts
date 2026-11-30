/**
 * W7-D06 pin: probeUrl's thrown-fetch path (DNS/TLS/timeout) must
 * return the house token "unreachable" — never raw Node fetch prose,
 * which routes/lip-sync.ts interpolates into member 400 bodies.
 * The completed-response paths are unchanged (ok / `HTTP ${status}`).
 */
import { describe, it, expect, vi, afterEach } from "vitest";
import { probeUrl } from "../lip-sync-core";

/* W9 join interaction (cert): W9-D01 routed probeUrl's fetch through
   fetchPublicUrl (SSRF guard — resolves DNS first). This suite's
   hosts are the fake cdn.test / cdn.invalid, which can never resolve,
   so the guard throws before the stubbed global fetch is ever reached
   and the completed-response pins (503 / 200) see a thrown fetch
   instead. Route the guard's fetch through the global fetch this
   suite stubs, exactly as auto-reframe.test.ts does — the guard
   itself stays live in production. */
vi.mock("../safe-fetch", () => ({
  fetchPublicUrl: (url: string, init?: RequestInit) => globalThis.fetch(url, init),
  assertPublicHttpUrl: async (url: string) => new URL(url),
  isPublicIp: () => true,
  UnsafeUrlError: class UnsafeUrlError extends Error {},
}));

afterEach(() => { vi.unstubAllGlobals(); });

describe("probeUrl (W7-D06)", () => {
  it("a thrown fetch returns the house 'unreachable' token, not raw error text", async () => {
    vi.stubGlobal("fetch", async () => {
      throw new TypeError("fetch failed: getaddrinfo ENOTFOUND cdn.invalid");
    });
    const r = await probeUrl("https://cdn.invalid/clip.mp4");
    expect(r.ok).toBe(false);
    expect(r.status).toBe(0);
    expect(r.error).toBe("unreachable");
    expect(r.error).not.toContain("ENOTFOUND");
  });

  it("a completed HTTP error response still returns `HTTP ${status}`", async () => {
    vi.stubGlobal("fetch", async () => new Response(null, { status: 503 }));
    const r = await probeUrl("https://cdn.test/clip.mp4");
    expect(r.ok).toBe(false);
    expect(r.status).toBe(503);
    expect(r.error).toBe("HTTP 503");
  });

  it("a completed OK response returns ok with no error", async () => {
    vi.stubGlobal("fetch", async () =>
      new Response(null, { status: 200, headers: { "Content-Type": "video/mp4" } }));
    const r = await probeUrl("https://cdn.test/clip.mp4");
    expect(r.ok).toBe(true);
    expect(r.error).toBeNull();
    expect(r.contentType).toBe("video/mp4");
  });
});
