import { apiErrorMessage, plainErrorText } from "../lib/api-error";
import { Suspense, lazy, useCallback, useEffect, useRef, useState } from "react";
import { Link } from "wouter";
import { useTranslation } from "react-i18next";
import {
  Loader2, ArrowLeft, Users, Mic, MicOff, PhoneOff, AlertTriangle,
  RotateCcw, Glasses, Send, Crown, Eye, Sparkles, Tv, Shield, Play, Pause, Gauge, Zap,
  Maximize, Minimize, Gamepad2, AudioWaveform, DoorOpen, DoorClosed, Lock,
  Accessibility, Hand, PartyPopper, Music2, RefreshCw, Armchair,
  Megaphone, Bell, BellOff, Volume2, VolumeX, X, Coins, Gem, LockOpen, Camera,
  Pointer, HandHelping, Flag, Drama, PersonStanding, Handshake, ArrowBigDownDash, ArrowBigUpDash,
  Navigation2, Settings2,
} from "lucide-react";
import {
  ACTION_PAGES,
  DEFAULT_ACTION_PAGE,
  actionForKey,
  actionPageById,
  nextActionPage,
  verbRoleOk,
  type ActionPageId,
  type WorldRole,
} from "@/lib/world/bindings";
import { firstGamepad } from "@/lib/world/gamepad";
import { getControllerProfile, padButtonIndex, padWord } from "@/lib/world/controller-profile";
import { isTextEntryElement } from "@/lib/world/hud-idle";
import { useControllerProfile } from "@/hooks/use-controller-profile";
import { useHudIdle } from "@/hooks/use-hud-idle";
import { usePanelPadNav } from "@/hooks/use-panel-pad-nav";
import WorldVirtualKeyboard from "@/components/world/VirtualKeyboard";
import { nearestCourtesy, type FixtureCourtesy } from "@/lib/world/courtesies";
import {
  ACTION_BY_ID,
  type WorldActionId,
  type WorldActionDef,
} from "@/lib/world/actions";
import {
  toggleFullscreen,
  isFullscreenActive,
  fullscreenSupported,
  initialFullscreenRecovery,
  fsRecoveryOnToggle,
  fsRecoveryOnChange,
  fsRecoveryOnReenterClick,
  type FullscreenRecoveryState,
} from "@/lib/world/fullscreen";
import { touchSprintAfter, type TouchSprintAction } from "@/lib/world/sprint";
import { useAuth } from "@/contexts/AuthContext";
import { useUserMode } from "@/contexts/UserModeContext";
import { usePageTitle } from "@/hooks/use-page-title";
import {
  evaluateLevel,
  readSeenLevel,
  writeSeenLevel,
} from "@/lib/world/level-watch";
import { formatMomentLine, QUEST_CLAIMED_EVENT } from "@/lib/world/moments";
import {
  ANNOUNCE_TTL_MS,
  announceLine,
  announceSpeaker,
  cleanHeraldText,
  isAnnounceFresh,
  loadAnnounceMuted,
  storeAnnounceMuted,
} from "@/lib/world/announce";
import {
  WorldClient,
  worldDelay,
  worldOverlay,
  transferNeedsReseat,
  formatLockDuration,
  defaultWorldSocketUrl,
  worldGuestSessionId,
  fetchWorldDirectory,
  fetchWorldEvents,
  HALL_ROOM_ID,
  type WorldStatus,
  type WorldSayEvent,
  type WorldPeer,
  type WorldAnnouncement,
  type WorldScreenState,
  type WorldJukeboxState,
  type WorldKingMomentState,
  type WorldDropState,
  type WorldLockRefusal,
  type PalaceDirectoryEntry,
} from "@/lib/world/world-client";
import {
  canUseWorldLockVerbs,
  doorLockVerb,
  fetchWorldLocks,
  lockWorldDoor,
  unlockWorldDoor,
  lockWorldPerson,
  unlockWorldPerson,
  type WorldLocksDto,
  type WorldPersonLockDto,
} from "@/lib/world/admin-locks";
import {
  isKingMomentLive,
  kingClaimedLine,
  kingDeniedLine,
  kingMomentHeadline,
  kingMomentLine,
  kingStripLine,
} from "@/lib/world/king-moment";
import { playSignatureSound, signatureSounds } from "@/lib/signature-sounds";
import {
  createWorldMediaChoke,
  getWorldVolume,
  scaledWorldVolume,
  setWorldVolume,
  subscribeWorldVolume,
  withWorldVolumeLevel,
  withWorldVolumeMuted,
  worldVolumeGain,
  type WorldVolume,
} from "@/lib/world/volume";
import { monumentBoardData } from "@/lib/world/monument-board";
import {
  directorySlate,
  mergeSlates,
  normalizeWorldEventSlate,
  type PalaceSlateEvent,
} from "@/lib/world/objective-strip";
import { normalizeLeaderboard, type Leaderboard } from "@/lib/world/treasury-quests";
import {
  STAGE_TIP_PRESETS,
  stageTippedLine,
  stageTipDeniedLine,
} from "@/lib/world/stage-tip";
import {
  STAGE_SHOUTOUT_MESSAGE_MAX,
  parseShoutoutOffer,
  stageShoutoutDeniedKey,
  stageShoutoutMessageProblem,
} from "@/lib/world/stage-shoutout";
import {
  EMPTY_DROP_BOOK,
  dropBookClaimSent,
  dropBookClaimed,
  dropBookDenied,
  dropBookForDrop,
  dropClaimInFlight,
  dropClaimView,
  dropClaimedLine,
  dropDeniedLine,
  dropHeadline,
  dropLine,
  type DropClaimBook,
} from "@/lib/world/drop-spectacle";
import {
  parseTutorialStatus,
  tutorialStripLine,
  tutorialGuidance,
  type TutorialStatus,
} from "@/lib/world/tutorial";
import {
  nearestStation,
  stationsInRoom,
  STATION_BY_ID,
  type PalaceStation,
} from "@/lib/world/stations";
import {
  guideView,
  pickGuideTarget,
  sameGuideView,
  type GuideView,
} from "@/lib/world/wayfinding";
import {
  jukeboxPlaybackNow,
  jukeboxNeedsSeek,
} from "@/lib/world/jukebox-sync";
import { newestEditorProjectId, type EditorProjectRow } from "@/lib/world/station-panel";
import {
  COURTYARD_ID,
  GAME_ROOMS_ID,
  HEIGHTS_ID,
  MUSIC_HALL_ID,
  isCreatorRoomId,
  creatorSlugFromRoomId,
  registerCreatorRoomLayout,
} from "@/lib/world/palace-layout";
import { heightsRosterFromDirectory } from "@/lib/world/creator-heights";
import {
  creatorRoomId,
  fetchCreatorRoomDetail,
  parseCreatorRoomParam,
  type CreatorRoomDetail,
} from "@/lib/world/creator-rooms";
import {
  creatorRoomRankLine,
  creatorRoomTierDressing,
} from "@/lib/world/creator-room-tier";
import { creatorRoomDressingSceneParams } from "@/lib/world/creator-room-dressing";
import {
  parsePartyInvite,
  parsePartyRoomSnapshot,
  partySummonsHeadline,
  partyTableSeatState,
  PARTY_GAME_META,
  type PartyOpenRoom,
} from "@/lib/world/games-lobby";
import type { StationPanelTarget } from "@/components/world/StationPanel";
import ControllerMapPanel from "@/components/world/ControllerMapPanel";
import { EmojiTray, KingTokenText } from "@/components/social/KingEmoji";
import { insertAtCursor } from "@/lib/king-emoji";
import { fetchPublicCourt } from "@/lib/royal-court";
import {
  VoiceMesh,
  createBrowserPeerConnection,
  createBrowserVoiceSink,
  createLocalLevelTap,
  createVoiceConnectionSummarizer,
  summarizeVoiceConnections,
  voiceConnectionHeadline,
  type VoicePeerConnectionState,
  type VoiceSignalData,
} from "@/lib/world/voice";
import { fetchVoiceIceServers } from "@/lib/world/voice-ice";
import {
  loadViewMode,
  storeViewMode,
  toggledViewMode,
  type HallViewMode,
} from "@/lib/world/view-mode";
import {
  loadQualityPreference,
  nextQualityPreference,
  qualityPreferenceLabel,
  type QualityPreference,
} from "@/lib/world/quality";
import {
  initialVoiceToggle,
  reduceVoiceToggle,
  canJoinVoice,
  gainPolicyForMode,
  loadVoiceMode,
  nextVoiceMode,
  prevVoiceMode,
  storeVoiceMode,
  VOICE_MODES,
  type VoiceMode,
  type VoiceToggleAction,
  type VoiceToggleState,
} from "@/lib/world/voice-toggle";
import {
  CharacterVoiceShaper,
  loadCharacterVoiceEnabled,
  storeCharacterVoiceEnabled,
  resolveCharacterVoiceProfile,
  shapingParamsFor,
  NEUTRAL_VOICE_PROFILE,
  type CharacterVoiceProfile,
} from "@/lib/world/character-voice";
import type { KingsHallScene, HallScreenSource } from "@/lib/world/hall-scene";
import { normalizeHallTheme, type HallTheme } from "@/lib/world/hall-looks";
import {
  fetchVaultCharacters,
  loadStoredCharacterId,
  storeCharacterId,
  reconcileStoredPick,
  renameVaultCharacter,
  removeVaultCharacter,
  createVaultCharacter,
  fetchVaultAppearance,
  saveVaultAppearance,
  type VaultCharacter,
  type VaultAppearance,
} from "@/lib/world/characters";
import { ChartsRadioPanel } from "@/components/discovery/ChartsRadio";
import WalkInAsPicker from "@/components/world/WalkInAsPicker";
import { SwitchToWebsite } from "@/components/world/SwitchToWebsite";
import { WorldNotificationsBell } from "@/components/world/WorldNotificationsBell";
import { ObjectiveStrip } from "@/components/world/ObjectiveStrip";
import { WorldSettingsPanel } from "@/components/world/WorldSettingsPanel";
import {
  GUEST_EMOTE_PITCH,
  GUEST_SIGN_IN_HREF,
  GUEST_SPEAK_PITCH,
  memberControlsVisible,
} from "@/lib/world/guest-honest";
import { presenceCountText } from "@/lib/world/presence-label";

/* ─── The World — the palace (/world) ───────────────────────────────────────
   One shared VR palace: the King's Hall (a stage and a big screen —
   the featured reel, or a live stream's picture while one is truly
   live) with the Music Hall, Game Rooms, Create Wing and Courtyard
   off it, walked through real doorways. Presence is room-scoped:
   you see and hear the room you stand in. Creators and fans walk it
   together as named avatars; guests visit look-only. Voice has
   modes — Off, Proximity (walk up to someone to talk), Lobby (the
   whole room), Deafen (hear nobody, mic muted, still in the room).
   The 3D scene (three.js) loads ONLY on this route, behind a dynamic
   import in the init effect.
   The hall wears the visitor's site theme (owner's pick, 2026-10-16):
   light theme → the sunlit Golden Hour Palace; dark theme → the
   candlelit Midnight Throne Room. Flip the theme and the room —
   chrome included — re-skins to match.
   Members can walk in as one of their Creative Vault characters
   (the "Walk in as" row): the character's portrait stands in the
   hall on a gold-framed panel, and its lips move with the speaker's
   live voice. Guests keep the classic visit, unchanged. */

/** The app shell's theme, the same way the toggles read it: the
 *  `light`/`dark` class main.tsx and the theme toggles keep on
 *  <html>. Anything that isn't light is the dark hall. */
function currentHallTheme(): HallTheme {
  return normalizeHallTheme(document.documentElement.classList.contains("light") ? "light" : "dark");
}

interface ScreenInfo {
  mode: "live" | "featured" | "video";
  title: string;
  creatorName: string | null;
  streamId: string | null;
  hlsUrl: string | null;
  videoUrl: string | null;
  stage: { name: string; slug: string | null } | null;
  playback: { playing: boolean; positionSec: number } | null;
  videoId: string | null;
}

/** One pick in the screen remote's catalog (ids only ever identify
 *  content — the server re-verifies and re-derives the URL). */
interface ScreenCatalogItem {
  id: string;
  title: string;
  creatorName: string | null;
  mediaKind: "file" | "hls";
  durationSec: number;
}

const ACTION_ICONS: Record<WorldActionId, typeof Hand> = {
  bow: Accessibility,
  wave: Hand,
  cheer: PartyPopper,
  clap: Sparkles,
  dance: Music2,
  spin: RefreshCw,
  sit: Armchair,
  point: Pointer,
  beckon: HandHelping,
  salute: Flag,
  laugh: Drama,
  shrug: PersonStanding,
  highfive: Handshake,
  kneel: ArrowBigDownDash,
};

/** One button on the action bar. A held toggle (Dance, Sit) wears
 *  the solid-gold active state; one-shots are momentary. */
function ActionButton({
  def,
  active,
  isLight,
  onPerform,
}: {
  def: WorldActionDef;
  active: boolean;
  isLight: boolean;
  onPerform: (id: WorldActionId) => void;
}) {
  const Icon = ACTION_ICONS[def.id];
  return (
    <button
      type="button"
      onClick={() => onPerform(def.id)}
      data-testid={`world-action-${def.id}`}
      aria-pressed={def.kind === "toggle" ? active : undefined}
      title={def.kind === "toggle" ? `${def.label} — stays on until you stop it` : def.label}
      className={`bdv-touch-target inline-flex items-center gap-1.5 rounded-full border px-3 py-1.5 text-xs font-bold transition ${
        active
          ? "border-[#d4af37] bg-[#d4af37] text-black"
          : isLight
            ? "border-[#7A5A12]/30 text-[#6B5B36] hover:border-[#7A5A12]/60 hover:text-[#2a1e07]"
            : "border-white/15 text-white/75 hover:border-[#d4af37]/60 hover:text-white"
      }`}
    >
      <Icon className="h-3.5 w-3.5" />
      {def.label}
    </button>
  );
}

/* The station panel universe — every native desk — loads on
 * FIRST OPEN, not with the room (world-perf lane, stack1200).
 * The panel only ever mounts while a station stands open
 * (panelTarget), so its code rides its own chunk behind this
 * lazy door: the same pattern App.tsx's routes and
 * StationPanel's own step-through editor already use. First-load
 * bytes for /world drop by the whole desk tree; the scene, the
 * HUD and the walk are untouched. */
const StationPanel = lazy(() => import("@/components/world/StationPanel"));

/* What stands in the sheet's place while its chunk lands: the
 * sheet's own frame (same anchor, same chrome) with a spinner —
 * a first open on a slow line reads as "opening", never a dead
 * tap or a blank hole (the empty-lie rule). */
function StationPanelFallback({ isLight, label }: { isLight: boolean; label: string }) {
  return (
    <div
      className={`fixed inset-x-0 bottom-0 z-40 max-h-[86dvh] w-full overflow-y-auto overscroll-contain rounded-t-2xl border-t px-4 py-3 pb-[max(0.75rem,env(safe-area-inset-bottom))] shadow-[0_-16px_48px_rgba(0,0,0,0.45)] md:inset-x-6 md:bottom-4 md:rounded-2xl md:border ${
        isLight ? "border-[#C9A84C]/50 bg-[#FBF6E9]" : "border-[#d4af37]/25 bg-[#070605]"
      }`}
      data-testid="world-station-panel-loading"
      role="status"
      aria-label={label}
    >
      <span className={`inline-flex items-center gap-2 text-sm font-black ${isLight ? "text-[#2a1e07]" : "text-white"}`}>
        <Loader2 className="h-4 w-4 animate-spin text-[#d4af37]" /> {label}
      </span>
    </div>
  );
}

/* The Screen panel's Go-Live desks load on FIRST OPEN too
 * (world-perf round 2, stack1200): the seven Live desks render
 * only inside that panel (screenPanelOpen), so their module —
 * LiveDesk.tsx and its go-live rails — rides its own chunk
 * behind this lazy door instead of the /world first-load graph.
 * Same pattern as the station panel above; the desks, their
 * order and their props are untouched (LiveDesksPanel passes
 * down exactly what this page used to render inline). */
const LiveDesksPanel = lazy(() => import("@/components/world/native/LiveDesksPanel"));

/* What stands in the desks' place while their chunk lands: the
 * desks' own frame (the same border-t strip the loaded block
 * opens with) with a spinner — a first open on a slow line reads
 * as "opening", never a dead tap or a blank hole. */
function LiveDesksFallback({ isLight, label }: { isLight: boolean; label: string }) {
  return (
    <div
      className={`mt-4 border-t pt-4 ${isLight ? "border-[#C9A84C]/40" : "border-[#d4af37]/20"}`}
      data-testid="world-live-desks-loading"
      role="status"
      aria-label={label}
    >
      <span className={`inline-flex items-center gap-2 text-sm font-black ${isLight ? "text-[#2a1e07]" : "text-white"}`}>
        <Loader2 className="h-4 w-4 animate-spin text-[#d4af37]" /> {label}
      </span>
    </div>
  );
}

