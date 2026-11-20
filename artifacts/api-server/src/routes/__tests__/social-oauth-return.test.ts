/**
 * social OAuth return (Stack 50 wave 3, item B-13) — the REAL
 * social router's Instagram / TikTok / X connect flows, with the
 * provider libs, crypto and DB mocked at their module seams.
 *
 * Pins, per platform family:
 *  (a) an auth-url minted with ?from=world (the SchedulerDesk's
 *      request) binds the World return to the login state, and
 *      its callback lands on /world with the SAME ?social=…
 *      signalling the /settings landing uses;
 *  (b) an auth-url with no marker (the 2D ConnectedAccounts flow)
 *      is unchanged — callbacks land on /settings exactly as
 *      before;
 *  (c) a forged/unknown state, an off-allowlist marker value, and
 *      a marker smuggled onto the callback URL all fall back to
 *      the /settings default — never /world, never an open
 *      redirect to a third-party origin.
 */
import { describe, it, expect, vi, beforeAll, afterAll } from "vitest";
import express from "express";
import type { AddressInfo } from "node:net";

vi.mock("../../middlewares/require-auth", () => ({
  requireAuth: (req: any, res: any, next: any) => {
    const u = req.headers["x-test-user"];
    if (!u) return res.status(401).json({ error: "Unauthorized" });
    req.userId = String(u);
    next();
  },
}));

vi.mock("../../lib/logger", () => ({
  logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
}));

vi.mock("@workspace/db", async (importOriginal) => {
  const actual = await importOriginal<any>();
  const insertChain = {
    onConflictDoUpdate: async () => {},
    then: (resolve: (v?: unknown) => void) => resolve(),
  };
  const stubDb = {
    insert: () => ({ values: () => insertChain }),
    delete: () => ({ where: async () => {} }),
  };
  return { ...actual, db: stubDb };
});

vi.mock("../../lib/ai-clients", () => ({
  getOpenAI: () => null,
  getTextModel: () => "test-model",
  LOW_REASONING_PARAMS: {},
}));
vi.mock("../../lib/credits", () => ({
  chargeCredits: vi.fn(),
  refundCredits: vi.fn(),
  buildChargeIdempotencyKey: () => "k",
  voidChargeIdempotencyKey: vi.fn(),
  getCreditBalance: async () => 0,
  OutOfCreditsError: class OutOfCreditsError extends Error {},
  LedgerWriteError: class LedgerWriteError extends Error {},
}));
vi.mock("../../lib/push-events", () => ({ notifyUserEvent: vi.fn() }));
vi.mock("../../lib/supabase-admin", () => ({
  getSupabaseAdmin: () => null,
  addCreditsToProfile: vi.fn(async () => {}),
}));
vi.mock("../../lib/social-crypto", () => ({
  encryptToken: () => "enc",
  decryptToken: () => "tok",
  isSocialTokenKeyConfigured: () => true,
}));
vi.mock("../../lib/objectStorage", () => ({
  refreshSupabaseStorageUrl: async (u: string) => u,
  refreshSupabaseStorageUrlsDeep: async (v: unknown) => v,
  isStorageRef: () => false,
}));
vi.mock("../../lib/mirrorMedia", () => ({ mirrorExternalMediaUrl: async () => null }));
vi.mock("../../lib/keyword-automations", () => ({ queueKeywordComment: vi.fn() }));
vi.mock("../../lib/pg-errors", () => ({ isMissingSchemaError: () => false }));
vi.mock("../../middlewares/require-tier", () => ({ resolveCreatorTier: async () => null }));
vi.mock("../../lib/admin", () => ({ isAdminUserId: () => false }));
vi.mock("../../lib/moderation-enforcement", () => ({ postingGate: () => null }));
vi.mock("../../lib/ai-boosts", () => ({
  fundingFor: () => ({}),
  getAiBoostState: vi.fn(),
  refundAiBoost: vi.fn(),
  tryConsumeAiBoost: vi.fn(),
}));

vi.mock("../../lib/social-meta", () => {
  class MetaApiError extends Error {
    userMessage: string;
    constructor(m: string) {
      super(m);
      this.userMessage = m;
    }
  }
  return {
    buildAuthUrl: (_cfg: unknown, state: string) => `https://meta.example/auth?state=${state}`,
    buildFacebookAuthUrl: (_cfg: unknown, state: string) => `https://meta.example/fb?state=${state}`,
    exchangeCodeForLongLivedToken: async () => ({ accessToken: "at", expiresInSec: 3600, igUserId: "ig1" }),
    exchangeFacebookCodeForLongLivedToken: async () => ({ accessToken: "at" }),
    fetchInstagramProfile: async () => ({ igUserId: "ig1", username: "king" }),
    listPages: async () => [{ pageId: "p1", pageName: "Page One", pageAccessToken: "pt" }],
    publishReelToInstagram: vi.fn(),
    publishVideoToPage: vi.fn(),
    MetaApiError,
  };
});

vi.mock("../../lib/social-idempotency", () => ({
  claimPublishAttempt: vi.fn(),
  createDrizzleAttemptStore: () => ({}),
}));

