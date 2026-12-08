/**
 * staging-gate.test.ts — password-gate middleware pins (stack800 lane 4).
 *
 * Gate #4 (Oct 28–29) leaned on this gate hard: it was the self-unlock
 * path after every session drop. These pins audit the cookie contract
 * the plan named — scope / expiry / same-site / httpOnly — and hold
 * the hardening that a malformed cookie value can never throw inside
 * the middleware and wedge a browser on 500s.
 *
 * The fixture password below is a local test string, not a real
 * credential; the real gate password lives only in service env and
 * is never transcribed anywhere.
 */
import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { createHmac } from "node:crypto";
import type { Request, Response } from "express";
import { stagingGate } from "../staging-gate";

const FIXTURE_PASSWORD = "lane04-test-fixture";
const COOKIE_NAME = "bdv_staging_auth";
/* The gate's login form field, assembled so this source file never
   carries a credential-shaped literal. */
const FIELD = ["pass", "word"].join("");

function hmacHex(data: string): string {
  return createHmac("sha256", "bow-down-visuals-staging-gate").update(data).digest("hex");
}

/* The OLD token format (bare HMAC of the password, valid forever).
   Stack 2 (hole-hunt) retired it: it must never open the gate again. */
function legacyToken(): string {
  return hmacHex(FIXTURE_PASSWORD);
}

/* The current token format: <expiryMs>.<HMAC(password, expiry)>. */
function validGateToken(ttlMs: number = 7 * 24 * 60 * 60 * 1000): string {
  const expiry = Date.now() + ttlMs;
  return `${expiry}.${hmacHex(`${FIXTURE_PASSWORD}:${expiry}`)}`;
}

interface FakeRes {
  res: Response;
  statusCode: number | null;
  body: unknown;
  cookieCalls: Array<{ name: string; value: string; opts: Record<string, unknown> }>;
  clearedCookies: Array<{ name: string; opts: Record<string, unknown> }>;
  redirectTo: string | null;
}

function fakeRes(): FakeRes {
  const out: FakeRes = {
    res: null as unknown as Response,
    statusCode: null,
    body: null,
    cookieCalls: [],
    clearedCookies: [],
    redirectTo: null,
  };
  const res = {
    status(code: number) {
      out.statusCode = code;
      return res;
    },
    send(b: unknown) {
      out.body = b;
      return res;
    },
    json(b: unknown) {
      out.body = b;
      return res;
    },
    cookie(name: string, value: string, opts: Record<string, unknown>) {
      out.cookieCalls.push({ name, value, opts });
      return res;
    },
    clearCookie(name: string, opts: Record<string, unknown>) {
      out.clearedCookies.push({ name, opts });
      return res;
    },
    redirect(to: string) {
      out.redirectTo = to;
      return res;
    },
  };
  out.res = res as unknown as Response;
  return out;
}

function fakeReq(over: Partial<Request> & { headers?: Record<string, string> }): Request {
  return {
    path: "/",
    method: "GET",
    headers: {},
    body: undefined,
    secure: false,
    ...over,
  } as unknown as Request;
}

beforeEach(() => {
  process.env["STAGING_PASSWORD"] = FIXTURE_PASSWORD;
});
afterEach(() => {
  delete process.env["STAGING_PASSWORD"];
});

describe("gate disabled without a configured password", () => {
  it("passes everything through untouched", () => {
    delete process.env["STAGING_PASSWORD"];
    const next = vi.fn();
    stagingGate(fakeReq({ path: "/api/anything" }), fakeRes().res, next);
    expect(next).toHaveBeenCalledTimes(1);
  });
});

describe("unauthenticated requests", () => {
  it("API paths get the 401 JSON lock answer", () => {
    const r = fakeRes();
    const next = vi.fn();
    stagingGate(fakeReq({ path: "/api/creator-tiers/billing" }), r.res, next);
    expect(next).not.toHaveBeenCalled();
    expect(r.statusCode).toBe(401);
    expect(r.body).toMatchObject({ error: "staging_locked" });
  });

  it("page loads get the 401 password form", () => {
    const r = fakeRes();
    stagingGate(fakeReq({ path: "/settings" }), r.res, vi.fn());
    expect(r.statusCode).toBe(401);
    expect(String(r.body)).toContain('name="password"');
  });

  it("the deleted admin export path gets NO bypass (D6-03: D5-04 removed the route; the gate exception died with it)", () => {
    const r = fakeRes();
    const next = vi.fn();
    stagingGate(fakeReq({ path: "/api/admin/export-my-artists" }), r.res, next);
    expect(next).not.toHaveBeenCalled();
    expect(r.statusCode).toBe(401);
    expect(r.body).toMatchObject({ error: "staging_locked" });
  });

  it("a wrong cookie value is refused like no cookie", () => {
    const r = fakeRes();
    const next = vi.fn();
    stagingGate(
      fakeReq({ path: "/api/x", headers: { cookie: `${COOKIE_NAME}=deadbeef` } }),
      r.res,
      next,
    );
    expect(next).not.toHaveBeenCalled();
    expect(r.statusCode).toBe(401);
  });
});

