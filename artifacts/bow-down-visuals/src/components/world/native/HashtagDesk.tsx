import { useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { Hash, Loader2, Music2, Play, Search, Trophy, X } from "lucide-react";
import { NativeCard } from "@/components/world/native/NativeCard";
import { NativeEmptyState, NativeErrorState, NativeLoadingState } from "@/components/world/native/NativeStates";
import { deskInputCls } from "@/components/world/native/CreateDeskLeaf";
import { parsePanelPayloadFor } from "@/lib/world/panel-payload";
import {
  fmtHashtagCount,
  hashtagChallengePath,
  hashtagContentCount,
  hashtagPath,
  normalizeHashtag,
  parseHashtagHub,
  type HashtagChallenge,
  type HashtagHub,
  type HashtagMedia,
} from "@/lib/world/hashtag-desk";
import { parseChallengeStandings, type ContestStanding } from "@/lib/world/games-lobby";

/* ─── Hashtag hub, in-world (Stack 50 wave 3, item B-10) ────────
   The 2D hub at /hashtag/:tag — shorts + videos + tracks +
   challenges aggregated for one tag, on GET /api/hashtag/:tag —
   had no World form, and the Shorts desk's challenge hashtags
   sat as inert <span> chips. This desk stacks in the Community
   Hall right under the Shorts desk on the page's own rail
   (lib/world/hashtag-desk.ts is the seam); the chips are now
   buttons that hand their tag here through the panel-payload
   channel (kind "hashtag", addressed to this Hall), and any
   walker can type a tag of their own. Rows play in-World: a
   picked short or video opens the inline player, a picked
   track the inline audio — nothing ejects to the 2D page.
   The rail is public, so guests browse the hub too. A failed
   load renders the failed state with a retry, never an
   invented empty hub (the page's own honesty ruling).

   Wave 4 (B4-14): the hub's challenge rows open too — each is
   a button that expands the challenge in-World on its own
   rail (GET /api/challenges/:slug, the 2D challenge page's
   read), its live standings shaped by the games lobby's seam
   the way the Contests Wall reads them. (No in-World station
   takes a challenge slug — the Games panels' Contests Wall
   shows only the weekly contest — so the opening lives here,
   in the desk the walker is already standing at, exactly as
   the media rows open here.) A failed challenge read is the
   failed state with a retry, never an invented empty board. */

type DeskState = "idle" | "loading" | "ready" | "failed";
type Playing = { kind: "short" | "video" | "track"; media: HashtagMedia } | null;

export function HashtagDesk({
  isLight,
  panelPayload,
}: {
  isLight: boolean;
  isGuest: boolean;
  panelPayload?: unknown;
}) {
  const { t } = useTranslation();
  const muted = isLight ? "text-[#6B5B36]" : "text-white/50";
  const strong = isLight ? "text-[#2a1e07]" : "text-white";
  const goldBtn =
    "inline-flex items-center gap-1.5 rounded-full bg-[#d4af37] px-3.5 py-1.5 text-xs font-bold text-black transition hover:scale-105 disabled:opacity-50 disabled:hover:scale-100 bdv-touch-target";
  const rowCls = `flex w-full items-center gap-3 rounded-xl border px-3 py-2.5 text-left transition bdv-touch-target ${
    isLight ? "border-[#C9A84C]/40 bg-white/50 hover:bg-white/80" : "border-white/10 bg-white/5 hover:bg-white/10"
  }`;

  const payloadTag = (() => {
    const parsed = parsePanelPayloadFor("community-hall", panelPayload);
    return parsed?.kind === "hashtag" ? normalizeHashtag(parsed.tag) : null;
  })();

  const [input, setInput] = useState("");
  const [tag, setTag] = useState<string | null>(null);
  const [state, setState] = useState<DeskState>("idle");
  const [hub, setHub] = useState<HashtagHub | null>(null);
  const [playing, setPlaying] = useState<Playing>(null);
  /* The opened challenge (B4-14): one at a time, its standings
     null while the rail answers, failed its own state. */
  const [openChallengeSlug, setOpenChallengeSlug] = useState<string | null>(null);
  const [standings, setStandings] = useState<ContestStanding[] | null>(null);
  const [challengeFailed, setChallengeFailed] = useState(false);
  const [invalidNote, setInvalidNote] = useState(false);
  const rootRef = useRef<HTMLDivElement | null>(null);
  const lastPayloadTag = useRef<string | null>(null);

  const load = async (next: string) => {
    setTag(next);
    setState("loading");
    setPlaying(null);
    setOpenChallengeSlug(null);
    setStandings(null);
    setChallengeFailed(false);
    try {
      const res = await fetch(hashtagPath(next));
      if (!res.ok) throw new Error(`hashtag ${res.status}`);
      const parsed = parseHashtagHub(await res.json());
      if (!parsed) throw new Error("hashtag shape");
      setHub(parsed);
      setState("ready");
    } catch {
      setHub(null);
      setState("failed");
    }
  };

  /* A chip in the Shorts desk hands its tag through the payload
     channel: when a new one lands, load it and bring the hub
     into view inside the same panel. */
  useEffect(() => {
    if (!payloadTag || payloadTag === lastPayloadTag.current) return;
    lastPayloadTag.current = payloadTag;
    setInput(payloadTag);
    void load(payloadTag);
    rootRef.current?.scrollIntoView({ behavior: "smooth", block: "start" });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [payloadTag]);

  const submit = () => {
    const next = normalizeHashtag(input);
    if (!next) {
      setInvalidNote(true);
      return;
    }
    setInvalidNote(false);
    void load(next);
  };

  /* Open one hub challenge in-World (B4-14): the row expands
     on the challenge's own rail — the same standings read the
     Contests Wall makes — and a second tap folds it shut. */
  const loadChallenge = async (challenge: HashtagChallenge) => {
    setStandings(null);
    setChallengeFailed(false);
    try {
      const res = await fetch(hashtagChallengePath(challenge.slug));
      if (!res.ok) throw new Error(`challenge ${res.status}`);
      setStandings(parseChallengeStandings(await res.json(), 5));
    } catch {
      setChallengeFailed(true);
    }
  };

  const toggleChallenge = (challenge: HashtagChallenge) => {
    if (openChallengeSlug === challenge.slug) {
      setOpenChallengeSlug(null);
      return;
    }
    setOpenChallengeSlug(challenge.slug);
    void loadChallenge(challenge);
  };

  const mediaRow = (m: HashtagMedia, kind: "short" | "video" | "track") => (
    <button
      key={m.id}
      type="button"
      data-testid="world-hashtag-media-row"
      className={rowCls}
      onClick={() => setPlaying({ kind, media: m })}
    >
      {m.thumbnailUrl ? (
        <img src={m.thumbnailUrl} alt={m.title} className="h-12 w-9 shrink-0 rounded-lg object-cover" loading="lazy" />
      ) : (
        <span className={`flex h-12 w-9 shrink-0 items-center justify-center rounded-lg ${isLight ? "bg-[#F3E9CF]" : "bg-white/10"}`}>
          {kind === "track" ? <Music2 className="h-4 w-4 text-[#d4af37]" /> : <Play className="h-4 w-4 text-[#d4af37]" />}
        </span>
      )}
      <span className="min-w-0 flex-1">
        <span className={`block truncate text-sm font-bold ${strong}`}>{m.title}</span>
        <span className={`block text-xs ${muted}`}>
          {t("worldHashtag.byCreator", { name: m.creatorName })} ·{" "}
          {kind === "track"
            ? t("worldHashtag.playsLine", { count: fmtHashtagCount(m.playCount) })
            : t("worldHashtag.viewsLine", { count: fmtHashtagCount(m.viewCount) })}
          {m.downloadPriceCents > 0
            ? ` · ${t("worldHashtag.priceLine", { price: (m.downloadPriceCents / 100).toFixed(2) })}`
            : ""}
        </span>
      </span>
      <Play className="h-4 w-4 shrink-0 text-[#d4af37]" />
    </button>
  );

  const total = hub ? hashtagContentCount(hub) : 0;

  return (
    <NativeCard isLight={isLight} title={t("worldHashtag.deskTitle")}>
      <div data-testid="world-hashtag-desk" className="space-y-3" ref={rootRef}>
        <p className={`flex items-start gap-2 text-xs ${muted}`}>
          <Hash className="mt-0.5 h-3.5 w-3.5 shrink-0 text-[#d4af37]" />
          <span>{t("worldHashtag.tagline")}</span>
        </p>
        <div className="flex gap-2">
          <input
            className={deskInputCls(isLight)}
            value={input}
            onChange={(e) => setInput(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter") submit();
            }}
            placeholder={t("worldHashtag.searchPlaceholder")}
            aria-label={t("worldHashtag.searchPlaceholder")}
          />
          <button type="button" className={goldBtn} onClick={submit} disabled={state === "loading"}>
            {state === "loading" ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Search className="h-3.5 w-3.5" />}
            {t("worldHashtag.searchButton")}
          </button>
        </div>
        {invalidNote && (
          <p className="text-xs font-semibold text-red-400">{t("worldHashtag.invalidTag")}</p>
        )}

        {state === "idle" && (
          <p className={`text-xs ${muted}`}>{t("worldHashtag.hint")}</p>
        )}
        {state === "loading" && (
          <NativeLoadingState isLight={isLight} message={t("worldHashtag.loading")} />
        )}
        {state === "failed" && tag && (
          <div data-testid="world-hashtag-failed">
            <NativeErrorState
              isLight={isLight}
              title={t("worldHashtag.loadFailedTitle")}
              message={t("worldHashtag.loadFailedMessage")}
              onRetry={() => void load(tag)}
            />
          </div>
        )}

        {state === "ready" && hub && (
          <>
            <p className={`text-sm font-black ${strong}`}>
              #{hub.tag}{" "}
              <span className={`text-xs font-semibold ${muted}`}>
                {t("worldHashtag.countLine", { count: fmtHashtagCount(total) })}
              </span>
            </p>

            {playing && (
              <div className={`space-y-2 rounded-xl border p-3 ${isLight ? "border-[#C9A84C]/40 bg-white/50" : "border-white/10 bg-white/5"}`} data-testid="world-hashtag-player">
                <div className="flex items-center justify-between gap-2">
                  <p className={`truncate text-sm font-bold ${strong}`}>{playing.media.title}</p>
                  <button
                    type="button"
                    className={`inline-flex shrink-0 items-center gap-1 text-xs font-bold ${muted}`}
                    onClick={() => setPlaying(null)}
                    aria-label={t("worldHashtag.closePlayer")}
                  >
                    <X className="h-3.5 w-3.5" /> {t("worldHashtag.closePlayer")}
                  </button>
                </div>
                {playing.kind === "track" ? (
                  playing.media.audioUrl ? (
                    <audio controls autoPlay src={playing.media.audioUrl} className="w-full" />
                  ) : (
                    <p className={`text-xs ${muted}`}>{t("worldHashtag.noPlayable")}</p>
                  )
                ) : playing.media.videoUrl ? (
                  <video controls autoPlay src={playing.media.videoUrl} className="max-h-80 w-full rounded-lg bg-black" />
                ) : (
                  <p className={`text-xs ${muted}`}>{t("worldHashtag.noPlayable")}</p>
                )}
              </div>
            )}

            {total === 0 && hub.challenges.length === 0 ? (
              <NativeEmptyState
                isLight={isLight}
                message={t("worldHashtag.emptyMessage", { tag: hub.tag })}
                detail={t("worldHashtag.emptyDetail")}
              />
            ) : (
              <>
                {hub.challenges.length > 0 && (
                  <div className="space-y-2">
                    <p className={`inline-flex items-center gap-1.5 text-xs font-black uppercase tracking-[0.12em] ${muted}`}>
                      <Trophy className="h-3.5 w-3.5" /> {t("worldHashtag.challengesHeading")}
                    </p>
                    {hub.challenges.map((c) => (
                      <div key={c.slug} className="space-y-2">
                        <button
                          type="button"
                          data-testid="world-hashtag-challenge"
                          aria-expanded={openChallengeSlug === c.slug}
                          onClick={() => toggleChallenge(c)}
                          className={rowCls}
                        >
                          <span className={`flex h-12 w-9 shrink-0 items-center justify-center rounded-lg ${isLight ? "bg-[#F3E9CF]" : "bg-white/10"}`}>
                            <Trophy className="h-4 w-4 text-[#d4af37]" />
                          </span>
                          <span className="min-w-0 flex-1">
                            <span className={`block truncate text-sm font-bold ${strong}`}>{c.title}</span>
                            <span className={`block text-xs ${muted}`}>
                              {t("worldHashtag.entriesLine", { count: fmtHashtagCount(c.entryCount) })}
                              {c.prizeText ? ` · ${c.prizeText}` : ""}
                            </span>
                          </span>
                          <span className="shrink-0 text-xs font-bold text-[#d4af37]">{t("worldHashtag.openChallenge")}</span>
                        </button>
                        {openChallengeSlug === c.slug && (
                          <div
                            data-testid="world-hashtag-challenge-open"
                            className={`space-y-1.5 rounded-xl border px-3 py-2.5 ${isLight ? "border-[#C9A84C]/40 bg-white/50" : "border-white/10 bg-white/5"}`}
                          >
                            {challengeFailed ? (
                              <NativeErrorState
                                isLight={isLight}
                                title={t("worldHashtag.challengeLoadFailedTitle")}
                                message={t("worldHashtag.challengeLoadFailed")}
                                onRetry={() => void loadChallenge(c)}
                              />
                            ) : standings === null ? (
                              <NativeLoadingState isLight={isLight} message={t("worldHashtag.challengeLoading")} />
                            ) : standings.length === 0 ? (
                              <p className={`text-xs ${muted}`}>{t("worldHashtag.challengeNoStandings")}</p>
                            ) : (
                              <>
                                <p className={`text-xs font-black uppercase tracking-[0.12em] ${muted}`}>
                                  {t("worldHashtag.challengeStandingsHeading")}
                                </p>
                                {standings.map((s) => (
                                  <p key={s.rank} className={`truncate text-xs ${muted}`}>
                                    {t("worldHashtag.challengeStandingLine", {
                                      rank: s.rank,
                                      title: s.entryTitle,
                                      name: s.creatorName,
                                      votes: fmtHashtagCount(s.votes),
                                      views: fmtHashtagCount(s.views),
                                    })}
                                  </p>
                                ))}
                              </>
                            )}
                          </div>
                        )}
                      </div>
                    ))}
                  </div>
                )}
                {hub.shorts.length > 0 && (
                  <div className="space-y-2">
                    <p className={`text-xs font-black uppercase tracking-[0.12em] ${muted}`}>{t("worldHashtag.shortsHeading")}</p>
                    {hub.shorts.map((m) => mediaRow(m, "short"))}
                  </div>
                )}
                {hub.videos.length > 0 && (
                  <div className="space-y-2">
                    <p className={`text-xs font-black uppercase tracking-[0.12em] ${muted}`}>{t("worldHashtag.videosHeading")}</p>
                    {hub.videos.map((m) => mediaRow(m, "video"))}
                  </div>
                )}
                {hub.tracks.length > 0 && (
                  <div className="space-y-2">
                    <p className={`inline-flex items-center gap-1.5 text-xs font-black uppercase tracking-[0.12em] ${muted}`}>
                      <Music2 className="h-3.5 w-3.5" /> {t("worldHashtag.tracksHeading")}
                    </p>
                    {hub.tracks.map((m) => mediaRow(m, "track"))}
                  </div>
                )}
              </>
            )}
          </>
        )}
      </div>
    </NativeCard>
  );
}
