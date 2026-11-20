/**
 * studio-board.ts — the data shaping behind the Studio Board
 * (NATIVE-PLAN §3.1: My Studio, the Create Wing's board).
 *
 * The station used to pull up the /dashboard hub. In-world it is a
 * board: the creator's projects as rows with one action —
 * Continue, which steps through into the Visual Vibes editor
 * seeded with that project (the step-through machinery the palace
 * already has; the seeding seam is lib/world/station-panel's
 * editorStepthroughSearch, used by the panel host). The old
 * /my-projects list folds in as this board's full project list.
 * Alongside the rows: a balance + streak strip, and the vault
 * characters as a portrait row (shaped by lib/world/characters —
 * reused, not re-derived).
 *
 * Endpoints (the dashboard's own, plan §1):
 *   GET /api/projects         (project rows, newest first)
 *   GET /api/credits/history  (recent VB activity for the strip)
 *   GET /api/bonus/status     (streak + bonus balance)
 *   GET /api/artist-vaults    (vault characters — characters.ts)
 *
 * P3-E additions (parity audit, Boards & management): the board's
 * widget family and the My Projects deeper tabs, each on the site's
 * own existing rail — nothing here invents a number:
 *   GET /api/challenges/weekly     (the weekly contest — games-lobby)
 *   GET /api/world/contests        (palace contests — contests.ts)
 *   GET /api/retention/away-digest (the dashboard's away digest)
 *   GET /api/retention/leaderboard (weekly board — treasury-quests)
 *   GET /api/sponsors/pipeline/deals  (the sponsor pipeline)
 *   GET /api/drafts                (the /my-projects drafts tab)
 *   GET /api/generated-clips       (the /my-projects clips tab)
 *   GET /api/generation-history    (the /my-projects history tab)
 */

/* ─── Project rows ────────────────────────────────────────────────── */

/* ─── Locale strings (stack100 locale unit 50) ─────────────────────
   Every words-bearing line this seam produces rides this bundle.
   The EN defaults are the seam's original wording verbatim, so an
   unbundled caller (and every existing pin) reads exactly what it
   read before; StudioBoard passes its bundle from the worldBoards
   catalog (sb* keys). Templates use {{name}} placeholders, filled
   by the seam's own .replace discipline. The two money lines
   (latestActivity, jackpotLine) state Visual Bucs amounts — their
   figures are interpolation only. */

export interface StudioBoardStrings {
  untitledProject: string;
  /** "Latest: {{action}} · {{amount}} VB" — MONEY: states a VB amount. */
  latestActivity: string;
  latestPlus: string;
  latestMinus: string;
  tabProjects: string;
  tabDrafts: string;
  tabClips: string;
  tabHistory: string;
  draftWorkflowVideo: string;
  draftWorkflowScratch: string;
  unsavedDraft: string;
  untitledClip: string;
  statusRefunded: string;
  statusSaved: string;
  statusSaveFailed: string;
  bowRaceLine: string;
  bowRaceWonSuffix: string;
  /** "{{name}}: {{prize}} VB jackpot live now" — MONEY: states a VB prize. */
  jackpotLine: string;
  sponsorFallback: string;
  moveFinishTitle: string;
  moveFinishSub: string;
  moveSponsorTitle: string;
  moveSponsorSub: string;
  moveDailyTitle: string;
  moveDailySub: string;
  moveTrendTitle: string;
  moveTrendSub: string;
}

export const STUDIO_BOARD_STRINGS_EN: StudioBoardStrings = {
  untitledProject: "Untitled project",
  latestActivity: "Latest: {{action}} · {{amount}} VB",
  latestPlus: "+{{amount}}",
  latestMinus: "−{{amount}}",
  tabProjects: "Projects",
  tabDrafts: "Drafts",
  tabClips: "Generated clips",
  tabHistory: "History",
  draftWorkflowVideo: "Video for my song",
  draftWorkflowScratch: "Start from scratch",
  unsavedDraft: "Unsaved draft",
  untitledClip: "Untitled clip",
  statusRefunded: "Refunded",
  statusSaved: "Saved",
  statusSaveFailed: "Save failed",
  bowRaceLine: "Bow Race: {{total}} of {{target}} bows",
  bowRaceWonSuffix: " — you won it",
  jackpotLine: "{{name}}: {{prize}} VB jackpot live now",
  sponsorFallback: "A sponsor",
  moveFinishTitle: "Finish “{{label}}”",
  moveFinishSub: "Pick it back up in the editor — Continue is on its row below.",
  moveSponsorTitle: "Follow up with {{name}}",
  moveSponsorSub: "Your freshest open sponsor deal.",
  moveDailyTitle: "Claim today's drop",
  moveDailySub: "Your daily drop is waiting at the Treasury counter.",
  moveTrendTitle: "See what's trending",
  moveTrendSub: "The Charts board shows what's climbing this week.",
};

