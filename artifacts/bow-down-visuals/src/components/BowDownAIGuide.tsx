import { apiErrorMessage, plainErrorText } from "../lib/api-error";
import { useState, useEffect, useCallback, useRef } from "react";
import { useTranslation } from "react-i18next";
import {
  ListMusic, Play, Pause, Volume2, VolumeX,
  Minimize2, ChevronUp, GripHorizontal,
  Upload, Trash2, Loader2, RotateCcw,
} from "lucide-react";
import { useThemePlayer } from "@/contexts/ThemePlayerContext";
import { themeRowView } from "@/lib/theme-row-state";
import { useAuth } from "@/contexts/AuthContext";
import i18n from "@/lib/i18n";

/* ─── Snap geometry ─────────────────────────────────────────── */

const SNAP_M    = 20;   // px margin from screen edge
const HIDE_MS   = 3500; // ms idle before auto-hide
const PEEK_PX   = 6;    // px left visible as hover target (fine pointers)
/* S27-01: on coarse (touch) pointers a 6px peek is untappable — the
   auto-hidden widget kept a ≥44px gold tab on screen instead, rendered
   as a real button the finger can actually hit. Desktop hover behaviour
   (6px peek + mouseenter reveal) is unchanged. */
export const TOUCH_PEEK_PX = 44;

/** Visible peek width for the current pointer type. */
export function guidePeekPx(coarsePointer: boolean): number {
  return coarsePointer ? TOUCH_PEEK_PX : PEEK_PX;
}

type SnapPt = "TL" | "TC" | "TR" | "RC" | "BR" | "BC" | "BL" | "LC";
const ALL_SNAPS: SnapPt[] = ["TL", "TC", "TR", "RC", "BR", "BC", "BL", "LC"];

/* ─── Top-left floating-chrome keep-out ─────────────────────────
   The shell's top-left chrome stack (corner budget, Stack-28 #58,
   extended stack700 — ONE composed budget, join700 reconciliation),
   all fixed and all ABOVE this widget's z-9990:
   - jackpot banner band: ~57px at document top (in-flow);
   - language switcher / theme toggle / pack picker: top 68, 44 tall
     (z-9000/9999) — bottom edge 112 (the row dropped below the
     banner band in stack700);
   - "Enter the World" pill (lib/world-entry.ts): left-4,
     top-[7.5rem] = 120, py-3 (24) + text-sm line (20) + border (2)
     = 46 tall, ≈170 wide (right edge ≈186), z-[9998] — bottom 166.
   The pill is the LOWEST top-left chrome. The stack500 TL fix (+56,
   y=76) was measured against the toggle row alone and stopped 38px
   short of the pill: at TL the pill painted over the open panel's
   grip + header (owner screenshot, Oct 28). The two stack700 lanes
   then moved the chrome (toggle row 16→68, pill 68→120) and the
   panel seat independently; the join composed them here: a top
   snap whose span reaches into the chrome column
   (x < TOP_CHROME_RIGHT) seats below the pill at 174, which also
   clears the toggle row (112). Desktop-wide TC/TR spans start past
   the column and keep the plain margin. */
const TOP_CHROME_PILL_BOTTOM = 120 + 46;                   // 166
const TOP_CHROME_CLEAR_Y     = TOP_CHROME_PILL_BOTTOM + 8; // 174
const TOP_CHROME_RIGHT       = 190; // pill right edge ≈186, rounded up

/** Y for a top snap: clear of the top-left chrome column when the
    panel's left edge reaches into it, the plain margin otherwise. */
function topSnapY(x: number, m: number): number {
  return x < TOP_CHROME_RIGHT ? TOP_CHROME_CLEAR_Y : m;
}

function snapPos(pt: SnapPt, w: number, h: number) {
  const vw = typeof window !== "undefined" ? window.innerWidth : 1280;
  const vh = typeof window !== "undefined" ? window.innerHeight : 800;
  const m = SNAP_M;
  const cx = Math.round((vw - w) / 2), cy = Math.round((vh - h) / 2);
  const map: Record<SnapPt, { x: number; y: number }> = {
    /* Top snaps route through topSnapY: TL always reaches into the
       chrome column; TC/TR only on viewports narrow enough that
       their span reaches it (phone widths). The column seat (174)
       subsumes the jackpot lane's TL +108 toggle-row clearance —
       the pill hangs lower than the row, so clearing the pill
       clears both. */
    TL: { x: m,          y: topSnapY(m, m)          },
    TC: { x: cx,         y: topSnapY(cx, m)         },
    TR: { x: vw - w - m, y: topSnapY(vw - w - m, m) },
    RC: { x: vw - w - m, y: cy         },
    BR: { x: vw - w - m, y: vh - h - m },
    BC: { x: cx,         y: vh - h - m },
    BL: { x: m,          y: vh - h - m },
    LC: { x: m,          y: cy         },
  };
  return map[pt];
}

function nearestSnap(x: number, y: number, w: number, h: number): SnapPt {
  const cx = x + w / 2, cy = y + h / 2;
  let best: SnapPt = "TL", bestD = Infinity;
  for (const pt of ALL_SNAPS) {
    const a = snapPos(pt, w, h);
    const d = (cx - a.x - w / 2) ** 2 + (cy - a.y - h / 2) ** 2;
    if (d < bestD) { bestD = d; best = pt; }
  }
  return best;
}

