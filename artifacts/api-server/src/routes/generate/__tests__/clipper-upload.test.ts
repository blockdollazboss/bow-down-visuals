/**
 * Auto-Clipper chunked upload (step 5) — API pins, fakes only.
 *
 * No live R2: the route rides an in-memory fake of the
 * ClipperUploadR2 seam; requireAuth is stubbed (x-test-user picks the
 * caller, like the step-2 scan suite). Pins:
 *  - init validates + enforces the 4 GB ceiling honestly (413 with
 *    the ceiling in the message; exactly-at-ceiling passes), mints an
 *    owner-scoped key server-side, and carries NO charge surface
 *    (upload is free).
 *  - owner scope: a member can never part-url / parts / complete /
 *    abort under another member's key prefix (403).
 *  - complete reconciles the claimed parts against the server's own
 *    list (forged/missing → 409), enforces the ceiling on the
 *    SERVER's measured sizes (413 even when init was lied to), and
 *    returns the storageRef in exactly the shape the scan submit
 *    consumes for kind 'upload' — pinned by parsing it back through
 *    lib/objectStorage's ref parser, the scan fetch's own resolver.
 *  - abort is idempotent: aborting a gone upload is still ok.
 */
import { describe, it, expect, vi, beforeAll, afterAll, beforeEach } from "vitest";
import express from "express";
import type { AddressInfo } from "node:net";

vi.mock("../../../middlewares/require-auth", () => ({
  requireAuth: (req: any, _res: any, next: any) => {
    req.userId = req.headers["x-test-user"] ?? "user-1";
    next();
  },
}));

vi.mock("../../../lib/rate-limit", () => ({
  publicApiLimiter: (_req: any, _res: any, next: any) => next(),
}));

import { createClipperUploadRouter } from "../clipper-upload";
import {
  CLIPPER_UPLOAD_MAX_BYTES,
  CLIPPER_UPLOAD_PART_BYTES,
  type ClipperUploadR2,
} from "../../../lib/clipper-upload";
import { parseSupabaseStorageRefBucketed, SUPABASE_CLIPS_BUCKET } from "../../../lib/objectStorage";
import type { R2UploadedPart } from "../../../lib/r2-client";

/* ── Fake R2 (in-memory multipart sessions) ─────────────────────────── */

function noSuchUpload(): Error {
  const err = new Error("The specified upload does not exist.");
  err.name = "NoSuchUpload";
  return err;
}

interface FakeSession {
  key: string;
  parts: Map<number, { etag: string; size: number }>;
}

class FakeR2 implements ClipperUploadR2 {
  configured = true;
  sessions = new Map<string, FakeSession>();
  completedKeys: string[] = [];
  private seq = 0;

  isConfigured(): boolean {
    return this.configured;
  }

  async createMultipartUpload(key: string): Promise<string> {
    const uploadId = `fake-upload-${++this.seq}`;
    this.sessions.set(uploadId, { key, parts: new Map() });
    return uploadId;
  }

  async getPresignedPartUrl(_key: string, _uploadId: string, partNumber: number): Promise<string> {
    return `https://parts.example/${partNumber}`;
  }

  async listParts(_key: string, uploadId: string): Promise<R2UploadedPart[]> {
    const session = this.sessions.get(uploadId);
    if (!session) throw noSuchUpload();
    return [...session.parts.entries()]
      .map(([partNumber, p]) => ({ partNumber, etag: p.etag, size: p.size }))
      .sort((a, b) => a.partNumber - b.partNumber);
  }

  async completeMultipartUpload(key: string, uploadId: string): Promise<string> {
    if (!this.sessions.has(uploadId)) throw noSuchUpload();
    this.sessions.delete(uploadId);
    this.completedKeys.push(key);
    return `https://cdn.example/${key}`;
  }

  async abortMultipartUpload(_key: string, uploadId: string): Promise<void> {
    if (!this.sessions.delete(uploadId)) throw noSuchUpload();
  }

  /* Test door: pretend a presigned PUT landed a part in R2. */
  seedPart(uploadId: string, partNumber: number, etag: string, size: number): void {
    const session = this.sessions.get(uploadId);
    if (!session) throw new Error(`no fake session ${uploadId}`);
    session.parts.set(partNumber, { etag, size });
  }
}

const fake = new FakeR2();

let base = "";
let server: ReturnType<express.Express["listen"]>;