export interface StudioProjectRow {
  id: string;
  /** Display label: the dashboard's own fallback chain — the
   *  project's title, else "artist — song", else its type. */
  label: string;
  projectType: string;
  createdAt: string | null;
  creditsUsed: number | null;
}

const isObj = (v: unknown): v is Record<string, unknown> =>
  !!v && typeof v === "object" && !Array.isArray(v);
const str = (v: unknown): string | null => (typeof v === "string" && v.trim() ? v.trim() : null);
const num = (v: unknown): number | null => (typeof v === "number" && Number.isFinite(v) ? v : null);

/** The dashboard's project label, verbatim: title first, then the
 *  artist/song pair, then the project type — never an empty row. */
export function studioProjectLabel(
  row: {
    title?: unknown;
    artist_name?: unknown;
    artistName?: unknown;
    song_title?: unknown;
    songTitle?: unknown;
    project_type?: unknown;
    projectType?: unknown;
  },
  strings: StudioBoardStrings = STUDIO_BOARD_STRINGS_EN,
): string {
  const title = str(row.title);
  if (title) return title;
  const pair = [str(row.artist_name ?? row.artistName), str(row.song_title ?? row.songTitle)]
    .filter(Boolean)
    .join(" — ");
  if (pair) return pair;
  return str(row.project_type ?? row.projectType) ?? strings.untitledProject;
}

/** Shape GET /api/projects into board rows. Server order is
 *  newest-first and is preserved; rows without a usable id are
 *  skipped (Continue needs the id to seed the editor). */
export function normalizeStudioProjects(
  payload: unknown,
  strings: StudioBoardStrings = STUDIO_BOARD_STRINGS_EN,
): StudioProjectRow[] {
  if (!isObj(payload) || !Array.isArray(payload["projects"])) return [];
  const out: StudioProjectRow[] = [];
  for (const row of payload["projects"]) {
    if (!isObj(row)) continue;
    const id = str(row["id"]);
    if (!id) continue;
    out.push({
      id,
      label: studioProjectLabel(row, strings),
      projectType: str(row["project_type"] ?? row["projectType"]) ?? "",
      createdAt: str(row["created_at"] ?? row["createdAt"]),
      creditsUsed: num(row["credits_used"] ?? row["creditsUsed"]),
    });
  }
  return out;
}

/* ─── The balance + streak strip ──────────────────────────────────── */

export interface StudioStrip {
  streak: number;
  bonusCredits: number;
  canClaimDaily: boolean;
}

/** Shape GET /api/bonus/status into the strip's streak half. Null
 *  when the payload carries no real streak — the strip then shows
 *  the balance alone rather than a guessed flame count. */
export function normalizeStudioStrip(payload: unknown): StudioStrip | null {
  if (!isObj(payload)) return null;
  const streak = num(payload["streak"]);
  if (streak === null) return null;
  return {
    streak,
    bonusCredits: num(payload["bonusCredits"]) ?? 0,
    canClaimDaily: payload["canClaimDaily"] === true,
  };
}

/** The strip's recent-activity line: the newest VB usage entry,
 *  in words ("Latest: Song generation · −400 VB"). Null when the
 *  history is empty or unreadable — the strip just omits it. */
export function latestActivityLine(
  creditsPayload: unknown,
  strings: StudioBoardStrings = STUDIO_BOARD_STRINGS_EN,
  locale: string = "en-US",
): string | null {
  if (!isObj(creditsPayload) || !Array.isArray(creditsPayload["usage"])) return null;
  for (const row of creditsPayload["usage"]) {
    if (!isObj(row)) continue;
    const action = str(row["action"]);
    const used = num(row["creditsUsed"]);
    if (!action || used === null) continue;
    const amount =
      used < 0
        ? strings.latestPlus.replace("{{amount}}", Math.abs(used).toLocaleString(locale))
        : used === 0
          ? "0"
          : strings.latestMinus.replace("{{amount}}", used.toLocaleString(locale));
    return strings.latestActivity.replace("{{action}}", action).replace("{{amount}}", amount);
  }
  return null;
}

