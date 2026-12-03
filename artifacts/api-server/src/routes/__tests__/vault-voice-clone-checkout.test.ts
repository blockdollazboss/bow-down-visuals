/**
 * POST /api/artist-vaults/:id/voice/clone — the checkout (S1000-R4-E04).
 *
 * The vault voice clone charges 200 Visual Bucs, but no test ever
 * drove it — the only coverage was a source-string read in an
 * unrelated rate-limit suite (its sibling .../voice/from-song IS
 * covered by artist-voices-from-song.test.ts). Pinned here against
 * the REAL router with the house money-test pattern: a fake credits
 * ledger with the real chargeCredits contract (including key
 * dedupe), a fake vault row in the DB seam, and a stubbed ElevenLabs
 * IVC call (global fetch):
 *   - success charges 200 exactly once and locks the cloned voice;
 *   - a retry with the same sample bytes is NOT charged twice (the
 *     charge's idempotency key dedupes the debit);
 *   - insufficient balance → 402, no charge, no provider call;
 *   - a provider failure refunds the charge in full.
 */
import { describe, it, expect, vi, beforeAll, afterAll, beforeEach } from "vitest";
import express from "express";
import type { AddressInfo } from "node:net";

const VAULT_ID = "22222222-2222-4222-8222-222222222222";

const testState = vi.hoisted(() => ({
  userId: "user-clone-ok" as string | null,
}));

const providerState = vi.hoisted(() => ({
  cloneCalls: 0,
  fails: false,
}));

const creditState = vi.hoisted(() => ({
  balance: 100_000,
  deductions: [] as Array<{ userId: string; cost: number; action: string; key: string | null }>,
  refunds: [] as Array<{ userId: string; amount: number; action: string }>,
  chargedKeys: new Set<string>(),
  reset() {
    this.balance = 100_000;
    this.deductions = [];
    this.refunds = [];
    this.chargedKeys = new Set<string>();
  },
}));

const storedState = vi.hoisted(() => ({
  results: new Map<string, Record<string, unknown>>(),
  reset() {
    this.results.clear();
  },
}));

vi.mock("../../middlewares/require-auth", () => ({
  requireAuth: (req: any, res: any, next: any) => {
    if (!testState.userId) {
      res.status(401).json({ error: "Unauthorized" });
      return;
    }
    req.userId = testState.userId;
    req.userCredits = creditState.balance;
    next();
  },
}));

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

vi.mock("../../lib/generation-stored-results", () => ({
  findStoredGenerationResult: async (_scope: string, key: string, _userId: string) =>
    storedState.results.get(key) ?? null,
  storeGenerationResult: async (_scope: string, key: string, _userId: string, body: Record<string, unknown>) => {
    storedState.results.set(key, body);
  },
}));

vi.mock("../../lib/elevenlabs", () => ({
  canUseInstantVoiceCloning: async () => true,
}));

vi.mock("../../lib/rate-limit", () => ({
  freeExpensiveAiLimiter: (_req: any, _res: any, next: any) => next(),
}));

vi.mock("../../lib/objectStorage", () => ({
  uploadMediaToSupabaseStorage: async (objectName: string) => `storage://${objectName}`,
  refreshSupabaseStorageUrl: async (ref: string) => `https://cdn.test/${ref}`,
  parseSupabaseStorageRefBucketed: () => null,
  downloadStorageObjectBuffer: async () => null,
}));

vi.mock("../../lib/stem-separation", () => ({
  separateVocalStems: async () => {
    throw new Error("stem-separation unused in clone tests");
  },
  cleanupWorkdir: async () => {},
}));

vi.mock("../../lib/safe-fetch", () => ({
  fetchPublicUrl: async () => {
    throw new Error("safe-fetch unused in clone tests");
  },
}));

vi.mock("@workspace/db", () => {
  const vaultRow = {
    id: "22222222-2222-4222-8222-222222222222",
    user_id: "user-clone-ok",
    artist_name: "Test Artist",
    voice_id: null,
    voice_name: null,
  };
  const selectChain: any = {};
  selectChain.from = () => selectChain;
  selectChain.where = () => selectChain;
  selectChain.limit = async () => [vaultRow];
  const updateChain: any = {};
  updateChain.set = () => updateChain;
  updateChain.where = async () => [];
  return {
    db: {
      select: () => selectChain,
      update: () => updateChain,
      insert: () => ({ values: () => ({ returning: async () => [] }) }),
      delete: () => ({ where: async () => [] }),
    },
    artistVaultsTable: { id: "id", user_id: "user_id" },
    songsTable: { id: "id", user_id: "user_id" },
  };
});

