/**
 * Auto-Clipper long scan (step 2) — the §9 banked pins, fakes only.
 *
 * No live providers, no live downloads, no real ledger: the scan's
 * seams (downloader, Scribe transcription, the text model, the
 * ebur128 pass, charge/refund, the scan-record store) are injected
 * fakes, and the durable job store rides an in-memory fake of
 * lib/generation-jobs under the REAL DurableJobStore.
 *
 * Pins:
 *  - PLANTED MOMENT AT MINUTE 41: a synthetic ~50-minute word-timed
 *    transcript whose BEST moment sits at 41:00 — past the old
 *    12,000-char truncation wall (the fixture transcript is longer
 *    than that wall, pinned) — surfaces in the moments within a
 *    few seconds of truth. No truncation.
 *  - RANKING: the planted celebration + joke rank above filler.
 *  - ENERGY-ONLY peak → a moment labeled exactly 'loud peak',
 *    quote null, score null.
 *  - NEAR-SILENCE control → status 'empty' + full refund exactly
 *    once, net charge zero.
 *  - TRANSCRIBE-STAGE failure → status 'failed' + full refund
 *    exactly once.
 *  - RESTART-RESUME: a persisted non-terminal job reloaded after a
 *    simulated restart completes; the charge count stays exactly
 *    one (no double charge, no double refund).
 *  - PRICE: 300 VB first hour + 150 per additional started hour.
 */
import { describe, it, expect, vi, beforeEach, beforeAll, afterAll } from "vitest";
import express from "express";
import type { AddressInfo } from "node:net";

const USER = "user-1";