/* ─── My Projects deeper tabs (P3-E) ────────────────────────────────
   The /my-projects page's own tabs, folded into this board: the
   project list above stays the first tab; drafts, generated clips
   and generation history ride their own rails (the same endpoints
   the page reads) and lazy-load when first opened. */

export type StudioProjectsTabId = "projects" | "drafts" | "clips" | "history";

export const STUDIO_PROJECT_TABS: readonly { id: StudioProjectsTabId; label: string }[] = [
  { id: "projects", label: STUDIO_BOARD_STRINGS_EN.tabProjects },
  { id: "drafts", label: STUDIO_BOARD_STRINGS_EN.tabDrafts },
  { id: "clips", label: STUDIO_BOARD_STRINGS_EN.tabClips },
  { id: "history", label: STUDIO_BOARD_STRINGS_EN.tabHistory },
];

/* Drafts — GET /api/drafts */

export interface StudioDraftRow {
  id: string;
  /** The page's own label chain: the draft's title, else the artist
   *  name typed into its form, else an honest "Unsaved draft". */
  label: string;
  workflowType: string;
  /** The page's plain name for the workflow, when it has one. */
  workflowLabel: string;
  updatedAt: string | null;
}

function draftWorkflowLabels(strings: StudioBoardStrings): Record<string, string> {
  return {
    "make-video": strings.draftWorkflowVideo,
    "song-and-video": strings.draftWorkflowScratch,
  };
}

/** Shape GET /api/drafts into board rows. Server order preserved;
 *  rows without an id are skipped (nothing could open them). */
export function normalizeStudioDrafts(
  payload: unknown,
  strings: StudioBoardStrings = STUDIO_BOARD_STRINGS_EN,
): StudioDraftRow[] {
  if (!isObj(payload) || !Array.isArray(payload["drafts"])) return [];
  const out: StudioDraftRow[] = [];
  for (const row of payload["drafts"]) {
    if (!isObj(row)) continue;
    const id = str(row["id"]);
    if (!id) continue;
    const workflowType = str(row["workflow_type"] ?? row["workflowType"]) ?? "";
    const data = isObj(row["draft_data"]) ? row["draft_data"] : isObj(row["draftData"]) ? row["draftData"] : null;
    const form = data && isObj(data["formValues"]) ? data["formValues"] : null;
    const label =
      str(row["title"]) ??
      (form ? str(form["artistName"]) : null) ??
      strings.unsavedDraft;
    out.push({
      id,
      label,
      workflowType,
      workflowLabel: draftWorkflowLabels(strings)[workflowType] ?? workflowType,
      updatedAt: str(row["updated_at"] ?? row["updatedAt"]),
    });
  }
  return out;
}

/* Generated clips — GET /api/generated-clips */

export interface StudioClipRow {
  id: string;
  /** Title first, then the prompt that made it, then an honest
   *  fallback — the page's own row fields. */
  label: string;
  status: string;
  hasVideo: boolean;
  createdAt: string | null;
  /** The clip's own media + lineage, carried for the row actions
   *  (B-09): publish / share / attach all ride the video URL, and
   *  attach pre-selects the clip's own project + scene, exactly as
   *  the My Clips page's AttachModal does. */
  videoUrl: string | null;
  thumbnailUrl: string | null;
  projectId: string | null;
  sceneId: string | null;
}

/** Shape GET /api/generated-clips into board rows. */
export function normalizeStudioClips(
  payload: unknown,
  strings: StudioBoardStrings = STUDIO_BOARD_STRINGS_EN,
): StudioClipRow[] {
  if (!isObj(payload) || !Array.isArray(payload["clips"])) return [];
  const out: StudioClipRow[] = [];
  for (const row of payload["clips"]) {
    if (!isObj(row)) continue;
    const id = str(row["id"]);
    if (!id) continue;
    out.push({
      id,
      label: str(row["title"]) ?? str(row["prompt"]) ?? strings.untitledClip,
      status: str(row["status"]) ?? "",
      hasVideo: !!str(row["video_url"] ?? row["videoUrl"]),
      createdAt: str(row["created_at"] ?? row["createdAt"]),
      videoUrl: str(row["video_url"] ?? row["videoUrl"]),
      thumbnailUrl: str(row["thumbnail_url"] ?? row["thumbnailUrl"]),
      projectId: str(row["project_id"] ?? row["projectId"]),
      sceneId: str(row["scene_id"] ?? row["sceneId"]),
    });
  }
  return out;
}

