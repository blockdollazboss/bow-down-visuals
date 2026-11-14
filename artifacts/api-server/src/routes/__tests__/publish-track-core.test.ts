/**
 * Operator build-order item ① — POST /publish/track after its core
 * extraction, over pg-mem.
 *
 * The Tier-3 publish.track operator hand rides runPublishTrack — the
 * extracted core of this exact route — so this suite pins both doors
 * to the same behavior:
 *
 *  - HTTP POST /publish/track keeps its byte-identical external shape:
 *    201 { track } on success, the same 400 error string when a field
 *    is missing, 403 when the profile is not the caller's (ownership
 *    via the HTTP self-call to /api/creator-profiles, stubbed below
 *    exactly as counter-consistency-publish.test.ts stubs it)
 *  - runPublishTrack (in-process, no HTTP request to self-call with)
 *    resolves ownership from the caller's own creator_profiles row
 *    and lands the same INSERT — category folded into tags,
 *    is_published honored — with the same 201 / 400 / 403 results
 *  - publishing is FREE on both doors: no credits anywhere in sight
 *    (there is no charge call in routes/publish.ts to fake)
 */
import { describe, it, expect, vi, beforeEach, beforeAll, afterAll } from "vitest";
import express from "express";
import type { AddressInfo } from "node:net";

const h = vi.hoisted(() => {
  process.env["DATABASE_URL"] = "postgres://fake:fake@localhost:5432/fake";
  process.env["SUPABASE_URL"] = "http://localhost";
  process.env["SUPABASE_SERVICE_ROLE_KEY"] = "test";
  return { db: null as any, mem: null as any };
});

const AUTHOR = "00000000-0000-4000-8000-0000000000a1";
const AUTHOR_PROFILE = "11111111-1111-4111-8111-1111111111a1";
const OTHER_PROFILE = "11111111-1111-4111-8111-1111111111b1";
const PROFILES_BY_USER: Record<string, string> = {
  [AUTHOR]: AUTHOR_PROFILE,
};

vi.mock("../../middlewares/require-auth", () => ({
  requireAuth: (req: any, res: any, next: any) => {
    const u = req.headers["x-test-user"];
    if (!u) return res.status(401).json({ error: "Unauthorized" });
    req.userId = String(u);
    next();
  },
}));
vi.mock("../../lib/objectStorage", () => ({
  uploadFileStreamToSupabaseStorage: async () => "ref",
  SUPABASE_CLIPS_BUCKET: "clips",
  refreshSupabaseStorageUrl: async (u: any) => u,
  refreshSupabaseStorageUrlsDeep: async (v: any) => v,
}));
vi.mock("../../lib/mirrorMedia", () => ({ mirrorExternalMediaUrl: async (u: string) => u }));

vi.mock("@workspace/db", async (importOriginal) => {
  const actual = await importOriginal<any>();
  return { ...actual, get db() { return h.db; } };
});

import { randomUUID } from "node:crypto";
import { DataType } from "pg-mem";
import { createTestDb } from "../../lib/__tests__/test-db";
import publishRouter, { runPublishTrack } from "../publish";

const DDL = `
CREATE TABLE creator_profiles (
  id uuid PRIMARY KEY, user_id uuid NOT NULL UNIQUE, slug text);
CREATE TABLE profile_tracks (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  profile_id uuid NOT NULL, title text, audio_url text, artwork_url text,
  genre text, tags text[] NOT NULL DEFAULT '{}', isrc text,
  duration_sec integer, download_price_cents integer NOT NULL DEFAULT 0,
  is_published boolean NOT NULL DEFAULT false);
`;

let server: any;
let base: string;
const realFetch = globalThis.fetch;
const log = { info: () => {}, warn: () => {}, error: () => {} };

