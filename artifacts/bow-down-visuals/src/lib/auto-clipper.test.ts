import { describe, expect, it, vi } from "vitest";
import {
  CLIPPER_SCAN_STAGES,
  autoClipperScanPriceVb,
  broadcastToSource,
  buildCutBody,
  clampClipperTrim,
  clipCreditDisplay,
  clipperCreditLine,
  findClipperMoments,
  finishedClipCreditFields,
  getClipperCutJob,
  isEnergyOnlyMoment,
  listClipperBroadcasts,
  parseClipperScan,
  parseLibraryClips,
  parseReframeResult,
  parseSourceCredit,
  postClipToShorts,
  reframeClipperClip,
  resolveClipperSource,
  shortsCopyPrefill,
  startClipExport,
  startClipperCuts,
  submitClipperScan,
  type ClipperFetch,
  type ClipperMoment,
  type FinishedClip,
} from "./auto-clipper";

/* ─── Auto-Clipper client (step 4) — API mocked ───────────────────────
   The whole client is driven through a scripted fetch: no live
   server, no live provider. The pins are the step-4 deliverables:
   the per-hour price shape (1h → 300, 3h → 600) quoted BEFORE
   submit with the same helper the server charges from; resolve →
   found source with nothing charged; the real stage names; ready
   moments rendering quote vs 'Loud peak' honestly (score null →
   no score, never invented); the empty scan's refund state; Quick
   Find's not-found and its 409 copy on a still-running scan; and
   the cut rail's per-clip price + batching. */