/** CSS transform that slides the widget off its nearest edge, leaving peekPx visible. */
export function slideXform(pt: SnapPt, peekPx: number = PEEK_PX): string {
  const off = `${SNAP_M - peekPx}px`;
  if (pt === "TR" || pt === "RC" || pt === "BR") return `translateX(calc(100% + ${off}))`;
  if (pt === "TL" || pt === "LC" || pt === "BL") return `translateX(calc(-100% - ${off}))`;
  if (pt === "TC")                                return `translateY(calc(-100% - ${off}))`;
  /* BC */                                        return `translateY(calc(100%  + ${off}))`;
}

/** Gold peek tab that stays visible at the inside edge after slide. */
function peekStyle(pt: SnapPt, peekPx: number = PEEK_PX): React.CSSProperties {
  const base: React.CSSProperties = {
    position:      "absolute",
    borderRadius:  2,
    background:    "linear-gradient(135deg,rgba(155,117,21,0.90),rgba(218,165,32,0.90))",
    boxShadow:     "0 0 8px rgba(218,165,32,0.60)",
    pointerEvents: "none",
  };
  if (pt === "TR" || pt === "RC" || pt === "BR")
    return { ...base, left: 0,   top: "15%", bottom: "15%", width: peekPx };
  if (pt === "TL" || pt === "LC" || pt === "BL")
    return { ...base, right: 0,  top: "15%", bottom: "15%", width: peekPx };
  if (pt === "TC")
    return { ...base, bottom: 0, left: "25%", right: "25%", height: peekPx };
  /* BC */
  return   { ...base, top: 0,    left: "25%", right: "25%", height: peekPx };
}

/* Snap labels for the indicator dots */
const SNAP_LABELS: Record<SnapPt, string> = {
  TL: i18n.t("bowDownAiGuide.topLeft"), TC: i18n.t("bowDownAiGuide.topCenter"), TR: i18n.t("bowDownAiGuide.topRight"),
  RC: i18n.t("bowDownAiGuide.rightCenter"),
  BR: i18n.t("bowDownAiGuide.bottomRight"), BC: i18n.t("bowDownAiGuide.bottomCenter"), BL: i18n.t("bowDownAiGuide.bottomLeft"),
  LC: i18n.t("bowDownAiGuide.leftCenter"),
};

function savedSnap(): SnapPt {
  try {
    const v = localStorage.getItem("bdv-guide-snap") as SnapPt | null;
    if (v && (ALL_SNAPS as string[]).includes(v)) return v;
  } catch { /* noop */ }
  return "TL";
}
function saveSnap(pt: SnapPt) {
  try { localStorage.setItem("bdv-guide-snap", pt); } catch { /* noop */ }
}

/* ─── Playlist ─── */

interface PlaylistTrack { name: string; url: string }

/** Filename → readable title ("my-song_final.mp3" → "my song final"). */
function displayName(name: string): string {
  const noExt = name.replace(/\.[a-z0-9]+$/i, "");
  const spaced = noExt.replace(/[_-]+/g, " ").trim();
  return spaced || name;
}

/* Uploadable track list. The built-in theme song lives in ThemePlayerRow
 * above and is not part of this list. Playback uses one detached Audio
 * instance (never appended to the DOM) so the theme player's page-media
 * observer ignores it; starting a track pauses the theme song so the two
 * never overlap. */
