/**
 * POST /api/animated-text — the checkout (S1000-R2-E09).
 *
 * Animating text spends 200 Visual Bucs, but no test ever called
 * this checkout — only a static registry pin asserted the price.
 * Pinned here against the REAL router with the house money-test
 * pattern (subtitle-styler-checkout.test.ts): a fake credits ledger
 * with the real chargeCredits contract (idempotency-key dedupe,
 * OutOfCreditsError), the real CA-6 replay guard over a fake
 * stored-results rail, a stubbed ffmpeg (writes a dummy rendered
 * file) and stubbed storage (no network, no provider spend):
 *   - success charges 200 exactly once and returns the video URL +
 *     creditsRemaining;
 *   - a retry of the same request is NOT charged twice (replay
 *     answers first, free);
 *   - insufficient balance → standard 402, no charge, no ffmpeg run;
 *   - a charge that refuses mid-flight → 402, no charge, no ffmpeg run;
 *   - a failed render refunds the charge in full.
 */
import { describe, it, expect, vi, beforeAll, afterAll, beforeEach } from "vitest";
import express from "express";
import type { AddressInfo } from "node:net";
import { writeFileSync } from "node:fs";

const testState = vi.hoisted(() => ({
  userId: "user-anim-ok" as string | null,
  userCredits: 100_000 as number,
}));

const ffmpegState = vi.hoisted(() => ({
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

/* ffmpeg (promisified execFile — the mock has no custom promisify, so
   the generic promisify resolves with the callback's first success
   value: pass it the { stdout, stderr } object the real promisified
   execFile resolves with): write a dummy rendered file to the output
   path (the last argv element) so the route's readFile lands;
   optionally fail. */
vi.mock("child_process", () => ({
  execFile: (
    _file: string,
    args: string[],
    _opts: unknown,
    cb: (err: Error | null, result?: { stdout: string; stderr: string }) => void,
  ) => {
    ffmpegState.calls++;
    if (ffmpegState.fails) {
      cb(new Error("ffmpeg boom"));
      return;
    }
    writeFileSync(args[args.length - 1]!, Buffer.from("fake-animated-video"));
    cb(null, { stdout: "", stderr: "" });
  },
}));

vi.mock("../../../lib/objectStorage", () => ({
  uploadMediaToSupabaseStorage: async () => "animated-text/test-user/fake.mp4",
  refreshSupabaseStorageUrl: async (ref: string) => `https://cdn.example.test/${ref}`,
}));

import textAnimatorRouter from "../text-animator";

let baseUrl = "";
let server: ReturnType<typeof express.application.listen>;

beforeAll(async () => {
  const app = express();
  app.use(express.json());
  app.use((req: any, _res: any, next: any) => {
    req.log = { error: () => {}, info: () => {}, warn: () => {} };
    next();
  });
  app.use(textAnimatorRouter);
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
  storedState.reset();
  ffmpegState.calls = 0;
  ffmpegState.fails = false;
  testState.userCredits = 100_000;
});

const ANIM_BODY = {
  text: "MIDNIGHT MILES",
  style: "fade-in",
  background: "#000000",
  textColor: "#ffffff",
};

async function postAnimate(body: unknown): Promise<{ status: number; json: any }> {
  const res = await fetch(`${baseUrl}/animated-text`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
  const json = await res.json().catch(() => null);
  return { status: res.status, json };
}

describe("POST /animated-text charges the displayed 200 VB", () => {
  it("charges 200 once and returns the video URL + creditsRemaining", async () => {
    testState.userId = "user-anim-ok";
    const res = await postAnimate(ANIM_BODY);
    expect(res.status).toBe(200);
    expect(res.json?.url).toBe("https://cdn.example.test/animated-text/test-user/fake.mp4");
    expect(res.json?.style).toBe("fade-in");
    expect(res.json?.durationSeconds).toBe(5);
    expect(res.json?.creditsRemaining).toBe(100_000 - 200);
    expect(creditState.deductions).toHaveLength(1);
    expect(creditState.deductions[0]).toMatchObject({
      userId: "user-anim-ok",
      cost: 200,
      action: "Animated Text (fade-in)",
    });
    expect(creditState.deductions[0]!.key).toMatch(/^animated-text:user-anim-ok:/);
    expect(ffmpegState.calls).toBe(1);
  });

  it("a retry of the same request is NOT charged twice (replay, free)", async () => {
    testState.userId = "user-anim-retry";
    const first = await postAnimate(ANIM_BODY);
    const second = await postAnimate(ANIM_BODY);
    expect(first.status).toBe(200);
    expect(second.status).toBe(200);
    expect(second.json?.replayed).toBe(true);
    expect(creditState.deductions).toHaveLength(1);
    expect(creditState.balance).toBe(100_000 - 200);
    expect(ffmpegState.calls).toBe(1);
  });

  it("insufficient balance → standard 402, no charge, no ffmpeg run", async () => {
    testState.userId = "user-anim-broke";
    testState.userCredits = 50;
    const res = await postAnimate(ANIM_BODY);
    expect(res.status).toBe(402);
    expect(res.json?.error).toBe("out_of_credits");
    expect(res.json?.message).toBe("Not enough Visual Bucs. Buy more Visual Bucs to keep creating.");
    expect(creditState.deductions).toHaveLength(0);
    expect(ffmpegState.calls).toBe(0);
  });

  it("a charge that refuses mid-flight → 402, no charge, no ffmpeg run", async () => {
    testState.userId = "user-anim-refused";
    creditState.failMode = "out_of_credits";
    const res = await postAnimate(ANIM_BODY);
    expect(res.status).toBe(402);
    expect(res.json?.error).toBe("out_of_credits");
    expect(creditState.deductions).toHaveLength(0);
    expect(ffmpegState.calls).toBe(0);
  });

  it("a failed render refunds the charge in full", async () => {
    testState.userId = "user-anim-fail";
    ffmpegState.fails = true;
    const res = await postAnimate(ANIM_BODY);
    expect(res.status).toBe(500);
    expect(res.json?.error).toBe("Animated text creation failed.");
    expect(creditState.deductions).toHaveLength(1);
    expect(creditState.refunds).toHaveLength(1);
    expect(creditState.refunds[0]).toMatchObject({ userId: "user-anim-fail", amount: 200 });
    expect(creditState.balance).toBe(100_000);
  });

  it("the styles list advertises the same 200 cost", async () => {
    testState.userId = "user-anim-ok";
    const res = await fetch(`${baseUrl}/animated-text/styles`);
    expect(res.status).toBe(200);
    const json = (await res.json()) as any;
    expect(json.cost).toBe(200);
    expect(json.styles.map((s: any) => s.key)).toContain("fade-in");
  });
});
