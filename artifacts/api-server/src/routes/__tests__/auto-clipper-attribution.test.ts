/**
 * Auto-Clipper step 6 — attribution carriage, fakes only.
 *
 * No live providers, no live storage, no real ledger: credits and
 * storage are mocked, the scan record store is an in-memory fake
 * behind the REAL clipper-scan deps seam, and the durable job store
 * rides an in-memory fake of lib/generation-jobs under the REAL
 * DurableJobStore. The cut worker's source download points at a
 * dead loopback port so every cut settles failed + refunded fast —
 * the pins are about the job's STAMP, which lands at creation,
 * before the worker runs.
 *
 * Pins (scope §5 shape 1 + §9 attribution proof):
 *  - a cut carrying a scan id is stamped with the credit from the
 *    SERVER's scan record — persisted in the durable job payload
 *    and returned on the job reads;
 *  - a FORGED creator name in the cut body changes nothing (the
 *    body is never read for a name);
 *  - no scan id → no credit; an own-source scan → no credit;
 *  - an external scan whose metadata wasn't captured stamps the
 *    honest unknown state (external, creatorName null);
 *  - another member's scan id (or a missing one) → 400, no charge;
 *  - the credit line / state / metadata args are the one shape
 *    every surface uses, and the metadata stamp lands in a REAL
 *    file's container tags (ffmpeg stream copy, ffprobe readback);
 *  - the cut's ffmpeg args carry the credit as metadata — separate
 *    from the "Made with Bow Down Visuals" burn-in tag.
 */
import { describe, it, expect, vi, beforeEach, beforeAll, afterAll } from "vitest";
import express from "express";
import type { AddressInfo } from "node:net";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

const execFileAsync = promisify(execFile);

const USER = "user-1";
const SOURCE_URL = "https://www.twitch.tv/videos/123";

const state = vi.hoisted(() => ({
  balance: 5000,
  charges: [] as Array<{ userId: string; amount: number }>,
  /* auto_clipper_scans fake: scan id → record */
  records: new Map<string, Record<string, unknown>>(),
  /* generation_jobs fake: `${rail}:${id}` → job record */
  jobRows: new Map<string, Record<string, unknown>>(),
}));

vi.mock("../../middlewares/require-auth", () => ({
  requireAuth: (
    req: { userId?: string; userCredits?: number; headers: Record<string, string | undefined> },
    _res: unknown,
    next: () => void,
  ) => {
    req.userId = req.headers["x-test-user"] ?? USER;
    const credits = req.headers["x-test-credits"];
    req.userCredits = credits !== undefined ? Number(credits) : state.balance;
    next();
  },
}));

vi.mock("../../lib/generation-jobs", () => {
  const clone = (v: unknown) => JSON.parse(JSON.stringify(v)) as Record<string, unknown>;
  return {
    syncGenerationJob: async (job: { rail: string; id: string }) => {
      state.jobRows.set(`${job.rail}:${job.id}`, clone(job));
    },
    loadGenerationJob: async (rail: string, id: string) => {
      const row = state.jobRows.get(`${rail}:${id}`);
      return row ? clone(row) : null;
    },
    loadGenerationJobByChargeKey: async (rail: string, chargeKey: string) => {
      for (const row of state.jobRows.values()) {
        if (row["rail"] === rail && row["chargeKey"] === chargeKey) return clone(row);
      }
      return null;
    },
    sweepExpiredGenerationJobs: async () => {},
  };
});

vi.mock("../../lib/credits", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../lib/credits")>();
  return {
    ...actual,
    chargeCredits: vi.fn(async (userId: string, amount: number) => {
      state.charges.push({ userId, amount });
      state.balance -= amount;
      return state.balance;
    }),
    refundCredits: vi.fn(async () => state.balance),
  };
});

vi.mock("../../lib/generation-stored-results", () => ({
  findStoredGenerationResult: async () => null,
  storeGenerationResult: async () => {},
}));

vi.mock("../../lib/objectStorage", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../lib/objectStorage")>();
  return {
    ...actual,
    /* A dead loopback URL: the cut worker's download fails fast and
       the job settles failed + refunded — the stamp is already on
       the record by then, which is what these pins read. */
    refreshSupabaseStorageUrl: vi.fn(async () => "https://127.0.0.1:1/never.mp4"),
    uploadMediaToSupabaseStorage: vi.fn(async (objectName: string) => `supabase://clips/${objectName}`),
    uploadFileStreamToSupabaseStorage: vi.fn(async () => "supabase://clips/x"),
  };
});