function PlaylistTracks() {
  const { t } = useTranslation();
  const { getAccessToken } = useAuth();
  const { playing: themePlaying, togglePlay: toggleThemePlay } = useThemePlayer();
  const [tracks, setTracks] = useState<PlaylistTrack[]>([]);
  const [loaded, setLoaded] = useState(false);
  const [loadError, setLoadError] = useState(false);
  const [isAdmin, setIsAdmin] = useState(false);
  const [currentName, setCurrentName] = useState<string | null>(null);
  const [playing, setPlaying] = useState(false);
  const [uploading, setUploading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const audioRef = useRef<HTMLAudioElement | null>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const tracksRef = useRef<PlaylistTrack[]>([]);
  const currentRef = useRef<string | null>(null);
  const playingRef = useRef(false);
  tracksRef.current = tracks;
  playingRef.current = playing;

  const authHeaders = useCallback(async (): Promise<HeadersInit> => {
    try {
      const token = await getAccessToken();
      return token ? { Authorization: `Bearer ${token}` } : {};
    } catch {
      return {};
    }
  }, [getAccessToken]);

  const refresh = useCallback(async () => {
    try {
      const res = await fetch("/api/playlist");
      if (!res.ok) throw new Error("playlist load failed");
      const data = await res.json();
      setTracks(Array.isArray(data.tracks) ? data.tracks : []);
      setLoadError(false);
    } catch {
      /* Keep the previous list — but a failed load is NOT an empty
         playlist: the "No tracks yet" copy is gated on this flag. */
      setLoadError(true);
    } finally {
      setLoaded(true);
    }
  }, []);

  useEffect(() => {
    void refresh();
  }, [refresh]);

  // Owner-only upload/delete controls.
  useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        const res = await fetch("/api/admin/status", {
          headers: await authHeaders(),
        });
        const data = (await res.json().catch(() => ({}))) as {
          isAdmin?: boolean;
        };
        if (!cancelled) setIsAdmin(res.ok && data.isAdmin === true);
      } catch {
        /* not the owner — controls stay hidden */
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [authHeaders]);

  // One detached Audio instance for the whole playlist — never in the DOM.
  useEffect(() => {
    const audio = new Audio();
    audio.preload = "none";
    audioRef.current = audio;

    const beginPlayback = (track: PlaylistTrack) => {
      if (audio.src !== track.url) audio.src = track.url;
      void audio
        .play()
        .then(() => {
          currentRef.current = track.name;
          setCurrentName(track.name);
          playingRef.current = true;
          setPlaying(true);
          setError(null);
        })
        .catch(() => {
          playingRef.current = false;
          setPlaying(false);
          setError(t("bowDownAiGuide.playFailedError"));
        });
    };

    // Auto-advance to the next track; stop at the end of the list.
    const onEnded = () => {
      const list = tracksRef.current;
      const idx = list.findIndex((t) => t.name === currentRef.current);
      const next = idx >= 0 ? list[idx + 1] : undefined;
      if (next) {
        beginPlayback(next);
      } else {
        currentRef.current = null;
        playingRef.current = false;
        setCurrentName(null);
        setPlaying(false);
      }
    };
    audio.addEventListener("ended", onEnded);
    return () => {
      audio.removeEventListener("ended", onEnded);
      audio.pause();
      audioRef.current = null;
    };
  }, []);

  // Mutual exclusion with the theme song: if it starts, stop the track.
  useEffect(() => {
    if (themePlaying && currentRef.current) {
      audioRef.current?.pause();
      currentRef.current = null;
      playingRef.current = false;
      setCurrentName(null);
      setPlaying(false);
    }
  }, [themePlaying]);

  const playTrack = useCallback(
    (track: PlaylistTrack) => {
      const audio = audioRef.current;
      if (!audio) return;
      setError(null);
      if (currentRef.current === track.name && playingRef.current) {
        // Clicking the playing track stops it.
        audio.pause();
        currentRef.current = null;
        playingRef.current = false;
        setCurrentName(null);
        setPlaying(false);
        return;
      }
      if (themePlaying) toggleThemePlay(); // never overlap the theme song
      if (audio.src !== track.url) audio.src = track.url;
      void audio
        .play()
        .then(() => {
          currentRef.current = track.name;
          setCurrentName(track.name);
          playingRef.current = true;
          setPlaying(true);
        })
        .catch(() => setError(t("bowDownAiGuide.playFailedError")));
    },
    [themePlaying, toggleThemePlay],
  );

  const handleFile = useCallback(
    async (file: File) => {
      if (file.size > 25 * 1024 * 1024) {
        setError(t("bowDownAiGuide.tooLargeError"));
        return;
      }
      setUploading(true);
      setError(null);
      try {
        const form = new FormData();
        form.append("track", file);
        const res = await fetch("/api/playlist/upload", {
          method: "POST",
          headers: await authHeaders(),
          body: form,
        });
        const data = (await res.json().catch(() => ({}))) as {
          error?: string;
        };
        if (!res.ok) throw new Error(apiErrorMessage(data, t("bowDownAiGuide.uploadFailedFallback")));
        await refresh();
      } catch (e) {
        setError(plainErrorText(e, t("bowDownAiGuide.uploadFailedFallback")));
      } finally {
        setUploading(false);
        if (fileInputRef.current) fileInputRef.current.value = "";
      }
    },
    [authHeaders, refresh],
  );

  const handleDelete = useCallback(
    async (name: string) => {
      setError(null);
      try {
        const res = await fetch(`/api/playlist/${encodeURIComponent(name)}`, {
          method: "DELETE",
          headers: await authHeaders(),
        });
        if (!res.ok) throw new Error(t("bowDownAiGuide.deleteFailedFallback"));
        if (currentRef.current === name) {
          audioRef.current?.pause();
          currentRef.current = null;
          playingRef.current = false;
          setCurrentName(null);
          setPlaying(false);
        }
        await refresh();
      } catch (e) {
        setError(plainErrorText(e, t("bowDownAiGuide.deleteFailedFallback")));
      }
    },
    [authHeaders, refresh],
  );

  return (
    <div className="space-y-2">
      <p className="text-[10px] font-black text-white/60 uppercase tracking-widest">
        {t("bowDownAiGuide.playlistHeading")}
        {loaded && tracks.length > 0 && (
          <span className="text-yellow-400/60"> · {tracks.length}</span>
        )}
      </p>

      {!loaded ? (
        <div className="flex items-center justify-center py-6 text-white/50">
          <Loader2 className="h-4 w-4 animate-spin" />
        </div>
      ) : tracks.length === 0 && loadError ? (
        <p className="text-[11px] leading-relaxed text-white/40 py-1">
          {t("bowDownAiGuide.loadFailedLead")}{" "}
          <button
            type="button"
            onClick={() => void refresh()}
            className="font-semibold text-yellow-400/80 hover:underline"
            data-testid="btn-retry-playlist"
          >
            {t("bowDownAiGuide.tryAgainBtn")}
          </button>
        </p>
      ) : tracks.length === 0 ? (
        <p className="text-[11px] leading-relaxed text-white/40 py-1">
          {t("bowDownAiGuide.noTracksNote")}
        </p>
      ) : (
        <div className="space-y-1.5">
          {tracks.map((track) => {
            const isCurrent = currentName === track.name;
            const isPlaying = isCurrent && playing;
            return (
              <div
                key={track.name}
                className="flex items-center gap-2 px-2.5 py-2 rounded-xl transition-colors"
                style={{
                  background: isCurrent
                    ? "rgba(218,165,32,0.08)"
                    : "rgba(255,255,255,0.02)",
                  border: `1px solid ${
                    isCurrent
                      ? "rgba(218,165,32,0.30)"
                      : "rgba(255,255,255,0.06)"
                  }`,
                }}
              >
                <button
                  onClick={() => playTrack(track)}
                  aria-label={isPlaying ? t("bowDownAiGuide.stopTrackAria", { name: track.name }) : t("bowDownAiGuide.playTrackAria", { name: track.name })}
                  className="h-7 w-7 rounded-full flex items-center justify-center shrink-0 transition-transform hover:scale-110 active:scale-95"
                  style={
                    isCurrent
                      ? {
                          background:
                            "linear-gradient(135deg,#9B7515,#DAA520)",
                          boxShadow: "0 0 8px rgba(218,165,32,0.50)",
                        }
                      : {
                          background: "rgba(255,255,255,0.06)",
                          border: "1px solid rgba(255,255,255,0.10)",
                        }
                  }
                >
                  {isPlaying ? (
                    <Pause className="h-3 w-3 text-black" fill="black" />
                  ) : (
                    <Play
                      className="h-3 w-3 text-white/70"
                      fill="currentColor"
                      style={{ marginLeft: 1 }}
                    />
                  )}
                </button>
                <p
                  className="flex-1 min-w-0 text-[11px] font-semibold truncate"
                  style={{
                    color: isCurrent
                      ? "rgba(255,215,0,0.90)"
                      : "rgba(255,255,255,0.65)",
                  }}
                  title={track.name}
                >
                  {displayName(track.name)}
                </p>
                {isPlaying && (
                  <div className="flex items-end gap-[2px]" style={{ height: 7 }}>
                    {[0, 1, 2].map((i) => (
                      <div
                        key={i}
                        style={{
                          width: 2,
                          borderRadius: 1,
                          background:
                            "linear-gradient(to top,#9B7515,#FFD700)",
                          height: 7,
                          animation: `bdvEq${i} 0.6s ease-in-out ${i * 0.12}s infinite alternate`,
                        }}
                      />
                    ))}
                  </div>
                )}
                {isAdmin && (
                  <button
                    onClick={() => void handleDelete(track.name)}
                    aria-label={t("bowDownAiGuide.deleteTrackAria", { name: track.name })}
                    title={t("bowDownAiGuide.deleteTrackTitle")}
                    className="h-6 w-6 flex items-center justify-center rounded-lg text-white/50 hover:text-red-400/90 transition-colors shrink-0"
                  >
                    <Trash2 className="h-3.5 w-3.5" />
                  </button>
                )}
              </div>
            );
          })}
        </div>
      )}

      {isAdmin && (
        <>
          <input
            ref={fileInputRef}
            type="file"
            accept="audio/*,.mp3,.wav,.m4a,.ogg,.flac"
            className="hidden"
            aria-label={t("bowDownAiGuide.uploadSongAria")}
            onChange={(e) => {
              const f = e.target.files?.[0];
              if (f) void handleFile(f);
            }}
          />
          <button
            onClick={() => fileInputRef.current?.click()}
            disabled={uploading}
            className="w-full flex items-center justify-center gap-2 px-3 py-2 rounded-xl text-[11px] font-bold transition-colors disabled:opacity-50"
            style={{
              border: "1px dashed rgba(218,165,32,0.30)",
              color: "rgba(255,215,0,0.85)",
              background: "rgba(218,165,32,0.04)",
            }}
          >
            {uploading ? (
              <Loader2 className="h-3.5 w-3.5 animate-spin" />
            ) : (
              <Upload className="h-3.5 w-3.5" />
            )}
            {uploading ? t("bowDownAiGuide.uploadingLabel") : t("bowDownAiGuide.uploadSongBtn")}
          </button>
        </>
      )}

      {error && (
        <p className="text-[11px] text-red-400/80" role="alert">
          {error}
        </p>
      )}
    </div>
  );
}