import artistVoicesRouter from "../artist-voices";

let baseUrl = "";
let server: ReturnType<typeof express.application.listen>;
const realFetch = globalThis.fetch;

beforeAll(async () => {
  process.env["ELEVENLABS_API_KEY"] = "test-key";
  /* The route calls ElevenLabs through the global fetch — answer
     the IVC add + voice preview calls here; the harness's own
     calls go to the real fetch. */
  globalThis.fetch = (async (input: unknown, init?: unknown) => {
    const url = String(input);
    if (url === "https://api.elevenlabs.io/v1/voices/add") {
      providerState.cloneCalls++;
      if (providerState.fails) {
        return new Response("provider down", { status: 500 });
      }
      return Response.json({ voice_id: "voice-cloned-1", requires_verification: false });
    }
    if (url.startsWith("https://api.elevenlabs.io/v1/voices/")) {
      return Response.json({ preview_url: "https://cdn.test/preview.mp3" });
    }
    return realFetch(input as any, init as any);
  }) as typeof fetch;

  const app = express();
  app.use(express.json());
  app.use((req: any, _res: any, next: any) => {
    req.log = { error: () => {}, info: () => {}, warn: () => {} };
    next();
  });
  app.use(artistVoicesRouter);
  await new Promise<void>((resolve) => {
    server = app.listen(0, () => resolve());
  });
  const { port } = server.address() as AddressInfo;
  baseUrl = `http://127.0.0.1:${port}`;
});

afterAll(async () => {
  globalThis.fetch = realFetch;
  await new Promise<void>((resolve) => server.close(() => resolve()));
});

beforeEach(() => {
  creditState.reset();
  storedState.reset();
  providerState.cloneCalls = 0;
  providerState.fails = false;
  testState.userId = "user-clone-ok";
});

async function postClone(): Promise<{ status: number; json: any }> {
  const fd = new FormData();
  fd.append("files", new Blob([new Uint8Array([1, 2, 3, 4, 5])], { type: "audio/mpeg" }), "sample.mp3");
  const res = await realFetch(`${baseUrl}/artist-vaults/${VAULT_ID}/voice/clone`, {
    method: "POST",
    body: fd,
  });
  const json = await res.json().catch(() => null);
  return { status: res.status, json };
}

describe("POST /api/artist-vaults/:id/voice/clone charges the displayed 200 VB", () => {
  it("charges 200 once and locks the cloned voice into the vault", async () => {
    const res = await postClone();
    expect(res.status).toBe(200);
    expect(res.json?.voice_id).toBe("voice-cloned-1");
    expect(res.json?.creditsAfter).toBe(100_000 - 200);
    expect(creditState.deductions).toHaveLength(1);
    expect(creditState.deductions[0]).toMatchObject({
      userId: "user-clone-ok",
      cost: 200,
      action: "Vault Voice Clone",
    });
    expect(creditState.deductions[0]!.key).toMatch(/^vault-voice-clone:user-clone-ok:/);
    expect(creditState.balance).toBe(100_000 - 200);
    expect(providerState.cloneCalls).toBe(1);
  });

  it("a retry with the same sample bytes is NOT charged twice (charge key dedupes)", async () => {
    const first = await postClone();
    const second = await postClone();
    expect(first.status).toBe(200);
    expect(second.status).toBe(200);
    expect(creditState.deductions).toHaveLength(1);
    expect(creditState.balance).toBe(100_000 - 200);
  });

  it("insufficient balance → 402, no charge, no provider call", async () => {
    creditState.balance = 100;
    const res = await postClone();
    expect(res.status).toBe(402);
    expect(res.json?.error).toBe("out_of_credits");
    expect(res.json?.required).toBe(200);
    expect(creditState.deductions).toHaveLength(0);
    expect(providerState.cloneCalls).toBe(0);
  });

  it("a provider failure refunds the charge in full", async () => {
    providerState.fails = true;
    const res = await postClone();
    expect(res.status).toBe(502);
    expect(creditState.deductions).toHaveLength(1);
    expect(creditState.refunds).toHaveLength(1);
    expect(creditState.refunds[0]).toMatchObject({ userId: "user-clone-ok", amount: 200 });
    expect(creditState.balance).toBe(100_000);
  });
});