/* ─── Clip row actions (Stack 50 Wave 3, B-09) ──────────────────────
   The My Clips page's per-clip doors, on the page's own rails:
     DELETE /api/generated-clips/:id            (the page's delete)
     POST   /api/showcase/publish               (PublishToShowcase)
     POST   /api/review-links                   (ShareForReview)
     PATCH  /api/projects/:id/scene-clip        (the AttachModal)
     POST   /api/seo-score                      (the SeoScoreModal —
             its payload/result shaping is lib/world/hook-desk's,
             the diagnostics bench's own seam, reused not re-derived)
     POST   /api/extract-audio                  (Wave 4 B4-06 — the
             card's paid MP3 pull, confirmed at the page's 50 VB)
     GET    /api/review-links/mine              (Wave 4 B4-07 — the
     PATCH  /api/review-links/:id                feedback inbox: the
             badge's receiving half, mark_seen + regenerate)
   Publish-to-profile is the page's deep link (lib/publish-protocol)
   offered as an explicit new-tab transfer — the palace's sanctioned
   door for a page flow. */

/** A row leaves the board only after the server confirms the
 *  delete — this is the whole update: filter the confirmed id. */
export function removeStudioClip(rows: readonly StudioClipRow[], id: string): StudioClipRow[] {
  return rows.filter((r) => r.id !== id);
}

/** ShareForReview's create body with the component's own defaults:
 *  the 14-day expiry, no password. Null when the title is blank —
 *  the page refuses the same way (review.titleRequired). */
export function buildClipReviewLinkPayload(
  clip: Pick<StudioClipRow, "videoUrl" | "id">,
  title: string,
): { videoUrl: string; title: string; sourceType: "clip"; sourceId: string; expiresInDays: number; password: null } | null {
  const trimmed = title.trim();
  if (!trimmed || !clip.videoUrl) return null;
  return {
    videoUrl: clip.videoUrl,
    title: trimmed,
    sourceType: "clip",
    sourceId: clip.id,
    expiresInDays: 14,
    password: null,
  };
}

/** The created link's path out of POST /api/review-links' answer
 *  ({ url: "/review/<token>" }) — null when the answer carries no
 *  usable path, so the board never renders a phantom link. */
export function parseReviewLinkPath(payload: unknown): string | null {
  if (!isObj(payload)) return null;
  const url = str(payload["url"]);
  return url && url.startsWith("/") ? url : null;
}

/* Extract Audio (Stack 50 Wave 4, B4-06) — the My Clips card's
   paid utility, on the page's own rail and price:
     POST /api/extract-audio  { videoUrl, format: "mp3" } → { url }
   The page rides confirmedFetch with overrideCost 50 (the
   rail's registry price in Visual Bucs); the board rides the
   same confirmed seam with the same override, and the answer's
   url becomes the MP3 download link on the row. */

export const EXTRACT_AUDIO_PATH = "/api/extract-audio";
export const EXTRACT_AUDIO_COST_VB = 50;

/** The page's extract body, verbatim. Null when the clip has no
 *  video — there is nothing to pull audio from. */
export function buildExtractAudioPayload(
  clip: Pick<StudioClipRow, "videoUrl">,
): { videoUrl: string; format: "mp3" } | null {
  if (!clip.videoUrl) return null;
  return { videoUrl: clip.videoUrl, format: "mp3" };
}

/** The extracted MP3's URL out of the rail's answer — null when
 *  the answer carries none, so the row never offers a download
 *  that isn't there. */
export function parseExtractAudioUrl(payload: unknown): string | null {
  if (!isObj(payload)) return null;
  return str(payload["url"]);
}