/* ─── localStorage open/closed ─── */
const LS_OPEN = "bdv_guide_open";
function readOpen() {
  try { return localStorage.getItem(LS_OPEN) !== "false"; } catch { return true; }
}
function saveOpen(v: boolean) {
  try { localStorage.setItem(LS_OPEN, v ? "true" : "false"); } catch { /* noop */ }
}

/* ─── Theme player row ─── */
function ThemePlayerRow() {
  const { t } = useTranslation();
  const { status, checking, playFailed, playing, muted, volume, togglePlay, toggleMute, setVolume, reprobe } = useThemePlayer();
  const loaded      = status === "ready";
  const missing     = status === "missing";
  const failed      = status === "error";
  /* stack700: the body card, the header suffix and the help line all
     come from this ONE decision (lib/theme-row-state.ts), so they can
     never contradict each other again — the way the pre-Lane-T
     "— coming soon" suffix (keyed on missing) used to render on top
     of Lane T's "Tap to retry" card (keyed on unavailable). */
  const view        = themeRowView({ status, playFailed, playing });

  return (
    <div className="space-y-2">
      <p className="text-[10px] font-black text-white/60 uppercase tracking-widest flex items-center gap-1.5">
        <span className={`inline-block w-1.5 h-1.5 rounded-full ${loaded ? "bg-green-400" : failed ? "bg-red-400/60" : missing ? "bg-[#C9A84C]/70" : "bg-yellow-400/60"}`} />
        {t("bowDownAiGuide.themeSongHeading")}
        {/* At most ONE suffix, the one themeRowView chose: an element
            error names itself ("couldn't load"); a rejected manual
            play() is a real, named state ("couldn't play" — Lane T:
            not the old silent no-op where the button claimed playing).
            "missing" takes NO suffix — since Lane T it means 'the
            probe just failed, recoverable', and its retry card below
            is the whole state; the old "— coming soon" claim for the
            same status contradicted that card (stack700). Red stays
            reserved for real errors (f9ad41643). */}
        {view.suffix === "couldnt-load" && <span className="text-red-400/60 font-normal normal-case tracking-normal ml-1">{t("bowDownAiGuide.couldntLoadSuffix")}</span>}
        {view.suffix === "couldnt-play" && <span className="text-red-400/80 font-normal normal-case tracking-normal ml-1">{t("bowDownAiGuide.couldntPlaySuffix")}</span>}
      </p>
      {/* Lane T: unavailable is no longer a dead end. The probe failure
          that produced missing/error may have been one transient moment
          (the track itself is healthy), so the row offers tap-to-retry
          wired to the context's reprobe — plus the widget-open backoff
          keeps retrying on its own while this panel is open. During the
          initial "probing" state the normal controls below render, so
          there is always something to press. */}
      {view.card === "retry" ? (
        <button
          onClick={reprobe}
          aria-label={t("bowDownAiGuide.retryThemeAria")}
          className="w-full flex items-center gap-2 px-3 py-2 rounded-xl border border-white/[0.08] bg-white/[0.03] text-left transition-colors hover:border-white/20"
        >
          <span
            className="h-7 w-7 rounded-full flex items-center justify-center shrink-0"
            style={{ background: "linear-gradient(135deg,#9B7515,#DAA520)", boxShadow: "0 0 8px rgba(218,165,32,0.50)" }}
          >
            {checking
              ? <Loader2 className="h-3 w-3 text-black animate-spin" />
              : <RotateCcw className="h-3 w-3 text-black" />
            }
          </span>
          <span className="flex-1 min-w-0">
            <span className="block text-[9px] font-black uppercase tracking-[0.12em] text-yellow-400/70 leading-none">{t("bowDownAiGuide.brandLine")}</span>
            <span className="block text-[10px] text-white/50 mt-1 leading-none">
              {checking ? t("bowDownAiGuide.checkingAgainLabel") : t("bowDownAiGuide.tapToRetryLabel")}
            </span>
          </span>
        </button>
      ) : (
        <div className="flex items-center gap-2 px-3 py-2 rounded-xl border border-white/[0.08] bg-white/[0.03]">
          <button
            onClick={togglePlay}
            aria-label={playing ? t("bowDownAiGuide.pauseThemeAria") : t("bowDownAiGuide.playThemeAria")}
            className="h-8 w-8 rounded-full flex items-center justify-center shrink-0 transition-transform hover:scale-110 active:scale-95"
            style={{ background: "linear-gradient(135deg,#9B7515,#DAA520)", boxShadow: "0 0 8px rgba(218,165,32,0.50)" }}
          >
            {playing
              ? <Pause className="h-3 w-3 text-black" fill="black" />
              : <Play  className="h-3 w-3 text-black" fill="black" style={{ marginLeft: 1 }} />
            }
          </button>
          <div className="flex-1 min-w-0">
            <p className="text-[9px] font-black uppercase tracking-[0.12em] text-yellow-400/70 leading-none">{t("bowDownAiGuide.brandLine")}</p>
            {playing && (
              <div className="flex items-end gap-[2px] mt-1" style={{ height: 7 }}>
                {["0s","0.12s","0.22s","0.08s"].map((delay, i) => (
                  <div key={i} style={{
                    width: 2, borderRadius: 1,
                    background: "linear-gradient(to top,#9B7515,#FFD700)",
                    height: 7,
                    animation: `bdvEq${i} 0.6s ease-in-out ${delay} infinite alternate`,
                  }} />
                ))}
              </div>
            )}
          </div>
          <input
            type="range" min={0} max={1} step={0.05}
            value={muted ? 0 : volume}
            onChange={(e) => setVolume(parseFloat(e.target.value))}
            className="w-16 h-1 accent-yellow-500 cursor-pointer"
            aria-label={t("bowDownAiGuide.themeVolumeAria")}
          />
          <button
            onClick={toggleMute}
            aria-label={muted ? t("bowDownAiGuide.unmuteThemeAria") : t("bowDownAiGuide.muteThemeAria")}
            className="h-8 w-8 flex items-center justify-center rounded-lg border border-white/10 bg-white/[0.04] text-white/50 hover:text-white hover:border-white/20 transition-colors shrink-0"
          >
            {muted ? <VolumeX className="h-3.5 w-3.5" /> : <Volume2 className="h-3.5 w-3.5" />}
          </button>
        </div>
      )}
      {/* Recoverable play failure: the play button above is the retry. */}
      {view.playHelp && (
        <p className="text-[10px] text-red-400/80 leading-snug">
          {t("bowDownAiGuide.playHelpText")}
        </p>
      )}
    </div>
  );
}

