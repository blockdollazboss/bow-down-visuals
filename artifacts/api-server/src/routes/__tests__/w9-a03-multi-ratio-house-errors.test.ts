/**
 * w9-a03-multi-ratio-house-errors.test.ts — Stack 50 Wave 9, W9-A03.
 *
 * The per-ratio catch stored raw ffmpeg stderr (`ffmpeg exited with
 * code N: …` incl. /tmp paths) in `ratio.error`, and the job-level
 * catch passed the same raw message into `settleMultiRatioJob` →
 * persisted `job.error`. Both catches now map through `memberJobError`
 * (house fallbacks "Render failed." / "Multi-ratio export failed."),
 * raw to the server log only. Two pins, driven over real HTTP with
 * real durable rows (pg-mem, as in export-multi-ratio-reliability):
 *   (a) ffmpeg render failure → stored ratio.error AND job.error are
 *       the house sentence, with no raw ffmpeg text;
 *   (b) source-download failure with raw Node fetch prose → stored
 *       job.error is the house sentence, with no raw fetch text.
 */
import { randomUUID } from "crypto";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import express from "express";
import type { AddressInfo } from "node:net";

const USER = randomUUID();

const h = vi.hoisted(() => ({
  failFetchRaw: false,
  charges: [] as number[],
  refunds: [] as number[],
  queued: [] as Array<() => Promise<void>>,
}));

function sqlText(q: any): string {
  const parts: string[] = [];
  const walk = (node: any): void => {
    if (typeof node === "string") {
      parts.push(node);
      return;
    }
    if (!node || typeof node !== "object") return;
    if (typeof node.value === "string") parts.push(node.value);
    if (Array.isArray(node.value)) node.value.forEach(walk);
    if (Array.isArray(node.queryChunks)) node.queryChunks.forEach(walk);
  };
  walk(q);
  return parts.join(" ");
}

vi.mock("../../middlewares/require-auth", () => ({
  requireAuth: (req: any, _res: any, next: any) => {
    req.userId = USER;
    req.userCredits = 100_000;
    next();
  },
}));

vi.mock("../../lib/credits", async (importOriginal) => {
  const actual = await importOriginal<any>();
  return {
    ...actual,
    chargeCredits: vi.fn(async (_userId: string, cost: number) => {
      h.charges.push(cost);
      return 100_000 - cost;
    }),
    refundCredits: vi.fn(async (_userId: string, cost: number) => {
      h.refunds.push(cost);
      return 100_000;
    }),
  };
});

vi.mock("../../lib/objectStorage", () => ({
  uploadMediaToSupabaseStorage: vi.fn(async (objectName: string) => `supabase://media/${objectName}`),
  refreshSupabaseStorageUrl: vi.fn(async (ref: string) => `https://signed.example/${ref}`),
}));

vi.mock("../../lib/export-jobs", () => ({
  enqueueExport: (fn: () => Promise<void>) => {
    h.queued.push(fn);
  },
}));

/* W9 join interaction (cert): W9-D01 swapped the route's source download
   to fetchPublicUrl (SSRF guard — resolves DNS first). This suite's
   source host is the fake `source.example`, which can never resolve,
   so the guard throws before the stubbed global fetch is ever reached
   and the ffmpeg pin never renders. Route the guard's fetch through
   the global fetch this suite stubs, exactly as auto-reframe.test.ts
   does — the guard itself stays live in production. */
vi.mock("../../lib/safe-fetch", () => ({
  fetchPublicUrl: (url: string, init?: RequestInit) => globalThis.fetch(url, init),
  assertPublicHttpUrl: async (url: string) => new URL(url),
  isPublicIp: () => true,
  UnsafeUrlError: class UnsafeUrlError extends Error {},
}));

vi.mock("../../lib/disclosure-metadata", async (importOriginal) => {
  const actual = await importOriginal<any>();
  return { ...actual, stampVideoFileWithDisclosure: async () => true };
});

vi.mock("@workspace/db", async () => {
  const { createTestDb, MULTI_RATIO_JOBS_DDL } = await import("../../lib/__tests__/test-db");
  const td = createTestDb();
  td.mem.public.none(MULTI_RATIO_JOBS_DDL);
  const realDb = td.db as any;
  const db = {
    execute: async (q: any) => realDb.execute(q),
  };
  return { db, pgSslConfig: () => undefined };
});

