/**
 * POST /api/songs/:id/remix — the checkout (S1000-R4-E28).
 *
 * The vocal remix spends 300 Visual Bucs, but no test ever called
 * this checkout — the remix-king*.test.ts files are Stripe
 * split-payment lib tests, not this VB route. Pinned here against
 * the REAL router with the house money-test pattern: a fake credits
 * ledger with the real chargeCredits contract (idempotency-key
 * dedupe, OutOfCreditsError), the real CA-7 replay guard over a
 * fake stored-results rail, a fake db serving the song + artist
 * vault rows (REAL table objects, conditions read back via
 * PgDialect — the beats-failure-paths harness shape), and stubbed
 * download / voice-swap / upload seams:
 *   - success charges 300 exactly once and returns the remix song;
 *   - a retry of the same request is NOT charged twice (replay
 *     answers first, free);
 *   - insufficient balance → 402, no charge, no voice swap;
 *   - a charge that refuses mid-flight → 402, no charge;
 *   - a failed voice swap refunds the charge in full.
 */
import { describe, it, expect, vi, beforeAll, afterAll, beforeEach } from "vitest";
import express from "express";
import type { AddressInfo } from "node:net";
import { randomUUID } from "crypto";
import { PgDialect } from "drizzle-orm/pg-core";
import { getTableName } from "drizzle-orm";

const dialect = new PgDialect();
function renderParams(cond: unknown): unknown[] {
  return dialect.sqlToQuery(cond as never).params as unknown[];
}
function renderSql(cond: unknown): string {
  return dialect.sqlToQuery(cond as never).sql;
}

const testState = vi.hoisted(() => ({
  userId: "user-remix-ok" as string | null,
  userCredits: 100_000 as number,
}));

const providerState = vi.hoisted(() => ({
  swaps: 0,
  downloads: 0,
  uploads: 0,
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

const dbState = vi.hoisted(() => ({
  stores: new Map<string, Array<Record<string, any>>>(),
}));

function storeFor(table: unknown): Array<Record<string, any>> {
  const name = getTableName(table as never);
  if (!dbState.stores.has(name)) dbState.stores.set(name, []);
  return dbState.stores.get(name)!;
}

function matchRows(table: unknown, cond: unknown): Array<Record<string, any>> {
  const rows = storeFor(table);
  if (!cond) return [...rows];
  const sqlText = renderSql(cond);
  const params = renderParams(cond);
  const pairs: Array<[string, unknown]> = [];
  const re = /"(\w+)"\s*=\s*\$(\d+)/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(sqlText)) !== null) pairs.push([m[1]!, params[Number(m[2]) - 1]]);
  if (pairs.length === 0) return [...rows];
  return rows.filter((r) => pairs.every(([col, val]) => r[col] === val));
}

function buildFakeDb() {
  return {
    select: () => ({
      from: (table: unknown) => {
        let cond: unknown;
        const chain: any = {
          where: (c: unknown) => {
            cond = c;
            return chain;
          },
          orderBy: (..._a: unknown[]) => chain,
          limit: async (n: number) => matchRows(table, cond).slice(0, n).map((r) => ({ ...r })),
          then: (resolve: (v: unknown) => void) => resolve(matchRows(table, cond).map((r) => ({ ...r }))),
        };
        return chain;
      },
    }),
    insert: (table: unknown) => ({
      values: (v: Record<string, any>) => ({
        returning: async () => {
          const row = {
            id: randomUUID(),
            created_at: new Date(),
            updated_at: new Date(),
            parent_song_id: null,
            artist_vault_id: null,
            ...v,
          };
          storeFor(table).push(row);
          return [{ ...row }];
        },
      }),
    }),
    update: () => ({ set: () => ({ where: () => ({ returning: async () => [] }) }) }),
    delete: () => ({ where: async () => [] }),
  };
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
  };
});

vi.mock("../../lib/generation-stored-results", () => ({
  findStoredGenerationResult: async (_scope: string, key: string, _userId: string) =>
    storedState.results.get(key) ?? null,
  storeGenerationResult: async (_scope: string, key: string, _userId: string, body: Record<string, unknown>) => {
    storedState.results.set(key, body);
  },
}));

vi.mock("../../lib/objectStorage", () => ({
  uploadMediaToSupabaseStorage: async (objectName: string) => {
    providerState.uploads++;
    return `supabase://songs/${objectName}`;
  },
  refreshSupabaseStorageUrl: async (ref: string) => `https://cdn.test/${ref}`,
  parseSupabaseStorageRefBucketed: () => null,
  downloadStorageObjectBuffer: async () => null,
}));

vi.mock("../../lib/voice-swap", () => ({
  swapSongVocalsToVoice: async (_buf: Buffer, _voiceId: string, _apiKey: string) => {
    providerState.swaps++;
    if (providerState.fails) throw new Error("voice swap provider down");
    return Buffer.from("remixed-audio-bytes");
  },
}));

vi.mock("../../lib/safe-fetch", () => ({
  fetchPublicUrl: async () => {
    providerState.downloads++;
    const bytes = Buffer.from("original-song-bytes");
    return {
      ok: true,
      status: 200,
      headers: new Headers({ "content-type": "audio/mpeg" }),
      arrayBuffer: async () =>
        bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer,
    };
  },
}));

