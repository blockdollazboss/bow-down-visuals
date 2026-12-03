/**
 * TimelinePreviewPlayer — v5 "audio-as-master-clock"
 *
 * The AUDIO ELEMENT is the master clock.
 * - audio.ontimeupdate fires ~4× per second while audio plays
 * - We read audio.currentTime and derive EVERYTHING from it:
 *     sceneIdx  = which scene is active right now
 *     activeLine = which caption line is active right now
 * - No setInterval, no rAF, no separate timer state
 * - Audio never restarts between scenes; it runs straight through
 *
 * Fallback: if no audioUrl is provided, a setInterval ticks at 100ms
 * so scenes and captions still advance silently.
 *
 * Scene durations: if all timestamps parse to the 5s default AND
 * audioDuration is known, scenes are distributed evenly across the song.
 */
import {
  useState, useEffect, useRef, useCallback, forwardRef, useImperativeHandle,
  type CSSProperties, type RefObject,
} from "react";
import { useTranslation } from "react-i18next";
import {
  Play, Pause, SkipBack, Film, Volume2, ListVideo,
  ChevronDown, ChevronUp, Maximize, Minimize, Info, Eye, Tv2,
} from "lucide-react";
import type { SceneData } from "@/lib/scene-parser";
import type { CaptionLine } from "@/lib/editor-settings";
import { computeSceneTimings, computeManualTimings, type ManualPlacementEdit } from "@/lib/scene-timing";

/* ─── helpers ─────────────────────────────────────────────────── */

function fmt(s: number): string {
  if (!isFinite(s) || s < 0) s = 0;
  return `${Math.floor(s / 60)}:${String(Math.floor(s % 60)).padStart(2, "0")}`;
}

/** Return index of the active scene for time t using cumulative offsets. */
function sceneAt(t: number, offsets: number[]): number {
  for (let i = offsets.length - 1; i >= 0; i--) {
    if (t >= offsets[i]) return i;
  }
  return 0;
}

/** Manual-layout scene lookup — returns -1 when t falls in a gap (before the
 *  first clip, between two clips, or after the last clip), so the caller can
 *  freeze the last rendered frame instead of restarting a clip early/late. */
function sceneAtManual(t: number, timings: { startSec: number; endSec: number }[], order: number[]): number {
  for (const idx of order) {
    const timing = timings[idx];
    if (timing && t >= timing.startSec && t < timing.endSec) return idx;
  }
  return -1;
}

/* ─── component ───────────────────────────────────────────────── */

/** State broadcast to the parent after every audio tick so Live Preview can mirror it */
export interface SharedPreviewState {
  isPlaying: boolean;
  currentTime: number;
  audioDuration: number | null;
  activeSceneIndex: number;
  activeCaption: CaptionLine | null;
}

/** Imperative handle exposed via ref so the master player can control audio */
export interface TimelinePlayerHandle {
  /** Toggle play/pause — resumes from current position or starts from 0 */
  togglePlay: () => void;
  /** Pause if playing (no-op otherwise) — lets the editor playback arbiter
   *  stop the master when the Music Studio mix preview starts, so the two
   *  engines never sound at once. */
  pause: () => void;
  /** Restart playback from the beginning */
  restart: () => void;
  /** Seek to ~1s before the given scene's boundary and play through its transition. */
  previewTransition: (sceneIndex: number) => void;
  /** Seek to an absolute time in seconds (works whether playing or paused). */
  seekTo: (sec: number) => void;
  /** Set audio volume 0–1 */
  setVolume: (vol: number) => void;
  /** Mute or unmute audio */
  setMuted: (muted: boolean) => void;
  /** Set playback rate for audio and video (e.g. 0.5, 1, 1.5, 2) */
  setPlaybackRate: (rate: number) => void;
}

interface TimelinePreviewPlayerProps {
  scenes: SceneData[];
  captionLines: CaptionLine[];
  audioUrl?: string | null;
  initialSceneId?: string | null;
  captionSettings?: {
    textColor?: string;
    background?: boolean;
    outline?: boolean;
    position?: string;
    fontSize?: string;
  };
  /** Called after each audio tick so the parent can mirror state in the Live Preview panel */
  onEngineUpdate?: (state: SharedPreviewState) => void;
  /** When provided, TimelinePreviewPlayer drives this external video element instead of
   *  rendering its own preview area. Pass liveVideoRef from the master player so the
   *  single video element at the top always shows the active clip. */
  externalVideoRef?: RefObject<HTMLVideoElement | null>;
  /** When set, TLP writes the departing clip's src here before switching the main video. */
  outgoingVideoRef?: RefObject<HTMLVideoElement | null>;
  /** Fired after a scene switch while playing. Receives (oldSceneIdx, newSceneIdx). */
  onSceneChange?: (oldIdx: number, newIdx: number) => void;
  /** "manual" enables freeform clip placement (gaps/overlaps) via clipEdits[id].manualStartSec. Defaults to "auto". */
  timelineLayout?: "auto" | "manual";
  /** Per-scene edits keyed by scene id — only manualStartSec is read here. */
  clipEdits?: Record<string, ManualPlacementEdit | undefined>;
  /** Crop/trim window applied to the song — playback is clamped to [startSec, endSec]. */
  songCrop?: { enabled: boolean; startSec: number; endSec: number };
  /** Seconds into the audio track playback should begin — mirrors settings.musicStudio.videoAudio.startSec
   *  and the same offset the exporter applies via `-ss` before the audio input. Timeline time 0 maps to
   *  this point in the underlying track, so preview matches the exported video. */
  audioOffsetSec?: number;
}

