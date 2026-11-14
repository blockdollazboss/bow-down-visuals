/**
 * Auto-Clipper step 8 — the own-live room bridge, fakes only.
 *
 * No live providers, no live downloads, no real ledger, no real DB:
 * the scan's seams are injected fakes exactly like the step-2 suite,
 * and the room bridge is driven through the REAL gate chain
 * (roomCandidatesForScan → roomHighlightCandidates →
 * pickHighlightCandidates) against a fake stream row + a fake
 * AutoHighlightsStore carrying planted chat / tip / viewer signals.
 * The titles/reasons asserted below are therefore rendered by
 * Auto-Highlights itself from the planted numbers — never copied
 * strings the bridge invented.
 *
 * Pins:
 *  - OWN LIVE: room proposals surface INSIDE the scan's moments,
 *    windows + number-rendered reasons exactly as Auto-Highlights
 *    renders them, persisted on the scan record like any moment.
 *  - OVERLAP: a room window overlapping a words candidate dedupes
 *    to ONE moment carrying both signals, the room reason intact.
 *  - GATE OFF: the creator's auto_highlights switch off → the room
 *    is never even read, no room moments.
 *  - NOT THEIR STREAM: a liveStreamId naming another member's
 *    stream reads nothing.
 *  - NO ROOM ROWS: a stream with no chat/tip/viewer signal scans
 *    words + energy only.
 *  - NO STREAM ID: a bdv-live source without liveStreamId never
 *    consults the bridge.
 *  - EXTERNAL HONESTY PIN: twitch/youtube/upload scans NEVER gain
 *    a room-labeled moment — the bridge seam is not consulted and
 *    no moment carries the 'room' signal, even when a room full of
 *    planted signal exists behind it.
 */
import { describe, it, expect, vi, beforeEach, beforeAll, afterAll } from "vitest";
import express from "express";
import type { AddressInfo } from "node:net";

const USER = "user-1";
const OTHER = "user-2";
const STREAM_ID = "33333333-3333-4333-8333-333333333333";
const STREAM_START = new Date("2026-11-10T10:00:00Z");
const STREAM_END = new Date(STREAM_START.getTime() + 3600_000);

