import { apiErrorMessage } from "./api-error";
import { buildShortPostBody } from "./short-publish";

/* ─── Auto-Clipper — shared client (step 4, the unified page) ─────────
   One front door over the rails banked in steps 1–3 + 5:

     POST /api/auto-clipper/resolve        step 1 — found-source card
                                            (free, nothing charged)
     POST /api/auto-clipper/scans          step 2 — the long scan
                                            (300 VB first hour + 150
                                            per additional started
                                            hour, server-pinned in
                                            lib/clipper-scan.ts)
     GET  /api/auto-clipper/scans[/:id]     step 2 — poll / restore
     POST /api/auto-clipper/scans/:id/find step 3 — Quick Find (free)
     uploadClipperFile (lib/clipper-upload) step 5 — R2 multipart

   plus the existing finish rails the page composes honestly:
     POST /api/streamer-clips/cut   200 VB PER CLIP (batches of ≤5)
     POST /api/auto-reframe         200 VB — "Subject tracking"; a
                                    centre-crop fallback is reported
                                    by the rail as mode "centre-crop"
                                    and the page labels it as such.
                                    The reframe rail takes a whole
                                    video URL in and returns a whole
                                    reframed video — it does NOT
                                    compose inside a cut, so the page
                                    offers it as its own step on a
                                    finished clip, at its own price.
     POST /api/auto-captions        300 VB — captions burned into a
                                    finished clip (the rail transcribes
                                    the clip itself; the scan view
                                    carries no transcript to build an
                                    SRT from, so /api/style-subtitles
                                    is NOT callable from this page).
     POST /api/export-final-video   the export rail (clean 400 VB /
                                    branded free) — it renders from a
                                    PROJECT, so a clip exports after
                                    it is attached to a project scene
                                    (the my-clips attach flow).

   NOT wired, deliberately (no dead controls — see the step-4
   report): silence-trim. The chapter rails (POST /api/chapters,
   /api/auto-chapters) only DETECT silences/chapters; no rail renders
   a silence-trimmed video from them, and /api/remove-fillers/render
   cuts filler WORDS from its own analyze job, not silences. There
   is no honest silence-trim button to ship today.

   Every function takes the caller's fetch implementation (the
   page's confirmedFetch for paid rails, an authed plain fetch for
   free ones) so tests drive the whole client with a mocked fetch —
   no live provider, no live server. Parsers are null-honest: a
   malformed answer parses to null / drops the malformed row, never
   to an invented value. Labels render exactly what the API returns
   — a moment's quote, score, and signal label are never synthesized
   here (score null → no score; quote null → the energy label). */

export const AUTO_CLIPPER_RESOLVE_PATH = "/api/auto-clipper/resolve";
export const AUTO_CLIPPER_SCANS_PATH = "/api/auto-clipper/scans";
export const STREAMER_CUT_PATH = "/api/streamer-clips/cut";
export const AUTO_REFRAME_PATH = "/api/auto-reframe";
export const AUTO_CAPTIONS_PATH = "/api/auto-captions";
export const EXPORT_FINAL_VIDEO_PATH = "/api/export-final-video";
export const GENERATED_CLIPS_PATH = "/api/generated-clips";
export const SHORTS_PATH = "/api/shorts";
export const MY_PROFILE_PATH = "/api/creator-profiles/me";
export const MY_STREAMS_PATH = "/api/live-streams/mine";
export const PROJECTS_PATH = "/api/projects";

/** The scan's base + per-extra-hour prices — the FE mirror of
 *  AUTO_CLIPPER_SCAN_BASE_VB / AUTO_CLIPPER_SCAN_EXTRA_HOUR_VB in
 *  artifacts/api-server/src/lib/clipper-scan.ts. The registry entry
 *  (credit-costs.ts) records the 300 base; this helper quotes the
 *  exact per-duration price the server charges, the same shape the
 *  transcription + lip-sync tier helpers use. */
export const AUTO_CLIPPER_SCAN_BASE_VB = 300;
export const AUTO_CLIPPER_SCAN_EXTRA_HOUR_VB = 150;
export const STREAMER_CUT_COST_PER_CLIP_VB = 200;
export const AUTO_REFRAME_COST_VB = 200;
export const AUTO_CAPTIONS_COST_VB = 300;
export const CLEAN_EXPORT_COST_VB = 400;

/** The Auto-Clipper scan price for a source of `durationSec`
 *  seconds: 300 for the first hour, +150 per additional STARTED
 *  hour (1h → 300, 3h → 600). Pure mirror of the server helper. */
export function autoClipperScanPriceVb(durationSec: unknown): number {
  const d = typeof durationSec === "number" ? durationSec : Number(durationSec);
  if (!Number.isFinite(d) || d <= 0) return AUTO_CLIPPER_SCAN_BASE_VB;
  const hours = Math.max(1, Math.ceil(d / 3600));
  return AUTO_CLIPPER_SCAN_BASE_VB + AUTO_CLIPPER_SCAN_EXTRA_HOUR_VB * (hours - 1);
}

