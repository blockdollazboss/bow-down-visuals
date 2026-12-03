import { useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { Briefcase, Check, Clock, Copy, Crown, Flame, Link2, ListChecks, Loader2, MailOpen, MessageSquare, Music2, Play, Rocket, Send, Share2, Target, Trash2, Trophy } from "lucide-react";
import { useAuth } from "@/contexts/AuthContext";
import { apiErrorMessage, plainErrorText } from "@/lib/api-error";
import { useConfirmedApi } from "@/hooks/use-confirmed-api";
import { buildPublishUrl } from "@/lib/publish-protocol";
import { buildShowcasePublishPayload, showcaseSlugOfResponse } from "@/lib/world/create-desks";
import {
  SEO_SCORE_PATH, buildSeoScorePayload, seoScoreOfResponse, seoScoreReady,
  type SeoScoreResult,
} from "@/lib/world/hook-desk";
import { balanceComposition } from "@/lib/balance";
import { TemporaryBucsNote } from "@/components/BalanceBreakdown";
import {
  NativeBoard,
  NativeBoardRow,
  NativeCard,
  NativeEmptyState,
  NativeErrorState,
  NativeLoadingState,
} from "@/components/world/native";
import {
  buildClipAttachPayload,
  buildClipReviewLinkPayload,
  buildExtractAudioPayload,
  buildReviewLinksMinePath,
  EXTRACT_AUDIO_COST_VB,
  EXTRACT_AUDIO_PATH,
  formatReviewTimestamp,
  historyStatusWord,
  markReviewLinkSeen,
  latestActivityLine,
  normalizeSponsorPipeline,
  normalizeStudioClips,
  normalizeStudioDigest,
  normalizeStudioDrafts,
  normalizeStudioHistory,
  normalizeStudioProjects,
  normalizeStudioStrip,
  parseClipAttachProjects,
  parseClipAttachResult,
  parseExtractAudioUrl,
  parseReviewLinkPath,
  parseReviewLinksMine,
  preselectClipAttach,
  removeStudioClip,
  studioNextMoves,
  summarizeContests,
  STUDIO_PROJECT_TABS,
  type ClipAttachProject,
  type StudioBoardStrings,
  type StudioReviewLink,
  type SponsorPipeline,
  type StudioClipRow,
  type StudioContestSummary,
  type StudioDigest,
  type StudioDraftRow,
  type StudioHistoryRow,
  type StudioProjectRow,
  type StudioProjectsTabId,
  type StudioStrip,
} from "@/lib/world/studio-board";
import {
  characterMonogram,
  fetchVaultCharacters,
  type VaultCharacter,
} from "@/lib/world/characters";
import { parseWeeklyContest, type WeeklyContest } from "@/lib/world/games-lobby";
import { normalizeContests } from "@/lib/world/contests";
import { normalizeLeaderboard, type Leaderboard } from "@/lib/world/treasury-quests";
import { CreatorProfileCreateCard } from "@/components/world/native/CreatorProfileCreate";
import ContestHubWidget from "@/components/challenges/ContestHubWidget";
import { First100FansCard } from "@/components/First100FansCard";
import SponsorPipelinePanel from "@/components/wave8/SponsorPipeline";
import { PageDesignerBench } from "@/components/world/native/PageDesignerBench";
import { AlbumsDesk } from "@/components/world/native/AlbumsDesk";
import { SponsorDepthDesk } from "@/components/world/native/SponsorDepthDesk";
import { BooksDesk } from "@/components/world/native/BooksDesk";

/* ─── StudioBoard — My Studio as a palace board (NATIVE-PLAN §3.1) ───
   The Create Wing's studio door, rebuilt in-world: your projects
   as board rows (GET /api/projects — the board's full list IS the
   old /my-projects fold-in), a balance + streak strip, and your
   vault characters as a portrait row. A row's one action is
   Continue: the host steps through into the Visual Vibes editor
   seeded with that project (the editorStepthroughSearch machinery
   in the panel host) — you step into the workbench, still inside
   the palace, and Return brings you back to this board. The strip
   and the portraits are secondary rails: each degrades quietly
   rather than taking the project list down with it.

   P3-E (parity audit) adds the dashboard's widget family and the
   /my-projects deeper tabs. Every widget reads the site's own
   rail (challenges/contests, the away digest, the weekly
   leaderboard, sponsor deals) and degrades alone; next moves are
   the dashboard's rule-based derivation from the board's real
   state. The deeper tabs — drafts, generated clips, generation
   history — lazy-load on first open from the page's own rails. */

const PROJECT_CAP = 25;
const WIDGET_ROW_CAP = 5;

function fmtDate(iso: string | null, locale: string): string {
  if (!iso) return "";
  const d = new Date(iso);
  return Number.isNaN(d.getTime())
    ? ""
    : d.toLocaleDateString(locale, { month: "short", day: "numeric", year: "numeric" });
}

export interface StudioBoardProps {
  isLight: boolean;
  /** Step through into the editor seeded with this project. */
  onContinueProject: (projectId: string) => void;
}

interface ChallengesState {
  weekly: WeeklyContest | null;
  /** False when the weekly rail itself didn't answer — the card
   *  then says "couldn't be read", never "no contest". */
  weeklyKnown: boolean;
  summary: StudioContestSummary;
}

/** One lazy tab's read: rows land once, a failure is retryable,
 *  and "not asked yet" (null) is distinct from "answered empty". */
interface TabState<T> {
  rows: T[] | null;
  failed: boolean;
}

const TAB_IDLE = { rows: null, failed: false } as const;

export function StudioBoard({ isLight, onContinueProject }: StudioBoardProps) {
  const { t: tr, i18n } = useTranslation();
  const { profile, getAccessToken } = useAuth();
  const { confirmedFetch } = useConfirmedApi();

  /* The seam bundle: every words-bearing line studio-board.ts
     produces, in the walker's language (worldBoards sb* keys). */
  const sbStrings: StudioBoardStrings = {
    untitledProject: tr("worldBoards.sbUntitledProject"),
    latestActivity: tr("worldBoards.sbLatestActivity"),
    latestPlus: tr("worldBoards.sbLatestPlus"),
    latestMinus: tr("worldBoards.sbLatestMinus"),
    tabProjects: tr("worldBoards.sbTabProjects"),
    tabDrafts: tr("worldBoards.sbTabDrafts"),
    tabClips: tr("worldBoards.sbTabClips"),
    tabHistory: tr("worldBoards.sbTabHistory"),
    draftWorkflowVideo: tr("worldBoards.sbDraftWorkflowVideo"),
    draftWorkflowScratch: tr("worldBoards.sbDraftWorkflowScratch"),
    unsavedDraft: tr("worldBoards.sbUnsavedDraft"),
    untitledClip: tr("worldBoards.sbUntitledClip"),
    statusRefunded: tr("worldBoards.sbStatusRefunded"),
    statusSaved: tr("worldBoards.sbStatusSaved"),
    statusSaveFailed: tr("worldBoards.sbStatusSaveFailed"),
    bowRaceLine: tr("worldBoards.sbBowRaceLine"),
    bowRaceWonSuffix: tr("worldBoards.sbBowRaceWonSuffix"),
    jackpotLine: tr("worldBoards.sbJackpotLine"),
    sponsorFallback: tr("worldBoards.sbSponsorFallback"),
    moveFinishTitle: tr("worldBoards.sbMoveFinishTitle"),
    moveFinishSub: tr("worldBoards.sbMoveFinishSub"),
    moveSponsorTitle: tr("worldBoards.sbMoveSponsorTitle"),
    moveSponsorSub: tr("worldBoards.sbMoveSponsorSub"),
    moveDailyTitle: tr("worldBoards.sbMoveDailyTitle"),
    moveDailySub: tr("worldBoards.sbMoveDailySub"),
    moveTrendTitle: tr("worldBoards.sbMoveTrendTitle"),
    moveTrendSub: tr("worldBoards.sbMoveTrendSub"),
  };

  const tabLabel = (id: StudioProjectsTabId): string => {
    switch (id) {
      case "drafts":
        return tr("worldBoards.sbTabDrafts");
      case "clips":
        return tr("worldBoards.sbTabClips");
      case "history":
        return tr("worldBoards.sbTabHistory");
      default:
        return tr("worldBoards.sbTabProjects");
    }
  };
  const [projects, setProjects] = useState<StudioProjectRow[] | null>(null);
  const [projectsFailed, setProjectsFailed] = useState(false);
  const [strip, setStrip] = useState<StudioStrip | null>(null);
  const [activity, setActivity] = useState<string | null>(null);
  const [characters, setCharacters] = useState<VaultCharacter[] | null>(null);
  const [tick, setTick] = useState(0);

  /* The widget family — undefined = the rail hasn't answered (the
     card stays hidden), null = it answered unreadable (also
     hidden), a value = render, empty states included. */
  const [challenges, setChallenges] = useState<ChallengesState | null | undefined>(undefined);
  const [digest, setDigest] = useState<StudioDigest | null | undefined>(undefined);
  const [leaderboard, setLeaderboard] = useState<Leaderboard | null | undefined>(undefined);
  const [pipeline, setPipeline] = useState<SponsorPipeline | null | undefined>(undefined);

  /* The deeper tabs. */
  const [tab, setTab] = useState<StudioProjectsTabId>("projects");
  const [drafts, setDrafts] = useState<TabState<StudioDraftRow>>(TAB_IDLE);
  const [clips, setClips] = useState<TabState<StudioClipRow>>(TAB_IDLE);
  const [history, setHistory] = useState<TabState<StudioHistoryRow>>(TAB_IDLE);

  const authHeaders = async (): Promise<Record<string, string>> => {
    const token = await getAccessToken().catch(() => null);
    return token ? { Authorization: `Bearer ${token}` } : {};
  };

  /* The projects are the board's core: a failed read is the honest
     error state, never an empty-looking studio. */
  useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        const res = await fetch("/api/projects", { headers: await authHeaders() });
        if (!res.ok) throw new Error("projects");
        if (!cancelled) {
          setProjects(normalizeStudioProjects(await res.json(), sbStrings));
          setProjectsFailed(false);
        }
      } catch {
        if (!cancelled) setProjectsFailed(true);
      }
    })();
    return () => {
      cancelled = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [tick]);

  /* The strip: streak (bonus/status) + latest activity
     (credits/history). Quietly absent when the rails don't answer. */
  useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        const headers = await authHeaders();
        const [bonusRes, creditsRes] = await Promise.all([
          fetch("/api/bonus/status", { headers }),
          fetch("/api/credits/history", { headers }),
        ]);
        if (cancelled) return;
        if (bonusRes.ok) setStrip(normalizeStudioStrip(await bonusRes.json()));
        if (creditsRes.ok) setActivity(latestActivityLine(await creditsRes.json(), sbStrings, i18n.language));
      } catch {
        /* the strip is a rail, not the board — silence is honest */
      }
    })();
    return () => {
      cancelled = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [tick]);

  /* The vault portrait row (the picker's own shaping, reused). */
  useEffect(() => {
    let cancelled = false;
    fetchVaultCharacters(getAccessToken)
      .then((rows) => {
        if (!cancelled) setCharacters(rows);
      })
      .catch(() => {
        if (!cancelled) setCharacters([]);
      });
    return () => {
      cancelled = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [tick]);

  /* The widget family: four rails, four independent reads — one
     dead rail costs its own card and nothing else. */
  useEffect(() => {
    let cancelled = false;
    (async () => {
      const headers = await authHeaders();
      const jobs: Promise<void>[] = [
        (async () => {
          try {
            const [weeklyRes, contestsRes] = await Promise.all([
              fetch("/api/challenges/weekly", { headers }),
              fetch("/api/world/contests", { headers }),
            ]);
            if (cancelled || (!weeklyRes.ok && !contestsRes.ok)) return;
            const weekly = weeklyRes.ok ? parseWeeklyContest(await weeklyRes.json()).weekly : null;
            const contests = contestsRes.ok ? normalizeContests(await contestsRes.json()) : [];
            setChallenges({ weekly, weeklyKnown: weeklyRes.ok, summary: summarizeContests(contests) });
          } catch {
            /* this widget degrades alone */
          }
        })(),
        (async () => {
          try {
            const res = await fetch("/api/retention/away-digest", { headers });
            if (!cancelled && res.ok) setDigest(normalizeStudioDigest(await res.json(), sbStrings, i18n.language));
          } catch {
            /* this widget degrades alone */
          }
        })(),
        (async () => {
          try {
            const res = await fetch("/api/retention/leaderboard", { headers });
            if (!cancelled && res.ok) setLeaderboard(normalizeLeaderboard(await res.json()));
          } catch {
            /* this widget degrades alone */
          }
        })(),
        (async () => {
          try {
            const res = await fetch("/api/sponsors/pipeline/deals", { headers });
            if (!cancelled && res.ok) setPipeline(normalizeSponsorPipeline(await res.json(), sbStrings));
          } catch {
            /* this widget degrades alone */
          }
        })(),
      ];
      await Promise.allSettled(jobs);
    })();
    return () => {
      cancelled = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [tick]);

  /* Lazy tab loaders — each fires the first time its tab opens
     (and again only on its own retry). */
  const loadDrafts = async () => {
    try {
      const res = await fetch("/api/drafts", { headers: await authHeaders() });
      if (!res.ok) throw new Error("drafts");
      setDrafts({ rows: normalizeStudioDrafts(await res.json(), sbStrings), failed: false });
    } catch {
      setDrafts({ rows: null, failed: true });
    }
  };
  const loadClips = async () => {
    try {
      const res = await fetch("/api/generated-clips", { headers: await authHeaders() });
      if (!res.ok) throw new Error("clips");
      setClips({ rows: normalizeStudioClips(await res.json(), sbStrings), failed: false });
    } catch {
      setClips({ rows: null, failed: true });
    }
  };
  const loadHistory = async () => {
    try {
      const res = await fetch("/api/generation-history", { headers: await authHeaders() });
      if (!res.ok) throw new Error("history");
      setHistory({ rows: normalizeStudioHistory(await res.json(), sbStrings), failed: false });
    } catch {
      setHistory({ rows: null, failed: true });
    }
  };

  useEffect(() => {
    if (tab === "drafts" && drafts.rows === null && !drafts.failed) void loadDrafts();
    if (tab === "clips" && clips.rows === null && !clips.failed) void loadClips();
    if (tab === "history" && history.rows === null && !history.failed) void loadHistory();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [tab]);

  /* ── Clip row actions (B-09) — the My Clips page's doors, in-World.
     One clip expands at a time; every verb rides the page's own
     rail through the studio-board seam, and the row set changes
     only from server-confirmed answers. Delete is two-step — the
     page's own Delete? → Yes arm, the World's discipline too. */
  const [expandedClipId, setExpandedClipId] = useState<string | null>(null);
  const [clipMode, setClipMode] = useState<"showcase" | "review" | "attach" | "seo" | "feedback" | null>(null);
  const [clipBusy, setClipBusy] = useState(false);
  const [clipError, setClipError] = useState<string | null>(null);
  const [clipNote, setClipNote] = useState<string | null>(null);
  const [confirmDeleteClipId, setConfirmDeleteClipId] = useState<string | null>(null);
  const [showcaseTitle, setShowcaseTitle] = useState("");
  const [showcaseSlug, setShowcaseSlug] = useState<string | null>(null);
  const [reviewTitle, setReviewTitle] = useState("");
  const [reviewUrl, setReviewUrl] = useState<string | null>(null);
  const [reviewCopied, setReviewCopied] = useState(false);
  const [attachProjects, setAttachProjects] = useState<ClipAttachProject[] | null | undefined>(undefined);
  const [attachProjectId, setAttachProjectId] = useState("");
  const [attachSceneId, setAttachSceneId] = useState("");
  const [seoTitle, setSeoTitle] = useState("");
  const [seoDesc, setSeoDesc] = useState("");
  const [seoTags, setSeoTags] = useState("");
  const [seoNiche, setSeoNiche] = useState("");
  const [seoChapters, setSeoChapters] = useState(false);
  const [seoCaptions, setSeoCaptions] = useState(false);
  const [seoResult, setSeoResult] = useState<SeoScoreResult | null>(null);
  /* The expanded clip's preview player (B4-08): the My Clips
     page builds every card around a <video controls>; the board
     renders the same player for the one expanded clip, on the
     clip's own videoUrl. The feedback inbox's timestamp chips
     seek THIS player (B4-07) — the desk's player is the one the
     page's badge seeks too. */
  const clipVideoRef = useRef<HTMLVideoElement>(null);
  /* Extract Audio (B4-06): the page's paid pull, per expanded
     clip — busy while the rail answers, then the MP3 link. */
  const [audioBusy, setAudioBusy] = useState(false);
  const [audioUrl, setAudioUrl] = useState<string | null>(null);
  /* Review feedback inbox (B4-07): undefined = not asked yet,
     null = the mine read is in flight, a list = the badge's own
     answer for this clip. A failed read is its own state — the
     inbox never dresses a failure up as "no feedback". */
  const [feedbackLinks, setFeedbackLinks] = useState<StudioReviewLink[] | null | undefined>(undefined);
  const [feedbackFailed, setFeedbackFailed] = useState(false);
  const [feedbackFreshUrl, setFeedbackFreshUrl] = useState<string | null>(null);
  const [notifyBusy, setNotifyBusy] = useState(false);

  const toggleClipActions = (clip: StudioClipRow) => {
    if (expandedClipId === clip.id) {
      setExpandedClipId(null);
      return;
    }
    setExpandedClipId(clip.id);
    setClipMode(null);
    setClipError(null);
    setClipNote(null);
    setConfirmDeleteClipId(null);
    setShowcaseTitle(clip.label);
    setShowcaseSlug(null);
    setReviewTitle(clip.label);
    setReviewUrl(null);
    setReviewCopied(false);
    setAttachProjects(undefined);
    setAttachProjectId("");
    setAttachSceneId("");
    setSeoTitle(clip.label);
    setSeoDesc("");
    setSeoTags("");
    setSeoNiche("");
    setSeoChapters(false);
    setSeoCaptions(false);
    setSeoResult(null);
    setAudioBusy(false);
    setAudioUrl(null);
    setFeedbackLinks(undefined);
    setFeedbackFailed(false);
    setFeedbackFreshUrl(null);
    setNotifyBusy(false);
  };

  const deleteClip = async (clip: StudioClipRow) => {
    if (clipBusy) return;
    setClipBusy(true);
    setClipError(null);
    setClipNote(null);
    try {
      const res = await fetch(`/api/generated-clips/${clip.id}`, {
        method: "DELETE",
        headers: await authHeaders(),
      });
      if (!res.ok) throw new Error("delete");
      setClips((prev) => ({ rows: prev.rows ? removeStudioClip(prev.rows, clip.id) : prev.rows, failed: prev.failed }));
      setConfirmDeleteClipId(null);
      setExpandedClipId(null);
      setClipNote(tr("myClips.clipDeleted"));
    } catch {
      setClipError(tr("myClips.errorDelete"));
    } finally {
      setClipBusy(false);
    }
  };

  const publishClipToShowcase = async (clip: StudioClipRow) => {
    if (clipBusy || !clip.videoUrl) return;
    if (!showcaseTitle.trim()) { setClipError(tr("showcasePublish.toastNeedTitleDesc")); return; }
    setClipBusy(true);
    setClipError(null);
    try {
      const res = await fetch("/api/showcase/publish", {
        method: "POST",
        headers: { "Content-Type": "application/json", ...(await authHeaders()) },
        body: JSON.stringify(buildShowcasePublishPayload({
          title: showcaseTitle,
          mediaType: "video",
          mediaUrl: clip.videoUrl,
          thumbnailUrl: clip.thumbnailUrl,
        })),
      });
      const data = (await res.json().catch(() => ({}))) as Record<string, unknown>;
      if (!res.ok) throw new Error(apiErrorMessage(data, tr("showcasePublish.errPublishFallback")));
      const slug = showcaseSlugOfResponse(data);
      if (!slug) throw new Error(tr("worldBoards.sbClipActionFailed"));
      setShowcaseSlug(slug);
    } catch (e) {
      setClipError(plainErrorText(e, tr("worldBoards.sbClipActionFailed")));
    } finally {
      setClipBusy(false);
    }
  };

  const createClipReviewLink = async (clip: StudioClipRow) => {
    if (clipBusy) return;
    const payload = buildClipReviewLinkPayload(clip, reviewTitle);
    if (!payload) { setClipError(tr("review.titleRequired")); return; }
    setClipBusy(true);
    setClipError(null);
    try {
      const res = await fetch("/api/review-links", {
        method: "POST",
        headers: { "Content-Type": "application/json", ...(await authHeaders()) },
        body: JSON.stringify(payload),
      });
      const data = (await res.json().catch(() => ({}))) as Record<string, unknown>;
      if (!res.ok) throw new Error(apiErrorMessage(data, tr("review.createFailed")));
      const path = parseReviewLinkPath(data);
      if (!path) throw new Error(tr("review.createFailed"));
      setReviewUrl(`${window.location.origin}${path}`);
    } catch (e) {
      setClipError(plainErrorText(e, tr("review.createFailed")));
    } finally {
      setClipBusy(false);
    }
  };

  const copyReviewLink = async () => {
    if (!reviewUrl) return;
    try {
      await navigator.clipboard.writeText(reviewUrl);
      setReviewCopied(true);
      setTimeout(() => setReviewCopied(false), 2000);
    } catch { /* clipboard unavailable — the link text is selectable in the field */ }
  };

  /* Extract Audio (B4-06) — the My Clips card's paid pull,
     verbatim: the confirmed seam at the page's own override
     (50 VB, named by the page's own label); a declined confirm
     is a quiet no-op, and the answer's url becomes the row's
     MP3 download link. */
  const extractClipAudio = async (clip: StudioClipRow) => {
    if (audioBusy) return;
    const payload = buildExtractAudioPayload(clip);
    if (!payload) return;
    setAudioBusy(true);
    setClipError(null);
    setClipNote(null);
    try {
      const res = await confirmedFetch(EXTRACT_AUDIO_PATH, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload),
        overrideCost: EXTRACT_AUDIO_COST_VB,
        overrideFeature: tr("myClips.extractAudio"),
      });
      if (!res) return;
      const data = (await res.json().catch(() => ({}))) as Record<string, unknown>;
      const url = parseExtractAudioUrl(data);
      if (!res.ok || !url) throw new Error(apiErrorMessage(data, tr("myClips.extractAudioFailed")));
      setAudioUrl(url);
      setClipNote(tr("myClips.extractAudioDone"));
    } catch (e) {
      setClipError(plainErrorText(e, tr("myClips.extractAudioRefunded")));
    } finally {
      setAudioBusy(false);
    }
  };

  /* ── Review feedback inbox (B4-07) — ReviewFeedbackBadge's
     receiving half, in-World. Opening the mode reads the badge's
     mine rail for this clip; links carrying unseen comments are
     marked seen on open, exactly as the badge marks them when
     its modal opens. A failed read is the honest failed state
     with a retry — never an empty-looking inbox. */
  const loadClipFeedback = async (clip: StudioClipRow) => {
    setFeedbackLinks(null);
    setFeedbackFailed(false);
    try {
      const res = await fetch(buildReviewLinksMinePath(clip), { headers: await authHeaders() });
      if (!res.ok) throw new Error("feedback");
      const parsed = parseReviewLinksMine(await res.json());
      if (!parsed) throw new Error("feedback");
      setFeedbackLinks(parsed);
      for (const link of parsed) {
        if (link.newCommentCount > 0) void markFeedbackSeen(link.id);
      }
    } catch {
      setFeedbackLinks(undefined);
      setFeedbackFailed(true);
    }
  };

  const openFeedbackMode = (clip: StudioClipRow) => {
    if (clipMode === "feedback") {
      setClipMode(null);
      return;
    }
    setClipMode("feedback");
    setClipError(null);
    setFeedbackFreshUrl(null);
    if (feedbackLinks === undefined && !feedbackFailed) void loadClipFeedback(clip);
  };

  const markFeedbackSeen = async (linkId: string) => {
    try {
      const res = await fetch(`/api/review-links/${linkId}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json", ...(await authHeaders()) },
        body: JSON.stringify({ action: "mark_seen" }),
      });
      if (!res.ok) return;
      setFeedbackLinks((prev) => (Array.isArray(prev) ? markReviewLinkSeen(prev, linkId) : prev));
    } catch { /* the badge treats mark-seen as non-critical too */ }
  };

  /* Notify reviewer — the badge's regenerate: a fresh link for
     the latest cut (the old URL stops working), copied and
     shown in-World so the creator can send it on. */
  const notifyClipReviewer = async (link: StudioReviewLink) => {
    if (notifyBusy) return;
    setNotifyBusy(true);
    setClipError(null);
    try {
      const res = await fetch(`/api/review-links/${link.id}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json", ...(await authHeaders()) },
        body: JSON.stringify({ action: "regenerate" }),
      });
      const data = (await res.json().catch(() => ({}))) as Record<string, unknown>;
      const path = parseReviewLinkPath(data);
      if (!res.ok || !path) throw new Error(apiErrorMessage(data, tr("review.notifyFailed")));
      const fullUrl = `${window.location.origin}${path}`;
      setFeedbackFreshUrl(fullUrl);
      try {
        await navigator.clipboard.writeText(fullUrl);
        setClipNote(tr("review.notifyCopied"));
      } catch { /* clipboard unavailable — the fresh link is shown below */ }
    } catch (e) {
      setClipError(plainErrorText(e, tr("review.notifyFailed")));
    } finally {
      setNotifyBusy(false);
    }
  };

  /* A comment's timestamp chip seeks the desk's own preview
     player (B4-08) — the badge seeks its card player the same
     way. No player, no seek: the chip simply does nothing. */
  const seekClipPreview = (sec: number) => {
    const v = clipVideoRef.current;
    if (!v) return;
    v.currentTime = Math.max(0, sec);
    v.play().catch(() => {});
  };

  const openAttachMode = async (clip: StudioClipRow) => {
    setClipMode("attach");
    setClipError(null);
    if (attachProjects !== undefined) return;
    setAttachProjects(null);
    try {
      const res = await fetch("/api/projects", { headers: await authHeaders() });
      if (!res.ok) throw new Error("projects");
      const parsed = parseClipAttachProjects(await res.json());
      if (!parsed) throw new Error("projects");
      setAttachProjects(parsed);
      const pre = preselectClipAttach(parsed, clip);
      if (pre) {
        setAttachProjectId(pre.project.id);
        setAttachSceneId(pre.scene?.id ?? "");
      }
    } catch {
      setAttachProjects(undefined);
      setClipError(tr("myClips.errorLoadProjects"));
    }
  };

  const attachClipToScene = async (clip: StudioClipRow) => {
    if (clipBusy || !attachProjects) return;
    const project = attachProjects.find((p) => p.id === attachProjectId);
    const scene = project?.scenes.find((s) => s.id === attachSceneId);
    if (!project || !scene) return;
    const payload = buildClipAttachPayload(clip, scene);
    if (!payload) return;
    setClipBusy(true);
    setClipError(null);
    setClipNote(null);
    try {
      const res = await fetch(`/api/projects/${project.id}/scene-clip`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json", ...(await authHeaders()) },
        body: JSON.stringify(payload),
      });
      const data = (await res.json().catch(() => ({}))) as Record<string, unknown>;
      const result = parseClipAttachResult(data);
      if (!res.ok || !result) throw new Error(apiErrorMessage(data, tr("myClips.errorAttachFailed")));
      setClipNote(tr("myClips.attachedDesc", {
        index: result.index,
        section: result.section ? ` (${result.section})` : "",
      }));
    } catch (e) {
      setClipError(plainErrorText(e, tr("myClips.errorAttachFailed")));
    } finally {
      setClipBusy(false);
    }
  };

  const runClipSeoScore = async () => {
    if (clipBusy || !seoScoreReady(seoTitle)) return;
    setClipBusy(true);
    setClipError(null);
    try {
      /* The registry prices this rail (75 VB) and the World's
         confirmed-spend seam confirms before the run; a declined
         confirm is a quiet no-op, exactly as on the page. */
      const res = await confirmedFetch(SEO_SCORE_PATH, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(buildSeoScorePayload({
          title: seoTitle,
          description: seoDesc,
          tagsText: seoTags,
          niche: seoNiche,
          hasChapters: seoChapters,
          hasCaptions: seoCaptions,
        })),
      });
      if (!res) return;
      const data = (await res.json().catch(() => ({}))) as Record<string, unknown>;
      if (!res.ok) throw new Error(apiErrorMessage(data, tr("worldBoards.sbClipActionFailed")));
      const result = seoScoreOfResponse(data);
      if (!result) throw new Error(tr("worldBoards.sbClipActionFailed"));
      setSeoResult(result);
    } catch (e) {
      setClipError(plainErrorText(e, tr("worldBoards.sbClipActionFailed")));
    } finally {
      setClipBusy(false);
    }
  };

  const muted = isLight ? "text-[#6B5B36]" : "text-white/50";
  const ink = isLight ? "text-[#2a1e07]" : "text-white";
  const chipCls = `inline-flex items-center gap-1.5 rounded-full border px-3 py-1.5 text-xs font-bold transition bdv-touch-target ${
    isLight ? "border-[#7A5A12]/30 text-[#6B5B36] hover:text-[#2a1e07]" : "border-white/15 text-white/75 hover:text-white"
  }`;
  const goldCls = "inline-flex items-center gap-1.5 rounded-full bg-[#d4af37] px-3 py-1.5 text-xs font-bold text-black transition hover:scale-105 bdv-touch-target disabled:opacity-50";
  const clipInputCls = `w-full rounded-xl border px-3 py-2 text-sm outline-none bdv-touch-target ${
    isLight
      ? "border-[#C9A84C]/50 bg-white/70 text-[#2a1e07] placeholder:text-[#6B5B36]/60 focus:border-[#7A5A12]"
      : "border-white/15 bg-black/50 text-white placeholder:text-white/50 focus:border-[#d4af37]/60"
  }`;
  const balance = profile?.credits ?? null;

  const moves = studioNextMoves(
    {
      latestProject: projects && projects.length > 0 ? { id: projects[0].id, label: projects[0].label } : null,
      sponsorNextName: pipeline ? (pipeline.next?.sponsorName ?? null) : null,
      canClaimDaily: strip?.canClaimDaily === true,
    },
    sbStrings,
  );

  const tabCount = (id: StudioProjectsTabId): number | null => {
    if (id === "projects") return projects ? projects.length : null;
    if (id === "drafts") return drafts.rows ? drafts.rows.length : null;
    if (id === "clips") return clips.rows ? clips.rows.length : null;
    return history.rows ? history.rows.length : null;
  };

  return (
    <div className="space-y-3">
      {/* Your creator profile (Stack-100 #48): shows yours when you
          have one; a member without one claims it right here, so a
          first publish never has to leave the World. */}
      <CreatorProfileCreateCard isLight={isLight} />

      {/* AI Page Designer (Stack 400, census B-05): the profile
          designer's own rails — full page design (400), bio
          writer (100), banner art (200), free photo uploads —
          native at the profile desk, applied on the profile's
          own PUT rail. A member with no profile yet gets its
          honest empty state under the claim card above. */}
      <PageDesignerBench isLight={isLight} />

      {/* The balance + streak strip */}
      <NativeCard isLight={isLight}>
        <div className="flex flex-wrap items-center gap-x-4 gap-y-1.5">
          <span className={`text-sm font-black ${isLight ? "text-[#2a1e07]" : "text-white"}`}>
            {balance === null ? "—" : balance.toLocaleString(i18n.language)}{" "}
            <span className="text-[#d4af37]">{tr("common.visualBucs")}</span>
          </span>
          {/* Lane V-bucs: the total stays single in-world too, but a
              temporary part is named with its expiry under it. */}
          {profile && (
            <TemporaryBucsNote
              composition={profile.balance_composition ?? balanceComposition(profile)}
              mode="label"
              className={`text-xs font-bold ${isLight ? "text-[#8a6d1f]" : "text-amber-300/90"}`}
            />
          )}
          {strip && (
            <span className={`inline-flex items-center gap-1.5 text-xs font-bold ${isLight ? "text-[#2a1e07]" : "text-white"}`}>
              <Flame className="h-3.5 w-3.5 text-[#d4af37]" />
              {tr("worldBoards.sbStreakLine", { streak: strip.streak })}
              {strip.bonusCredits > 0 ? (
                <span className={muted}>
                  {tr("worldBoards.sbBonusBanked", { amount: strip.bonusCredits.toLocaleString(i18n.language) })}
                </span>
              ) : null}
            </span>
          )}
          {activity && <span className={`text-xs ${muted}`}>{activity}</span>}
        </div>
      </NativeCard>

      {/* The vault characters, as a portrait row */}
      {characters !== null && characters.length > 0 && (
        <NativeCard isLight={isLight} title={tr("worldBoards.sbVaultTitle")}>
          <div className="flex flex-wrap gap-2">
            {characters.map((c) => (
              <span
                key={c.id}
                data-testid="world-studio-vault-character"
                className={`inline-flex items-center gap-2 rounded-full border py-1 pl-1 pr-3 ${
                  isLight ? "border-[#C9A84C]/40 bg-white/50" : "border-white/10 bg-white/5"
                }`}
              >
                {c.portraitUrl ? (
                  <img loading="lazy" src={c.portraitUrl} alt="" className="h-7 w-7 rounded-full border border-[#d4af37] object-cover" />
                ) : c.loopUrl ? (
                  <video src={c.loopUrl} preload="none" muted playsInline className="h-7 w-7 rounded-full border border-[#d4af37] object-cover" />
                ) : (
                  <span className="flex h-7 w-7 items-center justify-center rounded-full border border-[#d4af37] bg-gradient-to-br from-amber-300 to-amber-600 text-[11px] font-black text-black">
                    {characterMonogram(c.name)}
                  </span>
                )}
                <span className={`max-w-[140px] truncate text-xs font-bold ${isLight ? "text-[#2a1e07]" : "text-white"}`}>
                  {c.name}
                </span>
              </span>
            ))}
          </div>
        </NativeCard>
      )}

      {/* Next moves — the dashboard's rules over this board's state */}
      <NativeCard isLight={isLight} title={tr("worldBoards.sbNextMovesTitle")}>
        <div className="space-y-2">
          {moves.map((m) => (
            <div key={m.kind} className="flex items-start gap-2.5">
              <ListChecks className="mt-0.5 h-4 w-4 shrink-0 text-[#d4af37]" />
              <div className="min-w-0">
                <p className={`text-sm font-bold ${ink}`}>{m.title}</p>
                <p className={`text-xs ${muted}`}>{m.sub}</p>
              </div>
            </div>
          ))}
        </div>
      </NativeCard>

      {/* The widget family */}
      <div className="grid gap-3 sm:grid-cols-2">
        {challenges ? (
          <NativeCard isLight={isLight} title={tr("worldBoards.sbChallengesTitle")}>
            <div className="space-y-2" data-testid="world-studio-widget-challenges">
              <div className="flex items-start gap-2.5">
                <Trophy className="mt-0.5 h-4 w-4 shrink-0 text-[#d4af37]" />
                <div className="min-w-0">
                  {challenges.weekly ? (
                    <>
                      <p className={`text-sm font-bold ${ink}`}>{challenges.weekly.title}</p>
                      <p className={`text-xs ${muted}`}>
                        {tr("worldBoards.sbWeeklyEntries", {
                          count: challenges.weekly.entryCount.toLocaleString(i18n.language),
                        })}
                        {challenges.weekly.prizePoolCredits > 0
                          ? tr("worldBoards.sbWeeklyPrize", {
                              amount: challenges.weekly.prizePoolCredits.toLocaleString(i18n.language),
                            })
                          : ""}
                        {challenges.weekly.endsAt
                          ? tr("worldBoards.sbWeeklyEnds", { date: fmtDate(challenges.weekly.endsAt, i18n.language) })
                          : ""}
                      </p>
                    </>
                  ) : challenges.weeklyKnown ? (
                    <>
                      <p className={`text-sm font-bold ${ink}`}>{tr("worldBoards.sbNoContestTitle")}</p>
                      <p className={`text-xs ${muted}`}>{tr("worldBoards.sbNoContestSub")}</p>
                    </>
                  ) : (
                    <>
                      <p className={`text-sm font-bold ${ink}`}>{tr("worldBoards.sbContestUnknownTitle")}</p>
                      <p className={`text-xs ${muted}`}>{tr("worldBoards.sbContestUnknownSub")}</p>
                    </>
                  )}
                </div>
              </div>
              <p className={`text-xs ${muted}`}>
                {challenges.summary.liveCount > 0
                  ? `${tr(
                      challenges.summary.liveCount === 1
                        ? "worldBoards.sbContestsLiveCountOne"
                        : "worldBoards.sbContestsLiveCountMany",
                      { count: challenges.summary.liveCount },
                    )}${
                      challenges.summary.nextTitle
                        ? `${tr("worldBoards.sbContestsNext", { title: challenges.summary.nextTitle })}${
                            challenges.summary.nextEndsAt
                              ? tr("worldBoards.sbContestsNextDate", {
                                  date: fmtDate(challenges.summary.nextEndsAt, i18n.language),
                                })
                              : ""
                          }`
                        : ""
                    }${tr("worldBoards.sbContestsLiveTail")}`
                  : tr("worldBoards.sbContestsNone")}
              </p>
              {/* W9-B15 — the Contest Hub card's action half, mounted
                  whole below the board's own summary (the summary
                  stays: it carries the live member-contest counts
                  the widget doesn't): the ticking countdown, the
                  big Enter CTA, and the winners/confetti moment
                  ride inside the widget on its own
                  /api/challenges/weekly read, exactly as on the
                  dashboard. */}
              <div data-testid="world-studio-widget-contest-hub">
                <ContestHubWidget />
              </div>
            </div>
          </NativeCard>
        ) : null}

        {leaderboard ? (
          <NativeCard isLight={isLight} title={tr("worldBoards.sbLeaderboardTitle")}>
            <div className="space-y-1.5" data-testid="world-studio-widget-leaderboard">
              {leaderboard.rows.length === 0 ? (
                <p className={`text-xs ${muted}`}>{tr("worldBoards.sbLeaderboardEmpty")}</p>
              ) : (
                leaderboard.rows.slice(0, WIDGET_ROW_CAP).map((r) => (
                  <div key={r.rank} className="flex items-center gap-2 text-xs">
                    <Crown className={`h-3.5 w-3.5 shrink-0 ${r.rank === 1 ? "text-[#d4af37]" : "text-transparent"}`} />
                    <span className={`font-black ${ink}`}>#{r.rank}</span>
                    <span className={`min-w-0 flex-1 truncate font-bold ${ink}`}>
                      {r.name}
                      {r.isYou ? <span className="text-[#d4af37]">{tr("worldBoards.sbLeaderboardYou")}</span> : null}
                    </span>
                    <span className={muted}>
                      {tr("worldBoards.sbLeaderboardPoints", { score: r.score.toLocaleString(i18n.language) })}
                    </span>
                  </div>
                ))
              )}
              {leaderboard.viewerRank !== null && (
                <p className={`pt-0.5 text-xs font-bold ${ink}`}>
                  {tr("worldBoards.sbLeaderboardStanding", {
                    rank: leaderboard.viewerRank,
                    score: leaderboard.viewerScore.toLocaleString(i18n.language),
                  })}
                </p>
              )}
            </div>
          </NativeCard>
        ) : null}

        {pipeline ? (
          <NativeCard isLight={isLight} title={tr("worldBoards.sbSponsorTitle")}>
            <div className="space-y-1.5" data-testid="world-studio-widget-sponsors">
              <div className="flex items-start gap-2.5">
                <Briefcase className="mt-0.5 h-4 w-4 shrink-0 text-[#d4af37]" />
                <div className="min-w-0">
                  {pipeline.activeCount > 0 ? (
                    <>
                      <p className={`text-sm font-bold ${ink}`}>
                        {tr(pipeline.activeCount === 1 ? "worldBoards.sbSponsorActiveOne" : "worldBoards.sbSponsorActiveMany", {
                          count: pipeline.activeCount,
                          amount: pipeline.pipelineDollars.toLocaleString(i18n.language),
                        })}
                      </p>
                      {pipeline.next ? (
                        <p className={`text-xs ${muted}`}>
                          {tr("worldBoards.sbSponsorNext", { name: pipeline.next.sponsorName })}
                          {pipeline.next.stage ? tr("worldBoards.sbSponsorNextStage", { stage: pipeline.next.stage }) : ""}
                        </p>
                      ) : null}
                    </>
                  ) : (
                    <>
                      <p className={`text-sm font-bold ${ink}`}>{tr("worldBoards.sbSponsorEmptyTitle")}</p>
                      <p className={`text-xs ${muted}`}>{tr("worldBoards.sbSponsorEmptySub")}</p>
                    </>
                  )}
                </div>
              </div>
            </div>
          </NativeCard>
        ) : null}

        {digest ? (
          <NativeCard isLight={isLight} title={tr("worldBoards.sbDigestTitle")}>
            <div className="space-y-1.5" data-testid="world-studio-widget-digest">
              <div className="flex items-start gap-2.5">
                <MailOpen className="mt-0.5 h-4 w-4 shrink-0 text-[#d4af37]" />
                <div className="min-w-0 space-y-1">
                  {digest.state === "off" ? (
                    <p className={`text-xs ${muted}`}>{tr("worldBoards.sbDigestOff")}</p>
                  ) : digest.state === "first-visit" ? (
                    <p className={`text-xs ${muted}`}>{tr("worldBoards.sbDigestFirstVisit")}</p>
                  ) : digest.state === "recent" ? (
                    <p className={`text-xs ${muted}`}>{tr("worldBoards.sbDigestRecent")}</p>
                  ) : (
                    <>
                      {digest.completedJobs > 0 && (
                        <p className={`text-xs ${ink}`}>
                          <span className="font-bold">
                            {tr(
                              digest.completedJobs === 1
                                ? "worldBoards.sbDigestExportsFinishedOne"
                                : "worldBoards.sbDigestExportsFinishedMany",
                              { count: digest.completedJobs },
                            )}
                          </span>
                          {tr("worldBoards.sbDigestWhileAway")}
                        </p>
                      )}
                      {digest.failedJobs > 0 && (
                        <p className={`text-xs ${ink}`}>
                          <span className="font-bold">
                            {tr(
                              digest.failedJobs === 1
                                ? "worldBoards.sbDigestExportsFailedOne"
                                : "worldBoards.sbDigestExportsFailedMany",
                              { count: digest.failedJobs },
                            )}
                          </span>
                          {tr("worldBoards.sbDigestFailedSuffix")}
                        </p>
                      )}
                      {digest.newProjectLabels.map((label, i) => (
                        <p key={`${label}-${i}`} className={`text-xs ${muted}`}>
                          {tr("worldBoards.sbDigestNewProject", { label })}
                        </p>
                      ))}
                      {digest.bowRaceLine && <p className={`text-xs ${muted}`}>{digest.bowRaceLine}</p>}
                      {digest.jackpotLine && <p className={`text-xs ${muted}`}>{digest.jackpotLine}</p>}
                      {digest.streakDays !== null && (
                        <p className={`text-xs ${muted}`}>
                          {tr("worldBoards.sbDigestStreak", { days: digest.streakDays })}
                        </p>
                      )}
                      {digest.completedJobs === 0 &&
                        digest.failedJobs === 0 &&
                        digest.newProjectLabels.length === 0 &&
                        !digest.bowRaceLine &&
                        !digest.jackpotLine &&
                        digest.streakDays === null && (
                          <p className={`text-xs ${muted}`}>{tr("worldBoards.sbDigestEmpty")}</p>
                        )}
                    </>
                  )}
                </div>
              </div>
            </div>
          </NativeCard>
        ) : null}

        {/* W9-B24 — the First 100 Fans milestone card, mounted whole
            in the widget grid: the load (GET /api/first100) plus the
            celebrate + dismiss verbs ride inside the component,
            exactly as on the dashboard. */}
        <div data-testid="world-studio-first-100-fans">
          <First100FansCard />
        </div>

        {/* Albums & EPs (stack1100 parity): album building — draft,
            tracklist, publish — on the /api/albums rails, in the
            room with the rest of your work. */}
        <AlbumsDesk isLight={isLight} />
      </div>

      {/* Sponsor completion depth (stack1400 parity wave 1): the
          pipeline card above is the summary; this desk is the
          working depth — post a deal as a brand, the full sponsor
          dashboard, and a deal's full detail + escrow actions, all
          on the /api/sponsors rails, all inside the World. */}
      <SponsorDepthDesk isLight={isLight} />

      {/* W9-B21 — the Sponsor Pipeline full panel, mounted whole:
          deal CRUD (free, on /api/sponsors/pipeline/deals) plus the
          AI follow-up draft (50 VB, the panel's own confirmedFetch)
          ride inside the component. The sponsors card above stays
          the summary; this is the working panel. */}
      <div data-testid="world-studio-sponsor-pipeline">
        <SponsorPipelinePanel />
      </div>

      {/* Thy Books (stack1400 parity wave 2): the whole books line —
          write (books + chapters), design (AI cover), the ghostwriter,
          export + print-on-demand — on the /api/books rails, in the
          room with the rest of your work. Full-width under the widget
          grid: a chapter editor needs the room. */}
      <BooksDesk isLight={isLight} />

      {/* The projects board, with its deeper tabs */}
      <div
        className={`flex flex-wrap items-center gap-1 border-b pb-0 ${isLight ? "border-[#C9A84C]/30" : "border-white/10"}`}
        role="tablist"
        aria-label={tr("worldBoards.sbTabsAriaLabel")}
      >
        {STUDIO_PROJECT_TABS.map((t) => {
          const count = tabCount(t.id);
          const active = tab === t.id;
          return (
            <button
              key={t.id}
              type="button"
              role="tab"
              aria-selected={active}
              data-testid={`world-studio-tab-${t.id}`}
              onClick={() => setTab(t.id)}
              className={`relative px-3 py-2 text-xs font-bold transition-colors bdv-touch-target ${
                active
                  ? `${ink} after:absolute after:inset-x-0 after:bottom-0 after:h-0.5 after:bg-[#d4af37]`
                  : `${muted} hover:opacity-80`
              }`}
            >
              {tabLabel(t.id)}
              {count !== null ? <span className={muted}> · {count}</span> : null}
            </button>
          );
        })}
      </div>

      {tab === "projects" ? (
        projectsFailed ? (
          <NativeErrorState
            isLight={isLight}
            title={tr("worldBoards.sbProjectsErrorTitle")}
            message={tr("worldBoards.sbProjectsErrorMessage")}
            onRetry={() => setTick((n) => n + 1)}
          />
        ) : projects === null ? (
          <NativeLoadingState isLight={isLight} message={tr("worldBoards.sbProjectsLoading")} />
        ) : (
          <NativeBoard isLight={isLight} title={tr("worldBoards.sbProjectsTitle")}>
            {projects.length === 0 ? (
              <NativeEmptyState
                isLight={isLight}
                message={tr("worldBoards.sbProjectsEmptyMessage")}
                detail={tr("worldBoards.sbProjectsEmptyDetail")}
              />
            ) : (
              <>
                {projects.slice(0, PROJECT_CAP).map((p) => (
                  <NativeBoardRow
                    key={p.id}
                    isLight={isLight}
                    title={p.label}
                    detail={[p.projectType, fmtDate(p.createdAt, i18n.language)].filter(Boolean).join(" · ") || undefined}
                    meta={
                      p.creditsUsed !== null && p.creditsUsed > 0
                        ? tr("worldBoards.sbProjectCredits", { amount: p.creditsUsed.toLocaleString(i18n.language) })
                        : undefined
                    }
                    action={
                      <button
                        type="button"
                        data-testid="world-studio-continue"
                        onClick={() => onContinueProject(p.id)}
                        className="inline-flex items-center gap-1.5 rounded-full bg-[#d4af37] px-3 py-1.5 text-xs font-bold text-black transition hover:scale-105 bdv-touch-target"
                      >
                        <Play className="h-3.5 w-3.5" /> {tr("common.continue")}
                      </button>
                    }
                  />
                ))}
                {projects.length > PROJECT_CAP && (
                  <p className={`px-1 pt-1 text-[11px] ${muted}`}>
                    {tr("worldBoards.sbProjectsCapNote", { cap: PROJECT_CAP, total: projects.length })}
                  </p>
                )}
              </>
            )}
          </NativeBoard>
        )
      ) : tab === "drafts" ? (
        drafts.failed ? (
          <NativeErrorState
            isLight={isLight}
            title={tr("worldBoards.sbDraftsErrorTitle")}
            message={tr("worldBoards.sbDraftsErrorMessage")}
            onRetry={() => void loadDrafts()}
          />
        ) : drafts.rows === null ? (
          <NativeLoadingState isLight={isLight} message={tr("worldBoards.sbDraftsLoading")} />
        ) : (
          <NativeBoard isLight={isLight} title={tr("worldBoards.sbDraftsTitle")}>
            {drafts.rows.length === 0 ? (
              <NativeEmptyState
                isLight={isLight}
                message={tr("worldBoards.sbDraftsEmptyMessage")}
                detail={tr("worldBoards.sbDraftsEmptyDetail")}
              />
            ) : (
              drafts.rows.slice(0, PROJECT_CAP).map((d) => (
                <NativeBoardRow
                  key={d.id}
                  isLight={isLight}
                  title={d.label}
                  detail={[d.workflowLabel, fmtDate(d.updatedAt, i18n.language)].filter(Boolean).join(" · ") || undefined}
                />
              ))
            )}
          </NativeBoard>
        )
      ) : tab === "clips" ? (
        clips.failed ? (
          <NativeErrorState
            isLight={isLight}
            title={tr("worldBoards.sbClipsErrorTitle")}
            message={tr("worldBoards.sbClipsErrorMessage")}
            onRetry={() => void loadClips()}
          />
        ) : clips.rows === null ? (
          <NativeLoadingState isLight={isLight} message={tr("worldBoards.sbClipsLoading")} />
        ) : (
          <NativeBoard isLight={isLight} title={tr("worldBoards.sbClipsTitle")}>
            {clips.rows.length === 0 ? (
              <NativeEmptyState
                isLight={isLight}
                message={tr("worldBoards.sbClipsEmptyMessage")}
                detail={tr("worldBoards.sbClipsEmptyDetail")}
              />
            ) : (
              <>
                {clipNote && expandedClipId === null && (
                  <p className={`px-1 pb-1 text-xs font-semibold ${isLight ? "text-[#92600a]" : "text-amber-300"}`}>{clipNote}</p>
                )}
                {clips.rows.slice(0, PROJECT_CAP).map((c) => (
                  <div key={c.id} className="space-y-1.5">
                    <NativeBoardRow
                      isLight={isLight}
                      title={c.label}
                      detail={[c.status, fmtDate(c.createdAt, i18n.language)].filter(Boolean).join(" · ") || undefined}
                      meta={c.hasVideo ? tr("worldBoards.sbVideoReady") : undefined}
                      action={
                        <button
                          type="button"
                          data-testid="world-studio-clip-actions"
                          aria-expanded={expandedClipId === c.id}
                          onClick={() => toggleClipActions(c)}
                          className={chipCls}
                        >
                          {tr("worldBoards.sbClipActions")}
                        </button>
                      }
                    />
                    {expandedClipId === c.id && (
                      <div
                        data-testid="world-studio-clip-panel"
                        className={`space-y-2 rounded-xl border px-3 py-2.5 ${isLight ? "border-[#C9A84C]/40 bg-white/50" : "border-white/10 bg-white/5"}`}
                      >
                        {clipError && <p className="text-xs font-semibold text-red-400">{clipError}</p>}
                        {clipNote && <p className={`text-xs font-semibold ${isLight ? "text-[#92600a]" : "text-amber-300"}`}>{clipNote}</p>}
                        {c.videoUrl && (
                          <video
                            ref={clipVideoRef}
                            data-testid="world-studio-clip-preview"
                            src={c.videoUrl}
                            controls
                            playsInline
                            poster={c.thumbnailUrl ?? undefined}
                            className="max-h-64 w-full rounded-lg bg-black object-contain"
                          />
                        )}
                        {!c.videoUrl ? (
                          <p className={`text-xs ${muted}`}>{tr("worldBoards.sbClipNoVideo")}</p>
                        ) : (
                          <div className="flex flex-wrap gap-1.5">
                            <button type="button" data-testid="world-studio-clip-showcase-open" aria-expanded={clipMode === "showcase"} onClick={() => { setClipMode(clipMode === "showcase" ? null : "showcase"); setClipError(null); }} className={chipCls}>
                              <Share2 className="h-3 w-3" /> {tr("showcasePublish.btnToggle")}
                            </button>
                            <a
                              data-testid="world-studio-clip-profile"
                              href={buildPublishUrl({
                                type: "video",
                                category: "video",
                                videoUrl: c.videoUrl,
                                title: c.label,
                                artworkUrl: c.thumbnailUrl ?? undefined,
                                from: "/my-clips",
                                fromLabel: "My Clips",
                              })}
                              target="_blank"
                              rel="noreferrer"
                              className={chipCls}
                            >
                              <Rocket className="h-3 w-3" /> {tr("worldBoards.sbClipProfile")}
                            </a>
                            <button type="button" data-testid="world-studio-clip-review-open" aria-expanded={clipMode === "review"} onClick={() => { setClipMode(clipMode === "review" ? null : "review"); setClipError(null); }} className={chipCls}>
                              <Link2 className="h-3 w-3" /> {tr("review.shareForReview")}
                            </button>
                            <button type="button" data-testid="world-studio-clip-feedback-open" aria-expanded={clipMode === "feedback"} onClick={() => openFeedbackMode(c)} className={chipCls}>
                              <MessageSquare className="h-3 w-3" /> {tr("review.feedback")}
                            </button>
                            <button type="button" data-testid="world-studio-clip-attach-open" onClick={() => void openAttachMode(c)} className={chipCls}>
                              <Link2 className="h-3 w-3" /> {tr("myClips.attachToScene")}
                            </button>
                            <button type="button" data-testid="world-studio-clip-seo-open" aria-expanded={clipMode === "seo"} onClick={() => { setClipMode(clipMode === "seo" ? null : "seo"); setClipError(null); }} className={chipCls}>
                              <Target className="h-3 w-3" /> {tr("worldBoards.sbClipSeo")}
                            </button>
                            {audioUrl ? (
                              <a
                                data-testid="world-studio-clip-audio-download"
                                href={audioUrl}
                                download
                                target="_blank"
                                rel="noreferrer"
                                className={chipCls}
                              >
                                <Check className="h-3 w-3 text-emerald-500" /> {tr("myClips.downloadMp3")}
                              </a>
                            ) : (
                              <button type="button" data-testid="world-studio-clip-extract-audio" disabled={audioBusy} onClick={() => void extractClipAudio(c)} className={chipCls}>
                                {audioBusy ? <Loader2 className="h-3 w-3 animate-spin" /> : <Music2 className="h-3 w-3" />}{" "}
                                {audioBusy ? tr("myClips.extracting") : tr("myClips.extractAudio")} · {tr("myClips.extractAudioCost")}
                              </button>
                            )}
                          </div>
                        )}

                        {/* Delete — two-step, the page's own arm. */}
                        <div className="flex flex-wrap items-center gap-1.5">
                          {confirmDeleteClipId === c.id ? (
                            <>
                              <span className={`text-xs font-semibold ${isLight ? "text-[#92600a]" : "text-amber-300"}`}>{tr("myClips.deleteConfirm")}</span>
                              <button
                                type="button"
                                data-testid="world-studio-clip-delete-confirm"
                                disabled={clipBusy}
                                onClick={() => void deleteClip(c)}
                                className="inline-flex items-center gap-1.5 rounded-full border border-red-400/50 bg-red-400/10 px-3 py-1.5 text-xs font-bold text-red-400 transition hover:scale-105 disabled:opacity-50 bdv-touch-target"
                              >
                                {clipBusy ? <Loader2 className="h-3 w-3 animate-spin" /> : <Trash2 className="h-3 w-3" />} {tr("myClips.yes")}
                              </button>
                              <button type="button" onClick={() => setConfirmDeleteClipId(null)} className={chipCls}>{tr("myClips.cancel")}</button>
                            </>
                          ) : (
                            <button
                              type="button"
                              data-testid="world-studio-clip-delete"
                              onClick={() => setConfirmDeleteClipId(c.id)}
                              className="inline-flex items-center gap-1.5 rounded-full border border-red-400/40 px-3 py-1.5 text-xs font-bold text-red-400 transition hover:bg-red-400/10 bdv-touch-target"
                            >
                              <Trash2 className="h-3 w-3" /> {tr("worldBoards.sbClipDelete")}
                            </button>
                          )}
                        </div>

                        {c.videoUrl && clipMode === "showcase" && (
                          <div className="space-y-2" data-testid="world-studio-clip-showcase">
                            {showcaseSlug ? (
                              <a
                                href={`/showcase/${showcaseSlug}`}
                                target="_blank"
                                rel="noreferrer"
                                className="inline-flex items-center gap-1.5 text-xs font-bold text-emerald-500 hover:underline"
                              >
                                <Check className="h-3.5 w-3.5" /> {tr("showcasePublish.viewLink")}
                              </a>
                            ) : (
                              <>
                                <label className={`block text-[11px] font-semibold ${muted}`}>{tr("showcasePublish.titleLabel")}</label>
                                <input
                                  aria-label={tr("showcasePublish.titleLabel")}
                                  value={showcaseTitle}
                                  onChange={(e) => setShowcaseTitle(e.target.value)}
                                  placeholder={tr("showcasePublish.titlePlaceholder")}
                                  maxLength={120}
                                  className={`${clipInputCls} text-xs`}
                                />
                                <button type="button" disabled={clipBusy} onClick={() => void publishClipToShowcase(c)} className={goldCls} data-testid="world-studio-clip-showcase-publish">
                                  {clipBusy ? <Loader2 className="h-3 w-3 animate-spin" /> : null} {tr("showcasePublish.btnPublish")}
                                </button>
                              </>
                            )}
                          </div>
                        )}

                        {c.videoUrl && clipMode === "review" && (
                          <div className="space-y-2" data-testid="world-studio-clip-review">
                            {reviewUrl ? (
                              <>
                                <p className={`text-xs font-semibold ${ink}`}>{tr("review.linkReady")}</p>
                                <div className="flex items-center gap-2">
                                  <input aria-label={tr("review.linkReady")} readOnly value={reviewUrl} onFocus={(e) => e.target.select()} className={`${clipInputCls} text-xs`} />
                                  <button type="button" onClick={() => void copyReviewLink()} className={chipCls}>
                                    {reviewCopied ? <Check className="h-3 w-3 text-emerald-500" /> : <Copy className="h-3 w-3" />}
                                    {reviewCopied ? tr("review.copied") : tr("review.copy")}
                                  </button>
                                </div>
                                <p className={`text-[11px] ${muted}`}>{tr("review.shareHint")}</p>
                              </>
                            ) : (
                              <>
                                <label className={`block text-[11px] font-semibold ${muted}`}>{tr("review.linkTitle")}</label>
                                <input
                                  aria-label={tr("review.linkTitle")}
                                  value={reviewTitle}
                                  onChange={(e) => setReviewTitle(e.target.value)}
                                  placeholder={tr("review.linkTitlePlaceholder")}
                                  maxLength={200}
                                  className={`${clipInputCls} text-xs`}
                                />
                                <button type="button" disabled={clipBusy} onClick={() => void createClipReviewLink(c)} className={goldCls} data-testid="world-studio-clip-review-create">
                                  {clipBusy ? <Loader2 className="h-3 w-3 animate-spin" /> : null} {tr("review.createLinkFree")}
                                </button>
                              </>
                            )}
                          </div>
                        )}

                        {c.videoUrl && clipMode === "feedback" && (
                          <div className="space-y-2" data-testid="world-studio-clip-feedback">
                            {feedbackFailed ? (
                              <>
                                <p className="text-xs font-semibold text-red-400">{tr("worldBoards.sbClipFeedbackLoadFailed")}</p>
                                <button type="button" data-testid="world-studio-clip-feedback-retry" onClick={() => void loadClipFeedback(c)} className={chipCls}>
                                  {tr("common.tryAgain")}
                                </button>
                              </>
                            ) : feedbackLinks === undefined || feedbackLinks === null ? (
                              <p className={`flex items-center gap-2 text-xs ${muted}`}>
                                <Loader2 className="h-3.5 w-3.5 animate-spin" /> {tr("worldBoards.sbClipFeedbackLoading")}
                              </p>
                            ) : feedbackLinks.length === 0 ? (
                              <p className={`text-xs ${muted}`}>{tr("review.noCommentsYet")}</p>
                            ) : (
                              feedbackLinks.map((link) => {
                                const totalNew = link.newCommentCount;
                                return (
                                  <div key={link.id} className="space-y-2">
                                    <p className={`flex flex-wrap items-center gap-2 text-xs font-semibold ${ink}`}>
                                      <MessageSquare className="h-3.5 w-3.5 text-[#d4af37]" />
                                      {tr("review.clientFeedback")}
                                      <span className={muted}>
                                        {totalNew > 0
                                          ? tr("review.newComments", { count: totalNew })
                                          : tr("review.commentsCount", { count: link.commentCount })}
                                      </span>
                                      <span className={`rounded-full border px-1.5 py-px text-[9px] font-bold uppercase tracking-wide ${muted}`}>
                                        {tr(`review.status_${link.status}`)}
                                      </span>
                                    </p>
                                    {link.latestComments.length === 0 ? (
                                      <p className={`text-xs ${muted}`}>{tr("review.noCommentsYet")}</p>
                                    ) : (
                                      link.latestComments.map((comment) => (
                                        <div
                                          key={comment.id}
                                          className={`rounded-xl border px-3 py-2 ${isLight ? "border-[#C9A84C]/40 bg-white/50" : "border-white/10 bg-white/5"}`}
                                        >
                                          <div className="flex flex-wrap items-center gap-2">
                                            <span className={`text-xs font-bold ${ink}`}>{comment.name}</span>
                                            <button
                                              type="button"
                                              data-testid="world-studio-clip-feedback-seek"
                                              onClick={() => seekClipPreview(comment.timestampSec)}
                                              title={tr("review.seekTo")}
                                              className="inline-flex items-center gap-1 rounded-full border border-[#d4af37]/40 px-2 py-0.5 text-[11px] font-bold text-[#d4af37] transition hover:bg-[#d4af37]/10 bdv-touch-target"
                                            >
                                              <Clock className="h-3 w-3" /> {formatReviewTimestamp(comment.timestampSec)}
                                            </button>
                                          </div>
                                          <p className={`mt-1 whitespace-pre-wrap text-xs ${isLight ? "text-[#2a1e07]/80" : "text-white/75"}`}>{comment.text}</p>
                                        </div>
                                      ))
                                    )}
                                    <button
                                      type="button"
                                      data-testid="world-studio-clip-feedback-notify"
                                      disabled={notifyBusy}
                                      onClick={() => void notifyClipReviewer(link)}
                                      className={goldCls}
                                    >
                                      {notifyBusy ? <Loader2 className="h-3 w-3 animate-spin" /> : <Send className="h-3 w-3" />} {tr("review.notifyReviewer")}
                                    </button>
                                    <p className={`text-[11px] ${muted}`}>{tr("review.notifyHint")}</p>
                                    {feedbackFreshUrl && (
                                      <input
                                        aria-label={tr("review.notifyReviewer")}
                                        readOnly
                                        value={feedbackFreshUrl}
                                        onFocus={(e) => e.target.select()}
                                        className={`${clipInputCls} text-xs`}
                                      />
                                    )}
                                  </div>
                                );
                              })
                            )}
                          </div>
                        )}

                        {c.videoUrl && clipMode === "attach" && (
                          <div className="space-y-2" data-testid="world-studio-clip-attach">
                            {attachProjects === undefined ? (
                              <button type="button" onClick={() => void openAttachMode(c)} className={chipCls}>{tr("common.tryAgain")}</button>
                            ) : attachProjects === null ? (
                              <p className={`flex items-center gap-2 text-xs ${muted}`}>
                                <Loader2 className="h-3.5 w-3.5 animate-spin" /> {tr("worldBoards.sbClipAttachLoading")}
                              </p>
                            ) : attachProjects.length === 0 ? (
                              <>
                                <p className={`text-xs font-semibold ${ink}`}>{tr("myClips.noProjects")}</p>
                                <p className={`text-[11px] ${muted}`}>{tr("myClips.noProjectsHint")}</p>
                              </>
                            ) : (
                              <>
                                <label className={`block text-[11px] font-semibold ${muted}`}>{tr("myClips.project")}</label>
                                <select
                                  aria-label={tr("myClips.project")}
                                  value={attachProjectId}
                                  onChange={(e) => {
                                    setAttachProjectId(e.target.value);
                                    const p = attachProjects.find((x) => x.id === e.target.value);
                                    setAttachSceneId(p?.scenes[0]?.id ?? "");
                                  }}
                                  className={`${clipInputCls} text-xs`}
                                >
                                  <option value="">—</option>
                                  {attachProjects.map((p) => (
                                    <option key={p.id} value={p.id}>{p.title || p.id}</option>
                                  ))}
                                </select>
                                {(() => {
                                  const project = attachProjects.find((p) => p.id === attachProjectId);
                                  if (!project) return null;
                                  if (project.scenes.length === 0) {
                                    return (
                                      <>
                                        <p className={`text-xs font-semibold ${ink}`}>{tr("myClips.noScenes")}</p>
                                        <p className={`text-[11px] ${muted}`}>{tr("myClips.noScenesHint")}</p>
                                      </>
                                    );
                                  }
                                  return (
                                    <>
                                      <label className={`block text-[11px] font-semibold ${muted}`}>{tr("myClips.scene")}</label>
                                      <select
                                        aria-label={tr("myClips.scene")}
                                        value={attachSceneId}
                                        onChange={(e) => setAttachSceneId(e.target.value)}
                                        className={`${clipInputCls} text-xs`}
                                      >
                                        {project.scenes.map((s) => (
                                          <option key={s.id} value={s.id}>
                                            {s.sceneNumber !== null ? `#${s.sceneNumber}` : s.id}{s.section ? ` — ${s.section}` : ""}
                                          </option>
                                        ))}
                                      </select>
                                      <button
                                        type="button"
                                        disabled={clipBusy || !attachSceneId}
                                        onClick={() => void attachClipToScene(c)}
                                        className={goldCls}
                                        data-testid="world-studio-clip-attach-submit"
                                      >
                                        {clipBusy ? <Loader2 className="h-3 w-3 animate-spin" /> : null} {tr("myClips.attachClip")}
                                      </button>
                                    </>
                                  );
                                })()}
                              </>
                            )}
                          </div>
                        )}

                        {c.videoUrl && clipMode === "seo" && (
                          <div className="space-y-2" data-testid="world-studio-clip-seo">
                            {seoResult ? (
                              <>
                                <p className={`text-sm font-black ${ink}`}>{tr("worldBoards.sbClipSeoScoreLine", { score: seoResult.overallScore })}</p>
                                {seoResult.issues.slice(0, 5).map((issue, i) => (
                                  <p key={i} className={`text-[11px] ${muted}`}>
                                    <span className="font-bold uppercase">{issue.severity}</span> — {issue.message}
                                  </p>
                                ))}
                                {seoResult.optimizedTitle && (
                                  <p className={`text-[11px] ${muted}`}>{seoResult.optimizedTitle}</p>
                                )}
                              </>
                            ) : (
                              <>
                                <label className={`block text-[11px] font-semibold ${muted}`}>{tr("showcasePublish.titleLabel")}</label>
                                <input aria-label={tr("showcasePublish.titleLabel")} value={seoTitle} onChange={(e) => setSeoTitle(e.target.value)} maxLength={200} className={`${clipInputCls} text-xs`} />
                                <label className={`block text-[11px] font-semibold ${muted}`}>{tr("showcasePublish.descLabel")}</label>
                                <textarea aria-label={tr("showcasePublish.descLabel")} value={seoDesc} onChange={(e) => setSeoDesc(e.target.value)} rows={2} className={`${clipInputCls} text-xs`} />
                                <label className={`block text-[11px] font-semibold ${muted}`}>{tr("worldBoards.sbClipSeoTags")}</label>
                                <input aria-label={tr("worldBoards.sbClipSeoTags")} value={seoTags} onChange={(e) => setSeoTags(e.target.value)} className={`${clipInputCls} text-xs`} />
                                <label className={`block text-[11px] font-semibold ${muted}`}>{tr("worldBoards.sbClipSeoNiche")}</label>
                                <input aria-label={tr("worldBoards.sbClipSeoNiche")} value={seoNiche} onChange={(e) => setSeoNiche(e.target.value)} maxLength={100} className={`${clipInputCls} text-xs`} />
                                <div className="flex flex-wrap gap-3">
                                  <label className={`flex cursor-pointer items-center gap-1.5 text-[11px] ${muted}`}>
                                    <input type="checkbox" checked={seoChapters} onChange={(e) => setSeoChapters(e.target.checked)} className="h-3.5 w-3.5 accent-amber-500" />
                                    {tr("worldBoards.sbClipSeoChapters")}
                                  </label>
                                  <label className={`flex cursor-pointer items-center gap-1.5 text-[11px] ${muted}`}>
                                    <input type="checkbox" checked={seoCaptions} onChange={(e) => setSeoCaptions(e.target.checked)} className="h-3.5 w-3.5 accent-amber-500" />
                                    {tr("worldBoards.sbClipSeoCaptions")}
                                  </label>
                                </div>
                                <button type="button" disabled={clipBusy || !seoScoreReady(seoTitle)} onClick={() => void runClipSeoScore()} className={goldCls} data-testid="world-studio-clip-seo-run">
                                  {clipBusy ? <Loader2 className="h-3 w-3 animate-spin" /> : <Target className="h-3 w-3" />} {tr("worldBoards.sbClipSeoRun")}
                                </button>
                              </>
                            )}
                          </div>
                        )}
                      </div>
                    )}
                  </div>
                ))}
              </>
            )}
          </NativeBoard>
        )
      ) : history.failed ? (
        <NativeErrorState
          isLight={isLight}
          title={tr("worldBoards.sbHistoryErrorTitle")}
          message={tr("worldBoards.sbHistoryErrorMessage")}
          onRetry={() => void loadHistory()}
        />
      ) : history.rows === null ? (
        <NativeLoadingState isLight={isLight} message={tr("worldBoards.sbHistoryLoading")} />
      ) : (
        <NativeBoard isLight={isLight} title={tr("worldBoards.sbHistoryTitle")}>
          {history.rows.length === 0 ? (
            <NativeEmptyState
              isLight={isLight}
              message={tr("worldBoards.sbHistoryEmptyMessage")}
              detail={tr("worldBoards.sbHistoryEmptyDetail")}
            />
          ) : (
            history.rows.slice(0, PROJECT_CAP).map((h) => (
              <NativeBoardRow
                key={h.id}
                isLight={isLight}
                title={h.label}
                detail={[h.generationType, historyStatusWord(h, sbStrings), fmtDate(h.createdAt, i18n.language)].filter(Boolean).join(" · ") || undefined}
                meta={
                  h.creditsUsed !== null && h.creditsUsed > 0
                    ? tr("worldBoards.sbProjectCredits", { amount: h.creditsUsed.toLocaleString(i18n.language) })
                    : undefined
                }
              />
            ))
          )}
        </NativeBoard>
      )}
    </div>
  );
}
