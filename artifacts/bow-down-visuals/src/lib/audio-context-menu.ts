/**
 * audio-context-menu.ts — the right-click menu items for the timeline's
 * audio (song) lane in the Studio editor's TimelineDock. Pure builder: it
 * only describes items whose handlers are the dock's REAL setters — the
 * same split / crop / fade / sync / loop / volume functions the transport
 * buttons, waveform drag handles and Sync panel already call. Parity with
 * the clip menu (buildClipCtxItems in TimelineDock): timeline lock
 * disables every mutating item with the lock message as tooltip, and a
 * disabled parent never opens its submenu.
 *
 * Volume and the fades are preset submenus (checked = current value) —
 * the continuous controls stay where they already live (waveform drag
 * handles for the fades; the value itself is the new track-level
 * VideoAudioSync.volume/muted edit-plan fields).
 */
import i18n from "i18next";
import type { ContextMenuItem } from "../components/editor/ClipContextMenu";
import type { AudioVideoSyncMode } from "./editor-settings";
import { timelineLockedMessage } from "./timeline-lock";

/* Menu labels keyed into timelineDock.* (W8-C15). The English text rides
   as defaultValue so an uninitialised i18n (unit tests, SSR) renders the
   English source, never a raw key — same contract as timeline-lock. */
function td(key: string, en: string, opts?: Record<string, unknown>): string {
  const v = i18n.t(key, opts ?? {}) as unknown as string;
  if (typeof v === "string" && v && v !== key) return v;
  return en.replace(/\{\{(\w+)\}\}/g, (_m, name: string) => String(opts?.[name] ?? ""));
}

/** Volume steps offered in the menu (the stored value itself is 0–100). */
export const SONG_VOLUME_STEPS: readonly number[] = [0, 25, 50, 75, 100];

/** Fade presets in seconds (0 = off). Drag handles remain the fine control. */
export const SONG_FADE_PRESETS_SEC: readonly number[] = [0, 0.5, 1, 2, 3, 5];

export interface SongSyncModeOption {
  id: AudioVideoSyncMode;
  label: string;
}

export interface SongAudioMenuState {
  /** Timeline lock — every item disabled with the lock reason. */
  locked: boolean;
  /** The playhead sits over a clip that can split (the transport Split gate). */
  canSplit: boolean;
  /** Song-track volume 0–100 (VideoAudioSync.volume). */
  volume: number;
  /** Song-track mute (VideoAudioSync.muted). */
  muted: boolean;
  fadeIn: number;
  fadeOut: number;
  cropEnabled: boolean;
  syncMode: AudioVideoSyncMode;
  loopEnabled: boolean;
  /** A loop region exists (end > start), whether or not playback loops now. */
  loopHasRegion: boolean;
}

export interface SongAudioMenuActions {
  /** The transport Split / S-key handler (splits the clip under the playhead). */
  splitAtPlayhead: () => void;
  setVolume: (volume: number) => void;
  setMuted: (muted: boolean) => void;
  setFadeIn: (sec: number) => void;
  setFadeOut: (sec: number) => void;
  /** The transport "Crop song" toggle. */
  toggleCropSong: () => void;
  setSyncMode: (mode: AudioVideoSyncMode) => void;
  /** The transport loop toggle. */
  toggleLoop: () => void;
  clearLoopRegion: () => void;
}

function fadeLabel(sec: number): string {
  return sec === 0 ? td("timelineDock.fadeOffLabel", "Off") : `${sec}s`;
}

function fadeChecked(current: number, preset: number): boolean {
  return Math.abs(current - preset) < 0.051;
}

export function buildSongAudioContextItems(
  state: SongAudioMenuState,
  syncModes: readonly SongSyncModeOption[],
  actions: SongAudioMenuActions,
): ContextMenuItem[] {
  /* Timeline lock: every mutating item is disabled with the reason shown;
     a disabled parent also never opens its submenu (same rule as the
     clip menu). The handlers stay gated in the dock as backstop. */
  const lockOff = state.locked
    ? { disabled: true, disabledTitle: timelineLockedMessage() }
    : {};

  return [
    {
      key: "split",
      label: td("timelineDock.splitAtPlayheadLabel", "Split at playhead"),
      disabled: state.locked || !state.canSplit,
      disabledTitle: state.locked
        ? timelineLockedMessage()
        : state.canSplit
          ? undefined
          : td("timelineDock.songSplitDisabledTitle", "Move the playhead over a clip to split it"),
      onClick: () => actions.splitAtPlayhead(),
    },
    { key: "div-1", divider: true, label: "" },
    {
      key: "volume",
      label: td("timelineDock.songVolumeLabel", "Song volume — {{volume}}%", { volume: state.volume }),
      ...lockOff,
      children: SONG_VOLUME_STEPS.map((v) => ({
        key: `volume-${v}`,
        label: `${v}%`,
        checked: state.volume === v,
        onClick: () => actions.setVolume(v),
      })),
    },
    {
      key: "mute",
      label: state.muted ? td("timelineDock.unmuteSongLabel", "Unmute song") : td("timelineDock.muteSongLabel", "Mute song"),
      checked: state.muted,
      ...lockOff,
      onClick: () => actions.setMuted(!state.muted),
    },
    {
      key: "fade-in",
      label: td("timelineDock.fadeInLabel", "Fade in"),
      ...lockOff,
      children: SONG_FADE_PRESETS_SEC.map((sec) => ({
        key: `fade-in-${sec}`,
        label: fadeLabel(sec),
        checked: fadeChecked(state.fadeIn, sec),
        onClick: () => actions.setFadeIn(sec),
      })),
    },
    {
      key: "fade-out",
      label: td("timelineDock.fadeOutLabel", "Fade out"),
      ...lockOff,
      children: SONG_FADE_PRESETS_SEC.map((sec) => ({
        key: `fade-out-${sec}`,
        label: fadeLabel(sec),
        checked: fadeChecked(state.fadeOut, sec),
        onClick: () => actions.setFadeOut(sec),
      })),
    },
    { key: "div-2", divider: true, label: "" },
    {
      key: "crop",
      label: td("timelineDock.cropSongLabel", "Crop song"),
      checked: state.cropEnabled,
      ...lockOff,
      onClick: () => actions.toggleCropSong(),
    },
    {
      key: "sync-mode",
      label: td("timelineDock.syncModeLabel", "Sync mode"),
      ...lockOff,
      children: syncModes.map((mode) => ({
        key: `sync-${mode.id}`,
        label: mode.label,
        checked: state.syncMode === mode.id,
        onClick: () => actions.setSyncMode(mode.id),
      })),
    },
    {
      key: "loop",
      label: td("timelineDock.loopRegionLabel", "Loop region"),
      ...lockOff,
      children: [
        {
          key: "loop-toggle",
          label: td("timelineDock.loopPlaybackLabel", "Loop playback"),
          checked: state.loopEnabled,
          onClick: () => actions.toggleLoop(),
        },
        {
          key: "loop-clear",
          label: td("timelineDock.clearLoopRegionLabel", "Clear loop region"),
          disabled: !state.loopHasRegion,
          disabledTitle: state.loopHasRegion
            ? undefined
            : td("timelineDock.loopRegionFirstTitle", "Shift+drag on the waveform to set a loop region first"),
          onClick: () => actions.clearLoopRegion(),
        },
      ],
    },
  ];
}