/* ── Shapes (the rails' own, as banked in steps 1–3) ────────────────── */

export type ClipperSourceKind = "twitch" | "youtube" | "upload" | "bdv-live";

export interface ClipperSource {
  kind: ClipperSourceKind;
  sourceUrl: string | null;
  title: string;
  creatorName: string | null;
  durationSec: number | null;
  thumbnailUrl: string | null;
  storageRef?: string;
  /** For 'bdv-live': the live_streams id of the member's own
   *  broadcast — the scan's room bridge (step 8) keys off it. */
  liveStreamId?: string;
}

export type ClipperScanStatus = "running" | "ready" | "empty" | "failed";
export type ClipperScanStage = "fetching-audio" | "transcribing" | "energy" | "scoring" | "done";

export interface ClipperMoment {
  id: string;
  startSec: number;
  endSec: number;
  title: string;
  reason: string;
  quote: string | null;
  score: number | null;
  /** 'room' appears only on the member's own Bow Down broadcasts,
   *  whose chat / tip / viewer rows the scan actually read. */
  signals: Array<"words" | "energy" | "room">;
  label: string | null;
}

export interface ClipperScan {
  id: string;
  status: ClipperScanStatus;
  stage: ClipperScanStage;
  progress: { minutesTranscribed: number; windowsScored: number; windowsTotal: number } | null;
  source: {
    kind: ClipperSourceKind;
    sourceUrl: string | null;
    title: string;
    creatorName: string | null;
    durationSec: number;
  };
  credit: { creatorName: string | null; sourceUrl: string | null };
  moments: ClipperMoment[];
  priceVb: number;
  creditsRefunded: boolean;
  error: string | null;
}

export interface ClipperBroadcast {
  id: string;
  title: string;
  status: string;
  hasVod: boolean;
  startedAt: string | null;
  endedAt: string | null;
  /** Length from the stream's own started/ended stamps — null when
   *  the stamps can't give one (the scan needs a real duration). */
  durationSec: number | null;
}

export interface FinishedClip {
  id: string;
  title: string;
  videoUrl: string;
  /** Stable storage ref when the rail returned one (doors that take
   *  a ref — the cut rail, the library save — prefer it). */
  videoRef: string | null;
  thumbnailUrl: string | null;
  durationSec: number | null;
  projectId: string | null;
  /** Source credit (step 6, §5 attribution): stamped on the cut job
   *  SERVER-SIDE from the scan's own record and read back off the
   *  job — never taken from the client's scan view. Rendered on the
   *  card and pre-filled in the Shorts post copy. */
  credit: { creatorName: string | null; sourceUrl: string | null } | null;
  /** True when the clip came from an external source whose creator
   *  metadata couldn't be captured: the card renders "Source
   *  unknown" plainly (with the source link when one was captured)
   *  instead of a guessed name, and no credit line is pre-filled. */
  creditUnknown?: boolean;
}

/** The source credit as the SERVER stamps it on the cut job
 *  (lib/source-credit.ts server-side): the scan record's credit plus
 *  whether the source was external at all. */
export interface ClipperSourceCredit {
  creatorName: string | null;
  sourceUrl: string | null;
  external: boolean;
}

export function parseSourceCredit(raw: unknown): ClipperSourceCredit | null {
  if (!raw || typeof raw !== "object") return null;
  const r = raw as Record<string, unknown>;
  if (r["external"] !== true) return null;
  return {
    creatorName: str(r["creatorName"]),
    sourceUrl: str(r["sourceUrl"]),
    external: true,
  };
}

/** Map a server-stamped credit onto a finished clip's fields:
 *  named → the credit (line + link render); external-but-unnamed →
 *  the honest unknown state (link kept, name never guessed);
 *  anything else → no credit at all (own content). */
export function finishedClipCreditFields(
  stamped: ClipperSourceCredit | null,
): { credit: FinishedClip["credit"]; creditUnknown: boolean } {
  if (!stamped) return { credit: null, creditUnknown: false };
  if (stamped.creatorName) {
    return {
      credit: { creatorName: stamped.creatorName, sourceUrl: stamped.sourceUrl },
      creditUnknown: false,
    };
  }
  return {
    credit: { creatorName: null, sourceUrl: stamped.sourceUrl },
    creditUnknown: true,
  };
}

/** What a clip's card renders for its source credit: the credit
 *  line + link for a named source, the unknown state (label + any
 *  captured link) for an uncaptured external source, nothing for
 *  own content. */