function jsonRes(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

interface Call {
  url: string;
  method: string;
  body: any;
  overrideCost?: number;
  overrideFeature?: string;
}

function mockFetch(handler: (call: Call) => Response | Promise<Response>) {
  const calls: Call[] = [];
  const fetchFn: ClipperFetch = vi.fn(async (input: any, init: any = {}) => {
    const call: Call = {
      url: String(input),
      method: String(init.method ?? "GET"),
      body: typeof init.body === "string" ? JSON.parse(init.body) : init.body,
      overrideCost: init.overrideCost,
      overrideFeature: init.overrideFeature,
    };
    calls.push(call);
    return handler(call);
  }) as unknown as ClipperFetch;
  return { fetchFn, calls };
}

const WORDS_MOMENT: ClipperMoment = {
  id: "m1",
  startSec: 600,
  endSec: 630,
  title: "The oven story",
  reason: "A distinctive topic, told once, with a laugh after it.",
  quote: "and that's when the oven caught fire",
  score: 87,
  signals: ["words"],
  label: null,
};
const ENERGY_MOMENT: ClipperMoment = {
  id: "m2",
  startSec: 1200,
  endSec: 1215,
  title: "Loud peak",
  reason: "The audio peaks at -8 LUFS here — the loudest stretch around it.",
  quote: null,
  score: null,
  signals: ["energy"],
  label: "loud peak",
};

function scanView(overrides: Record<string, unknown> = {}) {
  return {
    id: "scan-1",
    status: "ready",
    stage: "done",
    progress: { minutesTranscribed: 60, windowsScored: 6, windowsTotal: 6 },
    source: { kind: "twitch", sourceUrl: "https://www.twitch.tv/videos/123", title: "Big stream", creatorName: "CreatorOne", durationSec: 3600 },
    credit: { creatorName: "CreatorOne", sourceUrl: "https://www.twitch.tv/videos/123" },
    moments: [WORDS_MOMENT, ENERGY_MOMENT],
    priceVb: 300,
    creditsRefunded: false,
    error: null,
    ...overrides,
  };
}

describe("the scan price shape — the same helper the server charges from", () => {
  it("1 hour → 300, 3 hours → 600, every started hour counts", () => {
    expect(autoClipperScanPriceVb(3600)).toBe(300);
    expect(autoClipperScanPriceVb(3 * 3600)).toBe(600);
    expect(autoClipperScanPriceVb(3601)).toBe(450);
    expect(autoClipperScanPriceVb(90 * 60)).toBe(450);
    expect(autoClipperScanPriceVb(120)).toBe(300);
  });

  it("submit quotes the per-hour price as the confirmation override", async () => {
    const { fetchFn, calls } = mockFetch(() =>
      jsonRes({ scanId: "scan-9", status: "running", stage: "fetching-audio", priceVb: 600, creditsCharged: 600, creditsRemaining: 400 }, 202),
    );
    const result = await submitClipperScan(fetchFn, {
      kind: "youtube",
      sourceUrl: "https://www.youtube.com/watch?v=abc",
      title: "Long video",
      creatorName: "Chan",
      durationSec: 3 * 3600,
      thumbnailUrl: null,
    });
    expect(result?.scanId).toBe("scan-9");
    expect(result?.priceVb).toBe(600);
    expect(calls[0]?.url).toBe("/api/auto-clipper/scans");
    expect(calls[0]?.overrideCost).toBe(600);
    expect(calls[0]?.body.source.durationSec).toBe(3 * 3600);
  });

  it("a broadcast submit carries the stream's own id for the room bridge (step 8)", async () => {
    const { fetchFn, calls } = mockFetch(() =>
      jsonRes({ scanId: "scan-10", status: "running", stage: "fetching-audio", priceVb: 300, creditsCharged: 300, creditsRemaining: 700 }, 202),
    );
    await submitClipperScan(fetchFn, {
      kind: "bdv-live",
      sourceUrl: "supabase://generated-clips/vod.mp4",
      storageRef: "supabase://generated-clips/vod.mp4",
      liveStreamId: "s1",
      title: "Saved one",
      creatorName: null,
      durationSec: 3600,
      thumbnailUrl: null,
    });
    expect(calls[0]?.body.source.liveStreamId).toBe("s1");
    expect(calls[0]?.body.source.kind).toBe("bdv-live");
  });

  it("a declined confirmation submits nothing and returns null", async () => {
    const fetchFn: ClipperFetch = async () => null;
    const result = await submitClipperScan(fetchFn, {
      kind: "twitch", sourceUrl: "https://www.twitch.tv/videos/1", title: "S",
      creatorName: null, durationSec: 3600, thumbnailUrl: null,
    });
    expect(result).toBeNull();
  });
});

describe("resolve → the found source, before any charge", () => {
  it("parses the step-1 source shape (title, creator, length, thumbnail)", async () => {
    const { fetchFn, calls } = mockFetch(() =>
      jsonRes({
        source: {
          kind: "twitch",
          sourceUrl: "https://www.twitch.tv/videos/123",
          title: "Big stream",
          creatorName: "CreatorOne",
          durationSec: 7200,
          thumbnailUrl: "https://img.example/thumb.jpg",
        },
      }),
    );
    const source = await resolveClipperSource(fetchFn, "twitch", "CreatorOne");
    expect(source.title).toBe("Big stream");
    expect(source.creatorName).toBe("CreatorOne");
    expect(source.durationSec).toBe(7200);
    expect(source.thumbnailUrl).toBe("https://img.example/thumb.jpg");
    expect(calls[0]?.body).toEqual({ kind: "twitch", query: "CreatorOne" });
    expect(calls[0]?.overrideCost).toBeUndefined();
  });

  it("an honest resolver error surfaces its message (a wrong find costs nothing)", async () => {
    const { fetchFn } = mockFetch(() => jsonRes({ error: "NOT_FOUND", message: "No VOD found for that creator." }, 404));
    await expect(resolveClipperSource(fetchFn, "twitch", "nobody")).rejects.toThrow("No VOD found for that creator.");
  });
});

describe("scan views — stages, moments, honest outcomes", () => {
  it("the stage list is the preview's real stage names, in order", () => {
    expect(CLIPPER_SCAN_STAGES.map((s) => s.label)).toEqual([
      "Fetching the audio",
      "Transcribing",
      "Listening for the loud moments",
      "Scoring the moments",
      "Ready",
    ]);
    expect(CLIPPER_SCAN_STAGES.map((s) => s.key)).toEqual([
      "fetching-audio", "transcribing", "energy", "scoring", "done",
    ]);
  });

  it("a words moment keeps its quote + score; an energy moment has neither, labeled as a loud peak", () => {
    const scan = parseClipperScan(scanView());
    expect(scan?.moments).toHaveLength(2);
    const [words, energy] = scan!.moments;
    expect(words?.quote).toBe("and that's when the oven caught fire");
    expect(words?.score).toBe(87);
    expect(isEnergyOnlyMoment(words!)).toBe(false);
    expect(energy?.quote).toBeNull();
    expect(energy?.score).toBeNull();
    expect(energy?.label).toBe("loud peak");
    expect(energy?.title).toBe("Loud peak");
    expect(isEnergyOnlyMoment(energy!)).toBe(true);
  });

  it("an empty scan parses with its refund state — the Bucs-back outcome", () => {
    const scan = parseClipperScan(scanView({ status: "empty", moments: [], creditsRefunded: true }));
    expect(scan?.status).toBe("empty");
    expect(scan?.creditsRefunded).toBe(true);
    expect(scan?.moments).toEqual([]);
  });

  it("a failed scan keeps the API's plain error + refund state", () => {
    const scan = parseClipperScan(scanView({ status: "failed", moments: [], error: "The downloader produced no audio.", creditsRefunded: true }));
    expect(scan?.status).toBe("failed");
    expect(scan?.error).toBe("The downloader produced no audio.");
    expect(scan?.creditsRefunded).toBe(true);
  });

  it("a room moment (own broadcast) keeps its 'room' signal + verbatim reason, no quote, no score", () => {
    const roomMoment: ClipperMoment = {
      id: "m3",
      startSec: 1793,
      endSec: 1838,
      title: "Big tip moment — 30:00",
      reason: "House pick from a 500 VB tip",
      quote: null,
      score: null,
      signals: ["room"],
      label: null,
    };
    const scan = parseClipperScan(scanView({ moments: [roomMoment] }));
    expect(scan?.moments).toHaveLength(1);
    expect(scan?.moments[0]?.signals).toEqual(["room"]);
    expect(scan?.moments[0]?.reason).toBe("House pick from a 500 VB tip");
    expect(scan?.moments[0]?.quote).toBeNull();
    expect(isEnergyOnlyMoment(scan!.moments[0]!)).toBe(false);
  });

  it("malformed moments drop instead of rendering invented values", () => {
    const scan = parseClipperScan(scanView({ moments: [{ id: "x" }, null, WORDS_MOMENT] }));
    expect(scan?.moments.map((m) => m.id)).toEqual(["m1"]);
  });
});

describe("Quick Find — free re-asks over the same scan", () => {
  it("confirmed matches come back in the moment shape", async () => {
    const { fetchFn, calls } = mockFetch(() => jsonRes({ matches: [WORDS_MOMENT], notFound: false }));
    const result = await findClipperMoments(fetchFn, "scan-1", "the part where he explains the oven");
    expect(result.notFound).toBe(false);
    expect(result.matches[0]?.quote).toBe("and that's when the oven caught fire");
    expect(calls[0]?.url).toBe("/api/auto-clipper/scans/scan-1/find");
    expect(calls[0]?.overrideCost).toBeUndefined();
  });

  it("zero confirmed matches is the honest not-found state", async () => {
    const { fetchFn } = mockFetch(() => jsonRes({ matches: [], notFound: true }));
    const result = await findClipperMoments(fetchFn, "scan-1", "the wedding scene");
    expect(result).toEqual({ matches: [], notFound: true });
  });

  it("a still-running scan surfaces the API's 409 copy verbatim", async () => {
    const { fetchFn } = mockFetch(() =>
      jsonRes({ error: "This scan is still running — you can search it as soon as it finishes.", status: "running", stage: "scoring" }, 409),
    );
    await expect(findClipperMoments(fetchFn, "scan-1", "anything")).rejects.toThrow(
      "This scan is still running — you can search it as soon as it finishes.",
    );
  });
});

describe("own broadcasts — saved recordings only", () => {
  it("parses /mine: has_vod gates picking, length comes from the stream's own stamps", async () => {
    const { fetchFn } = mockFetch(() =>
      jsonRes({
        streams: [
          { id: "s1", title: "Saved one", status: "ended", has_vod: true, started_at: "2026-11-10T10:00:00.000Z", ended_at: "2026-11-10T12:00:00.000Z", created_at: "2026-11-10T09:00:00.000Z" },
          { id: "s2", title: "Unsaved one", status: "ended", has_vod: false, started_at: "2026-11-09T10:00:00.000Z", ended_at: "2026-11-09T11:00:00.000Z", created_at: "2026-11-09T09:00:00.000Z" },
        ],
      }),
    );
    const list = await listClipperBroadcasts(fetchFn);
    expect(list[0]).toMatchObject({ id: "s1", hasVod: true, durationSec: 7200 });
    expect(list[1]).toMatchObject({ id: "s2", hasVod: false });
  });

  it("a saved broadcast becomes a bdv-live source through its vod_url; an unsaved one refuses plainly", async () => {
    const { fetchFn } = mockFetch((call) =>
      call.url === "/api/live-streams/s1"
        ? jsonRes({ stream: { vod_url: "supabase://generated-clips/vod.mp4", title: "Saved one" } })
        : jsonRes({ stream: { vod_url: null, title: "Unsaved one" } }),
    );
    const source = await broadcastToSource(fetchFn, {
      id: "s1", title: "Saved one", status: "ended", hasVod: true, startedAt: null, endedAt: null, durationSec: 7200,
    });
    expect(source).toMatchObject({ kind: "bdv-live", storageRef: "supabase://generated-clips/vod.mp4", durationSec: 7200, liveStreamId: "s1" });
    await expect(
      broadcastToSource(fetchFn, { id: "s2", title: "Unsaved one", status: "ended", hasVod: false, startedAt: null, endedAt: null, durationSec: 3600 }),
    ).rejects.toThrow("No recording was saved for this stream");
  });
});

describe("cut + reframe — the existing rails at their own prices", () => {
  const seven = Array.from({ length: 7 }, (_, i) => ({
    startSec: i * 100,
    endSec: i * 100 + 30,
    title: `Clip ${i}`,
  }));

  it("cuts batch at the rail's 5-per-job cap, 200 VB per clip in each confirm", async () => {
    let n = 0;
    const { fetchFn, calls } = mockFetch(() => jsonRes({ jobId: `job-${++n}`, status: "queued", clipCount: 5, creditsCharged: 1000, creditsRemaining: 0 }, 202));
    const jobIds = await startClipperCuts(fetchFn, "r2://key/video.mp4", seven);
    expect(jobIds).toEqual(["job-1", "job-2"]);
    expect(calls.map((c) => c.overrideCost)).toEqual([1000, 400]);
    expect(calls[0]?.body.clips).toHaveLength(5);
    expect(calls[1]?.body.clips).toHaveLength(2);
    expect(calls[0]?.body.videoRef).toBe("r2://key/video.mp4");
  });

  it("a cut job's outputs parse with their playable URL + stable ref", async () => {
    const { fetchFn } = mockFetch(() =>
      jsonRes({
        jobId: "job-1",
        status: "done",
        clips: [{ title: "Clip 0", startSec: 0, endSec: 30, outputUrl: "https://cdn.example/clip.mp4", outputRef: "supabase://clips/clip.mp4" }],
        error: null,
      }),
    );
    const job = await getClipperCutJob(fetchFn, "job-1");
    expect(job.status).toBe("done");
    expect(job.clips[0]).toMatchObject({ outputUrl: "https://cdn.example/clip.mp4", outputRef: "supabase://clips/clip.mp4" });
  });

  it("reframe answers are labeled by the rail itself: subject-tracked or centre-crop", () => {
    expect(parseReframeResult({ url: "https://x/v.mp4", storageRef: "supabase://x", reframe: { mode: "subject-tracked", reason: null } })?.mode).toBe("subject-tracked");
    expect(parseReframeResult({ url: "https://x/v.mp4", storageRef: "supabase://x", reframe: { mode: "centre-crop", reason: "no-subject" } })).toMatchObject({ mode: "centre-crop", reason: "no-subject" });
    expect(parseReframeResult({ reframe: { mode: "subject-tracked" } })).toBeNull();
  });

  it("the reframe call asks for 9:16 with subject tracking on", async () => {
    const { fetchFn, calls } = mockFetch(() =>
      jsonRes({ url: "https://x/v.mp4", storageRef: "supabase://x", aspect: "9:16", reframe: { mode: "subject-tracked", reason: null, samples: 12, trackedSamples: 10 } }),
    );
    const result = await reframeClipperClip(fetchFn, "https://x/in.mp4");
    expect(result?.mode).toBe("subject-tracked");
    expect(calls[0]?.body).toEqual({ videoUrl: "https://x/in.mp4", aspect: "9:16", trackSubject: true });
  });
});

describe("trim + credit line", () => {
  it("trim clamps into the source and the cut rail's 5–90s window", () => {
    expect(clampClipperTrim(-5, 500, 3600)).toEqual({ startSec: 0, endSec: 90 });
    expect(clampClipperTrim(100, 105, 3600)).toEqual({ startSec: 100, endSec: 105 });
    expect(clampClipperTrim(3590, 3700, 3600)).toEqual({ startSec: 3590, endSec: 3600 });
  });

  it("the Shorts credit line is pre-filled from the captured credit, never guessed", () => {
    expect(clipperCreditLine({ creatorName: "CreatorOne", sourceUrl: "https://www.twitch.tv/videos/123" }))
      .toBe("Clip from CreatorOne's stream — https://www.twitch.tv/videos/123");
    expect(clipperCreditLine({ creatorName: null, sourceUrl: null })).toBe("");
    expect(clipperCreditLine(null)).toBe("");
  });
});

describe("step 6 — attribution carriage", () => {
  const NAMED = { creatorName: "CreatorOne", sourceUrl: "https://www.twitch.tv/videos/123", external: true };
  const CREDIT_LINE = "Clip from CreatorOne's stream — https://www.twitch.tv/videos/123";

  it("the cut body carries the scan id only — never a creator name", () => {
    const withScan = buildCutBody("r2://k/v.mp4", [{ startSec: 0, endSec: 30, title: "A" }], "scan-1");
    expect(withScan["scanId"]).toBe("scan-1");
    expect(JSON.stringify(withScan)).not.toContain("CreatorOne");
    expect(JSON.stringify(withScan)).not.toContain("creatorName");
    const without = buildCutBody("r2://k/v.mp4", [{ startSec: 0, endSec: 30, title: "A" }]);
    expect("scanId" in without).toBe(false);
  });

  it("startClipperCuts sends the scan id on every batch", async () => {
    const { fetchFn, calls } = mockFetch(() => jsonRes({ jobId: "job-1", status: "queued" }, 202));
    await startClipperCuts(fetchFn, "r2://k/v.mp4", [{ startSec: 0, endSec: 30, title: "A" }], "scan-9");
    expect(calls[0]?.body.scanId).toBe("scan-9");
  });

  it("the finished clip's credit comes from the JOB's server stamp", async () => {
    const { fetchFn } = mockFetch(() =>
      jsonRes({
        jobId: "job-1",
        status: "done",
        clips: [{ title: "Clip 0", startSec: 0, endSec: 30, outputUrl: "https://cdn.example/c.mp4", outputRef: "supabase://clips/c.mp4" }],
        sourceCredit: NAMED,
        error: null,
      }),
    );
    const job = await getClipperCutJob(fetchFn, "job-1");
    expect(job.sourceCredit).toEqual(NAMED);
    const fields = finishedClipCreditFields(job.sourceCredit);
    expect(fields).toEqual({ credit: { creatorName: "CreatorOne", sourceUrl: NAMED.sourceUrl }, creditUnknown: false });
    const clip: FinishedClip = {
      id: "job-1-0", title: "Clip 0", videoUrl: "https://cdn.example/c.mp4", videoRef: null,
      thumbnailUrl: null, durationSec: 30, projectId: null, ...fields,
    };
    expect(clipCreditDisplay(clip)).toEqual({ line: CREDIT_LINE, sourceUrl: NAMED.sourceUrl, unknown: false });
  });

  it("an external scan with no captured creator renders the honest unknown state — no line, no guessed name", () => {
    const fields = finishedClipCreditFields({ creatorName: null, sourceUrl: "https://www.twitch.tv/videos/9", external: true });
    expect(fields.creditUnknown).toBe(true);
    const display = clipCreditDisplay({ credit: fields.credit, creditUnknown: fields.creditUnknown });
    expect(display.unknown).toBe(true);
    expect(display.line).toBe("");
    expect(display.sourceUrl).toBe("https://www.twitch.tv/videos/9");
    /* And no credit line is pre-filled for it. */
    expect(shortsCopyPrefill({ credit: fields.credit })).toBe("");
  });

  it("own content (no stamp) shows and stamps nothing", () => {
    expect(parseSourceCredit(null)).toBeNull();
    expect(parseSourceCredit({ creatorName: "X", sourceUrl: null, external: false })).toBeNull();
    const fields = finishedClipCreditFields(null);
    expect(fields).toEqual({ credit: null, creditUnknown: false });
    expect(clipCreditDisplay({ credit: null, creditUnknown: false })).toEqual({ line: "", sourceUrl: null, unknown: false });
  });

  it("Shorts create pre-fill contains the credit line; the member's edited copy is what posts", async () => {
    const clip: FinishedClip = {
      id: "c1", title: "Big moment", videoUrl: "https://cdn.example/c.mp4", videoRef: null,
      thumbnailUrl: null, durationSec: 30, projectId: null,
      credit: { creatorName: "CreatorOne", sourceUrl: NAMED.sourceUrl },
    };
    expect(shortsCopyPrefill(clip)).toBe(CREDIT_LINE);

    const { fetchFn, calls } = mockFetch(() => jsonRes({ id: "short-1" }, 201));
    /* Default (unedited) post = the pre-fill itself. */
    await postClipToShorts(fetchFn, "profile-1", clip);
    expect(calls[0]?.url).toBe("/api/shorts");
    expect(calls[0]?.body.description).toBe(CREDIT_LINE);
    /* Edited copy posts verbatim — the line was pre-filled, not locked. */
    const edited = "my take on it\n" + CREDIT_LINE;
    await postClipToShorts(fetchFn, "profile-1", clip, edited);
    expect(calls[1]?.body.description).toBe(edited);
    /* Own-content clip: no line appears. */
    await postClipToShorts(fetchFn, "profile-1", { ...clip, credit: null });
    expect(calls[2]?.body.description).toBe("");
  });

  it("the export job's inputs carry a named credit — and nothing for unknown/own clips", async () => {
    const base: FinishedClip = {
      id: "c1", title: "Big moment", videoUrl: "https://cdn.example/c.mp4", videoRef: null,
      thumbnailUrl: null, durationSec: 30, projectId: "p1",
      credit: { creatorName: "CreatorOne", sourceUrl: NAMED.sourceUrl },
    };
    const { fetchFn, calls } = mockFetch(() => jsonRes({ jobId: "exp-1" }, 202));
    await startClipExport(fetchFn, "p1", base, false);
    expect(calls[0]?.body.sourceCredit).toEqual({ creatorName: "CreatorOne", sourceUrl: NAMED.sourceUrl });
    await startClipExport(fetchFn, "p1", { ...base, credit: null, creditUnknown: true }, false);
    expect("sourceCredit" in (calls[1]?.body ?? {})).toBe(false);
    await startClipExport(fetchFn, "p1", { ...base, credit: null }, true);
    expect("sourceCredit" in (calls[2]?.body ?? {})).toBe(false);
  });

  it("library rows carry a credit only when the record itself carries one", () => {
    const plain = parseLibraryClips({ clips: [{ id: "11111111-1111-4111-8111-111111111111", video_url: "https://x/v.mp4", title: "T" }] });
    expect(plain[0]?.credit).toBeNull();
    expect(plain[0]?.creditUnknown).toBe(false);
    const stamped = parseLibraryClips({
      clips: [{ id: "11111111-1111-4111-8111-111111111111", video_url: "https://x/v.mp4", title: "T", source_credit: NAMED }],
    });
    expect(stamped[0]?.credit).toEqual({ creatorName: "CreatorOne", sourceUrl: NAMED.sourceUrl });
  });
});
