import { apiErrorMessage } from "./api-error";
import { mapWithConcurrency } from "./async-pool";
import { planParts } from "./r2-storage";
import { supabase } from "./supabase";

/* ─── Auto-Clipper chunked upload client (step 5) ─────────────────────
   uploadClipperFile moves a member's long video browser → R2 in parts
   through the /api/auto-clipper/uploads doors (presigned part PUTs;
   no bytes transit the site's server) and resolves with the
   `storageRef` the scan submit consumes as source.storageRef for
   kind 'upload'.

   Resume is real, not hopeful: the session { uploadId, key,
   fileFingerprint, completedParts } persists in localStorage, and a
   later call with the SAME file (same name + size + lastModified
   fingerprint) reconciles against the server's own part list and
   sends only what's missing. A different file starts fresh. A part
   that fails is retried alone; an upload that fails mid-way KEEPS its
   resume state (that's the point), while abortClipperUpload clears
   it honestly. Progress callbacks only ever report measured
   fractions — parts completed / total parts. Upload is free; nothing
   here touches credits. */

export const CLIPPER_UPLOAD_PART_BYTES = 8 * 1024 * 1024;
export const CLIPPER_UPLOAD_MAX_BYTES = 4 * 1024 * 1024 * 1024;

const PART_MAX_ATTEMPTS = 3;
const PART_CONCURRENCY = 3;
const STORAGE_KEY_PREFIX = "bdv-clipper-upload:";

export interface ClipperUploadCompletedPart {
  partNumber: number;
  etag: string;
}

export interface ClipperUploadResumeState {
  uploadId: string;
  key: string;
  /** `${name}:${size}:${lastModified}` — the file this session belongs to. */
  fileFingerprint: string;
  partSizeBytes: number;
  completedParts: ClipperUploadCompletedPart[];
}

export interface ClipperUploadResult {
  storageRef: string;
  sizeBytes: number;
}

export function clipperFileFingerprint(file: File): string {
  return `${file.name}:${file.size}:${file.lastModified}`;
}

function storageKeyFor(file: File): string {
  return `${STORAGE_KEY_PREFIX}${clipperFileFingerprint(file)}`;
}

/* ── Injectable seams (tests drive fakes; production uses the real
   fetch / localStorage / Supabase session token). ─────────────────── */
export interface ClipperUploadStorage {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  removeItem(key: string): void;
}

export interface ClipperUploaderDeps {
  fetchFn?: typeof fetch;
  storage?: ClipperUploadStorage;
  getAccessToken?: () => Promise<string | null>;
}

const defaultStorage: ClipperUploadStorage = {
  getItem: (k) => {
    try {
      return globalThis.localStorage?.getItem(k) ?? null;
    } catch {
      return null;
    }
  },
  setItem: (k, v) => {
    try {
      globalThis.localStorage?.setItem(k, v);
    } catch {
      /* storage unavailable (privacy mode) — the upload still works,
         just without cross-visit resume. */
    }
  },
  removeItem: (k) => {
    try {
      globalThis.localStorage?.removeItem(k);
    } catch {
      /* nothing to clear */
    }
  },
};

async function defaultAccessToken(): Promise<string | null> {
  try {
    if (!supabase) return null;
    const { data } = await supabase.auth.getSession();
    return data.session?.access_token ?? null;
  } catch {
    return null;
  }
}

function readState(storage: ClipperUploadStorage, storageKey: string): ClipperUploadResumeState | null {
  try {
    const raw = storage.getItem(storageKey);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as ClipperUploadResumeState;
    if (
      typeof parsed.uploadId !== "string" ||
      typeof parsed.key !== "string" ||
      typeof parsed.fileFingerprint !== "string" ||
      typeof parsed.partSizeBytes !== "number" ||
      !Array.isArray(parsed.completedParts)
    ) {
      return null;
    }
    return parsed;
  } catch {
    return null;
  }
}

function writeState(storage: ClipperUploadStorage, storageKey: string, state: ClipperUploadResumeState): void {
  storage.setItem(storageKey, JSON.stringify(state));
}

export interface ClipperUploader {
  uploadClipperFile(
    file: File,
    opts?: { onProgress?: (fraction: number) => void },
  ): Promise<ClipperUploadResult>;
  abortClipperUpload(file: File): Promise<void>;
}