vi.mock("../../lib/social-tiktok", () => {
  class TikTokApiError extends Error {
    userMessage: string;
    constructor(m: string) {
      super(m);
      this.userMessage = m;
    }
  }
  return {
    buildTikTokAuthUrl: (_cfg: unknown, state: string) => `https://tiktok.example/auth?state=${state}`,
    exchangeCodeForTikTokTokens: async () => ({ accessToken: "a", refreshToken: "r", expiresInSec: 3600 }),
    refreshTikTokTokens: vi.fn(),
    fetchTikTokUserInfo: async () => ({ openId: "o1", displayName: "King" }),
    uploadDraftToTikTok: vi.fn(),
    downloadVideoBytes: vi.fn(),
    TikTokApiError,
  };
});

vi.mock("../../lib/social-x", () => {
  class XApiError extends Error {
    userMessage: string;
    constructor(m: string) {
      super(m);
      this.userMessage = m;
    }
  }
  return {
    buildXAuthUrl: (_cfg: unknown, state: string) => `https://x.example/auth?state=${state}`,
    generateCodeVerifier: () => "verifier-1",
    codeChallengeS256: () => "challenge-1",
    exchangeCodeForXTokens: async () => ({ accessToken: "a", refreshToken: "r", expiresInSec: 3600 }),
    refreshXTokens: vi.fn(),
    fetchXUserInfo: async () => ({ userId: "x1", username: "king" }),
    publishToX: vi.fn(),
    downloadMediaBytes: vi.fn(),
    TWEET_MAX_CHARS: 280,
    XApiError,
  };
});

vi.mock("../../lib/close-friends", () => ({
  audienceVisible: () => true,
  circleAuthorIdsFor: async () => [],
  evaluateMemberPost: () => ({}),
  buildMemberPostLock: () => ({}),
}));
vi.mock("../../lib/fan-tier-gate", () => ({ orderFanTiers: (x: unknown) => x }));
vi.mock("../../lib/content-warnings", () => ({ contentCoverFor: () => null }));
vi.mock("../../lib/for-you", () => ({
  affinityScore: () => 0,
  forYouScore: () => 0,
  whyReason: () => "",
}));
vi.mock("../../lib/co-posts", () => ({
  deriveCoPostState: () => null,
  isCoPostVisibleInFeed: () => true,
}));
vi.mock("../../lib/co-posts-db", () => ({
  loadCoPostsGuarded: async () => [],
  coAuthorSummaries: async () => [],
  fetchProfilesById: async () => [],
}));
vi.mock("../../lib/live-ws", () => ({ verifyAccessToken: async () => null }));
vi.mock("../../lib/alt-text", () => ({
  ALT_TEXT_MAX_CHARS: 200,
  sanitizeAttachmentAlts: (x: unknown) => x,
}));

import socialRouter from "../social";

