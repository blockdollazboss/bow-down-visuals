/**
 * POST /api/social/x/publish — the checkout (S1000-R4-E24).
 *
 * Publishing to X spends 100 Visual Bucs, but no test ever posted to
 * this rail (the sibling Instagram/Facebook/TikTok publish rails do
 * not cover X). Pinned here against the REAL router with the house
 * money-test pattern: a fake credits ledger with the real
 * chargeCredits contract (idempotency-key dedupe, OutOfCreditsError),
 * the REAL social-idempotency claim state machine running over a
 * fake DB in the shoutouts-checkout.test.ts style (real
 * @workspace/db schema, PgDialect-rendered WHERE matching) holding
 * the publish-attempt rows + the connected X account, a stubbed X
 * provider (lib/social-x), and the refund path the route actually
 * uses — lib/supabase-admin's addCreditsToProfile — wired back into
 * the same fake ledger so refunds are observable:
 *   - success charges 100 exactly once and returns the tweet id +
 *     creditsRemaining, attempt row lands `succeeded`;
 *   - a retry with the same client idempotencyKey is a replay —
 *     deduped:true, NO second charge, NO second post;
 *   - insufficient balance → 402 before any claim, charge, or post;
 *   - an X provider failure refunds the 100 in full and the attempt
 *     lands `failed` (route answers 502 x_error);
 *   - a retry after that failure reclaims the attempt, charges
 *     FRESH (the failure refund voided the attempt-scoped ledger
 *     key — S1000-R5-E01, fixing the R4-E24 defect this file used
 *     to pin), and posts — net charge exactly one 100 VB charge;
 *   - a retry with insufficient funds answers a clean 402.
 */
import { describe, it, expect, vi, beforeAll, afterAll, beforeEach } from "vitest";
import express from "express";
import type { AddressInfo } from "node:net";
import { PgDialect } from "drizzle-orm/pg-core";
import { randomUUID } from "node:crypto";

const USER_ID = "user-x-publisher";
const ACCOUNT_ID = "33333333-3333-4333-8333-333333333333";

const testState = vi.hoisted(() => ({
  userId: "user-x-publisher" as string | null,
  userCredits: 100_000 as number,
}));

const providerState = vi.hoisted(() => ({
  calls: 0,
  fails: false,
}));

const creditState = vi.hoisted(() => ({
  balance: 100_000,
  deductions: [] as Array<{ userId: string; cost: number; action: string; key: string | null }>,
  refunds: [] as Array<{ userId: string; amount: number; action: string }>,
  chargedKeys: new Set<string>(),
  failMode: null as null | "out_of_credits",
  reset() {
    this.balance = 100_000;
    this.deductions = [];
    this.refunds = [];
    this.chargedKeys = new Set<string>();
    this.failMode = null;
  },
}));

const dbState = vi.hoisted(() => ({
  attempts: [] as Array<Record<string, any>>,
  accounts: [] as Array<Record<string, any>>,
  reset() {
    this.attempts = [];
    this.accounts = [
      {
        id: "33333333-3333-4333-8333-333333333333",
        user_id: "user-x-publisher",
        platform: "x",
        provider_user_id: "x-user-1",
        username: "mayarue",
        access_token_encrypted: "enc-access-token",
        refresh_token_encrypted: "enc-refresh-token",
        token_expires_at: new Date(Date.now() + 3_600_000),
        created_at: new Date(),
        updated_at: new Date(),
      },
    ];
  },
}));

const dialect = new PgDialect();
function eqParams(cond: unknown): Map<string, unknown> {
  const { sql, params } = dialect.sqlToQuery(cond as never);
  const map = new Map<string, unknown>();
  const re = /"(\w+)"\s*=\s*\$(\d+)/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(sql)) !== null) {
    map.set(m[1]!, params[Number(m[2]) - 1]);
  }
  return map;
}
function matchesEq(row: Record<string, any>, cond: unknown): boolean {
  for (const [col, val] of eqParams(cond)) {
    if (row[col] !== val) return false;
  }
  return true;
}

