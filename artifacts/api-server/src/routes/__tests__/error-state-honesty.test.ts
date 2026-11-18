/**
 * Error-state honesty (Stack 50 Wave 2, W2-31) — missing-table reads
 * must never dress up as an ordinary empty success.
 *
 * The house standard: a read whose table hasn't landed answers either
 * an honest 503 (notReady) or a flagged body carrying
 * `pending_setup: true` — the shape GET /co-posts/mine established and
 * the FE CoPostsPanel consumes. This suite pins the three sites that
 * used to return a BARE empty success:
 *   - GET /co-posts/by-profile/:profileId    → { posts: [], pending_setup: true }
 *   - GET /co-releases/by-profile/:profileId → { co_releases: [], pending_setup: true }
 *   - GET /evergreen/proposals               → 503 EVERGREEN_NOT_READY
 *     (the same notReady its six sibling sites in evergreen.ts use)
 *
 * And it pins the deliberate exception: GET /community-grants degrades
 * to { current: null, past: [] } BY DESIGN (route header: "No round ⇒
 * current: null, the honest empty state"; writes still answer 503).
 * That surface's empty state is indistinguishable from a real
 * no-round state on purpose — confirmed-and-closed in W2-31, not a
 * defect to flag.
 *
 * Harness: @workspace/db is replaced with a stub whose every query
 * rejects with a Postgres 42P01 (undefined table) error — exactly what
 * a pre-migration deploy produces.
 */
import { describe, it, expect, vi, beforeAll, afterAll } from "vitest";
import express from "express";
import type { AddressInfo } from "node:net";

const USER = "00000000-0000-4000-8000-0000000000a1";
const PROFILE = "11111111-1111-4111-8111-1111111111a1";

function missingTableError(): Error & { code: string } {
  const err = new Error(
    'relation "post_co_authors" does not exist; relation "co_release_sides" does not exist; ' +
      'relation "evergreen_proposals" does not exist; relation "community_grant_rounds" does not exist',
  ) as Error & { code: string };
  err.code = "42P01";
  return err;
}

/* A drizzle-shaped chain: every builder method returns the chain, and
   awaiting the chain rejects with the missing-table error. */
function rejectingChain(): any {
  const chain: any = new Proxy(
    {},
    {
      get(_t, prop) {
        if (prop === "then") {
          return (res: any, rej: any) => Promise.reject(missingTableError()).then(res, rej);
        }
        return () => chain;
      },
    },
  );
  return chain;
}

vi.mock("../../middlewares/require-auth", () => ({
  requireAuth: (req: any, _res: any, next: any) => {
    req.userId = USER;
    req.userCredits = 0;
    req.log = { info() {}, warn() {}, error() {} };
    next();
  },
}));

vi.mock("../../lib/rate-limit", async (importOriginal) => {
  const actual = await importOriginal<any>();
  return {
    ...actual,
    publicApiLimiter: (_req: any, _res: any, next: any) => next(),
  };
});

vi.mock("../../lib/optional-auth", () => ({
  resolveOptionalSession: async () => null,
}));

vi.mock("../../lib/mirrorMedia", () => ({
  mirrorExternalMediaUrl: async (v: unknown) => v,
  isExternalHttpUrl: (v: unknown) => typeof v === "string" && /^https?:\/\//i.test(v),
  isPermanentMediaValue: () => false,
}));

vi.mock("@workspace/db", async (importOriginal) => {
  const actual = await importOriginal<any>();
  const dbStub = {
    select: () => rejectingChain(),
    insert: () => rejectingChain(),
    update: () => rejectingChain(),
    delete: () => rejectingChain(),
  };
  return { ...actual, db: dbStub };
});

import coPostsRouter from "../co-posts";
import coReleasesRouter from "../co-releases";
import evergreenRouter from "../evergreen";
import communityGrantsRouter from "../community-grants";

const realFetch = globalThis.fetch;
let server: any;
let baseUrl: string;

beforeAll(async () => {
  const app = express();
  app.use(express.json());
  app.use("/api", coPostsRouter);
  app.use("/api", coReleasesRouter);
  app.use("/api", evergreenRouter);
  app.use("/api", communityGrantsRouter);
  server = app.listen(0, "127.0.0.1");
  await new Promise<void>((r) => server.on("listening", r));
  baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}/api`;
});

afterAll(async () => {
  await new Promise<void>((r) => server.close(() => r()));
});

async function get(path: string) {
  const res = await realFetch(`${baseUrl}${path}`);
  const json = (await res.json().catch(() => null)) as any;
  return { status: res.status, json };
}

describe("W2-31 missing-table reads are flagged, never bare empty success", () => {
  it("GET /co-posts/by-profile/:profileId flags pending_setup (matching /mine)", async () => {
    const { status, json } = await get(`/co-posts/by-profile/${PROFILE}`);
    expect(status).toBe(200);
    expect(json).toEqual({ posts: [], pending_setup: true });
  });

  it("GET /co-releases/by-profile/:profileId flags pending_setup (matching /mine)", async () => {
    const { status, json } = await get(`/co-releases/by-profile/${PROFILE}`);
    expect(status).toBe(200);
    expect(json).toEqual({ co_releases: [], pending_setup: true });
  });

  it("GET /evergreen/proposals answers the file's own notReady 503", async () => {
    const { status, json } = await get(`/evergreen/proposals`);
    expect(status).toBe(503);
    expect(json?.error).toBe("evergreen_not_ready");
  });

  it("GET /community-grants keeps its deliberate degraded empty surface (confirm-and-close)", async () => {
    const { status, json } = await get(`/community-grants`);
    expect(status).toBe(200);
    expect(json).toEqual({ current: null, past: [] });
  });
});