/* Review feedback inbox (Stack 50 Wave 4, B4-07) — the receiving
   half of the review links the board already sends (B-09). The
   2D surface is ShareForReview's ReviewFeedbackBadge on the
   My Clips card, on the badge's own rails:
     GET   /api/review-links/mine?sourceType=clip&sourceId=<id>
     PATCH /api/review-links/:id  { action: "mark_seen" }
     PATCH /api/review-links/:id  { action: "regenerate" }
   The (sourceType, sourceId) lookup is the badge's own
   rotation-proof match — clip storage URLs rotate, the source
   pair does not. The regenerate answer carries the fresh link's
   path in the same { url } shape parseReviewLinkPath reads. */

export interface StudioReviewComment {
  id: string;
  name: string;
  timestampSec: number;
  text: string;
  createdAt: string | null;
}

export interface StudioReviewLink {
  id: string;
  title: string;
  status: string;
  commentCount: number;
  newCommentCount: number;
  latestComments: StudioReviewComment[];
}

/** The badge's mine-read for one clip: the rotation-proof
 *  source pair, exactly as the badge builds it. */
export function buildReviewLinksMinePath(clip: Pick<StudioClipRow, "id">): string {
  return `/api/review-links/mine?sourceType=clip&sourceId=${encodeURIComponent(clip.id)}`;
}

/** Shape GET /api/review-links/mine into inbox rows. Null when
 *  the payload carries no links array at all — a failed read,
 *  never an invented "no feedback"; rows without an id drop,
 *  bent comments drop, counts fall back to the comments that
 *  actually parsed. */
export function parseReviewLinksMine(payload: unknown): StudioReviewLink[] | null {
  if (!isObj(payload) || !Array.isArray(payload["links"])) return null;
  const out: StudioReviewLink[] = [];
  for (const row of payload["links"]) {
    if (!isObj(row)) continue;
    const id = str(row["id"]);
    if (!id) continue;
    const comments: StudioReviewComment[] = [];
    if (Array.isArray(row["latestComments"])) {
      for (const c of row["latestComments"]) {
        if (!isObj(c)) continue;
        const cid = str(c["id"]);
        if (!cid) continue;
        comments.push({
          id: cid,
          name: str(c["name"]) ?? "",
          timestampSec: num(c["timestampSec"]) ?? 0,
          text: str(c["text"]) ?? "",
          createdAt: str(c["createdAt"]),
        });
      }
    }
    out.push({
      id,
      title: str(row["title"]) ?? "",
      status: str(row["status"]) ?? "open",
      commentCount: num(row["commentCount"]) ?? comments.length,
      newCommentCount: num(row["newCommentCount"]) ?? 0,
      latestComments: comments,
    });
  }
  return out;
}

/** Mark-seen, the badge's own optimistic update: the opened
 *  link's new-count zeroes; every other link is untouched. */
export function markReviewLinkSeen(
  links: readonly StudioReviewLink[],
  id: string,
): StudioReviewLink[] {
  return links.map((l) => (l.id === id ? { ...l, newCommentCount: 0 } : l));
}

/** A comment timestamp the way the badge prints it (m:ss, or
 *  h:mm:ss past the hour) — the chip that seeks the player. */
export function formatReviewTimestamp(sec: number): string {
  const s = Math.max(0, Math.floor(sec));
  const m = Math.floor(s / 60);
  const h = Math.floor(m / 60);
  const mm = h > 0 ? String(m % 60).padStart(2, "0") : String(m);
  return `${h > 0 ? `${h}:` : ""}${mm}:${String(s % 60).padStart(2, "0")}`;
}

export interface ClipAttachScene {
  id: string;
  sceneNumber: number | null;
  section: string | null;
}

export interface ClipAttachProject {
  id: string;
  title: string;
  scenes: ClipAttachScene[];
}

/** The AttachModal's project read (GET /api/projects): every
 *  project rides, scenes shaped from output_data — the modal shows
 *  ALL projects and lets the server handle scenes-missing. Rows
 *  without an id drop; a payload with no projects array is null
 *  (a failed read), never an invented "no projects". */