vi.mock("../../middlewares/require-auth", () => ({
  requireAuth: (req: any, res: any, next: any) => {
    if (!testState.userId) {
      res.status(401).json({ error: "Unauthorized" });
      return;
    }
    req.userId = testState.userId;
    req.userCredits = testState.userCredits;
    next();
  },
}));

vi.mock("@workspace/db", async (importOriginal) => {
  const actual = await importOriginal<any>();
  const { socialAccountsTable, socialPublishAttemptsTable } = actual;

  const fakeDb: any = {
    select: () => ({
      from: (table: unknown) => ({
        where: (cond: unknown) => {
          const rows = () => {
            if (table === socialAccountsTable) {
              return dbState.accounts.filter((r) => matchesEq(r, cond));
            }
            if (table === socialPublishAttemptsTable) {
              return dbState.attempts.filter((r) => matchesEq(r, cond));
            }
            return [];
          };
          const chain: any = {
            limit: async () => rows(),
            orderBy: () => ({ limit: async () => rows() }),
            then: (res: any, rej: any) => Promise.resolve(rows()).then(res, rej),
          };
          return chain;
        },
      }),
    }),
    insert: (table: unknown) => ({
      values: (v: Record<string, any>) => {
        const doInsert = () => {
          if (table !== socialPublishAttemptsTable) return [];
          const dupe = dbState.attempts.find(
            (r) => r.user_id === v.user_id && r.idempotency_key === v.idempotency_key,
          );
          if (dupe) return [];
          const row = {
            id: randomUUID(),
            result: null,
            error: null,
            credits_deducted: false,
            created_at: new Date(),
            updated_at: new Date(),
            ...v,
          };
          dbState.attempts.push(row);
          return [row];
        };
        return {
          onConflictDoNothing: () => ({ returning: async () => doInsert() }),
          returning: async () => doInsert(),
        };
      },
    }),
    update: (table: unknown) => ({
      set: (patch: Record<string, any>) => ({
        where: (cond: unknown) => {
          const run = () => {
            const source =
              table === socialPublishAttemptsTable
                ? dbState.attempts
                : table === socialAccountsTable
                  ? dbState.accounts
                  : [];
            const hit = source.filter((r) => matchesEq(r, cond));
            for (const row of hit) Object.assign(row, patch);
            return hit;
          };
          return {
            returning: async () => run(),
            then: (res: any, rej: any) => Promise.resolve(run()).then(res, rej),
          };
        },
      }),
    }),
  };
  return { ...actual, db: fakeDb };
});

vi.mock("../../lib/credits", () => {
  class OutOfCreditsError extends Error {
    readonly status = 402;
    constructor() {
      super("out_of_credits");
      this.name = "OutOfCreditsError";
    }
  }
  class LedgerWriteError extends Error {
    readonly status = 500;
    constructor() {
      super("ledger_write_failed");
      this.name = "LedgerWriteError";
    }
  }
  return {
    OutOfCreditsError,
    LedgerWriteError,
    buildChargeIdempotencyKey: (scope: string, userId: string, clientKey: unknown, intent: unknown) => {
      if (typeof clientKey === "string" && clientKey.trim().length >= 8) {
        return `${scope}:${userId}:client:${clientKey.trim()}`;
      }
      const s = typeof intent === "string" ? intent : (JSON.stringify(intent) ?? "");
      let h = 0;
      for (let i = 0; i < s.length; i++) h = (h * 31 + s.charCodeAt(i)) | 0;
      return `${scope}:${userId}:h${h}`;
    },
    chargeCredits: async (
      userId: string,
      cost: number,
      record: { action: string },
      opts?: { idempotencyKey?: string | null },
    ) => {
      if (creditState.failMode === "out_of_credits") throw new OutOfCreditsError();
      const key = opts?.idempotencyKey ?? null;
      if (key && creditState.chargedKeys.has(key)) return creditState.balance;
      if (creditState.balance < cost) throw new OutOfCreditsError();
      creditState.balance -= cost;
      if (key) creditState.chargedKeys.add(key);
      creditState.deductions.push({ userId, cost, action: record.action, key });
      return creditState.balance;
    },
    refundCredits: async (userId: string, amount: number, record: { action: string }) => {
      creditState.balance += amount;
      creditState.refunds.push({ userId, amount, action: record.action });
    },
    refundCreditsGuaranteed: async (
      userId: string,
      amount: number,
      record: { action: string },
      opts?: { idempotencyKey?: string | null },
    ) => {
      creditState.balance += amount;
      creditState.refunds.push({ userId, amount, action: record.action });
      if (opts?.idempotencyKey) creditState.chargedKeys.delete(opts.idempotencyKey);
      return true;
    },
    voidChargeIdempotencyKey: async (key?: string) => {
      if (key) creditState.chargedKeys.delete(key);
      return true;
    },
    getCreditBalance: async () => creditState.balance,
  };
});

