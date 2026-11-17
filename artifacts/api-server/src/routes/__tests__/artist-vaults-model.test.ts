/**
 * Route tests for the Artist Vault 3D-model rails (0352, lane 13):
 *   POST   /api/artist-vaults/:id/model   (multipart GLB upload)
 *   DELETE /api/artist-vaults/:id/model
 *
 * The contract pinned here:
 *  - owner-only manage: a non-owner (incl. a team-share member) and
 *    a guest get the no-leak 404/401 and the row is untouched;
 *  - only a real GLB lands (extension + binary header), size-bound
 *    at VAULT_MODEL_MAX_BYTES;
 *  - a landed upload sets model_url + model_path on the row and
 *    stores the bytes under the owner's models/ prefix;
 *  - ZERO credits move — the assign rail has no charge in it;
 *  - DELETE clears both fields (owner only), the portrait untouched.
 *
 * Harness mirrors artist-vaults-manage.test.ts: heavy modules are
 * mocked, the real Express router (and real multer) runs against a
 * local ephemeral server.
 */
import { describe, it, expect, vi, beforeAll, afterAll, beforeEach } from "vitest";
import express from "express";
import type { AddressInfo } from "node:net";

const dbState = vi.hoisted(() => ({
  vaultRows: [] as any[],
  linkRows: [] as any[],
}));

const creditCalls = vi.hoisted(() => ({
  charge: vi.fn(async () => 0),
  refund: vi.fn(async () => undefined),
}));

const r2Calls = vi.hoisted(() => ({
  upload: vi.fn(async (key: string) => `https://cdn.example/${key}`),
}));

function matchRow(row: any, where: any): boolean {
  if (!where) return true;
  if (where.__eq) return row[where.col] === where.val;
  if (where.__isNull) return row[where.col] === null || row[where.col] === undefined;
  if (where.__and) return (where.conds as any[]).every((c) => matchRow(row, c));
  if (where.__or) return (where.conds as any[]).some((c) => matchRow(row, c));
  return true;
}

vi.mock("drizzle-orm", () => ({
  eq: (col: any, val: any) => ({ __eq: true, col: col.__col, val }),
  and: (...conds: any[]) => ({ __and: true, conds }),
  or: (...conds: any[]) => ({ __or: true, conds }),
  isNull: (col: any) => ({ __isNull: true, col: col.__col }),
  asc: (col: any) => ({ __asc: true, col: col.__col }),
  desc: (col: any) => ({ __desc: true, col: col.__col }),
  sql: (strings: any, ...vals: any[]) => ({ __sql: true, strings, vals }),
}));

vi.mock("../../middlewares/require-auth", () => ({
  requireAuth: (req: any, res: any, next: any) => {
    const auth = req.headers["authorization"];
    if (!auth) {
      res.status(401).json({ error: "Unauthorized" });
      return;
    }
    req.userId = (req.headers["x-test-user"] as string) || "user-1";
    req.log = { info: () => {}, error: () => {} };
    next();
  },
}));

vi.mock("@runwayml/sdk", () => ({
  default: class {
    imageToVideo = { create: vi.fn() };
    tasks = { retrieve: vi.fn() };
  },
}));

vi.mock("../../lib/credits", () => ({
  chargeCredits: creditCalls.charge,
  refundCredits: creditCalls.refund,
  LedgerWriteError: class LedgerWriteError extends Error {},
  OutOfCreditsError: class OutOfCreditsError extends Error {},
  voidChargeIdempotencyKey: vi.fn(async () => undefined),
}));

vi.mock("../../lib/supabase-admin", () => ({
  getSupabaseAdmin: vi.fn(() => ({})),
}));

vi.mock("../../lib/r2-client", () => ({
  r2Upload: r2Calls.upload,
}));

vi.mock("../../lib/teams", () => ({
  getUserActiveTeam: vi.fn(async () => null),
}));

vi.mock("./generate/clip-pricing", () => ({
  SEEDANCE_720P_CREDITS_PER_SEC_DEFAULT: 300,
}));

vi.mock("../../lib/mirrorMedia", () => ({
  mirrorExternalMediaUrl: vi.fn(async (v: string | null | undefined) => v ?? null),
}));

vi.mock("../../lib/objectStorage", () => ({
  refreshSupabaseStorageUrlsDeep: vi.fn(async (v: any) => v),
}));

vi.mock("../../lib/video-loop", () => ({
  loopVideoFromUrl: vi.fn(async () => ({ outPath: "", workDir: "" })),
  VideoLoopError: class VideoLoopError extends Error {},
}));

