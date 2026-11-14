/**
 * Auto-Clipper Quick Find (step 3) — banked pins, fakes only.
 *
 * No live providers, no live downloads, no real ledger: the scan's
 * seams are injected fakes exactly as in the step-2 scan suite, and
 * the find rides the SAME fakes — the detector seam is the only
 * model the find ever calls.
 *
 * Pins:
 *  - §9(c) DESCRIBED MOMENT: a persisted fixture transcript with a
 *    distinctive topic spoken ONCE — "the part where he explains
 *    the oven", the oven passage at 20:30 — find returns that
 *    window within a few seconds of truth.
 *  - ABSENT TOPIC: a description whose topic is not in the words
 *    → 200, matches: [], notFound: true. Never invented windows.
 *  - HALLUCINATION GUARD: a detector candidate whose quote is not
 *    in the transcript is discarded by confirmation → notFound.
 *  - FREE: repeated finds never charge and never refund — the
 *    credits fake's counts do not move across re-asks.
 *  - STATE GATES: find on a running scan → 409; on a failed scan →
 *    409 with the failed state; on an 'empty' scan → 200 notFound.
 *  - OWNER SCOPE: another member's scan → 404, same as the reads.
 *  - NO MUTATION: the scan's stored moments are byte-identical
 *    after finds — find results are a separate list.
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
  records: new Map<string, Record<string, unknown>>(),
  jobRows: new Map<string, Record<string, unknown>>(),
  transcribeImpl: null as null | ((...args: never[]) => Promise<unknown>),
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
  confirmFindCandidate,
  type AutoClipperScanRecord,
  type AutoClipperTranscript,
} from "../../lib/clipper-scan";
import type { SemanticHighlight } from "../../lib/semantic-highlights";

/* ── The fixture stream ──────────────────────────────────────────────────
   30 minutes of word-timed segments. A champions moment at 10:00
   (600s) makes the scan itself 'ready'. The OVEN passage — the
   §9 described-only moment — is spoken ONCE at 20:30 (1230s). */

const CHAMP_SEC = 600;
const OVEN_SEC = 1230;
const FIXTURE_DURATION_SEC = 1800;
const OVEN_QUOTE = "you preheat the oven to four hundred degrees";

interface FixtureSegment { start: number; end: number; text: string }