/* The X rail refunds through addCreditsToProfile (supabase-admin),
   NOT refundCredits — wire it into the same fake ledger so the
   refund leg is observable exactly where the route sends it. */
vi.mock("../../lib/supabase-admin", () => ({
  getSupabaseAdmin: () => null,
  addCreditsToProfile: async (userId: string, amount: number) => {
    creditState.balance += amount;
    creditState.refunds.push({ userId, amount, action: "addCreditsToProfile" });
  },
}));

vi.mock("../../lib/social-crypto", () => ({
  encryptToken: (v: string) => v,
  decryptToken: (v: string) => v,
  isSocialTokenKeyConfigured: () => true,
}));

vi.mock("../../lib/social-x", () => {
  class XApiError extends Error {
    readonly userMessage: string;
    constructor(message: string) {
      super(message);
      this.name = "XApiError";
      this.userMessage = message;
    }
  }
  return {
    XApiError,
    TWEET_MAX_CHARS: 280,
    buildXAuthUrl: () => "https://x.example.test/auth",
    generateCodeVerifier: () => "verifier",
    codeChallengeS256: () => "challenge",
    exchangeCodeForXTokens: async () => {
      throw new Error("not used by the publish rail");
    },
    refreshXTokens: async () => {
      throw new Error("not used by the publish rail");
    },
    fetchXUserInfo: async () => ({ userId: "x-user-1", username: "mayarue" }),
    downloadMediaBytes: async () => Buffer.from("media"),
    publishToX: async () => {
      providerState.calls++;
      if (providerState.fails) throw new XApiError("X rejected the post.");
      return { tweetId: "tweet-123", permalink: "https://x.com/mayarue/status/tweet-123" };
    },
  };
});

vi.mock("../../lib/social-meta", () => {
  class MetaApiError extends Error {
    readonly userMessage: string;
    constructor(message: string) {
      super(message);
      this.name = "MetaApiError";
      this.userMessage = message;
    }
  }
  const unused = async () => {
    throw new Error("not used by the X publish rail");
  };
  return {
    MetaApiError,
    buildAuthUrl: () => "",
    buildFacebookAuthUrl: () => "",
    exchangeCodeForLongLivedToken: unused,
    exchangeFacebookCodeForLongLivedToken: unused,
    fetchInstagramProfile: unused,
    listPages: unused,
    publishReelToInstagram: unused,
    publishVideoToPage: unused,
  };
});