const ORIGIN = "https://bowdownvisuals.com";
let server: any;
let base: string;
beforeAll(async () => {
  process.env["INSTAGRAM_APP_ID"] = "ig-app";
  process.env["INSTAGRAM_APP_SECRET"] = "ig-secret";
  process.env["META_APP_ID"] = "meta-app";
  process.env["META_APP_SECRET"] = "meta-secret";
  /* D4-05: redirect URIs are explicitly configured here (as a real
     deployment configures them) — the code no longer defaults an
     unset redirect URI to the production origin. */
  process.env["META_REDIRECT_URI"] = "https://bowdownvisuals.com/api/social/instagram/callback";
  process.env["META_FACEBOOK_REDIRECT_URI"] = "https://bowdownvisuals.com/api/social/facebook/callback";
  process.env["TIKTOK_CLIENT_KEY"] = "tt-key";
  process.env["TIKTOK_CLIENT_SECRET"] = "tt-secret";
  process.env["TIKTOK_REDIRECT_URI"] = "https://bowdownvisuals.com/api/social/tiktok/callback";
  process.env["X_CLIENT_ID"] = "x-id";
  process.env["X_CLIENT_SECRET"] = "x-secret";
  process.env["X_REDIRECT_URI"] = "https://bowdownvisuals.com/api/social/x/callback";
  const app = express();
  app.use(express.json());
  app.use("/api", socialRouter);
  server = app.listen(0, "127.0.0.1");
  await new Promise<void>((r) => server.on("listening", r));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}/api`;
});
afterAll(async () => {
  await new Promise<void>((r) => server.close(() => r()));
});

async function authState(platform: string, query = ""): Promise<string> {
  const res = await fetch(`${base}/social/${platform}/auth-url${query}`, {
    headers: { "x-test-user": "user-1" },
  });
  expect(res.status).toBe(200);
  const data = (await res.json()) as { authUrl: string };
  const state = new URL(data.authUrl).searchParams.get("state");
  expect(state).toBeTruthy();
  return state!;
}

async function callback(platform: string, state: string, extra = ""): Promise<string | null> {
  const res = await fetch(
    `${base}/social/${platform}/callback?code=abc&state=${encodeURIComponent(state)}${extra}`,
    { redirect: "manual" },
  );
  expect([301, 302, 303, 307, 308]).toContain(res.status);
  return res.headers.get("location");
}

describe("social B-13 — OAuth return-to-World", () => {
  it("(a) Instagram: a World-origin flow lands on /world with the settings signalling", async () => {
    const state = await authState("instagram", "?from=world");
    expect(await callback("instagram", state)).toBe(`${ORIGIN}/world?social=instagram_connected`);
  });

  it("(b) Instagram: a markerless (2D) flow is unchanged — /settings", async () => {
    const state = await authState("instagram");
    expect(await callback("instagram", state)).toBe(`${ORIGIN}/settings?social=instagram_connected`);
  });

  it("(a) TikTok: a World-origin flow lands on /world", async () => {
    const state = await authState("tiktok", "?from=world");
    expect(await callback("tiktok", state)).toBe(`${ORIGIN}/world?social=tiktok_connected`);
  });

  it("(b) TikTok: a markerless flow is unchanged — /settings", async () => {
    const state = await authState("tiktok");
    expect(await callback("tiktok", state)).toBe(`${ORIGIN}/settings?social=tiktok_connected`);
  });

  it("(a) X: a World-origin flow lands on /world (PKCE state carries the return too)", async () => {
    const state = await authState("x", "?from=world");
    expect(await callback("x", state)).toBe(`${ORIGIN}/world?social=x_connected`);
  });

  it("(b) Facebook: a markerless flow is unchanged — /settings", async () => {
    const state = await authState("facebook");
    expect(await callback("facebook", state)).toBe(`${ORIGIN}/settings?social=facebook_connected`);
  });

  it("(a) Facebook: a World-origin flow lands on /world", async () => {
    const state = await authState("facebook", "?from=world");
    expect(await callback("facebook", state)).toBe(`${ORIGIN}/world?social=facebook_connected`);
  });

  it("(c) a forged state falls back to the /settings error landing — never /world", async () => {
    const location = await callback("instagram", "forged-state-value");
    expect(location).toBe(`${ORIGIN}/settings?social=error&reason=bad_state`);
  });

  it("(c) an off-allowlist marker never becomes a redirect", async () => {
    const state = await authState("instagram", "?from=https%3A%2F%2Fevil.example.com");
    const location = await callback("instagram", state);
    expect(location).toBe(`${ORIGIN}/settings?social=instagram_connected`);
    expect(location).not.toContain("evil");
  });

  it("(c) a marker smuggled onto the callback URL itself is ignored", async () => {
    const state = await authState("instagram");
    const location = await callback("instagram", state, "&from=world");
    expect(location).toBe(`${ORIGIN}/settings?social=instagram_connected`);
  });

  it("(c) a state minted for one platform cannot be replayed on another", async () => {
    const state = await authState("instagram", "?from=world");
    const location = await callback("tiktok", state);
    expect(location).toContain(`${ORIGIN}/settings?social=tiktok_error`);
    expect(location).not.toContain("/world");
  });
});

describe("social D4-05 — house copy + no production default", () => {
  it("an unconfigured Instagram connect answers house copy — no env names, no internals", async () => {
    const saved = process.env["INSTAGRAM_APP_ID"];
    delete process.env["INSTAGRAM_APP_ID"];
    try {
      const res = await fetch(`${base}/social/instagram/auth-url`, {
        headers: { "x-test-user": "user-1" },
      });
      expect(res.status).toBe(503);
      const data = (await res.json()) as { error: string; message: string };
      expect(data.error).toBe("not_configured");
      expect(data.message).toBe("Instagram auto-post isn't configured yet.");
      expect(data.message).not.toContain("INSTAGRAM_APP");
    } finally {
      process.env["INSTAGRAM_APP_ID"] = saved;
    }
  });

  it("an unconfigured Facebook connect answers house copy — no env names, no internals", async () => {
    const saved = process.env["META_APP_ID"];
    delete process.env["META_APP_ID"];
    try {
      const res = await fetch(`${base}/social/facebook/auth-url`, {
        headers: { "x-test-user": "user-1" },
      });
      expect(res.status).toBe(503);
      const data = (await res.json()) as { error: string; message: string };
      expect(data.error).toBe("not_configured");
      expect(data.message).toBe("Facebook auto-post isn't configured yet.");
      expect(data.message).not.toContain("META_APP");
    } finally {
      process.env["META_APP_ID"] = saved;
    }
  });

  it("with META_REDIRECT_URI unset, the callback lands on THIS deployment's origin — never production", async () => {
    const state = await authState("instagram");
    const saved = process.env["META_REDIRECT_URI"];
    delete process.env["META_REDIRECT_URI"];
    try {
      const location = await callback("instagram", state);
      const requestOrigin = base.replace(/\/api$/, "");
      expect(location).toBe(`${requestOrigin}/settings?social=instagram_connected`);
      expect(location).not.toContain("bowdownvisuals.com");
    } finally {
      process.env["META_REDIRECT_URI"] = saved;
    }
  });
});
