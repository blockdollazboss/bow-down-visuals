/**
 * POST /api/song-inspo/generate — the checkout (S1000-R2-E07).
 *
 * Generating song inspiration spends 200 Visual Bucs, but no test
 * ever called this checkout — only frontend desk/bench tests
 * mentioned the path. (The analyze endpoint on the same file is
 * FREE — only generate charges — and that is pinned here too.)
 * Pinned against the REAL router with the house money-test pattern
 * (subtitle-styler-checkout.test.ts): a fake credits ledger with the
 * real chargeCredits contract (idempotency-key dedupe,
 * OutOfCreditsError), a fake stored-results rail, a stubbed OpenAI
 * client (no network, no provider spend), and stubbed generation
 * history + DB (no database touch):
 *   - generate success charges 200 exactly once and returns the song
 *     package + creditsRemaining;
 *   - a retry of the same DNA is NOT charged twice (durable replay
 *     answers first, free);
 *   - insufficient balance → standard 402, no charge, no provider call;
 *   - a charge that refuses mid-flight → 402, no charge, no provider call;
 *   - a failed generation refunds the charge in full;
 *   - the free analyze endpoint returns style DNA with NO charge.
 */
import { describe, it, expect, vi, beforeAll, afterAll, beforeEach } from "vitest";
import express from "express";
import type { AddressInfo } from "node:net";