export function parseClipAttachProjects(payload: unknown): ClipAttachProject[] | null {
  if (!isObj(payload) || !Array.isArray(payload["projects"])) return null;
  const out: ClipAttachProject[] = [];
  for (const row of payload["projects"]) {
    if (!isObj(row)) continue;
    const id = str(row["id"]);
    if (!id) continue;
    const output = isObj(row["output_data"]) ? row["output_data"] : null;
    const rawScenes = output && Array.isArray(output["scenes"]) ? output["scenes"] : [];
    const scenes: ClipAttachScene[] = [];
    for (const s of rawScenes) {
      if (!isObj(s)) continue;
      const sceneId = str(s["id"]);
      if (!sceneId) continue;
      scenes.push({
        id: sceneId,
        sceneNumber: typeof s["sceneNumber"] === "number" && Number.isFinite(s["sceneNumber"]) ? s["sceneNumber"] : null,
        section: str(s["section"]),
      });
    }
    out.push({ id, title: str(row["title"]) ?? "", scenes });
  }
  return out;
}

/** The AttachModal's preselect rule: the clip's own project, and
 *  in it the clip's own scene — a stale scene_id falls back to the
 *  project's last scene (the modal's index guess), never to a
 *  scene from another project. */
export function preselectClipAttach(
  projects: readonly ClipAttachProject[],
  clip: Pick<StudioClipRow, "projectId" | "sceneId">,
): { project: ClipAttachProject; scene: ClipAttachScene | null } | null {
  if (!clip.projectId) return null;
  const project = projects.find((p) => p.id === clip.projectId);
  if (!project) return null;
  let scene: ClipAttachScene | null = null;
  if (clip.sceneId) {
    scene = project.scenes.find((s) => s.id === clip.sceneId) ?? project.scenes[project.scenes.length - 1] ?? null;
  }
  return { project, scene };
}

/** PATCH /api/projects/:id/scene-clip — the AttachModal's exact
 *  body. */
export function buildClipAttachPayload(
  clip: Pick<StudioClipRow, "videoUrl" | "id">,
  scene: ClipAttachScene,
): { clipUrl: string; clipId: string; sceneId: string; sceneNumber: number | null; sceneTitle: string | null } | null {
  if (!clip.videoUrl) return null;
  return {
    clipUrl: clip.videoUrl,
    clipId: clip.id,
    sceneId: scene.id,
    sceneNumber: scene.sceneNumber,
    sceneTitle: scene.section,
  };
}

/** The attach answer: success is the rail's own word — anything
 *  else (including a 200 without it) is no attach at all. */
export function parseClipAttachResult(payload: unknown): { index: number; section: string | null } | null {
  if (!isObj(payload) || payload["success"] !== true) return null;
  const scene = isObj(payload["scene"]) ? payload["scene"] : null;
  return {
    index: scene && typeof scene["index"] === "number" && Number.isFinite(scene["index"]) ? scene["index"] : 0,
    section: scene ? str(scene["section"]) : null,
  };
}

/* Generation history — GET /api/generation-history */

export interface StudioHistoryRow {
  id: string;
  label: string;
  generationType: string;
  creditsUsed: number | null;
  saveStatus: string;
  refunded: boolean;
  createdAt: string | null;
}

/** Shape GET /api/generation-history into board rows. The label
 *  rides the row's own action label, else the artist — song pair,
 *  else the generation type (studioProjectLabel's chain). */
export function normalizeStudioHistory(
  payload: unknown,
  strings: StudioBoardStrings = STUDIO_BOARD_STRINGS_EN,
): StudioHistoryRow[] {
  if (!isObj(payload) || !Array.isArray(payload["history"])) return [];
  const out: StudioHistoryRow[] = [];
  for (const row of payload["history"]) {
    if (!isObj(row)) continue;
    const id = str(row["id"]);
    if (!id) continue;
    const generationType = str(row["generation_type"] ?? row["generationType"]) ?? "";
    const label =
      str(row["action_label"] ?? row["actionLabel"]) ??
      studioProjectLabel(
        {
          artist_name: row["artist_name"],
          song_title: row["song_title"],
          project_type: generationType,
        },
        strings,
      );
    out.push({
      id,
      label,
      generationType,
      creditsUsed: num(row["credits_used"] ?? row["creditsUsed"]),
      saveStatus: str(row["save_status"] ?? row["saveStatus"]) ?? "",
      refunded: row["refunded"] === true,
      createdAt: str(row["created_at"] ?? row["createdAt"]),
    });
  }
  return out;
}

