/**
 * Linkage Fix 2 — generated songs enter the song library.
 *
 * Before the fix, POST /generate-music-audio saved the audio, wrote a
 * history row and charged — but never inserted into `songs`, so a
 * generated song lived only in the 100-item hub tray: invisible to
 * the song library, the distribution picker (pages/distribute.tsx
 * reads GET /api/songs), remix-by-id, and albums.
 *
 * These tests drive the REAL generation route + the REAL GET
 * /api/songs route (provider + storage mocked at the module boundary)
 * over the house fake-db harness — the style used for every
 * builder-based router (pg-mem is reserved for raw-SQL surfaces).
 * The fake implements the exact query shapes the two routes make:
 * the vault voice/ownership lookups, the library existence check,
 * the songs insert, and the owner-scoped library list.
 */
import { describe, it, expect, vi, beforeEach, beforeAll, afterAll } from "vitest";
import { randomUUID } from "crypto";
import express from "express";
import type { AddressInfo } from "node:net";
import { PgDialect } from "drizzle-orm/pg-core";

const OWNER = "11111111-1111-4111-8111-111111111111";
const OTHER_USER = "99999999-9999-4999-8999-999999999999";
const OWNED_VAULT = "55555555-5555-4555-8555-555555555555";
const FOREIGN_VAULT = "66666666-6666-4666-8666-666666666666";

const h = vi.hoisted(() => ({
  state: {
    userId: "",
    userEmail: "",
    userCredits: 0,
    songs: [] as Array<Record<string, unknown>>,
    vaults: [] as Array<Record<string, unknown>>,
    charges: [] as Array<{ userId: string; cost: number }>,
    refunds: [] as Array<{ userId: string; amount: number }>,
    failSongInsert: false,
    elevenCalls: 0,
    lastMusicLengthMs: null as number | null,
  },
}));

const dialect = new PgDialect();
function render(cond: unknown): { sql: string; params: unknown[] } {
  const q = dialect.sqlToQuery(cond as never);
  return { sql: q.sql, params: q.params as unknown[] };
}

vi.mock("../../middlewares/require-auth", () => ({
  requireAuth: (req: any, _res: any, next: any) => {
    req.userId = h.state.userId;
    req.userEmail = h.state.userEmail;
    req.userCredits = h.state.userCredits;
    next();
  },
}));

vi.mock("../../lib/credits", () => ({
  chargeCredits: vi.fn(async (userId: string, cost: number) => {
    h.state.charges.push({ userId, cost });
    return 100_000 - cost;
  }),
  buildChargeIdempotencyKey: (scope: string, userId: string, clientKey: unknown, intent: unknown) => {
    const ck = typeof clientKey === "string" && clientKey.trim().length >= 8 ? clientKey.trim() : null;
    return ck ? `${scope}:${userId}:client:${ck}` : `${scope}:${userId}:${JSON.stringify(intent ?? {})}`;
  },
  voidChargeIdempotencyKey: async () => {},
  refundCredits: vi.fn(async (userId: string, amount: number) => {
    h.state.refunds.push({ userId, amount });
  }),
  OutOfCreditsError: class OutOfCreditsError extends Error {},
  LedgerWriteError: class LedgerWriteError extends Error {},
}));

vi.mock("../../lib/payment-record", () => ({
  recordGenerationHistory: vi.fn(async () => randomUUID()),
  markGenerationHistoryCharged: vi.fn(async () => {}),
}));

vi.mock("../../lib/r2-client", () => ({
  r2Upload: vi.fn(async () => {}),
  r2PublicUrl: (key: string) => `https://cdn.example.com/${key}`,
}));

vi.mock("../../lib/voice-swap", () => ({
  swapSongVocalsToVoice: vi.fn(async (buf: Buffer) => buf),
}));

/* Storage refresh simulator: our bucket-prefixed refs mint a signed
   URL; everything else passes through (the real refresher's contract
   for values it doesn't own). */
vi.mock("../../lib/objectStorage", async (importOriginal) => {
  const actual = await importOriginal<any>();
  return {
    ...actual,
    refreshSupabaseStorageUrl: async (v: unknown) =>
      typeof v === "string" && v.startsWith("audio-stems/")
        ? `https://signed.example.com/${v}?sig=test`
        : v,
    uploadMediaToSupabaseStorage: vi.fn(async () => {
      throw new Error("not used by these tests");
    }),
    parseSupabaseStorageRefBucketed: () => null,
    downloadStorageObjectBuffer: async () => null,
  };
});