import streamerClipsRouter from "../generate/streamer-clips";
import { buildClipCutArgs } from "../generate/streamer-clips";
import {
  __setClipperScanDepsForTests,
  __resetAutoClipperScansForTests,
  type AutoClipperScanRecord,
} from "../../lib/clipper-scan";
import {
  resolveScanSourceCredit,
  sourceCreditLine,
  sourceCreditState,
  sourceCreditMetadataArgs,
  stampVideoFileWithSourceCredit,
  type StampedSourceCredit,
} from "../../lib/source-credit";

/* ── Scan record fixtures ──────────────────────────────────────────── */

function seedScan(overrides: Partial<AutoClipperScanRecord>): AutoClipperScanRecord {
  const record: AutoClipperScanRecord = {
    id: "scan-1",
    userId: USER,
    sourceKind: "twitch",
    sourceUrl: SOURCE_URL,
    sourceTitle: "Big stream",
    sourceCreator: "CreatorOne",
    durationSec: 3600,
    status: "ready",
    stage: "done",
    progress: { minutesTranscribed: 60, windowsScored: 6, windowsTotal: 6 },
    transcript: null,
    moments: [],
    credit: { creatorName: "CreatorOne", sourceUrl: SOURCE_URL },
    priceVb: 300,
    creditsCharged: 300,
    chargeKey: null,
    creditsRefunded: false,
    error: null,
    createdAt: Date.now(),
    updatedAt: Date.now(),
    ...overrides,
  };
  state.records.set(record.id, JSON.parse(JSON.stringify(record)) as Record<string, unknown>);
  return record;
}

function installFakeScanDeps() {
  __setClipperScanDepsForTests({
    loadRecord: async (id: string) => {
      const row = state.records.get(id);
      return row ? (JSON.parse(JSON.stringify(row)) as unknown as AutoClipperScanRecord) : null;
    },
    listRecords: async (userId: string) =>
      [...state.records.values()]
        .filter((r) => r["userId"] === userId)
        .map((r) => JSON.parse(JSON.stringify(r)) as unknown as AutoClipperScanRecord),
    persistRecord: async (record: AutoClipperScanRecord) => {
      state.records.set(record.id, JSON.parse(JSON.stringify(record)) as Record<string, unknown>);
    },
  });
}

/* ── HTTP harness ──────────────────────────────────────────────────── */

let base = "";
let server: ReturnType<express.Express["listen"]>;

beforeAll(async () => {
  const app = express();
  app.use(express.json());
  app.use("/api", streamerClipsRouter);
  await new Promise<void>((resolve) => {
    server = app.listen(0, () => resolve());
  });
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});

afterAll(async () => {
  __setClipperScanDepsForTests(null);
  await new Promise<void>((resolve) => server.close(() => resolve()));
});

beforeEach(() => {
  state.balance = 5000;
  state.charges = [];
  state.records = new Map();
  state.jobRows = new Map();
  __resetAutoClipperScansForTests();
  installFakeScanDeps();
});

async function postCut(body: unknown, headers: Record<string, string> = {}) {
  const res = await fetch(`${base}/api/streamer-clips/cut`, {
    method: "POST",
    headers: { "content-type": "application/json", ...headers },
    body: JSON.stringify(body),
  });
  return { status: res.status, body: (await res.json()) as Record<string, unknown> };
}

async function getCut(jobId: string) {
  const res = await fetch(`${base}/api/streamer-clips/cut/${jobId}`);
  return { status: res.status, body: (await res.json()) as Record<string, unknown> };
}

const ONE_CLIP = [{ startSec: 0, endSec: 30, title: "Big moment" }];

/* ── The stamp ─────────────────────────────────────────────────────── */