export const TimelinePreviewPlayer = forwardRef<TimelinePlayerHandle, TimelinePreviewPlayerProps>(
function TimelinePreviewPlayer({
  scenes,
  captionLines,
  audioUrl,
  initialSceneId,
  captionSettings,
  onEngineUpdate,
  externalVideoRef,
  outgoingVideoRef,
  onSceneChange,
  timelineLayout = "auto",
  clipEdits,
  songCrop,
  audioOffsetSec = 0,
}: TimelinePreviewPlayerProps, ref) {
  const { t } = useTranslation();
  /* Pre-translated here: seekTo() declares its own local `t` (the target
     time), which would shadow this translator inside that scope. */
  const clipLabelPlain = t("timelinePreviewPlayer.clipErrorLabelPlain");

  /* ── Core state ── */
  const [currentTime,   setCurrentTime  ] = useState(0);
  const [audioDuration, setAudioDuration] = useState<number | null>(null);
  const [playing,       setPlaying      ] = useState(false);
  const [audioReady,    setAudioReady   ] = useState(false);
  const [audioPlaying,  setAudioPlaying ] = useState(false);
  const [lastError,     setLastError    ] = useState<string | null>(null);
  const [needsUserTap,  setNeedsUserTap ] = useState(false); // autoplay blocked
  const [debugOpen,     setDebugOpen    ] = useState(false);
  const [isFullscreen,  setIsFullscreen ] = useState(false);
  const [burnPreview,   setBurnPreview  ] = useState(false);
  const [mode,          setMode         ] = useState<"timeline" | "scene">("timeline");

  /* ── Scene timing ─────────────────────────────────────────────
     computeSceneTimings is the SHARED source of truth (also used by
     LipSyncSection) — if every scene has the 5-second default duration
     (meaning no real timestamps were set) AND we know the audio duration,
     it distributes the audio duration evenly across all scenes.      */
  const isManual = timelineLayout === "manual";
  const manualResult = isManual ? computeManualTimings(scenes, audioDuration, clipEdits ?? {}) : null;
  const sceneTimings = isManual ? manualResult!.timings : computeSceneTimings(scenes, audioDuration);
  const offsets  = sceneTimings.map(t => t.startSec);
  const durs     = sceneTimings.map(t => t.durationSec);
  const totalDur = isManual
    ? Math.max(audioDuration ?? 0, sceneTimings.reduce((m, t) => Math.max(m, t.endSec), 0))
    : durs.reduce((a, b) => a + b, 0);

  /* ── Song crop: playback is clamped to [cropStart, cropEnd] when enabled ── */
  const cropEnabled = !!songCrop?.enabled;
  const cropStart = cropEnabled ? songCrop!.startSec : 0;
  const cropEnd = cropEnabled
    ? (songCrop!.endSec > songCrop!.startSec ? songCrop!.endSec : (audioDuration ?? totalDur))
    : (audioDuration ?? totalDur);

  /* ── Audio start offset: timeline time 0 maps to `audioOffsetSec` into the
     underlying track (mirrors the exporter's `-ss` seek). Convert between
     "timeline time" (what scenes/captions are keyed to) and "track time"
     (what the <audio> element's currentTime holds). ── */
  const toTrackTime = useCallback(
    (timelineT: number) => Math.max(0, timelineT) + audioOffsetSec,
    [audioOffsetSec],
  );
  const toTimelineTime = useCallback(
    (trackT: number) => Math.max(0, trackT - audioOffsetSec),
    [audioOffsetSec],
  );

  /* ── Derived from currentTime (no extra state) ── */
  const sceneIdx    = mode === "timeline"
    ? (isManual ? sceneAtManual(currentTime, sceneTimings, manualResult!.order) : sceneAt(currentTime, offsets))
    : Math.max(0, scenes.findIndex(s => s.id === initialSceneId));
  const currentScene = sceneIdx >= 0 ? scenes[sceneIdx] : undefined;
  const hasClip      = !!currentScene?.demoClipUrl;
  const activeLine   = captionLines.find(
    l => l.startSec <= currentTime && currentTime < l.endSec,
  ) ?? null;

  /* ── Stable ref for onEngineUpdate — avoids stale closure issues ── */
  const onEngineUpdateRef = useRef(onEngineUpdate);
  onEngineUpdateRef.current = onEngineUpdate;

  /* ── Broadcast shared engine state after every meaningful change ──
     Fires when playing, currentTime, audioDuration, sceneIdx, or activeLine changes.
     LivePreviewPanel reads this to mirror scenes/captions/time without a second audio element. */
  useEffect(() => {
    onEngineUpdateRef.current?.({
      isPlaying: playing,
      currentTime,
      audioDuration,
      activeSceneIndex: sceneIdx,
      activeCaption: activeLine ?? null,
    });
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [playing, currentTime, audioDuration, sceneIdx, activeLine?.id]);

  /* ── Refs ── */
  const audioRef         = useRef<HTMLAudioElement | null>(null);
  const internalVideoRef = useRef<HTMLVideoElement | null>(null);
  // Use the parent-provided ref when given (so the master player's <video> is the target)
  // otherwise fall back to an internal ref for standalone rendering.
  const videoRef: RefObject<HTMLVideoElement | null> = externalVideoRef ?? internalVideoRef;
  const containerRef  = useRef<HTMLDivElement | null>(null);
  const playingRef    = useRef(false);      // for the no-audio fallback interval
  const currentTimeRef = useRef(0);
  const totalDurRef   = useRef(totalDur);
  const intervalRef   = useRef<ReturnType<typeof setInterval> | null>(null);
  const clipDelayTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  playingRef.current    = playing;
  currentTimeRef.current = currentTime;
  totalDurRef.current   = totalDur;

  /* ── Stable video callback ref ── */
  const setVideoEl = useCallback((el: HTMLVideoElement | null) => {
    videoRef.current = el;
    if (el) el.muted = true;
  }, []);

  /* ── No-audio fallback: setInterval when no audioUrl ── */
  useEffect(() => {
    if (audioUrl) return; // audio is the clock when audioUrl is present
    if (!playing) {
      if (intervalRef.current) { clearInterval(intervalRef.current); intervalRef.current = null; }
      return;
    }
    intervalRef.current = setInterval(() => {
      setCurrentTime(prev => {
        const next = parseFloat((prev + 0.1).toFixed(1));
        currentTimeRef.current = next;
        if (next >= totalDurRef.current) {
          playingRef.current = false;
          setPlaying(false);
          return totalDurRef.current;
        }
        return next;
      });
    }, 100);
    return () => {
      if (intervalRef.current) { clearInterval(intervalRef.current); intervalRef.current = null; }
    };
  }, [playing, audioUrl]);

  /* ── Video: restart clip when scene index changes while playing ── */
  const prevSceneIdxRef = useRef(-999);
  useEffect(() => {
    if (!playing) return;
    if (sceneIdx === prevSceneIdxRef.current) return;
    const prevIdx = prevSceneIdxRef.current;
    prevSceneIdxRef.current = sceneIdx;

    // Copy departing clip to outgoing video BEFORE switching the main ref.
    if (prevIdx >= 0 && outgoingVideoRef?.current && videoRef.current?.src) {
      const og = outgoingVideoRef.current;
      og.src = videoRef.current.src;
      og.currentTime = videoRef.current.currentTime;
      og.muted = true;
      og.play().catch(() => { /* silent — outgoing video is decorative */ });
    }

    // sceneIdx === -1 means we've entered a gap (manual layout only) — freeze
    // the last rendered frame instead of restarting/advancing the clip.
    if (sceneIdx === -1) {
      videoRef.current?.pause();
    } else {
      const scene = scenes[sceneIdx];
      if (scene?.demoClipUrl && videoRef.current) {
        loadClipWithOffset(scene, videoRef.current, t("timelinePreviewPlayer.clipErrorLabel", { n: sceneIdx + 1 }));
      }
    }

    // Notify parent so it can trigger CSS transition.
    if (prevIdx >= 0 && sceneIdx >= 0) {
      onSceneChange?.(prevIdx, sceneIdx);
    }
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [sceneIdx, playing]);

  /* ── Fullscreen tracking ── */
  useEffect(() => {
    const onFSChange = () => setIsFullscreen(
      document.fullscreenElement === containerRef.current,
    );
    document.addEventListener("fullscreenchange", onFSChange);
    return () => document.removeEventListener("fullscreenchange", onFSChange);
  }, []);

  /* ── Cleanup on unmount ── */
  useEffect(() => () => {
    audioRef.current?.pause();
    if (intervalRef.current) clearInterval(intervalRef.current);
    if (clipDelayTimerRef.current) clearTimeout(clipDelayTimerRef.current);
  }, []);

  /* ─── Audio event handlers ────────────────────────────────── */

  /** This is the master clock tick — fires ~4× per second while audio plays */
  function onTimeUpdate() {
    let t = toTimelineTime(audioRef.current?.currentTime ?? audioOffsetSec);
    // Song crop: stop playback the instant we reach the crop end.
    if (cropEnabled && t >= cropEnd) {
      t = cropEnd;
      if (audioRef.current) audioRef.current.currentTime = toTrackTime(cropEnd);
      audioRef.current?.pause();
      videoRef.current?.pause();
      setPlaying(false);
      setAudioPlaying(false);
    }
    setCurrentTime(t);
    currentTimeRef.current = t;
  }

  function onAudioEnded() {
    setPlaying(false);
    setAudioPlaying(false);
  }

  function onLoadedMetadata() {
    const dur = audioRef.current?.duration;
    // audioDuration represents how much track is usable from timeline t=0 —
    // mirrors the exporter, which seeks past audioOffsetSec via `-ss` before decoding.
    if (dur && isFinite(dur)) setAudioDuration(Math.max(0, dur - audioOffsetSec));
    setAudioReady(true);
  }

  function onCanPlayThrough() {
    setAudioReady(true);
  }

  function onAudioError() {
    const err = audioRef.current?.error;
    const msg = err ? t("timelinePreviewPlayer.audioLoadErrorWithCode", { code: err.code, message: err.message }) : t("timelinePreviewPlayer.audioLoadFailedFallback");
    setLastError(msg);
  }

  /* ─── Control functions ────────────────────────────────────── */

  function doAudioPlay(fromTime = 0): void {
    const audio = audioRef.current;
    if (!audio || !audioUrl) return;
    audio.currentTime = toTrackTime(fromTime);
    const p = audio.play();
    p.then(() => {
      setAudioPlaying(true);
      setNeedsUserTap(false);
      setLastError(null);
    }).catch((e: Error) => {
      if (e.name === "NotAllowedError") {
        setNeedsUserTap(true);
        setLastError(t("timelinePreviewPlayer.autoplayBlockedError"));
      } else {
        setLastError(t("timelinePreviewPlayer.audioPlaybackFailed", { message: e.message }));
      }
    });
  }

  /** Load a clip into the video element, applying clipVideoOffsetSec if present.
   *  clipTimeInScene = how many seconds into the scene we already are (for seeks).
   *  Positive offset → delay video start via setTimeout.
   *  Negative offset → skip ahead in the video to advance it. */
  function loadClipWithOffset(
    scene: { demoClipUrl: string | null; clipVideoOffsetSec?: number },
    v: HTMLVideoElement,
    errorLabel: string,
    clipTimeInScene = 0,
    autoplay = true,
  ) {
    if (!scene.demoClipUrl) return;
    const rawOffset = scene.clipVideoOffsetSec ?? 0;
    v.src = scene.demoClipUrl;
    v.muted = true;
    if (clipDelayTimerRef.current) {
      clearTimeout(clipDelayTimerRef.current);
      clipDelayTimerRef.current = null;
    }
    if (rawOffset > 0 && clipTimeInScene === 0) {
      // Positive offset at scene start: pause video, start playing after N ms
      v.currentTime = 0;
      v.pause();
      const delayedSrc = scene.demoClipUrl;
      clipDelayTimerRef.current = setTimeout(() => {
        clipDelayTimerRef.current = null;
        if (videoRef.current && videoRef.current.src === delayedSrc && playingRef.current) {
          videoRef.current.play().catch(() => {});
        }
      }, rawOffset * 1000);
    } else {
      // Negative offset or mid-scene seek: adjust currentTime directly
      v.currentTime = Math.max(0, clipTimeInScene - rawOffset);
      // Only start playback when the caller intends it. A seek on a paused
      // timeline must never autoplay — the old unconditional play() here raced
      // with the sync pause() in seekTo and lost on iOS (clip visibly played).
      if (autoplay) {
        v.play().catch((e: Error) => setLastError(`${errorLabel}: ${e.message}`));
      }
    }
  }

  function startTimeline() {
    const start = cropEnabled ? cropStart : 0;
    setMode("timeline");
    setLastError(null);
    setNeedsUserTap(false);
    setCurrentTime(start);
    currentTimeRef.current = start;
    setPlaying(true);
    prevSceneIdxRef.current = -999; // force video effect to fire for scene 0

    doAudioPlay(start);

    // If no audio, interval handles the clock (via the useEffect above)
    // Start the scene active at the crop/timeline start.
    const startIdx = isManual
      ? sceneAtManual(start, sceneTimings, manualResult!.order)
      : sceneAt(start, offsets);
    const firstScene = startIdx >= 0 ? scenes[startIdx] : undefined;
    if (firstScene?.demoClipUrl && videoRef.current) {
      const clipOffset = Math.max(0, start - (offsets[startIdx] ?? 0));
      loadClipWithOffset(firstScene, videoRef.current, t("timelinePreviewPlayer.clipErrorLabel", { n: 1 }), clipOffset);
    }
  }

  /** Called when the user taps the "Tap to Start" button after autoplay is blocked */
  function tapToStart() {
    setNeedsUserTap(false);
    doAudioPlay(currentTimeRef.current);
  }

  function startScenePreview() {
    const idx   = Math.max(0, scenes.findIndex(s => s.id === initialSceneId));
    const start = offsets[idx] ?? 0;

    setMode("scene");
    setLastError(null);
    setNeedsUserTap(false);
    setCurrentTime(start);
    currentTimeRef.current = start;
    setPlaying(true);
    prevSceneIdxRef.current = -999;

    doAudioPlay(start);

    const scene = scenes[idx];
    if (scene?.demoClipUrl && videoRef.current) {
      loadClipWithOffset(scene, videoRef.current, t("timelinePreviewPlayer.clipErrorLabelPlain"));
    }
  }

  function pauseTimeline() {
    setPlaying(false);
    audioRef.current?.pause();
    setAudioPlaying(false);
    videoRef.current?.pause();
  }

  function resumeTimeline() {
    setPlaying(true);
    doAudioPlay(currentTimeRef.current);
    if (hasClip && videoRef.current) {
      videoRef.current.muted = true;
      videoRef.current.play().catch(() => {});
    }
  }

  function jumpToScene(i: number) {
    const newTime = clampToCrop(offsets[i] ?? 0);
    setCurrentTime(newTime);
    currentTimeRef.current = newTime;
    setMode("timeline");
    prevSceneIdxRef.current = -999;
    if (playing) doAudioPlay(newTime);
    else if (audioRef.current) audioRef.current.currentTime = toTrackTime(newTime);
  }

  function toggleFullscreen() {
    if (!containerRef.current) return;
    if (document.fullscreenElement) void document.exitFullscreen();
    else void containerRef.current.requestFullscreen();
  }

  /** Clamp a target seek time to the active song-crop window, when enabled. */
  function clampToCrop(t: number): number {
    if (!cropEnabled) return Math.max(0, t);
    return Math.max(cropStart, Math.min(t, cropEnd));
  }

  /** Seek ~1s before a scene boundary and play so its transition renders. */
  function previewTransition(sceneIndex: number) {
    const boundary = offsets[sceneIndex] ?? 0;
    const start = clampToCrop(Math.max(0, boundary - 1));
    setMode("timeline");
    setLastError(null);
    setNeedsUserTap(false);
    setCurrentTime(start);
    currentTimeRef.current = start;
    setPlaying(true);
    // Force the scene-change effect to fire as playback crosses into sceneIndex.
    prevSceneIdxRef.current = -999;
    doAudioPlay(start);

    const startIdx = isManual ? sceneAtManual(start, sceneTimings, manualResult!.order) : sceneAt(start, offsets);
    const scene = startIdx >= 0 ? scenes[startIdx] : undefined;
    if (scene?.demoClipUrl && videoRef.current) {
      const clipOffset = Math.max(0, start - (offsets[startIdx] ?? 0));
      loadClipWithOffset(scene, videoRef.current, t("timelinePreviewPlayer.clipErrorLabelPlain"), clipOffset);
    }
  }

  /* ─── Imperative handle for master player ─────────────────── */
  useImperativeHandle(ref, () => ({
    togglePlay() {
      // Use playingRef (not the `playing` state) — this handle is created once
      // via useImperativeHandle, so the state value would be stale. The ref is
      // synced on every render (see playingRef.current = playing above).
      if (playingRef.current) {
        pauseTimeline();
      } else if (currentTimeRef.current > 0) {
        resumeTimeline();
      } else {
        startTimeline();
      }
    },
    pause() {
      // Use playingRef — see togglePlay note above about the stale closure.
      if (playingRef.current) pauseTimeline();
    },
    restart: startTimeline,
    previewTransition,
    seekTo(sec: number) {
      const t = clampToCrop(Math.max(0, Math.min(sec, totalDurRef.current)));
      setCurrentTime(t);
      currentTimeRef.current = t;
      setMode("timeline");
      prevSceneIdxRef.current = -999;
      // Use playingRef — see togglePlay note above about the stale closure.
      const isPlayingNow = playingRef.current;
      if (isPlayingNow) {
        doAudioPlay(t);
      } else if (audioRef.current) {
        audioRef.current.currentTime = toTrackTime(t);
      }
      // Seek video to correct clip position — pass the actual play state so a
      // paused seek never autoplays the clip.
      const idx = isManual ? sceneAtManual(t, sceneTimings, manualResult!.order) : sceneAt(t, offsets);
      const scene = idx >= 0 ? scenes[idx] : undefined;
      if (scene?.demoClipUrl && videoRef.current) {
        const clipOffset = Math.max(0, t - (offsets[idx] ?? 0));
        loadClipWithOffset(scene, videoRef.current, clipLabelPlain, clipOffset, isPlayingNow);
      } else if (videoRef.current) {
        videoRef.current.pause();
      }
    },
    setVolume(vol: number) {
      if (audioRef.current) audioRef.current.volume = Math.max(0, Math.min(1, vol));
    },
    setMuted(m: boolean) {
      if (audioRef.current) audioRef.current.muted = m;
    },
    setPlaybackRate(rate: number) {
      if (audioRef.current) audioRef.current.playbackRate = rate;
      if (videoRef.current) videoRef.current.playbackRate = rate;
    },
  }));

  /* ─── Caption style ─────────────────────────────────────────── */

  const capStyleOverlay: CSSProperties = {
    fontSize: "clamp(14px,3vw,22px)", fontWeight: 800,
    color: captionSettings?.textColor || "#fff",
    background: captionSettings?.background ? "rgba(0,0,0,0.72)" : "transparent",
    textShadow: captionSettings?.outline
      ? "0 0 8px #000,1px 1px 0 #000,-1px -1px 0 #000"
      : "0 2px 8px rgba(0,0,0,0.9)",
    padding: "0.2rem 0.75rem", borderRadius: "0.4rem",
  };

  const capStyleBurn: CSSProperties = {
    fontSize: "clamp(14px,3vw,22px)", fontWeight: 900,
    color: captionSettings?.textColor || "#fff",
    background: "rgba(0,0,0,0.85)",
    textShadow: "2px 2px 0 #000,-2px -2px 0 #000,2px -2px 0 #000,-2px 2px 0 #000",
    padding: "0.25rem 0.9rem", borderRadius: "0.3rem", letterSpacing: "0.02em",
    border: "1px solid rgba(255,255,255,0.08)",
  };

  const capStyle = burnPreview ? capStyleBurn : capStyleOverlay;
  const posClass =
    captionSettings?.position === "Top"     ? "top-3"
    : captionSettings?.position === "Center" ? "top-1/2 -translate-y-1/2"
    : "bottom-6";

  const effectiveDur = audioDuration ?? (isFinite(totalDur) && totalDur > 0 ? totalDur : null);

  /* ─── Render ─────────────────────────────────────────────────── */
  return (
    <div
      ref={containerRef}
      className={
        isFullscreen
          ? "bg-[#080808] flex flex-col w-full h-full overflow-hidden"
          : "bg-[#080808] flex flex-col w-full h-full overflow-hidden"
      }
    >
      {/* Hidden audio element — IS the master clock */}
      {audioUrl && (
        <audio
          ref={audioRef}
          src={audioUrl}
          preload="auto"
          onTimeUpdate={onTimeUpdate}
          onLoadedMetadata={onLoadedMetadata}
          onCanPlayThrough={onCanPlayThrough}
          onEnded={onAudioEnded}
          onError={onAudioError}
          onPlay={() => setAudioPlaying(true)}
          onPause={() => setAudioPlaying(false)}
        />
      )}

      {/* ── Preview area — hidden when externalVideoRef is provided ──────
           When externalVideoRef is set the parent (MasterPreviewPlayer) owns
           the <video> element and displays it at the top. We only render the
           audio engine + controls, not a second preview area here.          */}
      {!externalVideoRef && <div
        className={`relative bg-black ${isFullscreen ? "flex-1 min-h-0" : "aspect-video"}`}
        data-dark-lock
      >
        {hasClip ? (
          <video
            ref={setVideoEl}
            key={currentScene?.demoClipUrl}
            src={currentScene?.demoClipUrl ?? undefined}
            playsInline
            loop={false}
            className="w-full h-full object-contain"
            onError={(e) => {
              const code = (e.currentTarget as HTMLVideoElement).error?.code ?? "?";
              setLastError(t("timelinePreviewPlayer.videoError", { n: sceneIdx + 1, code }));
            }}
            data-testid="timeline-preview-video"
          />
        ) : (
          <div className="w-full h-full flex flex-col items-center justify-center gap-3 bg-gradient-to-br from-[#0f0a00] to-[#050505]">
            <div className="h-16 w-16 rounded-full bg-white/[0.04] border border-white/10 flex items-center justify-center">
              <Film className="h-7 w-7 text-white/50" />
            </div>
            <p className="text-sm font-bold text-white/50">
              {t("timelinePreviewPlayer.scenePlaceholderLabel", { n: sceneIdx + 1, section: currentScene?.section || "—" })}
            </p>
            {currentScene?.lyricLine && (
              <p className="text-xs text-white/50 italic text-center px-6 max-w-xs">
                &ldquo;{currentScene.lyricLine}&rdquo;
              </p>
            )}
            {playing && (
              <p className="font-mono text-[11px] text-primary/50">
                {fmt(currentTime - (offsets[sceneIdx] ?? 0))} / {fmt(durs[sceneIdx] ?? 5)}
              </p>
            )}
            <p className="text-[10px] text-white/50">{t("timelinePreviewPlayer.noClipNote")}</p>
          </div>
        )}

        {/* Caption overlay */}
        {activeLine && (
          <div
            className={`absolute left-0 right-0 px-4 flex justify-center pointer-events-none ${posClass}`}
          >
            <div
              style={capStyle}
              className="text-center leading-snug max-w-[90%]"
              data-testid="timeline-caption-text"
            >
              {activeLine.text}
            </div>
          </div>
        )}

        {/* Scene badge */}
        <div className="absolute top-2 left-2 flex items-center gap-1.5 px-2 py-1 rounded-full bg-black/70 border border-white/10 backdrop-blur-sm">
          <Film className="h-3 w-3 text-primary/60" />
          <span className="text-[10px] font-bold text-white/70">
            {currentScene?.section ? t("timelinePreviewPlayer.sceneBadgeWithSection", { current: sceneIdx + 1, total: scenes.length, section: currentScene.section }) : t("timelinePreviewPlayer.sceneBadge", { current: sceneIdx + 1, total: scenes.length })}
          </span>
        </div>

        {/* Fullscreen toggle */}
        <button
          type="button"
          onClick={toggleFullscreen}
          aria-label={isFullscreen ? t("timelinePreviewPlayer.exitFullscreenLabel") : t("timelinePreviewPlayer.enterFullscreenLabel")}
          title={isFullscreen ? t("timelinePreviewPlayer.exitFullscreenLabel") : t("timelinePreviewPlayer.enterFullscreenLabel")}
          className="absolute top-2 right-2 p-1.5 rounded-lg bg-black/60 border border-white/10 text-white/50 hover:text-white/90 hover:bg-black/80 transition-colors backdrop-blur-sm"
        >
          {isFullscreen ? <Minimize className="h-3.5 w-3.5" /> : <Maximize className="h-3.5 w-3.5" />}
        </button>

        {/* Playing indicator */}
        {playing && (
          <div className="absolute bottom-2 right-2 flex items-center gap-1.5 px-2 py-1 rounded-md bg-primary/90 pointer-events-none">
            <div className="h-1.5 w-1.5 rounded-full bg-black animate-pulse" />
            <span className="text-[10px] font-black text-black uppercase tracking-wide">
              {mode === "scene" ? t("timelinePreviewPlayer.scenePreviewBadge") : t("timelinePreviewPlayer.timelineActiveBadge")}
            </span>
          </div>
        )}

        {/* Overlay play button when stopped */}
        {!playing && !needsUserTap && (
          <button
            type="button"
            onClick={currentTime > 0 ? resumeTimeline : startTimeline}
            className="absolute inset-0 flex items-center justify-center"
            aria-label={t("timelinePreviewPlayer.startPreviewAria")}
          >
            <div className="h-14 w-14 rounded-full bg-primary/20 border border-primary/40 flex items-center justify-center hover:bg-primary/30 transition-colors backdrop-blur-sm">
              <Play className="h-6 w-6 text-primary ml-0.5" />
            </div>
          </button>
        )}

        {/* Tap-to-start overlay — shown when autoplay is blocked */}
        {needsUserTap && (
          <button
            type="button"
            onClick={tapToStart}
            className="absolute inset-0 flex flex-col items-center justify-center gap-3 bg-black/70 backdrop-blur-sm"
            data-testid="tap-to-start-btn"
          >
            <div className="h-16 w-16 rounded-full bg-primary/20 border-2 border-primary/60 flex items-center justify-center hover:bg-primary/30 transition-colors">
              <Volume2 className="h-7 w-7 text-primary" />
            </div>
            <p className="text-sm font-black text-white">{t("timelinePreviewPlayer.tapToStartTitle")}</p>
            <p className="text-xs text-white/40 text-center max-w-xs px-4">
              {t("timelinePreviewPlayer.tapToStartSub")}
            </p>
          </button>
        )}
      </div>}

      {/* ── Controls ─────────────────────────────────────────── */}
      <div
        className="px-4 py-3 border-t border-white/[0.05] space-y-3 shrink-0"
      >
        {/* Caption overlay info */}
        {!isFullscreen && (
          <div className="flex items-start gap-2 px-3 py-2 rounded-lg border border-white/[0.07] bg-white/[0.02] text-[10px] text-white/50 leading-relaxed">
            <Info className="h-3 w-3 shrink-0 mt-0.5 text-white/50" />
            <span>
              {t("timelinePreviewPlayer.captionInfoLead")} <strong className="text-white/50">{t("timelinePreviewPlayer.captionInfoStrong")}</strong>{t("timelinePreviewPlayer.captionInfoMid")} {" "}
              <button type="button" onClick={toggleFullscreen} className="text-primary/60 underline hover:text-primary transition-colors">
                {t("timelinePreviewPlayer.captionInfoLink")}
              </button>{t("timelinePreviewPlayer.captionInfoTail")} <strong className="text-white/50">{t("timelinePreviewPlayer.captionInfoExport")}</strong>{t("timelinePreviewPlayer.captionInfoEnd")}
            </span>
          </div>
        )}

        {/* Primary buttons */}
        <div className="flex gap-2">
          <button
            type="button"
            data-testid="preview-timeline-btn"
            onClick={startTimeline}
            className={`flex-1 flex items-center justify-center gap-1.5 px-3 py-2.5 rounded-lg text-xs font-bold border transition-colors ${
              mode === "timeline" && playing
                ? "border-primary/60 bg-primary/15 text-primary"
                : "border-white/10 bg-white/[0.04] text-white/60 hover:text-white/90 hover:border-white/20"
            }`}
          >
            <ListVideo className="h-3.5 w-3.5" /> {t("timelinePreviewPlayer.previewTimelineBtn")}
          </button>
          <button
            type="button"
            data-testid="preview-scene-btn"
            onClick={startScenePreview}
            className={`flex-1 flex items-center justify-center gap-1.5 px-3 py-2.5 rounded-lg text-xs font-bold border transition-colors ${
              mode === "scene" && playing
                ? "border-primary/60 bg-primary/15 text-primary"
                : "border-white/10 bg-white/[0.04] text-white/60 hover:text-white/90 hover:border-white/20"
            }`}
          >
            <Film className="h-3.5 w-3.5" /> {t("timelinePreviewPlayer.previewSceneBtn")}
          </button>
        </div>

        {/* Playback row */}
        <div className="flex gap-2">
          <button
            type="button"
            data-testid="preview-restart-btn"
            onClick={startTimeline}
            className="flex items-center justify-center gap-1.5 px-3 py-2 rounded-lg text-xs font-bold border border-white/10 bg-white/[0.03] text-white/50 hover:text-white/80 transition-colors"
          >
            <SkipBack className="h-3.5 w-3.5" /> {t("timelinePreviewPlayer.restartBtn")}
          </button>
          <button
            type="button"
            data-testid="preview-pause-btn"
            onClick={playing ? pauseTimeline : resumeTimeline}
            className="flex-1 flex items-center justify-center gap-1.5 px-3 py-2 rounded-lg text-xs font-bold border border-white/10 bg-white/[0.03] text-white/50 hover:text-white/80 transition-colors"
          >
            {playing
              ? <><Pause className="h-3.5 w-3.5" /> {t("timelinePreviewPlayer.pauseTimelineBtn")}</>
              : <><Play  className="h-3.5 w-3.5" /> {t("timelinePreviewPlayer.resumeTimelineBtn")}</>}
          </button>
          <button
            type="button"
            onClick={toggleFullscreen}
            aria-label={isFullscreen ? t("timelinePreviewPlayer.exitFullscreenLabel") : t("timelinePreviewPlayer.enterFullscreenLabel")}
            title={isFullscreen ? t("timelinePreviewPlayer.exitFullscreenLabel") : t("timelinePreviewPlayer.enterFullscreenLabel")}
            className={`flex items-center justify-center gap-1.5 px-3 py-2 rounded-lg text-xs font-bold border transition-colors ${
              isFullscreen
                ? "border-primary/40 bg-primary/10 text-primary"
                : "border-white/10 bg-white/[0.03] text-white/50 hover:text-white/80"
            }`}
          >
            {isFullscreen ? <Minimize className="h-3.5 w-3.5" /> : <Maximize className="h-3.5 w-3.5" />}
          </button>
        </div>

        {/* Burn preview toggle */}
        <button aria-pressed={burnPreview}
          type="button"
          onClick={() => setBurnPreview(b => !b)}
          className={`w-full flex items-center justify-center gap-1.5 px-3 py-2 rounded-lg text-xs font-bold border transition-colors ${
            burnPreview
              ? "border-amber-500/40 bg-amber-500/10 text-amber-300"
              : "border-white/10 bg-white/[0.03] text-white/40 hover:text-white/60"
          }`}
        >
          <Eye className="h-3.5 w-3.5" />
          {burnPreview ? t("timelinePreviewPlayer.burnShowingLabel") : t("timelinePreviewPlayer.burnPreviewLabel")}
        </button>

        {/* PiP warning */}
        <div className="flex items-start gap-2 px-3 py-2 rounded-lg border border-white/[0.06] bg-white/[0.02] text-[10px] text-white/50 leading-relaxed">
          <Tv2 className="h-3 w-3 shrink-0 mt-0.5 text-white/50" />
          <span>
            <strong className="text-white/40">{t("timelinePreviewPlayer.pipStrong")}</strong>{t("timelinePreviewPlayer.pipTail")}
          </span>
        </div>

        {/* Progress bar */}
        <div className="flex items-center gap-2">
          <div className="flex-1 h-1.5 bg-white/10 rounded-full overflow-hidden">
            <div
              className="h-full bg-primary/70 rounded-full transition-none"
              style={{
                width: effectiveDur && effectiveDur > 0
                  ? `${Math.min(100, (currentTime / effectiveDur) * 100)}%`
                  : "0%",
              }}
            />
          </div>
          <span className="text-[10px] font-mono text-white/50 shrink-0 w-[90px] text-right">
            {fmt(currentTime)} / {effectiveDur ? fmt(effectiveDur) : "--:--"}
          </span>
        </div>

        {/* Audio status */}
        <div className="flex items-start gap-1.5 text-[10px]">
          {audioUrl ? (
            <span className={`flex items-center gap-1.5 ${audioPlaying ? "text-blue-400/80" : "text-white/50"}`}>
              <Volume2 className="h-3 w-3 shrink-0 mt-0.5" />
              {audioPlaying
                ? t("timelinePreviewPlayer.audioPlayingStatus")
                : audioReady
                  ? t("timelinePreviewPlayer.audioReadyStatus")
                  : t("timelinePreviewPlayer.audioLoadingStatus")}
            </span>
          ) : (
            <span className="text-amber-400/70 flex items-start gap-1.5">
              <Volume2 className="h-3 w-3 shrink-0 mt-0.5" />
              <span>
                <strong className="text-amber-300/90">{t("timelinePreviewPlayer.noAudioStrong")}</strong>{" "}
                {t("timelinePreviewPlayer.noAudioLead")} <strong className="text-amber-300/90">{t("timelinePreviewPlayer.noAudioMusic")}</strong>{t("timelinePreviewPlayer.noAudioMid")} {" "}
                <strong className="text-amber-300/90">{t("timelinePreviewPlayer.noAudioUseSong")}</strong>{t("timelinePreviewPlayer.noAudioTail")}
              </span>
            </span>
          )}
        </div>

        {/* Error display */}
        {lastError && !needsUserTap && (
          <div className="rounded-lg border border-red-500/30 bg-red-500/10 px-3 py-2 text-[10px] text-red-400 font-mono break-all">
            ⚠ {lastError}
          </div>
        )}

        {/* Scene pills — clicking jumps the audio clock */}
        <div className="flex items-center gap-1.5 overflow-x-auto pb-0.5 scrollbar-none">
          {scenes.map((s, i) => (
            <button
              key={s.id}
              type="button"
              onClick={() => jumpToScene(i)}
              data-testid={`timeline-scene-pill-${i}`}
              title={t("timelinePreviewPlayer.jumpToTitle", { time: fmt(offsets[i] ?? 0) })}
              className={`shrink-0 flex items-center gap-1 px-2 py-0.5 rounded-full border text-[10px] font-bold transition-all ${
                i === sceneIdx
                  ? "border-primary/50 bg-primary/15 text-primary"
                  : "border-white/[0.08] bg-white/[0.02] text-white/50 hover:text-white/60"
              }`}
            >
              <span>{s.section || `#${i + 1}`}</span>
              <span className="text-white/50 text-[8px]">{fmt(offsets[i] ?? 0)}</span>
              {!s.demoClipUrl && <span className="text-white/15 text-[8px]">{t("timelinePreviewPlayer.noClipLabel")}</span>}
            </button>
          ))}
        </div>

        {/* ── Debug panel ── */}
        <div className="border border-white/[0.07] rounded-lg overflow-hidden">
          <button aria-expanded={debugOpen}
            type="button"
            onClick={() => setDebugOpen(o => !o)}
            className="w-full flex items-center justify-between px-3 py-2 text-[10px] font-black text-white/50 uppercase tracking-widest hover:text-white/50 transition-colors"
          >
            <span>{t("timelinePreviewPlayer.debugTitle")}</span>
            {debugOpen ? <ChevronUp className="h-3 w-3" /> : <ChevronDown className="h-3 w-3" />}
          </button>
          {debugOpen && (
            <div className="px-3 pb-3 space-y-0.5 font-mono text-[10px] border-t border-white/[0.06]">
              <DR label="previewMode"         v={mode} />
              <DR label="audio URL/path"      v={audioUrl ? "found ✓" : "MISSING — no song set"} hi={!!audioUrl} err={!audioUrl} />
              <DR label="audio loaded"        v={audioReady ? "yes" : audioUrl ? "loading…" : "no"} hi={audioReady} />
              <DR label="audio playing"       v={audioPlaying ? "YES" : "no"} hi={audioPlaying} />
              <DR label="audio currentTime"   v={`${currentTime.toFixed(2)}s`} hi={playing} />
              <DR label="audio duration"      v={audioDuration != null ? `${audioDuration.toFixed(2)}s` : "unknown"} />
              <DR label="scene timing"        v={sceneTimings.length > 0 && sceneTimings.every(t => !t.hasExplicitEnd) && audioDuration != null ? "evenly distributed" : "from timestamps"} />
              <DR label="scenes loaded"       v={String(scenes.length)} />
              <DR label="active scene index"  v={String(sceneIdx)} />
              <DR label="active scene title"  v={currentScene?.section || "—"} />
              <DR label="scene range"         v={`${fmt(offsets[sceneIdx] ?? 0)}–${fmt((offsets[sceneIdx] ?? 0) + (durs[sceneIdx] ?? 5))}`} />
              <DR label="has clip"            v={hasClip ? "yes" : "no clip — placeholder shown"} />
              <DR label="captions loaded"     v={String(captionLines.length)} />
              <DR label="active caption"      v={
                activeLine
                  ? `"${activeLine.text.slice(0, 50)}" (${activeLine.startSec.toFixed(1)}–${activeLine.endSec.toFixed(1)}s)`
                  : captionLines.length > 0
                    ? `none at ${currentTime.toFixed(1)}s`
                    : "no captions loaded"
              } hi={!!activeLine} />
              <DR label="scene offsets"       v={offsets.map(o => fmt(o)).join(" · ")} />
              <DR label="needs user tap"      v={needsUserTap ? "YES — autoplay blocked" : "no"} err={needsUserTap} />
              <DR label="last error"          v={lastError ?? "none"} err={!!lastError} />
            </div>
          )}
        </div>

      </div>
    </div>
  );
});

/* ─── Debug row ─────────────────────────────────────────────────── */
function DR({
  label, v, hi, err,
}: { label: string; v: string; hi?: boolean; err?: boolean }) {
  return (
    <div className="flex gap-2 pt-0.5">
      <span className="text-white/50 shrink-0 w-[150px]">{label}:</span>
      <span className={err ? "text-red-400" : hi ? "text-primary/80" : "text-white/50"}>{v}</span>
    </div>
  );
}