/* W9 join interaction (cert): W9-D01 routed the extend download
   through fetchPublicUrl (SSRF guard — resolves DNS first). This
   suite's original audio lives on the fake `media.example.com`, which
   can never resolve, so the guard throws before the stubbed global
   fetch is ever reached and the extend route 500s. Route the guard's
   fetch through the global fetch this suite stubs, exactly as
   auto-reframe.test.ts does — the guard itself stays live in
   production. */
vi.mock("../../lib/safe-fetch", () => ({
  fetchPublicUrl: (url: string, init?: RequestInit) => globalThis.fetch(url, init),
  assertPublicHttpUrl: async (url: string) => new URL(url),
  isPublicIp: () => true,
  UnsafeUrlError: class UnsafeUrlError extends Error {},
}));

vi.mock("@workspace/db", async (importOriginal) => {
  const actual = await importOriginal<any>();
  const state = h.state;
  const { songsTable, artistVaultsTable } = actual;

  function rowsFor(table: unknown, fields: unknown, cond: unknown): unknown[] {
    const params = cond !== undefined ? render(cond).params : [];
    if (table === artistVaultsTable) {
      /* Both lookups scope by (vault id, owner user id). */
      return state.vaults.filter(
        (v) => v["id"] === params[0] && v["user_id"] === params[1],
      );
    }
    if (table === songsTable) {
      const fieldKeys =
        fields && typeof fields === "object"
          ? Object.keys(fields as Record<string, unknown>)
          : [];
      if (fieldKeys.length === 1 && fieldKeys[0] === "id") {
        /* The library-save existence check: (user_id, audio_path). */
        return state.songs.filter(
          (s) => s["user_id"] === params[0] && s["audio_path"] === params[1],
        );
      }
      /* GET /api/songs: the caller's library, newest first. */
      return state.songs
        .filter((s) => s["user_id"] === params[0])
        .sort(
          (a, b) =>
            new Date(String(b["created_at"])).getTime() -
            new Date(String(a["created_at"])).getTime(),
        );
    }
    return [];
  }

  const fakeDb: any = {
    select: (fields?: unknown) => ({
      from: (table: unknown) => ({
        where: (cond: unknown) => {
          const rows = () => rowsFor(table, fields, cond);
          return {
            limit: async (n: number) => rows().slice(0, n),
            orderBy: (..._args: unknown[]) => ({
              limit: async (n: number) => rows().slice(0, n),
              then: (res: any, rej: any) => Promise.resolve(rows()).then(res, rej),
            }),
            then: (res: any, rej: any) => Promise.resolve(rows()).then(res, rej),
          };
        },
      }),
    }),
    insert: (table: unknown) => ({
      values: (obj: Record<string, unknown>) => ({
        returning: async () => {
          if (table !== songsTable) throw new Error("unexpected insert table");
          if (state.failSongInsert) throw new Error("library insert failed (test toggle)");
          const row: Record<string, unknown> = {
            id: randomUUID(),
            parent_song_id: null,
            mashup_sources: null,
            mashup_style: null,
            created_at: new Date(),
            ...obj,
          };
          state.songs.push(row);
          return [row];
        },
      }),
    }),
    /* The release flow's attach-by-id ownership query (distribution.ts
       runs `SELECT id, audio_url FROM songs WHERE id = ? AND
       user_id = ?` before pre-filling a release from a library song). */
    execute: async (cond: unknown) => {
      const { sql: text, params } = render(cond);
      if (/from\s+songs/i.test(text)) {
        const rows = state.songs
          .filter((s) => s["id"] === params[0] && s["user_id"] === params[1])
          .map((s) => ({ id: s["id"], audio_url: s["audio_url"] }));
        return { rows };
      }
      return { rows: [] };
    },
  };

  return { ...actual, db: fakeDb };
});

import musicAudioRouter from "../generate/music-audio";
import songsRouter from "../songs";
import { sql } from "drizzle-orm";

const realFetch = globalThis.fetch;
let server: any;
let baseUrl: string;

/* Extend tests: the route downloads the original and crossfade-joins it
   with the provider segment through REAL ffmpeg, so both fetches must
   return valid audio — two 5-second sine tones, generated once here. */
const ORIGINAL_URL = "https://media.example.com/original-track.mp3";
let originalTone: Buffer;
let segmentTone: Buffer;

function toneArrayBuffer(buf: Buffer): ArrayBuffer {
  return buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength) as ArrayBuffer;
}