describe("cut-from-scan stamps the server-side credit", () => {
  it("the credit on the job, its durable payload, and the job read all come from the scan record", async () => {
    seedScan({ id: "scan-ext" });
    const { status, body } = await postCut({
      videoRef: "supabase://clips/src-a.mp4",
      clips: ONE_CLIP,
      scanId: "scan-ext",
    });
    expect(status).toBe(202);
    const expected = { creatorName: "CreatorOne", sourceUrl: SOURCE_URL, external: true };
    expect(body["sourceCredit"]).toEqual(expected);

    const jobId = body["jobId"] as string;
    const got = await getCut(jobId);
    expect(got.body["sourceCredit"]).toEqual(expected);

    /* The durable record (generation_jobs payload) carries it too —
       the stamp survives a restart, not just the session. */
    const row = state.jobRows.get(`streamer-clips-cut:${jobId}`);
    expect((row?.["payload"] as Record<string, unknown>)?.["sourceCredit"]).toEqual(expected);
  });

  it("a forged creator name in the cut body is ignored — the scan record wins", async () => {
    seedScan({ id: "scan-forge" });
    const { status, body } = await postCut({
      videoRef: "supabase://clips/src-b.mp4",
      clips: ONE_CLIP,
      scanId: "scan-forge",
      /* Forgery attempts, in every shape a client might try: */
      creatorName: "ForgedName",
      credit: { creatorName: "ForgedName", sourceUrl: "https://evil.example/x" },
      sourceCredit: { creatorName: "ForgedName", sourceUrl: "https://evil.example/x", external: true },
    });
    expect(status).toBe(202);
    expect(body["sourceCredit"]).toEqual({ creatorName: "CreatorOne", sourceUrl: SOURCE_URL, external: true });
    expect(JSON.stringify(body)).not.toContain("ForgedName");
    const got = await getCut(body["jobId"] as string);
    expect(JSON.stringify(got.body)).not.toContain("ForgedName");
    expect(JSON.stringify(got.body)).not.toContain("evil.example");
  });

  it("no scan id → no credit anywhere", async () => {
    const { status, body } = await postCut({ videoRef: "supabase://clips/src-c.mp4", clips: ONE_CLIP });
    expect(status).toBe(202);
    expect(body["sourceCredit"]).toBeNull();
    const got = await getCut(body["jobId"] as string);
    expect(got.body["sourceCredit"]).toBeNull();
  });

  it("an own-source scan (a Bow Down broadcast) stamps no credit", async () => {
    seedScan({
      id: "scan-own",
      sourceKind: "bdv-live",
      sourceCreator: null,
      credit: { creatorName: null, sourceUrl: null },
    });
    const { status, body } = await postCut({
      videoRef: "supabase://clips/src-d.mp4",
      clips: ONE_CLIP,
      scanId: "scan-own",
    });
    expect(status).toBe(202);
    expect(body["sourceCredit"]).toBeNull();
  });

  it("an external scan whose metadata wasn't captured stamps the honest unknown state", async () => {
    seedScan({
      id: "scan-unknown",
      sourceKind: "youtube",
      sourceCreator: null,
      credit: { creatorName: null, sourceUrl: "https://www.youtube.com/watch?v=abc" },
    });
    const { status, body } = await postCut({
      videoRef: "supabase://clips/src-e.mp4",
      clips: ONE_CLIP,
      scanId: "scan-unknown",
    });
    expect(status).toBe(202);
    const stamped = body["sourceCredit"] as StampedSourceCredit;
    expect(stamped).toEqual({ creatorName: null, sourceUrl: "https://www.youtube.com/watch?v=abc", external: true });
    expect(sourceCreditState(stamped)).toBe("unknown");
    expect(sourceCreditLine(stamped)).toBe(""); // no name is ever guessed into a line
  });

  it("another member's scan — or a missing one — is a plain 400 before any charge", async () => {
    seedScan({ id: "scan-theirs", userId: "user-2" });
    const theirs = await postCut({ videoRef: "supabase://clips/src-f.mp4", clips: ONE_CLIP, scanId: "scan-theirs" });
    expect(theirs.status).toBe(400);
    const missing = await postCut({ videoRef: "supabase://clips/src-g.mp4", clips: ONE_CLIP, scanId: "scan-nope" });
    expect(missing.status).toBe(400);
    expect(state.charges).toHaveLength(0);
  });

  it("resolveScanSourceCredit reads the record owner-scoped (unit)", async () => {
    seedScan({ id: "scan-unit" });
    await expect(resolveScanSourceCredit("scan-unit", USER)).resolves.toEqual({
      creatorName: "CreatorOne",
      sourceUrl: SOURCE_URL,
      external: true,
    });
    await expect(resolveScanSourceCredit("scan-unit", "user-2")).resolves.toBeUndefined();
    await expect(resolveScanSourceCredit("scan-ghost", USER)).resolves.toBeUndefined();
  });
});

