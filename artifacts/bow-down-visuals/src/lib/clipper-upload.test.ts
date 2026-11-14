import { afterEach, describe, expect, it, vi } from "vitest";
import {
  CLIPPER_UPLOAD_MAX_BYTES,
  CLIPPER_UPLOAD_PART_BYTES,
  clipperFileFingerprint,
  createClipperUploader,
  type ClipperUploadResumeState,
  type ClipperUploadStorage,
} from "./clipper-upload";

const MB = 1024 * 1024;
const KEY = "generated-clips/auto-clipper/user-1/uuid-1/big.mp4";
const STORAGE_REF = `r2://${KEY}`;

/* In-memory localStorage stand-in (vitest runs in node env). */
function installStorage() {
  const map = new Map<string, string>();
  const storage: ClipperUploadStorage = {
    getItem: (k) => map.get(k) ?? null,
    setItem: (k, v) => void map.set(k, v),
    removeItem: (k) => void map.delete(k),
  };
  return { storage, map };
}

function jsonRes(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

interface FetchCall {
  url: string;
  method: string;
  body: any;
  headers: Record<string, string>;
}

/**
 * A scripted fetch: the /api/auto-clipper/uploads doors + per-part
 * presigned PUTs. `partPut` may override what a part PUT returns.
 */
function installFetch(opts: {
  serverParts?: Array<{ partNumber: number; etag: string; size: number }>;
  partsStatus?: number;
  initUploadId?: string;
  partPut?: (partNumber: number, attempt: number) => Response;
} = {}) {
  const calls: FetchCall[] = [];
  const putAttempts = new Map<number, number>();
  const fetchMock = vi.fn(async (input: any, init: any = {}) => {
    const url = String(input);
    const method = String(init.method ?? "GET").toUpperCase();
    const body = typeof init.body === "string" ? JSON.parse(init.body) : init.body;
    calls.push({ url, method, body, headers: (init.headers ?? {}) as Record<string, string> });

    if (url === "/api/auto-clipper/uploads/init") {
      return jsonRes({ uploadId: opts.initUploadId ?? "u-1", key: KEY, partSizeBytes: CLIPPER_UPLOAD_PART_BYTES });
    }
    if (url === "/api/auto-clipper/uploads/part-url") {
      return jsonRes({ url: `https://parts.example/${body.partNumber}` });
    }
    if (url.startsWith("/api/auto-clipper/uploads/parts")) {
      if (opts.partsStatus && opts.partsStatus !== 200) {
        return jsonRes({ error: "That upload session is no longer active — start the upload again." }, opts.partsStatus);
      }
      return jsonRes({ parts: opts.serverParts ?? [] });
    }
    if (url === "/api/auto-clipper/uploads/complete") return jsonRes({ storageRef: STORAGE_REF });
    if (url === "/api/auto-clipper/uploads/abort") return jsonRes({ ok: true });
    if (url.startsWith("https://parts.example/")) {
      const partNumber = Number(url.split("/").pop());
      const attempt = (putAttempts.get(partNumber) ?? 0) + 1;
      putAttempts.set(partNumber, attempt);
      if (opts.partPut) return opts.partPut(partNumber, attempt);
      return new Response(null, { status: 200, headers: { ETag: `"e${partNumber}"` } });
    }
    throw new Error(`unexpected fetch: ${method} ${url}`);
  });
  return { calls, fetchMock };
}

function bigFile(size = 21 * MB, lastModified = 1234) {
  return new File([new Uint8Array(size)], "big.mp4", { type: "video/mp4", lastModified });
}

function stateKeyFor(file: File): string {
  return `bdv-clipper-upload:${clipperFileFingerprint(file)}`;
}

function seedState(map: Map<string, string>, file: File, over: Partial<ClipperUploadResumeState> = {}) {
  const state: ClipperUploadResumeState = {
    uploadId: "u-1",
    key: KEY,
    fileFingerprint: clipperFileFingerprint(file),
    partSizeBytes: CLIPPER_UPLOAD_PART_BYTES,
    completedParts: [{ partNumber: 1, etag: '"stale"' }],
    ...over,
  };
  map.set(stateKeyFor(file), JSON.stringify(state));
  return state;
}

function makeUploader(fetchMock: any, storage: ClipperUploadStorage) {
  return createClipperUploader({
    fetchFn: fetchMock as typeof fetch,
    storage,
    getAccessToken: async () => "tok",
  });
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("uploadClipperFile", () => {
  it("uploads a fresh file in parts, completes, reports measured progress, and clears resume state", async () => {
    const { storage, map } = installStorage();
    const { calls, fetchMock } = installFetch();
    const uploader = makeUploader(fetchMock, storage);
    const file = bigFile();
    const progress: number[] = [];

    const result = await uploader.uploadClipperFile(file, { onProgress: (f) => progress.push(f) });

    expect(result).toEqual({ storageRef: STORAGE_REF, sizeBytes: 21 * MB });
    const init = calls.find((c) => c.url === "/api/auto-clipper/uploads/init");
    expect(init?.body).toEqual({ fileName: "big.mp4", sizeBytes: 21 * MB, contentType: "video/mp4" });
    expect(init?.headers.Authorization).toBe("Bearer tok");
    expect(calls.filter((c) => c.url === "/api/auto-clipper/uploads/part-url")).toHaveLength(3);
    expect(calls.filter((c) => c.method === "PUT")).toHaveLength(3);
    const complete = calls.find((c) => c.url === "/api/auto-clipper/uploads/complete");
    expect(complete?.body.parts).toEqual([
      { partNumber: 1, etag: '"e1"' },
      { partNumber: 2, etag: '"e2"' },
      { partNumber: 3, etag: '"e3"' },
    ]);
    /* Progress is only measured fractions: starts at 0, ends at 1,
       and every step is a whole part of the 3-part plan. */
    expect(progress[0]).toBe(0);
    expect(progress[progress.length - 1]).toBe(1);
    for (const f of progress) expect([0, 1 / 3, 2 / 3, 1]).toContain(f);
    expect(map.get(stateKeyFor(file))).toBeUndefined();
  });

  it("resumes: the server's part list is adopted and only the missing parts are sent", async () => {
    const { storage, map } = installStorage();
    const file = bigFile();
    seedState(map, file);
    const { calls, fetchMock } = installFetch({
      serverParts: [{ partNumber: 1, etag: '"srv1"', size: 8 * MB }],
    });
    const uploader = makeUploader(fetchMock, storage);
    const progress: number[] = [];

    const result = await uploader.uploadClipperFile(file, { onProgress: (f) => progress.push(f) });

    expect(result.storageRef).toBe(STORAGE_REF);
    expect(calls.some((c) => c.url === "/api/auto-clipper/uploads/init")).toBe(false);
    const partUrlCalls = calls.filter((c) => c.url === "/api/auto-clipper/uploads/part-url");
    expect(partUrlCalls.map((c) => c.body.partNumber).sort()).toEqual([2, 3]);
    const complete = calls.find((c) => c.url === "/api/auto-clipper/uploads/complete");
    expect(complete?.body.parts[0]).toEqual({ partNumber: 1, etag: '"srv1"' });
    /* The first progress report is the measured resumed fraction. */
    expect(progress[0]).toBe(1 / 3);
  });

  it("starts fresh when the persisted fingerprint doesn't match this file", async () => {
    const { storage, map } = installStorage();
    const file = bigFile();
    seedState(map, file, { fileFingerprint: "different.mp4:1:1", uploadId: "u-old" });
    const { calls, fetchMock } = installFetch({ initUploadId: "u-new" });
    const uploader = makeUploader(fetchMock, storage);

    await uploader.uploadClipperFile(file);

    expect(calls.filter((c) => c.url === "/api/auto-clipper/uploads/init")).toHaveLength(1);
    const partUrls = calls.filter((c) => c.url === "/api/auto-clipper/uploads/part-url");
    expect(partUrls.every((c) => c.body.uploadId === "u-new")).toBe(true);
  });

  it("starts fresh when the server no longer knows the remembered session", async () => {
    const { storage, map } = installStorage();
    const file = bigFile();
    seedState(map, file, { uploadId: "u-gone" });
    const { calls, fetchMock } = installFetch({ partsStatus: 404, initUploadId: "u-new" });
    const uploader = makeUploader(fetchMock, storage);

    const result = await uploader.uploadClipperFile(file);

    expect(result.storageRef).toBe(STORAGE_REF);
    expect(calls.filter((c) => c.url === "/api/auto-clipper/uploads/init")).toHaveLength(1);
    const complete = calls.find((c) => c.url === "/api/auto-clipper/uploads/complete");
    expect(complete?.body.uploadId).toBe("u-new");
  });

  it("retries a failed part alone instead of restarting the file", async () => {
    const { storage } = installStorage();
    const { calls, fetchMock } = installFetch({
      partPut: (partNumber, attempt) => {
        if (partNumber === 2 && attempt === 1) return new Response(null, { status: 500 });
        return new Response(null, { status: 200, headers: { ETag: `"e${partNumber}"` } });
      },
    });
    const uploader = makeUploader(fetchMock, storage);

    const result = await uploader.uploadClipperFile(bigFile());

    expect(result.storageRef).toBe(STORAGE_REF);
    expect(calls.filter((c) => c.url === "https://parts.example/2" && c.method === "PUT")).toHaveLength(2);
    expect(calls.filter((c) => c.url === "/api/auto-clipper/uploads/init")).toHaveLength(1);
  });

  it("keeps the resume state when a part exhausts its retries — no abort, no complete", async () => {
    const { storage, map } = installStorage();
    const { calls, fetchMock } = installFetch({
      partPut: (partNumber) => {
        if (partNumber === 2) return new Response(null, { status: 500 });
        return new Response(null, { status: 200, headers: { ETag: `"e${partNumber}"` } });
      },
    });
    const uploader = makeUploader(fetchMock, storage);
    const file = bigFile();

    await expect(uploader.uploadClipperFile(file)).rejects.toThrow();

    expect(calls.filter((c) => c.url === "https://parts.example/2" && c.method === "PUT")).toHaveLength(3);
    expect(calls.some((c) => c.url === "/api/auto-clipper/uploads/complete")).toBe(false);
    expect(calls.some((c) => c.url === "/api/auto-clipper/uploads/abort")).toBe(false);
    const raw = map.get(stateKeyFor(file));
    expect(raw).toBeDefined();
    const saved = JSON.parse(raw as string) as ClipperUploadResumeState;
    expect(saved.uploadId).toBe("u-1");
    expect(saved.completedParts.map((p) => p.partNumber).sort()).toEqual([1, 3]);
  });

  it("fills ETags from the server list when PUT responses hide them", async () => {
    const { storage } = installStorage();
    const { calls, fetchMock } = installFetch({
      serverParts: [
        { partNumber: 1, etag: '"s1"', size: 8 * MB },
        { partNumber: 2, etag: '"s2"', size: 8 * MB },
        { partNumber: 3, etag: '"s3"', size: 5 * MB },
      ],
      partPut: () => new Response(null, { status: 200 }), // no ETag header
    });
    const uploader = makeUploader(fetchMock, storage);

    const result = await uploader.uploadClipperFile(bigFile());

    expect(result.storageRef).toBe(STORAGE_REF);
    const complete = calls.find((c) => c.url === "/api/auto-clipper/uploads/complete");
    expect(complete?.body.parts).toEqual([
      { partNumber: 1, etag: '"s1"' },
      { partNumber: 2, etag: '"s2"' },
      { partNumber: 3, etag: '"s3"' },
    ]);
  });

  it("refuses an over-ceiling file before any network call", async () => {
    const { storage } = installStorage();
    const { calls, fetchMock } = installFetch();
    const uploader = makeUploader(fetchMock, storage);
    const file = bigFile(1024);
    Object.defineProperty(file, "size", { value: CLIPPER_UPLOAD_MAX_BYTES + 1 });

    await expect(uploader.uploadClipperFile(file)).rejects.toThrow(/4 GB/);
    expect(calls).toHaveLength(0);
  });
});

describe("abortClipperUpload", () => {
  it("tells the server to abort and clears the resume state", async () => {
    const { storage, map } = installStorage();
    const file = bigFile();
    seedState(map, file);
    const { calls, fetchMock } = installFetch();
    const uploader = makeUploader(fetchMock, storage);

    await uploader.abortClipperUpload(file);

    const abort = calls.find((c) => c.url === "/api/auto-clipper/uploads/abort");
    expect(abort?.body).toEqual({ uploadId: "u-1", key: KEY });
    expect(map.get(stateKeyFor(file))).toBeUndefined();
  });

  it("is a no-op (no network) when there is nothing to cancel", async () => {
    const { storage } = installStorage();
    const { calls, fetchMock } = installFetch();
    const uploader = makeUploader(fetchMock, storage);

    await uploader.abortClipperUpload(bigFile());
    expect(calls).toHaveLength(0);
  });
});