/** The one status word a history row wears, in the page's own
 *  terms — a refund outranks the save state (the page marks both;
 *  the board row carries one honest word). Null when the row has
 *  nothing to report. */
export function historyStatusWord(
  row: Pick<StudioHistoryRow, "saveStatus" | "refunded">,
  strings: StudioBoardStrings = STUDIO_BOARD_STRINGS_EN,
): string | null {
  if (row.refunded) return strings.statusRefunded;
  if (row.saveStatus === "saved") return strings.statusSaved;
  if (row.saveStatus === "save_failed") return strings.statusSaveFailed;
  return null;
}

/* ─── The widget family (P3-E) ──────────────────────────────────────
   Five widgets join the board: challenges & contests, the away
   digest, the weekly leaderboard (shaped in treasury-quests —
   reused), the sponsor pipeline, and next moves. Each widget's
   shaping lives here; each reads its own rail and degrades alone. */

/* The away digest — GET /api/retention/away-digest.
   The rail answers {show:false, reason} for most visits — those
   are honest states, not errors: the digest is off in settings,
   this is a first visit, or nothing has piled up yet. Only a
   {show:true} payload carries lines, and every line below is
   built from the payload's own fields, verbatim counts. */

type StudioDigestState = "off" | "first-visit" | "recent" | "ready";

export interface StudioDigest {
  state: StudioDigestState;
  hoursAway: number | null;
  completedJobs: number;
  failedJobs: number;
  newProjectLabels: string[];
  bowRaceLine: string | null;
  jackpotLine: string | null;
  streakDays: number | null;
}

export function normalizeStudioDigest(
  payload: unknown,
  strings: StudioBoardStrings = STUDIO_BOARD_STRINGS_EN,
  locale: string = "en-US",
): StudioDigest | null {
  if (!isObj(payload)) return null;
  const base: StudioDigest = {
    state: "recent",
    hoursAway: num(payload["hoursAway"]),
    completedJobs: 0,
    failedJobs: 0,
    newProjectLabels: [],
    bowRaceLine: null,
    jackpotLine: null,
    streakDays: null,
  };
  if (payload["show"] !== true) {
    const reason = str(payload["reason"]);
    if (reason === "disabled") return { ...base, state: "off" };
    if (reason === "first-visit") return { ...base, state: "first-visit" };
    return base;
  }
  const jobs = Array.isArray(payload["completedJobs"]) ? payload["completedJobs"] : [];
  const labels: string[] = [];
  if (Array.isArray(payload["newProjects"])) {
    for (const p of payload["newProjects"]) {
      if (!isObj(p)) continue;
      labels.push(
        studioProjectLabel({ title: p["title"], project_type: p["projectType"] ?? p["project_type"] }, strings),
      );
    }
  }
  let bowRaceLine: string | null = null;
  if (isObj(payload["bowRace"])) {
    const total = num(payload["bowRace"]["totalBows"]);
    const target = num(payload["bowRace"]["target"]);
    if (total !== null && target !== null) {
      bowRaceLine = strings.bowRaceLine
        .replace("{{total}}", total.toLocaleString(locale))
        .replace("{{target}}", target.toLocaleString(locale));
      if (payload["bowRace"]["youWon"] === true) bowRaceLine += strings.bowRaceWonSuffix;
    }
  }
  let jackpotLine: string | null = null;
  if (isObj(payload["jackpot"])) {
    const name = str(payload["jackpot"]["name"]);
    const prize = num(payload["jackpot"]["prizeCredits"]);
    if (name && prize !== null)
      jackpotLine = strings.jackpotLine.replace("{{name}}", name).replace("{{prize}}", prize.toLocaleString(locale));
  }
  let streakDays: number | null = null;
  if (isObj(payload["streak"])) {
    const current = num(payload["streak"]["currentStreak"]);
    if (current !== null && current > 0) streakDays = current;
  }
  return {
    ...base,
    state: "ready",
    completedJobs: jobs.length,
    failedJobs: num(payload["failedJobs"]) ?? 0,
    newProjectLabels: labels,
    bowRaceLine,
    jackpotLine,
    streakDays,
  };
}

/* The sponsor pipeline — GET /api/sponsors/pipeline/deals.
   The derivation is the dashboard's own, mirrored exactly: a deal
   is active until its stage closes it (paid / lost / rejected /
   dead), the pipeline total is the active deals' value in whole
   dollars, and the next deal to touch is the freshest active one. */