export function clipCreditDisplay(clip: Pick<FinishedClip, "credit" | "creditUnknown">): {
  line: string;
  sourceUrl: string | null;
  unknown: boolean;
} {
  const line = clipperCreditLine(clip.credit);
  if (line) return { line, sourceUrl: clip.credit?.sourceUrl ?? null, unknown: false };
  if (clip.creditUnknown) return { line: "", sourceUrl: clip.credit?.sourceUrl ?? null, unknown: true };
  return { line: "", sourceUrl: null, unknown: false };
}

export interface ClipperProject {
  id: string;
  title: string;
  scenes: Array<{ id: string; sceneNumber?: number; section?: string }>;
}

/** The fetch shape both confirmedFetch (paid) and an authed plain
 *  fetch satisfy: a Response, or null when the member declined the
 *  spend confirmation (nothing was sent, nothing charged). */
export type ClipperFetch = (
  input: string,
  init?: RequestInit & { overrideCost?: number; overrideFeature?: string },
) => Promise<Response | null>;

const JSON_HEADERS = { "Content-Type": "application/json" } as const;

async function readJson(res: Response): Promise<Record<string, unknown>> {
  return (await res.json().catch(() => ({}))) as Record<string, unknown>;
}

async function callJson(
  fetchFn: ClipperFetch,
  path: string,
  init: (RequestInit & { overrideCost?: number; overrideFeature?: string }) | undefined,
  fallback: string,
): Promise<Record<string, unknown> | null> {
  const res = await fetchFn(path, init);
  if (res === null) return null; // spend confirmation declined
  const data = await readJson(res);
  if (!res.ok) throw new Error(apiErrorMessage(data, `${fallback} (${res.status})`));
  return data;
}

/* ── Parsers (null-honest) ──────────────────────────────────────────── */

function num(v: unknown): number | null {
  if (v === null || v === undefined || v === "") return null;
  const n = typeof v === "number" ? v : Number(v);
  return Number.isFinite(n) ? n : null;
}
function str(v: unknown): string | null {
  return typeof v === "string" && v.length > 0 ? v : null;
}

export function parseClipperSource(raw: unknown): ClipperSource | null {
  if (!raw || typeof raw !== "object") return null;
  const r = raw as Record<string, unknown>;
  const kind = r["kind"];
  if (kind !== "twitch" && kind !== "youtube" && kind !== "upload" && kind !== "bdv-live") return null;
  const title = str(r["title"]);
  if (!title) return null;
  return {
    kind,
    sourceUrl: str(r["sourceUrl"]),
    title,
    creatorName: str(r["creatorName"]),
    durationSec: num(r["durationSec"]),
    thumbnailUrl: str(r["thumbnailUrl"]),
    ...(str(r["storageRef"]) ? { storageRef: str(r["storageRef"])! } : {}),
    ...(str(r["liveStreamId"]) ? { liveStreamId: str(r["liveStreamId"])! } : {}),
  };
}

export function parseClipperMoment(raw: unknown): ClipperMoment | null {
  if (!raw || typeof raw !== "object") return null;
  const r = raw as Record<string, unknown>;
  const id = str(r["id"]);
  const startSec = num(r["startSec"]);
  const endSec = num(r["endSec"]);
  if (!id || startSec == null || endSec == null || endSec <= startSec) return null;
  const signalsRaw = Array.isArray(r["signals"]) ? r["signals"] : [];
  const signals = signalsRaw.filter(
    (s): s is "words" | "energy" | "room" => s === "words" || s === "energy" || s === "room",
  );
  return {
    id,
    startSec,
    endSec,
    title: str(r["title"]) ?? "",
    reason: str(r["reason"]) ?? "",
    quote: str(r["quote"]),
    score: num(r["score"]),
    signals,
    label: str(r["label"]),
  };
}

/** Energy-only moments carry no quote — the words never produced
 *  one. They render their signal label ("Loud peak"), never a quote. */
export function isEnergyOnlyMoment(m: Pick<ClipperMoment, "quote" | "signals">): boolean {
  return m.quote == null && m.signals.includes("energy");
}

export function parseClipperScan(raw: unknown): ClipperScan | null {
  if (!raw || typeof raw !== "object") return null;
  const r = raw as Record<string, unknown>;
  const id = str(r["id"]);
  const status = r["status"];
  if (!id || (status !== "running" && status !== "ready" && status !== "empty" && status !== "failed")) return null;
  const src = (r["source"] ?? {}) as Record<string, unknown>;
  const creditRaw = (r["credit"] ?? {}) as Record<string, unknown>;
  const progressRaw = r["progress"] as Record<string, unknown> | null | undefined;
  const momentsRaw = Array.isArray(r["moments"]) ? r["moments"] : [];
  return {
    id,
    status,
    stage: (str(r["stage"]) as ClipperScanStage | null) ?? "fetching-audio",
    progress: progressRaw
      ? {
          minutesTranscribed: num(progressRaw["minutesTranscribed"]) ?? 0,
          windowsScored: num(progressRaw["windowsScored"]) ?? 0,
          windowsTotal: num(progressRaw["windowsTotal"]) ?? 0,
        }
      : null,
    source: {
      kind: (str(src["kind"]) as ClipperSourceKind | null) ?? "twitch",
      sourceUrl: str(src["sourceUrl"]),
      title: str(src["title"]) ?? "",
      creatorName: str(src["creatorName"]),
      durationSec: num(src["durationSec"]) ?? 0,
    },
    credit: { creatorName: str(creditRaw["creatorName"]), sourceUrl: str(creditRaw["sourceUrl"]) },
    moments: momentsRaw.map(parseClipperMoment).filter((m): m is ClipperMoment => m !== null),
    priceVb: num(r["priceVb"]) ?? 0,
    creditsRefunded: r["creditsRefunded"] === true,
    error: str(r["error"]),
  };
}