const state = vi.hoisted(() => ({
  balance: 5000,
  charges: [] as Array<{ amount: number; key: string }>,
  refunds: [] as Array<{ amount: number; key: string | null; action: string }>,
  chargedKeys: new Set<string>(),
  /* auto_clipper_scans fake: scan id → record */
  records: new Map<string, Record<string, unknown>>(),
  /* generation_jobs fake: `${rail}:${id}` → job record */
  jobRows: new Map<string, Record<string, unknown>>(),
  transcribeImpl: null as null | ((...args: never[]) => Promise<unknown>),
  detectImpl: null as null | ((...args: never[]) => Promise<unknown>),
  energyImpl: null as null | ((...args: never[]) => Promise<unknown>),
  fetchImpl: null as null | ((...args: never[]) => Promise<unknown>),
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

import autoClipperRouter from "../generate/auto-clipper";
import {
  __setClipperScanDepsForTests,
  __resetAutoClipperScansForTests,
  autoClipperScanPriceVb,
  buildWindowTranscript,
  splitSegmentsIntoWindows,
  mergeAndRankMoments,
  AUTO_CLIPPER_SCAN_BASE_VB,
  type AutoClipperScanRecord,
} from "../../lib/clipper-scan";
import type { SemanticHighlight } from "../../lib/semantic-highlights";
import { HouseJobError } from "../../lib/job-error";

/* ── The fixture stream ──────────────────────────────────────────────────
   ~50 minutes of word-timed segments. Filler everywhere; a joke at
   10:00 (600s); the BEST planted moment — a shouted celebration —
   at 41:00 (2460s), past the old 12,000-char wall. */

const JOKE_SEC = 600;
const BEST_SEC = 2460;
const FIXTURE_DURATION_SEC = 3000;

interface FixtureSegment { start: number; end: number; text: string }

function buildFixtureSegments(): FixtureSegment[] {
  const segments: FixtureSegment[] = [];
  for (let t = 0; t < FIXTURE_DURATION_SEC; t += 15) {
    if (t === JOKE_SEC) {
      segments.push({
        start: t, end: t + 8,
        text: "so why did the chicken cross the road to get to the other side obviously",
      });
    } else if (t === BEST_SEC) {
      segments.push({
        start: t, end: t + 8,
        text: "WE ARE THE CHAMPIONS OF THE ARENA WE DID IT WE ACTUALLY DID IT",
      });
    } else {
      segments.push({
        start: t, end: t + 8,
        text: "wandering around the map again and talking about nothing much at all here",
      });
    }
  }
  return segments;
}

function fixtureTranscript() {
  const segments = buildFixtureSegments();
  const words = segments.flatMap((s) =>
    s.text.split(" ").map((word, i) => ({
      word,
      start: s.start + i * 0.3,
      end: s.start + i * 0.3 + 0.25,
    })),
  );
  return { words, segments, durationSec: FIXTURE_DURATION_SEC };
}

function quietTranscript() {
  const segments: FixtureSegment[] = [];
  for (let t = 0; t < 1800; t += 30) {
    segments.push({ start: t, end: t + 4, text: "mm hmm quiet now barely a whisper in here" });
  }
  return { words: [], segments, durationSec: 1800 };
}

/** The fake text model: reads the window's [mm:ss] markers exactly
 *  like the real detector's contract — a candidate's startSec comes
 *  from the marker of the line it rests on. */
function fixtureDetector(windowText: string): SemanticHighlight[] {
  const out: SemanticHighlight[] = [];
  for (const line of windowText.split("\n")) {
    const m = /^\[(\d+):(\d+)\]/.exec(line);
    if (!m) continue;
    const sec = Number(m[1]) * 60 + Number(m[2]);
    if (line.includes("CHAMPIONS")) {
      out.push({
        id: `champ-${sec}`, startSec: sec, endSec: sec + 30,
        title: "Arena champions", reason: "The win lands and the room erupts",
        quote: "WE ARE THE CHAMPIONS OF THE ARENA", score: 96,
      });
    } else if (line.includes("chicken")) {
      out.push({
        id: `joke-${sec}`, startSec: sec, endSec: sec + 30,
        title: "The chicken joke", reason: "The joke lands clean",
        quote: "why did the chicken cross the road", score: 88,
      });
    }
  }
  if (out.length === 0 && windowText.includes("[00:00]")) {
    out.push({
      id: "filler-0", startSec: 0, endSec: 30,
      title: "Wandering the map", reason: "Casual filler chat",
      quote: "wandering around the map again", score: 20,
    });
  }
  return out;
}

function installFakeDeps() {
  __setClipperScanDepsForTests({
    fetchAudio: async (...args: never[]) =>
      state.fetchImpl ? state.fetchImpl(...args) : "/fake/media.mp3",
    transcribe: async (...args: never[]) =>
      state.transcribeImpl ? state.transcribeImpl(...args) : fixtureTranscript(),
    detectWindow: async (...args: never[]) =>
      state.detectImpl ? state.detectImpl(...args) : fixtureDetector(args[0] as unknown as string),
    energyPeaks: async (...args: never[]) =>
      state.energyImpl
        ? state.energyImpl(...args)
        : [{ startSec: BEST_SEC - 15, endSec: BEST_SEC + 15, peakSec: BEST_SEC, peakLufs: -6 }],
    charge: async (_userId: string, amount: number, key: string) => {
      if (state.chargedKeys.has(key)) return state.balance; // ledger dedup: no second charge
      state.chargedKeys.add(key);
      state.charges.push({ amount, key });
      state.balance -= amount;
      return state.balance;
    },
    refund: async (_userId: string, amount: number, key: string | null, action: string) => {
      state.refunds.push({ amount, key, action });
      state.balance += amount;
      return true;
    },
    persistRecord: async (record: AutoClipperScanRecord) => {
      state.records.set(record.id, JSON.parse(JSON.stringify(record)) as Record<string, unknown>);
    },
    loadRecord: async (id: string) => {
      const row = state.records.get(id);
      return row ? (JSON.parse(JSON.stringify(row)) as AutoClipperScanRecord) : null;
    },
    listRecords: async (userId: string) =>
      [...state.records.values()]
        .filter((r) => r["userId"] === userId)
        .map((r) => JSON.parse(JSON.stringify(r)) as AutoClipperScanRecord),
  });
}

/* ── HTTP harness ──────────────────────────────────────────────────────── */

let base = "";
let server: ReturnType<express.Express["listen"]>;

beforeAll(async () => {
  const app = express();
  app.use(express.json());
  app.use("/api", autoClipperRouter);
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
  state.refunds = [];
  state.chargedKeys = new Set();
  state.records = new Map();
  state.jobRows = new Map();
  state.transcribeImpl = null;
  state.detectImpl = null;
  state.energyImpl = null;
  state.fetchImpl = null;
  __resetAutoClipperScansForTests();
  installFakeDeps();
});

async function postScan(body: unknown, headers: Record<string, string> = {}) {
  const res = await fetch(`${base}/api/auto-clipper/scans`, {
    method: "POST",
    headers: { "content-type": "application/json", ...headers },
    body: JSON.stringify(body),
  });
  return { status: res.status, body: (await res.json()) as Record<string, never> };
}

async function getScan(id: string, headers: Record<string, string> = {}) {
  const res = await fetch(`${base}/api/auto-clipper/scans/${id}`, { headers });
  return { status: res.status, body: (await res.json()) as Record<string, never> };
}

async function waitForTerminal(id: string): Promise<Record<string, never>> {
  for (let i = 0; i < 100; i++) {
    const { body } = await getScan(id);
    if (body["status"] !== "running") return body;
    await new Promise((r) => setTimeout(r, 20));
  }
  throw new Error("scan never reached a terminal state");
}

const twitchSource = {
  kind: "twitch",
  sourceUrl: "https://www.twitch.tv/videos/123456",
  title: "Friday ranked grind",
  creatorName: "thycheatcode",
  durationSec: FIXTURE_DURATION_SEC,
};

/* ── Price ─────────────────────────────────────────────────────────────── */

describe("autoClipperScanPriceVb", () => {
  it("is 300 VB for the first hour, +150 per additional started hour", () => {
    expect(AUTO_CLIPPER_SCAN_BASE_VB).toBe(300);
    expect(autoClipperScanPriceVb(60)).toBe(300);
    expect(autoClipperScanPriceVb(3600)).toBe(300);
    expect(autoClipperScanPriceVb(3601)).toBe(450);
    expect(autoClipperScanPriceVb(7200)).toBe(450);
    expect(autoClipperScanPriceVb(7260)).toBe(600);
    expect(autoClipperScanPriceVb(10800)).toBe(600);
  });
});

/* ── Windowing (the truncation fix) ────────────────────────────────────── */

describe("windowed scoring", () => {
  it("the fixture transcript is longer than the old 12,000-char wall", () => {
    const full = buildWindowTranscript(buildFixtureSegments());
    expect(full.length).toBeGreaterThan(12000);
  });

  it("splits the full transcript into windows that reach minute 41", () => {
    const windows = splitSegmentsIntoWindows(buildFixtureSegments());
    expect(windows).toHaveLength(5);
    const last = buildWindowTranscript(windows[4]!);
    expect(last).toContain("[41:00]");
    expect(last).toContain("CHAMPIONS");
  });
});

/* ── Merge / rank (pure) ───────────────────────────────────────────────── */

describe("mergeAndRankMoments", () => {
  it("a coinciding peak adds the energy signal to the words candidate", () => {
    const merged = mergeAndRankMoments(
      [{
        id: "w1", startSec: 100, endSec: 130, title: "Big play",
        reason: "r", quote: "q", score: 70,
      }],
      [{ startSec: 95, endSec: 125, peakSec: 110, peakLufs: -7 }],
      {},
    );
    expect(merged).toHaveLength(1);
    expect(merged[0]!.signals).toEqual(["words", "energy"]);
  });

  it("dedupes overlapping candidates, keeping the higher score", () => {
    const merged = mergeAndRankMoments(
      [
        { id: "a", startSec: 100, endSec: 130, title: "Weak", reason: "r", quote: "q", score: 30 },
        { id: "b", startSec: 105, endSec: 135, title: "Strong", reason: "r", quote: "q", score: 90 },
      ],
      [],
      {},
    );
    expect(merged).toHaveLength(1);
    expect(merged[0]!.title).toBe("Strong");
  });
});

/* ── The planted-moment scan ───────────────────────────────────────────── */

describe("POST /api/auto-clipper/scans — the fixture stream", () => {
  it("surfaces the minute-41 planted moment, ranked first, charged once at 300", async () => {
    const { status, body } = await postScan({ source: twitchSource, direction: { vibe: "hype" } });
    expect(status).toBe(202);
    expect(body["priceVb"]).toBe(300);
    const scanId = body["scanId"] as unknown as string;

    const done = await waitForTerminal(scanId);
    expect(done["status"]).toBe("ready");
    const moments = done["moments"] as unknown as Array<Record<string, unknown>>;
    expect(moments.length).toBeGreaterThanOrEqual(3);

    // The best planted moment: minute 41, within a few seconds of truth.
    const best = moments.find((m) => m["title"] === "Arena champions");
    expect(best).toBeDefined();
    expect(Math.abs((best!["startSec"] as number) - BEST_SEC)).toBeLessThanOrEqual(5);
    // The loud peak coincided → signal agreement on the winner.
    expect(best!["signals"]).toEqual(["words", "energy"]);

    // Ranking: celebration, then the joke, then the filler.
    expect(moments[0]!["title"]).toBe("Arena champions");
    expect(moments[1]!["title"]).toBe("The chicken joke");
    expect(moments[moments.length - 1]!["title"]).toBe("Wandering the map");

    // Charged exactly once, no refund, transcript persisted on the record.
    expect(state.charges).toHaveLength(1);
    expect(state.charges[0]!.amount).toBe(300);
    expect(state.refunds).toHaveLength(0);
    const record = state.records.get(scanId) as { transcript?: { words?: unknown[] } };
    expect(record.transcript?.words?.length).toBeGreaterThan(100);

    // The credit block rides the scan: creator + canonical source URL.
    expect(done["credit"]).toEqual({
      creatorName: "thycheatcode",
      sourceUrl: "https://www.twitch.tv/videos/123456",
    });
  });

  it("a 3-hour source charges 600 (300 + 2 × 150)", async () => {
    const { status, body } = await postScan({
      source: { ...twitchSource, title: "Marathon stream", durationSec: 10800 },
    });
    expect(status).toBe(202);
    expect(body["priceVb"]).toBe(600);
    await waitForTerminal(body["scanId"] as unknown as string);
    expect(state.charges).toHaveLength(1);
    expect(state.charges[0]!.amount).toBe(600);
  });
});

/* ── Energy-only moment ────────────────────────────────────────────────── */

describe("energy-only peak", () => {
  it("becomes a moment labeled exactly 'loud peak' with quote null", async () => {
    state.energyImpl = async () => [
      { startSec: BEST_SEC - 15, endSec: BEST_SEC + 15, peakSec: BEST_SEC, peakLufs: -6 },
      // A peak in a stretch with NO words candidate at 1800s.
      { startSec: 1785, endSec: 1815, peakSec: 1800, peakLufs: -9 },
    ];
    const { body } = await postScan({ source: twitchSource });
    const done = await waitForTerminal(body["scanId"] as unknown as string);
    const moments = done["moments"] as unknown as Array<Record<string, unknown>>;
    const loud = moments.find((m) => m["label"] === "loud peak");
    expect(loud).toBeDefined();
    expect(loud!["quote"]).toBeNull();
    expect(loud!["score"]).toBeNull();
    expect(loud!["signals"]).toEqual(["energy"]);
    expect(Math.abs((loud!["startSec"] as number) - 1785)).toBeLessThanOrEqual(5);
    // No invented labels anywhere: words + energy are the only signals.
    for (const m of moments) {
      for (const s of m["signals"] as string[]) {
        expect(["words", "energy"]).toContain(s);
      }
    }
  });
});

/* ── Empty find ────────────────────────────────────────────────────────── */

describe("near-silence control", () => {
  it("status 'empty' + full refund exactly once, net charge zero", async () => {
    state.transcribeImpl = async () => quietTranscript();
    state.detectImpl = async () => [];
    state.energyImpl = async () => [];
    const { body } = await postScan({
      source: { ...twitchSource, title: "Quiet stream", durationSec: 1800 },
    });
    const done = await waitForTerminal(body["scanId"] as unknown as string);
    expect(done["status"]).toBe("empty");
    expect(done["moments"]).toEqual([]);
    expect(state.charges).toHaveLength(1);
    expect(state.refunds).toHaveLength(1);
    expect(state.refunds[0]!.amount).toBe(state.charges[0]!.amount);
    expect(state.balance).toBe(5000); // net charge zero
    expect(done["creditsRefunded"]).toBe(true);
  });
});

/* ── Failure refund ────────────────────────────────────────────────────── */

describe("transcribe-stage failure", () => {
  it("status 'failed' + full refund exactly once", async () => {
    state.transcribeImpl = async () => {
      throw new Error("Scribe exploded");
    };
    const { body } = await postScan({ source: twitchSource });
    const done = await waitForTerminal(body["scanId"] as unknown as string);
    expect(done["status"]).toBe("failed");
    /* D6-01: a raw external-seam error stores ONLY the house sentence. */
    expect(done["error"]).toBe("The scan failed.");
    expect(done["error"]).not.toContain("Scribe exploded");
    expect(state.charges).toHaveLength(1);
    expect(state.refunds).toHaveLength(1);
    expect(state.refunds[0]!.amount).toBe(300);
    expect(state.balance).toBe(5000);
  });
});

/* ── D6-01 error mapping ─────────────────────────────────────────────── */

describe("fetch-stage error mapping (D6-01)", () => {
  it("a raw fetch failure stores only the house sentence", async () => {
    state.fetchImpl = async () => {
      throw new Error("yt-dlp exited 1: HTTP 403 from upstream CDN");
    };
    const { body } = await postScan({ source: twitchSource });
    const done = await waitForTerminal(body["scanId"] as unknown as string);
    expect(done["status"]).toBe("failed");
    expect(done["error"]).toBe("The scan failed.");
    expect(done["error"]).not.toContain("yt-dlp");
    expect(state.refunds).toHaveLength(1);
  });

  it("a house fetch failure keeps its member copy", async () => {
    state.fetchImpl = async () => {
      throw new HouseJobError("This source has no link to scan.");
    };
    const { body } = await postScan({ source: twitchSource });
    const done = await waitForTerminal(body["scanId"] as unknown as string);
    expect(done["status"]).toBe("failed");
    expect(done["error"]).toBe("This source has no link to scan.");
    expect(state.refunds).toHaveLength(1);
  });
});

/* ── Restart resume ────────────────────────────────────────────────────── */

describe("restart resume", () => {
  it("a persisted non-terminal job resumes and completes, charged exactly once", async () => {
    // "Process 1": the fetch hangs — the scan is mid-flight when the
    // server dies. The job row + scan record are already durable.
    state.fetchImpl = async () => new Promise<string>(() => {});
    const { status, body } = await postScan({ source: twitchSource });
    expect(status).toBe(202);
    const scanId = body["scanId"] as unknown as string;
    await new Promise((r) => setTimeout(r, 50));
    expect(state.charges).toHaveLength(1);
    expect([...state.jobRows.keys()].some((k) => k.startsWith("auto-clipper-scan:"))).toBe(true);

    // The restart: in-process cache empties; durable rows survive.
    __resetAutoClipperScansForTests();
    state.fetchImpl = null; // "process 2" has a working downloader

    const done = await waitForTerminal(scanId);
    expect(done["status"]).toBe("ready");
    const moments = done["moments"] as unknown as Array<Record<string, unknown>>;
    expect(moments.some((m) => m["title"] === "Arena champions")).toBe(true);
    // Charged exactly once across the restart; never refunded.
    expect(state.charges).toHaveLength(1);
    expect(state.refunds).toHaveLength(0);
  });
});

/* ── Validation + ownership ────────────────────────────────────────────── */

describe("validation and owner scoping", () => {
  it("rejects a non-positive durationSec with 400 and no charge", async () => {
    const { status } = await postScan({ source: { ...twitchSource, durationSec: 0 } });
    expect(status).toBe(400);
    expect(state.charges).toHaveLength(0);
  });

  it("rejects a link source without sourceUrl", async () => {
    const { status } = await postScan({ source: { ...twitchSource, sourceUrl: null } });
    expect(status).toBe(400);
    expect(state.charges).toHaveLength(0);
  });

  it("answers 402 before charging when the balance cannot cover the price", async () => {
    const { status } = await postScan({ source: twitchSource }, { "x-test-credits": "100" });
    expect(status).toBe(402);
    expect(state.charges).toHaveLength(0);
  });

  it("404s an unknown scan and another member's scan", async () => {
    const { body } = await postScan({ source: twitchSource });
    const scanId = body["scanId"] as unknown as string;
    await waitForTerminal(scanId);
    expect((await getScan("no-such-scan")).status).toBe(404);
    expect((await getScan(scanId, { "x-test-user": "someone-else" })).status).toBe(404);
    expect((await getScan(scanId)).status).toBe(200);
  });

  it("lists only the member's own scans", async () => {
    const { body } = await postScan({ source: twitchSource });
    await waitForTerminal(body["scanId"] as unknown as string);
    const res = await fetch(`${base}/api/auto-clipper/scans`);
    const list = (await res.json()) as { scans: Array<Record<string, unknown>> };
    expect(list.scans).toHaveLength(1);
    expect(list.scans[0]!["source"]).toMatchObject({ kind: "twitch", title: "Friday ranked grind" });
    const other = await fetch(`${base}/api/auto-clipper/scans`, {
      headers: { "x-test-user": "someone-else" },
    });
    const otherList = (await other.json()) as { scans: unknown[] };
    expect(otherList.scans).toHaveLength(0);
  });
});
