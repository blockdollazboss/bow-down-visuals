/**
 * W7-D06 pin: probeUrl's thrown-fetch path (DNS/TLS/timeout) must
 * return the house token "unreachable" — never raw Node fetch prose,
 * which routes/lip-sync.ts interpolates into member 400 bodies.
 * The completed-response paths are unchanged (ok / `HTTP ${status}`).
 */
import { describe, it, expect, vi, afterEach } from "vitest";
import { probeUrl } from "../lip-sync-core";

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