/* ── Stages ─────────────────────────────────────────────────────────── */

/** The scan's real stages, in order, with the preview's labels
 *  (scope §10): the API's stage keys → the words the member sees. */
export const CLIPPER_SCAN_STAGES: Array<{ key: ClipperScanStage; label: string }> = [
  { key: "fetching-audio", label: "Fetching the audio" },
  { key: "transcribing", label: "Transcribing" },
  { key: "energy", label: "Listening for the loud moments" },
  { key: "scoring", label: "Scoring the moments" },
  { key: "done", label: "Ready" },
];

export function clipperStageIndex(stage: ClipperScanStage): number {
  const i = CLIPPER_SCAN_STAGES.findIndex((s) => s.key === stage);
  return i === -1 ? 0 : i;
}

/* ── Formatting + trim ──────────────────────────────────────────────── */

export function formatClipperDuration(durationSec: unknown): string {
  const d = num(durationSec);
  if (d == null || d <= 0) return "";
  const total = Math.round(d);
  const h = Math.floor(total / 3600);
  const m = Math.floor((total % 3600) / 60);
  const s = total % 60;
  if (h > 0) return `${h}h ${m}m`;
  if (m > 0) return `${m}m ${String(s).padStart(2, "0")}s`;
  return `${s}s`;
}

export function formatClipperTimestamp(sec: number): string {
  const t = Math.max(0, Math.floor(sec));
  const h = Math.floor(t / 3600);
  const m = Math.floor((t % 3600) / 60);
  const s = t % 60;
  const mm = h > 0 ? String(m).padStart(2, "0") : String(m);
  return `${h > 0 ? `${h}:` : ""}${mm}:${String(s).padStart(2, "0")}`;
}

/** The cut rail's own window law: each clip 5–90 seconds. */
export const CUT_MIN_SEC = 5;
export const CUT_MAX_SEC = 90;
export const CUT_MAX_CLIPS_PER_JOB = 5;

/** Clamp a trim into the source and the cut rail's 5–90s window.
 *  Start moves first; the end keeps at least the minimum length. */
export function clampClipperTrim(
  startSec: number,
  endSec: number,
  durationSec: number,
): { startSec: number; endSec: number } {
  const dur = Number.isFinite(durationSec) && durationSec > 0 ? durationSec : Math.max(endSec, CUT_MIN_SEC);
  let start = Math.min(Math.max(0, startSec), Math.max(0, dur - CUT_MIN_SEC));
  let end = Math.min(Math.max(start + CUT_MIN_SEC, endSec), Math.min(dur, start + CUT_MAX_SEC));
  if (end - start < CUT_MIN_SEC) end = Math.min(dur, start + CUT_MIN_SEC);
  if (end - start > CUT_MAX_SEC) end = start + CUT_MAX_SEC;
  start = Math.round(start * 10) / 10;
  end = Math.round(end * 10) / 10;
  return { startSec: start, endSec: end };
}

/* ── Step 1: resolve ────────────────────────────────────────────────── */

export async function resolveClipperSource(
  fetchFn: ClipperFetch,
  kind: "twitch" | "youtube",
  query: string,
): Promise<ClipperSource> {
  const data = await callJson(
    fetchFn,
    AUTO_CLIPPER_RESOLVE_PATH,
    { method: "POST", headers: JSON_HEADERS, body: JSON.stringify({ kind, query }) },
    "Could not look that source up",
  );
  const source = parseClipperSource(data?.["source"]);
  if (!source) throw new Error("That source couldn't be read — try the link again.");
  return source;
}

/* ── Step 2: the scan ───────────────────────────────────────────────── */

export function buildScanBody(source: ClipperSource): Record<string, unknown> {
  return {
    source: {
      kind: source.kind,
      sourceUrl: source.sourceUrl,
      title: source.title,
      creatorName: source.creatorName,
      durationSec: source.durationSec,
      ...(source.storageRef ? { storageRef: source.storageRef } : {}),
      ...(source.liveStreamId ? { liveStreamId: source.liveStreamId } : {}),
    },
  };
}