beforeAll(async () => {
  process.env["ELEVENLABS_API_KEY"] = "test-key";
  const { execFile } = await import("child_process");
  const { promisify } = await import("util");
  const { readFile } = await import("fs/promises");
  const { tmpdir } = await import("os");
  const { join } = await import("path");
  const execFileAsync = promisify(execFile);
  const origPath = join(tmpdir(), `bdv-test-original-${randomUUID()}.mp3`);
  const segPath = join(tmpdir(), `bdv-test-segment-${randomUUID()}.mp3`);
  await execFileAsync("ffmpeg", [
    "-y", "-f", "lavfi", "-i", "sine=frequency=440:duration=5",
    "-c:a", "libmp3lame", "-b:a", "192k", origPath,
  ]);
  await execFileAsync("ffmpeg", [
    "-y", "-f", "lavfi", "-i", "sine=frequency=660:duration=5",
    "-c:a", "libmp3lame", "-b:a", "192k", segPath,
  ]);
  originalTone = await readFile(origPath);
  segmentTone = await readFile(segPath);
  /* The provider call is the only global fetch the main route makes;
     the extend route additionally downloads the original audio URL. */
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url: unknown, init?: { body?: unknown }) => {
      if (String(url).includes("api.elevenlabs.io")) {
        h.state.elevenCalls += 1;
        try {
          const parsed = JSON.parse(String(init?.body ?? "{}")) as { music_length_ms?: number };
          h.state.lastMusicLengthMs = parsed.music_length_ms ?? null;
        } catch {
          h.state.lastMusicLengthMs = null;
        }
        return {
          ok: true,
          status: 200,
          arrayBuffer: async () => toneArrayBuffer(segmentTone),
          text: async () => "",
        };
      }
      if (String(url) === ORIGINAL_URL) {
        return {
          ok: true,
          status: 200,
          arrayBuffer: async () => toneArrayBuffer(originalTone),
          text: async () => "",
        };
      }
      throw new Error(`unexpected fetch in test: ${String(url)}`);
    }),
  );

  const app = express();
  app.use(express.json());
  app.use((req: any, _res: any, next: any) => {
    req.log = { error: () => {}, warn: () => {}, info: () => {} };
    next();
  });
  app.use("/api", musicAudioRouter);
  app.use("/api", songsRouter);
  server = app.listen(0, "127.0.0.1");
  await new Promise<void>((resolve) => server.on("listening", resolve));
  baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}/api`;
});

afterAll(async () => {
  vi.unstubAllGlobals();
  delete process.env["ELEVENLABS_API_KEY"];
  await new Promise<void>((resolve) => server.close(() => resolve()));
});

beforeEach(() => {
  h.state.userId = OWNER;
  h.state.userEmail = "";
  h.state.elevenCalls = 0;
  h.state.lastMusicLengthMs = null;
  h.state.userCredits = 100_000;
  h.state.songs = [];
  h.state.charges = [];
  h.state.refunds = [];
  h.state.failSongInsert = false;
  h.state.vaults = [
    { id: OWNED_VAULT, user_id: OWNER, voice_id: "voice-owned" },
    { id: FOREIGN_VAULT, user_id: OTHER_USER, voice_id: "voice-foreign" },
  ];
});

async function req(method: string, path: string, body?: unknown) {
  const r = await realFetch(`${baseUrl}${path}`, {
    method,
    headers: { "Content-Type": "application/json" },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const json = await r.json().catch(() => null);
  return { status: r.status, json: json as any };
}

describe("POST /api/generate-music-audio — the library save", () => {
  it("creates exactly one library song per generation, carrying title / audio / duration / source", async () => {
    const { status, json } = await req("POST", "/generate-music-audio", {
      prompt: "warm soul groove",
      songTitle: "Golden Hour",
      lengthSeconds: 60,
    });
    expect(status).toBe(200);
    expect(json.songId).toBeTruthy();
    expect(json.songIds).toEqual([json.songId]);
    expect(json.variants[0].songId).toBe(json.songId);
    expect(h.state.refunds).toEqual([]);

    expect(h.state.songs).toHaveLength(1);
    const [row] = h.state.songs;
    expect(row!["id"]).toBe(json.songId);
    expect(row!["user_id"]).toBe(OWNER);
    expect(row!["title"]).toBe("Golden Hour");
    expect(row!["source"]).toBe("generated");
    expect(String(row!["audio_path"])).toMatch(
      new RegExp(`^audio-stems/${OWNER}/generated/\\d+-music-v1\\.mp3$`),
    );
    expect(row!["audio_url"]).toBe(`https://cdn.example.com/${String(row!["audio_path"])}`);
    expect(row!["duration_sec"]).toBe("60");
    expect(row!["artist_vault_id"]).toBeNull();
  });

  it("the generated song is returned by GET /api/songs — the distribute picker's query", async () => {
    const gen = await req("POST", "/generate-music-audio", {
      prompt: "warm soul groove",
      songTitle: "Picker Song",
      lengthSeconds: 30,
    });
    expect(gen.status).toBe(200);

    const list = await req("GET", "/songs");
    expect(list.status).toBe(200);
    const mine = (list.json.songs as any[]).filter((s) => s.id === gen.json.songId);
    expect(mine).toHaveLength(1);
    expect(mine[0].title).toBe("Picker Song");
    expect(mine[0].source).toBe("generated");
    /* The library hands back a playable (refreshed) URL, not the ref. */
    expect(mine[0].audio_url).toContain("https://signed.example.com/audio-stems/");

    /* The release flow's attach-by-id ownership query, verbatim. */
    const { db } = await import("@workspace/db");
    const owned = await (db as any).execute(
      sql`SELECT id, audio_url FROM songs WHERE id = ${gen.json.songId} AND user_id = ${OWNER}`,
    );
    expect(owned.rows).toHaveLength(1);
    const foreign = await (db as any).execute(
      sql`SELECT id, audio_url FROM songs WHERE id = ${gen.json.songId} AND user_id = ${OTHER_USER}`,
    );
    expect(foreign.rows).toHaveLength(0);
  });

  it("dual-variant generation saves one row per variant, ids in variant order", async () => {
    const { status, json } = await req("POST", "/generate-music-audio", {
      prompt: "two takes",
      songTitle: "Twin Takes",
      lengthSeconds: 30,
      variants: 2,
    });
    expect(status).toBe(200);
    expect(json.songIds).toHaveLength(2);
    expect(json.songIds[0]).not.toBe(json.songIds[1]);
    expect(json.variants.map((v: any) => v.songId)).toEqual(json.songIds);
    expect(json.variants.map((v: any) => v.label)).toEqual(["A", "B"]);

    expect(h.state.songs).toHaveLength(2);
    expect(h.state.songs.map((r) => r["id"]).sort()).toEqual([...json.songIds].sort());
    expect(
      h.state.songs.every((r) => r["source"] === "generated" && r["title"] === "Twin Takes"),
    ).toBe(true);
  });

  it("carries the generating character's vault id only when the vault is the caller's own", async () => {
    const own = await req("POST", "/generate-music-audio", {
      prompt: "as my character",
      songTitle: "In Character",
      lengthSeconds: 30,
      artistVaultId: OWNED_VAULT,
    });
    expect(own.status).toBe(200);
    const ownRow = h.state.songs.find((r) => r["id"] === own.json.songId);
    expect(ownRow!["artist_vault_id"]).toBe(OWNED_VAULT);

    const foreign = await req("POST", "/generate-music-audio", {
      prompt: "as someone else's character",
      songTitle: "Not Mine",
      lengthSeconds: 30,
      artistVaultId: FOREIGN_VAULT,
    });
    expect(foreign.status).toBe(200);
    const foreignRow = h.state.songs.find((r) => r["id"] === foreign.json.songId);
    /* A vault the caller doesn't own never lands on their song row. */
    expect(foreignRow!["artist_vault_id"]).toBeNull();
  });

  it("a retried completion does not duplicate the row (idempotent per generation job)", async () => {
    /* A retry re-presents the same generation outputs: same upload
       paths (Date.now frozen), same body. The library must converge
       on the one row the first completion wrote. */
    const nowSpy = vi.spyOn(Date, "now").mockReturnValue(1_700_000_000_000);
    try {
      const body = { prompt: "retry me", songTitle: "Once Only", lengthSeconds: 30 };
      const first = await req("POST", "/generate-music-audio", body);
      const second = await req("POST", "/generate-music-audio", body);
      expect(first.status).toBe(200);
      expect(second.status).toBe(200);
      expect(second.json.songId).toBe(first.json.songId);

      expect(h.state.songs).toHaveLength(1);
      expect(h.state.songs[0]!["id"]).toBe(first.json.songId);

      const list = await req("GET", "/songs");
      expect((list.json.songs as any[]).filter((s) => s.title === "Once Only")).toHaveLength(1);
    } finally {
      nowSpy.mockRestore();
    }
  });
});