/* ─── Snap position indicator dots ─── */
function SnapDots({ current }: { current: SnapPt }) {
  const positions: { pt: SnapPt; style: React.CSSProperties }[] = [
    { pt: "TL", style: { top: 0,    left: 0  } },
    { pt: "TC", style: { top: 0,    left: "50%", transform: "translateX(-50%)" } },
    { pt: "TR", style: { top: 0,    right: 0 } },
    { pt: "RC", style: { top: "50%", right: 0, transform: "translateY(-50%)" } },
    { pt: "BR", style: { bottom: 0, right: 0 } },
    { pt: "BC", style: { bottom: 0, left: "50%", transform: "translateX(-50%)" } },
    { pt: "BL", style: { bottom: 0, left: 0  } },
    { pt: "LC", style: { top: "50%", left: 0, transform: "translateY(-50%)" } },
  ];
  return (
    <div
      className="absolute inset-0 pointer-events-none"
      aria-hidden="true"
      style={{ borderRadius: "inherit" }}
    >
      {positions.map(({ pt, style }) => (
        <div
          key={pt}
          title={SNAP_LABELS[pt]}
          style={{
            position: "absolute",
            width: 6, height: 6, borderRadius: "50%",
            background: pt === current
              ? "rgba(218,165,32,0.95)"
              : "rgba(255,255,255,0.15)",
            boxShadow: pt === current ? "0 0 6px rgba(218,165,32,0.80)" : "none",
            transition: "background 0.25s, box-shadow 0.25s",
            margin: 4,
            ...style,
          }}
        />
      ))}
    </div>
  );
}