export interface SubmitScanResult {
  scanId: string;
  priceVb: number;
  creditsRemaining: number | null;
}

export async function submitClipperScan(
  fetchFn: ClipperFetch,
  source: ClipperSource,
): Promise<SubmitScanResult | null> {
  const priceVb = autoClipperScanPriceVb(source.durationSec);
  const data = await callJson(
    fetchFn,
    AUTO_CLIPPER_SCANS_PATH,
    {
      method: "POST",
      headers: JSON_HEADERS,
      body: JSON.stringify(buildScanBody(source)),
      overrideCost: priceVb,
      overrideFeature: `Auto-Clipper Scan (300 Bucs first hour, +150 per extra hour)`,
    },
    "Could not start the scan",
  );
  if (data === null) return null;
  const scanId = str(data["scanId"]);
  if (!scanId) throw new Error("The scan didn't start — try again.");
  return { scanId, priceVb: num(data["priceVb"]) ?? priceVb, creditsRemaining: num(data["creditsRemaining"]) };
}

export async function getClipperScan(fetchFn: ClipperFetch, scanId: string): Promise<ClipperScan | null> {
  const data = await callJson(fetchFn, `${AUTO_CLIPPER_SCANS_PATH}/${encodeURIComponent(scanId)}`, { method: "GET" }, "Could not load the scan");
  return data ? parseClipperScan(data) : null;
}

export async function listClipperScans(fetchFn: ClipperFetch): Promise<ClipperScan[]> {
  const data = await callJson(fetchFn, AUTO_CLIPPER_SCANS_PATH, { method: "GET" }, "Could not load your scans");
  const rows = Array.isArray(data?.["scans"]) ? data["scans"] : [];
  return rows.map(parseClipperScan).filter((s): s is ClipperScan => s !== null);
}

/* ── Step 3: Quick Find (free) ──────────────────────────────────────── */

export interface FindResult {
  matches: ClipperMoment[];
  notFound: boolean;
}

export async function findClipperMoments(
  fetchFn: ClipperFetch,
  scanId: string,
  description: string,
): Promise<FindResult> {
  const data = await callJson(
    fetchFn,
    `${AUTO_CLIPPER_SCANS_PATH}/${encodeURIComponent(scanId)}/find`,
    { method: "POST", headers: JSON_HEADERS, body: JSON.stringify({ description }) },
    "The moment search couldn't run",
  );
  const rows = Array.isArray(data?.["matches"]) ? data["matches"] : [];
  const matches = rows.map(parseClipperMoment).filter((m): m is ClipperMoment => m !== null);
  return { matches, notFound: data?.["notFound"] === true || matches.length === 0 };
}

/* ── Own Bow Down broadcasts ────────────────────────────────────────── */

export function parseBroadcasts(raw: unknown): ClipperBroadcast[] {
  const rows = Array.isArray((raw as Record<string, unknown>)?.["streams"])
    ? ((raw as Record<string, unknown>)["streams"] as unknown[])
    : [];
  const out: ClipperBroadcast[] = [];
  for (const row of rows) {
    if (!row || typeof row !== "object") continue;
    const r = row as Record<string, unknown>;
    const id = str(r["id"]);
    if (!id) continue;
    const startedAt = str(r["started_at"]);
    const endedAt = str(r["ended_at"]);
    let durationSec: number | null = null;
    if (startedAt && endedAt) {
      const diff = (Date.parse(endedAt) - Date.parse(startedAt)) / 1000;
      if (Number.isFinite(diff) && diff > 0) durationSec = Math.round(diff);
    }
    out.push({
      id,
      title: str(r["title"]) ?? "",
      status: str(r["status"]) ?? "",
      hasVod: r["has_vod"] === true,
      startedAt,
      endedAt,
      durationSec,
    });
  }
  return out;
}

export async function listClipperBroadcasts(fetchFn: ClipperFetch): Promise<ClipperBroadcast[]> {
  const data = await callJson(fetchFn, MY_STREAMS_PATH, { method: "GET" }, "Your broadcasts couldn't load");
  return parseBroadcasts(data);
}

/** Turn a saved broadcast into a scannable source: the stream's own
 *  DTO carries vod_url (the recording) — /mine only says has_vod.
 *  A stream whose recording wasn't saved answers without a vod_url
 *  and this throws the plain reason. */
export async function broadcastToSource(
  fetchFn: ClipperFetch,
  broadcast: ClipperBroadcast,
): Promise<ClipperSource> {
  const data = await callJson(
    fetchFn,
    `/api/live-streams/${encodeURIComponent(broadcast.id)}`,
    { method: "GET" },
    "That broadcast couldn't load",
  );
  const stream = (data?.["stream"] ?? {}) as Record<string, unknown>;
  const vodUrl = str(stream["vod_url"]);
  if (!vodUrl) throw new Error("No recording was saved for this stream, so there's nothing to scan.");
  return {
    kind: "bdv-live",
    sourceUrl: vodUrl,
    storageRef: vodUrl,
    /* The stream's own id — the scan's room bridge (step 8) reads
       this broadcast's chat / tips / viewers through it. */
    liveStreamId: broadcast.id,
    title: broadcast.title || str(stream["title"]) || "Your Bow Down broadcast",
    creatorName: null,
    durationSec: broadcast.durationSec,
    thumbnailUrl: null,
  };
}