/**
 * Stack-30 C1 — extended songs enter the song library.
 *
 * The main generation path's Step 3 (above) never had an extend twin:
 * POST /generate-music-audio/extend saved the joined audio, wrote a
 * history row and charged — but never inserted into `songs`, so an
 * extended song lived only in the history tray, invisible to the
 * library, the distribution picker, remix-by-id and albums. The
 * extend handler now makes the same post-charge library save, with
 * the same idempotency (keyed on the upload's storage path), the same
 * vault-ownership rule, and the same refund-on-failure contract.
 * These tests drive the REAL extend route (real ffmpeg join over the
 * tone fixtures stubbed into fetch above) against the same fake db.
 */
describe("POST /api/generate-music-audio/extend — the library save", () => {
  const extendBody = {
    originalAudioUrl: ORIGINAL_URL,
    originalPrompt: "warm soul groove",
    extendPrompt: "epic outro",
    extendSeconds: 5,
    songTitle: "Golden Hour",
  };

  it("creates exactly one library song for the extension, carrying title / audio / duration / source", async () => {
    const { status, json } = await req("POST", "/generate-music-audio/extend", extendBody);
    expect(status).toBe(200);
    expect(json.songId).toBeTruthy();
    expect(json.url).toContain("-music-extended.mp3");
    expect(h.state.refunds).toEqual([]);

    expect(h.state.songs).toHaveLength(1);
    const [row] = h.state.songs;
    expect(row!["id"]).toBe(json.songId);
    expect(row!["user_id"]).toBe(OWNER);
    expect(row!["title"]).toBe("Golden Hour (Extended)");
    expect(row!["source"]).toBe("generated");
    expect(String(row!["audio_path"])).toMatch(
      new RegExp(`^audio-stems/${OWNER}/generated/\\d+-music-extended\\.mp3$`),
    );
    expect(row!["audio_url"]).toBe(`https://cdn.example.com/${String(row!["audio_path"])}`);
    expect(row!["audio_url"]).toBe(json.url);
    /* 5 s original + 5 s segment − 3 s crossfade ≈ 7 s, probed for real. */
    const dur = Number(row!["duration_sec"]);
    expect(Number.isFinite(dur)).toBe(true);
    expect(dur).toBeGreaterThanOrEqual(6);
    expect(dur).toBeLessThanOrEqual(8);
    expect(row!["artist_vault_id"]).toBeNull();
  });

  it("the extended song is returned by GET /api/songs — the distribute picker's query", async () => {
    const ext = await req("POST", "/generate-music-audio/extend", extendBody);
    expect(ext.status).toBe(200);

    const list = await req("GET", "/songs");
    expect(list.status).toBe(200);
    const mine = (list.json.songs as any[]).filter((s) => s.id === ext.json.songId);
    expect(mine).toHaveLength(1);
    expect(mine[0].title).toBe("Golden Hour (Extended)");

    /* The release flow's attach-by-id ownership query, verbatim. */
    const { db } = await import("@workspace/db");
    const owned = await (db as any).execute(
      sql`SELECT id, audio_url FROM songs WHERE id = ${ext.json.songId} AND user_id = ${OWNER}`,
    );
    expect(owned.rows).toHaveLength(1);
    const foreign = await (db as any).execute(
      sql`SELECT id, audio_url FROM songs WHERE id = ${ext.json.songId} AND user_id = ${OTHER_USER}`,
    );
    expect(foreign.rows).toHaveLength(0);
  });

  it("carries the generating character's vault id only when the vault is the caller's own", async () => {
    const own = await req("POST", "/generate-music-audio/extend", {
      ...extendBody,
      artistVaultId: OWNED_VAULT,
    });
    expect(own.status).toBe(200);
    const ownRow = h.state.songs.find((r) => r["id"] === own.json.songId);
    expect(ownRow!["artist_vault_id"]).toBe(OWNED_VAULT);

    const foreign = await req("POST", "/generate-music-audio/extend", {
      ...extendBody,
      songTitle: "Not Mine",
      artistVaultId: FOREIGN_VAULT,
    });
    expect(foreign.status).toBe(200);
    const foreignRow = h.state.songs.find((r) => r["id"] === foreign.json.songId);
    /* A vault the caller doesn't own never lands on their song row. */
    expect(foreignRow!["artist_vault_id"]).toBeNull();
  });

  it("a retried completion does not duplicate the row (idempotent per extend job)", async () => {
    /* A retry re-presents the same extend outputs: same upload path
       (Date.now frozen), same body. The library must converge on the
       one row the first completion wrote. */
    const nowSpy = vi.spyOn(Date, "now").mockReturnValue(1_700_000_100_000);
    try {
      const first = await req("POST", "/generate-music-audio/extend", extendBody);
      const second = await req("POST", "/generate-music-audio/extend", extendBody);
      expect(first.status).toBe(200);
      expect(second.status).toBe(200);
      expect(second.json.songId).toBe(first.json.songId);

      expect(h.state.songs).toHaveLength(1);
      expect(h.state.songs[0]!["id"]).toBe(first.json.songId);
    } finally {
      nowSpy.mockRestore();
    }
  });

  it("a library-save failure after charging refunds in full and fails loudly", async () => {
    h.state.failSongInsert = true;
    try {
      const { status, json } = await req("POST", "/generate-music-audio/extend", extendBody);
      expect(status).toBe(500);
      expect(String(json.error)).toContain("refunded");
      /* Charged once (400 for the 10 s-clamped extension), refunded once. */
      expect(h.state.charges).toEqual([{ userId: OWNER, cost: 400 }]);
      expect(h.state.refunds).toEqual([{ userId: OWNER, amount: 400 }]);
      expect(h.state.songs).toHaveLength(0);
    } finally {
      h.state.failSongInsert = false;
    }
  });
});