const testState = vi.hoisted(() => ({
  userId: "user-inspo-ok" as string | null,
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

const storedState = vi.hoisted(() => ({
  results: new Map<string, Record<string, unknown>>(),
  reset() {
    this.results.clear();
  },
}));

vi.mock("../../../middlewares/require-auth", () => ({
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

vi.mock("../../../lib/credits", () => {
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
  };
});

vi.mock("../../../lib/generation-stored-results", () => ({
  findStoredGenerationResult: async (_scope: string, key: string, _userId: string) =>
    storedState.results.get(key) ?? null,
  storeGenerationResult: async (_scope: string, key: string, _userId: string, body: Record<string, unknown>) => {
    storedState.results.set(key, body);
  },
}));

vi.mock("../../../lib/ai-clients", () => ({
  getTextModel: () => "gpt-6.1-sol",
  getOpenAI: () => ({
    chat: {
      completions: {
        create: async () => {
          providerState.calls++;
          if (providerState.fails) throw new Error("provider down");
          return {
            choices: [
              {
                message: {
                  content:
                    "## SONG CONCEPT\nA late-night drive song about coming home.\n\n" +
                    "## BEST SONG TITLE\nMidnight Miles\n\n" +
                    "## FULL LYRICS\nVerse 1 ... hook ... verse 2 ...\n\n" +
                    "## HOOK\nMidnight miles, coming home to you\n",
                },
              },
            ],
          };
        },
      },
    },
  }),
}));

vi.mock("../../../lib/payment-record", () => ({
  recordGenerationHistory: async () => "gen-inspo-1",
  markGenerationHistoryCharged: async () => {},
}));

vi.mock("@workspace/db", () => ({
  db: {},
  inspoVibePresetsTable: {},
}));

const DNA_CONTENT = JSON.stringify({
  genre: "alt-R&B",
  subGenre: "drill-soul",
  bpm: "92",
  key: "A minor",
  mood: ["late-night", "smooth"],
  vocalCharacter: "soft, close-mic, airy ad-libs",
  instrumentation: ["808s", " Rhodes", "vinyl crackle"],
  arrangementNotes: "Slow build, drop the drums out on the bridge.",
  vibeSummary: "Late-2010s Toronto R&B, after-hours and smooth.",
  eraReferences: "late-2010s Toronto R&B",
  cleanOrExplicit: "clean",
});

/* The free analyze step calls api.openai.com via global fetch; the
   test's own HTTP calls go to the local server. Route localhost
   through to the real fetch, api.openai.com to the canned DNA. */
const realFetch = globalThis.fetch.bind(globalThis);

import songInspoRouter from "../song-inspo";

let baseUrl = "";
let server: ReturnType<typeof express.application.listen>;

beforeAll(async () => {
  process.env["OPENAI_API_KEY"] = "test-key";
  vi.stubGlobal("fetch", async (url: any, init?: any) => {
    const u = String(url);
    if (u.startsWith("http://127.0.0.1")) return realFetch(u, init);
    if (u.includes("api.openai.com")) {
      return {
        ok: true,
        status: 200,
        json: async () => ({ choices: [{ message: { content: DNA_CONTENT } }] }),
      };
    }
    return realFetch(u, init);
  });
  const app = express();
  app.use(express.json());
  app.use((req: any, _res: any, next: any) => {
    req.log = { error: () => {}, info: () => {}, warn: () => {} };
    next();
  });
  app.use(songInspoRouter);
  await new Promise<void>((resolve) => {
    server = app.listen(0, () => resolve());
  });
  const { port } = server.address() as AddressInfo;
  baseUrl = `http://127.0.0.1:${port}`;
});

afterAll(async () => {
  vi.unstubAllGlobals();
  await new Promise<void>((resolve) => server.close(() => resolve()));
});

beforeEach(() => {
  creditState.reset();
  storedState.reset();
  providerState.calls = 0;
  providerState.fails = false;
  testState.userCredits = 100_000;
});

const GENERATE_BODY = {
  styleDna: {
    genre: "alt-R&B",
    subGenre: "drill-soul",
    bpm: "92",
    key: "A minor",
    mood: ["late-night", "smooth"],
    vocalCharacter: "soft, close-mic, airy ad-libs",
    instrumentation: ["808s", "Rhodes"],
    arrangementNotes: "Slow build, drop the drums out on the bridge.",
    vibeSummary: "Late-2010s Toronto R&B, after-hours and smooth.",
    eraReferences: "late-2010s Toronto R&B",
    cleanOrExplicit: "clean",
  },
  notes: "Make it a late-night drive song.",
  artistName: "Maya Rue",
  songTitle: "Midnight Miles",
};

async function postGenerate(body: unknown): Promise<{ status: number; json: any }> {
  const res = await fetch(`${baseUrl}/song-inspo/generate`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
  const json = await res.json().catch(() => null);
  return { status: res.status, json };
}

describe("POST /song-inspo/generate charges the displayed 200 VB", () => {
  it("charges 200 once and returns the song package + creditsRemaining", async () => {
    testState.userId = "user-inspo-ok";
    const res = await postGenerate(GENERATE_BODY);
    expect(res.status).toBe(200);
    expect(res.json?.result).toContain("## SONG CONCEPT");
    expect(res.json?.result).toContain("Midnight Miles");
    expect(res.json?.genHistoryId).toBe("gen-inspo-1");
    expect(res.json?.creditsRemaining).toBe(100_000 - 200);
    expect(creditState.deductions).toHaveLength(1);
    expect(creditState.deductions[0]).toMatchObject({
      userId: "user-inspo-ok",
      cost: 200,
      action: "Inspo Mode Song",
    });
    expect(creditState.deductions[0]!.key).toMatch(/^song-inspo:user-inspo-ok:/);
    expect(providerState.calls).toBe(1);
  });

  it("a retry of the same DNA is NOT charged twice (durable replay, free)", async () => {
    testState.userId = "user-inspo-retry";
    const first = await postGenerate(GENERATE_BODY);
    const second = await postGenerate(GENERATE_BODY);
    expect(first.status).toBe(200);
    expect(second.status).toBe(200);
    expect(second.json?.replayed).toBe(true);
    expect(creditState.deductions).toHaveLength(1);
    expect(creditState.balance).toBe(100_000 - 200);
    expect(providerState.calls).toBe(1);
  });

  it("insufficient balance → standard 402, no charge, no provider call", async () => {
    testState.userId = "user-inspo-broke";
    testState.userCredits = 50;
    const res = await postGenerate(GENERATE_BODY);
    expect(res.status).toBe(402);
    expect(res.json?.error).toBe("out_of_credits");
    expect(creditState.deductions).toHaveLength(0);
    expect(providerState.calls).toBe(0);
  });

  it("a charge that refuses mid-flight → 402, no charge, no provider call", async () => {
    testState.userId = "user-inspo-refused";
    creditState.failMode = "out_of_credits";
    const res = await postGenerate(GENERATE_BODY);
    expect(res.status).toBe(402);
    expect(res.json?.error).toBe("out_of_credits");
    expect(creditState.deductions).toHaveLength(0);
    expect(providerState.calls).toBe(0);
  });

  it("a failed generation refunds the charge in full", async () => {
    testState.userId = "user-inspo-fail";
    providerState.fails = true;
    const res = await postGenerate(GENERATE_BODY);
    expect(res.status).toBe(500);
    expect(res.json?.error).toBe("Inspo song generation failed.");
    expect(creditState.deductions).toHaveLength(1);
    expect(creditState.refunds).toHaveLength(1);
    expect(creditState.refunds[0]).toMatchObject({ userId: "user-inspo-fail", amount: 200 });
    expect(creditState.balance).toBe(100_000);
  });

  it("the analyze endpoint is FREE — style DNA with no charge", async () => {
    testState.userId = "user-inspo-free";
    const res = await fetch(`${baseUrl}/song-inspo/analyze`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ playlistInput: "late-night Toronto R&B, smooth 808s", notes: "" }),
    });
    expect(res.status).toBe(200);
    const json = (await res.json()) as any;
    expect(json?.styleDna?.genre).toBe("alt-R&B");
    expect(creditState.deductions).toHaveLength(0);
    expect(creditState.balance).toBe(100_000);
  });
});