export default function WorldPage() {
  const { t, i18n } = useTranslation();
  usePageTitle(t("wave9.worldPage.pageTitle"), t("wave9.worldPage.pageDescription"));
  const { user, getAccessToken } = useAuth();
  /* The lock cards speak the visitor's language (world.* keys) —
   * the one part of this page's chrome on the translation rails. */
  /* My Creator Level, as this device knows it — the input to the
     level-up detection below (the server keeps the record that
     actually gets witnessed; see runLevelCheck). */
  const { stars } = useUserMode();

  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const roomRef = useRef<HTMLDivElement | null>(null);
  /* The fullscreen root: the PAGE root, not the room box — every
     in-world surface renders under it, so all of it stays visible
     and usable while fullscreen (see lib/world/fullscreen). */
  const pageRef = useRef<HTMLDivElement | null>(null);
  const clientRef = useRef<WorldClient | null>(null);
  const sceneRef = useRef<KingsHallScene | null>(null);
  const meshRef = useRef<VoiceMesh | null>(null);
  const micStreamRef = useRef<MediaStream | null>(null);
  const shaperRef = useRef<CharacterVoiceShaper | null>(null);
  const localTapRef = useRef<{ getLevel: () => number; dispose: () => void } | null>(null);
  const spawnedRef = useRef(false);
  /* The room the say log last announced as entered. onRoomChanged
   * fires not only for doorway transfers but also for a
   * quiet-reconnect landing in the SAME room (the client re-homes
   * the page so the dead socket's voice mesh tears down) — the
   * "You walked into…" line may only speak for an actual change
   * of room, so the handler checks the room against this ref.
   * Seeded at the first landing (the onStatus inside branch,
   * where the header takes its room from) and advanced by the
   * room-changed handler itself. */
  const feedRoomRef = useRef<string | null>(null);

  const [attempt, setAttempt] = useState(0);
  const [status, setStatus] = useState<WorldStatus>("connecting");
  /* The lock refusal behind a locked-out / door-locked status —
   * the cards read the person lock's remaining time from it. The
   * client states it before it states the status, so the status
   * handler below can lift it straight across. */
  const [lockRefusal, setLockRefusal] = useState<WorldLockRefusal | null>(null);
  /* The quiet-reconnect interlude: the client stays "inside" while
     it re-enters; the page shows a slim notice, never a card. */
  const [reconnecting, setReconnecting] = useState(false);
  /* A boot failure is NOT a connection failure: the scene chunk
     failed to load or the WebGL2 renderer threw before any socket
     existed — the device couldn't start the hall. It wears its own
     honest card, never the "connection dropped" copy. */
  const [bootFailed, setBootFailed] = useState(false);
  const [peopleCount, setPeopleCount] = useState(0);
  /* The palace: the room I stand in (the header names it) and the
     directory — who's in every room, the front-door signal that
     your people are here. Presence is per-room now; the count in
     the header is THIS room's. */
  /* Admission lands on the King's Plaza (Open World Phase 1), so
     the pre-welcome placeholder names the plaza, not the hall —
     and the status handler below re-names it from the welcome's
     own room the moment it lands. */
  const [roomId, setRoomId] = useState<string>(COURTYARD_ID);
  const [roomName, setRoomName] = useState(t("wave9.worldPage.plazaName"));
  const [directory, setDirectory] = useState<PalaceDirectoryEntry[]>([]);
  const inHall = roomId === HALL_ROOM_ID;
  const [isGuest, setIsGuest] = useState(true);
  const [myName, setMyName] = useState("");
  const [screen, setScreen] = useState<ScreenInfo | null>(null);
  const [sayLog, setSayLog] = useState<WorldSayEvent[]>([]);
  /* A witnessed moment (THE-GAME §5(a)): a win the room just saw —
   * the banner line it reads as in the world chrome, fading on its
   * own timer. The line is built from the server's broadcast
   * (formatMomentLine) — never from anything the achiever claimed. */
  const [momentLine, setMomentLine] = useState<string | null>(null);
  const momentTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const showMomentLine = useCallback((line: string) => {
    setMomentLine(line);
    if (momentTimerRef.current) clearTimeout(momentTimerRef.current);
    momentTimerRef.current = setTimeout(() => setMomentLine(null), 7_000);
  }, []);
  /* Palace announcements (Ring 3, THE-GAME §5(b)): the palace
   * speaking past one room's walls — a drop landing elsewhere, a
   * show starting, a level rising, the King's moment, the host's
   * herald. The banner stands for ANNOUNCE_TTL_MS; the room log
   * keeps the line either way. The mute is the standing rule made
   * visible (every automated behavior ships with an on/off): it
   * lives on this device, defaults to off, and only ever silences
   * the banner — the log still records what the palace said. */
  const [announce, setAnnounce] = useState<WorldAnnouncement | null>(null);
  const announceTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const [announceMuted, setAnnounceMuted] = useState<boolean>(() => loadAnnounceMuted());
  const announceMutedRef = useRef(announceMuted);
  announceMutedRef.current = announceMuted;
  const showAnnounce = useCallback((a: WorldAnnouncement) => {
    setAnnounce(a);
    if (announceTimerRef.current) clearTimeout(announceTimerRef.current);
    announceTimerRef.current = setTimeout(() => setAnnounce(null), ANNOUNCE_TTL_MS);
  }, []);
  const toggleAnnounceMuted = useCallback(() => {
    setAnnounceMuted((m) => {
      const next = !m;
      storeAnnounceMuted(next);
      if (next) setAnnounce(null);
      return next;
    });
  }, []);
  /* The World's master volume (lane G3): one device setting —
     level + mute — that every sound the World makes passes
     through (lib/world/volume.ts owns the store and the math).
     This page is the setting's hands while the walker is here:
     the header control writes it, and the choke points below
     follow it. It composes with the announcements mute above,
     never overrides it: the sting's call sites still check the
     announce mute first, and this fader can only scale what
     actually plays. */
  const [worldVolume, setWorldVolumeState] = useState<WorldVolume>(() => getWorldVolume());
  useEffect(() => subscribeWorldVolume(setWorldVolumeState), []);
  /* Choke point — signature sounds: the engine's output scale is
     the World's gain for as long as the page stands, and returns
     to 1 (the site's own loudness) on the way out. */
  useEffect(() => {
    signatureSounds.setOutputScale(worldVolumeGain(worldVolume));
  }, [worldVolume]);
  useEffect(
    () => () => {
      signatureSounds.setOutputScale(1);
    },
    [],
  );
  /* Choke point — the page's media elements: every <audio>/<video>
     standing in the World's DOM (desk players, the shelf player,
     live remote video) registers with the one choke, which keeps
     each element at its own base × the master. Discovery is a scan
     + a mutation watch + the play event itself, so a player born
     inside a panel that opens later is caught the moment it can
     sound. A volumechange the choke didn't write is the walker's
     own hand on a native control — the choke re-bases, never
     fights. */
  useEffect(() => {
    const root = pageRef.current;
    if (!root) return;
    const choke = createWorldMediaChoke();
    const scan = () => {
      root.querySelectorAll("audio, video").forEach((el) => {
        choke.register(el as HTMLMediaElement);
      });
    };
    scan();
    const observer = new MutationObserver(scan);
    observer.observe(root, { childList: true, subtree: true });
    const onPlay = (e: Event) => {
      const t = e.target;
      if (t instanceof HTMLMediaElement) choke.register(t);
    };
    const onVolumeChange = (e: Event) => {
      const t = e.target;
      if (t instanceof HTMLMediaElement) choke.noteExternalVolume(t);
    };
    root.addEventListener("play", onPlay, true);
    root.addEventListener("volumechange", onVolumeChange, true);
    return () => {
      observer.disconnect();
      root.removeEventListener("play", onPlay, true);
      root.removeEventListener("volumechange", onVolumeChange, true);
      choke.dispose();
    };
  }, []);
  /* The host's herald compose (host panel): the one announcement
   * whose words are a person's own — the registry verifies the
   * host server-side regardless of what this form allows. */
  const [heraldDraft, setHeraldDraft] = useState("");
  const [heraldNote, setHeraldNote] = useState<string | null>(null);
  /* The King's daily moment (Ring 3): the hall's standing state as
   * the client reports it (hall welcome + king frames) — the hall
   * card, the objective strip's king line and the Kingdom Board's
   * today line all read this one mirror. A refusal of MY claim
   * lands in kingNote, in plain words. */
  const [kingMoment, setKingMoment] = useState<WorldKingMomentState | null>(null);
  const [kingNote, setKingNote] = useState<string | null>(null);
  /* Signature sounds (UPGRADES 183): the royal sting sounds ONCE per
     King moment — keyed by the moment's claim deadline so standing
     state mirrors don't re-sting. Through the one gated engine: the
     account's success & stings switch decides. */
  const kingStingKeyRef = useRef<number | null>(null);
  /* Stage tips (Ring 3, item 3.3): the refusal of MY tip, in plain
   * words, on the tip bar. Landed tips speak for themselves — the
   * room witnesses them (the log + the moment toast). */
  const [tipNote, setTipNote] = useState<string | null>(null);
  /* Stage shoutouts (Ring 3, item 3.3 remainder): the performer's
   * offer for THIS stage (read off the site rail when a holder
   * takes the stage), the composer's open state + draft, and the
   * refusal of MY shoutout in plain words on the same bar. A
   * failed offer read is its own state ("failed", with a retry) —
   * never dressed up as "not offered". */
  const [shoutoutOffer, setShoutoutOffer] = useState<
    | { kind: "loading" }
    | { kind: "offered"; priceVb: number }
    | { kind: "not-offered" }
    | { kind: "failed" }
    | null
  >(null);
  const [shoutoutOpen, setShoutoutOpen] = useState(false);
  const [shoutoutDraft, setShoutoutDraft] = useState("");
  const [shoutoutNote, setShoutoutNote] = useState<string | null>(null);
  /* The current holder's name, readable from the socket
   * callbacks (which are registered before the holder exists). */
  const stageNameRef = useRef("");
  /* Drop spectacles (World Events 3.4): the chest standing in THIS
   * room as the client reports it (welcome snapshot + drop frames)
   * — the drop card in the chrome reads this one mirror. The room
   * enforces members-only, in-room, first-come and pays claims
   * from the shared weekly drop pool. My own claim's bookkeeping
   * (which chest my claim is out on, which is already in hand)
   * lives in dropBook — the pure transitions are
   * lib/world/drop-spectacle's. A refusal of MY claim lands in
   * dropNote, in plain words, on the card. */
  const [drop, setDrop] = useState<WorldDropState | null>(null);
  const [dropBook, setDropBook] = useState<DropClaimBook>(EMPTY_DROP_BOOK);
  const [dropNote, setDropNote] = useState<string | null>(null);
  /* "Your First 10 Minutes" (Ring 3, Phase 6): the member's
   * quest-line status from GET /api/world/tutorial — the read
   * reconciles server-side, so this page just refreshes it at the
   * moments a step could have landed (entering, changing rooms,
   * closing a station panel). */
  const [tutorialStatus, setTutorialStatus] = useState<TutorialStatus | null>(null);
  const [tutorialClaimBusy, setTutorialClaimBusy] = useState(false);
  const [tutorialMsg, setTutorialMsg] = useState<string | null>(null);
  const [draft, setDraft] = useState("");
  const sayInputRef = useRef<HTMLInputElement>(null);
  /* The voice control (owner's order): MODES, not just on/off —
     Off, Proximity, Lobby, Deafen — remembered on this device.
     `inVoice` inside it is the live mesh session; the mode gates
     and shapes it, never replaces the explicit Join-voice act. */
  const [voiceSwitch, setVoiceSwitch] = useState<VoiceToggleState>(() =>
    initialVoiceToggle(loadVoiceMode()),
  );
  const voiceSwitchRef = useRef(voiceSwitch);
  voiceSwitchRef.current = voiceSwitch;
  /* Character voice (owner's order): you talk AS your character, so
     you sound like them — a live shaping profile on your own mic,
     resolved from the character you stand as. The switch is the
     owner's standing law made visible: default on, one tap back to
     your own voice, remembered on this device. The graph fails
     open — a shaping error can only ever hand the mesh your raw
     mic, never silence (lib/world/character-voice). */
  const [charVoiceOn, setCharVoiceOn] = useState<boolean>(() => loadCharacterVoiceEnabled());
  const charVoiceRef = useRef(charVoiceOn);
  charVoiceRef.current = charVoiceOn;
  const [voiceProfile, setVoiceProfile] = useState<CharacterVoiceProfile>(NEUTRAL_VOICE_PROFILE);
  const voiceProfileRef = useRef<CharacterVoiceProfile>(NEUTRAL_VOICE_PROFILE);
  const [voiceBusy, setVoiceBusy] = useState(false);
  /* Honest voice connection state (item 100): the mesh reports every
     pair's real connection state; the footer shows the aggregate and
     a failed pair gets plain words + a retry, never silent dead air.
     Members only — this state only ever exists inside a voice
     session, which guests can't start. */
  const [voiceConnStates, setVoiceConnStates] = useState<Map<string, VoicePeerConnectionState>>(new Map());
  /* Item 66: the connection summary is rolled up through a memoizing
     summarizer — unchanged snapshots (join/partway churn, unrelated
     re-renders) reuse the same summary object instead of recomputing. */
  const voiceSummarizerRef = useRef(createVoiceConnectionSummarizer());
  /* Camera: first person, or third — pulled behind your figure so
     you can see who you're standing as. Remembered on the device. */
  const [viewMode, setViewMode] = useState<HallViewMode>(() => loadViewMode());
  const [qualityPref, setQualityPref] = useState<QualityPreference>(() => loadQualityPreference());
  /* Touch sprint (Q194): the world strip's Sprint hold, the touch
     family's peer of Shift and the pad's hurry buttons. The held
     state lives here; the scene reads it through setTouchSprint
     (the pad-action-page pattern), and sprint.ts's merge runs the
     walker at the one shared RUN_SPEED while it holds. Every way
     a hold can end — thumb lift, slide-off, pointer cancel, the
     window losing focus, leaving the inside state — releases it
     through touchSprintAfter, so the sprint never sticks on. */
  const [touchSprint, setTouchSprint] = useState(false);
  const touchSprintRef = useRef(false);
  const applyTouchSprint = useCallback((action: TouchSprintAction) => {
    const next = touchSprintAfter(touchSprintRef.current, action);
    touchSprintRef.current = next;
    setTouchSprint(next);
    sceneRef.current?.setTouchSprint(next);
  }, []);
  useEffect(() => {
    const release = () => applyTouchSprint("release");
    window.addEventListener("blur", release);
    return () => window.removeEventListener("blur", release);
  }, [applyTouchSprint]);
  useEffect(() => {
    if (status !== "inside") applyTouchSprint("release");
  }, [status, applyTouchSprint]);
  /* The avatar action my figure is performing (the action bar's
     state; the scene reports its own endings — a finished bow,
     a walk that ended the dance — through onSelfAction). */
  const [myAction, setMyAction] = useState<WorldActionId | null>(null);
  const myActionRef = useRef<WorldActionId | null>(null);
  /* The action page the deck shows and the controller performs
     (bindings.ts — one table the deck, the number keys and the
     pad's seven slots all read). Perform is the shipped set;
     Social is the second seven. */
  const [actionPage, setActionPage] = useState<ActionPageId>(DEFAULT_ACTION_PAGE);
  /* Photo mode: every piece of page chrome steps aside so the
     world itself is the frame. Movement, look and the toggle
     itself stay live; performances pause while it's up. */
  const [photoMode, setPhotoMode] = useState(false);
  const photoModeRef = useRef(false);
  photoModeRef.current = photoMode;
  /* Perform an avatar action: pressing the toggle I'm already
     holding ends it; anything else starts (or replaces) the
     performance. The client relays it to the room; the scene
     performs it on my figure in the same breath. */
  const performAction = (id: WorldActionId) => {
    /* Guests hold no hand (access law, owner default 3): an emote
       press from a guest — button, controller, any caller — is
       never relayed and never performed locally. The action bar
       itself renders the sign-in pitch for guests, so this guard
       is the backstop, not the message. */
    if (!memberControlsVisible(isGuest)) return;
    /* Photo mode is for framing: no performances while it's up. */
    if (photoModeRef.current) return;
    const client = clientRef.current;
    const scene = sceneRef.current;
    if (!client || !scene) return;
    const next =
      ACTION_BY_ID.get(id)?.kind === "toggle" && myActionRef.current === id ? null : id;
    client.performAction(next);
    scene.setSelfAction(next);
    setMyAction(next);
    myActionRef.current = next;
  };
  const performActionRef = useRef(performAction);
  performActionRef.current = performAction;
  /* The in-hall character panel (the entry picker, reachable from
     inside — the owner couldn't find character choice from within). */
  const [charPanelOpen, setCharPanelOpen] = useState(false);
  /* The stage + screen remote: the room's own statement of who holds
     the stage and what's playing (broadcasts), the panel, and the
     holder's tools (my live stream, the video catalog). */
  const [stageScreen, setStageScreen] = useState<WorldScreenState | null>(null);
  const [screenPanelOpen, setScreenPanelOpen] = useState(false);
  /* The controller map (stack900): the drawn picture of the
   * pad in hand with every button's job on it — opened from
   * the footer's pad line, where the detected pad is named. */
  const [padMapOpen, setPadMapOpen] = useState(false);
  /* World settings (stack900): the World's own settings home —
     one panel inside the page root, opened from the footer's
     Settings & help door. Session state like the other strips;
     every control inside it writes through an existing store
     (view mode, announcements, quality, fullscreen). */
  const [settingsPanelOpen, setSettingsPanelOpen] = useState(false);
  /* The Charts Radio dock starts CLOSED (stack700): it used to
     render its full panel over the scene's bottom-left corner
     from the first frame of every hall walk — a menu nobody
     opened, sitting on the say log and the corner controls.
     A chip in the same anchor opens it; nothing about the
     station itself changes. */
  const [radioOpen, setRadioOpen] = useState(false);
  const [myStream, setMyStream] = useState<{ id: string; title: string } | null>(null);
  const [catalog, setCatalog] = useState<{ mine: ScreenCatalogItem[]; public: ScreenCatalogItem[] } | null>(null);
  const [catalogFailed, setCatalogFailed] = useState(false);
  const [screenNote, setScreenNote] = useState<string | null>(null);
  /* The doors (the access layer): the station I'm standing at —
     polled off the scene's pose against the same registry the
     scene builds its markers from — and the panel it opened. */
  const [nearStation, setNearStation] = useState<PalaceStation | null>(null);
  const nearStationIdRef = useRef<string | null>(null);
  /* Wayfinding — the quiet compass: the one door worth pointing
   * at while nothing is in reach, picked on the station tick from
   * the walker's pose (lib/world/wayfinding). A walker counts as
   * fresh until they open their first desk; the panel-open effect
   * below is the one choke point every open passes through, so it
   * keeps that book. */
  const [guide, setGuide] = useState<GuideView | null>(null);
  const guideRef = useRef<GuideView | null>(null);
  const openedDeskRef = useRef(false);
  const [panelTarget, setPanelTarget] = useState<StationPanelTarget | null>(null);
  /* The bring-it-to-the-walker effect. Opening a desk must be
   * SEEN to open (owner's live report, 2026-10-25: "haven't been
   * able to do anything inside of the VR world"). The sheet now
   * presents itself: StationPanel's root is anchored to the
   * viewport (fixed, dvh-capped, internally scrolling), so it
   * lands inside the walker's view wherever the page is scrolled
   * and the page's scroll position never moves for it — closing
   * the sheet returns the walker to exactly the view they left.
   * (It used to mount in page flow below the stage and rely on a
   * one-shot scroll-into-view; audit §B5, owner's screenshot
   * 2026-10-27.) What this effect still owes on open: release
   * pointer lock (taken on canvas click; it was never released
   * anywhere, leaving the panel unclickable until Esc) — and mark
   * the walker seasoned for the compass: every desk open passes
   * through this one effect, whatever drove it. */
  useEffect(() => {
    if (!panelTarget) return;
    openedDeskRef.current = true;
    if (document.pointerLockElement) document.exitPointerLock();
  }, [panelTarget]);
  /* One panel at a time (stack700, the owner's "way too many
     menus in the frame"): a desk opening retires the three
     strips — before this, a station sheet opened OVER a strip
     left open beneath it and the frame carried both. Its own
     effect on the same trigger, beside the release above (whose
     body is pinned as-is by panel-open-visibility): every desk
     open passes through panelTarget, so no opener — E, LB, a
     prompt's Open button, a directory card — can forget it. */
  useEffect(() => {
    if (!panelTarget) return;
    setCharPanelOpen(false);
    setScreenPanelOpen(false);
    setHostPanelOpen(false);
  }, [panelTarget]);
  /* The door-opener behind both the E key and the controller's LB:
   * a prompt must be showing and no panel may be open — one guard,
   * whatever drives it. The scene's pad callbacks bind once at
   * boot, so they reach it through this ref (the performAction
   * pattern). */
  const openStationRef = useRef<() => void>(() => {});
  openStationRef.current = () => {
    if (!panelTarget && nearStation) {
      setPanelTarget({ kind: "station", station: nearStation });
    }
  };
  /* The courtesies (the world-actions expansion): the fixture
     post I'm standing at — the King at his dais, a guard at
     theirs — polled in the same tick as the stations, off the
     same pose. A courtesy is a performance, not a panel: bow to
     the King, salute the guard. */
  const [nearCourtesy, setNearCourtesy] = useState<FixtureCourtesy | null>(null);
  const nearCourtesyIdRef = useRef<string | null>(null);
  /* The showing station's distance, kept beside the courtesy's
     own so the interact resolver can let the NEARER of the two
     win — one prompt, one meaning for E / LB / the strip tap. */
  const stationDistRef = useRef<number | null>(null);
  const courtesyWins =
    !!nearCourtesy &&
    (stationDistRef.current === null || nearCourtesy.distance <= stationDistRef.current);
  /* The "nothing in reach" note: what an interact press with no
   * target says instead of staying silent (see the resolver). */
  const [interactNote, setInteractNote] = useState<string | null>(null);
  const interactNoteTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  /* The one interact resolver behind E, the controller's LB and
   * the touch strip: a courtesy showing nearer than any door is
   * performed; otherwise the door at its prompt opens. Photo mode
   * and an open panel both stand it down. */
  const interactRef = useRef<() => void>(() => {});
  interactRef.current = () => {
    if (panelTarget || photoModeRef.current) return;
    if (courtesyWins && nearCourtesy) {
      performAction(nearCourtesy.action);
      return;
    }
    if (nearStation) {
      openStationRef.current();
      return;
    }
    /* Nothing in reach: say so, plainly. Until this note existed
     * the press was a silent no-op — and at the plaza spawn EVERY
     * first press lands here (the nearest offer stands 7+ m out),
     * which reads exactly like a dead world (owner's live report,
     * 2026-10-25: "haven't been able to do anything"). */
    /* The note names the button the walker actually pressed
       with: the pad's own word for its interact button when a
       pad is in hand (L1 on the owner's DualSense), E for the
       keyboard family. */
    setInteractNote(
      t("wave9.worldPage.interactNothingInReach", { button: padProfileRef.current.gamepadId ? padWord(padProfileRef.current, "leftBumper") : "E" }),
    );
    if (interactNoteTimerRef.current) clearTimeout(interactNoteTimerRef.current);
    interactNoteTimerRef.current = setTimeout(() => setInteractNote(null), 4000);
  };
  /* My role for the binding table's gates, read at press time
     (the admin flag lands a few declarations below, so the refs
     read it through this mirror). Admins hold the member set on
     every input family — and no punishment verb ever rides a
     controller, for any role, by design: those stay on their own
     confirmed deck controls. */
  const isAdminRef = useRef(false);
  const myRole = (): WorldRole => (isAdminRef.current ? "admin" : isGuest ? "guest" : "member");
  /* Back on the pad / Q on the keys / the deck tab: cycle the
     action page. Member act — a guest's press does nothing. */
  const cycleActionPageRef = useRef<() => void>(() => {});
  cycleActionPageRef.current = () => {
    if (!verbRoleOk("pageCycle", myRole()) || photoModeRef.current) return;
    setActionPage((page) => nextActionPage(page));
  };
  /* Start on the pad / P on the keys / the deck's camera button:
   * photo mode. Every role may frame a shot. Entering it closes
   * every open panel — the chrome steps aside whole. */
  const togglePhotoModeRef = useRef<() => void>(() => {});
  /* The pad's fullscreen toggle (the Back hold), shaped like the
   * refs above; the real closure is assigned beside toggleFs,
   * whose declaration it needs. */
  const fsToggleRef = useRef<() => void>(() => {});
  /* The pad's settings toggle (the Start TAP, stack900), shaped
   * like fsToggleRef: the real closure is assigned beside
   * toggleSettingsPanel, whose declaration it needs. */
  const settingsToggleRef = useRef<() => void>(() => {});
  togglePhotoModeRef.current = () => {
    if (!verbRoleOk("photoMode", myRole())) return;
    if (!photoModeRef.current) {
      setPanelTarget(null);
      setCharPanelOpen(false);
      setScreenPanelOpen(false);
      setHostPanelOpen(false);
      /* The settings strip retires too (stack900): photo mode's
       * entry closes EVERY panel — and the Start hold that
       * lands here began with a tap that opened the settings,
       * so this close is what makes the hold's frame clean. */
      setSettingsPanelOpen(false);
    }
    setPhotoMode((on) => !on);
  };
  /* R3 on the pad / C on the keys / the strip's Claim: the live
   * moment, claimed through the deck buttons' own handlers — an
   * open drop first (it stands in this room, now), else the
   * King's unclaimed gift. Nothing claimable → nothing happens.
   * Members only: for a guest both claims are closed doors the
   * server would refuse anyway. */
  const claimMomentRef = useRef<() => void>(() => {});
  claimMomentRef.current = () => {
    if (!verbRoleOk("momentClaim", myRole()) || photoModeRef.current) return;
    if (drop && dropClaimView(drop, isGuest, dropBook) === "open") {
      setDropNote(null);
      setDropBook((book) => dropBookClaimSent(book, drop));
      clientRef.current?.claimDrop();
      return;
    }
    if (inHall && kingMoment && isKingMomentLive(kingMoment, Date.now()) && !kingMoment.claimed) {
      setKingNote(null);
      clientRef.current?.claimKingGift();
    }
  };
  /* The editor step-through's deep link: when the Visual Vibes
     door opens, resolve the creator's most recent editor project
     so the editor opens where they left off (no project → fresh,
     as before). Re-resolved on every open; a failed read just
     leaves it null. */
  const [editorProjectId, setEditorProjectId] = useState<string | null>(null);
  const editorDoorOpen =
    panelTarget?.kind === "station" && panelTarget.station.panel.kind === "stepthrough";
  useEffect(() => {
    if (!editorDoorOpen || !user) {
      setEditorProjectId(null);
      return;
    }
    let cancelled = false;
    (async () => {
      try {
        const token = await getAccessToken();
        const res = await fetch("/api/projects", {
          headers: { Authorization: `Bearer ${token ?? ""}` },
        });
        if (!res.ok) return;
        const data = (await res.json()) as { projects?: EditorProjectRow[] };
        if (!cancelled && Array.isArray(data.projects)) {
          setEditorProjectId(newestEditorProjectId(data.projects));
        }
      } catch {
        /* the step-through opens fresh — never blocked on this */
      }
    })();
    return () => {
      cancelled = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [editorDoorOpen, user?.id]);
  /* The Music Hall jukebox: the room's state as last broadcast, the
     anchor (state + when it landed here) the room audio derives
     its position from, and whether the browser is letting the
     room be heard yet (autoplay is the browser's call, not ours). */
  const [jukebox, setJukebox] = useState<WorldJukeboxState | null>(null);
  const [jukeboxDenied, setJukeboxDenied] = useState<string | null>(null);
  const jukeboxAnchorRef = useRef<{ state: WorldJukeboxState | null; at: number }>({
    state: null,
    at: 0,
  });
  /* The drop mirror's anchor: the last drop state the page took
   * from the client. The station tick reconciles against it — a
   * reference change is the room speaking through a welcome (the
   * snapshot path has no frame of its own). */
  const dropAnchorRef = useRef<WorldDropState | null>(null);
  const jukeboxAudioRef = useRef<HTMLAudioElement | null>(null);
  const [jukeboxAudible, setJukeboxAudible] = useState(true);
  /* Host (admin) state: the roster for the host panel, whether the
     host muted ME, and the two-tap remove arm. */
  const [hostPanelOpen, setHostPanelOpen] = useState(false);
  const [roster, setRoster] = useState<WorldPeer[]>([]);
  const [hostMuted, setHostMuted] = useState(false);
  const hostMutedRef = useRef(false);
  const rosterSigRef = useRef("");
  const [removeArm, setRemoveArm] = useState<string | null>(null);
  /* The World's locks (items 92–93): the admin lock verbs' state —
     the two-tap lock-out arm, the standing locks on this room, and
     the honest note the last verb landed with. Admin-only: the
     panel that renders these stands behind isAdmin, the handlers
     re-check canUseWorldLockVerbs, and the server rejects
     non-admin calls regardless (peace law). */
  const [lockArm, setLockArm] = useState<string | null>(null);
  const [worldLocks, setWorldLocks] = useState<WorldLocksDto | null>(null);
  const [lockNote, setLockNote] = useState<string | null>(null);
  const [lockBusy, setLockBusy] = useState(false);
  const [isAdmin, setIsAdmin] = useState(false);
  isAdminRef.current = isAdmin;
  const [myPeerId, setMyPeerId] = useState<string | null>(null);
  /* Fullscreen + controller presence (view states only — the render
     loop and the session never depend on either). */
  const [isFs, setIsFs] = useState(false);
  const [fsSupported, setFsSupported] = useState(false);
  /* Platform-exit recovery (lib/world/fullscreen): true when a
     platform exit (Esc, a file chooser, an OS gesture) dropped the
     walker out of fullscreen they had chosen — the next in-world
     click re-enters, and the room shows the way back meanwhile. */
  const [fsArmed, setFsArmed] = useState(false);
  const fsRecoveryRef = useRef<FullscreenRecoveryState>(initialFullscreenRecovery);
  /* The controller in hand, as a profile (stack900): which
     family it is, its plain-words name ("PS5 DualSense") and
     what its buttons are called — every pad prompt on this
     page renders its button names from it, so the World
     speaks the language of the pad the walker actually
     holds. Presence is derived: a profile with an id is a
     connected pad. The ref mirror serves the press-time
     closures above (the interact note names the pad's own
     button when a pad made the press). */
  const padProfile = useControllerProfile();
  const padConnected = padProfile.gamepadId !== null;
  const padProfileRef = useRef(padProfile);
  padProfileRef.current = padProfile;
  /* The virtual keyboard's open state (stack900): the page
     derives pad ownership from it — while the board is open
     its pad reader is the only active family and the scene's
     padPanelHold covers it, the same one-truth derivation as
     every other panel below. */
  const [vkbdOpen, setVkbdOpen] = useState(false);
  const [muted, setMuted] = useState(false);
  const [voiceNote, setVoiceNote] = useState<string | null>(null);
  const [xrSupported, setXrSupported] = useState<boolean | null>(null);
  const [xrNote, setXrNote] = useState<string | null>(null);
  /* "Walk in as": the member's Creative Vault characters and the
     pick (remembered on this device; null = the house avatar). */
  const [vaultChars, setVaultChars] = useState<VaultCharacter[] | null>(null);
  const [vaultLoadFailed, setVaultLoadFailed] = useState(false);
  const [walkInAs, setWalkInAs] = useState<string | null>(() => loadStoredCharacterId());
  const walkInAsRef = useRef<string | null>(walkInAs);
  walkInAsRef.current = walkInAs;
  const [siteTheme, setSiteTheme] = useState<HallTheme>(() => currentHallTheme());
  /* A party summons (program 2.23): this visit landed on a
     /world?party=CODE invite link. The code is parsed once on
     entry; the TABLE is verified against the server (never trusted
     from the link alone) once we're inside; the summons card below
     walks the member to the Game Rooms and the Marble Table panel
     opens with the join pre-filled. Guests get the honest pitch:
     party tables are members-only — sign in and the same link
     brings them back to the table. */
  const [partyInviteCode, setPartyInviteCode] = useState<string | null>(() =>
    parsePartyInvite(window.location.search),
  );
  /* A Creator Rooms deep entry (Ring 2, 3.5): /world?creator=<slug>
     lands the walker in that creator's room — the param is the
     contract the profiles' "Visit in the World" door points at.
     The slug is never trusted from the link alone: the room's data
     read enforces publicness from the profile record, and only a
     room that answers gets entered. An unknown/private slug lands
     in the hall with an honest note (the banner below). */
  const [creatorParam] = useState<string | null>(() =>
    parseCreatorRoomParam(window.location.search),
  );
  const [creatorNote, setCreatorNote] = useState<string | null>(null);
  const creatorEntryAttemptedRef = useRef(false);
  /* Room data already read this visit (the dressing source) — a
     room change back into a visited room re-dresses instantly. */
  const creatorDetailsRef = useRef(new Map<string, CreatorRoomDetail>());
  const [mySlug, setMySlug] = useState<string | null>(null);

  /* Dress the template shell as the room's host: their name over
     the door, their accent on the runner, their portrait in the
     frame, their featured video on the room's screen. */
  const dressCreatorRoom = useCallback((detail: CreatorRoomDetail) => {
    creatorDetailsRef.current.set(detail.slug, detail);
    sceneRef.current?.setCreatorRoomDressing({
      displayName: detail.displayName,
      roomName: detail.roomName,
      accentHex: detail.theme.accent,
      primaryHex: detail.theme.primary,
      portraitUrl: detail.bannerUrl ?? detail.avatarUrl,
      screenVideoUrl: detail.featuredVideo?.videoUrl ?? null,
      /* The room's evolution (Ring 3, Phase 5): the rank plate +
       * tier trim ride the same dressing — the stars + rung name
       * off the server DTO, the trim off the tier dressing. */
      rankLine: creatorRoomRankLine(detail.evolution),
      tierTrimHex: detail.evolution
        ? creatorRoomTierDressing(detail.evolution.stars).trimHex
        : null,
      /* The room's dressing choice (Ring 4): the owner's picked
       * template variant, resolved server-side onto the same DTO
       * — its palette / trim / banner parameters ride along; a
       * null dressing wears the classic tuple. */
      ...creatorRoomDressingSceneParams(detail.dressing),
    });
  }, []);

  /* Walk into a creator's room: read the room first (the read is
     what proves the room is open — and it materializes the server
     instance), lay the floor plan under the slug, dress the
     template, then the doorway transfer does the walking. A room
     that doesn't answer leaves the walker where they stand, with
     the honest note. */
  const enterCreatorRoom = useCallback(
    async (slug: string): Promise<boolean> => {
      const cached = creatorDetailsRef.current.get(slug);
      const detail = cached ?? (await fetchCreatorRoomDetail(slug));
      if (!detail) {
        setCreatorNote(t("wave9.worldPage.creatorRoomClosed"));
        return false;
      }
      registerCreatorRoomLayout(detail.slug, detail.displayName);
      dressCreatorRoom(detail);
      setCreatorNote(null);
      setPanelTarget(null);
      clientRef.current?.enterRoom(creatorRoomId(detail.slug));
      return true;
    },
    [dressCreatorRoom],
  );
  const enterCreatorRoomRef = useRef(enterCreatorRoom);
  enterCreatorRoomRef.current = enterCreatorRoom;

  /* The owner changed their room's dressing (Ring 4): drop the
   * cached read and re-dress the template from a fresh one, so
   * the walls move while the host stands in them. The picker
   * only exists inside that room's own stations, so the walker
   * is by construction standing in the room that changed; the
   * template only ever shows inside a creator room, and entering
   * any room re-dresses it from its own read regardless. */
  const refreshCreatorRoomDressing = useCallback(
    (slug: string) => {
      creatorDetailsRef.current.delete(slug);
      void fetchCreatorRoomDetail(slug).then((detail) => {
        if (detail) dressCreatorRoom(detail);
      });
    },
    [dressCreatorRoom],
  );
  const [inviteRoom, setInviteRoom] = useState<PartyOpenRoom | null>(null);
  const [inviteResolved, setInviteResolved] = useState(false);
  const [inviteDismissed, setInviteDismissed] = useState(false);
  const invitePanelPendingRef = useRef(false);

  /* ── Level-up detection (THE-GAME §5(a)) ───────────────────────
   * On World entry, and again after each quest claim, the level-check
   * rail is consulted and the EARNED level it returns (computed on
   * the server from recorded work — lib/creator-rank.ts) is compared
   * against the last level this device has seen for this user
   * (lib/world/level-watch). A RISE is recorded on the celebrate rail
   * first — the server accepts it only at or below the earned rank —
   * and only then does the bare levelup intent go to the room, which
   * verifies it against the same earned computation before witnessing
   * anything. The first-ever sighting sets the baseline silently: no
   * moment for a level you already had before the game could see it. */
  const runLevelCheck = useCallback(async () => {
    if (!user) return;
    try {
      const token = await getAccessToken();
      const headers: HeadersInit = token ? { Authorization: `Bearer ${token}` } : {};
      const checkRes = await fetch(`/api/retention/level-check`, { headers }).catch(
        () => undefined,
      );
      const checkData = checkRes?.ok
        ? ((await checkRes.json().catch(() => ({}))) as { stars?: unknown })
        : {};
      /* The server's earned stars are the truth; the context value is
         only a fallback for a failed read (it is itself server-fed). */
      const current =
        typeof checkData.stars === "number" ? checkData.stars : stars;
      const verdict = evaluateLevel(readSeenLevel(window.localStorage, user.id), current);
      if (verdict.kind === "baseline") {
        writeSeenLevel(window.localStorage, user.id, verdict.level);
        return;
      }
      if (verdict.kind !== "rise") return;
      await fetch("/api/retention/level-check/celebrate", {
        method: "POST",
        headers: { "Content-Type": "application/json", ...headers },
        body: JSON.stringify({ level: verdict.level }),
      }).catch(() => undefined);
      writeSeenLevel(window.localStorage, user.id, verdict.level);
      clientRef.current?.celebrateLevelup();
    } catch {
      /* Detection is a courtesy: a failed check announces nothing. */
    }
  }, [user, stars, getAccessToken]);
  const runLevelCheckRef = useRef(runLevelCheck);
  runLevelCheckRef.current = runLevelCheck;

  /* "Your First 10 Minutes" (Phase 6): refresh the quest-line
   * status. The read reconciles server-side against the real
   * rails, so the page refreshes at the moments a step could have
   * landed — entering, changing rooms, closing a station panel.
   * Members only; a failed read keeps the last known status. */
  const refreshTutorial = useCallback(async () => {
    if (!user || isGuest) return;
    try {
      const token = await getAccessToken();
      const res = await fetch("/api/world/tutorial", {
        headers: token ? { Authorization: `Bearer ${token}` } : {},
      }).catch(() => undefined);
      if (!res?.ok) return;
      const parsed = parseTutorialStatus(await res.json().catch(() => null));
      if (parsed) setTutorialStatus(parsed);
    } catch {
      /* The strip keeps its last known line. */
    }
  }, [user, isGuest, getAccessToken]);

  useEffect(() => {
    if (status !== "inside") return;
    void refreshTutorial();
  }, [status, roomId, refreshTutorial]);

  const claimTutorialReward = useCallback(async () => {
    if (tutorialClaimBusy) return;
    setTutorialClaimBusy(true);
    setTutorialMsg(null);
    try {
      const token = await getAccessToken();
      const res = await fetch("/api/world/tutorial/claim", {
        method: "POST",
        headers: token ? { Authorization: `Bearer ${token}` } : {},
      });
      const body = (await res.json().catch(() => null)) as
        | { claimed?: boolean; amountVb?: number; error?: string }
        | null;
      if (res.ok && body?.claimed) {
        setTutorialMsg(t("wave9.worldPage.questComplete", { amount: body.amountVb ?? "" }));
      } else {
        setTutorialMsg(apiErrorMessage(body, t("wave9.worldPage.claimFailed")));
      }
    } catch {
      setTutorialMsg(t("wave9.worldPage.claimFailed"));
    } finally {
      setTutorialClaimBusy(false);
      void refreshTutorial();
    }
  }, [tutorialClaimBusy, getAccessToken, refreshTutorial]);

  /* The World's locks (items 92–93): read the standing locks for
   * the host panel, and fire the four admin verbs. Every handler
   * re-checks the display gate before the call; the server gates
   * fail-closed on ADMIN_EMAILS regardless. A landed verb refreshes
   * the standing list, and a door verb also takes the fresh
   * directory the server carried back — the Locked pill updates
   * in the same moment, never on a later poll. */
  const refreshWorldLocks = useCallback(async () => {
    if (!canUseWorldLockVerbs({ admin: isAdmin, guest: isGuest })) return;
    try {
      const token = await getAccessToken();
      setWorldLocks(await fetchWorldLocks(token));
    } catch {
      /* The panel keeps its last known locks. */
    }
  }, [isAdmin, isGuest, getAccessToken]);

  useEffect(() => {
    if (hostPanelOpen && status === "inside") void refreshWorldLocks();
  }, [hostPanelOpen, status, roomId, refreshWorldLocks]);

  const runDoorLockVerb = useCallback(async () => {
    if (lockBusy || !canUseWorldLockVerbs({ admin: isAdmin, guest: isGuest })) return;
    const entry = directory.find((r) => r.id === roomId);
    if (!entry) return;
    setLockBusy(true);
    setLockNote(null);
    try {
      const token = await getAccessToken();
      const result =
        doorLockVerb(entry) === "unlock"
          ? await unlockWorldDoor(token, roomId)
          : await lockWorldDoor(token, roomId);
      if (result.rooms) setDirectory(result.rooms);
      setLockNote(
        result.door.locked
          ? `${entry.name}'s door is locked — everyone inside stays, nobody new joins.`
          : `${entry.name}'s door is open again.`,
      );
      await refreshWorldLocks();
    } catch (err) {
      setLockNote(plainErrorText(err, t("wave9.worldPage.lockFailed")));
    } finally {
      setLockBusy(false);
    }
  }, [lockBusy, isAdmin, isGuest, directory, roomId, getAccessToken, refreshWorldLocks]);

  const runPersonLock = useCallback(
    async (peer: WorldPeer) => {
      if (lockBusy || !canUseWorldLockVerbs({ admin: isAdmin, guest: isGuest })) return;
      setLockBusy(true);
      setLockNote(null);
      try {
        const token = await getAccessToken();
        const result = await lockWorldPerson(token, { roomId, peerId: peer.peerId, minutes: 60 });
        setLockNote(t("wave9.worldPage.personLockedOut", { name: result.person.displayName ?? peer.displayName, evicted: result.evicted ? t("wave9.worldPage.evictedSuffix") : "" }));
        await refreshWorldLocks();
      } catch (err) {
        setLockNote(plainErrorText(err, t("wave9.worldPage.lockFailed")));
      } finally {
        setLockBusy(false);
      }
    },
    [lockBusy, isAdmin, isGuest, roomId, getAccessToken, refreshWorldLocks],
  );

  const runPersonUnlock = useCallback(
    async (lock: WorldPersonLockDto) => {
      if (lockBusy || !canUseWorldLockVerbs({ admin: isAdmin, guest: isGuest })) return;
      setLockBusy(true);
      setLockNote(null);
      try {
        const token = await getAccessToken();
        await unlockWorldPerson(token, { roomId: lock.roomId, userId: lock.userId });
        setLockNote(t("wave9.worldPage.personUnlocked", { name: lock.displayName }));
        await refreshWorldLocks();
      } catch (err) {
        setLockNote(plainErrorText(err, t("wave9.worldPage.unlockFailed")));
      } finally {
        setLockBusy(false);
      }
    },
    [lockBusy, isAdmin, isGuest, getAccessToken, refreshWorldLocks],
  );

  /* Entry runs the check (and a mid-visit level change re-runs it —
   * evaluateLevel makes repeats harmless: equal is "none"). */
  useEffect(() => {
    if (status !== "inside" || !user) return;
    void runLevelCheckRef.current();
  }, [status, user, stars]);

  /* A quest claimed anywhere on this page (the Treasury board's
   * QuestsWidget fires bdv:quest-claimed on claim success): the
   * room gets its celebrate intent, and the level is re-checked —
   * a claim is exactly when a level tends to have moved. */
  useEffect(() => {
    const onQuestClaimed = () => {
      clientRef.current?.celebrateQuest();
      void runLevelCheckRef.current();
    };
    window.addEventListener(QUEST_CLAIMED_EVENT, onQuestClaimed);
    return () => window.removeEventListener(QUEST_CLAIMED_EVENT, onQuestClaimed);
  }, []);

  useEffect(() => {
    if (!partyInviteCode || status !== "inside" || isGuest) {
      if (partyInviteCode && status === "inside" && isGuest) setInviteResolved(true);
      return;
    }
    let cancelled = false;
    (async () => {
      try {
        const token = await getAccessToken();
        const res = await fetch(
          `/api/party/rooms/${encodeURIComponent(partyInviteCode)}`,
          { headers: token ? { Authorization: `Bearer ${token}` } : {} },
        );
        if (!cancelled) {
          setInviteRoom(res.ok ? parsePartyRoomSnapshot(await res.json()) : null);
          setInviteResolved(true);
        }
      } catch {
        if (!cancelled) setInviteResolved(true);
      }
    })();
    return () => {
      cancelled = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [partyInviteCode, status, isGuest]);

  /* The summons walk: cross into the Game Rooms if we're not there
     (the transfer's own room-changed handler closes whatever panel
     was open, so the Marble Table opens only once we STAND there —
     the pending flag below), then open the table's panel with the
     invite threaded through. */
  const goToInvitedTable = useCallback(() => {
    const station = STATION_BY_ID.get("marble-table");
    if (!station) return;
    setInviteDismissed(true);
    if (roomId === GAME_ROOMS_ID) {
      setPanelTarget({ kind: "station", station });
    } else {
      invitePanelPendingRef.current = true;
      clientRef.current?.enterRoom(GAME_ROOMS_ID);
    }
  }, [roomId]);

  useEffect(() => {
    if (roomId !== GAME_ROOMS_ID || !invitePanelPendingRef.current) return;
    invitePanelPendingRef.current = false;
    const station = STATION_BY_ID.get("marble-table");
    if (station) setPanelTarget({ kind: "station", station });
  }, [roomId]);

  /* The Kingdom Board's party-tables Join (program 2.23): the
     board named a table off the server's open-rooms rail — the
     summons machinery takes it from there. The invite state names
     the table (the verify effect above re-reads its snapshot, so
     a table that closed on the way over reads closed, honestly),
     and the same walk carries the member to the Marble Table with
     the seat offered. No banner: the board was the surface, the
     panel's summons card is the confirmation. */
  const joinDirectoryTable = useCallback(
    (room: PartyOpenRoom) => {
      setPartyInviteCode(room.code);
      setInviteRoom(room);
      setInviteResolved(true);
      goToInvitedTable();
    },
    [goToInvitedTable],
  );

  /* The palace directory bar's room switch: a pill is a door, and
     it rides the same doors the Kingdom Board's calendar walk
     uses — a palace room takes the plain transfer, a creator room
     goes through its doorway transfer (the read that proves the
     room is open). While we aren't inside the client refuses on
     its own, and the room we already stand in is a quiet no-op
     inside enterRoom, so a tap at the wrong moment never errors. */
  const goToDirectoryRoom = useCallback((entry: PalaceDirectoryEntry) => {
    if (clientRef.current?.status !== "inside") return;
    const slug = creatorSlugFromRoomId(entry.id);
    if (slug) {
      void enterCreatorRoomRef.current(slug);
      return;
    }
    clientRef.current?.enterRoom(entry.id);
  }, []);

  /* The Creator Rooms deep entry, once we're inside: walk the
     param's room in (enterCreatorRoom verifies it against the
     profile record first). Attempted once per visit — a refused
     door (full room) or a closed one leaves the walker in the
     hall with the note enterCreatorRoom set, never a retry loop. */
  useEffect(() => {
    if (!creatorParam || status !== "inside" || creatorEntryAttemptedRef.current) return;
    creatorEntryAttemptedRef.current = true;
    void enterCreatorRoomRef.current(creatorParam);
  }, [creatorParam, status]);

  /* Follow the site theme live — the floating toggle (and every other
     theme control) flips the <html> class; watch it the same way the
     toggles themselves do, and re-skin the hall when it changes. */
  useEffect(() => {
    const sync = () => setSiteTheme(currentHallTheme());
    sync();
    const observer = new MutationObserver(sync);
    observer.observe(document.documentElement, { attributes: true, attributeFilter: ["class"] });
    return () => observer.disconnect();
  }, []);

  useEffect(() => {
    sceneRef.current?.setTheme(siteTheme);
  }, [siteTheme]);

  useEffect(() => {
    storeViewMode(viewMode);
    sceneRef.current?.setViewMode(viewMode);
  }, [viewMode]);

  /* Quality preference (item 22): the scene persists it itself and
   * pins (or un-pins) the adaptive ladder — the page just carries
   * the choice, exactly like the view mode. */
  useEffect(() => {
    sceneRef.current?.setQualityPreference(qualityPref);
  }, [qualityPref]);

  /* The pad's slots perform the deck's page: push the page state
     into the scene, the quality-preference pattern. */
  useEffect(() => {
    sceneRef.current?.setPadActionPage(actionPage);
  }, [actionPage]);

  const toggleViewMode = () => setViewMode((m) => toggledViewMode(m));

  /* Fullscreen: the standard API on the PAGE ROOT — every in-world
     surface (station sheets, the character / Screen / host panels,
     the radio dock, the control row) renders under the page root,
     so doing things in the World never costs the walker their
     fullscreen (owner's live report, 2026-10-28: the room-only root
     hid every panel outside it, so each desk meant leaving
     fullscreen first). The `fullscreenchange` event is the ground
     truth (it also fires for the browser's own Esc exit), so no
     exit path strands anything — the render loop, pointer lock and
     XR entry are untouched; the handler only mirrors view state and
     feeds the platform-exit recovery below. */
  useEffect(() => {
    const sync = () => {
      const active = isFullscreenActive(document);
      setIsFs(active);
      const next = fsRecoveryOnChange(fsRecoveryRef.current, active);
      fsRecoveryRef.current = next;
      setFsArmed(next.armed);
    };
    sync();
    setFsSupported(fullscreenSupported(document, pageRef.current ?? document.documentElement));
    document.addEventListener("fullscreenchange", sync);
    return () => document.removeEventListener("fullscreenchange", sync);
  }, []);

  const toggleFs = () => {
    fsRecoveryRef.current = fsRecoveryOnToggle(fsRecoveryRef.current, isFullscreenActive(document));
    setFsArmed(fsRecoveryRef.current.armed);
    void toggleFullscreen(document, pageRef.current);
  };

  /* The controller's fullscreen verb: the Back hold lands here
   * (the scene's pad poll dispatches it) and runs the very same
   * toggleFs the header button runs — so a deliberate pad exit
   * marks itself a self-exit in the state machine (no recovery
   * arm, no chip) exactly like a deliberate button exit does. */
  fsToggleRef.current = () => {
    if (!verbRoleOk("fullscreen", myRole())) return;
    toggleFs();
  };

  /* Closing a station panel — one door for every way out (the
   * sheet's own close button, Escape inside it, and now the
   * controller's B through the pad-nav hook below) so the ways
   * out can never drift apart. */
  const closeStation = () => {
    setPanelTarget(null);
    /* A station visit is where tutorial steps land (the drop
       claim, the quest claim) — re-read the line. */
    void refreshTutorial();
  };

  /* The recovery's other half: while a platform exit has the
     recovery armed, the next click anywhere on the page re-enters
     fullscreen. Capture-phase and never interfering — the click
     still does its own job; it is simply also the user gesture
     requestFullscreen requires. One shot: the arm is spent whether
     or not the browser accepts. */
  useEffect(() => {
    if (!fsArmed) return;
    const onPointer = () => {
      const { state, reenter } = fsRecoveryOnReenterClick(fsRecoveryRef.current);
      fsRecoveryRef.current = state;
      setFsArmed(state.armed);
      if (reenter) void toggleFullscreen(document, pageRef.current);
    };
    document.addEventListener("pointerdown", onPointer, true);
    return () => document.removeEventListener("pointerdown", onPointer, true);
  }, [fsArmed]);

  /* The recovery's controller half (stack700; the owner's live
     walk, 2026-10-29: "I should be able to use my controller for
     everything inside that VR world — shouldn't have to go look
     for a mouse"). The arm above is spent by a MOUSE click only —
     a controller-first walker, whose pad is his only pointer,
     could never spend it, so a platform-dropped fullscreen
     stayed dropped until he hunted the mouse down. While the
     recovery is armed, this poll watches the pad itself: ANY
     fresh button press spends the same arm through the same
     pure transition (fsRecoveryOnReenterClick — the click in
     its name is the gesture kind, and a pad press is a user
     gesture requestFullscreen accepts exactly like one). Same
     one-shot semantics: the arm is spent whether or not the
     browser accepts, and the loop stops the moment it spends. */
  useEffect(() => {
    if (!fsArmed) return;
    let raf = 0;
    let prev: boolean[] = [];
    const loop = () => {
      try {
        const pad = firstGamepad([...(navigator.getGamepads?.() ?? [])]);
        const now = pad ? pad.buttons.map((b) => b.pressed) : [];
        const freshPress = now.some((p, i) => p && !prev[i]);
        prev = now;
        if (pad && freshPress) {
          const { state, reenter } = fsRecoveryOnReenterClick(fsRecoveryRef.current);
          fsRecoveryRef.current = state;
          setFsArmed(state.armed);
          if (reenter) void toggleFullscreen(document, pageRef.current);
          return;
        }
      } catch {
        /* no gamepad API — the pointer road above still serves */
      }
      raf = requestAnimationFrame(loop);
    };
    raf = requestAnimationFrame(loop);
    return () => cancelAnimationFrame(raf);
  }, [fsArmed]);

  /* The panels' pad navigation (stack700) — the layer the
     owner's controller-first walk proved missing. Every panel
     the World opens is DOM; the scene's pad poll speaks only
     avatar, so a panel the pad opened could not be worked by
     the pad at all — no selection, no confirm, no back. Each
     surface below gets the same reader (use-panel-pad-nav):
     D-pad/stick moves DOM focus, A activates, B closes through
     the surface's own close path. Station sheets and the desk
     step-throughs are one family (their roots carry the three
     testids the resolver looks up); the three strips resolve by
     their own. */
  usePanelPadNav({
    active: panelTarget !== null && status === "inside" && !vkbdOpen,
    resolveContainer: () =>
      document.querySelector(
        '[data-testid="world-station-panel"], [data-testid="world-station-stepthrough"], [data-testid="world-studio-stepthrough"]',
      ),
    onClose: closeStation,
  });
  usePanelPadNav({
    active: charPanelOpen && status === "inside" && !vkbdOpen,
    resolveContainer: () => document.querySelector('[data-testid="world-char-panel"]'),
    onClose: () => setCharPanelOpen(false),
  });
  usePanelPadNav({
    active: screenPanelOpen && status === "inside" && !vkbdOpen,
    resolveContainer: () => document.querySelector('[data-testid="world-screen-panel"]'),
    onClose: () => setScreenPanelOpen(false),
  });
  usePanelPadNav({
    active: hostPanelOpen && status === "inside" && !vkbdOpen,
    resolveContainer: () => document.querySelector('[data-testid="world-host-panel"]'),
    onClose: () => setHostPanelOpen(false),
  });
  /* The controller map is a look-only family — its root holds
   * no focusable control, so the reader's move/confirm have
   * nothing to eat and every press is free to light its button
   * on the diagram; Back closes it through the same bargain as
   * every other panel. */
  usePanelPadNav({
    active: padMapOpen && status === "inside",
    resolveContainer: () => document.querySelector('[data-testid="world-controller-map"]'),
    onClose: () => setPadMapOpen(false),
  });
  /* The World settings panel family (stack900): the same
   * reader, the same bargain. Its B runs the panel's own close
   * state, like every strip's. */
  usePanelPadNav({
    active: settingsPanelOpen && status === "inside",
    resolveContainer: () => document.querySelector('[data-testid="world-settings-panel"]'),
    onClose: () => setSettingsPanelOpen(false),
  });

  /* The scene's side of the same bargain: while any of those
   * panels is open, the scene's pad poll keeps its edges fresh
   * but discards every intent — the stick must not walk the
   * avatar behind an open sheet, and no dance may fire under a
   * desk. Derived from the page's real panel states, the same
   * states the hooks above key on; never a second truth. */
  useEffect(() => {
    const scene = sceneRef.current;
    if (!scene) return;
    scene.padPanelHold = Boolean(panelTarget) || charPanelOpen || screenPanelOpen || hostPanelOpen || vkbdOpen || padMapOpen;
    /* The settings panel folds into the same hold (stack900): an
     * open settings panel owns the pad exactly like the families
     * above. */
    scene.padPanelHold = scene.padPanelHold || settingsPanelOpen;
  }, [panelTarget, charPanelOpen, screenPanelOpen, hostPanelOpen, vkbdOpen, padMapOpen, settingsPanelOpen]);

  /* The menu button while a panel owns the pad (stack900): the
   * scene's settings verb is discarded under padPanelHold by
   * design, so the Start tap that must open the World settings
   * OVER an open desk — or close the settings panel itself —
   * needs a reader on this side of the hold. This watcher is
   * that reader, and the arbitration is structural, never
   * timed: it runs ONLY while a panel is open (exactly when
   * the scene discards the intent), and the scene's verb fires
   * only while none is — one owner per state, so a press can
   * never toggle twice. No panel family reads Start (the panel
   * poll speaks D-pad/stick/confirm/back only), so nothing in
   * the panel layer double-fires either. The press routes
   * through the one toggle: opening settings over a desk
   * retires the desk (toggleSettingsPanel's own law) and Back
   * from settings returns to the World, not the desk. A focused
   * text field stands the watcher down — while a field owns
   * the input, the panel's own rules win. The edge state seeds
   * from the pad's live state on activation, so the press that
   * OPENED the panel (whose tail the scene already consumed)
   * can never re-fire here as a phantom close. */
  const menuWatchActive =
    status === "inside" &&
    (Boolean(panelTarget) || charPanelOpen || screenPanelOpen || hostPanelOpen || settingsPanelOpen);
  useEffect(() => {
    if (!menuWatchActive) return;
    let raf = 0;
    let disposed = false;
    let prevDown: boolean | null = null;
    const loop = () => {
      if (disposed) return;
      raf = requestAnimationFrame(loop);
      const pad = firstGamepad([...(navigator.getGamepads?.() ?? [])]);
      if (!pad) {
        prevDown = null;
        return;
      }
      const idx = padButtonIndex(getControllerProfile(), "rightMenu");
      const down = pad.buttons[idx]?.pressed === true;
      if (prevDown === null) {
        prevDown = down;
        return;
      }
      const edge = down && !prevDown;
      prevDown = down;
      if (!edge) return;
      if (isTextEntryElement(document.activeElement as Element | null)) return;
      settingsToggleRef.current();
    };
    raf = requestAnimationFrame(loop);
    return () => {
      disposed = true;
      cancelAnimationFrame(raf);
    };
  }, [menuWatchActive]);

  /* The furniture idle (stack900): while the walker is simply
   * in the World — no panel, desk, settings, radio or photo
   * frame open, no room overlay up — untouched controls fade
   * the header, footer, radio chip and compass out of the
   * frame (index.css [data-hud-fade] under .hud-idle); any
   * pointer or pad touch brings them straight back. The same
   * rule windowed as fullscreen: the furniture is the same
   * furniture. Announcements, prompts and the re-enter chip
   * never carry the fade mark — the hook only ever asks. */
  const hudIdle = useHudIdle({
    enabled:
      status === "inside" &&
      !photoMode &&
      /* The room overlay, derived here the way the render
       * derives it below (worldOverlay(status)) — the const
       * itself is declared with the render's other truths. */
      worldOverlay(status) === null &&
      !panelTarget &&
      !charPanelOpen &&
      !screenPanelOpen &&
      !hostPanelOpen &&
      !settingsPanelOpen &&
      !radioOpen,
  });

  /* Controller presence + identity live in the profile hook
     (useControllerProfile, by the state declarations): a paired
     gamepad announces itself there, its id is re-read on a slow
     poll, and padConnected / padProfile above are the page's
     one truth for both. The scene polls the pad itself for
     input — see lib/world/gamepad. */

  /* The directory at the front door: who's in which room, fetched
     over HTTP before the socket even opens — and only as a prefill
     (the socket's own directory frames own it from the moment they
     land; a slower HTTP answer never overwrites a fresher one). */
  useEffect(() => {
    let cancelled = false;
    const ctrl = new AbortController();
    fetchWorldDirectory(ctrl.signal)
      .then((rooms) => {
        if (!cancelled) setDirectory((prev) => (prev.length > 0 ? prev : rooms));
      })
      .catch(() => undefined);
    return () => {
      cancelled = true;
      ctrl.abort();
    };
  }, []);

  /* The Kingdom Board monument's words (item 16): the plate on
     the plaza monument letters the board's real headlines — the
     same reads the Kingdom Board station panel makes (directory
     for who's here, the palace slate for today, the retention
     leaderboard for standings). Refetched on the panel's own
     cadence family: on mount, when the directory's who's-here
     changes the picture, and every two minutes while the walker
     stays; the scene repaints only when the words change.
     Guests get who's-here + today (public reads) and an absent
     leaderboard — the monument letters the standings as
     members' business, exactly as the panel does. */
  const [monumentEvents, setMonumentEvents] = useState<PalaceSlateEvent[]>([]);
  const [monumentLeaderboard, setMonumentLeaderboard] = useState<Leaderboard | null>(null);
  useEffect(() => {
    let cancelled = false;
    const load = async () => {
      try {
        const events = await fetchWorldEvents();
        if (!cancelled) setMonumentEvents(normalizeWorldEventSlate(events));
      } catch {
        /* The directory slate still speaks. */
      }
      if (user && !isGuest) {
        try {
          const token = await getAccessToken().catch(() => null);
          const res = await fetch("/api/retention/leaderboard", {
            headers: token ? { Authorization: `Bearer ${token}` } : {},
          });
          if (res.ok && !cancelled) setMonumentLeaderboard(normalizeLeaderboard(await res.json()));
        } catch {
          /* Standings stay the last honest read. */
        }
      }
    };
    void load();
    const id = window.setInterval(() => void load(), 120_000);
    return () => {
      cancelled = true;
      window.clearInterval(id);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [user, isGuest]);
  useEffect(() => {
    sceneRef.current?.setMonumentBoardData(monumentBoardData({
      directory,
      leaderboard: monumentLeaderboard,
      events: mergeSlates(monumentEvents, directorySlate(directory)),
      nowMs: Date.now(),
    }));
  }, [directory, monumentEvents, monumentLeaderboard, status]);

  /* Stack-100 #2 item 20: the Heights residence plates letter
     the room's live roster — the directory's members for the
     Heights room, re-lettered by the scene when they change. */
  useEffect(() => {
    sceneRef.current?.setHeightsRoster(heightsRosterFromDirectory(directory, HEIGHTS_ID));
  }, [directory, status]);

  /* Front Row honors: while a show runs, the seat arc shows before
     the stage, and the performer's Front Row members (their public
     court) wear the brighter ring + plate line. Visual honor only —
     nobody is moved. */
  const stageSlug = stageScreen?.holder?.slug ?? null;
  const stageHeld = !!stageScreen?.holder;
  /* Stage shoutouts (Ring 3, item 3.3 remainder): when a holder
     takes the stage, read their shoutout offer off the site rail
     (GET /api/world/shoutout-offer/:slug) — do they take
     shoutouts, at what price. The price the seat shows is the
     price the purchase charges: the server re-reads the same
     shoutout_settings row at buy time. A new holder retires the
     last holder's composer and note — they belonged to the old
     show. Members only: guests never see the control, so no read
     is made for them. */
  const loadShoutoutOffer = useCallback(async () => {
    if (!stageSlug || !user || isGuest) {
      setShoutoutOffer(null);
      return;
    }
    setShoutoutOffer({ kind: "loading" });
    try {
      const token = await getAccessToken();
      const res = await fetch(`/api/world/shoutout-offer/${encodeURIComponent(stageSlug)}`, {
        headers: token ? { Authorization: `Bearer ${token}` } : {},
      }).catch(() => undefined);
      if (!res?.ok) {
        setShoutoutOffer({ kind: "failed" });
        return;
      }
      const parsed = parseShoutoutOffer(await res.json().catch(() => null));
      if (!parsed) {
        setShoutoutOffer({ kind: "failed" });
        return;
      }
      setShoutoutOffer(
        parsed.state === "offered"
          ? { kind: "offered", priceVb: parsed.priceVb }
          : { kind: "not-offered" },
      );
    } catch {
      setShoutoutOffer({ kind: "failed" });
    }
  }, [stageSlug, user, isGuest, getAccessToken]);
  useEffect(() => {
    setShoutoutOpen(false);
    setShoutoutDraft("");
    setShoutoutNote(null);
    void loadShoutoutOffer();
  }, [loadShoutoutOffer]);
  useEffect(() => {
    const scene = sceneRef.current;
    if (!scene) return;
    if (!stageHeld) {
      scene.setStageSeatsVisible(false);
      scene.setFrontRowSlugs(new Set());
      return;
    }
    scene.setStageSeatsVisible(true);
    if (!stageSlug) return;
    let cancelled = false;
    fetchPublicCourt(stageSlug)
      .then((members) => {
        if (!cancelled) sceneRef.current?.setFrontRowSlugs(new Set(members.map((m) => m.slug)));
      })
      .catch(() => undefined);
    return () => {
      cancelled = true;
    };
  }, [stageSlug, stageHeld, status]);

  /* The Music Hall's room audio: one element, created once, driven
     only by the room's jukebox state (never by the panel — the
     music belongs to the room, panel open or not). The position
     derives from the server's anchor stamp; drift past the
     tolerance is pulled back; leaving the room silences it. */
  useEffect(() => {
    const el = new Audio();
    el.preload = "auto";
    /* The jukebox's designed level is 0.85 — OF the World's master
       volume (lane G3): the element is detached (never in the DOM,
       so the page's media choke can't see it) and its owner applies
       the store directly, following every change live. */
    el.volume = scaledWorldVolume(0.85, getWorldVolume());
    const unsubVolume = subscribeWorldVolume((v) => {
      el.volume = scaledWorldVolume(0.85, v);
    });
    jukeboxAudioRef.current = el;
    return () => {
      unsubVolume();
      el.pause();
      el.removeAttribute("src");
      jukeboxAudioRef.current = null;
    };
  }, []);

  useEffect(() => {
    const el = jukeboxAudioRef.current;
    if (!el) return;
    const desired =
      roomId === MUSIC_HALL_ID
        ? jukeboxPlaybackNow(jukeboxAnchorRef.current.state, jukeboxAnchorRef.current.at, Date.now())
        : null;
    if (!desired) {
      el.pause();
      if (el.getAttribute("src")) el.removeAttribute("src");
      return;
    }
    if (el.getAttribute("src") !== desired.url) {
      el.src = desired.url;
      try {
        el.currentTime = desired.positionSec;
      } catch {
        /* no metadata yet — the drift pass seeks once it lands */
      }
    } else if (jukeboxNeedsSeek(desired, el.currentTime)) {
      el.currentTime = desired.positionSec;
    }
    if (desired.playing) {
      if (el.paused) {
        void el
          .play()
          .then(() => setJukeboxAudible(true))
          .catch(() => setJukeboxAudible(false));
      }
    } else if (!el.paused) {
      el.pause();
    }
  }, [jukebox, roomId]);

  /* The drift pass: every couple of seconds in the Music Hall, the
     element is checked against the room's anchor — and a play()
     the browser blocked before the walker's first tap is retried,
     so the first click in the room is what lets it be heard. */
  useEffect(() => {
    if (roomId !== MUSIC_HALL_ID) return;
    const id = setInterval(() => {
      const el = jukeboxAudioRef.current;
      const anchor = jukeboxAnchorRef.current;
      if (!el || !anchor.state?.current) return;
      const desired = jukeboxPlaybackNow(anchor.state, anchor.at, Date.now());
      if (!desired) return;
      if (el.getAttribute("src") === desired.url && jukeboxNeedsSeek(desired, el.currentTime)) {
        el.currentTime = desired.positionSec;
      }
      if (desired.playing && el.paused) {
        void el
          .play()
          .then(() => setJukeboxAudible(true))
          .catch(() => setJukeboxAudible(false));
      }
    }, 2000);
    return () => clearInterval(id);
  }, [roomId]);

  /* The world keys (bindings.ts — the keyboard family of the one
     table): E works the prompt you're standing at (the door, or
     the courtesy nearer than it), 1–7 perform the ACTIVE PAGE's
     actions in slot order (the controller's slots, key for key),
     Q cycles the page, C claims the live moment, P frames a
     photo. Typing (the say box, any field) keeps its letters; an
     open panel keeps the keys for itself — the E key's shipped
     guards, now covering the whole family. Every verb resolves
     through the same refs the controller lands on, so a key and a
     button can never mean two things. */
  useEffect(() => {
    if (status !== "inside") return;
    const onKey = (e: KeyboardEvent) => {
      const t = e.target as HTMLElement | null;
      if (t && (t.tagName === "INPUT" || t.tagName === "TEXTAREA" || t.isContentEditable)) return;
      if (e.code === "KeyE") {
        if (panelTarget) return;
        e.preventDefault();
        interactRef.current();
        return;
      }
      const action = actionForKey(actionPage, e.code);
      if (action) {
        if (panelTarget) return;
        e.preventDefault();
        performActionRef.current(action);
        return;
      }
      if (e.code === "KeyQ") {
        e.preventDefault();
        cycleActionPageRef.current();
      } else if (e.code === "KeyC") {
        e.preventDefault();
        claimMomentRef.current();
      } else if (e.code === "KeyP") {
        e.preventDefault();
        togglePhotoModeRef.current();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [status, panelTarget, actionPage]);

  /* The screen remote's data: my live stream (the existing status
     endpoint — the same one the Go Live studio reads) and the video
     catalog, loaded when the panel opens. */
  const loadStageTools = async () => {
    if (!user) return;
    try {
      const token = await getAccessToken();
      const headers: Record<string, string> = token ? { Authorization: `Bearer ${token}` } : {};
      const [statusRes, catalogRes] = await Promise.all([
        fetch("/api/live-streams/status", { headers }),
        fetch("/api/world/screen-catalog", { headers }),
      ]);
      if (statusRes.ok) {
        const data = (await statusRes.json()) as { live_stream: { id: string; title: string } | null };
        setMyStream(data.live_stream ? { id: data.live_stream.id, title: data.live_stream.title } : null);
      }
      if (catalogRes.ok) {
        const data = (await catalogRes.json()) as { catalog: { mine: ScreenCatalogItem[]; public: ScreenCatalogItem[] } };
        setCatalog(data.catalog);
        setCatalogFailed(false);
      } else {
        setCatalogFailed(true);
      }
    } catch {
      /* A failed load is NOT a loading-forever panel and NOT an empty
         catalog — the error row below renders with a retry. (The old
         comment here claimed "honest empty states"; on failure the panel
         actually sat on "Loading the catalog…" forever.) */
      setCatalogFailed(true);
    }
  };

  useEffect(() => {
    if (screenPanelOpen && status === "inside") void loadStageTools();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [screenPanelOpen, status]);

  /* Load the member's vault characters for the picker (signed-in
     only — guests never see the row). A remembered pick whose
     character is gone (or lost its portrait) falls back to the house
     avatar instead of being sent off to be refused. */
  useEffect(() => {
    if (!user) return;
    let cancelled = false;
    fetchVaultCharacters(getAccessToken, fetch, user.id)
      .then((chars) => {
        if (cancelled) return;
        setVaultChars(chars);
        setVaultLoadFailed(false);
        const reconciled = reconcileStoredPick(chars, walkInAsRef.current);
        if (reconciled !== walkInAsRef.current) setWalkInAs(reconciled);
      })
      .catch(() => {
        if (!cancelled) setVaultLoadFailed(true);
      });
    return () => {
      cancelled = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [user?.id]);

  /* Vault manage verbs, offered by the picker on the member's OWN
     characters only: rename rides the vault's PUT rail, remove its
     DELETE rail (a soft delete — hidden everywhere, data kept). A
     rename lands in place; a removal drops the row, and if it was
     the standing pick the pick falls back to the house guard rather
     than pointing at a character that no longer stands. Errors
     propagate to the picker's manage strip — never a fake success. */
  const handleRenameVaultCharacter = async (id: string, newName: string) => {
    const renamed = await renameVaultCharacter(getAccessToken, id, newName, user?.id ?? null);
    setVaultChars((prev) => (prev ?? []).map((c) => (c.id === id ? { ...c, name: renamed.name } : c)));
  };
  const handleRemoveVaultCharacter = async (id: string) => {
    await removeVaultCharacter(getAccessToken, id);
    setVaultChars((prev) => (prev ?? []).filter((c) => c.id !== id));
    if (walkInAsRef.current === id) setWalkInAs(null);
  };

  /* Creation + appearance (stack-100 #98): the picker creates and
     restyles on the vault's own rails. After a write the vault is
     re-read whole — the picker shows the rows exactly as the server
     stored them, portrait included, never a locally-invented row. */
  const refreshVaultCharacters = async () => {
    const chars = await fetchVaultCharacters(getAccessToken, fetch, user?.id ?? null);
    setVaultChars(chars);
    setVaultLoadFailed(false);
    const reconciled = reconcileStoredPick(chars, walkInAsRef.current);
    if (reconciled !== walkInAsRef.current) setWalkInAs(reconciled);
  };
  const handleCreateVaultCharacter = async (input: { artistName: string; appearance: Partial<VaultAppearance> }) => {
    await createVaultCharacter(getAccessToken, input);
    await refreshVaultCharacters();
  };
  const handleLoadVaultAppearance = async (id: string) =>
    fetchVaultAppearance(getAccessToken, id, user?.id ?? null);
  const handleSaveVaultAppearance = async (id: string, patch: Partial<VaultAppearance>) => {
    await saveVaultAppearance(getAccessToken, id, patch, user?.id ?? null);
    await refreshVaultCharacters();
  };

  /* The pick: remembered on the device, and handed to the hall
     connection whenever it changes (the client also applies it on
     entry when it was chosen before the door opened). */
  useEffect(() => {
    storeCharacterId(walkInAs);
    clientRef.current?.setCharacter(walkInAs);
  }, [walkInAs]);

  /* Run one voice-mode action through the machine and carry out
     its effects: the mic is hardware (release = stop the tracks and
     tear the mesh down; deafen = mute the track, mesh stays up),
     the announcements are presence frames, the gains are the mesh's
     policy, and the preference is device memory. */
  /* Character voice: whose voice the current presence speaks with,
     resolved from the character it stands as — the same resolution
     the scene dresses the figure by (a guard pick, the dealt guard,
     a vault character). Pure; the shaper diffs its own parameters,
     so syncing costs nothing when nothing changed. */
  const currentVoiceProfile = (): CharacterVoiceProfile => {
    const self = clientRef.current?.self;
    if (!self) return NEUTRAL_VOICE_PROFILE;
    return resolveCharacterVoiceProfile({
      characterId: self.character?.id ?? null,
      presenceKey: self.profileSlug ?? self.peerId,
      /* G4 (0142): a vault character's set voice rides its ref. */
      storedProfile: self.character?.voiceProfile ?? null,
      characterName: self.character?.name ?? null,
    });
  };

  const syncCharVoice = () => {
    const profile = currentVoiceProfile();
    if (profile.id !== voiceProfileRef.current.id) {
      voiceProfileRef.current = profile;
      setVoiceProfile(profile);
    }
    shaperRef.current?.apply(shapingParamsFor(profile, charVoiceRef.current));
  };

  const toggleCharVoice = () => {
    const next = !charVoiceRef.current;
    charVoiceRef.current = next;
    setCharVoiceOn(next);
    storeCharacterVoiceEnabled(next);
    shaperRef.current?.apply(shapingParamsFor(voiceProfileRef.current, next));
  };

  const teardownVoiceSession = () => {
    meshRef.current?.leave();
    meshRef.current = null;
    shaperRef.current?.dispose();
    shaperRef.current = null;
    localTapRef.current?.dispose();
    localTapRef.current = null;
    micStreamRef.current?.getTracks().forEach((t) => t.stop());
    micStreamRef.current = null;
    clientRef.current?.leaveVoice();
    setMuted(false);
    setVoiceConnStates(new Map());
  };

  /* Retry every pair the browser gave up on (item 100): each failed
     connection is torn down and offered fresh by the mesh. */
  const retryFailedVoicePeers = () => {
    const mesh = meshRef.current;
    if (!mesh) return;
    for (const peerId of summarizeVoiceConnections(voiceConnStates).failedPeerIds) {
      void mesh.retryPeer(peerId).catch(() => undefined);
    }
  };

  const dispatchVoice = (action: VoiceToggleAction) => {
    const { state, effects } = reduceVoiceToggle(voiceSwitchRef.current, action);
    setVoiceSwitch(state);
    let store = false;
    for (const effect of effects) {
      if (effect === "release-mic") teardownVoiceSession();
      if (effect === "announce-off") {
        clientRef.current?.setVoiceOff(true);
        store = true;
      }
      if (effect === "announce-on") {
        clientRef.current?.setVoiceOff(false);
        store = true;
      }
      if (effect === "announce-deaf") {
        clientRef.current?.setVoiceDeaf(true);
        store = true;
      }
      if (effect === "announce-undeaf") {
        clientRef.current?.setVoiceDeaf(false);
        store = true;
      }
      if (effect === "deafen-mic") {
        meshRef.current?.setMuted(true);
        setMuted(true);
      }
      if (effect === "restore-mic") {
        meshRef.current?.setMuted(state.resumeMuted);
        setMuted(state.resumeMuted);
      }
      if (effect === "apply-mode") {
        meshRef.current?.setGainPolicy(gainPolicyForMode(state.mode));
      }
    }
    if (store) storeVoiceMode(state.mode);
  };

  const setVoiceMode = (mode: VoiceMode) => {
    /* Deafen captures the mic's current mute from the mesh itself —
       the track's own truth — so undeafening restores it exactly. */
    dispatchVoice({ type: "set-mode", mode, micMuted: meshRef.current?.isMuted ?? muted });
  };

  useEffect(() => {
    let cancelled = false;
    let peerSync: ReturnType<typeof setInterval> | null = null;
    let screenPoll: ReturnType<typeof setInterval> | null = null;
    let volumeTick: ReturnType<typeof setInterval> | null = null;
    let lipTick: ReturnType<typeof setInterval> | null = null;
    let stationTick: ReturnType<typeof setInterval> | null = null;
    /* The client's wind-down signal (visibilitychange), registered
       by the boot once the client exists; the cleanup removes it. */
    let worldVisibilityHandler: (() => void) | null = null;
    const removeWorldVisibility = () => {
      if (!worldVisibilityHandler) return;
      document.removeEventListener("visibilitychange", worldVisibilityHandler);
      worldVisibilityHandler = null;
    };

    (async () => {
      /* Boot failures BEFORE the socket exists (the scene chunk fails
         to load, or the WebGL2-only renderer throws on a no-WebGL2
         client) used to escape this IIFE uncaught — status stayed
         "connecting" forever and the page's own error card was
         unreachable. They route to the boot-failure card instead:
         the device couldn't START the hall, which is a different
         story from a dropped connection and wears different copy.
         Only a throw out of client.connect() itself (the socket
         wouldn't even construct) is a connection failure here —
         ordinary connect drops never throw; the client reports
         those through its status, retries included. */
      let bootPhase = true;
      try {
      setBootFailed(false);
      /* A (re-)entry starts from "Entering…" again. The fresh
         client built below never re-emits "connecting" — its own
         status starts there, so its setter sees no change and
         stays silent — so without this reset the previous
         sequence's error card would sit over the new attempt
         until its welcome lands. */
      setStatus("connecting");
      const canvas = canvasRef.current;
      if (!canvas) return;
      const { KingsHallScene } = await import("@/lib/world/hall-scene");
      if (cancelled) return;
      const scene = new KingsHallScene(canvas, currentHallTheme());
      sceneRef.current = scene;
      scene.setViewMode(loadViewMode());
      scene.setQualityPreference(loadQualityPreference());
      void scene.isVrSupported().then((ok) => {
        if (!cancelled) setXrSupported(ok);
      });

      const client = new WorldClient({
        getAccessToken,
        /* Guests carry their tab's session id so a rejoin replaces
         * its own ghost peer — one tab, one presence, an honest
         * headcount. Members are keyed by their account instead. */
        socketUrl: (token) =>
          defaultWorldSocketUrl(window.location, token, token ? null : worldGuestSessionId()),
        openSocket: (url) => new WebSocket(url) as unknown as import("@/lib/world/world-client").WorldSocketLike,
      });
      clientRef.current = client;
      /* Wind-down keepalive: the page owns the DOM signal, the
         client owns the cadence. A hidden tab's timers are
         throttled by the browser, so the client slows its ping to
         the background cadence and stops judging the path by the
         foreground liveness window; on return it re-proves the
         path with an immediate ping (see WorldClient.setWoundDown).
         Reported once at boot too — a tab opened in the background
         starts wound down. */
      worldVisibilityHandler = () => client.setWoundDown(document.hidden);
      document.addEventListener("visibilitychange", worldVisibilityHandler);
      worldVisibilityHandler();
      /* The screen loader is defined below (it needs the scene);
         broadcasts reach it through this indirection. */
      const screenApi: { reload: () => Promise<void> } = { reload: async () => undefined };
      // A remembered pick walks in with us (the client holds the
      // want and sends it the moment the welcome lands).
      if (walkInAsRef.current) client.setCharacter(walkInAsRef.current);
      // A remembered voice-off walks in with us too — the room's
      // name plates are right from the first frame. So does a
      // remembered deafen.
      const bootMode = loadVoiceMode();
      if (bootMode === "off") client.setVoiceOff(true);
      if (bootMode === "deafen") client.setVoiceDeaf(true);
      scene.onPose = (x, z, rotY, y) => client.sendMove(x, z, rotY, y);
      /* A doorway crossing: the scene already flipped its own room
         (the body is through the door); the presence follows by
         transfer, landing at the crossing point. */
      scene.onRoomEnter = (nextRoomId) => {
        if (cancelled) return;
        const pose = scene.localPose();
        client.enterRoom(nextRoomId, pose);
      };
      /* Controller face buttons land on the same controls the
         footer shows — one behavior, whatever drives it. A steps
         the voice mode; Y flips the view. */
      scene.onPadToggleVoice = () => {
        if (!cancelled) setVoiceMode(nextVoiceMode(voiceSwitchRef.current.mode));
      };
      /* LT steps the same voice ring backward, through the same
         page control A steps forward (item 59). */
      scene.onPadVoiceBack = () => {
        if (!cancelled) setVoiceMode(prevVoiceMode(voiceSwitchRef.current.mode));
      };
      scene.onPadToggleView = () => {
        if (!cancelled) toggleViewMode();
      };
      /* Controller action buttons perform through the same path as
         the on-screen bar (D-pad + face buttons, see gamepad.ts). */
      scene.onPadAction = (action) => {
        if (!cancelled) performActionRef.current(action);
      };
      /* LB at a prompt: the one interact resolver — the E key's
         twin. A courtesy standing nearer than the door is
         performed; otherwise the door opens (prompt showing, no
         panel — the resolver carries the guards). */
      scene.onPadInteract = () => {
        if (!cancelled) interactRef.current();
      };
      /* Back cycles the action page (the pad's slots and the deck
         follow the same state); Start toggles photo mode; R3
         claims the live moment through the deck's own handlers. */
      scene.onPadPageCycle = () => {
        if (!cancelled) cycleActionPageRef.current();
      };
      /* Start's TAP toggles the World settings (stack900 — the
         menu button, the owner's "like normal stuff"); Start's
         HOLD is the photo frame, and it is ENTER-ONLY here: the
         same button's tap is photo mode's way out (the settings
         path checks the photo state first), so a hold that
         began inside photo mode must not re-enter on its own
         crossing — the tap already left. The keyboard's P and
         the deck's camera button keep the full toggle through
         togglePhotoModeRef itself. While any panel is open the
         scene discards both intents (padPanelHold) and the
         page-side menu watcher owns the tap instead — one
         owner per state. */
      scene.onPadSettingsToggle = () => {
        if (!cancelled) settingsToggleRef.current();
      };
      scene.onPadPhotoMode = () => {
        if (!cancelled && !photoModeRef.current) togglePhotoModeRef.current();
      };
      scene.onPadFullscreenToggle = () => {
        if (!cancelled) fsToggleRef.current();
      };
      scene.onPadMomentClaim = () => {
        if (!cancelled) claimMomentRef.current();
      };
      /* My figure's action ended on its own (a finished one-shot,
         a walk that stopped the dance) — the bar follows. */
      scene.onSelfAction = (action) => {
        if (cancelled) return;
        setMyAction(action);
        myActionRef.current = action;
      };
      /* Peers' actions land on their figures. */
      client.onPeerAction = (peerId, action) => {
        if (cancelled || peerId === client.self?.peerId) return;
        scene.setPeerAction(peerId, action);
      };

      client.onReconnectingChange = (r) => {
        if (!cancelled) setReconnecting(r);
      };
      client.onStatus = (s) => {
        if (cancelled) return;
        setStatus(s);
        /* A lock status carries its refusal with it (the client
         * stated it first) — the card renders the person lock's
         * remaining time from the refusal, never a guess. */
        if (s === "locked-out" || s === "door-locked") setLockRefusal(client.lockRefusal);
        if (s === "inside" && client.self) {
          /* The welcome names the room I actually landed in (the
             plaza since Open World Phase 1) — the first welcome
             never fires onRoomChanged, so the header and the
             hall-gated chrome take the room from here. */
          if (client.room) {
            setRoomId(client.room.id);
            setRoomName(client.room.name);
            feedRoomRef.current = client.room.id;
          }
          setIsGuest(client.self.guest);
          setMyName(client.self.displayName);
          setMySlug(client.self.profileSlug);
          setStageScreen(client.screen);
          setHostMuted(client.self.hostMuted);
          hostMutedRef.current = client.self.hostMuted;
          setIsAdmin(client.self.admin);
          setMyPeerId(client.self.peerId);
          jukeboxAnchorRef.current = { state: client.jukebox, at: Date.now() };
          setJukebox(client.jukebox);
          // Your own figure (seen in third person) stands as you.
          scene.setSelfFigure(client.self);
          if (!spawnedRef.current) {
            spawnedRef.current = true;
            /* The scene is born defaulting to the hall; confirm the
               welcome's room BEFORE the spawn is placed, or the
               spawn clamp files a plaza arrival (z 31.5) into the
               hall's floor (z ≤ 11.1) and the body materializes at
               the hall's south doors instead of on the promenade.
               Movement, camera clamp and shell visibility all key
               off the scene's room, so this one confirmation is
               what makes the landing real. */
            if (client.room) scene.setRoom(client.room.id);
            scene.setSpawn(client.self.x, client.self.z);
          }
        }
      };
      client.onDirectory = (rooms) => {
        if (!cancelled) setDirectory(rooms);
      };
      /* A doorway transfer landed: the room is new — its crowd
         replaces the old room's on the next peer sync, the Screen
         panel (the hall's stage) closes, and the voice session
         ends here: the mesh belongs to the room you left, and
         rejoining in the new room is one tap, like joining always
         was. The mode itself is untouched — only the session. */
      client.onRoomChanged = (room) => {
        if (cancelled) return;
        const wasInVoice = voiceSwitchRef.current.inVoice;
        if (wasInVoice) {
          teardownVoiceSession();
          dispatchVoice({ type: "voice-left" });
        }
        setRoomId(room.id);
        setRoomName(room.name);
        /* A creator room dresses the template as its host. The
           pick/deep-entry paths dressed it before the transfer;
           a walk back in through the arch (or a cold landing)
           re-dresses from the cached read, or reads the room now. */
        if (isCreatorRoomId(room.id)) {
          const slug = creatorSlugFromRoomId(room.id);
          const cached = slug ? creatorDetailsRef.current.get(slug) : undefined;
          if (slug && cached) dressCreatorRoom(cached);
          else if (slug) {
            void fetchCreatorRoomDetail(slug).then((detail) => {
              if (detail && !cancelled) dressCreatorRoom(detail);
            });
          }
        }
        // The old room's doors close with it: an open panel and the
        // walk-up prompt belong to the room they stand in.
        setPanelTarget(null);
        nearStationIdRef.current = null;
        setNearStation(null);
        // A doorway starts the figure clean in the new room (the
        // server resets the performed action on transfer too).
        setMyAction(null);
        myActionRef.current = null;
        scene.setRoom(room.id);
        /* A doorway walk lands where the figure already stands —
           the crossing pose rode with the transfer. A JUMP (a
           directory pick, a room card, a deep entry) teleports the
           presence server-side to the room's spawn while the rig
           stays at the old room's coordinates: inside the new
           room's walls, its floor, its dark — the owner's Oct 24
           walk. When the welcome's landing is far from the rig —
           or the rig stands on floor this room does not claim,
           the wall-near seams distance alone used to miss (the
           rule's membership half) — place the rig on it: a spawn
           is a placement, not a walk. */
        if (client.self && transferNeedsReseat(scene.localPose(), client.self, room.id)) {
          scene.setSpawn(client.self.x, client.self.z);
        }
        scene.removeAllPeers();
        setScreenPanelOpen(false);
        /* JOIN COMPOSITION (controller × lane07): the walked-into
           line speaks only for an actual change of room (lane07) —
           a quiet-reconnect landing re-homes this handler in the
           room the walker never left (the voice teardown above is
           real — the mesh died with the socket) and a refused
           transfer never reaches this handler at all. And when it
           does speak, the line REPLACES the previous one
           (controller): walking a doorway chain used to stack
           "You walked into…" lines four deep over the scene's
           corner — the log keeps only the current room's
           announcement. Speech lines are untouched; only the
           Palace's own entry lines dedupe. */
        if (feedRoomRef.current !== room.id) {
          feedRoomRef.current = room.id;
          setSayLog((log) => [
            ...log
              .filter((e) => !(e.peerId === "hall" && e.body.startsWith("You walked into")))
              .slice(-7),
            { peerId: "hall", displayName: t("wave9.worldPage.palaceName"), body: t("wave9.worldPage.walkedInto", { room: room.name }) },
          ]);
        }
        if (wasInVoice) {
          setVoiceNote(
            `Voice stayed in the room you left — it's per-room here. Join voice to talk in ${room.name}.`,
          );
        }
      };
      /* A full room refused the doorway: I never left. The scene
         flips back to the room the server holds me in and steps
         back through the door. */
      client.onRoomUnavailable = ({ name, cap }) => {
        if (cancelled) return;
        scene.setRoom(client.room?.id ?? HALL_ROOM_ID);
        scene.returnThroughDoor();
        setVoiceNote(t("wave9.worldPage.roomFull", { name, cap, room: client.room?.name ?? t("wave9.worldPage.hallName") }));
      };
      /* A LOCK refused the doorway: I never left either. Same step
         back through the door, and the note says it was a lock —
         with the person lock's remaining time when the server
         stated one. (An ENTRY refusal never reaches this handler:
         it lands on the lock's card instead.) */
      client.onRoomLocked = (info) => {
        if (cancelled) return;
        scene.setRoom(client.room?.id ?? HALL_ROOM_ID);
        scene.returnThroughDoor();
        const here = client.room?.name ?? t("wave9.worldPage.plazaName");
        const line =
          info.kind === "person"
            ? t("world.lockedOutNotice", { name: info.name, room: here })
            : t("world.doorLockedNotice", { name: info.name, room: here });
        setVoiceNote(
          info.kind === "person" && info.untilMs != null
            ? `${line} ${t("world.lockedOutRemaining", {
                duration: formatLockDuration(info.untilMs - Date.now(), i18n.language),
              })}`
            : line,
        );
      };
      client.onPeerJoin = (peer) => scene.upsertPeer(peer);
      client.onPeerCharacter = (peerId) => {
        // Your own pick confirmed by the room: re-dress your figure.
        if (client.self && peerId === client.self.peerId) scene.setSelfFigure(client.self);
      };
      client.onPeerLeave = (peerId) => scene.removePeer(peerId);
      client.onSay = (ev) => {
        if (!cancelled) setSayLog((log) => [...log.slice(-7), ev]);
      };
      client.onSignal = (from, data) => {
        void meshRef.current?.handleSignal(from, data as VoiceSignalData).catch(() => undefined);
      };
      client.onVoiceState = (ids) => {
        void meshRef.current?.handleVoiceState(ids).catch(() => undefined);
      };
      client.onVoicePeerLeft = (peerId) => meshRef.current?.dropPeer(peerId);
      client.onVoiceNotice = (notice) => {
        if (cancelled) return;
        if (notice === "full") {
          setVoiceNote("Voice is full right now — 12 people are talking. The hall still hears you in text.");
          dispatchVoice({ type: "voice-left" });
          setVoiceBusy(false);
        }
        if (notice === "denied-host") {
          setVoiceNote("The host muted your voice in this hall — you can listen and use text; voice opens again when the host lifts it.");
          dispatchVoice({ type: "voice-left" });
          setVoiceBusy(false);
        }
      };
      /* The stage: every room statement updates the remote's picture
         and re-reads the screen endpoint (the playback truth), and a
         notice (a takeover, a show ending) is said out loud in the
         hall's log — announced honestly, never silent. */
      client.onScreen = (s) => {
        if (cancelled) return;
        setStageScreen(s);
        if (s.notice) {
          setScreenNote(s.notice);
          setSayLog((log) => [
            ...log.slice(-7),
            { peerId: "hall", displayName: t("wave9.worldPage.hallPeerName"), body: s.notice! },
          ]);
        }
        void screenApi.reload();
      };
      client.onScreenDenied = (holderName) => {
        if (cancelled) return;
        setScreenNote(
          holderName
            ? t("wave9.worldPage.stageHeldBy", { holder: holderName })
            : t("wave9.worldPage.screenNotYours"),
        );
      };
      /* A jukebox refusal (guests / unplayable / queue-full /
         not-yours): the panel says why, in words. */
      client.onJukeboxDenied = (reason) => {
        if (!cancelled) setJukeboxDenied(reason);
      };
      /* A witnessed moment (THE-GAME §5(a)): a win landed in this
         room — a quest completed, a level rose — verified and
         broadcast by the server. The chrome shows the moment
         banner, the room log keeps a line of it, and the
         achiever's nameplate already restarred inside the client
         (the peerSync below repaints it off the record). */
      client.onMoment = (moment) => {
        if (cancelled) return;
        const line = formatMomentLine(moment);
        showMomentLine(line);
        setSayLog((log) => [
          ...log.slice(-7),
          { peerId: "hall", displayName: t("wave9.worldPage.palaceName"), body: line },
        ]);
      };
      /* A palace-wide announcement (Ring 3 §5(b)): whatever room
       * the moment happened in, this room hears it — the log keeps
       * the line under its speaker (the host for a herald, the King
       * for his moment, the Palace for the rest) and, unless the
       * announcements are muted on this device, the banner rises. */
      client.onAnnounce = (a) => {
        if (cancelled) return;
        setSayLog((log) => [
          ...log.slice(-7),
          { peerId: "hall", displayName: announceSpeaker(a), body: announceLine(a) },
        ]);
        if (!announceMutedRef.current && isAnnounceFresh(a, Date.now())) showAnnounce(a);
        /* Signature sounds (UPGRADES 183): a palace announcement is
           the brand speaking — the royal sting rides the same
           unmuted-and-fresh moment as the banner, through the one
           gated engine. */
        if (!announceMutedRef.current && isAnnounceFresh(a, Date.now())) playSignatureSound("sting");
      };
      /* My herald was refused (not the host — the server checked —
       * or too soon after the last one): the host panel says why
       * instead of the words just vanishing. */
      client.onAnnounceDenied = () => {
        if (cancelled) return;
        setHeraldNote(t("wave9.worldPage.heraldDenied"));
      };
      /* The King's daily moment (Ring 3): the hall's standing
       * state mirrors into the chrome (the hall card + the strip's
       * king line). A claim landing in the hall is witnessed
       * publicly — the room log keeps the line under the Palace;
       * my own landed claim also raises the moment toast. A
       * refusal of my claim says why, in plain words, on the card. */
      client.onKingMoment = (moment) => {
        if (cancelled) return;
        setKingMoment(moment);
        if (!moment) setKingNote(null);
        /* The King's moment going live is the brand speaking — the
           royal sting, once per moment (deadline-keyed). */
        if (
          moment &&
          isKingMomentLive(moment, Date.now()) &&
          kingStingKeyRef.current !== moment.claimDeadlineMs
        ) {
          kingStingKeyRef.current = moment.claimDeadlineMs;
          playSignatureSound("sting");
        }
      };
      client.onKingClaimed = (claim) => {
        if (cancelled) return;
        const line = kingClaimedLine(claim);
        setSayLog((log) => [
          ...log.slice(-7),
          { peerId: "hall", displayName: t("wave9.worldPage.palaceName"), body: line },
        ]);
        showMomentLine(line);
      };
      client.onKingDenied = (reason) => {
        if (cancelled) return;
        setKingNote(kingDeniedLine(reason));
      };
      /* A stage tip landed in this room (Ring 3, item 3.3) —
       * witnessed publicly: the room log keeps the line under the
       * Palace and the moment toast names it. A refusal of MY tip
       * says why on the tip bar, in plain words. */
      client.onStageTipped = (tip) => {
        if (cancelled) return;
        const line = stageTippedLine(tip);
        setSayLog((log) => [
          ...log.slice(-7),
          { peerId: "hall", displayName: t("wave9.worldPage.palaceName"), body: line },
        ]);
        showMomentLine(line);
      };
      client.onStageTipDenied = (reason) => {
        if (cancelled) return;
        setTipNote(stageTipDeniedLine(reason));
      };
      /* A stage shoutout landed in this room (Ring 3, item 3.3
       * remainder) — witnessed publicly the way a tip is: the
       * room log keeps the line under the Palace and the moment
       * toast names it (buyer, performer, the message called
       * out, the amount — all server truth). A refusal of MY
       * shoutout says why on the bar, in plain words. */
      client.onStageShouted = (shout) => {
        if (cancelled) return;
        const line =
          shout.amountVb > 0
            ? t("worldStageShoutout.witnessed", {
                name: shout.name,
                performer: shout.performerName,
                amount: shout.amountVb.toLocaleString("en-US"),
                message: shout.message,
              })
            : t("worldStageShoutout.witnessedFree", {
                name: shout.name,
                performer: shout.performerName,
                message: shout.message,
              });
        setSayLog((log) => [
          ...log.slice(-7),
          { peerId: "hall", displayName: t("wave9.worldPage.palaceName"), body: line },
        ]);
        showMomentLine(line);
      };
      client.onStageShoutoutDenied = (reason) => {
        if (cancelled) return;
        setShoutoutNote(t(stageShoutoutDeniedKey(reason), { name: stageNameRef.current }));
      };
      /* Drop spectacles (World Events 3.4): the chest standing in
       * THIS room. applyDropState is the one writer of the page's
       * mirror — the drop frames land on it, and the station tick
       * below reconciles the welcome snapshot through it too (a
       * drop already standing when you walk in rides the welcome,
       * with no frame of its own; the chest stays in its room, so
       * a doorway walk reconciles to the new room's truth — none,
       * or that room's own chest). A claim identity change (a new
       * chest, a sweep, a room change) retires the last refusal:
       * the note belonged to the old chest. A landed claim is
       * witnessed by the room — the log + the moment toast carry
       * it; the claim is MINE when the witnessed name is my own
       * (the frame's name + amount are server truth), and only
       * then does my book turn. A refusal of MY claim says why on
       * the card, in plain words. */
      const applyDropState = (d: WorldDropState | null) => {
        const identityChanged = dropAnchorRef.current?.eventId !== d?.eventId;
        dropAnchorRef.current = d;
        if (cancelled) return;
        setDrop(d);
        setDropBook((book) => dropBookForDrop(book, d));
        if (identityChanged) setDropNote(null);
      };
      client.onDropLanded = (landed) => {
        if (cancelled) return;
        /* The herald words ride the palace announcement (the room
         * hears them there); here the landing stands the card up
         * with the fresh bookkeeping. */
        applyDropState(landed);
      };
      client.onDrop = (d) => {
        if (cancelled) return;
        applyDropState(d);
      };
      client.onDropClaimed = (claim, dropState) => {
        if (cancelled) return;
        const line = dropClaimedLine(claim);
        setSayLog((log) => [
          ...log.slice(-7),
          { peerId: "hall", displayName: t("wave9.worldPage.palaceName"), body: line },
        ]);
        showMomentLine(line);
        const mine = client.self != null && claim.name === client.self.displayName;
        const standing = dropState ?? dropAnchorRef.current;
        setDropBook((book) => dropBookClaimed(book, standing, mine));
      };
      client.onDropDenied = (reason) => {
        if (cancelled) return;
        setDropNote(dropDeniedLine(reason));
        setDropBook((book) => dropBookDenied(book, dropAnchorRef.current, reason));
      };
      client.onHostMuted = (mutedNow) => {
        if (cancelled) return;
        setHostMuted(mutedNow);
        hostMutedRef.current = mutedNow;
        if (mutedNow) {
          /* The room already dropped me from the mesh; the local
             side follows — mic released, session torn down. */
          teardownVoiceSession();
          dispatchVoice({ type: "voice-left" });
          setScreenNote("The host muted your voice in the hall.");
        } else {
          setScreenNote("The host lifted your mute — you can join voice again.");
        }
      };

      /* Keep the scene's avatar targets glued to the client's roster,
         and the headcount honest. */
      peerSync = setInterval(() => {
        for (const peer of client.peers.values()) scene.upsertPeer(peer);
        if (client.self && client.status === "inside") scene.setSelfFigure(client.self);
        /* Character voice follows the same presence: a character
           pick landing mid-session re-voices the live mic. */
        if (client.self && client.status === "inside") syncCharVoice();
        if (!cancelled) setPeopleCount(client.status === "inside" ? client.peers.size + 1 : 0);
        /* The host panel's roster, refreshed only when it actually
           changes (the signature keeps this off the render path). */
        if (client.self) {
          const all = [client.self, ...client.peers.values()];
          const sig = all
            .map((p) => `${p.peerId}:${p.voice ? 1 : 0}:${p.voiceOff ? 1 : 0}:${p.voiceDeaf ? 1 : 0}:${p.hostMuted ? 1 : 0}:${p.admin ? 1 : 0}:${p.displayName}`)
            .join(";");
          if (sig !== rosterSigRef.current) {
            rosterSigRef.current = sig;
            if (!cancelled) setRoster(all);
          }
        }
      }, 120);

      /* The big screen: featured reel, or the live picture while a
         stream is truly live — re-checked so a stream starting
         mid-visit takes the screen, and one ending hands it back. */
      const loadScreen = async () => {
        try {
          const res = await fetch("/api/world/screen");
          if (!res.ok) return;
          const data = (await res.json()) as { screen: ScreenInfo };
          if (cancelled) return;
          setScreen(data.screen);
          await scene.setScreenSource({
            mode: data.screen.mode,
            videoUrl: data.screen.videoUrl,
            hlsUrl: data.screen.hlsUrl,
            playing: data.screen.playback?.playing,
            startAtSec: data.screen.playback?.positionSec,
          });
          /* A watch party already rolling: if the source didn't
             change, setScreenSource is a no-op — the play/pause +
             position still need applying. */
          if (data.screen.mode === "video" && data.screen.playback) {
            scene.setScreenPlayback(data.screen.playback.playing, data.screen.playback.positionSec);
          }
        } catch {
          /* the screen keeps its idle card — the room still works */
        }
      };
      screenApi.reload = loadScreen;
      /* The door starts NOW, not after the screen fetch. Boot used
         to serialize chunk → scene → screen → socket, and the
         screen fetch (an HTTP call with no timeout of its own, on
         the same waking box) could hold the socket hostage for its
         entire wake — the page sat on "Entering…" with no socket
         ever opened. The screen content lands whenever its fetch
         does; the poll below keeps it fresh either way, and the
         socket welcome carries the room's screen state for the
         page in the meantime. A throw out of connect() still
         routes through this boot's catch (bootPhase is already
         false) exactly as when it was awaited at the tail. */
      bootPhase = false;
      const connectPromise = client.connect();
      /* The screen fetch gets ten seconds of the boot's patience,
       * no more. loadScreen's fetch has no timeout of its own, and
       * EVERY interaction tick (station prompts, peer sync, voice,
       * lips) arms below this await — a hung fetch on the waking
       * box used to hold them all hostage for the whole session:
       * the socket entered, the feed flowed, the composer worked,
       * and nothing in-world ever responded (owner's live report,
       * 2026-10-25). The screen still lands whenever its fetch
       * does — loadScreen runs on past the race, and the poll
       * below keeps it fresh — it just can't gate the room's
       * interactivity anymore. */
      await Promise.race([loadScreen(), worldDelay(10_000)]);
      /* Boot-lifecycle guard: if the effect was cleaned up while
         the screen fetch was in flight, this boot is DEAD — its
         cleanup already ran, reading the interval slots below as
         still-null. Arming them now would leak all four forever,
         ticking against a disposed scene, and the tail would go
         on awaiting a dead client's connect promise. Disconnect
         from the boot's own hand too (the cleanup disconnects via
         clientRef; this makes the boot itself guarantee it), so
         the client this boot started can never hold a socket past
         the boot's end — and arm nothing. A live boot never sees
         cancelled here, so entry behavior is unchanged. */
      if (cancelled) {
        client.disconnect();
        removeWorldVisibility();
        return;
      }
      screenPoll = setInterval(loadScreen, 45_000);

      /* Proximity voice follows the avatars. Item 96: the tick used
       * to allocate a fresh Map and a fresh position object per
       * peer every 250 ms for the whole session. The map and the
       * per-peer position objects are reused across ticks (the
       * voice mesh reads the map synchronously and keeps nothing),
       * with cached objects pruned as peers leave or go voiceless. */
      const voicePositions = new Map<string, { x: number; z: number }>();
      const voicePositionCache = new Map<string, { x: number; z: number }>();
      volumeTick = setInterval(() => {
        const mesh = meshRef.current;
        if (!mesh || !client.self) return;
        voicePositions.clear();
        for (const peer of client.peers.values()) {
          if (!peer.voice) continue;
          let pos = voicePositionCache.get(peer.peerId);
          if (!pos) {
            pos = { x: peer.x, z: peer.z };
            voicePositionCache.set(peer.peerId, pos);
          } else {
            pos.x = peer.x;
            pos.z = peer.z;
          }
          voicePositions.set(peer.peerId, pos);
        }
        for (const peerId of voicePositionCache.keys()) {
          if (!voicePositions.has(peerId)) voicePositionCache.delete(peerId);
        }
        const pose = scene.localPose();
        mesh.updateVolumes({ x: pose.x, z: pose.z }, voicePositions);
      }, 250);

      /* Character lips: each character figure's mouth follows its
         speaker's live voice level, measured off the very stream
         this client receives from them. (Your own figure is driven
         the same way — on everyone else's screen, from the stream
         they receive from you.) */
      lipTick = setInterval(() => {
        const mesh = meshRef.current;
        if (mesh) {
          for (const peer of client.peers.values()) {
            /* Character portraits and the default guard figure both
               carry landmarked lips; the scene ignores figures
               without a mouth (capsules) on its own. */
            scene.setSpeechLevel(peer.peerId, mesh.levelFor(peer.peerId));
          }
        }
        // Your own lips follow your own mic (third person shows them).
        if (client.self) {
          scene.setSelfSpeechLevel(localTapRef.current?.getLevel() ?? 0);
        }
      }, 66);

      /* The doors: the walk-up prompt follows the walker's pose
         (the nearest station in this room, from the registry the
         scene's markers are built from), and the jukebox mirror
         stays glued to the room's own state — welcome stamps and
         jukebox.state frames both land on client.jukebox first, so
         a reference change here is the room speaking. A landed
         state also clears the last refusal: the action went
         through, the note has done its work. */
      stationTick = setInterval(() => {
        if (client.status !== "inside" || !client.room) {
          if (nearStationIdRef.current !== null) {
            nearStationIdRef.current = null;
            if (!cancelled) setNearStation(null);
          }
          if (nearCourtesyIdRef.current !== null) {
            nearCourtesyIdRef.current = null;
            if (!cancelled) setNearCourtesy(null);
          }
          stationDistRef.current = null;
          if (guideRef.current !== null) {
            guideRef.current = null;
            if (!cancelled) setGuide(null);
          }
        } else {
          const pose = scene.localPose();
          const st = nearestStation(client.room.id, pose.x, pose.z);
          const id = st?.id ?? null;
          stationDistRef.current = st ? Math.hypot(st.x - pose.x, st.z - pose.z) : null;
          if (id !== nearStationIdRef.current) {
            nearStationIdRef.current = id;
            if (!cancelled) setNearStation(st);
          }
          /* The courtesies ride the same tick: the fixture post at
             this spot, if one stands in range. */
          const courtesy = nearestCourtesy(client.room.id, pose.x, pose.z);
          const courtesyId = courtesy?.fixture.id ?? null;
          if (courtesyId !== nearCourtesyIdRef.current) {
            nearCourtesyIdRef.current = courtesyId;
            if (!cancelled) setNearCourtesy(courtesy);
          } else if (courtesy && !cancelled) {
            /* Same post, new distance — the resolver's nearer-wins
               call stays honest as the walker drifts. Setting the
               same-id object each tick re-renders the prompt only
               when the distance actually moved. */
            setNearCourtesy((prev) =>
              prev && courtesy && Math.abs(prev.distance - courtesy.distance) < 0.05
                ? prev
                : courtesy,
            );
          }
          /* Wayfinding rides the same tick: while the walker
             stands where no door offers itself, the compass holds
             one target — the nearest door, or, for a fresh walker,
             this room's nearest creation desk. The view compares
             snapped (whole metres, 5° arrow steps) so the chip
             re-renders on real change, never on tick jitter. */
          const guideTarget = pickGuideTarget(
            stationsInRoom(client.room.id),
            pose.x,
            pose.z,
            !openedDeskRef.current,
          );
          const nextGuide = guideTarget
            ? guideView(guideTarget, pose.x, pose.z, pose.rotY, !openedDeskRef.current)
            : null;
          if (!sameGuideView(guideRef.current, nextGuide)) {
            guideRef.current = nextGuide;
            if (!cancelled) setGuide(nextGuide);
          }
        }
        if (client.jukebox !== jukeboxAnchorRef.current.state) {
          jukeboxAnchorRef.current = { state: client.jukebox, at: Date.now() };
          if (!cancelled) {
            setJukebox(client.jukebox);
            setJukeboxDenied(null);
          }
        }
        /* The drop mirror reconciles the same way: welcome stamps
         * (a chest already standing in the room you enter, a sweep
         * while you were quietly reconnecting) land on client.drop
         * with no frame of their own — a reference change here is
         * the room speaking. Live drop frames beat the tick to it
         * through the handlers; applyDropState is the one writer
         * either way. */
        if (client.drop !== dropAnchorRef.current) {
          applyDropState(client.drop);
        }
      }, 200);

      await connectPromise;
      } catch {
        if (!cancelled) {
          if (bootPhase) setBootFailed(true);
          else setStatus("error");
        }
      }
    })();

    return () => {
      cancelled = true;
      removeWorldVisibility();
      if (peerSync) clearInterval(peerSync);
      if (screenPoll) clearInterval(screenPoll);
      if (volumeTick) clearInterval(volumeTick);
      if (lipTick) clearInterval(lipTick);
      if (stationTick) clearInterval(stationTick);
      meshRef.current?.leave();
      meshRef.current = null;
      shaperRef.current?.dispose();
      shaperRef.current = null;
      localTapRef.current?.dispose();
      localTapRef.current = null;
      micStreamRef.current?.getTracks().forEach((t) => t.stop());
      micStreamRef.current = null;
      clientRef.current?.disconnect();
      clientRef.current = null;
      sceneRef.current?.dispose();
      sceneRef.current = null;
      spawnedRef.current = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [attempt]);

  const joinVoice = async () => {
    const client = clientRef.current;
    if (!client || voiceBusy || !canJoinVoice(voiceSwitchRef.current)) return;
    if (hostMutedRef.current) {
      setVoiceNote("The host muted your voice in this hall — voice opens again when the host lifts it.");
      return;
    }
    setVoiceBusy(true);
    setVoiceNote(null);
    try {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      micStreamRef.current = stream;
      /* Character voice inserts HERE: the shaper wraps the raw mic
         and the mesh sends its output stream instead. create()
         fails open — null (or any error) means the mesh gets the
         raw stream and the hall hears your own voice, never
         silence. The lips tap below still reads the RAW stream:
         your real level, pre-shaping. */
      const shaper = await CharacterVoiceShaper.create(
        stream,
        shapingParamsFor(currentVoiceProfile(), charVoiceRef.current),
      ).catch(() => null);
      shaperRef.current = shaper;
      /* ICE servers for this session (item 100): the server's voice
         config — STUN as always, plus a TURN relay when the owner
         has one configured. The fetch fails open to the STUN-only
         default, so a config hiccup never costs working voice. */
      const token = await getAccessToken().catch(() => null);
      const iceServers = await fetchVoiceIceServers(
        (url, init) => fetch(url, init),
        token,
      );
      const mesh = new VoiceMesh({
        sendSignal: (to, data) => client.sendSignal(to, data),
        createPeerConnection: () => createBrowserPeerConnection(iceServers),
        createSink: createBrowserVoiceSink,
        onPeerConnectionStates: (states) => setVoiceConnStates(new Map(states)),
      });
      meshRef.current = mesh;
      mesh.start(shaper?.outputStream ?? stream);
      /* A fresh mesh hears with the CURRENT mode's policy — joining
         in Lobby hears the hall, joining deafened hears nobody (and
         the machine's deafen-mic mutes the mic on the join). */
      mesh.setGainPolicy(gainPolicyForMode(voiceSwitchRef.current.mode));
      localTapRef.current = createLocalLevelTap(stream);
      setMuted(false);
      client.joinVoice();
      dispatchVoice({ type: "voice-joined" });
    } catch {
      setVoiceNote("Your mic was blocked — voice needs mic permission. You can still walk the hall and use text.");
    } finally {
      setVoiceBusy(false);
    }
  };

  const leaveVoice = () => {
    teardownVoiceSession();
    dispatchVoice({ type: "voice-left" });
  };

  const toggleMute = () => {
    const next = !muted;
    setMuted(next);
    meshRef.current?.setMuted(next);
  };

  const enterVr = async () => {
    const scene = sceneRef.current;
    if (!scene) return;
    const ok = await scene.enterVr();
    if (!ok) setXrNote(t("wave9.worldPage.vrFailed"));
  };

  const sendSay = () => {
    const client = clientRef.current;
    if (!client) return;
    if (client.say(draft)) setDraft("");
  };

  /* King tray in the say box: the token joins the draft as text and
     rides the say relay unchanged — the log renders the King's art. */
  const insertSayToken = (token: string) => {
    const el = sayInputRef.current;
    const next = insertAtCursor(draft, token, el?.selectionStart ?? null, el?.selectionEnd ?? null, 300);
    setDraft(next.value);
    requestAnimationFrame(() => {
      if (el) {
        el.focus();
        el.setSelectionRange(next.caret, next.caret);
      }
    });
  };

  const overlay = worldOverlay(status);
  const isLight = siteTheme === "light";
  /* The stage, from the room's own broadcasts: one holder, one hand
     on the screen — the host outranks the holder, always. */
  const stageHolder = stageScreen?.holder ?? null;
  stageNameRef.current = stageHolder?.name ?? "";
  const iHoldStage = !!stageHolder && stageHolder.peerId === myPeerId;
  /* The drop card's claim state for THIS viewer (guest / claimed /
   * out / open) + whether my claim is still out on the chest —
   * the pure reads are lib/world/drop-spectacle's. */
  const dropView = drop ? dropClaimView(drop, isGuest, dropBook) : null;
  const dropInFlight = drop ? dropClaimInFlight(drop, dropBook) : false;
  const canDriveScreen = !stageHolder || iHoldStage || isAdmin;
  const stageVideoPlaying = stageScreen?.playback?.playing ?? false;
  const panelBtnCls = (active: boolean) =>
    `bdv-touch-target inline-flex items-center gap-2 rounded-full border px-4 py-2 text-sm font-bold transition ${
      active
        ? "border-[#d4af37] bg-[#d4af37]/15 text-[#e8c86a]"
        : isLight
          ? "border-[#7A5A12]/30 text-[#6B5B36] hover:text-[#2a1e07]"
          : "border-white/15 text-white/75 hover:text-white"
    }`;
  /* One strip at a time (stack700): the footer's three panel
   * toggles route through here — opening one retires the other
   * two and any open desk, so the frame never stacks panels the
   * way the owner's walk found them. Closing the open one stays
   * a plain toggle. */
  const toggleStripPanel = (which: "char" | "screen" | "host") => {
    if (which === "char") {
      if (!charPanelOpen) { setScreenPanelOpen(false); setHostPanelOpen(false); setPanelTarget(null); }
      setCharPanelOpen((o) => !o);
    } else if (which === "screen") {
      if (!screenPanelOpen) { setCharPanelOpen(false); setHostPanelOpen(false); setPanelTarget(null); }
      setScreenPanelOpen((o) => !o);
    } else {
      if (!hostPanelOpen) { setCharPanelOpen(false); setScreenPanelOpen(false); setPanelTarget(null); }
      setHostPanelOpen((o) => !o);
    }
  };
  /* World settings (stack900): the settings door obeys the same
   * one-strip-at-a-time law from the other side — opening it
   * retires the three strips and any open desk; and the effect
   * below retires IT the moment any of those opens, so the frame
   * never stacks the settings panel under a desk either. */
  const toggleSettingsPanel = () => {
    if (!settingsPanelOpen) { setCharPanelOpen(false); setScreenPanelOpen(false); setHostPanelOpen(false); setPanelTarget(null); }
    setSettingsPanelOpen((o) => !o);
  };
  /* The pad's road to the same toggle (stack900): the scene's
   * Start tap and the page-side menu watcher both land here.
   * While photo mode is up, the tap is photo's way OUT — the
   * settings panel never opens over a photo frame, so the
   * press retires the frame instead. Otherwise the verb gate
   * (guests keep it; the door chip already serves them) and
   * the one toggle — chip, tap and watcher all end at the
   * same function, so the one-panel law holds on every road. */
  settingsToggleRef.current = () => {
    if (photoModeRef.current) {
      togglePhotoModeRef.current();
      return;
    }
    if (!verbRoleOk("settingsToggle", myRole())) return;
    toggleSettingsPanel();
  };
  useEffect(() => {
    if (panelTarget || charPanelOpen || screenPanelOpen || hostPanelOpen || padMapOpen) setSettingsPanelOpen(false);
  }, [panelTarget, charPanelOpen, screenPanelOpen, hostPanelOpen, padMapOpen]);
  /* The voice connection truth for the footer (item 100): rolled up
     from the mesh's per-pair states — never assumed from "in voice".
     Item 66: through the memoizing summarizer, so a render where no
     pair's state changed reuses the previous summary object. Item 63:
     the headline also reads the room's live occupant count, so the
     honest "quiet" caption renders in mixed rooms too. */
  const voiceConnSummary = voiceSummarizerRef.current(voiceConnStates);
  const voiceConnHeadline = voiceConnectionHeadline(voiceConnSummary, peopleCount);
  /* The voice modes in the words the control speaks them. */
  const voiceModeLabels: Record<VoiceMode, string> = {
    off: "Off",
    proximity: "Proximity",
    lobby: "Lobby",
    deafen: "Deafen",
  };

  return (
    <div
      ref={pageRef}
      data-testid="world-page-root"
      className={`world-hud flex min-h-screen flex-col ${hudIdle ? "hud-idle" : ""} ${isLight ? "bg-[#f3ead3] text-[#2a1e07]" : "bg-black text-white"}`}
      {...(isLight ? {} : { "data-dark-lock": true })}
    >
      {/* ── Chrome ── (photo mode steps ALL of it aside — the
          header, the moment bars and the footer below; only the
          world and one small chip stay) */}
      {!photoMode && (
      <header data-hud-fade className={`relative z-20 flex flex-wrap items-center gap-3 border-b px-4 py-3 ${isLight ? "border-[#C9A84C]/50 bg-[#FBF6E9]" : "border-[#d4af37]/25 bg-[#070605]"}`}>
        <Link href="/go-live" className={`inline-flex items-center gap-1.5 text-sm transition ${isLight ? "text-[#6B5B36] hover:text-[#2a1e07]" : "text-white/50 hover:text-white"}`}>
          <ArrowLeft className="h-4 w-4" /> Go Live
        </Link>
        <h1 className="flex items-center gap-2 text-base font-black tracking-wide sm:text-lg">
          <Crown className="h-5 w-5 text-[#d4af37]" />
          The World <span className={`font-semibold ${isLight ? "text-[#6B5B36]" : "text-white/40"}`}>· {roomName}</span>
        </h1>
        {screen?.mode === "live" ? (
          <span className="inline-flex items-center gap-1.5 rounded-full border border-red-500/40 bg-red-500/10 px-3 py-1 text-xs font-bold text-red-300">
            <span className="h-2 w-2 animate-pulse rounded-full bg-red-500" />
            {screen.stage ? (
              <>LIVE — {screen.stage.name} · {screen.title}</>
            ) : (
              <>
                LIVE on the big screen: {screen.title}
                {screen.creatorName ? <span className="text-red-300/60">· {screen.creatorName}</span> : null}
              </>
            )}
          </span>
        ) : screen?.mode === "video" ? (
          <span className={`inline-flex items-center gap-1.5 rounded-full border px-3 py-1 text-xs font-semibold ${isLight ? "border-[#C9A84C]/40 bg-white/50 text-[#6B5B36]" : "border-[#d4af37]/30 bg-[#d4af37]/10 text-[#e8c86a]"}`}>
            {t("wave9.worldPage.onBigScreen", { title: screen.title })}
            {screen.stage ? <span className="opacity-70">{t("wave9.worldPage.stagePick", { name: screen.stage.name })}</span> : null}
          </span>
        ) : (
          <span className={`hidden items-center gap-1.5 rounded-full border px-3 py-1 text-xs font-semibold sm:inline-flex ${isLight ? "border-[#C9A84C]/40 bg-white/50 text-[#6B5B36]" : "border-white/10 bg-white/5 text-white/50"}`}>
            {t("wave9.worldPage.onBigScreenReel")}
          </span>
        )}
        <span className={`ml-auto inline-flex items-center gap-1.5 text-xs font-semibold ${isLight ? "text-[#6B5B36]" : "text-white/60"}`}>
          <Users className="h-4 w-4 text-[#d4af37]" />
          {status === "inside" ? t("wave9.worldPage.peopleCount", { count: peopleCount, place: inHall ? t("wave9.worldPage.inHall") : t("wave9.worldPage.inRoom", { room: roomName }) }) : "—"}
        </span>
        {status === "inside" && (
          <button
            type="button"
            onClick={toggleAnnounceMuted}
            data-testid="world-announce-toggle"
            aria-pressed={!announceMuted}
            title={announceMuted ? t("wave9.worldPage.announceMutedTitle") : t("wave9.worldPage.announceUnmutedTitle")}
            className={`bdv-touch-target inline-flex items-center gap-2 rounded-full border px-4 py-2 text-sm font-bold transition ${isLight ? "border-[#7A5A12]/30 text-[#6B5B36] hover:text-[#2a1e07]" : "border-white/15 text-white/75 hover:text-white"}`}
          >
            {announceMuted ? <BellOff className="h-4 w-4" /> : <Bell className="h-4 w-4" />}
            {announceMuted ? t("wave9.worldPage.announcementsOff") : t("wave9.worldPage.announcementsOn")}
          </button>
        )}
        {status === "inside" && (
          <div
            data-testid="world-volume-control"
            title={t("wave9.worldPage.worldVolumeTitle")}
            className={`inline-flex items-center gap-2 rounded-full border px-4 py-2 text-sm font-bold transition ${isLight ? "border-[#7A5A12]/30 text-[#6B5B36]" : "border-white/15 text-white/75"}`}
          >
            <button
              type="button"
              onClick={() => setWorldVolume(withWorldVolumeMuted(worldVolume, !worldVolume.muted))}
              data-testid="world-volume-mute"
              aria-pressed={worldVolume.muted}
              aria-label={worldVolume.muted ? t("wave9.worldPage.unmuteWorld") : t("wave9.worldPage.muteWorld")}
              title={worldVolume.muted ? t("wave9.worldPage.worldMutedTitle") : t("wave9.worldPage.muteEverySoundTitle")}
              className={`inline-flex items-center transition ${isLight ? "hover:text-[#2a1e07]" : "hover:text-white"}`}
            >
              {worldVolumeGain(worldVolume) === 0 ? <VolumeX className="h-4 w-4" /> : <Volume2 className="h-4 w-4" />}
            </button>
            <input
              type="range"
              min={0}
              max={100}
              step={1}
              value={worldVolume.level}
              onChange={(e) => setWorldVolume(withWorldVolumeLevel(worldVolume, Number(e.target.value)))}
              data-testid="world-volume-slider"
              aria-label={t("wave9.worldPage.worldVolumeLabel")}
              className="h-1 w-20 cursor-pointer accent-[#d4af37] sm:w-24"
            />
            <span className="min-w-10 text-right text-xs">
              {worldVolume.muted || worldVolume.level === 0 ? t("wave9.worldPage.volumeMuted") : `${worldVolume.level}%`}
            </span>
          </div>
        )}
        {fsSupported && (
          <button
            type="button"
            onClick={toggleFs}
            data-testid="world-fullscreen"
            aria-pressed={isFs}
            className={`bdv-touch-target inline-flex items-center gap-2 rounded-full border px-4 py-2 text-sm font-bold transition ${isLight ? "border-[#7A5A12]/30 text-[#6B5B36] hover:text-[#2a1e07]" : "border-white/15 text-white/75 hover:text-white"}`}
          >
            {isFs ? <Minimize className="h-4 w-4" /> : <Maximize className="h-4 w-4" />}
            {isFs ? t("wave9.worldPage.exitFullScreen") : t("wave9.worldPage.fullScreen")}
          </button>
        )}
        {/* The inbox bell (stack-100 #78): the member's real
            notifications rail in the chrome — unread badge, panel,
            mark-read, and in-world navigation to the group / Post
            Office a notification points at. Members only: the rail
            is requireAuth and a guest holds no inbox. */}
        {status === "inside" && !isGuest && (
          <WorldNotificationsBell
            isLight={isLight}
            onOpenStation={(stationId) => {
              const station = STATION_BY_ID.get(stationId);
              if (station) setPanelTarget({ kind: "station", station });
            }}
          />
        )}
        {/* The standing switch (owner addendum, Oct 17): the plain
            way out of the palace to the 2D website — always in the
            chrome, both themes, guests included. Distinct from the
            panels' "Open on the website ↗" footers, which peek at a
            station's page in a new tab without leaving the room. */}
        <SwitchToWebsite isLight={isLight} />
      </header>
      )}

      {/* The Objective Strip (THE-GAME §5(a)): pinned in the chrome
          across every room — your current quest, your streak's next
          milestone, and the palace's next event, each named from
          its server rail. Guests see only the palace slot plus the
          sign-in pitch: they hold no hand, so there is no objective
          and no streak to name for them. */}
      {status === "inside" && (
        <ObjectiveStrip
          isLight={isLight}
          isGuest={isGuest}
          directory={directory}
          kingMoment={kingMoment}
          tutorialLine={tutorialStripLine(tutorialStatus)}
          onTutorialClaim={
            tutorialStatus?.completed && !tutorialStatus.reward.claimed
              ? claimTutorialReward
              : undefined
          }
          tutorialClaimBusy={tutorialClaimBusy}
        />
      )}
      {/* The tutorial's guidance + claim word (Phase 6): one quiet
          line under the strip — where the current step happens, or
          what the claim said. Members on the line only. */}
      {status === "inside" && !isGuest && (tutorialGuidance(tutorialStatus) || tutorialMsg) && (
        <div
          className={`relative z-20 flex items-center gap-2 px-4 py-1 text-[11px] font-medium ${
            isLight ? "bg-[#FBF6E9] text-[#6B5B36]" : "bg-[#070605] text-white/55"
          }`}
          data-testid="world-tutorial-guidance"
        >
          <span>{tutorialMsg ?? tutorialGuidance(tutorialStatus)}</span>
          {tutorialMsg && (
            <button
              type="button"
              onClick={() => setTutorialMsg(null)}
              className="font-bold underline underline-offset-2"
            >
              Dismiss
            </button>
          )}
        </div>
      )}

      {/* The palace announcement (Ring 3, THE-GAME §5(b)): the
          palace speaking to every room at once — a drop landed
          somewhere, a show is starting, a level rose, the King is
          holding his moment, or the host heralded. It names the
          room the moment belongs to when it isn't this one, and it
          carries its own off switch (the header toggle is the
          same switch, always in reach). Muted on this device, the
          banner never rises — the room log still keeps the line. */}
      {status === "inside" && announce && !announceMuted && !photoMode && (
        <div
          className={`relative z-20 flex flex-wrap items-center gap-3 border-b px-4 py-2.5 ${
            isLight
              ? "border-[#C9A84C]/60 bg-[#f6ead0]"
              : "border-[#d4af37]/40 bg-[#171106]"
          }`}
          data-testid="world-announce-banner"
          role="status"
        >
          <Megaphone className="h-5 w-5 shrink-0 text-[#d4af37]" />
          <p className={`flex-1 text-sm font-semibold ${isLight ? "text-[#2a1e07]" : "text-white/85"}`}>
            {announceLine(announce)}
            {announce.roomName && announce.roomId !== roomId && (
              <span className="opacity-75"> — in the {announce.roomName}</span>
            )}
          </p>
          <button
            type="button"
            onClick={toggleAnnounceMuted}
            data-testid="world-announce-mute"
            aria-label={t("wave9.worldPage.muteAnnouncementsAria")}
            className={`bdv-touch-target inline-flex items-center gap-1.5 rounded-full border px-3 py-1 text-xs font-bold transition ${isLight ? "border-[#7A5A12]/30 text-[#6B5B36] hover:text-[#2a1e07]" : "border-white/15 text-white/75 hover:text-white"}`}
          >
            <BellOff className="h-3.5 w-3.5" /> {t("wave9.worldPage.muteButton")}
          </button>
          <button
            type="button"
            onClick={() => setAnnounce(null)}
            data-testid="world-announce-dismiss"
            aria-label={t("wave9.worldPage.dismissAnnouncement")}
            className={`bdv-touch-box inline-flex items-center rounded-full border p-1.5 transition ${isLight ? "border-[#7A5A12]/30 text-[#6B5B36] hover:text-[#2a1e07]" : "border-white/15 text-white/75 hover:text-white"}`}
          >
            <X className="h-3.5 w-3.5" />
          </button>
        </div>
      )}

      {/* The King's daily moment (Ring 3): while his claim window
          stands in the hall, the court card stands in the chrome —
          members standing here claim today's audience gift (one
          per member, drawn from the week's quest pool; the server
          verifies all of it), guests witness and get the honest
          sign-in line. The card is the hall's: walk out of the
          hall and it goes with the room's state. */}
      {status === "inside" && inHall && isKingMomentLive(kingMoment, Date.now()) && kingMoment && !photoMode && (
        <div
          className={`relative z-20 flex flex-wrap items-center gap-3 border-b px-4 py-2.5 ${
            isLight
              ? "border-[#C9A84C]/60 bg-[#FBF6E9]"
              : "border-[#d4af37]/40 bg-[#0d0a05]"
          }`}
          data-testid="world-king-card"
          role="status"
        >
          <Crown className="h-5 w-5 shrink-0 text-[#d4af37]" />
          <div className="min-w-0 flex-1">
            <p className={`text-sm font-black ${isLight ? "text-[#2a1e07]" : "text-white/90"}`}>
              {kingMomentHeadline(kingMoment, isGuest)}
            </p>
            <p className={`text-xs font-semibold ${isLight ? "text-[#6B5B36]" : "text-white/55"}`}>
              {kingNote ?? kingMomentLine(kingMoment, isGuest)}
            </p>
          </div>
          {!isGuest && !kingMoment.claimed && (
            <button
              type="button"
              onClick={() => {
                setKingNote(null);
                clientRef.current?.claimKingGift();
              }}
              data-testid="world-king-claim"
              className="bdv-touch-target rounded-full bg-[#d4af37] px-4 py-2 text-sm font-bold text-black transition hover:scale-105"
            >
              Claim today&rsquo;s gift
            </button>
          )}
          {!isGuest && kingMoment.claimed && (
            <span
              className={`inline-flex items-center rounded-full border px-3 py-1.5 text-xs font-bold ${isLight ? "border-[#7A5A12]/30 text-[#7A5A12]" : "border-[#d4af37]/40 text-[#e8c86a]"}`}
              data-testid="world-king-claimed"
            >
              Gift claimed
            </span>
          )}
        </div>
      )}

      {/* Drop spectacles (World Events 3.4): while a chest stands
          in THIS room, the drop card stands in the chrome — in
          whatever room the chest fell, since only the room it
          landed in can claim it (you had to BE there). Members
          claim with one tap; the room verifies member + room +
          first-come and the shared weekly pool pays. Guests
          witness and get the honest sign-in line — no claim
          affordance. The card goes with the room's state: walk
          out and it's gone. */}
      {status === "inside" && drop && dropView && !photoMode && (
        <div
          className={`relative z-20 flex flex-wrap items-center gap-3 border-b px-4 py-2.5 ${
            isLight
              ? "border-[#C9A84C]/60 bg-[#FBF6E9]"
              : "border-[#d4af37]/40 bg-[#0d0a05]"
          }`}
          data-testid="world-drop-card"
          role="status"
        >
          <Gem className="h-5 w-5 shrink-0 text-[#d4af37]" />
          <div className="min-w-0 flex-1">
            <p className={`text-sm font-black ${isLight ? "text-[#2a1e07]" : "text-white/90"}`}>
              {dropHeadline(drop)}
            </p>
            <p className={`text-xs font-semibold ${isLight ? "text-[#6B5B36]" : "text-white/55"}`}>
              {dropNote ?? dropLine(drop, dropView)}
            </p>
          </div>
          {dropView === "open" && (
            <button
              type="button"
              disabled={dropInFlight}
              onClick={() => {
                setDropNote(null);
                setDropBook((book) => dropBookClaimSent(book, drop));
                clientRef.current?.claimDrop();
              }}
              data-testid="world-drop-claim"
              className="bdv-touch-target rounded-full bg-[#d4af37] px-4 py-2 text-sm font-bold text-black transition hover:scale-105 disabled:opacity-60 disabled:hover:scale-100"
            >
              {dropInFlight
                ? t("wave9.worldPage.claiming")
                : t("wave9.worldPage.claimDrop", { amount: drop.amountVb.toLocaleString("en-US") })}
            </button>
          )}
          {dropView === "claimed" && (
            <span
              className={`inline-flex items-center rounded-full border px-3 py-1.5 text-xs font-bold ${isLight ? "border-[#7A5A12]/30 text-[#7A5A12]" : "border-[#d4af37]/40 text-[#e8c86a]"}`}
              data-testid="world-drop-claimed"
            >
              Claimed
            </span>
          )}
          {dropView === "out" && (
            <span
              className={`inline-flex items-center rounded-full border px-3 py-1.5 text-xs font-bold ${isLight ? "border-[#7A5A12]/30 text-[#7A5A12]" : "border-[#d4af37]/40 text-[#e8c86a]"}`}
              data-testid="world-drop-out"
            >
              All claimed
            </span>
          )}
        </div>
      )}

      {/* Stage tips from seats (Ring 3, item 3.3): while someone
          ELSE holds this room's stage, the tip bar stands in the
          chrome — preset Visual Bucs amounts, one tap. The room
          verifies everything (member, held stage, bounds, pace)
          and the transfer moves server-side; a landed tip is
          witnessed by the whole room. Guests get the honest line:
          tipping is members' business. Your own stage never shows
          the bar — you can't tip yourself. */}
      {status === "inside" && stageHolder && !iHoldStage && !photoMode && (
        <div
          className={`relative z-20 flex flex-wrap items-center gap-2 border-b px-4 py-2 ${
            isLight
              ? "border-[#C9A84C]/50 bg-[#FBF6E9]"
              : "border-[#d4af37]/25 bg-[#070605]"
          }`}
          data-testid="world-stage-tip-bar"
        >
          <span className={`inline-flex items-center gap-2 text-sm font-black ${isLight ? "text-[#2a1e07]" : "text-white/90"}`}>
            <Coins className="h-4 w-4 text-[#d4af37]" />
            Tip {stageHolder.name}
          </span>
          {isGuest ? (
            <span className={`text-xs font-semibold ${isLight ? "text-[#6B5B36]" : "text-white/55"}`}>
              Members tip the stage in Visual Bucs — sign in to tip the show.
            </span>
          ) : (
            <>
              {STAGE_TIP_PRESETS.map((amount) => (
                <button
                  key={amount}
                  type="button"
                  onClick={() => {
                    setTipNote(null);
                    clientRef.current?.tipStage(amount);
                  }}
                  data-testid={`world-stage-tip-${amount}`}
                  className={`bdv-touch-target rounded-full border px-3 py-1.5 text-xs font-bold transition hover:scale-105 ${isLight ? "border-[#7A5A12]/30 text-[#7A5A12] hover:bg-[#d4af37]/15" : "border-[#d4af37]/40 text-[#e8c86a] hover:bg-[#d4af37]/10"}`}
                >
                  {amount.toLocaleString("en-US")} VB
                </button>
              ))}
              {tipNote && (
                <span className={`text-xs font-semibold ${isLight ? "text-[#92600a]" : "text-amber-300"}`} data-testid="world-stage-tip-note">
                  {tipNote}
                </span>
              )}
              {/* Stage shoutouts (Ring 3, item 3.3 remainder): the
                  same bar, beside the tip presets — the performer's
                  own price on the button (their shoutout_settings
                  price, read when they took the stage), an inline
                  composer for the message, and the purchase settling
                  server-side on the site shoutout rail. The segment
                  stands only when THIS performer takes shoutouts; a
                  failed offer read shows its own line with a retry —
                  never dressed up as "not offered". */}
              {shoutoutOffer?.kind === "offered" && (
                <button
                  type="button"
                  aria-expanded={shoutoutOpen}
                  onClick={() => {
                    setShoutoutNote(null);
                    setShoutoutOpen((open) => !open);
                  }}
                  data-testid="world-stage-shoutout-button"
                  className={`bdv-touch-target inline-flex items-center gap-1.5 rounded-full border px-3 py-1.5 text-xs font-bold transition hover:scale-105 ${isLight ? "border-[#7A5A12]/30 text-[#7A5A12] hover:bg-[#d4af37]/15" : "border-[#d4af37]/40 text-[#e8c86a] hover:bg-[#d4af37]/10"}`}
                >
                  <Megaphone className="h-3.5 w-3.5" />
                  {shoutoutOffer.priceVb > 0
                    ? t("worldStageShoutout.priceButton", {
                        amount: shoutoutOffer.priceVb.toLocaleString("en-US"),
                      })
                    : t("worldStageShoutout.freeButton")}
                </button>
              )}
              {shoutoutOffer?.kind === "failed" && (
                <>
                  <span className={`text-xs font-semibold ${isLight ? "text-[#92600a]" : "text-amber-300"}`}>
                    {t("worldStageShoutout.offerLoadFailed")}
                  </span>
                  <button
                    type="button"
                    onClick={() => void loadShoutoutOffer()}
                    data-testid="world-stage-shoutout-retry"
                    className={`bdv-touch-target rounded-full border px-3 py-1.5 text-xs font-bold transition hover:scale-105 ${isLight ? "border-[#7A5A12]/30 text-[#7A5A12] hover:bg-[#d4af37]/15" : "border-[#d4af37]/40 text-[#e8c86a] hover:bg-[#d4af37]/10"}`}
                  >
                    {t("worldStageShoutout.tryAgain")}
                  </button>
                </>
              )}
              {shoutoutOffer?.kind === "offered" && shoutoutOpen && (
                <>
                  <input
                    value={shoutoutDraft}
                    onChange={(e) => setShoutoutDraft(e.target.value)}
                    maxLength={STAGE_SHOUTOUT_MESSAGE_MAX}
                    aria-label={t("worldStageShoutout.composerPlaceholder", {
                      name: stageHolder.name,
                    })}
                    placeholder={t("worldStageShoutout.composerPlaceholder", {
                      name: stageHolder.name,
                    })}
                    data-testid="world-stage-shoutout-input"
                    className={`bdv-touch-target min-w-44 flex-1 rounded-full border px-3 py-1.5 text-xs font-semibold outline-none ${isLight ? "border-[#7A5A12]/30 bg-white/70 text-[#2a1e07] placeholder:text-[#6B5B36]" : "border-[#d4af37]/40 bg-black/40 text-white placeholder:text-white/40"}`}
                  />
                  <button
                    type="button"
                    onClick={() => {
                      if (stageShoutoutMessageProblem(shoutoutDraft)) {
                        setShoutoutNote(t("worldStageShoutout.deniedMessage"));
                        return;
                      }
                      setShoutoutNote(null);
                      clientRef.current?.shoutOutStage(shoutoutDraft);
                      setShoutoutDraft("");
                      setShoutoutOpen(false);
                    }}
                    data-testid="world-stage-shoutout-send"
                    className={`bdv-touch-target rounded-full border px-3 py-1.5 text-xs font-bold transition hover:scale-105 ${isLight ? "border-[#7A5A12]/30 text-[#7A5A12] hover:bg-[#d4af37]/15" : "border-[#d4af37]/40 text-[#e8c86a] hover:bg-[#d4af37]/10"}`}
                  >
                    {t("worldStageShoutout.send")}
                  </button>
                </>
              )}
              {shoutoutNote && (
                <span className={`text-xs font-semibold ${isLight ? "text-[#92600a]" : "text-amber-300"}`} data-testid="world-stage-shoutout-note">
                  {shoutoutNote}
                </span>
              )}
            </>
          )}
        </div>
      )}

      {/* Walk in as — members pick a Creative Vault character (or the
          house avatar) as who they stand in the hall as. Guests and
          signed-out visitors never see the row. At the DOOR only
          (stack700): once inside, this same picker lives in the
          in-hall character panel — rendering it above the room too
          put a whole second menu in the frame for the entire walk
          (the owner's "way too many menus", 2026-10-29). Nothing is
          lost: Change character in the footer opens the identical
          picker, same handlers, from inside. */}
      {user && status !== "inside" ? (
        <WalkInAsPicker
          characters={vaultChars}
          loadFailed={vaultLoadFailed}
          selectedId={walkInAs}
          onSelect={setWalkInAs}
          isLight={isLight}
          onRename={handleRenameVaultCharacter}
          onRemove={handleRemoveVaultCharacter}
          onCreate={handleCreateVaultCharacter}
          onLoadAppearance={handleLoadVaultAppearance}
          onSaveAppearance={handleSaveVaultAppearance}
        />
      ) : null}

      {/* The palace directory — every room, who's inside it, and a
          LIVE mark when a show holds the hall's stage. The front-
          door signal: your people are here, in a room with a name. */}
      {directory.length > 0 && (
        <div
          className={`relative z-20 flex flex-wrap items-center gap-1.5 border-b px-4 py-2 ${isLight ? "border-[#C9A84C]/50 bg-[#FBF6E9]" : "border-[#d4af37]/25 bg-[#070605]"}`}
          data-testid="world-directory"
        >
          <span className={`mr-1 text-[11px] font-black uppercase tracking-[0.14em] ${isLight ? "text-[#7A5A12]" : "text-[#e8c86a]"}`}>
            The Palace
          </span>
          {directory.map((r) => {
            const here = status === "inside" && r.id === roomId;
            return (
              <button
                key={r.id}
                type="button"
                data-testid="world-directory-room"
                aria-current={here ? "true" : undefined}
                aria-label={t("wave9.worldPage.directoryRoomAria", { name: r.name, presence: presenceCountText(r.count, r.guestConnections), live: r.live ? t("wave9.worldPage.liveNowSuffix") : "", locked: r.locked ? t("wave9.worldPage.doorLockedSuffix") : "", here: here ? t("wave9.worldPage.youreHereSuffix") : "" })}
                onClick={() => goToDirectoryRoom(r)}
                className={`bdv-touch-target inline-flex max-w-full cursor-pointer items-center gap-1.5 rounded-full border px-3 py-1 text-xs font-semibold focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#d4af37] ${
                  isLight ? "focus-visible:ring-offset-[#FBF6E9]" : "focus-visible:ring-offset-[#070605]"
                } ${
                  here
                    ? "border-[#d4af37] bg-[#d4af37]/15 text-[#e8c86a]"
                    : isLight
                      ? "border-[#C9A84C]/40 bg-white/50 text-[#6B5B36]"
                      : "border-white/10 bg-white/5 text-white/55"
                }`}
              >
                {r.live && (
                  <span className="inline-flex items-center gap-1 font-black text-red-400">
                    <span className="h-1.5 w-1.5 animate-pulse rounded-full bg-red-500" /> {t("wave9.worldPage.liveBadge")}
                  </span>
                )}
                {r.locked && (
                  <span
                    className={`inline-flex items-center gap-1 font-black uppercase tracking-wide ${isLight ? "text-[#7A5A12]" : "text-[#e8c86a]"}`}
                    data-testid="world-directory-room-locked"
                  >
                    {t("wave9.worldPage.lockedBadge")}
                  </span>
                )}
                <span className={here ? "font-black" : ""}>
                  {r.name} · {r.count}
                </span>
                {here ? (
                  <span className="opacity-80">{t("wave9.worldPage.youreHere")}</span>
                ) : r.members.length > 0 ? (
                  <span className="max-w-[220px] truncate opacity-75">
                    · {r.members.slice(0, 3).join(", ")}
                    {r.count > 3 ? ` +${r.count - 3}` : ""}
                  </span>
                ) : null}
              </button>
            );
          })}
        </div>
      )}

      {/* The party summons (2.23): a /world?party=CODE landing. The
          table named here is the SERVER's room snapshot, not the
          link's claim — a closed table says so, a FULL table reads
          full and offers the Game Rooms instead of a seat that
          isn't there (partyTableSeatState, the profile block's
          precedent), a guest gets the members-only pitch, and
          nobody is auto-seated: the walk and the seat are the
          walker's own taps. */}
      {partyInviteCode && status === "inside" && !inviteDismissed && (
        <div
          className={`relative z-20 flex flex-wrap items-center gap-3 border-b px-4 py-2.5 ${
            isLight
              ? "border-[#C9A84C]/60 bg-[#f6ead0]"
              : "border-[#d4af37]/40 bg-[#171106]"
          }`}
          data-testid="world-party-summons-banner"
        >
          <PartyPopper className="h-5 w-5 shrink-0 text-[#d4af37]" />
          {isGuest ? (
            <>
              <p className={`flex-1 text-sm font-semibold ${isLight ? "text-[#2a1e07]" : "text-white/85"}`}>
                A friend summoned you to their party table — but the tables are
                members-only. Sign in, then open this same link and your seat will be
                waiting.
              </p>
              <Link
                href={`/login?next=${encodeURIComponent(`/world?party=${partyInviteCode}`)}`}
                className="bdv-touch-target inline-flex items-center gap-2 rounded-full bg-[#d4af37] px-4 py-1.5 text-sm font-bold text-black transition hover:scale-105"
              >
                Sign in to join the table
              </Link>
            </>
          ) : !inviteResolved ? (
            <p className={`flex-1 text-sm font-semibold ${isLight ? "text-[#2a1e07]" : "text-white/85"}`}>
              You&rsquo;ve been summoned to a party table — checking that it&rsquo;s
              still open…
            </p>
          ) : inviteRoom && partyTableSeatState(inviteRoom) === "full" ? (
            <>
              <p className={`flex-1 text-sm font-semibold ${isLight ? "text-[#2a1e07]" : "text-white/85"}`}>
                {partySummonsHeadline(inviteRoom)} — {inviteRoom.players}/
                {PARTY_GAME_META[inviteRoom.game].seats} seated, and every seat is
                taken. The Game Rooms are open if you want a table of your own.
              </p>
              <button
                type="button"
                data-testid="world-party-summons-go"
                onClick={goToInvitedTable}
                className="bdv-touch-target inline-flex items-center gap-2 rounded-full bg-[#d4af37] px-4 py-1.5 text-sm font-bold text-black transition hover:scale-105"
              >
                Go to the Game Rooms
              </button>
            </>
          ) : inviteRoom ? (
            <>
              <p className={`flex-1 text-sm font-semibold ${isLight ? "text-[#2a1e07]" : "text-white/85"}`}>
                {partySummonsHeadline(inviteRoom)} — {t("wave9.worldPage.summonsSeated", { players: inviteRoom.players, seats: PARTY_GAME_META[inviteRoom.game].seats })}
                {inviteRoom.profileSlug
                  ? t("wave9.worldPage.summonsPlayingAt", { slug: inviteRoom.profileSlug })
                  : inviteRoom.streamId
                    ? t("wave9.worldPage.summonsOnStream")
                    : ""}
                {t("wave9.worldPage.summonsJoin")}
              </p>
              <button
                type="button"
                data-testid="world-party-summons-go"
                onClick={goToInvitedTable}
                className="bdv-touch-target inline-flex items-center gap-2 rounded-full bg-[#d4af37] px-4 py-1.5 text-sm font-bold text-black transition hover:scale-105"
              >
                Take me to the table
              </button>
            </>
          ) : (
            <>
              <p className={`flex-1 text-sm font-semibold ${isLight ? "text-[#2a1e07]" : "text-white/85"}`}>
                That party table has closed — but the Game Rooms are open, and the
                Marble Table keeps the code filled in if it reopens.
              </p>
              <button
                type="button"
                data-testid="world-party-summons-go"
                onClick={goToInvitedTable}
                className="bdv-touch-target inline-flex items-center gap-2 rounded-full bg-[#d4af37] px-4 py-1.5 text-sm font-bold text-black transition hover:scale-105"
              >
                Go to the Game Rooms
              </button>
            </>
          )}
          <button
            type="button"
            aria-label={t("wave9.worldPage.dismissSummons")}
            onClick={() => setInviteDismissed(true)}
            className={`bdv-touch-target rounded-full border px-2 py-1 text-xs font-bold ${
              isLight
                ? "border-[#7A5A12]/30 text-[#6B5B36]"
                : "border-white/15 text-white/70"
            }`}
          >
            Not now
          </button>
        </div>
      )}

      {/* The Creator Rooms note (3.5): a deep entry or an arch pick
          named a room that isn't open — said plainly, once, with
          the way to a room that is. */}
      {creatorNote && status === "inside" && (
        <div
          className={`relative z-20 flex flex-wrap items-center gap-3 border-b px-4 py-2.5 ${
            isLight
              ? "border-[#C9A84C]/60 bg-[#f6ead0]"
              : "border-[#d4af37]/40 bg-[#171106]"
          }`}
          data-testid="world-creator-note"
        >
          <DoorOpen className="h-5 w-5 shrink-0 text-[#d4af37]" />
          <p className={`flex-1 text-sm font-semibold ${isLight ? "text-[#2a1e07]" : "text-white/85"}`}>
            {creatorNote}
          </p>
          <button
            type="button"
            onClick={() => setCreatorNote(null)}
            className={`bdv-touch-target rounded-full border px-2 py-1 text-xs font-bold ${
              isLight
                ? "border-[#7A5A12]/30 text-[#6B5B36]"
                : "border-white/15 text-white/70"
            }`}
          >
            Got it
          </button>
        </div>
      )}

      {/* ── The room ── */}
      <div ref={roomRef} className={`relative flex-1 ${isLight ? "bg-[#e9dcbc]" : "bg-black"}`} style={{ minHeight: "62vh" }}>
        <canvas ref={canvasRef} className="absolute inset-0 block h-full w-full touch-none" data-testid="world-canvas" />

        {overlay === "connecting" && !bootFailed && (
          <div className={`absolute inset-0 z-10 flex flex-col items-center justify-center gap-3 text-center ${isLight ? "bg-[#f7ecd2]/85" : "bg-black/70"}`}>
            <Loader2 className="h-8 w-8 animate-spin text-[#d4af37]" />
            <p className={`text-sm font-semibold ${isLight ? "text-[#2a1e07]" : "text-white/80"}`}>{t("wave9.worldPage.enteringPlaza")}</p>
          </div>
        )}
        {reconnecting && overlay === null && (
          <div className="pointer-events-none absolute left-1/2 top-3 z-10 -translate-x-1/2">
            <p className={`inline-flex items-center gap-2 rounded-full border px-4 py-1.5 text-xs font-bold shadow-lg ${isLight ? "border-[#C9A84C]/60 bg-[#FCF7EA]/95 text-[#6B5B36]" : "border-[#d4af37]/40 bg-black/85 text-[#e8c86a]"}`}>
              <Loader2 className="h-3.5 w-3.5 animate-spin" />
              {t("wave9.worldPage.reconnecting")}
            </p>
          </div>
        )}
        {/* A platform exit (Esc, a file chooser, an OS gesture)
            dropped the fullscreen the walker had chosen: the way
            back is one tap — and the recovery is also armed, so the
            next in-world click re-enters on its own (see the
            pointerdown effect by the fullscreen state). */}
        {fsArmed && !reconnecting && overlay === null && (
          <div className="absolute left-1/2 top-3 z-10 -translate-x-1/2">
            <button
              type="button"
              data-testid="world-fs-reenter"
              onClick={toggleFs}
              className={`bdv-touch-target inline-flex items-center gap-2 rounded-full border px-4 py-1.5 text-xs font-bold shadow-lg transition hover:scale-105 ${isLight ? "border-[#C9A84C]/60 bg-[#FCF7EA]/95 text-[#6B5B36]" : "border-[#d4af37]/40 bg-black/85 text-[#e8c86a]"}`}
            >
              <Maximize className="h-3.5 w-3.5" />
              {padProfile.family !== "generic"
                ? t("wave9.worldPage.fullScreenDroppedPad", { pad: padProfile.displayName })
                : t("wave9.worldPage.fullScreenDroppedGeneric")}
            </button>
          </div>
        )}
        {/* Wayfinding — the quiet compass (lib/world/wayfinding):
            while no door is in reach and no panel is open, one
            small chip points at the door worth walking to — for a
            fresh walker the room's creation desk, plus, in a room
            with no creation desk, a line naming where the making
            happens. It steps aside the moment a real prompt, a
            courtesy, a panel or photo mode takes the stage, and it
            sits below the top-3 line the reconnect pill and the
            stage plate share. */}
        {status === "inside" && guide && !nearStation && !nearCourtesy && !panelTarget && !photoMode && !reconnecting && overlay === null && (
          <div className="pointer-events-none absolute left-1/2 top-14 z-10 -translate-x-1/2 text-center" data-testid="world-guide" data-hud-fade>
            <p
              className={`inline-flex items-center gap-2 rounded-full border px-3.5 py-1.5 text-xs font-bold shadow-lg backdrop-blur-sm ${
                isLight
                  ? "border-[#C9A84C]/60 bg-[#FCF7EA]/90 text-[#6B5B36]"
                  : "border-[#d4af37]/40 bg-black/75 text-[#e8c86a]"
              }`}
            >
              <Navigation2
                className="h-3.5 w-3.5 shrink-0 transition-transform duration-200"
                style={{ transform: `rotate(${guide.arrowDeg}deg)` }}
                aria-hidden="true"
              />
              {guide.mode === "create" ? `Make something — ${guide.name}` : guide.name}
              <span className={isLight ? "text-[#6B5B36]/70" : "text-white/50"}>{guide.metres} m</span>
            </p>
            {guide.mode === "first-steps" && (
              <p className={`mt-1.5 text-[11px] font-semibold ${isLight ? "text-[#6B5B36]" : "text-white/55"}`}>
                New here? Songs, videos and covers are made at the Create Wing desks.
              </p>
            )}
          </div>
        )}
        {bootFailed && (
          <div className={`absolute inset-0 z-10 flex items-center justify-center px-4 ${isLight ? "bg-[#f7ecd2]/85" : "bg-black/80"}`}>
            <div className={`max-w-sm rounded-2xl border p-6 text-center ${isLight ? "border-[#C9A84C]/60 bg-gradient-to-b from-[#FCF7EA] to-[#F4E7C3]" : "border-[#d4af37]/40 bg-[#0a0908]"}`}>
              <AlertTriangle className="mx-auto h-8 w-8 text-[#d4af37]" />
              <h2 className="mt-3 text-lg font-black">{t("wave9.worldPage.hallCantStart")}</h2>
              <p className={`mt-1 text-sm ${isLight ? "text-[#6B5B36]" : "text-white/55"}`}>{t("wave9.worldPage.hallCantStartBody")}</p>
              <button type="button" onClick={() => setAttempt((n) => n + 1)} className="bdv-touch-target mt-4 inline-flex items-center gap-2 rounded-full bg-[#d4af37] px-5 py-2 text-sm font-bold text-black transition hover:scale-105">
                <RotateCcw className="h-4 w-4" /> {t("wave9.worldPage.tryAgain")}
              </button>
            </div>
          </div>
        )}
        {overlay === "room-full" && (
          <div className={`absolute inset-0 z-10 flex items-center justify-center px-4 ${isLight ? "bg-[#f7ecd2]/85" : "bg-black/80"}`}>
            <div className={`max-w-sm rounded-2xl border p-6 text-center ${isLight ? "border-[#C9A84C]/60 bg-gradient-to-b from-[#FCF7EA] to-[#F4E7C3]" : "border-[#d4af37]/40 bg-[#0a0908]"}`}>
              <Users className="mx-auto h-8 w-8 text-[#d4af37]" />
              <h2 className="mt-3 text-lg font-black">{t("wave9.worldPage.palaceFull")}</h2>
              <p className={`mt-1 text-sm ${isLight ? "text-[#6B5B36]" : "text-white/55"}`}>
                {t("wave9.worldPage.palaceFullBody")}
              </p>
              <div className="mt-4 flex justify-center gap-2">
                <button type="button" onClick={() => setAttempt((n) => n + 1)} className="bdv-touch-target inline-flex items-center gap-2 rounded-full bg-[#d4af37] px-5 py-2 text-sm font-bold text-black transition hover:scale-105">
                  <RotateCcw className="h-4 w-4" /> {t("wave9.worldPage.tryAgain")}
                </button>
                <Link href="/go-live" className={`bdv-touch-target rounded-full border px-5 py-2 text-sm font-bold transition ${isLight ? "border-[#7A5A12]/30 text-[#7A5A12] hover:text-[#2a1e07]" : "border-white/15 text-white/80 hover:text-white"}`}>
                  {t("wave9.worldPage.backToGoLive")}
                </Link>
              </div>
            </div>
          </div>
        )}
        {overlay === "error" && (
          <div className={`absolute inset-0 z-10 flex items-center justify-center px-4 ${isLight ? "bg-[#f7ecd2]/85" : "bg-black/80"}`}>
            <div className={`max-w-sm rounded-2xl border p-6 text-center ${isLight ? "border-[#C9A84C]/60 bg-gradient-to-b from-[#FCF7EA] to-[#F4E7C3]" : "border-[#d4af37]/40 bg-[#0a0908]"}`}>
              <AlertTriangle className="mx-auto h-8 w-8 text-[#d4af37]" />
              <h2 className="mt-3 text-lg font-black">{t("wave9.worldPage.hallWouldntOpen")}</h2>
              <p className={`mt-1 text-sm ${isLight ? "text-[#6B5B36]" : "text-white/55"}`}>{t("wave9.worldPage.hallWouldntOpenBody")}</p>
              <button type="button" onClick={() => setAttempt((n) => n + 1)} className="bdv-touch-target mt-4 inline-flex items-center gap-2 rounded-full bg-[#d4af37] px-5 py-2 text-sm font-bold text-black transition hover:scale-105">
                <RotateCcw className="h-4 w-4" /> {t("wave9.worldPage.reenterHall")}
              </button>
            </div>
          </div>
        )}

        {overlay === "removed" && (
          <div className={`absolute inset-0 z-10 flex items-center justify-center px-4 ${isLight ? "bg-[#f7ecd2]/85" : "bg-black/80"}`}>
            <div className={`max-w-sm rounded-2xl border p-6 text-center ${isLight ? "border-[#C9A84C]/60 bg-gradient-to-b from-[#FCF7EA] to-[#F4E7C3]" : "border-[#d4af37]/40 bg-[#0a0908]"}`}>
              <Shield className="mx-auto h-8 w-8 text-[#d4af37]" />
              <h2 className="mt-3 text-lg font-black">{t("wave9.worldPage.removedFromHall")}</h2>
              <p className={`mt-1 text-sm ${isLight ? "text-[#6B5B36]" : "text-white/55"}`}>
                {t("wave9.worldPage.removedBody")}
              </p>
              <Link href="/go-live" className="bdv-touch-target mt-4 inline-flex items-center gap-2 rounded-full bg-[#d4af37] px-5 py-2 text-sm font-bold text-black transition hover:scale-105">
                {t("wave9.worldPage.backToGoLive")}
              </Link>
            </div>
          </div>
        )}

        {overlay === "replaced" && (
          <div className={`absolute inset-0 z-10 flex items-center justify-center px-4 ${isLight ? "bg-[#f7ecd2]/85" : "bg-black/80"}`}>
            <div className={`max-w-sm rounded-2xl border p-6 text-center ${isLight ? "border-[#C9A84C]/60 bg-gradient-to-b from-[#FCF7EA] to-[#F4E7C3]" : "border-[#d4af37]/40 bg-[#0a0908]"}`}>
              <Users className="mx-auto h-8 w-8 text-[#d4af37]" />
              <h2 className="mt-3 text-lg font-black">{t("wave9.worldPage.inAnotherTab")}</h2>
              <p className={`mt-1 text-sm ${isLight ? "text-[#6B5B36]" : "text-white/55"}`}>
                {t("wave9.worldPage.replacedBody")}
              </p>
              <button type="button" onClick={() => setAttempt((n) => n + 1)} className="bdv-touch-target mt-4 inline-flex items-center gap-2 rounded-full bg-[#d4af37] px-5 py-2 text-sm font-bold text-black transition hover:scale-105">
                <RotateCcw className="h-4 w-4" /> {t("wave9.worldPage.reenterHere")}
              </button>
            </div>
          </div>
        )}

        {overlay === "locked-out" && (
          <div className={`absolute inset-0 z-10 flex items-center justify-center px-4 ${isLight ? "bg-[#f7ecd2]/85" : "bg-black/80"}`} data-testid="world-locked-out-card">
            <div className={`max-w-sm rounded-2xl border p-6 text-center ${isLight ? "border-[#C9A84C]/60 bg-gradient-to-b from-[#FCF7EA] to-[#F4E7C3]" : "border-[#d4af37]/40 bg-[#0a0908]"}`}>
              <Lock className="mx-auto h-8 w-8 text-[#d4af37]" />
              <h2 className="mt-3 text-lg font-black">{t("world.lockedOutTitle")}</h2>
              <p className={`mt-1 text-sm ${isLight ? "text-[#6B5B36]" : "text-white/55"}`}>
                {t("world.lockedOutBody")}
              </p>
              {lockRefusal?.kind === "person" && lockRefusal.untilMs != null && (
                <p className={`mt-2 text-sm font-bold ${isLight ? "text-[#7A5A12]" : "text-[#e8c86a]"}`}>
                  {t("world.lockedOutRemaining", {
                    duration: formatLockDuration(lockRefusal.untilMs - Date.now(), i18n.language),
                  })}
                </p>
              )}
              <div className="mt-4 flex justify-center gap-2">
                <button type="button" onClick={() => setAttempt((n) => n + 1)} className="bdv-touch-target inline-flex items-center gap-2 rounded-full bg-[#d4af37] px-5 py-2 text-sm font-bold text-black transition hover:scale-105">
                  <RotateCcw className="h-4 w-4" /> {t("world.lockedTryAgain")}
                </button>
                <Link href="/go-live" className={`bdv-touch-target rounded-full border px-5 py-2 text-sm font-bold transition ${isLight ? "border-[#7A5A12]/30 text-[#7A5A12] hover:text-[#2a1e07]" : "border-white/15 text-white/80 hover:text-white"}`}>
                  {t("world.lockedGoLive")}
                </Link>
              </div>
            </div>
          </div>
        )}

        {overlay === "door-locked" && (
          <div className={`absolute inset-0 z-10 flex items-center justify-center px-4 ${isLight ? "bg-[#f7ecd2]/85" : "bg-black/80"}`} data-testid="world-door-locked-card">
            <div className={`max-w-sm rounded-2xl border p-6 text-center ${isLight ? "border-[#C9A84C]/60 bg-gradient-to-b from-[#FCF7EA] to-[#F4E7C3]" : "border-[#d4af37]/40 bg-[#0a0908]"}`}>
              <DoorClosed className="mx-auto h-8 w-8 text-[#d4af37]" />
              <h2 className="mt-3 text-lg font-black">{t("world.doorLockedTitle")}</h2>
              <p className={`mt-1 text-sm ${isLight ? "text-[#6B5B36]" : "text-white/55"}`}>
                {t("world.doorLockedBody")}
              </p>
              <div className="mt-4 flex justify-center gap-2">
                <button type="button" onClick={() => setAttempt((n) => n + 1)} className="bdv-touch-target inline-flex items-center gap-2 rounded-full bg-[#d4af37] px-5 py-2 text-sm font-bold text-black transition hover:scale-105">
                  <RotateCcw className="h-4 w-4" /> {t("world.lockedTryAgain")}
                </button>
                <Link href="/go-live" className={`bdv-touch-target rounded-full border px-5 py-2 text-sm font-bold transition ${isLight ? "border-[#7A5A12]/30 text-[#7A5A12] hover:text-[#2a1e07]" : "border-white/15 text-white/80 hover:text-white"}`}>
                  {t("world.lockedGoLive")}
                </Link>
              </div>
            </div>
          </div>
        )}

        {/* Say log */}
        {status === "inside" && sayLog.length > 0 && (
          <div className="pointer-events-none absolute bottom-24 left-3 z-10 max-w-xs space-y-1 sm:bottom-20">
            {sayLog.map((ev, i) => (
              <p key={`${ev.peerId}-${i}`} className="rounded-lg bg-black/55 px-2.5 py-1 text-xs text-white/85 backdrop-blur-sm">
                <span className="font-bold text-[#e8c86a]">{ev.displayName}</span>{" "}
                <span className="text-white/70">
                  <KingTokenText body={ev.body} />
                </span>
              </p>
            ))}
          </div>
        )}

        {/* The stage plate, over the room by the big screen: who is
            on stage, in words, the moment a show is on. The stage
            is the hall's — the plate shows only there. */}
        {status === "inside" && inHall && stageScreen?.holder && (
          <div className="pointer-events-none absolute left-1/2 top-3 z-10 -translate-x-1/2" data-testid="world-stage-plate">
            {stageScreen.mode === "live" ? (
              <span className="inline-flex items-center gap-2 rounded-full border border-red-500/50 bg-black/70 px-4 py-1.5 text-sm font-black tracking-wide text-red-300 backdrop-blur-sm">
                <span className="h-2 w-2 animate-pulse rounded-full bg-red-500" />
                {t("wave9.worldPage.liveHolder", { holder: stageScreen.holder.name })}
              </span>
            ) : (
              <span className="inline-flex items-center gap-2 rounded-full border border-[#d4af37]/50 bg-black/70 px-4 py-1.5 text-sm font-bold text-[#e8c86a] backdrop-blur-sm">
                {stageScreen.mode === "video"
                  ? t("wave9.worldPage.nowShowing", { title: stageScreen.title ?? t("wave9.worldPage.watchParty"), holder: stageScreen.holder.name })
                  : t("wave9.worldPage.onStage", { holder: stageScreen.holder.name })}
              </span>
            )}
          </div>
        )}

        {/* The witnessed-moment banner (§5(a)): a win just landed
            in this room — a quest completed, a level rose — stated
            once, in the palace's voice, then gone. Wins are public;
            the line carries no balance and no progress detail. */}
        {status === "inside" && momentLine && !photoMode && (
          <div
            className="pointer-events-none absolute left-1/2 top-16 z-10 -translate-x-1/2"
            data-testid="world-moment-banner"
            role="status"
          >
            <span className={`inline-flex items-center gap-2 rounded-full border px-4 py-1.5 text-sm font-black tracking-wide backdrop-blur-sm ${isLight ? "border-[#C9A84C]/70 bg-[#FCF7EA]/90 text-[#7A5A12]" : "border-[#d4af37]/60 bg-black/75 text-[#e8c86a]"}`}>
              {momentLine}
            </span>
          </div>
        )}

        {/* Controls hint — keyboard words for keyboard walkers.
            A connected controller swaps the footer line to the
            pad's own words; painting the WASD pill over the scene
            too was frame clutter for exactly the walker who
            cannot use it (stack700). */}
        {status === "inside" && !photoMode && !padConnected && (
          <p data-hud-fade className="pointer-events-none absolute right-3 top-3 z-10 hidden rounded-full bg-black/50 px-3 py-1 text-[11px] text-white/55 backdrop-blur-sm md:block">
            WASD to walk · drag or click to look · Shift to hurry · E opens what&rsquo;s in reach
          </p>
        )}

        {/* The nothing-in-reach note: an interact press with no
            target used to be a silent no-op. Rendered where the
            prompts live; hides itself the moment a real prompt
            exists, and the resolver retires it after 4 s. */}
        {status === "inside" && interactNote && !nearStation && !nearCourtesy && !panelTarget && !photoMode && (
          <div
            className="absolute bottom-24 left-1/2 z-10 w-[min(92vw,440px)] -translate-x-1/2 sm:bottom-20"
            data-testid="world-interact-note"
          >
            <div
              className={`rounded-2xl border px-4 py-3 text-center text-sm shadow-xl backdrop-blur-sm ${
                isLight ? "border-[#C9A84C]/70 bg-[#FCF7EA]/95 text-[#5b4a1e]" : "border-[#d4af37]/50 bg-black/80 text-[#e8c86a]"
              }`}
            >
              {interactNote}
            </div>
          </div>
        )}

        {/* The walk-up prompt: the door you're standing at. The gold
            marker in the scene and this prompt read the same
            registry, so they can never disagree about where a door
            stands. E (or a controller's LB) opens it too; the
            panel's own close is the way
            back to the room. */}
        {status === "inside" && nearStation && !panelTarget && !photoMode && !courtesyWins && (
          <div
            className="absolute bottom-24 left-1/2 z-10 w-[min(92vw,440px)] -translate-x-1/2 sm:bottom-20"
            data-testid="world-station-prompt"
          >
            <div
              className={`flex items-center gap-3 rounded-2xl border px-4 py-3 shadow-xl backdrop-blur-sm ${
                isLight ? "border-[#C9A84C]/70 bg-[#FCF7EA]/95" : "border-[#d4af37]/50 bg-black/80"
              }`}
            >
              <DoorOpen className="h-5 w-5 shrink-0 text-[#d4af37]" />
              <div className="min-w-0 flex-1">
                <p className={`truncate text-sm font-black ${isLight ? "text-[#2a1e07]" : "text-white"}`}>
                  {nearStation.name}
                </p>
                <p className={`truncate text-xs ${isLight ? "text-[#6B5B36]" : "text-white/55"}`}>
                  {nearStation.tagline}
                </p>
              </div>
              <button
                type="button"
                data-testid="world-station-open"
                onClick={() => setPanelTarget({ kind: "station", station: nearStation })}
                className="bdv-touch-target shrink-0 rounded-full bg-[#d4af37] px-4 py-2 text-sm font-bold text-black transition hover:scale-105"
              >
                Open
              </button>
              <kbd
                className={`hidden shrink-0 rounded-md border px-1.5 py-0.5 text-[10px] font-black md:block ${
                  isLight ? "border-[#7A5A12]/40 text-[#7A5A12]" : "border-white/25 text-white/60"
                }`}
              >
                E
              </kbd>
              {padConnected && (
                <kbd
                  className={`hidden shrink-0 rounded-md border px-1.5 py-0.5 text-[10px] font-black md:block ${
                    isLight ? "border-[#7A5A12]/40 text-[#7A5A12]" : "border-white/25 text-white/60"
                  }`}
                >
                  {padWord(padProfile, "leftBumper")}
                </kbd>
              )}
            </div>
          </div>
        )}

        {/* The courtesy prompt: a standing figure is close and
            the post nearer than any door — the King at his dais,
            a guard at theirs. One tap (or E, or LB) performs it:
            a bow for the King, a salute for the guard. Members
            only — a guest sees the figures, never the offer. */}
        {status === "inside" && nearCourtesy && courtesyWins && !panelTarget && !photoMode && !isGuest && (
          <div
            className="absolute bottom-24 left-1/2 z-10 w-[min(92vw,440px)] -translate-x-1/2 sm:bottom-20"
            data-testid="world-courtesy-prompt"
          >
            <div
              className={`flex items-center gap-3 rounded-2xl border px-4 py-3 shadow-xl backdrop-blur-sm ${
                isLight ? "border-[#C9A84C]/70 bg-[#FCF7EA]/95" : "border-[#d4af37]/50 bg-black/80"
              }`}
            >
              <Crown className="h-5 w-5 shrink-0 text-[#d4af37]" />
              <div className="min-w-0 flex-1">
                <p className={`truncate text-sm font-black ${isLight ? "text-[#2a1e07]" : "text-white"}`}>
                  {nearCourtesy.label}
                </p>
                <p className={`truncate text-xs ${isLight ? "text-[#6B5B36]" : "text-white/55"}`}>
                  {nearCourtesy.fixture.body === "king"
                    ? t("wave9.worldPage.kingDais")
                    : t("wave9.worldPage.guardPost")}
                </p>
              </div>
              <button
                type="button"
                data-testid="world-courtesy-perform"
                onClick={() => performAction(nearCourtesy.action)}
                className="bdv-touch-target shrink-0 rounded-full bg-[#d4af37] px-4 py-2 text-sm font-bold text-black transition hover:scale-105"
              >
                {ACTION_BY_ID.get(nearCourtesy.action)?.label ?? t("wave9.worldPage.performFallback")}
              </button>
              <kbd
                className={`hidden shrink-0 rounded-md border px-1.5 py-0.5 text-[10px] font-black md:block ${
                  isLight ? "border-[#7A5A12]/40 text-[#7A5A12]" : "border-white/25 text-white/60"
                }`}
              >
                E
              </kbd>
              {padConnected && (
                <kbd
                  className={`hidden shrink-0 rounded-md border px-1.5 py-0.5 text-[10px] font-black md:block ${
                    isLight ? "border-[#7A5A12]/40 text-[#7A5A12]" : "border-white/25 text-white/60"
                  }`}
                >
                  {padWord(padProfile, "leftBumper")}
                </kbd>
              )}
            </div>
          </div>
        )}

        {/* Photo mode's one chip: the frame is the world itself.
            It names the two ways back honestly — and nothing else
            is on the glass while it stands. */}
        {status === "inside" && photoMode && (
          <div
            className="pointer-events-none absolute bottom-6 left-1/2 z-10 -translate-x-1/2"
            data-testid="world-photo-chip"
            role="status"
          >
            <span className="inline-flex items-center gap-2 rounded-full border border-white/20 bg-black/55 px-4 py-1.5 text-xs font-bold text-white/85 backdrop-blur-sm">
              <Camera className="h-3.5 w-3.5 text-[#e8c86a]" />
              {padConnected ? t("wave9.worldPage.photoModeHintPad", { button: padWord(padProfile, "rightMenu") }) : t("wave9.worldPage.photoModeHintKey")}
            </span>
          </div>
        )}

        {/* The Music Hall, muted by the browser: autoplay is the
            browser's call — when it says no, the room says so and
            one tap lets it be heard. Never silent pretending. */}
        {status === "inside" && roomId === MUSIC_HALL_ID && jukebox?.current && !jukeboxAudible && !photoMode && (
          <button
            type="button"
            data-testid="world-jukebox-hear"
            onClick={() => {
              void jukeboxAudioRef.current
                ?.play()
                .then(() => setJukeboxAudible(true))
                .catch(() => undefined);
            }}
            className="bdv-touch-target absolute bottom-24 right-3 z-10 inline-flex items-center gap-2 rounded-full border border-[#d4af37]/60 bg-black/75 px-4 py-2 text-sm font-bold text-[#e8c86a] backdrop-blur-sm transition hover:bg-black/90 sm:bottom-20"
          >
            <Music2 className="h-4 w-4" /> Tap to hear the Music Hall
          </button>
        )}
      </div>

        {/* Charts Radio (Stack-200 #156) — the house station docked in
            the plaza (the King's Hall spawn). Its own press-to-play
            panel: NOT the Music Hall jukebox (that box stays the
            hall's alone) and never autoplay — sound starts only on
            the walker's press.
            The dock is anchored to the VIEWPORT (fixed), capped in
            dvh with its own internal scroll. It used to sit absolute
            at this spot in the JSX — outside the room box, under a
            page root that is not positioned — so its "bottom" was
            measured against the whole page, and the panel grew past
            the screen's edge as its lines landed (audit §B5;
            owner's screenshot, 2026-10-27). Now its bottom edge is
            always the same distance above the screen's bottom edge,
            and the dvh cap + internal scroll mean late-arriving
            content can never push it past the top of the screen. */}
        {status === "inside" && roomId === HALL_ROOM_ID && !photoMode &&
          (radioOpen ? (
            <div
              className="fixed bottom-24 left-3 z-30 max-h-[calc(100dvh-8rem)] w-[min(92vw,380px)] overflow-y-auto overscroll-contain sm:bottom-20 sm:max-h-[calc(100dvh-7rem)]"
              data-testid="world-plaza-radio"
            >
              <div className="relative">
                <button
                  type="button"
                  data-testid="world-plaza-radio-close"
                  onClick={() => setRadioOpen(false)}
                  aria-label={t("wave9.worldPage.closeChartsRadio")}
                  className={`bdv-touch-box absolute right-2 top-2 z-10 flex h-7 w-7 items-center justify-center rounded-full border transition ${isLight ? "border-[#7A5A12]/30 text-[#6B5B36] hover:bg-[#C9A84C]/15" : "border-white/15 text-white/70 hover:bg-white/10"}`}
                >
                  <X className="h-4 w-4" />
                </button>
                <ChartsRadioPanel compact volumeScale={worldVolumeGain(worldVolume)} />
              </div>
            </div>
          ) : (
            <button
              type="button"
              data-testid="world-plaza-radio-open"
              data-hud-fade
              onClick={() => setRadioOpen(true)}
              className={`bdv-touch-target fixed bottom-24 left-3 z-30 inline-flex items-center gap-2 rounded-full border px-4 py-2 text-sm font-bold shadow-lg backdrop-blur-sm transition hover:scale-105 sm:bottom-20 ${isLight ? "border-[#C9A84C]/70 bg-[#FCF7EA]/95 text-[#7A5A12]" : "border-[#d4af37]/50 bg-black/80 text-[#e8c86a]"}`}
            >
              <Music2 className="h-4 w-4" />
              Charts Radio
            </button>
          ))}

      {/* The controller map (stack900) — the drawn pad, every
          button's job on it, lit live by the player's own
          presses. It follows the profile store, so a pad swap
          re-draws it for the new family mid-session. */}
      {padMapOpen && status === "inside" && (
        <ControllerMapPanel
          profile={padProfile}
          actionPage={actionPage}
          isLight={isLight}
          onClose={() => setPadMapOpen(false)}
        />
      )}

      {/* In-hall character panel — the same picker as the door,
          opened from inside (the pick rides the same verified
          presence frame; the figure swaps when the room confirms). */}
      {charPanelOpen && user && status === "inside" && (
        <div className={`relative z-20 border-t ${isLight ? "border-[#C9A84C]/50" : "border-[#d4af37]/25"}`} data-testid="world-char-panel">
          <WalkInAsPicker
            characters={vaultChars}
            loadFailed={vaultLoadFailed}
            selectedId={walkInAs}
            onSelect={setWalkInAs}
            isLight={isLight}
            onRename={handleRenameVaultCharacter}
            onRemove={handleRemoveVaultCharacter}
            onCreate={handleCreateVaultCharacter}
            onLoadAppearance={handleLoadVaultAppearance}
            onSaveAppearance={handleSaveVaultAppearance}
          />
        </div>
      )}

      {/* The Screen remote — the stage holder's hand on the big
          screen (the host's too, at any moment). One panel, in the
          hall: take the stage live, play a video for everyone,
          park it on the Reel, or end the show. The stage lives in
          the hall, so the panel does too. */}
      {screenPanelOpen && inHall && !isGuest && status === "inside" && (
        <div
          className={`relative z-20 max-h-[46vh] overflow-y-auto border-t px-4 py-3 ${isLight ? "border-[#C9A84C]/50 bg-[#FBF6E9]" : "border-[#d4af37]/25 bg-[#070605]"}`}
          data-testid="world-screen-panel"
        >
          <div className="flex flex-wrap items-center gap-2">
            <span className={`inline-flex items-center gap-2 text-sm font-black ${isLight ? "text-[#2a1e07]" : "text-white"}`}>
              <Tv className="h-4 w-4 text-[#d4af37]" /> The Screen
            </span>
            <span className={`text-xs font-semibold ${isLight ? "text-[#6B5B36]" : "text-white/50"}`}>
              {stageScreen?.mode === "live" && stageHolder
                ? t("wave9.worldPage.liveOnStage", { holder: stageHolder.name })
                : stageScreen?.mode === "video" && stageHolder
                  ? t("wave9.worldPage.watchPartyLine", { title: stageScreen.title ?? t("wave9.worldPage.aVideo"), holder: stageHolder.name, state: stageVideoPlaying ? t("wave9.worldPage.playingWord") : t("wave9.worldPage.pausedWord") })
                  : stageHolder
                    ? t("wave9.worldPage.holdsStage", { holder: stageHolder.name })
                    : t("wave9.worldPage.kingsReelLine")}
            </span>
            {isAdmin && stageHolder && !iHoldStage && (
              <span className="rounded-full border border-[#d4af37]/50 bg-[#d4af37]/10 px-2.5 py-0.5 text-[11px] font-bold text-[#e8c86a]">
                You&rsquo;re the host — the screen answers to you too
              </span>
            )}
          </div>

          {screenNote && (
            <p className={`mt-2 text-xs font-semibold ${isLight ? "text-[#92600a]" : "text-amber-300"}`}>{screenNote}</p>
          )}

          {stageHolder && !canDriveScreen ? (
            <p className={`mt-2 max-w-xl text-sm ${isLight ? "text-[#6B5B36]" : "text-white/55"}`}>
              One hand on the screen at a time — {stageHolder.name} is driving it. When the show ends, the stage opens up and anyone signed in can take it.
            </p>
          ) : (
            <div className="mt-3 space-y-3">
              <div className="flex flex-wrap items-center gap-2">
                {myStream ? (
                  stageScreen?.mode === "live" && stageScreen.streamId === myStream.id ? (
                    <span className="inline-flex items-center gap-2 rounded-full border border-red-500/40 bg-red-500/10 px-4 py-2 text-sm font-bold text-red-300">
                      <span className="h-2 w-2 animate-pulse rounded-full bg-red-500" /> Your stream is on the screen
                    </span>
                  ) : (
                    <button
                      type="button"
                      data-testid="world-stage-live"
                      onClick={() => clientRef.current?.takeStageLive(myStream.id)}
                      className="bdv-touch-target inline-flex items-center gap-2 rounded-full bg-red-500 px-4 py-2 text-sm font-bold text-white transition hover:scale-105"
                    >
                      <span className="h-2 w-2 rounded-full bg-white" /> Take the stage — put my stream on the screen
                    </button>
                  )
                ) : (
                  <span className={`inline-flex flex-wrap items-center gap-2 text-sm ${isLight ? "text-[#6B5B36]" : "text-white/55"}`}>
                    To perform live, start your stream first — in the Live studio right below, without leaving the hall — then take the stage.
                  </span>
                )}
                {stageScreen?.mode === "video" && (
                  <button
                    type="button"
                    data-testid="world-screen-playpause"
                    onClick={() =>
                      clientRef.current?.screenPlayPause(
                        !stageVideoPlaying,
                        sceneRef.current?.screenPositionSec() ?? stageScreen.playback?.positionSec ?? 0,
                      )
                    }
                    className={panelBtnCls(false)}
                  >
                    {stageVideoPlaying ? <Pause className="h-4 w-4" /> : <Play className="h-4 w-4" />}
                    {stageVideoPlaying ? t("wave9.worldPage.pauseForEveryone") : t("wave9.worldPage.playForEveryone")}
                  </button>
                )}
                {stageScreen?.mode !== "reel" && stageHolder && (
                  <button type="button" onClick={() => clientRef.current?.screenReel()} className={panelBtnCls(false)}>
                    {t("wave9.worldPage.kingsReel")}
                  </button>
                )}
                {stageHolder && (
                  <button
                    type="button"
                    data-testid="world-stage-end"
                    onClick={() => clientRef.current?.endStage()}
                    className={`bdv-touch-target inline-flex items-center gap-2 rounded-full border px-4 py-2 text-sm font-bold transition ${isLight ? "border-red-800/30 text-red-900/80 hover:text-red-900" : "border-red-400/40 text-red-300 hover:text-red-200"}`}
                  >
                    {iHoldStage ? t("wave9.worldPage.endMyShow") : t("wave9.worldPage.endShow")}
                  </button>
                )}
              </div>

              <div>
                <p className={`text-xs font-black uppercase tracking-[0.14em] ${isLight ? "text-[#7A5A12]" : "text-[#e8c86a]"}`}>
                  Play a video — a watch party for the whole hall
                </p>
                {catalog === null && catalogFailed ? (
                  <div className="mt-1.5 flex flex-wrap items-center gap-3">
                    <p className={`text-sm ${isLight ? "text-[#6B5B36]" : "text-white/50"}`}>
                      {t("wave9.worldPage.catalogLoadFailed")}
                    </p>
                    <button
                      type="button"
                      onClick={() => void loadStageTools()}
                      className="text-sm font-semibold text-primary hover:underline"
                      data-testid="btn-retry-world-catalog"
                    >
                      {t("wave9.worldPage.tryAgain")}
                    </button>
                  </div>
                ) : catalog === null ? (
                  <p className={`mt-1.5 text-sm ${isLight ? "text-[#6B5B36]" : "text-white/50"}`}>{t("wave9.worldPage.loadingCatalog")}</p>
                ) : catalog.mine.length + catalog.public.length === 0 ? (
                  <p className={`mt-1.5 text-sm ${isLight ? "text-[#6B5B36]" : "text-white/50"}`}>
                    {t("wave9.worldPage.nothingPlayable")}
                  </p>
                ) : (
                  <div className="mt-1.5 space-y-2">
                    {(
                      [
                        [t("wave9.worldPage.yoursGroup"), catalog.mine],
                        [t("wave9.worldPage.fromHallGroup"), catalog.public],
                      ] as const
                    ).map(([label, items]) =>
                      items.length === 0 ? null : (
                        <div key={label}>
                          <p className={`text-[11px] font-bold ${isLight ? "text-[#6B5B36]" : "text-white/40"}`}>{label}</p>
                          <div className="mt-1 flex flex-wrap gap-1.5">
                            {items.map((item) => (
                              <button
                                key={item.id}
                                type="button"
                                data-testid="world-screen-video"
                                onClick={() => clientRef.current?.playStageVideo(item.id)}
                                className={`bdv-touch-target inline-flex max-w-full items-center gap-2 rounded-full border px-3 py-1.5 text-xs font-bold transition ${isLight ? "border-[#7A5A12]/30 text-[#6B5B36] hover:text-[#2a1e07]" : "border-white/15 text-white/75 hover:text-white"}`}
                              >
                                <Play className="h-3.5 w-3.5 shrink-0 text-[#d4af37]" />
                                <span className="truncate">{item.title}</span>
                                {item.creatorName ? <span className="opacity-60">· {item.creatorName}</span> : null}
                              </button>
                            ))}
                          </div>
                        </div>
                      ),
                    )}
                  </div>
                )}
                <p className={`mt-1.5 text-[11px] ${isLight ? "text-[#6B5B36]" : "text-white/40"}`}>
                  Everyone&rsquo;s screen switches together, and play/pause is shared — the room keeps you roughly in step.
                </p>
              </div>
            </div>
          )}

          {/* The Go-Live desks (Live Wave I + II) ride their own
              chunk behind the LiveDesksPanel lazy door — they
              render only inside this members-only panel, so they
              load on first open, not with the room. */}
          <Suspense fallback={<LiveDesksFallback isLight={isLight} label={t("common.loading")} />}>
            <LiveDesksPanel
              isLight={isLight}
              screen={stageScreen ? { mode: stageScreen.mode, streamId: stageScreen.streamId } : null}
              onStreamChange={() => void loadStageTools()}
            />
          </Suspense>
        </div>
      )}

      {/* Host controls — the King's own panel. Admins only (the
          server resolved it at the door and re-checks every action):
          the screen and stage above, plus voice and the door here. */}
      {hostPanelOpen && isAdmin && status === "inside" && (
        <div
          className={`relative z-20 max-h-[40vh] overflow-y-auto border-t px-4 py-3 ${isLight ? "border-[#C9A84C]/50 bg-[#FBF6E9]" : "border-[#d4af37]/25 bg-[#070605]"}`}
          data-testid="world-host-panel"
        >
          <p className={`inline-flex items-center gap-2 text-sm font-black ${isLight ? "text-[#2a1e07]" : "text-white"}`}>
            <Shield className="h-4 w-4 text-[#d4af37]" /> Host controls
            <span className={`text-xs font-semibold ${isLight ? "text-[#6B5B36]" : "text-white/50"}`}>
              — voice and the door for the room you&rsquo;re in; the screen and stage answer to you in the hall&rsquo;s Screen panel
            </span>
          </p>
          <div className="mt-2 space-y-1.5">
            {roster.map((p) => (
              <div
                key={p.peerId}
                className={`flex flex-wrap items-center gap-2 rounded-xl border px-3 py-2 ${isLight ? "border-[#C9A84C]/40 bg-white/50" : "border-white/10 bg-white/5"}`}
              >
                <span className={`text-sm font-bold ${isLight ? "text-[#2a1e07]" : "text-white"}`}>{p.displayName}</span>
                {p.peerId === myPeerId && <span className={`text-[11px] font-bold ${isLight ? "text-[#7A5A12]" : "text-[#e8c86a]"}`}>{t("wave9.worldPage.youBadge")}</span>}
                {p.admin && <span className="rounded-full bg-[#d4af37]/20 px-2 py-0.5 text-[10px] font-black uppercase tracking-wide text-[#e8c86a]">{t("wave9.worldPage.hostBadge")}</span>}
                {p.guest && <span className={`text-[11px] ${isLight ? "text-[#6B5B36]" : "text-white/40"}`}>{t("wave9.worldPage.guestBadge")}</span>}
                {p.voice && <span className={`text-[11px] ${isLight ? "text-[#6B5B36]" : "text-white/40"}`}>in voice</span>}
                {p.voiceOff && <span className={`text-[11px] font-semibold ${isLight ? "text-[#A8432A]" : "text-[#e08a6d]"}`}>voice off</span>}
                {p.voiceDeaf && <span className={`text-[11px] font-semibold ${isLight ? "text-[#476b8a]" : "text-[#a9c3d9]"}`}>deafened</span>}
                {p.hostMuted && <span className="rounded-full bg-red-500/15 px-2 py-0.5 text-[10px] font-black uppercase tracking-wide text-red-300">Muted by host</span>}
                {p.peerId !== myPeerId && (
                  <span className="ml-auto inline-flex gap-1.5">
                    {!p.guest && (
                      <button
                        type="button"
                        data-testid="world-host-mute"
                        onClick={() => clientRef.current?.adminMute(p.peerId, !p.hostMuted)}
                        className={`bdv-touch-target rounded-full border px-3 py-1 text-xs font-bold transition ${isLight ? "border-[#7A5A12]/30 text-[#6B5B36] hover:text-[#2a1e07]" : "border-white/15 text-white/75 hover:text-white"}`}
                      >
                        {p.hostMuted ? "Unmute voice" : "Mute voice"}
                      </button>
                    )}
                    {!p.guest && (
                      <button
                        type="button"
                        data-testid="world-host-lock-person"
                        disabled={lockBusy}
                        onClick={() => {
                          if (lockArm === p.peerId) {
                            setLockArm(null);
                            void runPersonLock(p);
                          } else {
                            setLockArm(p.peerId);
                          }
                        }}
                        className={`bdv-touch-target rounded-full border px-3 py-1 text-xs font-bold transition disabled:opacity-40 ${
                          lockArm === p.peerId
                            ? "border-red-500 bg-red-500 text-white"
                            : isLight
                              ? "border-[#7A5A12]/30 text-[#6B5B36] hover:text-[#2a1e07]"
                              : "border-white/15 text-white/75 hover:text-white"
                        }`}
                      >
                        {lockArm === p.peerId ? t("wave9.worldPage.lockOutConfirm") : t("wave9.worldPage.lockOut")}
                      </button>
                    )}
                    <button
                      type="button"
                      data-testid="world-host-remove"
                      onClick={() => {
                        if (removeArm === p.peerId) {
                          clientRef.current?.adminRemove(p.peerId);
                          setRemoveArm(null);
                        } else {
                          setRemoveArm(p.peerId);
                        }
                      }}
                      className={`bdv-touch-target rounded-full border px-3 py-1 text-xs font-bold transition ${
                        removeArm === p.peerId
                          ? "border-red-500 bg-red-500 text-white"
                          : isLight
                            ? "border-red-800/30 text-red-900/80 hover:text-red-900"
                            : "border-red-400/40 text-red-300 hover:text-red-200"
                      }`}
                    >
                      {removeArm === p.peerId ? t("wave9.worldPage.removeConfirm") : t("wave9.worldPage.remove")}
                    </button>
                  </span>
                )}
              </div>
            ))}
          </div>
          {/* The herald (Ring 3 §5(b)): the host speaks to EVERY
              room at once. The registry verifies the host server-
              side and rate-limits heralds; a refusal lands back
              here as a note instead of silence. */}
          <form
            className="mt-3"
            data-testid="world-herald-form"
            onSubmit={(e) => {
              e.preventDefault();
              if (clientRef.current?.herald(heraldDraft)) {
                setHeraldDraft("");
                setHeraldNote(t("wave9.worldPage.palaceHeardYou"));
              }
            }}
          >
            <label
              htmlFor="world-herald-input"
              className={`inline-flex items-center gap-2 text-xs font-black uppercase tracking-[0.14em] ${isLight ? "text-[#7A5A12]" : "text-[#e8c86a]"}`}
            >
              <Megaphone className="h-4 w-4 text-[#d4af37]" /> {t("wave9.worldPage.heraldLabel")}
            </label>
            <div className="mt-1.5 flex flex-wrap items-center gap-2">
              <input
                id="world-herald-input"
                data-testid="world-herald-input"
                value={heraldDraft}
                onChange={(e) => setHeraldDraft(e.target.value)}
                maxLength={140}
                placeholder={t("wave9.worldPage.heraldPlaceholder")}
                className={`bdv-touch-target min-w-[220px] flex-1 rounded-full border px-4 py-2 text-sm font-semibold outline-none ${isLight ? "border-[#C9A84C]/50 bg-white/70 text-[#2a1e07] placeholder:text-[#6B5B36]/60" : "border-white/15 bg-white/5 text-white placeholder:text-white/50"}`}
              />
              <button
                type="submit"
                data-testid="world-herald-send"
                disabled={!cleanHeraldText(heraldDraft)}
                className="bdv-touch-target rounded-full border border-[#d4af37] bg-[#d4af37]/15 px-4 py-2 text-sm font-black text-[#e8c86a] transition hover:bg-[#d4af37]/25 disabled:cursor-not-allowed disabled:opacity-40"
              >
                {t("wave9.worldPage.heraldButton")}
              </button>
            </div>
            {heraldNote && (
              <p className={`mt-1.5 text-xs font-semibold ${isLight ? "text-[#6B5B36]" : "text-white/55"}`} data-testid="world-herald-note">
                {heraldNote}
              </p>
            )}
          </form>

          {/* The World's locks (items 92–93): the door verb for the
              room the admin stands in, and this room's standing
              person locks with their lift buttons. Admin-only —
              this whole panel stands behind isAdmin, the handlers
              re-check the gate, and the server rejects non-admin
              calls regardless. Results land immediately: a door
              verb carries the fresh directory back (the Locked
              pill moves in the same moment) and the standing list
              is re-read after every verb. */}
          {canUseWorldLockVerbs({ admin: isAdmin, guest: isGuest }) && (
            <div className="mt-3" data-testid="world-host-locks">
              <p
                className={`inline-flex items-center gap-2 text-xs font-black uppercase tracking-[0.14em] ${isLight ? "text-[#7A5A12]" : "text-[#e8c86a]"}`}
              >
                <Lock className="h-4 w-4 text-[#d4af37]" /> The door &amp; the locks
              </p>
              <div className="mt-1.5 flex flex-wrap items-center gap-2">
                {(() => {
                  const entry = directory.find((r) => r.id === roomId);
                  const verb = entry ? doorLockVerb(entry) : "lock";
                  return (
                    <button
                      type="button"
                      data-testid="world-host-door-lock"
                      disabled={lockBusy || !entry}
                      onClick={() => void runDoorLockVerb()}
                      className={`bdv-touch-target inline-flex items-center gap-1.5 rounded-full border px-3 py-1.5 text-xs font-bold transition disabled:opacity-40 ${isLight ? "border-[#7A5A12]/30 text-[#6B5B36] hover:text-[#2a1e07]" : "border-[#d4af37]/40 text-[#e8c86a] hover:bg-[#d4af37]/10"}`}
                    >
                      {verb === "unlock" ? <LockOpen className="h-3.5 w-3.5" /> : <Lock className="h-3.5 w-3.5" />}
                      {verb === "unlock" ? t("wave9.worldPage.unlockDoor") : t("wave9.worldPage.lockDoor")}
                    </button>
                  );
                })()}
                <span className={`text-xs font-semibold ${isLight ? "text-[#6B5B36]" : "text-white/50"}`}>
                  {directory.find((r) => r.id === roomId)?.locked
                    ? t("wave9.worldPage.doorLockedNote")
                    : t("wave9.worldPage.doorOpenNote")}
                </span>
              </div>
              {worldLocks && worldLocks.persons.filter((l) => l.roomId === roomId).length > 0 && (
                <div className="mt-2 space-y-1.5" data-testid="world-host-person-locks">
                  {worldLocks.persons
                    .filter((l) => l.roomId === roomId)
                    .map((l) => (
                      <div
                        key={`${l.roomId}:${l.userId}`}
                        className={`flex flex-wrap items-center gap-2 rounded-xl border px-3 py-2 ${isLight ? "border-[#C9A84C]/40 bg-white/50" : "border-white/10 bg-white/5"}`}
                      >
                        <span className={`text-sm font-bold ${isLight ? "text-[#2a1e07]" : "text-white"}`}>
                          {l.displayName}
                        </span>
                        <span className={`text-[11px] font-semibold ${isLight ? "text-[#6B5B36]" : "text-white/50"}`}>
                          locked out until {new Date(l.expiresAt).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" })}
                        </span>
                        <button
                          type="button"
                          data-testid="world-host-unlock-person"
                          disabled={lockBusy}
                          onClick={() => void runPersonUnlock(l)}
                          className={`bdv-touch-target ml-auto rounded-full border px-3 py-1 text-xs font-bold transition disabled:opacity-40 ${isLight ? "border-[#7A5A12]/30 text-[#6B5B36] hover:text-[#2a1e07]" : "border-white/15 text-white/75 hover:text-white"}`}
                        >
                          Lift lock
                        </button>
                      </div>
                    ))}
                </div>
              )}
              {lockNote && (
                <p className={`mt-1.5 text-xs font-semibold ${isLight ? "text-[#92600a]" : "text-amber-300"}`} data-testid="world-host-lock-note">
                  {lockNote}
                </p>
              )}
            </div>
          )}
        </div>
      )}

      {/* The virtual keyboard (stack900): summons itself over
          any text field in this page — chat, herald, every
          desk's fields — while a pad is connected or the World
          is fullscreen, and hands the pad back when it closes.
          Fixed to the viewport's foot, above every panel. */}
      <WorldVirtualKeyboard
        resolveScope={() => pageRef.current}
        isLight={isLight}
        padConnected={padConnected}
        onOpenChange={setVkbdOpen}
      />

      {/* The doors, opened: a station's panel (or the page a Court
          portrait pointed at). The sheet anchors itself to the
          viewport (see StationPanel's root); the step-through kind
          renders itself full-screen from inside this same mount. */}
      {panelTarget && status === "inside" && (
        <Suspense fallback={<StationPanelFallback isLight={isLight} label={t("common.loading")} />}>
        <StationPanel
          target={panelTarget}
          isLight={isLight}
          isGuest={isGuest}
          onClose={closeStation}
          directory={directory}
          currentRoomId={roomId}
          kingLine={kingStripLine(kingMoment, Date.now(), isGuest)}
          jukebox={jukebox}
          jukeboxDenied={jukeboxDenied}
          myPeerId={myPeerId}
          isAdmin={isAdmin}
          editorProjectId={editorProjectId}
          partyInvite={
            partyInviteCode
              ? { code: partyInviteCode, room: inviteRoom }
              : null
          }
          onJoinPartyTable={joinDirectoryTable}
          onOpenEditorStation={() => {
            const editorStation = STATION_BY_ID.get("visual-vibes-editor");
            if (editorStation) setPanelTarget({ kind: "station", station: editorStation });
          }}
          onOpenStation={(stationId, payload) => {
            const station = STATION_BY_ID.get(stationId);
            if (station) setPanelTarget({ kind: "station", station, payload: payload ?? null });
          }}
          onEnterRoom={(roomId) => {
            /* The Palace Calendar's walk (3.9): a creator room is
               entered through its doorway transfer (the read that
               proves the room is open); a palace room is a plain
               transfer — the panel closes as the walker leaves. */
            const slug = creatorSlugFromRoomId(roomId);
            if (slug) {
              void enterCreatorRoomRef.current(slug);
              return;
            }
            setPanelTarget(null);
            clientRef.current?.enterRoom(roomId);
          }}
          mySlug={mySlug}
          onEnterCreatorRoom={(slug) => {
            void enterCreatorRoomRef.current(slug);
          }}
          onRoomDressingChanged={refreshCreatorRoomDressing}
          onJukeboxAdd={(trackId) => clientRef.current?.jukeboxAdd(trackId)}
          onJukeboxPlayPause={(playing) => clientRef.current?.jukeboxPlayPause(playing)}
          onJukeboxSkip={() => clientRef.current?.jukeboxSkip()}
          onJukeboxRemove={(entryId) => clientRef.current?.jukeboxRemove(entryId)}
        />
        </Suspense>
      )}

      {/* World settings (stack900): the World's own settings
          home, mounted in the same band as the other strips —
          under the page root, so it stands INSIDE the fullscreen
          element and opening it never drops the walker's
          fullscreen. Every control writes through the page's
          existing state and stores; the panel is a door, not a
          second truth. The button-map row rides the prop seam:
          wired at the stack900 join to lane B6's map panel —
          opening the map retires this panel (one panel at a
          time), exactly as the footer's own map door retires
          the strips. */}
      {settingsPanelOpen && status === "inside" && (
        <WorldSettingsPanel
          isLight={isLight}
          padProfile={padProfile}
          isGuest={isGuest}
          actionPage={actionPage}
          viewMode={viewMode}
          onViewModeChange={setViewMode}
          qualityPref={qualityPref}
          onCycleQuality={() => setQualityPref((q) => nextQualityPreference(q))}
          announceMuted={announceMuted}
          onToggleAnnounceMuted={toggleAnnounceMuted}
          worldVolume={worldVolume}
          onWorldVolumeChange={(next: WorldVolume) => setWorldVolume(next)}
          isFs={isFs}
          fsSupported={fsSupported}
          onToggleFullscreen={toggleFs}
          buttonMap={{ onOpen: () => { setSettingsPanelOpen(false); setPadMapOpen(true); } }}
          onClose={() => setSettingsPanelOpen(false)}
        />
      )}

      {/* ── Bottom bar: say + voice + VR ── */}
      {/* pr-24: the site shell's floating button parks at the
          viewport's bottom-right, over this footer's corner — the
          reserved strip keeps the right-aligned controls (and the
          trailing headset status line) from ever running under it
          and truncating mid-word (owner's screenshot, 2026-10-16).
          pl-24 is its mirror (stack700): the guide's gold OPEN box
          parks at the viewport's bottom-LEFT, and the owner's
          frames showed it sitting on the action bar's first pill,
          eating its left edge ("…en Creator Rooms"). Same
          reservation, other corner — the footer's rows start
          clear of both parked buttons. */}
      {!photoMode && (
      <footer data-hud-fade className={`relative z-20 border-t py-3 pl-24 pr-24 ${isLight ? "border-[#C9A84C]/50 bg-[#FBF6E9]" : "border-[#d4af37]/25 bg-[#070605]"}`}>
        {isGuest && status === "inside" ? (
          <p className={`mb-2 text-xs ${isLight ? "text-[#6B5B36]" : "text-white/50"}`}>
            {t("wave9.worldPage.visitingAs")}<span className={`font-bold ${isLight ? "text-[#2a1e07]" : "text-white/75"}`}>{t("wave9.worldPage.guestBadge")}</span>{t("wave9.worldPage.lookAround")}
            <Link href={GUEST_SIGN_IN_HREF} className={`font-bold underline underline-offset-2 ${isLight ? "text-[#7A5A12]" : "text-[#e8c86a]"}`}>{t("wave9.worldPage.signIn")}</Link>{" "}
            {t("wave9.worldPage.walkInWithName")}
          </p>
        ) : null}
        {/* The settings door (stack900): the pad help line used
            to stand here as a full strip — a paragraph of help
            riding the footer of every frame, in bars the owner
            ruled settings should not live in. It stands in the
            World Settings panel's Help section now, readable as
            a page; what stands here is ONE slim door chip in the
            strip's exact place (the footer's first row, inside
            the same pl-24/pr-24 corner reservations — the banner,
            pill and playlist seats above the page never moved).
            The door serves every walker inside, pad or not: view,
            sound, display and help are device settings, and a
            keyboard walker had no door to them at all before. */}
        {status === "inside" && (
          <div className="mb-2">
            <button
              type="button"
              data-testid="world-settings-door"
              aria-expanded={settingsPanelOpen}
              onClick={toggleSettingsPanel}
              className={`inline-flex items-center gap-2 rounded-full border px-3.5 py-1.5 text-xs font-bold shadow-lg backdrop-blur-sm transition hover:scale-105 ${settingsPanelOpen ? "border-[#d4af37] bg-[#d4af37]/15 text-[#e8c86a]" : isLight ? "border-[#C9A84C]/60 bg-[#FCF7EA]/90 text-[#6B5B36]" : "border-[#d4af37]/40 bg-black/75 text-[#e8c86a]"}`}
            >
              <Settings2 className="h-3.5 w-3.5 text-[#d4af37]" />
              Settings &amp; help
              {padConnected && <span className="opacity-70">· {padProfile.displayName}</span>}
            </button>
          </div>
        )}
        {/* The controller map's door (stack900): it stands with
            the pad line that names the detected pad — the
            player who just read "PS5 DualSense connected" can
            open the picture of that pad without hunting. One
            panel at a time, as ever: opening the map retires
            the strips and any open desk. */}
        {padConnected && status === "inside" && (
          <div className="mb-2">
            <button
              type="button"
              data-testid="world-pad-map-toggle"
              aria-expanded={padMapOpen}
              onClick={() => {
                if (!padMapOpen) {
                  setCharPanelOpen(false);
                  setScreenPanelOpen(false);
                  setHostPanelOpen(false);
                  closeStation();
                }
                setPadMapOpen(!padMapOpen);
              }}
              className={`inline-flex items-center gap-2 rounded-full border px-3.5 py-1.5 text-xs font-black transition hover:scale-105 ${
                padMapOpen
                  ? "border-[#d4af37] bg-[#d4af37] text-black"
                  : isLight
                    ? "border-[#C9A84C]/70 text-[#7A5A12] hover:bg-[#d4af37]/15"
                    : "border-[#d4af37]/50 text-[#e8c86a] hover:bg-[#d4af37]/10"
              }`}
            >
              <Gamepad2 className="h-3.5 w-3.5" />
              {padMapOpen ? t("wave9.worldPage.hideControllerMap") : t("wave9.worldPage.controllerMap")}
            </button>
          </div>
        )}
        {/* The action bar: what your figure can DO, seen by the
            whole room — TWO pages of seven (bindings.ts). Perform
            is the shipped set; Social is the second seven. The
            deck, the number keys and the controller's slots all
            show the same page — Back on a pad, Q on the keys, or
            these tabs turn it. One-shots play out and settle;
            toggles hold until pressed again — or until you walk. */}
        {status === "inside" && !isGuest && (
          <div
            className="mb-2 flex flex-wrap items-center gap-1.5"
            data-testid="world-action-bar"
            role="group"
            aria-label={t("wave9.worldPage.avatarActionsAria")}
          >
            <span
              className="inline-flex overflow-hidden rounded-full border border-[#d4af37]/40"
              role="group"
              aria-label={t("wave9.worldPage.actionPageAria")}
            >
              {ACTION_PAGES.map((page) => (
                <button
                  key={page.id}
                  type="button"
                  data-testid={`world-action-page-${page.id}`}
                  aria-pressed={actionPage === page.id}
                  onClick={() => setActionPage(page.id)}
                  className={`bdv-touch-target px-3 py-1.5 text-xs font-black transition ${
                    actionPage === page.id
                      ? "bg-[#d4af37] text-black"
                      : isLight
                        ? "text-[#7A5A12] hover:bg-[#d4af37]/15"
                        : "text-[#e8c86a] hover:bg-[#d4af37]/10"
                  }`}
                >
                  {page.label}
                </button>
              ))}
            </span>
            {actionPageById(actionPage).slots.map((id) => {
              const def = ACTION_BY_ID.get(id);
              if (!def) return null;
              return (
                <ActionButton
                  key={def.id}
                  def={def}
                  active={myAction === def.id}
                  isLight={isLight}
                  onPerform={performAction}
                />
              );
            })}
            {myAction && ACTION_BY_ID.get(myAction)?.kind === "toggle" && (
              <span className={`text-xs font-semibold ${isLight ? "text-[#92600a]" : "text-amber-300"}`}>
                {t("wave9.worldPage.actionToggleOn", { label: ACTION_BY_ID.get(myAction)?.label })}
                {actionPageById(actionPage).slots.includes(myAction)
                  ? ""
                  : t("wave9.worldPage.actionOnPage", { page: ACTION_PAGES.find((p) => p.slots.includes(myAction as WorldActionId))?.label ?? "other" })}
              </span>
            )}
          </div>
        )}
        {/* The world strip (touch): the contextual verbs, as
            targets big enough for a thumb — Interact wears the
            showing prompt's own words, Claim stands only while a
            moment can actually be claimed, Photo frames the
            shot, Sprint is the touch family's run (a hold, Q194),
            and Jump is its hop (a tap, stack300). Pad and keys
            carry the same verbs. */}
        {status === "inside" && (
          <div
            className="mb-2 flex flex-wrap items-center gap-1.5"
            data-testid="world-strip"
            role="group"
            aria-label={t("wave9.worldPage.worldActionsAria")}
          >
            {!isGuest && (courtesyWins && nearCourtesy ? (
              <button
                type="button"
                data-testid="world-strip-interact"
                onClick={() => interactRef.current()}
                className="bdv-touch-target inline-flex items-center gap-2 rounded-full bg-[#d4af37] px-4 py-2 text-sm font-bold text-black transition hover:scale-105"
              >
                <Crown className="h-4 w-4" /> {nearCourtesy.label}
              </button>
            ) : nearStation && !panelTarget ? (
              <button
                type="button"
                data-testid="world-strip-interact"
                onClick={() => interactRef.current()}
                className="bdv-touch-target inline-flex items-center gap-2 rounded-full bg-[#d4af37] px-4 py-2 text-sm font-bold text-black transition hover:scale-105"
              >
                <DoorOpen className="h-4 w-4" /> Open {nearStation.name}
              </button>
            ) : null)}
            {!isGuest &&
              ((drop && dropView === "open") ||
                (inHall && kingMoment && isKingMomentLive(kingMoment, Date.now()) && !kingMoment.claimed)) && (
                <button
                  type="button"
                  data-testid="world-strip-claim"
                  onClick={() => claimMomentRef.current()}
                  className="bdv-touch-target inline-flex items-center gap-2 rounded-full bg-[#d4af37] px-4 py-2 text-sm font-bold text-black transition hover:scale-105"
                >
                  <Gem className="h-4 w-4" /> Claim the moment
                </button>
              )}
            {/* Sprint (Q194): the touch family's run — a HOLD,
                like Shift on the keys and RT on a pad. Thumb down
                runs at the one shared RUN_SPEED (sprint.ts);
                thumb up, off the button, or cancelled walks
                again. Movement is every walker's verb, so guests
                hold it too — same standing as the Photo button. */}
            <button
              type="button"
              data-testid="world-strip-sprint"
              aria-pressed={touchSprint}
              title={t("wave9.worldPage.sprintTitle")}
              onPointerDown={(e) => {
                e.preventDefault();
                applyTouchSprint("press");
              }}
              onPointerUp={() => applyTouchSprint("release")}
              onPointerCancel={() => applyTouchSprint("release")}
              onPointerLeave={() => applyTouchSprint("release")}
              onContextMenu={(e) => e.preventDefault()}
              className={`bdv-touch-target inline-flex touch-none select-none items-center gap-2 rounded-full border px-4 py-2 text-sm font-bold transition ${
                touchSprint
                  ? "border-[#d4af37] bg-[#d4af37] text-black"
                  : isLight
                    ? "border-[#7A5A12]/30 text-[#6B5B36] hover:text-[#2a1e07]"
                    : "border-white/15 text-white/80 hover:text-white"
              }`}
            >
              <Zap className="h-4 w-4" /> Sprint
            </button>
            {/* Jump (stack300): the touch family's hop — a TAP,
                like Space on the keys and A's tap on a pad; a
                second tap mid-air is the double jump. Movement
                is every walker's verb, so guests tap it too —
                same standing as Sprint. The press lands on the
                scene's one jump queue; pointer-up does nothing,
                so a held thumb never machine-guns hops. */}
            <button
              type="button"
              data-testid="world-strip-jump"
              title={t("wave9.worldPage.jumpTitle")}
              onPointerDown={(e) => {
                e.preventDefault();
                sceneRef.current?.queueJump();
              }}
              onContextMenu={(e) => e.preventDefault()}
              className={`bdv-touch-target inline-flex touch-none select-none items-center gap-2 rounded-full border px-4 py-2 text-sm font-bold transition hover:scale-105 ${
                isLight
                  ? "border-[#7A5A12]/30 text-[#6B5B36] hover:text-[#2a1e07]"
                  : "border-white/15 text-white/80 hover:text-white"
              }`}
            >
              <ArrowBigUpDash className="h-4 w-4" /> Jump
            </button>
            <button
              type="button"
              data-testid="world-strip-photo"
              onClick={() => togglePhotoModeRef.current()}
              className={`bdv-touch-target inline-flex items-center gap-2 rounded-full border px-4 py-2 text-sm font-bold transition hover:scale-105 ${
                isLight
                  ? "border-[#7A5A12]/30 text-[#6B5B36] hover:text-[#2a1e07]"
                  : "border-white/15 text-white/80 hover:text-white"
              }`}
            >
              <Camera className="h-4 w-4" /> Photo
            </button>
          </div>
        )}
        {/* Guests get no action bar (access law, owner default 3):
            emotes are a member act, so in its place stands the
            honest pitch — never buttons that silently do nothing. */}
        {status === "inside" && isGuest && (
          <p
            className={`mb-2 inline-flex flex-wrap items-center gap-2 text-xs font-semibold ${isLight ? "text-[#6B5B36]" : "text-white/55"}`}
            data-testid="world-guest-action-pitch"
          >
            {GUEST_EMOTE_PITCH}
            <Link href={GUEST_SIGN_IN_HREF} className={`font-bold underline underline-offset-2 ${isLight ? "text-[#7A5A12]" : "text-[#e8c86a]"}`}>{t("wave9.worldPage.signIn")}</Link>
          </p>
        )}
        <div className="flex flex-wrap items-center gap-2">
          {/* The say box's guest state: no composer, no dead input —
              the pitch stands where the composer would, with the
              sign-in action that brings you back here a member. */}
          {isGuest && status === "inside" && (
            <p
              className={`inline-flex min-w-[220px] flex-1 flex-wrap items-center gap-2 text-sm font-semibold sm:max-w-md ${isLight ? "text-[#6B5B36]" : "text-white/55"}`}
              data-testid="world-guest-say-pitch"
            >
              {GUEST_SPEAK_PITCH}
              <Link href={GUEST_SIGN_IN_HREF} className="bdv-touch-target inline-flex items-center gap-1 rounded-full bg-[#d4af37] px-3 py-1 text-xs font-bold text-black transition hover:scale-105">
                Sign in to speak
              </Link>
            </p>
          )}
          {!isGuest && status === "inside" && (
            <form
              className="flex min-w-[220px] flex-1 items-center gap-2 sm:max-w-md"
              onSubmit={(e) => {
                e.preventDefault();
                sendSay();
              }}
            >
              <EmojiTray
                tone={isLight ? "light" : "dark"}
                onPickToken={insertSayToken}
                buttonClassName={`bdv-touch-box rounded-full border p-2 transition hover:scale-105 ${isLight ? "border-[#7A5A12]/30 bg-white/60" : "border-white/12 bg-black/50"}`}
              />
              <input
                ref={sayInputRef}
                value={draft}
                onChange={(e) => setDraft(e.target.value)}
                maxLength={300}
                aria-label={t("wave9.worldPage.sayAria")}
                placeholder={myName ? t("wave9.worldPage.sayPlaceholderNamed", { name: myName.split(" ")[0] }) : t("wave9.worldPage.sayPlaceholder")}
                className={`bdv-touch-target min-w-0 flex-1 rounded-full border px-4 py-2 text-sm outline-none ${isLight ? "border-[#C9A84C]/50 bg-white/70 text-[#2a1e07] placeholder:text-[#6B5B36]/70 focus:border-[#7A5A12]" : "border-white/12 bg-black/50 text-white placeholder:text-white/50 focus:border-[#d4af37]/60"}`}
                data-testid="world-say-input"
              />
              <button type="submit" className="bdv-touch-box rounded-full bg-[#d4af37] p-2.5 text-black transition hover:scale-105" aria-label={t("wave9.worldPage.sendToRoom")}>
                <Send className="h-4 w-4" />
              </button>
            </form>
          )}

          <div className="ml-auto flex flex-wrap items-center gap-2">
            {voiceNote && <span className={`max-w-xs text-xs font-semibold ${isLight ? "text-[#92600a]" : "text-amber-300"}`}>{voiceNote}</span>}
            {status === "inside" && (
              <button
                type="button"
                onClick={() => setQualityPref((q) => nextQualityPreference(q))}
                data-testid="world-quality-control"
                aria-label={t("wave9.worldPage.qualityAria")}
                title={t("wave9.worldPage.qualityTitle")}
                className={`bdv-touch-target inline-flex items-center gap-2 rounded-full border px-4 py-2 text-sm font-bold transition ${isLight ? "border-[#7A5A12]/30 text-[#6B5B36] hover:text-[#2a1e07]" : "border-white/15 text-white/75 hover:text-white"}`}
              >
                <Gauge className="h-4 w-4" />
                {t("wave9.worldPage.qualityLine", { label: qualityPreferenceLabel(qualityPref) })}
              </button>
            )}
            {status === "inside" && (
              <button
                type="button"
                onClick={toggleViewMode}
                data-testid="world-view-toggle"
                aria-pressed={viewMode === "third"}
                className={`bdv-touch-target inline-flex items-center gap-2 rounded-full border px-4 py-2 text-sm font-bold transition ${isLight ? "border-[#7A5A12]/30 text-[#6B5B36] hover:text-[#2a1e07]" : "border-white/15 text-white/75 hover:text-white"}`}
              >
                <Eye className="h-4 w-4" />
                {viewMode === "third" ? t("wave9.worldPage.thirdPerson") : t("wave9.worldPage.firstPerson")}
              </button>
            )}
            {!isGuest && user && status === "inside" && (
              <button
                type="button"
                onClick={() => toggleStripPanel("char")}
                data-testid="world-change-character"
                aria-expanded={charPanelOpen}
                className={`bdv-touch-target inline-flex items-center gap-2 rounded-full border px-4 py-2 text-sm font-bold transition ${charPanelOpen ? "border-[#d4af37] bg-[#d4af37]/15 text-[#e8c86a]" : isLight ? "border-[#7A5A12]/30 text-[#6B5B36] hover:text-[#2a1e07]" : "border-white/15 text-white/75 hover:text-white"}`}
              >
                <Sparkles className="h-4 w-4" />
                Change character
              </button>
            )}
            {!isGuest && inHall && status === "inside" && (
              <button
                type="button"
                onClick={() => toggleStripPanel("screen")}
                data-testid="world-screen-button"
                aria-expanded={screenPanelOpen}
                className={panelBtnCls(screenPanelOpen)}
              >
                <Tv className="h-4 w-4" />
                {t("wave9.worldPage.screenButton")}
                {stageHolder ? <span className="opacity-70">· {iHoldStage ? t("wave9.worldPage.yourStage") : stageHolder.name}</span> : null}
              </button>
            )}
            {isAdmin && status === "inside" && (
              <button
                type="button"
                onClick={() => toggleStripPanel("host")}
                data-testid="world-host-button"
                aria-expanded={hostPanelOpen}
                className={panelBtnCls(hostPanelOpen)}
              >
                <Shield className="h-4 w-4" />
                Host controls
              </button>
            )}
            {!isGuest && status === "inside" && (
              <>
                {/* The voice modes — Off · Proximity · Lobby · Deafen,
                    in words, right here, no menu digging. Off releases
                    the mic and marks your name plate voice-off for the
                    whole hall; Deafen keeps you in voice, mutes your
                    mic, and marks you deafened. Switching modes never
                    joins voice by itself — Join is still its own act. */}
                <span className={`text-xs font-black uppercase tracking-[0.14em] ${isLight ? "text-[#7A5A12]" : "text-[#e8c86a]"}`}>
                  Voice
                </span>
                <div
                  role="radiogroup"
                  aria-label="Voice mode"
                  data-testid="world-voice-modes"
                  className={`inline-flex items-center gap-1 rounded-full border p-1 ${isLight ? "border-[#7A5A12]/40 bg-black/5" : "border-white/20 bg-white/5"}`}
                >
                  {VOICE_MODES.map((mode) => {
                    const active = voiceSwitch.mode === mode;
                    return (
                      <button
                        key={mode}
                        type="button"
                        role="radio"
                        aria-checked={active}
                        data-testid={`world-voice-mode-${mode}`}
                        onClick={() => setVoiceMode(mode)}
                        className={`bdv-touch-target rounded-full px-3 py-1.5 text-sm font-bold transition ${
                          active
                            ? "bg-[#d4af37] text-black"
                            : isLight
                              ? "text-[#6B5B36] hover:text-[#2a1e07]"
                              : "text-white/60 hover:text-white"
                        }`}
                      >
                        {voiceModeLabels[mode]}
                      </button>
                    );
                  })}
                </div>
                {/* Character voice: your mic, shaped live into the
                    voice of the character you stand as. Default on;
                    off is one tap and remembered — speaking as
                    yourself is always available. The shaping fails
                    open to your raw mic, never to silence. */}
                <button
                  type="button"
                  role="switch"
                  aria-checked={charVoiceOn}
                  aria-label="Character voice"
                  onClick={toggleCharVoice}
                  data-testid="world-character-voice-switch"
                  className={`bdv-touch-target inline-flex items-center gap-2 rounded-full border px-4 py-2 text-sm font-bold transition ${
                    charVoiceOn
                      ? "border-[#d4af37] bg-[#d4af37] text-black hover:scale-105"
                      : isLight
                        ? "border-[#7A5A12]/40 bg-black/5 text-[#6B5B36] hover:text-[#2a1e07]"
                        : "border-white/20 bg-white/5 text-white/60 hover:text-white"
                  }`}
                >
                  <AudioWaveform className="h-4 w-4" />
                  Character voice
                </button>
                <span className={`max-w-[240px] text-[11px] leading-tight ${isLight ? "text-[#6B5B36]" : "text-white/40"}`}>
                  {charVoiceOn
                    ? voiceProfile.id === "neutral"
                      ? "This character has no set voice yet — you sound like yourself."
                      : `You sound like ${voiceProfile.label}.`
                    : "Character voice is off — you sound like yourself."}
                </span>
                {voiceSwitch.mode === "off" && (
                  <span className={`max-w-[240px] text-[11px] leading-tight ${isLight ? "text-[#6B5B36]" : "text-white/40"}`}>
                    You can't hear or be heard here — your name plate shows it. Text still works.
                  </span>
                )}
                {voiceSwitch.mode === "deafen" && (
                  <span className={`max-w-[240px] text-[11px] leading-tight ${isLight ? "text-[#6B5B36]" : "text-white/40"}`}>
                    Deafened — you hear nobody, and your mic is muted. Your name plate shows it.
                  </span>
                )}
                {/* Honest connection state (item 100): while in voice,
                    the footer says how the mesh is actually doing —
                    connecting, connected, or plainly failed with the
                    reason and a retry — instead of silent dead air.
                    Item 63: alone in voice (nobody to connect to) is
                    a room state too — the chip shows the honest quiet
                    caption at any occupant count, mixed rooms
                    included, instead of showing nothing. */}
                {voiceSwitch.inVoice && voiceConnHeadline && (
                  <span
                    data-testid="world-voice-conn-state"
                    data-state={voiceConnSummary.state}
                    className={`inline-flex max-w-xs items-center gap-2 rounded-full border px-4 py-2 text-xs font-bold ${
                      voiceConnSummary.state === "failed" || voiceConnSummary.state === "partial"
                        ? "border-red-400/40 bg-red-500/10 text-red-300"
                        : voiceConnSummary.state === "connected"
                          ? isLight
                            ? "border-emerald-700/30 bg-emerald-600/10 text-emerald-800"
                            : "border-emerald-400/30 bg-emerald-500/10 text-emerald-300"
                          : isLight
                            ? "border-[#7A5A12]/30 bg-black/5 text-[#6B5B36]"
                            : "border-white/15 bg-white/5 text-white/60"
                    }`}
                  >
                    {voiceConnHeadline}
                  </span>
                )}
                {voiceSwitch.inVoice && voiceConnSummary.failed > 0 && (
                  <button
                    type="button"
                    onClick={retryFailedVoicePeers}
                    data-testid="world-voice-retry"
                    className="bdv-touch-target inline-flex items-center gap-2 rounded-full bg-[#d4af37] px-4 py-2 text-sm font-bold text-black transition hover:scale-105"
                  >
                    Retry connection
                  </button>
                )}
                {hostMuted && !voiceSwitch.inVoice && (
                  <span className="inline-flex items-center gap-2 rounded-full border border-red-400/40 bg-red-500/10 px-4 py-2 text-sm font-bold text-red-300" data-testid="world-host-muted-badge">
                    <MicOff className="h-4 w-4" /> Muted by the host
                  </span>
                )}
                {voiceSwitch.mode !== "off" && !voiceSwitch.inVoice && !hostMuted && (
                  <button type="button" onClick={joinVoice} disabled={voiceBusy} className="bdv-touch-target inline-flex items-center gap-2 rounded-full bg-[#d4af37] px-4 py-2 text-sm font-bold text-black transition hover:scale-105 disabled:opacity-50">
                    {voiceBusy ? <Loader2 className="h-4 w-4 animate-spin" /> : <Mic className="h-4 w-4" />}
                    Join voice
                  </button>
                )}
                {voiceSwitch.inVoice && voiceSwitch.mode === "deafen" && (
                  <>
                    <span className={`inline-flex items-center gap-2 rounded-full border px-4 py-2 text-sm font-bold ${isLight ? "border-[#476b8a]/40 bg-[#476b8a]/10 text-[#476b8a]" : "border-[#a9c3d9]/40 bg-[#a9c3d9]/10 text-[#a9c3d9]"}`} data-testid="world-deafened-chip">
                      <MicOff className="h-4 w-4" /> Deafened — mic muted
                    </span>
                    <button type="button" onClick={leaveVoice} className={`bdv-touch-target inline-flex items-center gap-2 rounded-full border px-4 py-2 text-sm font-bold transition ${isLight ? "border-[#7A5A12]/30 text-[#6B5B36] hover:text-[#2a1e07]" : "border-white/15 text-white/75 hover:text-white"}`}>
                      <PhoneOff className="h-4 w-4" /> Leave voice
                    </button>
                  </>
                )}
                {voiceSwitch.inVoice && voiceSwitch.mode !== "deafen" && (
                  <>
                    <button type="button" onClick={toggleMute} className={`bdv-touch-target inline-flex items-center gap-2 rounded-full px-4 py-2 text-sm font-bold transition ${muted ? "bg-red-500/20 text-red-200 border border-red-400/40" : isLight ? "bg-black/5 text-[#2a1e07] border border-[#7A5A12]/30" : "bg-white/10 text-white border border-white/15"}`}>
                      {muted ? <MicOff className="h-4 w-4" /> : <Mic className="h-4 w-4" />}
                      {muted ? "Muted" : "Mic live"}
                    </button>
                    <button type="button" onClick={leaveVoice} className={`bdv-touch-target inline-flex items-center gap-2 rounded-full border px-4 py-2 text-sm font-bold transition ${isLight ? "border-[#7A5A12]/30 text-[#6B5B36] hover:text-[#2a1e07]" : "border-white/15 text-white/75 hover:text-white"}`}>
                      <PhoneOff className="h-4 w-4" /> Leave voice
                    </button>
                    <span className={`hidden text-[11px] lg:inline ${isLight ? "text-[#6B5B36]" : "text-white/40"}`}>
                      {voiceSwitch.mode === "lobby"
                        ? "Lobby voice — everyone in this room, near or far."
                        : "Voice is by distance — walk up to talk."}
                    </span>
                  </>
                )}
              </>
            )}
            {isGuest && status === "inside" && (
              /* Guest honesty (access lockdown Lane 3, AUDIT §3.4): voice
                 enforcement is already total — guests never see the voice
                 controls above — but nothing explained that voice exists
                 and is members-only. This disabled-looking chip sits in
                 the voice row's place and links to sign-in. */
              <Link
                href="/login?next=/world"
                data-testid="world-guest-voice-chip"
                className={`bdv-touch-target inline-flex items-center gap-2 rounded-full border px-4 py-2 text-sm font-bold opacity-70 transition ${isLight ? "border-[#7A5A12]/40 bg-black/5 text-[#6B5B36]" : "border-white/20 bg-white/5 text-white/60"}`}
              >
                <MicOff className="h-4 w-4" />
                Voice is for members — sign in to talk
              </Link>
            )}
            {xrSupported ? (
              <button type="button" onClick={enterVr} className="bdv-touch-target inline-flex items-center gap-2 rounded-full border border-[#d4af37]/50 bg-[#d4af37]/10 px-4 py-2 text-sm font-bold text-[#e8c86a] transition hover:bg-[#d4af37]/20">
                <Glasses className="h-4 w-4" /> {t("wave9.worldPage.enterVr")}
              </button>
            ) : xrSupported === false ? (
              <span className={`text-[11px] ${isLight ? "text-[#6B5B36]" : "text-white/40"}`}>
                {xrNote ?? t("wave9.worldPage.noVrHeadset")}
              </span>
            ) : null}
          </div>
        </div>
      </footer>
      )}
    </div>
  );
}