/* ─── Main component ─────────────────────────────────────────── */

export function BowDownAIGuide() {
  const { t } = useTranslation();
  const elRef      = useRef<HTMLDivElement>(null);
  const dragging   = useRef(false);
  const startPtr   = useRef({ px: 0, py: 0, ex: 0, ey: 0 });
  const posRef     = useRef({ x: 0, y: 0 });
  const hideTimer  = useRef<ReturnType<typeof setTimeout> | null>(null);
  /* Cleanup for the window-level drag listeners (see onPointerDown). */
  const dragCleanup = useRef<(() => void) | null>(null);

  const initSnap   = savedSnap();
  const [pos,          rawSetPos]      = useState(() => snapPos(initSnap, 220, 44));
  const [currentSnap,  setCurrentSnap] = useState<SnapPt>(initSnap);
  const [isSnapping,   setIsSnapping]  = useState(false);
  const [isDragging,   setIsDragging]  = useState(false);
  const [isHidden,     setIsHidden]    = useState(false);  // auto-hidden (peeking)
  const [open,         setOpen]        = useState<boolean>(readOpen);
  /* S27-01: coarse (touch) pointers get the wide tappable peek tab. */
  const [coarsePointer, setCoarsePointer] = useState(false);

  const { playing, setWidgetOpen } = useThemePlayer();

  /* Lane T: tell the theme player when this widget is open. Opening
     re-probes a theme whose boot probe failed (and keeps retrying on
     backoff while open) instead of leaving the failed probe's stale
     state up for the whole session. Cleanup also fires on open flips; setWatching is
     idempotent, so the false→effect→true sequence is harmless. */
  useEffect(() => {
    setWidgetOpen(open);
    return () => setWidgetOpen(false);
  }, [open, setWidgetOpen]);

  useEffect(() => {
    if (typeof window === "undefined" || typeof window.matchMedia !== "function") return;
    const mq = window.matchMedia("(pointer: coarse)");
    const apply = () => setCoarsePointer(mq.matches);
    apply();
    if (typeof mq.addEventListener === "function") {
      mq.addEventListener("change", apply);
      return () => mq.removeEventListener("change", apply);
    }
    return undefined;
  }, []);

  const peekPx = guidePeekPx(coarsePointer);

  /* ── helpers ── */
  function updatePos(p: { x: number; y: number }) {
    posRef.current = p;
    rawSetPos(p);
  }

  function snapTo(pt: SnapPt, w: number, h: number) {
    saveSnap(pt);
    setCurrentSnap(pt);
    setIsSnapping(true);
    updatePos(snapPos(pt, w, h));
    setTimeout(() => setIsSnapping(false), 400);
  }

  const startHideTimer = useCallback(() => {
    if (hideTimer.current) clearTimeout(hideTimer.current);
    hideTimer.current = setTimeout(() => {
      setOpen(false);          // collapse panel on auto-hide
      setIsHidden(true);
    }, HIDE_MS);
  }, []);

  const cancelHideTimer = useCallback(() => {
    if (hideTimer.current) { clearTimeout(hideTimer.current); hideTimer.current = null; }
  }, []);

  /* Reveal the auto-hidden widget (touch tab tap), then re-arm the
     idle timer so it peeks again after HIDE_MS like on desktop. */
  const revealFromPeek = useCallback(() => {
    cancelHideTimer();
    setIsHidden(false);
    startHideTimer();
  }, [cancelHideTimer, startHideTimer]);

  /* ── boot: place at saved snap, start idle timer ── */
  useEffect(() => {
    const el = elRef.current;
    if (!el) return;
    updatePos(snapPos(initSnap, el.offsetWidth, el.offsetHeight));
    startHideTimer();
    return () => {
      if (hideTimer.current) clearTimeout(hideTimer.current);
      /* Drop any in-flight drag listeners. */
      dragCleanup.current?.();
      dragCleanup.current = null;
    };
  }, []); // eslint-disable-line react-hooks/exhaustive-deps

  /* ── resize: re-snap ── */
  useEffect(() => {
    const onResize = () => {
      const el = elRef.current;
      if (!el || dragging.current) return;
      updatePos(snapPos(currentSnap, el.offsetWidth, el.offsetHeight));
    };
    window.addEventListener("resize", onResize);
    return () => window.removeEventListener("resize", onResize);
  }, [currentSnap]);

  /* ── drag handlers ──
     NOTE: deliberately NO setPointerCapture here. Pointer capture retargets
     the pointerup — and, for mouse input, the subsequent click — to the
     capture element, so taps on this panel's buttons were swallowed.
     Releasing capture inside pointerup is NOT enough: the mouse click's
     target is already fixed to the capture element by then. Window-level
     listeners leave hit-testing untouched. */
  function onPointerDown(e: React.PointerEvent<HTMLDivElement>) {
    if ((e.target as HTMLElement).closest("button,input")) return;
    dragging.current = true;
    setIsDragging(true);
    cancelHideTimer();
    setIsHidden(false);
    const el = elRef.current!;
    const rect = el.getBoundingClientRect();
    startPtr.current = { px: e.clientX, py: e.clientY, ex: rect.left, ey: rect.top };
    e.preventDefault();

    const pointerId = e.pointerId;
    dragCleanup.current?.();

    const handleMove = (ev: PointerEvent) => {
      if (ev.pointerId !== pointerId || !dragging.current) return;
      const target = elRef.current!;
      const w = target.offsetWidth, h = target.offsetHeight;
      const { px, py, ex, ey } = startPtr.current;
      const half = SNAP_M / 2;
      updatePos({
        x: Math.max(half, Math.min(window.innerWidth  - w - half, ex + ev.clientX - px)),
        y: Math.max(half, Math.min(window.innerHeight - h - half, ey + ev.clientY - py)),
      });
    };

    const removeListeners = () => {
      window.removeEventListener("pointermove", handleMove);
      window.removeEventListener("pointerup", handleUp);
      window.removeEventListener("pointercancel", handleUp);
      if (dragCleanup.current === removeListeners) dragCleanup.current = null;
    };

    const handleUp = (ev: PointerEvent) => {
      if (ev.pointerId !== pointerId) return;
      removeListeners();
      if (!dragging.current) return;
      dragging.current = false;
      setIsDragging(false);
      const target = elRef.current!;
      const pt = nearestSnap(posRef.current.x, posRef.current.y, target.offsetWidth, target.offsetHeight);
      snapTo(pt, target.offsetWidth, target.offsetHeight);
      startHideTimer();
    };

    dragCleanup.current = removeListeners;
    window.addEventListener("pointermove", handleMove);
    window.addEventListener("pointerup", handleUp);
    window.addEventListener("pointercancel", handleUp);
  }

  function onMouseEnter() {
    cancelHideTimer();
    setIsHidden(false);
  }

  function onMouseLeave() {
    if (!dragging.current) startHideTimer();
  }

  /* ── open/close ── */
  function toggleOpen() {
    const next = !open;
    saveOpen(next);
    setOpen(next);
    // re-snap after next tick when size has settled
    requestAnimationFrame(() => {
      const el = elRef.current;
      if (!el) return;
      updatePos(snapPos(currentSnap, el.offsetWidth, el.offsetHeight));
    });
    cancelHideTimer();
    startHideTimer();
  }

  /* ── transitions ── */
  const transition = [
    isSnapping
      ? "left 0.30s cubic-bezier(0.34,1.56,0.64,1), top 0.30s cubic-bezier(0.34,1.56,0.64,1)"
      : "",
    "transform 0.32s cubic-bezier(0.34,1.56,0.64,1)",
    "opacity 0.20s ease",
  ].filter(Boolean).join(", ");

  return (
    <>
      <style>{`
        @keyframes bdvEq0 { from{height:2px} to{height:7px} }
        @keyframes bdvEq1 { from{height:4px} to{height:7px} }
        @keyframes bdvEq2 { from{height:7px} to{height:2px} }
        @keyframes bdvEq3 { from{height:3px} to{height:7px} }
      `}</style>

      <div
        ref={elRef}
        style={{
          position:         "fixed",
          left:             pos.x,
          top:              pos.y,
          zIndex:           9990,
          width:            open ? 300 : "auto",
          maxHeight:        open ? "min(72vh, 580px)" : "auto",
          display:          "flex",
          flexDirection:    "column",
          transform:        isHidden ? slideXform(currentSnap, peekPx) : "none",
          transition,
          touchAction:      "none",
          userSelect:       "none",
          WebkitUserSelect: "none",
        }}
        onPointerDown={onPointerDown}
        onMouseEnter={onMouseEnter}
        onMouseLeave={onMouseLeave}
      >
        {/* Gold peek tab — visible only when auto-hidden. On touch it is a
            real ≥44px button (S27-01): there is no hover to reveal the
            widget, so the tab itself is the way back in. */}
        {isHidden && coarsePointer ? (
          <button
            type="button"
            data-testid="guide-touch-tab"
            aria-label={t("bowDownAiGuide.showPlaylistAria")}
            onClick={revealFromPeek}
            style={{
              ...peekStyle(currentSnap, peekPx),
              pointerEvents: "auto",
              border:        "none",
              padding:       0,
              cursor:        "pointer",
              minWidth:      TOUCH_PEEK_PX,
              minHeight:     TOUCH_PEEK_PX,
              zIndex:        2,
            }}
          />
        ) : (
          <div
            style={{
              ...peekStyle(currentSnap, peekPx),
              opacity:    isHidden ? 1 : 0,
              transition: "opacity 0.20s ease",
            }}
            aria-hidden="true"
          />
        )}

        {/* Drag grip */}
        <div
          style={{
            display:        "flex",
            justifyContent: "center",
            alignItems:     "center",
            paddingBottom:  2,
            cursor:         isDragging ? "grabbing" : "grab",
            opacity:        isHidden ? 0 : 1,
            transition:     "opacity 0.15s ease",
          }}
          title={t("bowDownAiGuide.dragTitle")}
        >
          <GripHorizontal size={13} style={{ color: "rgba(218,165,32,0.40)" }} />
        </div>

        {/* ── Expanded panel ── */}
        {open && (
          <div
            className="flex flex-col rounded-2xl border shadow-2xl overflow-hidden bdv-playlist-widget"
            style={{
              background:     "rgba(6,6,6,0.96)",
              backdropFilter: "blur(20px)",
              borderColor:    "rgba(218,165,32,0.18)",
              maxHeight:      "min(72vh, 560px)",
              position:       "relative",
            }}
          >
            {/* Snap dots indicator */}
            <SnapDots current={currentSnap} />

            {/* Header */}
            <div
              className="flex items-center justify-between px-4 py-3 shrink-0"
              style={{ borderBottom: "1px solid rgba(218,165,32,0.12)" }}
            >
              <div className="flex items-center gap-2.5">
                <div
                  className="h-7 w-7 rounded-lg flex items-center justify-center shrink-0"
                  style={{
                    background: "linear-gradient(135deg,rgba(155,117,21,0.6),rgba(218,165,32,0.3))",
                    border:     "1px solid rgba(218,165,32,0.30)",
                  }}
                >
                  <ListMusic className="h-3.5 w-3.5 text-yellow-400" />
                </div>
                <div>
                  <p className="text-[11px] font-black text-white leading-none">{t("bowDownAiGuide.playlistTitle")}</p>
                  <p className="text-[9px] text-yellow-400/50 leading-none mt-0.5">
                    {SNAP_LABELS[currentSnap]}{t("bowDownAiGuide.snapActiveSuffix")}
                  </p>
                </div>
              </div>
              {/* S27-02: visual chip stays 24px; the hit area grows to
                  40×40 via an invisible ::after extension. */}
              <button
                onClick={toggleOpen}
                className="relative flex items-center justify-center h-8 w-8 rounded-lg border border-white/10 bg-white/[0.04] text-white/40 hover:text-white hover:border-white/20 transition-colors after:absolute after:-inset-2 after:content-['']"
                aria-label={t("bowDownAiGuide.minimizePlaylistAria")}
              >
                <Minimize2 className="h-3 w-3" />
              </button>
            </div>

            {/* Scrollable body */}
            <div className="flex-1 overflow-y-auto px-4 py-4 space-y-5">

              <ThemePlayerRow />

              <div style={{ height: 1, background: "rgba(255,255,255,0.05)" }} />

              {/* Playlist */}
              <PlaylistTracks />

            </div>
          </div>
        )}

        {/* ── Collapsed pill ── */}
        {!open && (
          <div
            style={{
              position: "relative",
              opacity:  isHidden ? 0 : 1,
              transition: "opacity 0.15s ease",
            }}
          >
            {/* Snap dots on pill */}
            <SnapDots current={currentSnap} />

            <button
              onClick={toggleOpen}
              className="flex items-center gap-2 px-4 py-2.5 rounded-2xl shadow-2xl bdv-mini-player"
              style={{
                background:     "rgba(6,6,6,0.92)",
                border:         "1px solid rgba(218,165,32,0.28)",
                backdropFilter: "blur(16px)",
                boxShadow:      "0 0 20px rgba(218,165,32,0.12), 0 4px 24px rgba(0,0,0,0.60)",
                cursor:         isDragging ? "grabbing" : "pointer",
              }}
              aria-label={t("bowDownAiGuide.openPlaylistAria")}
            >
              <div
                className="h-6 w-6 rounded-lg flex items-center justify-center shrink-0"
                style={{ background: "linear-gradient(135deg,rgba(155,117,21,0.7),rgba(218,165,32,0.4))", border: "1px solid rgba(218,165,32,0.35)" }}
              >
                <ListMusic className="h-3.5 w-3.5 text-yellow-400" />
              </div>
              {playing && (
                <div className="flex items-end gap-[1.5px]" style={{ height: 8 }}>
                  {[0,1,2,3].map((i) => (
                    <div key={i} style={{
                      width: 2, borderRadius: 1,
                      background: "linear-gradient(to top,#9B7515,#FFD700)",
                      height: 8,
                      animation: `bdvEq${i} 0.6s ease-in-out ${i * 0.1}s infinite alternate`,
                    }} />
                  ))}
                </div>
              )}
              <ChevronUp className="h-3.5 w-3.5 text-yellow-400/60 shrink-0" />
            </button>
          </div>
        )}
      </div>
    </>
  );
}