/* ffmpeg (spawn) fails with raw stderr carrying a /tmp path — the
   exact leak text runFfmpegWithProgress used to store verbatim.
   ffprobe (execFile) passes through to the real binary (its failure
   is swallowed by probeDurationSeconds and yields 0). */
vi.mock("child_process", async (importOriginal) => {
  const actual = await importOriginal<any>();
  class MiniEmitter {
    handlers = new Map<string, Array<(...args: any[]) => void>>();
    on(ev: string, fn: (...args: any[]) => void) {
      const list = this.handlers.get(ev) ?? [];
      list.push(fn);
      this.handlers.set(ev, list);
      return this;
    }
    once(ev: string, fn: (...args: any[]) => void) {
      return this.on(ev, fn);
    }
    emit(ev: string, ...args: any[]) {
      for (const fn of this.handlers.get(ev) ?? []) fn(...args);
      return true;
    }
  }
  return {
    ...actual,
    spawn: (_file: string, _args: string[]) => {
      const child = new MiniEmitter() as any;
      child.stdout = new MiniEmitter();
      child.stderr = new MiniEmitter();
      child.kill = () => {};
      setTimeout(() => {
        child.stderr.emit(
          "data",
          Buffer.from("/tmp/multi-ratio-abc123/input.mp4: Invalid data found when processing input\n"),
        );
        child.emit("close", 1);
      }, 0);
      return child;
    },
  };
});

import multiRatioRouter from "../generate/export-multi-ratio";
import { db } from "@workspace/db";
import { sql } from "drizzle-orm";

const realFetch = globalThis.fetch;
let server: any;
let baseUrl: string;
let seq = 0;

async function postExport(overrides: Record<string, unknown> = {}) {
  const res = await fetch(`${baseUrl}/export-multi-ratio`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      videoUrl: `https://source.example/video-${++seq}.mp4`,
      ratios: ["1:1"],
      ...overrides,
    }),
  });
  return { status: res.status, json: (await res.json()) as any };
}

async function pollJob(jobId: string) {
  const res = await fetch(`${baseUrl}/export-multi-ratio/job/${jobId}`);
  return { status: res.status, json: (await res.json()) as any };
}

beforeAll(async () => {
  vi.stubGlobal("fetch", async (url: unknown, init?: unknown) => {
    if (String(url).includes("source.example")) {
      if (h.failFetchRaw) throw new Error("fetch failed");
      return new Response(Buffer.from("fake-video-bytes"), { status: 200 });
    }
    return realFetch(url as any, init as any);
  });

  const app = express();
  app.use(express.json());
  app.use(multiRatioRouter);
  server = app.listen(0, "127.0.0.1");
  await new Promise<void>((r) => server.on("listening", r));
  baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});

afterAll(async () => {
  vi.unstubAllGlobals();
  await new Promise<void>((r) => server.close(() => r()));
});

beforeEach(() => {
  h.failFetchRaw = false;
  h.charges = [];
  h.refunds = [];
  h.queued = [];
});

describe("W9-A03 — multi-ratio stored errors carry house copy only", () => {
  it("per-ratio ffmpeg failure stores 'Render failed.' on the ratio and the job, with no raw ffmpeg text", async () => {
    const created = await postExport();
    expect(created.status).toBe(202);
    const run = h.queued.shift();
    await run!(); // ffmpeg render fails; settle refunds the ratio
    const job = await pollJob(created.json.jobId);
    expect(job.json.state).toBe("failed");
    expect(job.json.refunded).toBe(100);
    expect(job.json.ratios).toHaveLength(1);
    expect(job.json.ratios[0].state).toBe("failed");
    expect(job.json.ratios[0].error).toBe("Render failed.");
    expect(job.json.error).toBe("Render failed.");
    expect(JSON.stringify(job.json)).not.toContain("ffmpeg");
    expect(JSON.stringify(job.json)).not.toContain("/tmp/");
    expect(JSON.stringify(job.json)).not.toContain("Invalid data found");
  });

  it("job-level download failure with raw fetch prose stores 'Multi-ratio export failed.', with no raw fetch text", async () => {
    h.failFetchRaw = true;
    const created = await postExport();
    expect(created.status).toBe(202);
    const run = h.queued.shift();
    await run!(); // fetch throws raw Node prose before any ratio renders
    const job = await pollJob(created.json.jobId);
    expect(job.json.state).toBe("failed");
    expect(job.json.refunded).toBe(100);
    expect(job.json.error).toBe("Multi-ratio export failed.");
    expect(JSON.stringify(job.json)).not.toContain("fetch failed");
  });
});