describe("POST /api/generate-music-audio — the 10-minute ceiling and the owner exemption (Oct 29, 2026)", () => {
  const ADMIN = "owner@example.test";

  it("a member past 10 minutes is refused plainly BEFORE the provider or any charge", async () => {
    const { status, json } = await req("POST", "/generate-music-audio", {
      prompt: "warm soul groove",
      lengthSeconds: 700,
    });
    expect(status).toBe(400);
    expect(json.code).toBe("song_too_long");
    expect(String(json.error)).toContain("up to 10 minutes");
    expect(h.state.elevenCalls).toBe(0);
    expect(h.state.charges).toEqual([]);
    expect(h.state.songs).toHaveLength(0);
  });

  it("the owner's account generates past 10 minutes: unclamped length to the provider, top-tier price", async () => {
    process.env["ADMIN_EMAILS"] = ADMIN;
    h.state.userEmail = ADMIN;
    try {
      const { status, json } = await req("POST", "/generate-music-audio", {
        prompt: "warm soul groove",
        songTitle: "The Long One",
        lengthSeconds: 700,
      });
      expect(status).toBe(200);
      /* The provider was asked for the full 700 s — never clamped. */
      expect(h.state.lastMusicLengthMs).toBe(700_000);
      expect(json.durationMs).toBe(700_000);
      /* Priced at the top tier (2,400) — the exemption moves limits,
         not prices. */
      expect(h.state.charges).toEqual([{ userId: OWNER, cost: 2400 }]);
      const [row] = h.state.songs;
      expect(String(row!["duration_sec"])).toBe("700");
    } finally {
      delete process.env["ADMIN_EMAILS"];
      h.state.userEmail = "";
    }
  });

  it("ADMIN_EMAILS unset: the same address is refused like any member (fail-closed)", async () => {
    delete process.env["ADMIN_EMAILS"];
    h.state.userEmail = ADMIN;
    const { status, json } = await req("POST", "/generate-music-audio", {
      prompt: "warm soul groove",
      lengthSeconds: 700,
    });
    expect(status).toBe(400);
    expect(json.code).toBe("song_too_long");
    expect(h.state.elevenCalls).toBe(0);
    expect(h.state.charges).toEqual([]);
  });

  it("an admin inside the ceiling is priced by the normal tiers (no price change)", async () => {
    process.env["ADMIN_EMAILS"] = ADMIN;
    h.state.userEmail = ADMIN;
    try {
      const { status } = await req("POST", "/generate-music-audio", {
        prompt: "warm soul groove",
        lengthSeconds: 180,
      });
      expect(status).toBe(200);
      expect(h.state.lastMusicLengthMs).toBe(180_000);
      expect(h.state.charges).toEqual([{ userId: OWNER, cost: 800 }]);
    } finally {
      delete process.env["ADMIN_EMAILS"];
      h.state.userEmail = "";
    }
  });
});