function buildFixtureSegments(): FixtureSegment[] {
  const segments: FixtureSegment[] = [];
  for (let t = 0; t < FIXTURE_DURATION_SEC; t += 15) {
    if (t === CHAMP_SEC) {
      segments.push({
        start: t, end: t + 8,
        text: "WE ARE THE CHAMPIONS OF THE ARENA WE DID IT WE ACTUALLY DID IT",
      });
    } else if (t === OVEN_SEC) {
      segments.push({
        start: t, end: t + 10,
        text: `alright so ${OVEN_QUOTE} and slide the tray in on the middle rack`,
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

function fixtureTranscript(): AutoClipperTranscript {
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

function quietTranscript(): AutoClipperTranscript {
  const segments: FixtureSegment[] = [];
  for (let t = 0; t < FIXTURE_DURATION_SEC; t += 30) {
    segments.push({ start: t, end: t + 4, text: "mm hmm quiet now barely a whisper in here" });
  }
  return { words: [], segments, durationSec: FIXTURE_DURATION_SEC };
}

/** The fake text model, both jobs:
 *  - SCAN scoring (no direction text): the champions line is the
 *    one candidate, so the fixture scan lands 'ready'.
 *  - FIND (direction text present): behaves like the real
 *    detector's contract — it reads the window's lines and answers
 *    from them. "oven" finds the oven line's marker; "secret
 *    sauce" triggers a HALLUCINATED candidate (a quote that was
 *    never said) so the confirmation pin can bite; anything else
 *    honestly finds nothing. */
function fixtureDetector(
  windowText: string,
  opts: { direction: { vibe?: string; text?: string } },
): SemanticHighlight[] {
  const direction = opts.direction.text?.toLowerCase() ?? "";
  const out: SemanticHighlight[] = [];
  if (!direction) {
    for (const line of windowText.split("\n")) {
      const m = /^\[(\d+):(\d+)\]/.exec(line);
      if (!m || !line.includes("CHAMPIONS")) continue;
      const sec = Number(m[1]) * 60 + Number(m[2]);
      out.push({
        id: `champ-${sec}`, startSec: sec, endSec: sec + 30,
        title: "Arena champions", reason: "The win lands and the room erupts",
        quote: "WE ARE THE CHAMPIONS OF THE ARENA", score: 96,
      });
    }
    return out;
  }
  if (direction.includes("secret sauce")) {
    // A confident lie: plausible window, a quote nobody said.
    return [{
      id: "hallucinated", startSec: 300, endSec: 330,
      title: "The secret sauce reveal", reason: "He shares the recipe",
      quote: "the secret sauce is anchovy paste", score: 99,
    }];
  }
  if (direction.includes("oven")) {
    for (const line of windowText.split("\n")) {
      const m = /^\[(\d+):(\d+)\]/.exec(line);
      if (!m || !line.toLowerCase().includes("oven")) continue;
      const sec = Number(m[1]) * 60 + Number(m[2]);
      out.push({
        id: `oven-${sec}`, startSec: sec, endSec: sec + 30,
        title: "Preheating the oven", reason: "He explains the oven setup step by step",
        quote: OVEN_QUOTE, score: 91,
      });
    }
  }
  return out;
}

function installFakeDeps() {
  __setClipperScanDepsForTests({
    fetchAudio: async (...args: never[]) =>
      state.fetchImpl ? state.fetchImpl(...args) : "/fake/media.mp3",
    transcribe: async (...args: never[]) =>
      state.transcribeImpl ? state.transcribeImpl(...args) : fixtureTranscript(),
    detectWindow: async (windowText: string, opts: { direction: { vibe?: string; text?: string } }) =>
      fixtureDetector(windowText, opts),
    energyPeaks: async () => [],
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
  state.transcribeImpl = null;
  state.fetchImpl = null;
  __resetAutoClipperScansForTests();
  installFakeDeps();
});

const twitchSource = {
  kind: "twitch",
  sourceUrl: "https://www.twitch.tv/videos/123456",
  title: "Friday ranked grind",
  creatorName: "thycheatcode",
  durationSec: FIXTURE_DURATION_SEC,
};

async function postScan(body: unknown) {
  const res = await fetch(`${base}/api/auto-clipper/scans`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });
  return { status: res.status, body: (await res.json()) as Record<string, never> };
}

async function getScan(id: string, headers: Record<string, string> = {}) {
  const res = await fetch(`${base}/api/auto-clipper/scans/${id}`, { headers });
  return { status: res.status, body: (await res.json()) as Record<string, never> };
}

async function postFind(id: string, body: unknown, headers: Record<string, string> = {}) {
  const res = await fetch(`${base}/api/auto-clipper/scans/${id}/find`, {
    method: "POST",
    headers: { "content-type": "application/json", ...headers },
    body: JSON.stringify(body),
  });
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

/** Submit the fixture scan and wait for it to land 'ready'. */
async function readyScanId(): Promise<string> {
  const { status, body } = await postScan({ source: twitchSource });
  expect(status).toBe(202);
  const scanId = body["scanId"] as unknown as string;
  const done = await waitForTerminal(scanId);
  expect(done["status"]).toBe("ready");
  return scanId;
}

/* ── §9(c): the described moment ───────────────────────────────────────── */

describe("POST /api/auto-clipper/scans/:id/find — the oven pin", () => {
  it("finds the oven passage within a few seconds of its true window", async () => {
    const scanId = await readyScanId();
    const { status, body } = await postFind(scanId, {
      description: "the part where he explains the oven",
    });
    expect(status).toBe(200);
    expect(body["notFound"]).toBe(false);
    const matches = body["matches"] as unknown as Array<Record<string, unknown>>;
    expect(matches).toHaveLength(1);
    const match = matches[0]!;
    expect(Math.abs((match["startSec"] as number) - OVEN_SEC)).toBeLessThanOrEqual(5);
    expect(match["title"]).toBe("Preheating the oven");
    expect(match["quote"]).toBe(OVEN_QUOTE);
    expect(match["score"]).toBe(91);
    expect(match["signals"]).toEqual(["words"]);
  });

  it("an absent topic answers notFound with zero matches — no invented windows", async () => {
    const scanId = await readyScanId();
    const { status, body } = await postFind(scanId, {
      description: "the part where he explains the mortgage rates",
    });
    expect(status).toBe(200);
    expect(body["notFound"]).toBe(true);
    expect(body["matches"]).toEqual([]);
  });

  it("a hallucinated candidate is discarded by transcript confirmation", async () => {
    const scanId = await readyScanId();
    const { status, body } = await postFind(scanId, {
      description: "the part with the secret sauce",
    });
    expect(status).toBe(200);
    expect(body["notFound"]).toBe(true);
    expect(body["matches"]).toEqual([]);
  });
});

/* ── Free, repeatable, non-mutating ────────────────────────────────────── */

describe("quick find is free and leaves the scan untouched", () => {
  it("repeated finds never charge, never refund, never re-price", async () => {
    const scanId = await readyScanId();
    expect(state.charges).toHaveLength(1); // the scan itself, once
    expect(state.balance).toBe(5000 - 300);

    for (let i = 0; i < 3; i++) {
      const found = await postFind(scanId, { description: "the part where he explains the oven" });
      expect(found.status).toBe(200);
      const missed = await postFind(scanId, { description: "the part where he explains the mortgage rates" });
      expect(missed.status).toBe(200);
    }
    expect(state.charges).toHaveLength(1);
    expect(state.refunds).toHaveLength(0);
    expect(state.balance).toBe(5000 - 300);
  });

  it("find results do not mutate the scan's stored moments", async () => {
    const scanId = await readyScanId();
    const before = await getScan(scanId);
    const storedBefore = JSON.stringify(
      (state.records.get(scanId) as { moments?: unknown }).moments,
    );
    await postFind(scanId, { description: "the part where he explains the oven" });
    const after = await getScan(scanId);
    expect(JSON.stringify(after.body["moments"])).toBe(JSON.stringify(before.body["moments"]));
    expect(JSON.stringify((state.records.get(scanId) as { moments?: unknown }).moments)).toBe(storedBefore);
    // The scan's own moments never gained the oven match.
    const moments = after.body["moments"] as unknown as Array<Record<string, unknown>>;
    expect(moments.some((m) => m["title"] === "Preheating the oven")).toBe(false);
  });
});

/* ── State gates ───────────────────────────────────────────────────────── */

describe("find state gates", () => {
  it("a still-running scan answers 409 with honest copy", async () => {
    state.fetchImpl = async () => new Promise<string>(() => {}); // the fetch hangs
    const { body } = await postScan({ source: twitchSource });
    const scanId = body["scanId"] as unknown as string;
    const { status, body: findBody } = await postFind(scanId, {
      description: "the part where he explains the oven",
    });
    expect(status).toBe(409);
    expect(findBody["status"]).toBe("running");
    expect(String(findBody["error"])).toContain("still running");
  });

  it("a failed scan answers 409 with the failed state, not a search", async () => {
    state.transcribeImpl = async () => {
      throw new Error("Scribe exploded");
    };
    const { body } = await postScan({ source: twitchSource });
    const scanId = body["scanId"] as unknown as string;
    const done = await waitForTerminal(scanId);
    expect(done["status"]).toBe("failed");
    const { status, body: findBody } = await postFind(scanId, {
      description: "the part where he explains the oven",
    });
    expect(status).toBe(409);
    expect(findBody["status"]).toBe("failed");
  });

  it("an 'empty' scan can be searched and honestly answers notFound", async () => {
    state.transcribeImpl = async () => quietTranscript();
    const { body } = await postScan({ source: twitchSource });
    const scanId = body["scanId"] as unknown as string;
    const done = await waitForTerminal(scanId);
    expect(done["status"]).toBe("empty");
    const { status, body: findBody } = await postFind(scanId, {
      description: "the part where he explains the oven",
    });
    expect(status).toBe(200);
    expect(findBody["notFound"]).toBe(true);
    expect(findBody["matches"]).toEqual([]);
  });
});

/* ── Validation + ownership ────────────────────────────────────────────── */

describe("find validation and owner scoping", () => {
  it("404s an unknown scan and another member's scan", async () => {
    const scanId = await readyScanId();
    expect((await postFind("no-such-scan", { description: "the oven part" })).status).toBe(404);
    expect(
      (await postFind(scanId, { description: "the oven part" }, { "x-test-user": "someone-else" })).status,
    ).toBe(404);
    expect((await postFind(scanId, { description: "the oven part" })).status).toBe(200);
  });

  it("rejects an empty, blank, missing, or over-long description with 400 — and charges nothing", async () => {
    const scanId = await readyScanId();
    expect((await postFind(scanId, { description: "" })).status).toBe(400);
    expect((await postFind(scanId, { description: "   " })).status).toBe(400);
    expect((await postFind(scanId, {})).status).toBe(400);
    expect((await postFind(scanId, { description: "oven ".repeat(120) })).status).toBe(400);
    expect(state.charges).toHaveLength(1); // only the scan's own charge
    expect(state.refunds).toHaveLength(0);
  });
});

/* ── Confirmation (pure) ───────────────────────────────────────────────── */

describe("confirmFindCandidate", () => {
  const transcript = fixtureTranscript();

  it("confirms a candidate whose quote was spoken in its window", () => {
    expect(
      confirmFindCandidate(
        { startSec: OVEN_SEC, endSec: OVEN_SEC + 30, quote: OVEN_QUOTE },
        transcript,
      ),
    ).toBe(true);
  });

  it("discards a candidate whose quote was never said", () => {
    expect(
      confirmFindCandidate(
        { startSec: 300, endSec: 330, quote: "the secret sauce is anchovy paste" },
        transcript,
      ),
    ).toBe(false);
  });

  it("discards a real quote claimed at the wrong window", () => {
    expect(
      confirmFindCandidate(
        { startSec: 60, endSec: 90, quote: OVEN_QUOTE },
        transcript,
      ),
    ).toBe(false);
  });

  it("a quoteless candidate needs words actually spoken in its window", () => {
    expect(
      confirmFindCandidate({ startSec: 300, endSec: 330, quote: "" }, transcript),
    ).toBe(true);
    expect(
      confirmFindCandidate({ startSec: 99999, endSec: 100029, quote: "" }, transcript),
    ).toBe(false);
  });
});