vi.mock("../../lib/social-tiktok", () => {
  class TikTokApiError extends Error {
    readonly userMessage: string;
    constructor(message: string) {
      super(message);
      this.name = "TikTokApiError";
      this.userMessage = message;
    }
  }
  const unused = async () => {
    throw new Error("not used by the X publish rail");
  };
  return {
    TikTokApiError,
    buildTikTokAuthUrl: () => "",
    exchangeCodeForTikTokTokens: unused,
    refreshTikTokTokens: unused,
    fetchTikTokUserInfo: unused,
    uploadDraftToTikTok: unused,
    downloadVideoBytes: unused,
  };
});

vi.mock("../../lib/social-oauth-config", () => ({
  tiktokOAuthConfig: () => ({}),
  xOAuthConfig: () => ({}),
}));

vi.mock("../../lib/objectStorage", () => ({
  isStorageRef: (v: string) => typeof v === "string" && v.startsWith("supabase://"),
  refreshSupabaseStorageUrl: async (v: string) => v,
  refreshSupabaseStorageUrlsDeep: async (v: unknown) => v,
}));

vi.mock("../../lib/mirrorMedia", () => ({
  mirrorExternalMediaUrl: async () => null,
}));

vi.mock("../../lib/push-events", () => ({
  notifyUserEvent: async () => {},
}));

vi.mock("../../lib/ai-clients", () => ({
  getTextModel: () => "gpt-6.1-sol",
  LOW_REASONING_PARAMS: { reasoning_effort: "low" },
  getOpenAI: () => ({
    chat: { completions: { create: async () => ({ choices: [{ message: { content: "{}" } }] }) } },
  }),
}));

import socialRouter from "../social";

let baseUrl = "";
let server: ReturnType<typeof express.application.listen>;

beforeAll(async () => {
  const app = express();
  app.use(express.json());
  app.use((req: any, _res: any, next: any) => {
    req.log = { error: () => {}, info: () => {}, warn: () => {} };
    next();
  });
  app.use(socialRouter);
  await new Promise<void>((resolve) => {
    server = app.listen(0, () => resolve());
  });
  const { port } = server.address() as AddressInfo;
  baseUrl = `http://127.0.0.1:${port}`;
});

afterAll(async () => {
  await new Promise<void>((resolve) => server.close(() => resolve()));
});

beforeEach(() => {
  creditState.reset();
  dbState.reset();
  providerState.calls = 0;
  providerState.fails = false;
  testState.userId = USER_ID;
  testState.userCredits = 100_000;
});

const PUBLISH_BODY = {
  accountId: ACCOUNT_ID,
  text: "New single out Friday — Midnight Miles.",
  idempotencyKey: "publish-intent-0001",
};