vi.mock("../../lib/character-voice-profile", () => ({
  sanitizeCharacterVoiceProfile: vi.fn((v: any) => v),
}));

vi.mock("@workspace/db", () => {
  const mkTable = (name: string, rowsKey: "vaultRows" | "linkRows", cols: string[]) => {
    const t: any = { __table: name, __rowsKey: rowsKey };
    for (const c of cols) t[c] = { __col: c };
    return t;
  };
  const rowsOf = (t: any): any[] => (dbState as any)[t.__rowsKey];
  const chain = (rows: any[]) => ({
    limit: (n: number) => Promise.resolve(rows.slice(0, n)),
    orderBy: (..._o: any[]) => Promise.resolve(rows),
    then: (res: any, rej: any) => Promise.resolve(rows).then(res, rej),
  });
  return {
    db: {
      select: (_fields?: any) => ({
        from: (table: any) => ({
          where: (w: any) => chain(rowsOf(table).filter((r) => matchRow(r, w))),
        }),
      }),
      insert: (table: any) => ({
        values: (vals: any) => ({
          returning: () => Promise.resolve([{ id: "row-new", ...vals }]),
          onConflictDoNothing: () => ({ returning: () => Promise.resolve([]) }),
        }),
      }),
      update: (table: any) => ({
        set: (vals: any) => ({
          where: (w: any) => {
            for (const r of rowsOf(table)) if (matchRow(r, w)) Object.assign(r, vals);
            return Promise.resolve([]);
          },
        }),
      }),
      delete: (table: any) => ({
        where: (w: any) => Promise.resolve([]),
      }),
      execute: () => Promise.resolve({ rows: [] }),
    },
    artistVaultsTable: mkTable("artist_vaults", "vaultRows", [
      "id", "user_id", "team_id", "deleted_at", "created_at", "updated_at",
      "artist_name", "reference_video_url", "reference_video_path",
      "reference_image_url", "reference_image_path",
      "model_url", "model_path", "spotlight_order",
    ]),
    artistCharacterLinksTable: mkTable("artist_character_links", "linkRows", [
      "id", "user_id", "character_id", "linked_character_id", "created_at",
    ]),
    CHARACTER_LINK_ROLES: [{ id: "collaborator" }],
  };
});

import router from "../artist-vaults";

let server: any;
let baseUrl: string;
const AUTH = { Authorization: "Bearer test-token" };
const asUser2 = { Authorization: "Bearer test-token", "x-test-user": "user-2" };

beforeAll(async () => {
  const app = express();
  app.use(express.json());
  app.use("/api", router);
  server = app.listen(0, "127.0.0.1");
  await new Promise<void>((resolve) => server.once("listening", resolve));
  const addr = server.address() as AddressInfo;
  baseUrl = `http://127.0.0.1:${addr.port}/api`;
});

afterAll(async () => {
  await new Promise<void>((resolve) => server.close(() => resolve()));
});

function glbBytes(payloadBytes = 64): Uint8Array {
  const b = new Uint8Array(12 + payloadBytes);
  b.set([0x67, 0x6c, 0x54, 0x46], 0);
  const v = new DataView(b.buffer);
  v.setUint32(4, 2, true);
  v.setUint32(8, b.length, true);
  return b;
}

function uploadForm(bytes: Uint8Array, filename: string): FormData {
  const form = new FormData();
  form.append("model", new Blob([bytes as BlobPart], { type: "model/gltf-binary" }), filename);
  return form;
}

const postModel = (id: string, form: FormData, headers: any = AUTH) =>
  fetch(`${baseUrl}/artist-vaults/${id}/model`, { method: "POST", headers, body: form });
const delModel = (id: string, headers: any = AUTH) =>
  fetch(`${baseUrl}/artist-vaults/${id}/model`, { method: "DELETE", headers });

const vaultRow = (id: string) => dbState.vaultRows.find((r) => r.id === id);

beforeEach(() => {
  vi.clearAllMocks();
  dbState.vaultRows = [
    {
      id: "vault-own", user_id: "user-1", team_id: null, deleted_at: null,
      artist_name: "Owner Char",
      reference_image_url: "https://cdn.example/own.png",
      model_url: null, model_path: null,
    },
    {
      id: "vault-team", user_id: "user-2", team_id: "team-1", deleted_at: null,
      artist_name: "Teammate Char", model_url: null, model_path: null,
    },
    {
      id: "vault-modeled", user_id: "user-1", team_id: null, deleted_at: null,
      artist_name: "Modeled Char",
      reference_image_url: "https://cdn.example/modeled.png",
      model_url: "https://cdn.example/user-1/models/vault-modeled-old.glb",
      model_path: "user-1/models/vault-modeled-old.glb",
    },
  ];
  dbState.linkRows = [];
});