beforeAll(async () => {
  globalThis.fetch = (async (input: any, init?: any) => {
    const url = String(input);
    if (url.includes("/api/creator-profiles")) {
      const auth = String(init?.headers?.Authorization ?? init?.headers?.authorization ?? "");
      const user = auth.replace("Bearer ", "");
      const profileId = PROFILES_BY_USER[user];
      return new Response(JSON.stringify(profileId ? [{ id: profileId }] : []), {
        status: 200,
        headers: { "content-type": "application/json" },
      });
    }
    return realFetch(input, init);
  }) as typeof fetch;
  const app = express();
  app.use(express.json());
  app.use((req: any, _res: any, next: any) => {
    req.log = log;
    next();
  });
  app.use("/api/publish", publishRouter);
  server = app.listen(0, "127.0.0.1");
  await new Promise<void>((r) => server.on("listening", r));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}/api`;
});

afterAll(async () => {
  globalThis.fetch = realFetch;
  await new Promise<void>((r) => server.close(() => r()));
});

function q(sqlText: string): any[] {
  return h.mem.public.many(sqlText);
}

beforeEach(() => {
  const t = createTestDb();
  h.db = t.db;
  h.mem = t.mem;
  /* pg-mem has no gen_random_uuid built in — the house pattern
     (ca6-website-builder, catalog-export suites) registers it. */
  h.mem.public.registerFunction({
    name: "gen_random_uuid",
    returns: DataType.uuid,
    implementation: () => randomUUID(),
  });
  h.mem.public.none(DDL);
  h.mem.public.none(`
    INSERT INTO creator_profiles (id, user_id, slug) VALUES
      ('${AUTHOR_PROFILE}', '${AUTHOR}', 'wave-king'),
      ('${OTHER_PROFILE}', '00000000-0000-4000-8000-0000000000b1', 'someone-else');
  `);
});

async function postTrack(body: Record<string, unknown>, user = AUTHOR) {
  const res = await realFetch(`${base}/publish/track`, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      "x-test-user": user,
      authorization: `Bearer ${user}`,
    },
    body: JSON.stringify(body),
  });
  return { status: res.status, body: await res.json().catch(() => ({})) as any };
}

const GOOD = {
  profile_id: AUTHOR_PROFILE,
  title: "Neon Crown",
  audio_url: "https://cdn.example/neon-crown.mp3",
  genre: "Hip-Hop",
  category: "music",
  is_published: true,
};

describe("POST /publish/track — the HTTP door after the core extraction", () => {
  it("201 { track } with the row landed published, category folded into tags", async () => {
    const res = await postTrack(GOOD);
    expect(res.status).toBe(201);
    expect(res.body.track).toMatchObject({
      profile_id: AUTHOR_PROFILE,
      title: "Neon Crown",
      audio_url: "https://cdn.example/neon-crown.mp3",
      genre: "Hip-Hop",
      is_published: true,
    });
    expect(res.body.track.tags).toContain("music");
    const rows = q(`SELECT * FROM profile_tracks;`);
    expect(rows).toHaveLength(1);
    expect(rows[0].is_published).toBe(true);
  });

  it("missing a required field → the same 400 error string as before, nothing inserted", async () => {
    const res = await postTrack({ profile_id: AUTHOR_PROFILE, title: "Neon Crown" });
    expect(res.status).toBe(400);
    expect(res.body).toEqual({ error: "profile_id, title, and audio_url are required" });
    expect(q(`SELECT * FROM profile_tracks;`)).toHaveLength(0);
  });

  it("a profile that is not the caller's → 403 with the ownership message, nothing inserted", async () => {
    const res = await postTrack({ ...GOOD, profile_id: OTHER_PROFILE });
    expect(res.status).toBe(403);
    expect(res.body).toEqual({ error: "This profile does not belong to your account." });
    expect(q(`SELECT * FROM profile_tracks;`)).toHaveLength(0);
  });
});

describe("runPublishTrack — the operator's in-process door onto the same rail", () => {
  it("201 with the same body shape, ownership resolved from creator_profiles (no self-call)", async () => {
    const result = await runPublishTrack(
      { userId: AUTHOR, userCredits: 0, log },
      { ...GOOD },
    );
    expect(result.status).toBe(201);
    expect(result.body.track).toMatchObject({
      profile_id: AUTHOR_PROFILE,
      title: "Neon Crown",
      is_published: true,
    });
    expect(q(`SELECT * FROM profile_tracks;`)).toHaveLength(1);
  });

  it("missing a required field → the same 400 result, nothing inserted", async () => {
    const result = await runPublishTrack(
      { userId: AUTHOR, userCredits: 0, log },
      { profile_id: AUTHOR_PROFILE, audio_url: "https://cdn.example/x.mp3" },
    );
    expect(result.status).toBe(400);
    expect(result.body).toEqual({ error: "profile_id, title, and audio_url are required" });
    expect(q(`SELECT * FROM profile_tracks;`)).toHaveLength(0);
  });

  it("a profile that is not the caller's → the same 403 result, nothing inserted", async () => {
    const result = await runPublishTrack(
      { userId: AUTHOR, userCredits: 0, log },
      { ...GOOD, profile_id: OTHER_PROFILE },
    );
    expect(result.status).toBe(403);
    expect(result.body).toEqual({ error: "This profile does not belong to your account." });
    expect(q(`SELECT * FROM profile_tracks;`)).toHaveLength(0);
  });

  it("a caller with no creator profile at all can publish nowhere — 403, nothing inserted", async () => {
    const result = await runPublishTrack(
      { userId: "00000000-0000-4000-8000-0000000000ff", userCredits: 0, log },
      { ...GOOD },
    );
    expect(result.status).toBe(403);
    expect(q(`SELECT * FROM profile_tracks;`)).toHaveLength(0);
  });
});