export interface SponsorPipeline {
  activeCount: number;
  pipelineDollars: number;
  next: { sponsorName: string; stage: string } | null;
}

const SPONSOR_CLOSED_STAGES: readonly string[] = ["paid", "lost", "rejected", "dead"];

export function normalizeSponsorPipeline(
  payload: unknown,
  strings: StudioBoardStrings = STUDIO_BOARD_STRINGS_EN,
): SponsorPipeline | null {
  const deals = Array.isArray(payload)
    ? payload
    : isObj(payload) && Array.isArray(payload["deals"])
      ? payload["deals"]
      : null;
  if (!deals) return null;
  const active: { sponsorName: string; stage: string; cents: number; updatedAt: string }[] = [];
  for (const row of deals) {
    if (!isObj(row)) continue;
    const stage = str(row["stage"]) ?? "";
    if (SPONSOR_CLOSED_STAGES.includes(stage.toLowerCase())) continue;
    active.push({
      sponsorName: str(row["sponsorName"]) ?? strings.sponsorFallback,
      stage,
      cents: num(row["dealValueCents"]) ?? 0,
      updatedAt: str(row["updatedAt"]) ?? "",
    });
  }
  const cents = active.reduce((sum, d) => sum + d.cents, 0);
  const next = [...active].sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))[0] ?? null;
  return {
    activeCount: active.length,
    pipelineDollars: Math.round(cents / 100),
    next: next ? { sponsorName: next.sponsorName, stage: next.stage } : null,
  };
}

/* Challenges & contests — a summary over rails shaped elsewhere:
   the weekly contest (games-lobby's parseWeeklyContest) and the
   palace contests (contests.ts normalizeContests). A contest is
   live while its phase is announced, open or judging; the next
   one to close is the soonest live deadline. */

export interface StudioContestSummary {
  liveCount: number;
  nextTitle: string | null;
  nextEndsAt: string | null;
}

export function summarizeContests(
  contests: readonly import("./contests").WorldContest[],
): StudioContestSummary {
  const live = contests.filter(
    (c) => c.phase === "announced" || c.phase === "open" || c.phase === "judging",
  );
  const next = [...live]
    .filter((c) => !!c.endsAt)
    .sort((a, b) => a.endsAt.localeCompare(b.endsAt))[0];
  return {
    liveCount: live.length,
    nextTitle: next ? next.title : null,
    nextEndsAt: next ? next.endsAt : null,
  };
}

/* Next moves — the dashboard's rule-based derivation, shaped from
   real state only. The dashboard always offers: finish your
   latest project, and its money section names the next sponsor
   follow-up; the board adds the daily claim when the strip says
   it's waiting, and the trending look the dashboard offers
   unconditionally. At most three moves, in that order. */

interface StudioNextMove {
  kind: "finish" | "sponsor" | "daily" | "trend";
  title: string;
  sub: string;
  /** Set only on the finish move — the board's Continue seam. */
  projectId: string | null;
}

export function studioNextMoves(
  input: {
    latestProject: { id: string; label: string } | null;
    sponsorNextName: string | null;
    canClaimDaily: boolean;
  },
  strings: StudioBoardStrings = STUDIO_BOARD_STRINGS_EN,
): StudioNextMove[] {
  const moves: StudioNextMove[] = [];
  if (input.latestProject) {
    moves.push({
      kind: "finish",
      title: strings.moveFinishTitle.replace("{{label}}", input.latestProject.label),
      sub: strings.moveFinishSub,
      projectId: input.latestProject.id,
    });
  }
  if (input.sponsorNextName) {
    moves.push({
      kind: "sponsor",
      title: strings.moveSponsorTitle.replace("{{name}}", input.sponsorNextName),
      sub: strings.moveSponsorSub,
      projectId: null,
    });
  }
  if (input.canClaimDaily) {
    moves.push({
      kind: "daily",
      title: strings.moveDailyTitle,
      sub: strings.moveDailySub,
      projectId: null,
    });
  }
  moves.push({
    kind: "trend",
    title: strings.moveTrendTitle,
    sub: strings.moveTrendSub,
    projectId: null,
  });
  return moves.slice(0, 3);
}