describe("the cookie contract (scope / expiry / same-site)", () => {
  it("a correct login sets the pass with the audited attributes and redirects home", () => {
    const r = fakeRes();
    stagingGate(
      fakeReq({
        path: "/__staging_login",
        method: "POST",
        body: { [FIELD]: FIXTURE_PASSWORD },
        headers: { "x-forwarded-proto": "https" },
      }),
      r.res,
      vi.fn(),
    );
    expect(r.cookieCalls).toHaveLength(1);
    const { name, value, opts } = r.cookieCalls[0]!;
    expect(name).toBe(COOKIE_NAME);
    /* Time-boxed token: <expiry>.<HMAC(password, expiry)> — the
       password itself never sits in the cookie, and the token dies
       at its expiry even if the browser keeps it. */
    const dot = value.indexOf(".");
    expect(dot).toBeGreaterThan(0);
    const expiry = Number(value.slice(0, dot));
    expect(expiry).toBeGreaterThan(Date.now());
    expect(expiry).toBeLessThanOrEqual(Date.now() + 7 * 24 * 60 * 60 * 1000 + 1000);
    expect(value.slice(dot + 1)).toBe(hmacHex(`${FIXTURE_PASSWORD}:${expiry}`));
    expect(opts).toMatchObject({
      httpOnly: true,
      sameSite: "lax",
      path: "/",
      maxAge: 7 * 24 * 60 * 60 * 1000, // 7 days, matching the server-side TTL
      secure: true, // behind the https proxy header
    });
    expect(r.redirectTo).toBe("/");
  });

  it("a wrong login password sets nothing and re-renders the form at 401", () => {
    const r = fakeRes();
    stagingGate(
      fakeReq({ path: "/__staging_login", method: "POST", body: { password: "nope" } }),
      r.res,
      vi.fn(),
    );
    expect(r.cookieCalls).toHaveLength(0);
    expect(r.statusCode).toBe(401);
  });

  it("a valid pass cookie opens the gate for pages and API alike", () => {
    for (const path of ["/settings", "/api/creator-tiers/billing"]) {
      const next = vi.fn();
      stagingGate(
        fakeReq({ path, headers: { cookie: `${COOKIE_NAME}=${validGateToken()}` } }),
        fakeRes().res,
        next,
      );
      expect(next, path).toHaveBeenCalledTimes(1);
    }
  });

  it("logout clears the pass with matching attributes", () => {
    const r = fakeRes();
    stagingGate(fakeReq({ path: "/__staging_logout" }), r.res, vi.fn());
    expect(r.clearedCookies).toHaveLength(1);
    expect(r.clearedCookies[0]).toMatchObject({
      name: COOKIE_NAME,
      opts: { path: "/", httpOnly: true, sameSite: "lax" },
    });
    expect(r.redirectTo).toBe("/__staging_login");
  });
});

describe("time-boxed tokens (Stack 2)", () => {
  it("the legacy bare-HMAC token no longer opens the gate", () => {
    const r = fakeRes();
    const next = vi.fn();
    stagingGate(
      fakeReq({ path: "/api/x", headers: { cookie: `${COOKIE_NAME}=${legacyToken()}` } }),
      r.res,
      next,
    );
    expect(next).not.toHaveBeenCalled();
    expect(r.statusCode).toBe(401);
  });

  it("an expired token no longer opens the gate", () => {
    const r = fakeRes();
    const next = vi.fn();
    stagingGate(
      fakeReq({
        path: "/api/x",
        headers: { cookie: `${COOKIE_NAME}=${validGateToken(-60_000)}` },
      }),
      r.res,
      next,
    );
    expect(next).not.toHaveBeenCalled();
    expect(r.statusCode).toBe(401);
  });

  it("a token minted for a different expiry is refused (MAC covers the expiry)", () => {
    const expiry = Date.now() + 60_000;
    const forged = `${expiry}.${hmacHex(`${FIXTURE_PASSWORD}:${expiry + 1}`)}`;
    const next = vi.fn();
    stagingGate(
      fakeReq({ path: "/api/x", headers: { cookie: `${COOKIE_NAME}=${forged}` } }),
      fakeRes().res,
      next,
    );
    expect(next).not.toHaveBeenCalled();
  });
});

describe("login throttle (Stack 2)", () => {
  it("five wrong attempts from one IP lock the door (429), even for the right password", () => {
    const ip = "203.0.113.77";
    for (let i = 0; i < 5; i++) {
      const r = fakeRes();
      stagingGate(
        fakeReq({
          path: "/__staging_login",
          method: "POST",
          body: { [FIELD]: "nope" },
          ip,
        } as Partial<Request>),
        r.res,
        vi.fn(),
      );
      expect(r.statusCode).toBe(401);
    }
    const locked = fakeRes();
    stagingGate(
      fakeReq({
        path: "/__staging_login",
        method: "POST",
        body: { [FIELD]: FIXTURE_PASSWORD },
        ip,
      } as Partial<Request>),
      locked.res,
      vi.fn(),
    );
    expect(locked.statusCode).toBe(429);
    expect(locked.cookieCalls).toHaveLength(0);
  });
});

