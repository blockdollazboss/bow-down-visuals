/**
 * Timeline lock — the Studio Editor's "Lock Timeline" made real.
 *
 * The lock state itself lives in `EditorSettings.timelineLocked` (see
 * lib/editor-settings.ts) so it follows the editor's normal state flow:
 * every surface already receives `settings`/`setSettings`, and the flag
 * persists with the project's saved editor settings — no separate store.
 *
 * While locked, the timeline's clips cannot be moved, trimmed, split,
 * deleted, or otherwise edited. Enforcement is layered:
 *   1. The video-editor page's wrapped `setScenes` refuses any scenes
 *      change (every section receives those wrapped setters), and its
 *      wrapped `setSettings` refuses any change that rewrites the
 *      per-clip edits record (`settings.clips`).
 *   2. The timeline surfaces (TimelineDock, StudioEditorSection) gate
 *      their own controls so a locked timeline never starts a drag,
 *      split, or menu edit in the first place.
 * Playback, selection, zoom/scroll, and export are NOT gated — they never
 * rewrite scenes or per-clip edits.
 *
 * The predicates here are pure so the exact rules the wrappers enforce
 * are unit-testable (lib/timeline-lock.test.ts).
 */
import i18n from "i18next";
import type { EditorSettings } from "./editor-settings";
import type { SceneData } from "./scene-parser";

/** User-facing explanation shown when an edit is refused because of the lock.
 *  English source of the `timelineLock.message` catalog key (W7-C04); renders
 *  go through timelineLockedMessage() so the member's locale is used. */
export const TIMELINE_LOCKED_MESSAGE =
  "Timeline is locked — unlock it in the Studio tab to edit clips.";

/** The lock explanation in the member's current locale (W7-C04).
 *  Reads the shared i18next singleton directly (lib/i18n inits it at app
 *  start); falls back to the English const when i18n is not initialised
 *  (unit tests, SSR) so the reason is never a raw key. */
export function timelineLockedMessage(): string {
  const translated = i18n.t("timelineLock.message");
  return translated && translated !== "timelineLock.message"
    ? translated
    : TIMELINE_LOCKED_MESSAGE;
}

/** True when the timeline lock is engaged for these settings. */
export function isTimelineLocked(
  settings: Pick<EditorSettings, "timelineLocked"> | null | undefined,
): boolean {
  return settings?.timelineLocked === true;
}

/**
 * A scenes change is blocked while the timeline is locked. Every real
 * timeline mutation (move/reorder, split, delete, duplicate, paste,
 * rename, replace, add-a-clip) replaces the scenes array, so refusing
 * array changes while locked covers them all at the page chokepoint.
 * Only the project-load effect bypasses this via the page's internal
 * setters — loading establishes the state (including the lock flag
 * itself) and is not a user edit.
 */
export function timelineLockBlocksScenesChange(
  settings: Pick<EditorSettings, "timelineLocked"> | null | undefined,
  prev: SceneData[],
  next: SceneData[],
): boolean {
  if (!isTimelineLocked(settings)) return false;
  return next !== prev;
}

/**
 * A settings change is blocked while the timeline is locked ONLY when it
 * rewrites the per-clip edits record (`settings.clips`) — trims, manual
 * positions, transitions, effects, speed, volume, lip-sync attachments
 * all live there. Everything else (playback-adjacent settings, captions,
 * export range, dock layout, …) keeps flowing while locked, and the
 * lock toggle itself is always allowed so the user can unlock.
 */
export function timelineLockBlocksSettingsChange(
  prev: EditorSettings,
  next: EditorSettings,
): boolean {
  if (!isTimelineLocked(prev)) return false;
  /* Locking/unlocking always passes. */
  if (next.timelineLocked !== prev.timelineLocked) return false;
  return next.clips !== prev.clips;
}