async function postPublish(body: unknown): Promise<{ status: number; json: any }> {
  const res = await fetch(`${baseUrl}/social/x/publish`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
  const json = await res.json().catch(() => null);
  return { status: res.status, json };
}

describe("POST /social/x/publish charges the displayed 100 VB", () => {
  it("charges 100 once and returns the tweet + creditsRemaining", async () => {
    const res = await postPublish(PUBLISH_BODY);
    expect(res.status).toBe(200);
    expect(res.json?.tweetId).toBe("tweet-123");
    expect(res.json?.permalink).toBe("https://x.com/mayarue/status/tweet-123");
    expect(res.json?.creditsUsed).toBe(100);
    expect(res.json?.creditsRemaining).toBe(100_000 - 100);
    expect(creditState.deductions).toHaveLength(1);
    expect(creditState.deductions[0]).toMatchObject({
      userId: USER_ID,
      cost: 100,
      action: "social_x_post",
    });
    expect(creditState.deductions[0]!.key).toMatch(/^x-post:/);
    expect(providerState.calls).toBe(1);
    expect(dbState.attempts).toHaveLength(1);
    expect(dbState.attempts[0]?.status).toBe("succeeded");
    expect(dbState.attempts[0]?.credits_deducted).toBe(true);
  });

  it("a retry with the same idempotencyKey is a replay — no double charge, no double post", async () => {
    const first = await postPublish(PUBLISH_BODY);
    const second = await postPublish(PUBLISH_BODY);
    expect(first.status).toBe(200);
    expect(second.status).toBe(200);
    expect(second.json?.deduped).toBe(true);
    expect(second.json?.tweetId).toBe("tweet-123");
    expect(creditState.deductions).toHaveLength(1);
    expect(creditState.balance).toBe(100_000 - 100);
    expect(providerState.calls).toBe(1);
  });

  it("insufficient balance → 402 before any claim, charge, or post", async () => {
    testState.userCredits = 99;
    const res = await postPublish(PUBLISH_BODY);
    expect(res.status).toBe(402);
    expect(res.json?.error).toBe("out_of_credits");
    expect(creditState.deductions).toHaveLength(0);
    expect(providerState.calls).toBe(0);
    expect(dbState.attempts).toHaveLength(0);
  });

  it("an X provider failure refunds the 100 in full (502 x_error), attempt failed", async () => {
    providerState.fails = true;
    const res = await postPublish(PUBLISH_BODY);
    expect(res.status).toBe(502);
    expect(res.json?.error).toBe("x_error");
    expect(creditState.deductions).toHaveLength(1);
    expect(creditState.refunds).toHaveLength(1);
    expect(creditState.refunds[0]).toMatchObject({
      userId: USER_ID,
      amount: 100,
      action: "addCreditsToProfile",
    });
    expect(creditState.balance).toBe(100_000);
    expect(dbState.attempts[0]?.status).toBe("failed");
  });

  /* Was a DEFECT PIN (R4-E24) until S1000-R5-E01: the X rail keys
     its charge by attemptId (`x-post:${attemptId}`), the reclaim
     reuses the SAME attemptId, and the failure refund rode
     addCreditsToProfile without voiding the ledger key, so the real
     chargeCredits suppressed the retry's charge as a duplicate of
     the first, refunded charge — the retry posted for FREE and the
     user kept the refund (net charge 0 for a delivered post). The
     pin asserted that broken behaviour (1 deduction, balance
     100_000) so the defect could not regress silently. S1000-R5-E01
     fixed the route: the refund path now voids the x-post: key
     (CA-5/CA-6 pattern), so this case now asserts the CORRECTED
     behaviour — the retry charges again, exactly once. */
  it("retry after a refunded failure posts and charges again — net charge exactly one charge", async () => {
    providerState.fails = true;
    const failed = await postPublish(PUBLISH_BODY);
    expect(failed.status).toBe(502);
    providerState.fails = false;
    const retried = await postPublish(PUBLISH_BODY);
    expect(retried.status).toBe(200);
    expect(retried.json?.tweetId).toBe("tweet-123");
    /* The retry re-posted (provider called twice) and the attempt
       landed succeeded — and this time the retry's charge landed
       too: 2 deductions, 1 refund, net exactly one 100 VB charge
       for the one delivered post. No free delivery, no double
       charge. */
    expect(providerState.calls).toBe(2);
    expect(dbState.attempts[0]?.status).toBe("succeeded");
    expect(creditState.deductions).toHaveLength(2);
    expect(creditState.refunds).toHaveLength(1);
    expect(creditState.balance).toBe(100_000 - 100);
    expect(retried.json?.creditsRemaining).toBe(100_000 - 100);
  });

  it("retry after a refunded failure with insufficient funds → clean 402, no post, no charge", async () => {
    providerState.fails = true;
    const failed = await postPublish(PUBLISH_BODY);
    expect(failed.status).toBe(502);
    /* The refund landed, then the user spent down below the price. */
    creditState.balance = 50;
    testState.userCredits = 50;
    providerState.fails = false;
    const retried = await postPublish(PUBLISH_BODY);
    expect(retried.status).toBe(402);
    expect(retried.json?.error).toBe("out_of_credits");
    expect(providerState.calls).toBe(1);
    expect(creditState.deductions).toHaveLength(1);
    expect(creditState.balance).toBe(50);
  });
});