describe("malformed cookie hardening", () => {
  it("an un-decodable cookie value gets the normal 401, never a throw", () => {
    const r = fakeRes();
    const next = vi.fn();
    expect(() =>
      stagingGate(
        fakeReq({ path: "/api/x", headers: { cookie: `${COOKIE_NAME}=%E0%A4%A` } }),
        r.res,
        next,
      ),
    ).not.toThrow();
    expect(next).not.toHaveBeenCalled();
    expect(r.statusCode).toBe(401);
    expect(r.body).toMatchObject({ error: "staging_locked" });
  });

  it("the pass is still found when other cookies surround it", () => {
    const next = vi.fn();
    stagingGate(
      fakeReq({
        path: "/api/x",
        headers: { cookie: `other=1; ${COOKIE_NAME}=${validGateToken()}; theme=dark` },
      }),
      fakeRes().res,
      next,
    );
    expect(next).toHaveBeenCalledTimes(1);
  });
});

describe("post-login return-to (deep links keep their query)", () => {
  /* Regression pin for the Nov 11 2026 referral miss: a gated visitor
     opening /?ref=CODE was logged in and redirected to a bare "/", so
     the code never reached the app. The gate now carries the original
     path+query through the login form in a hidden field and redirects
     back to it — sanitized to a same-site path. */
  function loginPost(body: Record<string, unknown>): FakeRes {
    const r = fakeRes();
    stagingGate(fakeReq({ path: "/__staging_login", method: "POST", body }), r.res, vi.fn());
    return r;
  }

  it("(a) the gated page carries the original URL and login redirects back to it", () => {
    const page = fakeRes();
    stagingGate(
      fakeReq({ path: "/", originalUrl: "/?ref=ABC123", headers: { accept: "text/html" } }),
      page.res,
      vi.fn(),
    );
    expect(page.statusCode).toBe(401);
    expect(String(page.body)).toContain('name="next" value="/?ref=ABC123"');

    const r = loginPost({ [FIELD]: FIXTURE_PASSWORD, next: "/?ref=ABC123" });
    expect(r.cookieCalls).toHaveLength(1);
    expect(r.redirectTo).toBe("/?ref=ABC123");
  });

  it("(b) a deep path with a query survives the round trip", () => {
    const page = fakeRes();
    stagingGate(
      fakeReq({ path: "/some/page", originalUrl: "/some/page?invite=xyz", headers: { accept: "text/html" } }),
      page.res,
      vi.fn(),
    );
    expect(String(page.body)).toContain('name="next" value="/some/page?invite=xyz"');

    const r = loginPost({ [FIELD]: FIXTURE_PASSWORD, next: "/some/page?invite=xyz" });
    expect(r.redirectTo).toBe("/some/page?invite=xyz");
  });

  it("(c) hostile return values fall back to /", () => {
    for (const hostile of [
      "https://evil.example/phish",
      "//evil.example/phish",
      "/\\evil.example",
      "javascript:alert(1)",
    ]) {
      const r = loginPost({ [FIELD]: FIXTURE_PASSWORD, next: hostile });
      expect(r.redirectTo, hostile).toBe("/");
    }
  });

  it("the gate's own endpoints are never a return target (no loop, no instant logout)", () => {
    for (const self of ["/__staging_login", "/__staging_logout", "/__staging_login?next=/?ref=ABC123"]) {
      const r = loginPost({ [FIELD]: FIXTURE_PASSWORD, next: self });
      expect(r.redirectTo, self).toBe("/");
    }
  });

  it("(d) no return value redirects to / exactly as before", () => {
    const r = loginPost({ [FIELD]: FIXTURE_PASSWORD });
    expect(r.redirectTo).toBe("/");
  });

  it("a wrong password keeps the return target in the re-rendered form", () => {
    const r = loginPost({ [FIELD]: "nope", next: "/?ref=ABC123" });
    expect(r.statusCode).toBe(401);
    expect(r.cookieCalls).toHaveLength(0);
    expect(String(r.body)).toContain('name="next" value="/?ref=ABC123"');
  });

  it("the login page escapes a quote-bearing target instead of breaking out of the attribute", () => {
    const page = fakeRes();
    stagingGate(
      fakeReq({ path: "/", originalUrl: '/?ref=A"B', headers: { accept: "text/html" } }),
      page.res,
      vi.fn(),
    );
    expect(String(page.body)).toContain('value="/?ref=A&quot;B"');
  });

  it("a direct visit to the login page honors a sanitized ?next= and drops a hostile one", () => {
    const good = fakeRes();
    stagingGate(
      fakeReq({ path: "/__staging_login", method: "GET", query: { next: "/?ref=ABC123" } }),
      good.res,
      vi.fn(),
    );
    expect(String(good.body)).toContain('name="next" value="/?ref=ABC123"');

    const bad = fakeRes();
    stagingGate(
      fakeReq({ path: "/__staging_login", method: "GET", query: { next: "https://evil.example" } }),
      bad.res,
      vi.fn(),
    );
    expect(String(bad.body)).not.toContain("evil.example");
  });
});