/* ── The line, the metadata, the file ──────────────────────────────── */

describe("the credit line + metadata carriage", () => {
  const NAMED: StampedSourceCredit = { creatorName: "CreatorOne", sourceUrl: SOURCE_URL, external: true };
  const LINE = `Clip from CreatorOne's stream — ${SOURCE_URL}`;

  it("the line is the one shape: name + canonical link", () => {
    expect(sourceCreditLine(NAMED)).toBe(LINE);
    expect(sourceCreditLine({ creatorName: "CreatorOne", sourceUrl: null, external: true })).toBe(
      "Clip from CreatorOne's stream",
    );
    expect(sourceCreditState(NAMED)).toBe("named");
    expect(sourceCreditState(null)).toBe("none");
  });

  it("metadata args carry title/comment/description/copyright — and never the house tag", () => {
    const args = sourceCreditMetadataArgs(NAMED, "Big moment");
    expect(args).toEqual([
      "-metadata", "title=Big moment",
      "-metadata", `comment=${LINE}`,
      "-metadata", `description=${LINE}`,
      "-metadata", `copyright=${LINE}`,
    ]);
    expect(args.join(" ")).not.toContain("Made with Bow Down Visuals");
    expect(sourceCreditMetadataArgs(null)).toEqual([]);
    expect(sourceCreditMetadataArgs({ creatorName: null, sourceUrl: SOURCE_URL, external: true })).toEqual([]);
  });

  it("the cut's ffmpeg args stamp the credit into the file's metadata", () => {
    const args = buildClipCutArgs("/tmp/in.mp4", "/tmp/out.mp4", 0, 30, {
      sourceCredit: NAMED,
      clipTitle: "Big moment",
    });
    expect(args).toContain(`comment=${LINE}`);
    expect(args).toContain(`copyright=${LINE}`);
    const plain = buildClipCutArgs("/tmp/in.mp4", "/tmp/out.mp4", 0, 30);
    expect(plain.some((a) => a.startsWith("comment="))).toBe(false);
    expect(plain.some((a) => a.startsWith("copyright="))).toBe(false);
  });

  it("the stamp lands in a REAL file's container tags (ffprobe readback)", async () => {
    const dir = await mkdtemp(join(tmpdir(), "ac6-credit-"));
    const raw = join(dir, "raw.mp4");
    const stampedPath = join(dir, "stamped.mp4");
    await writeFile(raw, Buffer.alloc(0)); // replaced by the ffmpeg call below
    await execFileAsync("ffmpeg", [
      "-y", "-f", "lavfi", "-i", "color=c=black:s=64x64:d=1", "-f", "lavfi", "-i", "anullsrc=r=44100:cl=mono",
      "-t", "1", "-c:v", "libx264", "-c:a", "aac", "-shortest", raw,
    ]);
    const ok = await stampVideoFileWithSourceCredit(raw, stampedPath, NAMED, "Big moment");
    expect(ok).toBe(true);
    const { stdout } = await execFileAsync("ffprobe", [
      "-v", "error", "-show_entries", "format_tags", "-of", "json", stampedPath,
    ]);
    const tags = (JSON.parse(stdout).format?.tags ?? {}) as Record<string, string>;
    expect(tags["comment"]).toBe(LINE);
    expect(tags["description"]).toBe(LINE);
    expect(tags["copyright"]).toBe(LINE);
    expect(tags["title"]).toBe("Big moment");
  });

  it("no named credit → no stamp attempt, no file promised", async () => {
    const dir = await mkdtemp(join(tmpdir(), "ac6-nocredit-"));
    const ok = await stampVideoFileWithSourceCredit(
      join(dir, "nope.mp4"),
      join(dir, "out.mp4"),
      { creatorName: null, sourceUrl: SOURCE_URL, external: true },
    );
    expect(ok).toBe(false);
  });
});