async function call(
  method: string,
  path: string,
  body?: unknown,
  user = "user-1",
): Promise<{ status: number; json: Record<string, any> | null }> {
  const res = await fetch(`${base}${path}`, {
    method,
    headers: { "Content-Type": "application/json", "x-test-user": user },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  return { status: res.status, json: (await res.json().catch(() => null)) as Record<string, any> | null };
}

beforeAll(async () => {
  const app = express();
  app.use(express.json());
  app.use(createClipperUploadRouter(fake));
  await new Promise<void>((resolve) => { server = app.listen(0, () => resolve()); });
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});

afterAll(async () => {
  await new Promise((r) => server.close(r));
});

beforeEach(() => {
  fake.sessions.clear();
  fake.completedKeys = [];
  fake.configured = true;
});

async function initAs(user = "user-1", sizeBytes = 21 * 1024 * 1024) {
  const r = await call("POST", "/auto-clipper/uploads/init", {
    fileName: "big-stream.mp4",
    sizeBytes,
    contentType: "video/mp4",
  }, user);
  expect(r.status).toBe(200);
  return r.json as { uploadId: string; key: string; partSizeBytes: number };
}

describe("POST /api/auto-clipper/uploads/init", () => {
  it("mints an owner-scoped key + the part size, with NO charge surface (upload is free)", async () => {
    const r = await call("POST", "/auto-clipper/uploads/init", {
      fileName: "big-stream.mp4",
      sizeBytes: 21 * 1024 * 1024,
      contentType: "video/mp4",
    });
    expect(r.status).toBe(200);
    expect(typeof r.json?.["uploadId"]).toBe("string");
    expect(r.json?.["key"]).toMatch(
      new RegExp(`^${SUPABASE_CLIPS_BUCKET}/auto-clipper/user-1/[0-9a-f-]{36}/big-stream\\.mp4$`),
    );
    expect(r.json?.["partSizeBytes"]).toBe(CLIPPER_UPLOAD_PART_BYTES);
    expect(JSON.stringify(r.json)).not.toMatch(/credit|charge|bucs/i);
  });

  it("accepts a file exactly at the 4 GB ceiling", async () => {
    const r = await call("POST", "/auto-clipper/uploads/init", {
      fileName: "max.mp4",
      sizeBytes: CLIPPER_UPLOAD_MAX_BYTES,
      contentType: "video/mp4",
    });
    expect(r.status).toBe(200);
  });

  it("rejects one byte over the ceiling with an honest 413 naming it", async () => {
    const r = await call("POST", "/auto-clipper/uploads/init", {
      fileName: "too-big.mp4",
      sizeBytes: CLIPPER_UPLOAD_MAX_BYTES + 1,
      contentType: "video/mp4",
    });
    expect(r.status).toBe(413);
    expect(r.json?.["error"]).toContain("4 GB");
    expect(r.json?.["maxBytes"]).toBe(CLIPPER_UPLOAD_MAX_BYTES);
    expect(fake.sessions.size).toBe(0);
  });

  it("rejects bad bodies with 400", async () => {
    expect((await call("POST", "/auto-clipper/uploads/init", { sizeBytes: 10 })).status).toBe(400);
    expect((await call("POST", "/auto-clipper/uploads/init", { fileName: "x.mp4", sizeBytes: 0 })).status).toBe(400);
    expect((await call("POST", "/auto-clipper/uploads/init", { fileName: "x.mp4", sizeBytes: -5 })).status).toBe(400);
    expect((await call("POST", "/auto-clipper/uploads/init", {})).status).toBe(400);
  });

  it("answers 503 when R2 is not configured", async () => {
    fake.configured = false;
    const r = await call("POST", "/auto-clipper/uploads/init", {
      fileName: "x.mp4",
      sizeBytes: 10,
      contentType: "video/mp4",
    });
    expect(r.status).toBe(503);
  });
});

describe("POST /api/auto-clipper/uploads/part-url", () => {
  it("returns a presigned URL for the caller's own upload", async () => {
    const { uploadId, key } = await initAs();
    const r = await call("POST", "/auto-clipper/uploads/part-url", { uploadId, key, partNumber: 2 });
    expect(r.status).toBe(200);
    expect(r.json?.["url"]).toBe("https://parts.example/2");
  });

  it("rejects another member's key with 403", async () => {
    const { uploadId, key } = await initAs("user-1");
    const r = await call("POST", "/auto-clipper/uploads/part-url", { uploadId, key, partNumber: 1 }, "user-2");
    expect(r.status).toBe(403);
  });

  it("rejects out-of-range part numbers with 400", async () => {
    const { uploadId, key } = await initAs();
    expect((await call("POST", "/auto-clipper/uploads/part-url", { uploadId, key, partNumber: 0 })).status).toBe(400);
    expect(
      (await call("POST", "/auto-clipper/uploads/part-url", { uploadId, key, partNumber: 513 })).status,
    ).toBe(400);
  });
});

describe("GET /api/auto-clipper/uploads/parts", () => {
  it("lists the server's parts for the owner; 403 for anyone else", async () => {
    const { uploadId, key } = await initAs();
    fake.seedPart(uploadId, 1, '"e1"', 8 * 1024 * 1024);
    const own = await call("GET", `/auto-clipper/uploads/parts?key=${encodeURIComponent(key)}&uploadId=${encodeURIComponent(uploadId)}`);
    expect(own.status).toBe(200);
    expect(own.json?.["parts"]).toEqual([{ partNumber: 1, etag: '"e1"', size: 8 * 1024 * 1024 }]);
    const other = await call(
      "GET",
      `/auto-clipper/uploads/parts?key=${encodeURIComponent(key)}&uploadId=${encodeURIComponent(uploadId)}`,
      undefined,
      "user-2",
    );
    expect(other.status).toBe(403);
  });
});

describe("POST /api/auto-clipper/uploads/complete", () => {
  it("returns the storageRef in exactly the shape the scan submit consumes for kind 'upload'", async () => {
    const { uploadId, key } = await initAs();
    fake.seedPart(uploadId, 1, '"e1"', 8 * 1024 * 1024);
    fake.seedPart(uploadId, 2, '"e2"', 5 * 1024 * 1024);
    const r = await call("POST", "/auto-clipper/uploads/complete", {
      uploadId,
      key,
      /* etags submitted bare — the server's quoted forms must still match */
      parts: [
        { partNumber: 1, etag: "e1" },
        { partNumber: 2, etag: "e2" },
      ],
    });
    expect(r.status).toBe(200);
    const storageRef = r.json?.["storageRef"];
    expect(storageRef).toBe(`r2://${key}`);
    /* The scan's fetch (lib/clipper-scan) routes non-http refs through
       refreshSupabaseStorageUrl, whose parser must resolve this ref
       back to this key — and the scan submit's schema caps the ref at
       2000 chars. */
    const parsed = parseSupabaseStorageRefBucketed(storageRef);
    expect(parsed?.bucket).toBe(SUPABASE_CLIPS_BUCKET);
    expect(`${parsed?.bucket}/${parsed?.objectPath}`).toBe(key);
    expect(storageRef.length).toBeLessThanOrEqual(2000);
    expect(fake.completedKeys).toEqual([key]);
  });

  it("rejects forged or missing parts with 409 and completes nothing", async () => {
    const { uploadId, key } = await initAs();
    fake.seedPart(uploadId, 1, '"e1"', 8 * 1024 * 1024);
    fake.seedPart(uploadId, 2, '"e2"', 5 * 1024 * 1024);
    const forged = await call("POST", "/auto-clipper/uploads/complete", {
      uploadId,
      key,
      parts: [
        { partNumber: 1, etag: '"e1"' },
        { partNumber: 2, etag: '"forged"' },
      ],
    });
    expect(forged.status).toBe(409);
    const missing = await call("POST", "/auto-clipper/uploads/complete", {
      uploadId,
      key,
      parts: [{ partNumber: 1, etag: '"e1"' }],
    });
    expect(missing.status).toBe(409);
    expect(fake.completedKeys).toEqual([]);
  });

  it("rejects another member's key with 403 and completes nothing", async () => {
    const { uploadId, key } = await initAs("user-1");
    fake.seedPart(uploadId, 1, '"e1"', 100);
    const r = await call("POST", "/auto-clipper/uploads/complete", {
      uploadId,
      key,
      parts: [{ partNumber: 1, etag: '"e1"' }],
    }, "user-2");
    expect(r.status).toBe(403);
    expect(fake.completedKeys).toEqual([]);
  });

  it("enforces the ceiling on the server's measured sizes — lying at init cannot land more", async () => {
    const { uploadId, key } = await initAs("user-1", 100); // declared: 100 bytes
    fake.seedPart(uploadId, 1, '"e1"', 3 * 1024 * 1024 * 1024);
    fake.seedPart(uploadId, 2, '"e2"', 2 * 1024 * 1024 * 1024);
    const r = await call("POST", "/auto-clipper/uploads/complete", {
      uploadId,
      key,
      parts: [
        { partNumber: 1, etag: '"e1"' },
        { partNumber: 2, etag: '"e2"' },
      ],
    });
    expect(r.status).toBe(413);
    expect(r.json?.["error"]).toContain("4 GB");
    expect(fake.completedKeys).toEqual([]);
  });
});

describe("POST /api/auto-clipper/uploads/abort", () => {
  it("aborts, and aborting the same upload again is still ok (idempotent)", async () => {
    const { uploadId, key } = await initAs();
    const first = await call("POST", "/auto-clipper/uploads/abort", { uploadId, key });
    expect(first.status).toBe(200);
    expect(first.json).toEqual({ ok: true });
    expect(fake.sessions.has(uploadId)).toBe(false);
    const second = await call("POST", "/auto-clipper/uploads/abort", { uploadId, key });
    expect(second.status).toBe(200);
    expect(second.json).toEqual({ ok: true });
  });

  it("rejects another member's key with 403 and leaves the session alive", async () => {
    const { uploadId, key } = await initAs("user-1");
    const r = await call("POST", "/auto-clipper/uploads/abort", { uploadId, key }, "user-2");
    expect(r.status).toBe(403);
    expect(fake.sessions.has(uploadId)).toBe(true);
  });
});
