/**
 * calendar-sync OAuth return (Stack 50 wave 3, item B-13) — the
 * REAL calendar-sync router, with the Google client and the
 * calendar-sync lib mocked at their module seams and a stub DB.
 *
 * Pins:
 *  (a) a connect started from the World (POST /connect with
 *      { from: "world" }) mints a signed state whose callback
 *      lands on /world?calendar=connected;
 *  (b) a connect with no marker (the 2D CalendarSyncCard's flow)
 *      is unchanged: /store/dashboard?calendar=connected;
 *  (c) a tampered state (flag or MAC touched) and an
 *      off-allowlist marker fall back to the store dashboard —
 *      never an open redirect; a return marker smuggled onto the
 *      CALLBACK URL itself is ignored (the landing comes only
 *      from the verified signed state).
 */
import { describe, it, expect, vi, beforeAll, afterAll } from "vitest";
import express from "express";
import type { AddressInfo } from "node:net";

const h = vi.hoisted(() => ({
  exchangeCode: vi.fn(async () => ({
    email: "creator@example.com",
    accessToken: "at",
    refreshToken: "rt",
    expiresInSec: 3600,
    scope: "calendar.events",
  })),
}));

vi.mock("../../middlewares/require-auth", () => ({
  requireAuth: (req: any, res: any, next: any) => {
    const u = req.headers["x-test-user"];
    if (!u) return res.status(401).json({ error: "Unauthorized" });
    req.userId = String(u);
    next();
  },
}));

vi.mock("../../lib/rate-limit", () => ({
  publicApiLimiter: (_req: any, _res: any, next: any) => next(),
}));

vi.mock("../../lib/logger", () => ({
  logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
}));

vi.mock("@workspace/db", async (importOriginal) => {
  const actual = await importOriginal<any>();
  return { ...actual, db: { execute: async () => ({ rows: [] }) } };
});

vi.mock("../../lib/calendar-sync", () => ({
  buildGoogleAuthUrl: ({ state }: any) =>
    `https://accounts.google.com/o/oauth2/v2/auth?state=${encodeURIComponent(state)}`,
  disconnectConnection: async () => true,
  ensureWatchChannel: async () => null,
  getCalendarSyncConfig: () => ({
    configured: true,
    clientId: "cid",
    clientSecret: "test-secret",
    redirectUri: "https://bowdownvisuals.com/api/calendar-sync/callback",
  }),
  getConnectStatus: async () => ({ state: "disconnected" }),
  handleCalendarNotification: async () => ({ status: "ok" }),
  reconcileCalendarSync: async () => ({}),
  saveConnectionFromOAuth: async () => {},
}));

vi.mock("../../lib/google-calendar-client", () => ({
  getGoogleCalendarClient: () => ({ exchangeCode: h.exchangeCode }),
}));

import calendarSyncRouter from "../calendar-sync";

let server: any;
let base: string;
beforeAll(async () => {
  const app = express();
  app.use(express.json());
  app.use("/api", calendarSyncRouter);
  server = app.listen(0, "127.0.0.1");
  await new Promise<void>((r) => server.on("listening", r));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}/api`;
});
afterAll(async () => {
  await new Promise<void>((r) => server.close(() => r()));
});

async function connectState(body?: Record<string, unknown>): Promise<string> {
  const res = await fetch(`${base}/calendar-sync/connect`, {
    method: "POST",
    headers: { "Content-Type": "application/json", "x-test-user": "user-1" },
    body: JSON.stringify(body ?? {}),
  });
  expect(res.status).toBe(200);
  const data = (await res.json()) as { url: string };
  const state = new URL(data.url).searchParams.get("state");
  expect(state).toBeTruthy();
  return state!;
}

async function callback(state: string, extra = ""): Promise<string | null> {
  const res = await fetch(`${base}/calendar-sync/callback?code=abc&state=${encodeURIComponent(state)}${extra}`, {
    redirect: "manual",
  });
  expect(res.status).toBe(302);
  return res.headers.get("location");
}

describe("calendar-sync B-13 — OAuth return-to-World", () => {
  it("(a) a World-origin connect lands on /world with the connected signalling", async () => {
    const state = await connectState({ from: "world" });
    expect(await callback(state)).toBe("/world?calendar=connected");
  });

  it("(b) a markerless (2D) connect is unchanged — the store dashboard", async () => {
    const state = await connectState();
    expect(await callback(state)).toBe("/store/dashboard?calendar=connected");
  });

  it("(c) a tampered state falls back to the store dashboard error landing", async () => {
    const state = await connectState({ from: "world" });
    const tampered = `${state.slice(0, -1)}${state.endsWith("0") ? "1" : "0"}`;
    expect(await callback(tampered)).toBe("/store/dashboard?calendar=error");
  });

  it("(c) flipping the signed return flag invalidates the state — default error landing", async () => {
    const state = await connectState({ from: "world" });
    const parts = state.split(".");
    expect(parts).toHaveLength(4);
    parts[2] = "s";
    expect(await callback(parts.join("."))).toBe("/store/dashboard?calendar=error");
  });

  it("(c) an off-allowlist marker never becomes a redirect — default landing", async () => {
    const state = await connectState({ from: "https://evil.example.com" });
    const location = await callback(state);
    expect(location).toBe("/store/dashboard?calendar=connected");
    expect(location).not.toContain("evil");
  });

  it("(c) a return marker on the callback URL itself is ignored", async () => {
    const state = await connectState();
    expect(await callback(state, "&from=world&returnTo=https://evil.example.com")).toBe(
      "/store/dashboard?calendar=connected",
    );
  });

  it("(c) a wholly forged state falls back to the default error landing", async () => {
    expect(await callback("user-1.deadbeef.w.deadbeef")).toBe("/store/dashboard?calendar=error");
  });
});