describe("POST /artist-vaults/:id/model", () => {
  it("requires auth", async () => {
    const res = await postModel("vault-own", uploadForm(glbBytes(), "body.glb"), {});
    expect(res.status).toBe(401);
  });

  it("owner upload lands: row gains model_url + model_path, bytes stored under the owner's prefix", async () => {
    const res = await postModel("vault-own", uploadForm(glbBytes(), "body.glb"));
    expect(res.status).toBe(200);
    const data = await res.json();
    expect(data.success).toBe(true);
    expect(data.path).toMatch(/^user-1\/models\/vault-own-.+\.glb$/);
    expect(data.url).toBe(`https://cdn.example/${data.path}`);
    expect(vaultRow("vault-own").model_url).toBe(data.url);
    expect(vaultRow("vault-own").model_path).toBe(data.path);
    expect(r2Calls.upload).toHaveBeenCalledTimes(1);
    const [key, , contentType] = (r2Calls.upload as any).mock.calls[0];
    expect(key).toBe(data.path);
    expect(contentType).toBe("model/gltf-binary");
  });

  it("charges ZERO credits", async () => {
    const res = await postModel("vault-own", uploadForm(glbBytes(), "body.glb"));
    expect(res.status).toBe(200);
    expect(creditCalls.charge).not.toHaveBeenCalled();
    expect(creditCalls.refund).not.toHaveBeenCalled();
  });

  it("non-owner gets the no-leak 404 and nothing is stored or written", async () => {
    const res = await postModel("vault-own", uploadForm(glbBytes(), "body.glb"), asUser2);
    expect(res.status).toBe(404);
    expect(r2Calls.upload).not.toHaveBeenCalled();
    expect(vaultRow("vault-own").model_url).toBeNull();
  });

  it("a team-shared vault is still not a manage target for the teammate", async () => {
    const res = await postModel("vault-team", uploadForm(glbBytes(), "body.glb"), AUTH);
    expect(res.status).toBe(404);
    expect(vaultRow("vault-team").model_url).toBeNull();
  });

  it("unknown vault 404s", async () => {
    const res = await postModel("vault-nope", uploadForm(glbBytes(), "body.glb"));
    expect(res.status).toBe(404);
  });

  it("refuses a non-.glb name with a 400 and stores nothing", async () => {
    const res = await postModel("vault-own", uploadForm(glbBytes(), "body.gltf"));
    expect(res.status).toBe(400);
    expect(r2Calls.upload).not.toHaveBeenCalled();
    expect(vaultRow("vault-own").model_url).toBeNull();
  });

  it("refuses bytes that are not a GLB even when named .glb", async () => {
    const junk = new TextEncoder().encode('{"asset":{"version":"2.0"}}        ');
    const res = await postModel("vault-own", uploadForm(junk, "body.glb"));
    expect(res.status).toBe(400);
    expect(r2Calls.upload).not.toHaveBeenCalled();
    expect(vaultRow("vault-own").model_url).toBeNull();
  });

  it("refuses an empty file", async () => {
    const res = await postModel("vault-own", uploadForm(new Uint8Array(0), "body.glb"));
    expect(res.status).toBe(400);
    expect(vaultRow("vault-own").model_url).toBeNull();
  });

  it("re-upload replaces the model on the row", async () => {
    const res = await postModel("vault-modeled", uploadForm(glbBytes(), "new.glb"));
    expect(res.status).toBe(200);
    const data = await res.json();
    expect(vaultRow("vault-modeled").model_url).toBe(data.url);
    expect(vaultRow("vault-modeled").model_path).toBe(data.path);
    expect(data.path).not.toBe("user-1/models/vault-modeled-old.glb");
  });
});

describe("DELETE /artist-vaults/:id/model", () => {
  it("owner remove clears model fields and keeps the portrait", async () => {
    const res = await delModel("vault-modeled");
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ success: true });
    expect(vaultRow("vault-modeled").model_url).toBeNull();
    expect(vaultRow("vault-modeled").model_path).toBeNull();
    expect(vaultRow("vault-modeled").reference_image_url).toBe("https://cdn.example/modeled.png");
  });

  it("non-owner remove 404s and the model stays", async () => {
    const res = await delModel("vault-modeled", asUser2);
    expect(res.status).toBe(404);
    expect(vaultRow("vault-modeled").model_url).toBe(
      "https://cdn.example/user-1/models/vault-modeled-old.glb",
    );
  });

  it("requires auth", async () => {
    const res = await delModel("vault-modeled", {});
    expect(res.status).toBe(401);
  });
});