export function createClipperUploader(deps: ClipperUploaderDeps = {}): ClipperUploader {
  const fetchFn = deps.fetchFn ?? ((...args: Parameters<typeof fetch>) => globalThis.fetch(...args));
  const storage = deps.storage ?? defaultStorage;
  const getAccessToken = deps.getAccessToken ?? defaultAccessToken;

  async function api<T>(path: string, init: RequestInit, fallback: string): Promise<T> {
    const token = await getAccessToken();
    const res = await fetchFn(path, {
      ...init,
      headers: {
        "Content-Type": "application/json",
        ...(token ? { Authorization: `Bearer ${token}` } : {}),
        ...(init.headers ?? {}),
      },
    });
    if (!res.ok) {
      const data = await res.json().catch(() => ({}));
      throw new Error(apiErrorMessage(data, `${fallback} (${res.status})`));
    }
    return (await res.json()) as T;
  }

  async function putPartWithRetry(url: string, body: Blob, partNumber: number): Promise<string | null> {
    let lastError: unknown = null;
    for (let attempt = 1; attempt <= PART_MAX_ATTEMPTS; attempt += 1) {
      try {
        const res = await fetchFn(url, { method: "PUT", body });
        if (!res.ok) throw new Error(`Part upload failed (${res.status})`);
        return res.headers.get("ETag");
      } catch (err) {
        lastError = err;
        if (attempt < PART_MAX_ATTEMPTS) {
          await new Promise((r) => setTimeout(r, 400 * attempt));
        }
      }
    }
    throw lastError instanceof Error
      ? lastError
      : new Error(`Part ${partNumber} upload failed`);
  }

  async function fetchServerParts(state: ClipperUploadResumeState): Promise<ClipperUploadCompletedPart[]> {
    const { parts } = await api<{ parts: Array<{ partNumber: number; etag: string }> }>(
      `/api/auto-clipper/uploads/parts?key=${encodeURIComponent(state.key)}&uploadId=${encodeURIComponent(state.uploadId)}`,
      { method: "GET" },
      "Could not check uploaded parts",
    );
    return parts.map((p) => ({ partNumber: p.partNumber, etag: p.etag }));
  }

  async function uploadClipperFile(
    file: File,
    opts?: { onProgress?: (fraction: number) => void },
  ): Promise<ClipperUploadResult> {
    if (file.size <= 0) {
      throw new Error("That file is empty — pick a video with something in it.");
    }
    if (file.size > CLIPPER_UPLOAD_MAX_BYTES) {
      throw new Error("That file is larger than the 4 GB upload limit. Split it or export a smaller copy, then try again.");
    }
    const onProgress = opts?.onProgress;
    const fingerprint = clipperFileFingerprint(file);
    const storageKey = storageKeyFor(file);

    /* Resume candidate: same fingerprint AND the same part size the
       session was planned with. Anything else starts fresh — a
       different file never inherits another file's session. */
    let state = readState(storage, storageKey);
    if (
      state &&
      (state.fileFingerprint !== fingerprint || state.partSizeBytes !== CLIPPER_UPLOAD_PART_BYTES)
    ) {
      storage.removeItem(storageKey);
      state = null;
    }

    if (state) {
      /* The server's part list is the truth: adopt what it holds,
         forget what it doesn't. A session the server no longer knows
         (aborted / expired) starts fresh instead of failing forever. */
      try {
        const serverParts = await fetchServerParts(state);
        const planned = new Set(planParts(file.size, state.partSizeBytes).map((p) => p.partNumber));
        state.completedParts = serverParts.filter((p) => planned.has(p.partNumber));
        writeState(storage, storageKey, state);
      } catch {
        storage.removeItem(storageKey);
        state = null;
      }
    }

    if (!state) {
      const init = await api<{ uploadId: string; key: string; partSizeBytes: number }>(
        "/api/auto-clipper/uploads/init",
        {
          method: "POST",
          body: JSON.stringify({
            fileName: file.name,
            sizeBytes: file.size,
            contentType: file.type || "application/octet-stream",
          }),
        },
        "The upload could not start",
      );
      state = {
        uploadId: init.uploadId,
        key: init.key,
        fileFingerprint: fingerprint,
        partSizeBytes: init.partSizeBytes || CLIPPER_UPLOAD_PART_BYTES,
        completedParts: [],
      };
      writeState(storage, storageKey, state);
    }
    const active = state;
    const plan = planParts(file.size, active.partSizeBytes);
    const totalParts = plan.length;
    const done = new Map(active.completedParts.map((p) => [p.partNumber, p.etag]));
    const report = () => onProgress?.(totalParts === 0 ? 1 : done.size / totalParts);
    report();

    /* Part phase: a part that exhausts its retries fails the call but
       KEEPS the resume state — the next call with the same file sends
       only what's still missing. */
    const missing = plan.filter((p) => !done.has(p.partNumber));
    await mapWithConcurrency(missing, PART_CONCURRENCY, async (part) => {
      const { url } = await api<{ url: string }>(
        "/api/auto-clipper/uploads/part-url",
        {
          method: "POST",
          body: JSON.stringify({ uploadId: active.uploadId, key: active.key, partNumber: part.partNumber }),
        },
        "Could not create a part upload URL",
      );
      const etag = await putPartWithRetry(url, file.slice(part.start, part.end), part.partNumber);
      if (etag) {
        done.set(part.partNumber, etag);
        active.completedParts = [...done.entries()].map(([partNumber, e]) => ({ partNumber, etag: e }));
        writeState(storage, storageKey, active);
        report();
      }
    });

    /* A part whose ETag the browser couldn't read back (headers can be
       hidden cross-origin) is filled in from the server's own list —
       the complete call needs every part's ETag, and the server is
       the only honest source for them. */
    if (plan.some((p) => !done.has(p.partNumber))) {
      const serverParts = await fetchServerParts(active);
      for (const p of serverParts) {
        if (!done.has(p.partNumber)) done.set(p.partNumber, p.etag);
      }
      active.completedParts = [...done.entries()].map(([partNumber, e]) => ({ partNumber, etag: e }));
      writeState(storage, storageKey, active);
      report();
    }
    const stillMissing = plan.filter((p) => !done.has(p.partNumber));
    if (stillMissing.length > 0) {
      throw new Error(
        `The upload is incomplete: ${stillMissing.length} part(s) did not land. Run it again to pick up where it stopped.`,
      );
    }

    /* Complete phase: if the server refuses (its part list disagrees),
       the session cannot be reconciled from here — abort it best-
       effort and clear the state so the next try starts true, rather
       than resuming into the same wall forever. */
    let storageRef: string;
    try {
      const completed = await api<{ storageRef: string }>(
        "/api/auto-clipper/uploads/complete",
        {
          method: "POST",
          body: JSON.stringify({
            uploadId: active.uploadId,
            key: active.key,
            parts: plan.map((p) => ({ partNumber: p.partNumber, etag: done.get(p.partNumber) as string })),
          }),
        },
        "Could not finish the upload",
      );
      storageRef = completed.storageRef;
    } catch (err) {
      await api(
        "/api/auto-clipper/uploads/abort",
        { method: "POST", body: JSON.stringify({ uploadId: active.uploadId, key: active.key }) },
        "Could not cancel the upload",
      ).catch(() => undefined);
      storage.removeItem(storageKey);
      throw err;
    }

    storage.removeItem(storageKey);
    onProgress?.(1);
    return { storageRef, sizeBytes: file.size };
  }

  /** Cancel the upload for this file: tell the server to abort (best-
   *  effort — an already-gone session is fine) and clear the local
   *  resume state, so a later pick of the same file starts fresh. */
  async function abortClipperUpload(file: File): Promise<void> {
    const storageKey = storageKeyFor(file);
    const state = readState(storage, storageKey);
    storage.removeItem(storageKey);
    if (!state) return;
    await api(
      "/api/auto-clipper/uploads/abort",
      { method: "POST", body: JSON.stringify({ uploadId: state.uploadId, key: state.key }) },
      "Could not cancel the upload",
    ).catch(() => undefined);
  }

  return { uploadClipperFile, abortClipperUpload };
}

const defaultUploader = createClipperUploader();

export const uploadClipperFile: ClipperUploader["uploadClipperFile"] = (file, opts) =>
  defaultUploader.uploadClipperFile(file, opts);

export const abortClipperUpload: ClipperUploader["abortClipperUpload"] = (file) =>
  defaultUploader.abortClipperUpload(file);