const state = vi.hoisted(() => ({
  balance: 5000,
  charges: [] as Array<{ amount: number; key: string }>,
  refunds: [] as Array<{ amount: number; key: string | null; action: string }>,
  chargedKeys: new Set<string>(),
  records: new Map<string, Record<string, unknown>>(),
  jobRows: new Map<string, Record<string, unknown>>(),
  /* the planted room */
  streamRow: null as null | { id: string; user_id: string; started_at: Date; ended_at: Date },
  signals: null as null | {
    durationSec: number;
    chatAtSec: number[];
    tips: Array<{ atSec: number; amountVb: number }>;
    viewerSamples: Array<{ atSec: number; count: number }>;
  },
  gateOn: true,
  bridgeCalls: 0,
  signalsCalls: 0,
  energyImpl: null as null | ((...args: never[]) => Promise<unknown>),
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
  mergeAndRankMoments,
  roomCandidatesForScan,
  type AutoClipperScanRecord,
} from "../../lib/clipper-scan";
import {
  pickHighlightCandidates,
  type AutoHighlightsStore,
  type StreamSignals,
} from "../../lib/auto-highlights";
import type { SemanticHighlight } from "../../lib/semantic-highlights";

/* ── The planted room ────────────────────────────────────────────────────
   A one-hour own broadcast. In its room:
   - a chat spike at 10:00 — 214 messages inside one 30s bucket;
   - a 500 VB tip at 30:00;
   - a 120-viewer peak at 50:00.
   In its words: one detector candidate right on the chat spike
   (the overlap case) and nothing else clip-worthy. */

function plantedSignals(): StreamSignals {
  return {
    durationSec: 3600,
    chatAtSec: Array.from({ length: 214 }, (_, i) => 600 + (i % 25)),
    tips: [{ atSec: 1805, amountVb: 500 }],
    viewerSamples: [{ atSec: 3005, count: 120 }],
  };
}

function fixtureTranscript() {
  const segments: Array<{ start: number; end: number; text: string }> = [];
  for (let t = 0; t < 3600; t += 60) {
    segments.push({
      start: t,
      end: t + 8,
      text:
        t === 600
          ? "the crowd went wild at the spike moment"
          : "wandering around the map again and talking about nothing much at all here",
    });
  }
  const words = segments.flatMap((s) =>
    s.text.split(" ").map((word, i) => ({ word, start: s.start + i * 0.3, end: s.start + i * 0.3 + 0.25 })),
  );
  return { words, segments, durationSec: 3600 };
}

function fixtureDetector(windowText: string): SemanticHighlight[] {
  const out: SemanticHighlight[] = [];
  for (const line of windowText.split("\n")) {
    const m = /^\[(\d+):(\d+)\]/.exec(line);
    if (!m) continue;
    const sec = Number(m[1]) * 60 + Number(m[2]);
    if (line.includes("crowd went wild")) {
      out.push({
        id: `spike-${sec}`,
        startSec: sec,
        endSec: sec + 45,
        title: "The spike, in words",
        reason: "The spoken peak of the stream",
        quote: "the crowd went wild",
        score: 90,
      });
    }
  }
  return out;
}

/** The fake AutoHighlightsStore: only signalsFor is read by the
 *  bridge; the rest of the seam is inert. */
function fakeHighlightsStore(): AutoHighlightsStore {
  return {
    signalsFor: async () => {
      state.signalsCalls += 1;
      return state.signals ?? { durationSec: 3600, chatAtSec: [], tips: [], viewerSamples: [] };
    },
    insertProposal: async () => false,
    listProposals: async () => [],
    getProposal: async () => null,
    updateProposal: async () => {},
    streamVodUrl: async () => null,
  };
}

function installFakeDeps() {
  __setClipperScanDepsForTests({
    fetchAudio: async () => "/fake/media.mp3",
    transcribe: async () => fixtureTranscript(),
    detectWindow: async (...args: never[]) => fixtureDetector(args[0] as unknown as string),
    energyPeaks: async (...args: never[]) =>
      state.energyImpl ? state.energyImpl(...args) : [],
    /* The bridge seam wired through the REAL gate chain, with the
       stream lookup + prefs served from the planted room. */
    roomProposals: async (job) => {
      state.bridgeCalls += 1;
      return roomCandidatesForScan(job, {
        loadStream: async (id) => (state.streamRow && state.streamRow.id === id ? state.streamRow : null),
        store: fakeHighlightsStore(),
        prefsFor: async () => ({ auto_highlights_enabled: state.gateOn }),
      });
    },
    charge: async (_userId: string, amount: number, key: string) => {
      if (state.chargedKeys.has(key)) return state.balance;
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
  state.streamRow = { id: STREAM_ID, user_id: USER, started_at: STREAM_START, ended_at: STREAM_END };
  state.signals = plantedSignals();
  state.gateOn = true;
  state.bridgeCalls = 0;
  state.signalsCalls = 0;
  state.energyImpl = null;
  __resetAutoClipperScansForTests();
  installFakeDeps();
});

async function postScan(body: unknown) {
  const res = await fetch(`${base}/api/auto-clipper/scans`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });
  return { status: res.status, body: (await res.json()) as Record<string, never> };
}

async function getScan(id: string) {
  const res = await fetch(`${base}/api/auto-clipper/scans/${id}`);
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

type Moment = {
  id: string;
  startSec: number;
  endSec: number;
  title: string;
  reason: string;
  quote: string | null;
  score: number | null;
  signals: string[];
  label: string | null;
};

const ownLiveSource = {
  kind: "bdv-live",
  sourceUrl: "supabase://generated-clips/vod.mp4",
  storageRef: "supabase://generated-clips/vod.mp4",
  title: "My Friday broadcast",
  creatorName: null,
  durationSec: 3600,
  liveStreamId: STREAM_ID,
};

/* ── The bridge, end to end ────────────────────────────────────────────── */

describe("own Bow Down broadcast — the room surfaces in the scan", () => {
  it("room proposals land in the moments with Auto-Highlights' own windows + number-rendered reasons", async () => {
    const { status, body } = await postScan({ source: ownLiveSource });
    expect(status).toBe(202);
    const scanId = body["scanId"] as unknown as string;
    const done = await waitForTerminal(scanId);
    expect(done["status"]).toBe("ready");
    expect(state.bridgeCalls).toBe(1);
    expect(state.signalsCalls).toBe(1);

    const moments = done["moments"] as unknown as Moment[];
    // What Auto-Highlights itself renders from the planted numbers:
    const expected = pickHighlightCandidates(plantedSignals());
    expect(expected).toHaveLength(3);
    const tip = expected.find((c) => c.signals.tipVb === 500)!;
    const viewers = expected.find((c) => c.signals.viewerPeak === 120)!;

    const tipMoment = moments.find((m) => m.title === tip.title);
    expect(tipMoment).toBeDefined();
    expect(tipMoment!.startSec).toBe(tip.startSec);
    expect(tipMoment!.endSec).toBe(tip.endSec);
    expect(tipMoment!.reason).toBe(tip.reason);
    expect(tipMoment!.reason).toContain("500 VB tip");
    expect(tipMoment!.signals).toEqual(["room"]);
    expect(tipMoment!.quote).toBeNull();
    // The room's weighted signal score is NOT a model score.
    expect(tipMoment!.score).toBeNull();
    expect(tipMoment!.label).toBeNull();

    const viewerMoment = moments.find((m) => m.title === viewers.title);
    expect(viewerMoment).toBeDefined();
    expect(viewerMoment!.reason).toBe(viewers.reason);
    expect(viewerMoment!.reason).toContain("120 viewers watching");
    expect(viewerMoment!.signals).toEqual(["room"]);

    // The persisted record carries the same merged list — reads and
    // Quick Find see one list, room moments included.
    const record = state.records.get(scanId) as unknown as { moments: Moment[] };
    expect(record.moments).toEqual(moments);
    expect(state.refunds).toHaveLength(0);
  });

  it("a room window overlapping a words candidate dedupes to one moment carrying both signals", async () => {
    const { body } = await postScan({ source: ownLiveSource });
    const done = await waitForTerminal(body["scanId"] as unknown as string);
    const moments = done["moments"] as unknown as Moment[];

    const chat = pickHighlightCandidates(plantedSignals()).find((c) => c.signals.chatPeak === 214)!;
    expect(chat.reason).toContain("chat spike (214 messages in 30s)");

    // Exactly one moment covers the spike window — not a words one
    // AND a room one side by side.
    const covering = moments.filter((m) => m.startSec < chat.endSec && m.endSec > chat.startSec);
    expect(covering).toHaveLength(1);
    const merged = covering[0]!;
    expect(merged.signals).toContain("words");
    expect(merged.signals).toContain("room");
    // The words moment survives (its quote + model score intact) and
    // the room's number-rendered reason rides along verbatim.
    expect(merged.title).toBe("The spike, in words");
    expect(merged.quote).toBe("the crowd went wild");
    expect(merged.score).toBe(90);
    expect(merged.reason).toContain(chat.reason);
    // 1 merged + tip + viewers: three moments total, no duplicates.
    expect(moments).toHaveLength(3);
  });
});

/* ── The gates ─────────────────────────────────────────────────────────── */

describe("the bridge fires only where the room truly exists", () => {
  it("gate OFF → no room proposals, and the room is never even read", async () => {
    state.gateOn = false;
    const { body } = await postScan({ source: ownLiveSource });
    const done = await waitForTerminal(body["scanId"] as unknown as string);
    expect(done["status"]).toBe("ready"); // the words moment still lands
    const moments = done["moments"] as unknown as Moment[];
    expect(moments).toHaveLength(1);
    expect(moments[0]!.signals).toEqual(["words"]);
    expect(state.signalsCalls).toBe(0);
  });

  it("a liveStreamId naming ANOTHER member's stream reads nothing", async () => {
    state.streamRow = { id: STREAM_ID, user_id: OTHER, started_at: STREAM_START, ended_at: STREAM_END };
    const { body } = await postScan({ source: ownLiveSource });
    const done = await waitForTerminal(body["scanId"] as unknown as string);
    const moments = done["moments"] as unknown as Moment[];
    expect(moments.every((m) => !m.signals.includes("room"))).toBe(true);
    expect(state.signalsCalls).toBe(0);
  });

  it("a stream with no chat/tip/viewer rows scans words + energy only", async () => {
    state.signals = { durationSec: 3600, chatAtSec: [], tips: [], viewerSamples: [] };
    state.energyImpl = async () => [
      { startSec: 2000, endSec: 2030, peakSec: 2015, peakLufs: -7 },
    ];
    const { body } = await postScan({ source: ownLiveSource });
    const done = await waitForTerminal(body["scanId"] as unknown as string);
    const moments = done["moments"] as unknown as Moment[];
    expect(moments.every((m) => !m.signals.includes("room"))).toBe(true);
    const loud = moments.find((m) => m.label === "loud peak");
    expect(loud).toBeDefined();
    expect(loud!.signals).toEqual(["energy"]);
  });

  it("a bdv-live source without liveStreamId never consults the bridge", async () => {
    const { liveStreamId: _omit, ...noId } = ownLiveSource;
    const { body } = await postScan({ source: noId });
    const done = await waitForTerminal(body["scanId"] as unknown as string);
    expect(state.bridgeCalls).toBe(0);
    const moments = done["moments"] as unknown as Moment[];
    expect(moments.every((m) => !m.signals.includes("room"))).toBe(true);
  });
});

/* ── The honesty pin: external sources ─────────────────────────────────── */

describe("external sources NEVER gain a room label", () => {
  it("twitch: the bridge is not consulted and no moment carries 'room'", async () => {
    const { body } = await postScan({
      source: {
        kind: "twitch",
        sourceUrl: "https://www.twitch.tv/videos/123456",
        title: "Friday ranked grind",
        creatorName: "someoneelse",
        durationSec: 3600,
        // Even a planted stream id on an external kind buys nothing.
        liveStreamId: STREAM_ID,
      },
    });
    const done = await waitForTerminal(body["scanId"] as unknown as string);
    expect(done["status"]).toBe("ready");
    expect(state.bridgeCalls).toBe(0);
    expect(state.signalsCalls).toBe(0);
    const moments = done["moments"] as unknown as Moment[];
    expect(moments.length).toBeGreaterThan(0);
    for (const m of moments) {
      expect(m.signals.every((s) => s === "words" || s === "energy")).toBe(true);
      expect(m.reason).not.toContain("chat spike");
      expect(m.reason).not.toContain("House pick");
    }
  });

  it("youtube + upload: same pin at the gate chain itself", async () => {
    for (const kind of ["youtube", "upload"] as const) {
      const out = await roomCandidatesForScan(
        {
          userId: USER,
          source: {
            kind,
            sourceUrl: "https://example.com/v.mp4",
            title: "External",
            creatorName: null,
            durationSec: 3600,
            liveStreamId: STREAM_ID,
          },
        },
        {
          loadStream: async () => state.streamRow,
          store: fakeHighlightsStore(),
          prefsFor: async () => ({ auto_highlights_enabled: true }),
        },
      );
      expect(out).toEqual([]);
    }
    expect(state.signalsCalls).toBe(0);
  });
});

/* ── Merge unit pins ───────────────────────────────────────────────────── */

describe("mergeAndRankMoments with room candidates (pure)", () => {
  it("a standalone room candidate keeps title + reason verbatim, quote/score/label null", () => {
    const [cand] = pickHighlightCandidates(plantedSignals()).filter((c) => c.signals.tipVb === 500);
    const merged = mergeAndRankMoments([], [], {}, [cand!]);
    expect(merged).toHaveLength(1);
    expect(merged[0]).toMatchObject({
      title: cand!.title,
      reason: cand!.reason,
      quote: null,
      score: null,
      label: null,
      signals: ["room"],
      startSec: cand!.startSec,
      endSec: cand!.endSec,
    });
  });

  it("the default (no room candidates) is exactly the old words+energy merge", () => {
    const merged = mergeAndRankMoments(
      [{ id: "w1", startSec: 100, endSec: 130, title: "Big play", reason: "r", quote: "q", score: 70 }],
      [{ startSec: 95, endSec: 125, peakSec: 110, peakLufs: -7 }],
      {},
    );
    expect(merged).toHaveLength(1);
    expect(merged[0]!.signals).toEqual(["words", "energy"]);
  });
});