/* ── Cut (streamer-clips rail, 200 VB per clip) ─────────────────────── */

/** The durable ref the cut rail fetches: an upload's R2 ref, a
 *  broadcast's recording ref/URL, else the source's own URL. */
export function clipperVideoRef(scan: Pick<ClipperScan, "source">, source?: ClipperSource | null): string | null {
  if (source?.storageRef) return source.storageRef;
  if (source?.sourceUrl) return source.sourceUrl;
  return scan.source.sourceUrl;
}

export function buildCutBody(
  videoRef: string,
  moments: Array<Pick<ClipperMoment, "startSec" | "endSec" | "title">>,
  scanId?: string | null,
): Record<string, unknown> {
  return {
    videoRef,
    clips: moments.map((m) => ({ startSec: m.startSec, endSec: m.endSec, title: m.title })),
    /* Step 6: the scan id is ALL that rides — the server reads the
       credit from its own scan record and stamps the cut job. No
       creator name is ever sent (a sent one would be ignored). */
    ...(scanId ? { scanId } : {}),
  };
}

export interface CutJobView {
  jobId: string;
  status: string;
  clips: Array<{ title: string; startSec: number; endSec: number; outputUrl: string | null; outputRef: string | null }>;
  /** The credit the server stamped on this job from the scan
   *  record (step 6) — the finished clips' credit comes from HERE. */
  sourceCredit: ClipperSourceCredit | null;
  error: string | null;
}

export function parseCutJob(raw: unknown, jobId: string): CutJobView {
  const r = (raw ?? {}) as Record<string, unknown>;
  const rows = Array.isArray(r["clips"]) ? r["clips"] : [];
  return {
    jobId: str(r["jobId"]) ?? jobId,
    status: str(r["status"]) ?? "queued",
    clips: rows
      .map((row) => {
        const c = (row ?? {}) as Record<string, unknown>;
        return {
          title: str(c["title"]) ?? "",
          startSec: num(c["startSec"]) ?? 0,
          endSec: num(c["endSec"]) ?? 0,
          outputUrl: str(c["outputUrl"]),
          outputRef: str(c["outputRef"]),
        };
      })
      .filter((c) => c.endSec > c.startSec),
    sourceCredit: parseSourceCredit(r["sourceCredit"]),
    error: str(r["error"]),
  };
}

export function isCutJobSettled(status: string): boolean {
  return status === "done" || status === "failed";
}

/** Start cut jobs for the picked moments, batched to the rail's
 *  5-clips-per-job cap. Each clip is 200 VB — the confirm the caller
 *  routes through confirmedFetch names the batch total. Returns the
 *  job ids, or null when the member declined a batch's confirm. */
export async function startClipperCuts(
  fetchFn: ClipperFetch,
  videoRef: string,
  moments: Array<Pick<ClipperMoment, "startSec" | "endSec" | "title">>,
  scanId?: string | null,
): Promise<string[] | null> {
  const jobIds: string[] = [];
  for (let i = 0; i < moments.length; i += CUT_MAX_CLIPS_PER_JOB) {
    const batch = moments.slice(i, i + CUT_MAX_CLIPS_PER_JOB);
    const data = await callJson(
      fetchFn,
      STREAMER_CUT_PATH,
      {
        method: "POST",
        headers: JSON_HEADERS,
        body: JSON.stringify(buildCutBody(videoRef, batch, scanId)),
        overrideCost: STREAMER_CUT_COST_PER_CLIP_VB * batch.length,
        overrideFeature: `Cut Stream Clip`,
      },
      "Could not start the cut",
    );
    if (data === null) return jobIds.length > 0 ? jobIds : null;
    const jobId = str(data["jobId"]);
    if (!jobId) throw new Error("The cut didn't start — try again.");
    jobIds.push(jobId);
  }
  return jobIds;
}

export async function getClipperCutJob(fetchFn: ClipperFetch, jobId: string): Promise<CutJobView> {
  const data = await callJson(fetchFn, `${STREAMER_CUT_PATH}/${encodeURIComponent(jobId)}`, { method: "GET" }, "Could not load the cut job");
  return parseCutJob(data, jobId);
}

/* ── Subject-tracked reframe (its own rail, its own step) ───────────── */

export interface ReframeResult {
  url: string;
  storageRef: string | null;
  mode: "subject-tracked" | "centre-crop";
  reason: string | null;
}