vi.mock("../../lib/midi-file", () => ({
  buildMelodyMidi: async () => ({ midi: Buffer.from("midi") }),
  midiFilenameBase: (title: string) => String(title || "song").toLowerCase().replace(/\s+/g, "-"),
  NoMelodyError: class NoMelodyError extends Error {
    readonly code = "no_melody";
  },
}));

vi.mock("../../lib/song-credits-db", () => ({
  loadCanonicalCreditsForSongs: async () => new Map(),
}));

vi.mock("../../lib/song-credits", () => ({
  publicCreditsDto: (c: unknown) => c,
}));

vi.mock("@workspace/db", async (importOriginal) => {
  const actual = await importOriginal<any>();
  return {
    ...actual,
    get db() {
      return buildFakeDb();
    },
  };
});

import songsRouter, { __resetSongsRemixReplayCache } from "../songs";
import { songsTable, artistVaultsTable } from "@workspace/db";

let baseUrl = "";
let server: ReturnType<typeof express.application.listen>;

const SONG_ID = randomUUID();
const VAULT_ID = randomUUID();

beforeAll(async () => {
  const app = express();
  app.use(express.json());
  app.use((req: any, _res: any, next: any) => {
    req.log = { error: () => {}, info: () => {}, warn: () => {} };
    next();
  });
  app.use(songsRouter);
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
  __resetSongsRemixReplayCache();
  dbState.stores = new Map();
  providerState.swaps = 0;
  providerState.downloads = 0;
  providerState.uploads = 0;
  providerState.fails = false;
  testState.userCredits = 100_000;
});

function seedLibrary() {
  storeFor(songsTable).push({
    id: SONG_ID,
    user_id: testState.userId,
    title: "Midnight Ledger",
    audio_url: "https://example.test/song.mp3",
    audio_path: null,
    source: "upload",
    parent_song_id: null,
    artist_vault_id: null,
    created_at: new Date(),
    updated_at: new Date(),
  });
  storeFor(artistVaultsTable).push({
    id: VAULT_ID,
    user_id: testState.userId,
    artist_name: "Nova Rey",
    voice_id: "voice-locked-1",
    voice_name: "Nova Locked",
    created_at: new Date(),
    updated_at: new Date(),
  });
}

async function postRemix(body: unknown): Promise<{ status: number; json: any }> {
  const res = await fetch(`${baseUrl}/songs/${SONG_ID}/remix`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
  const json = await res.json().catch(() => null);
  return { status: res.status, json };
}

describe("POST /songs/:id/remix charges the displayed 300 VB", () => {
  it("charges 300 once and returns the remix song", async () => {
    testState.userId = "user-remix-ok";
    seedLibrary();
    const res = await postRemix({ artistVaultId: VAULT_ID });
    expect(res.status).toBe(200);
    expect(res.json?.song?.title).toBe("Midnight Ledger (Nova Rey remix)");
    expect(res.json?.song?.parent_song_id).toBe(SONG_ID);
    expect(res.json?.creditsAfter).toBe(100_000 - 300);
    expect(creditState.deductions).toHaveLength(1);
    expect(creditState.deductions[0]).toMatchObject({
      userId: "user-remix-ok",
      cost: 300,
      action: "Song Remix",
    });
    expect(creditState.deductions[0]!.key).toMatch(/^songs-remix:/);
    expect(creditState.balance).toBe(100_000 - 300);
    expect(providerState.swaps).toBe(1);
  });

  it("a retry of the same request is NOT charged twice (replay, free)", async () => {
    testState.userId = "user-remix-retry";
    seedLibrary();
    const first = await postRemix({ artistVaultId: VAULT_ID });
    const second = await postRemix({ artistVaultId: VAULT_ID });
    expect(first.status).toBe(200);
    expect(second.status).toBe(200);
    expect(second.json?.replayed).toBe(true);
    expect(creditState.deductions).toHaveLength(1);
    expect(creditState.balance).toBe(100_000 - 300);
    expect(providerState.swaps).toBe(1);
  });

  it("insufficient balance → 402, no charge, no voice swap", async () => {
    testState.userId = "user-remix-broke";
    seedLibrary();
    testState.userCredits = 100;
    const res = await postRemix({ artistVaultId: VAULT_ID });
    expect(res.status).toBe(402);
    expect(res.json?.error).toBe("out_of_credits");
    expect(creditState.deductions).toHaveLength(0);
    expect(providerState.swaps).toBe(0);
  });

  it("a charge that refuses mid-flight → 402, no charge, no voice swap", async () => {
    testState.userId = "user-remix-refused";
    seedLibrary();
    creditState.failMode = "out_of_credits";
    const res = await postRemix({ artistVaultId: VAULT_ID });
    expect(res.status).toBe(402);
    expect(res.json?.error).toBe("out_of_credits");
    expect(creditState.deductions).toHaveLength(0);
    expect(providerState.swaps).toBe(0);
  });

  it("a failed voice swap refunds the charge in full", async () => {
    testState.userId = "user-remix-fail";
    seedLibrary();
    providerState.fails = true;
    const res = await postRemix({ artistVaultId: VAULT_ID });
    expect(res.status).toBe(500);
    expect(res.json?.code).toBe("remix_failed");
    expect(creditState.deductions).toHaveLength(1);
    expect(creditState.refunds).toHaveLength(1);
    expect(creditState.refunds[0]).toMatchObject({ userId: "user-remix-fail", amount: 300 });
    expect(creditState.balance).toBe(100_000);
  });
});