export function parseReframeResult(raw: unknown): ReframeResult | null {
  if (!raw || typeof raw !== "object") return null;
  const r = raw as Record<string, unknown>;
  const url = str(r["url"]);
  if (!url) return null;
  const reframe = (r["reframe"] ?? {}) as Record<string, unknown>;
  return {
    url,
    storageRef: str(r["storageRef"]),
    mode: reframe["mode"] === "subject-tracked" ? "subject-tracked" : "centre-crop",
    reason: str(reframe["reason"]),
  };
}

export async function reframeClipperClip(
  fetchFn: ClipperFetch,
  videoUrl: string,
): Promise<ReframeResult | null> {
  const data = await callJson(
    fetchFn,
    AUTO_REFRAME_PATH,
    {
      method: "POST",
      headers: JSON_HEADERS,
      body: JSON.stringify({ videoUrl, aspect: "9:16", trackSubject: true }),
    },
    "Subject tracking couldn't run",
  );
  if (data === null) return null;
  const parsed = parseReframeResult(data);
  if (!parsed) throw new Error("Subject tracking didn't return a video — try again.");
  return parsed;
}

/* ── Caption burn-in (auto-captions rail) ───────────────────────────── */

export async function burnClipperCaptions(
  fetchFn: ClipperFetch,
  videoUrl: string,
): Promise<{ url: string; storageRef: string | null } | null> {
  const data = await callJson(
    fetchFn,
    AUTO_CAPTIONS_PATH,
    { method: "POST", headers: JSON_HEADERS, body: JSON.stringify({ videoUrl }) },
    "Caption burn-in couldn't run",
  );
  if (data === null) return null;
  const url = str(data["url"]);
  if (!url) throw new Error("Caption burn-in didn't return a video — try again.");
  return { url, storageRef: str(data["storageRef"]) };
}

/* ── The library + its doors ────────────────────────────────────────── */

export function parseLibraryClips(raw: unknown): FinishedClip[] {
  const rows = Array.isArray((raw as Record<string, unknown>)?.["clips"])
    ? ((raw as Record<string, unknown>)["clips"] as unknown[])
    : [];
  const out: FinishedClip[] = [];
  for (const row of rows) {
    if (!row || typeof row !== "object") continue;
    const r = row as Record<string, unknown>;
    const id = str(r["id"]);
    const videoUrl = str(r["video_url"]);
    if (!id || !videoUrl) continue;
    out.push({
      id,
      title: str(r["title"]) ?? "",
      videoUrl,
      videoRef: videoUrl,
      thumbnailUrl: str(r["thumbnail_url"]),
      durationSec: null,
      projectId: str(r["project_id"]),
      /* Step 6: the library row carries the credit ONLY if the
         record has somewhere to hold it — generated_clips has no
         credit column today (see the step-6 report: the persistent
         library carriage is the one piece waiting on a migration
         ruling), so rows answer without source_credit and this
         parses to no credit, honestly. The day the column lands,
         this reader picks it up with no further change. */
      ...finishedClipCreditFields(parseSourceCredit(r["source_credit"])),
    });
  }
  return out;
}

export async function listLibraryClips(fetchFn: ClipperFetch): Promise<FinishedClip[]> {
  const data = await callJson(fetchFn, GENERATED_CLIPS_PATH, { method: "GET" }, "Your clips couldn't load");
  return parseLibraryClips(data);
}

export async function saveClipToLibrary(
  fetchFn: ClipperFetch,
  clip: { title: string; videoUrl: string },
): Promise<void> {
  await callJson(
    fetchFn,
    GENERATED_CLIPS_PATH,
    { method: "POST", headers: JSON_HEADERS, body: JSON.stringify({ title: clip.title, videoUrl: clip.videoUrl }) },
    "The clip couldn't be saved to your library",
  );
}

/** The Shorts post copy's credit line (§5): pre-filled, from the
 *  credit the server stamped on the cut job — "source unknown" is
 *  never guessed at; a clip with no captured creator gets no credit
 *  line at all. */
export function clipperCreditLine(credit: { creatorName: string | null; sourceUrl: string | null } | null): string {
  if (!credit?.creatorName) return "";
  return credit.sourceUrl
    ? `Clip from ${credit.creatorName}'s stream — ${credit.sourceUrl}`
    : `Clip from ${credit.creatorName}'s stream`;
}

/** The Shorts door's copy pre-fill (step 6): exactly the credit
 *  line, in the field BEFORE the member edits — they can write
 *  their own words around it; the line is pre-filled, not locked. */
export function shortsCopyPrefill(clip: Pick<FinishedClip, "credit">): string {
  return clipperCreditLine(clip.credit);
}

export async function getMyProfileId(fetchFn: ClipperFetch): Promise<string | null> {
  const data = await callJson(fetchFn, MY_PROFILE_PATH, { method: "GET" }, "Your profile couldn't load");
  return str(data?.["id"]);
}

export async function postClipToShorts(
  fetchFn: ClipperFetch,
  profileId: string,
  clip: FinishedClip,
  /* The member's edited post copy. The Shorts door PRE-FILLS its
     copy field with shortsCopyPrefill(clip) — the credit line —
     before the member touches anything; what they leave in the
     field is what posts. Absent = the pre-fill itself. */
  copy?: string,
): Promise<void> {
  const body = buildShortPostBody({
    profileId,
    title: clip.title || "Clip",
    videoUrl: clip.videoUrl,
    thumbnailUrl: clip.thumbnailUrl,
    description: copy ?? clipperCreditLine(clip.credit),
    durationSec: clip.durationSec,
    publish: true,
  });
  await callJson(
    fetchFn,
    SHORTS_PATH,
    { method: "POST", headers: JSON_HEADERS, body: JSON.stringify(body) },
    "The short didn't post",
  );
}

/* ── Visual Vibes attach (the my-clips flow) + the export rail ──────── */

export function parseProjects(raw: unknown): ClipperProject[] {
  const rows = Array.isArray((raw as Record<string, unknown>)?.["projects"])
    ? ((raw as Record<string, unknown>)["projects"] as unknown[])
    : Array.isArray(raw)
      ? (raw as unknown[])
      : [];
  const out: ClipperProject[] = [];
  for (const row of rows) {
    if (!row || typeof row !== "object") continue;
    const r = row as Record<string, unknown>;
    const id = str(r["id"]);
    if (!id) continue;
    const output = (r["output_data"] ?? {}) as Record<string, unknown>;
    const sceneRows = Array.isArray(output["scenes"]) ? output["scenes"] : [];
    out.push({
      id,
      title: str(r["title"]) ?? "",
      scenes: sceneRows
        .map((s) => {
          const sc = (s ?? {}) as Record<string, unknown>;
          return {
            id: str(sc["id"]) ?? "",
            sceneNumber: num(sc["sceneNumber"]) ?? undefined,
            section: str(sc["section"]) ?? undefined,
          };
        })
        .filter((s) => s.id.length > 0),
    });
  }
  return out;
}

export async function listClipperProjects(fetchFn: ClipperFetch): Promise<ClipperProject[]> {
  const data = await callJson(fetchFn, PROJECTS_PATH, { method: "GET" }, "Your projects couldn't load");
  return parseProjects(data);
}

export async function attachClipToScene(
  fetchFn: ClipperFetch,
  projectId: string,
  clip: FinishedClip,
  scene: { id: string; sceneNumber?: number; section?: string },
): Promise<void> {
  const data = await callJson(
    fetchFn,
    `${PROJECTS_PATH}/${encodeURIComponent(projectId)}/scene-clip`,
    {
      method: "PATCH",
      headers: JSON_HEADERS,
      body: JSON.stringify({
        clipUrl: clip.videoUrl,
        clipId: clip.id,
        sceneId: scene.id,
        sceneNumber: scene.sceneNumber ?? null,
        sceneTitle: scene.section ?? null,
      }),
    },
    "The clip couldn't be attached",
  );
  if (data && data["success"] !== true) throw new Error(apiErrorMessage(data, "The clip couldn't be attached"));
}

/** Start an export of one clip from its project (the export rail
 *  renders a project's timeline; a single attached clip is the
 *  timeline). Branded (addWatermark) is free; clean costs 400 VB —
 *  the caller's confirmedFetch names the price from the registry,
 *  with the branded override at 0. Returns the job id to poll with
 *  lib/export-job-poll, or a direct URL on a synchronous answer. */
export async function startClipExport(
  fetchFn: ClipperFetch,
  projectId: string,
  clip: FinishedClip,
  branded: boolean,
): Promise<{ jobId: string | null; url: string | null } | null> {
  const data = await callJson(
    fetchFn,
    EXPORT_FINAL_VIDEO_PATH,
    {
      method: "POST",
      headers: JSON_HEADERS,
      body: JSON.stringify({
        projectId,
        clipUrls: [clip.videoUrl],
        aspectRatio: "9:16",
        addWatermark: branded,
        /* Step 6: the clip's source credit rides into the export —
           the rail stamps the credit line into the exported file's
           container metadata, separate from the watermark and the
           AI disclosure. Only a named credit rides; unknown / own
           content sends nothing. */
        ...(clip.credit?.creatorName
          ? { sourceCredit: { creatorName: clip.credit.creatorName, sourceUrl: clip.credit.sourceUrl } }
          : {}),
        quality: { enabled: true, resolution: "1080p", quality: 80, fps: 30, container: "mp4", codec: "h264" },
      }),
      ...(branded ? { overrideCost: 0, overrideFeature: "Export Final Video (branded — free)" } : {}),
    },
    "The export couldn't start",
  );
  if (data === null) return null;
  return { jobId: str(data["jobId"]), url: str(data["url"]) };
}
