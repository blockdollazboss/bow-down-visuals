import { apiErrorMessage } from "../../lib/api-error";
import {
  Component,
  Suspense,
  lazy,
  useEffect,
  useMemo,
  useState,
  type ReactNode,
} from "react";
import { Link, Router } from "wouter";
import { memoryLocation } from "wouter/memory-location";
import {
  X, Loader2, Crown, Users,
  Gift, Flame, LogIn, DoorOpen,
} from "lucide-react";
import { useAuth } from "@/contexts/AuthContext";
import { useTranslation } from "react-i18next";
import type { PalaceStation } from "@/lib/world/stations";
import type { PanelPayload } from "@/lib/world/panel-payload";
import { parsePanelPayloadFor } from "@/lib/world/panel-payload";
import {
  resolveStationPanel,
  editorStepthroughSearch,
  stationName,
  stationTagline,
} from "@/lib/world/station-panel";
import {
  NativeLoadingState,
  NativePlaceholder,
  TransferFooter,
  NowPlayingCard,
  useShelfPlayer,
  type ShelfPlayerController,
} from "@/components/world/native";
import { creatorSlugFromRoomId } from "@/lib/world/palace-layout";
import type { PalaceDirectoryEntry, WorldJukeboxState } from "@/lib/world/world-client";
import { fetchPublicCourt, type CourtMember } from "@/lib/royal-court";
import { GUEST_SIGN_IN_HREF } from "@/lib/world/guest-honest";
import { presenceCountText } from "@/lib/world/presence-label";

/* ─── StationPanel — the palace's doors, opened ──────────────────────
   A door-station's panel under registry v2 (NATIVE-PLAN §3.0): a
   station NEVER mounts a website page component. Opening a station
   resolves through `resolveStationPanel` to exactly one of: the
   guest pitch (members-only door, guest walker), a native surface
   (its pattern's instrument, framed by the standard transfer
   footer), one of the six world-native custom panels, or (the one
   heavy desk) the step-through. The old in-panel page router is
   GONE (plan Step 8): no target, link, or custom panel can mount a
   website page in here anymore — the website is reachable only
   through the explicit transfer doors (the footer peek, the
   standing switch in the world chrome). Guests at a members-only
   door get the pitch and the sign-in ask — sign-in itself
   deliberately lives on the site, not in a 3D panel (the plan's
   phishing-hygiene refusal). */

/** What the panel is showing: a station. (The bare-page target
 *  kind died with the in-panel router at Step 8.) The optional
 *  payload (Stack-100 #2 item 97, lib/world/panel-payload) is the
 *  handoff context a panel swap carries — a template/state
 *  reference the opening desk defensively parses for its own
 *  station id and prefills from; absent or garbage, the desk
 *  opens blank exactly as it always has. */
export type StationPanelTarget = {
  kind: "station";
  station: PalaceStation;
  payload?: PanelPayload | null;
};

export interface StationPanelProps {
  target: StationPanelTarget;
  isLight: boolean;
  isGuest: boolean;
  onClose: () => void;
  /* The Kingdom Board's data + the room the walker stands in. */
  directory: PalaceDirectoryEntry[];
  currentRoomId: string;
  /** The King's daily moment line (Ring 3) for the Kingdom Board's
   *  "Today at the palace" block — the page builds it from the
   *  hall's standing kingMoment state. Null/absent = no court
   *  stands; the block renders exactly as before. */
  kingLine?: string | null;
  /* The Music Hall jukebox: the room's state, the last refusal in
     plain words, and the transport intents (the client enforces
     the room's rules; the server re-verifies). */
  jukebox: WorldJukeboxState | null;
  jukeboxDenied: string | null;
  myPeerId: string | null;
  isAdmin: boolean;
  /** The creator's most recent editor project, resolved by the
   *  page when the editor door opens: the step-through seeds the
   *  editor's location with ?project=<id> so it opens where they
   *  left off. Null (or still loading) → the editor opens fresh. */
  editorProjectId?: string | null;
  /** A party summons (program 2.23): the walker landed on a
   *  /world?party=CODE invite; the page verified the table against
   *  the server and threads the result here for the Marble Table.
   *  Null when this visit carries no invite. */
  partyInvite?: { code: string; room: import("@/lib/world/games-lobby").PartyOpenRoom | null } | null;
  /** The Kingdom Board's party-tables Join (program 2.23): the
   *  board names a table off the server's open-rooms rail and the
   *  page seats the walker through the same summons machinery a
   *  /world?party=CODE landing uses. Optional — hosts without it
   *  leave the board's tables look-only. */
  onJoinPartyTable?: (room: import("@/lib/world/games-lobby").PartyOpenRoom) => void;
  /** The Create desks' Send-to-the-editor chip: step through to the
   *  Visual Vibes editor station (the page swaps the panel target;
   *  the step-through's newest-project seed resolves on open, and
   *  the desk has just saved its result as that project). Optional —
   *  hosts without an editor door simply don't offer the chip. */
  onOpenEditorStation?: () => void;
  /** World Ring 2 (2.20): open another station's panel in-world by
   *  registry id — the Quest Board's "Go do it" rides this to the
   *  desk that performs the quest (the same panel-swap the Create
   *  desks' editor chip uses, generalized). Optional — hosts
   *  without it leave quest actions as explicit transfers. The
   *  optional payload (Stack-100 #2 item 97) carries a handoff's
   *  template/state reference into the opening desk. */
  onOpenStation?: (stationId: string, payload?: PanelPayload | null) => void;
  /** The Palace Calendar's walk (3.9): carry the walker into the
   *  named room — a palace room id, or a creator room
   *  ("creator:<slug>", which the page walks through its doorway
   *  transfer). Optional — hosts without it leave the Kingdom
   *  Board's calendar look-only. */
  onEnterRoom?: (roomId: string) => void;
  /** Creator Rooms (Ring 2, 3.5): the Courtyard arch panel's pick —
   *  the page registers the room's floor plan, dresses the scene
   *  and runs the doorway transfer. Optional — a host without it
   *  leaves the directory as a look-only board. */
  onEnterCreatorRoom?: (slug: string) => void;
  /** The signed-in walker's own profile slug — the arch panel
   *  pins "Your room" first when it matches a listed room. */
  mySlug?: string | null;
  /** Creator Room dressing (Ring 4): the room's host changed its
   *  dressing from the in-room picker — the page drops its cached
   *  room read and re-dresses the scene. Optional — a host
   *  without it leaves the pick saved server-side, worn on the
   *  next entry. */
  onRoomDressingChanged?: (slug: string) => void;
  onJukeboxAdd: (trackId: string) => void;
  onJukeboxPlayPause: (playing: boolean) => void;
  onJukeboxSkip: () => void;
  onJukeboxRemove: (entryId: string) => void;
  /* The Shelf player (NATIVE-PLAN §3.2): THE one in-world personal
     player, in the jukebox's prop shape — a world page that wants
     playback to survive the panel closing may hoist useShelfPlayer
     and pass its controller in here; otherwise the host owns one
     for the panel's life and every native surface in it (the
     Listening Booth today, the Charts board's Play next) plays
     through the same instance. */
  shelfPlayer?: ShelfPlayerController;
}

/* The King's own Front Row is the Royal Court Chamber's standing
   gallery (the same public court the hall's stage honors read). */
const KING_COURT_SLUG = "thy-cheat-code";

/* The step-through's editor surface — the ONE website workbench
   the palace mounts, full-screen inside /world under the owner's
   step-through ruling (never a panel page; see StepThroughEditor
   below). The old in-panel page router (PANEL_PAGES + PanelRouter
   + the miss card) was deleted at plan Step 8. */
const PanelEditor = lazy(() => import("@/pages/video-editor"));

/* ─── Per-desk lazy doors (world-perf round 2, stack1200) ──────
   Round 1 moved the whole panel behind one lazy door, so a first
   station open fetched every desk at once. The heavy desks now
   ride their OWN chunks behind these doors: opening one station
   fetches only its desk (plus the shared frame that stays in this
   module — the sheet, the in-file boards, the kit). Ranked by
   rendered weight in the round-1 panel chunk and split where a
   desk serves one station (or one station stack) and stands
   independent of the panel's own state. Round 2 left the small
   doors (PacksDesk, SeasonMarksWall) and the frame kit static;
   round 4 (below) re-measured and reversed the two small-door
   calls — PacksDesk's own 8,474 B hid its EmbeddedCheckout +
   react-stripe chain (22,938 raw of frame), and SeasonMarksWall
   carries the CrownsChamber chain — so they take doors too. */
const PostOfficeDesk = lazy(() => import("@/components/world/native/SocialDesk").then((m) => ({ default: m.PostOfficeDesk })));
const CommunityHallBoard = lazy(() => import("@/components/world/native/SocialDesk").then((m) => ({ default: m.CommunityHallBoard })));
const ExploreDesk = lazy(() => import("@/components/world/native/SocialWave2").then((m) => ({ default: m.ExploreDesk })));
const ShortsDesk = lazy(() => import("@/components/world/native/ShortsDesk").then((m) => ({ default: m.ShortsDesk })));
const MyProfileDesk = lazy(() => import("@/components/world/native/SocialWave2").then((m) => ({ default: m.MyProfileDesk })));
/* Fan Art review (Stack 50 Wave 6, B6-02): the artist-setup
   review desk itself, mounted whole — it is self-contained and
   rides the free lib/profile-website rails. */
const FanArtReviewDesk = lazy(() => import("@/components/artist/FanArtReviewDesk"));
/* Unlock Gates (Stack 50 Wave 6, B6-04): the Promote page's
   creator panel itself, mounted whole — self-contained, on the
   free /api/promote/unlock-gates rails. */
const UnlockGatesPanel = lazy(() => import("@/components/promote/UnlockGatesPanel").then((m) => ({ default: m.UnlockGatesPanel })));
const ResultsWallPanel = lazy(() => import("@/components/promote/ResultsWallPanel").then((m) => ({ default: m.ResultsWallPanel })));
const ViralSpikeKitPanel = lazy(() => import("@/components/promote/ViralSpikeKitPanel").then((m) => ({ default: m.ViralSpikeKitPanel })));
const WidgetsDeskPanel = lazy(() => import("@/components/promote/WidgetsDeskPanel").then((m) => ({ default: m.WidgetsDeskPanel })));
const StreamOverlaysPanel = lazy(() => import("@/components/promote/StreamOverlaysPanel").then((m) => ({ default: m.StreamOverlaysPanel })));
const GroupsDesk = lazy(() => import("@/components/world/native/GroupsDesk").then((m) => ({ default: m.GroupsDesk })));
const EventsDesk = lazy(() => import("@/components/world/native/EventsDesk").then((m) => ({ default: m.EventsDesk })));
const CollabsDesk = lazy(() => import("@/components/world/native/CollabsDesk").then((m) => ({ default: m.CollabsDesk })));
const FeatureVerseDesk = lazy(() => import("@/components/world/native/FeatureVerseDesk").then((m) => ({ default: m.FeatureVerseDesk })));
const HashtagDesk = lazy(() => import("@/components/world/native/HashtagDesk").then((m) => ({ default: m.HashtagDesk })));
const DiscoveryBrowseDesk = lazy(() => import("@/components/world/native/DiscoveryBrowseDesk").then((m) => ({ default: m.DiscoveryBrowseDesk })));
const ChooseArtistDesk = lazy(() => import("@/components/world/native/ChooseArtistDesk").then((m) => ({ default: m.ChooseArtistDesk })));
const ProductGiftSendDesk = lazy(() => import("@/components/world/native/ProductGiftingDesk").then((m) => ({ default: m.ProductGiftSendDesk })));
const ProductGiftsDesk = lazy(() => import("@/components/world/native/ProductGiftingDesk").then((m) => ({ default: m.ProductGiftsDesk })));
const ScenesDesk = lazy(() => import("@/components/world/native/ScenesDesk").then((m) => ({ default: m.ScenesDesk })));
const ShowcaseDesk = lazy(() => import("@/components/world/native/ShowcaseDesk").then((m) => ({ default: m.ShowcaseDesk })));
const GrantsDesk = lazy(() => import("@/components/world/native/GrantsDesk").then((m) => ({ default: m.GrantsDesk })));
/* Stack-50 world-social: the Stories desk + Trending Topics
   board in the Community Hall stack, and the Fan Collection
   desk at the My Studio board. Lazy like every stacked desk. */
const StoriesDesk = lazy(() => import("@/components/world/native/StoriesDesk").then((m) => ({ default: m.StoriesDesk })));
const TrendingTopicsDesk = lazy(() => import("@/components/world/native/TrendingTopicsDesk").then((m) => ({ default: m.TrendingTopicsDesk })));
const CollectionDesk = lazy(() => import("@/components/world/native/CollectionDesk").then((m) => ({ default: m.CollectionDesk })));
const TakeoversDesk = lazy(() => import("@/components/world/native/TakeoversDesk").then((m) => ({ default: m.TakeoversDesk })));
const LlcDesk = lazy(() => import("@/components/world/native/LlcDesk").then((m) => ({ default: m.LlcDesk })));
const CopyrightDesk = lazy(() => import("@/components/world/native/CopyrightDesk").then((m) => ({ default: m.CopyrightDesk })));
const BrandCalculatorDesk = lazy(() => import("@/components/world/native/BrandCalculatorDesk").then((m) => ({ default: m.BrandCalculatorDesk })));
const FreeToolsGuestDesk = lazy(() => import("@/components/world/native/FreeToolsGuestDesk").then((m) => ({ default: m.FreeToolsGuestDesk })));
const GamesPanel = lazy(() => import("@/components/world/native/GamesPanels").then((m) => ({ default: m.GamesPanel })));
const CreatorRoomsDirectory = lazy(() => import("@/components/world/native/CreatorRooms").then((m) => ({ default: m.CreatorRoomsDirectory })));
const CreatorRoomStation = lazy(() => import("@/components/world/native/CreatorRooms").then((m) => ({ default: m.CreatorRoomStation })));
const ChartsBoard = lazy(() => import("@/components/world/native/boards/ChartsBoard").then((m) => ({ default: m.ChartsBoard })));
const EarningsBoard = lazy(() => import("@/components/world/native/boards/EarningsBoard").then((m) => ({ default: m.EarningsBoard })));
const StudioBoard = lazy(() => import("@/components/world/native/boards/StudioBoard").then((m) => ({ default: m.StudioBoard })));
const JewelryBench = lazy(() => import("@/components/world/native/JewelryBench").then((m) => ({ default: m.JewelryBench })));
const SmartCardsStand = lazy(() => import("@/components/world/native/SmartCardsStand").then((m) => ({ default: m.SmartCardsStand })));
const MerchBench = lazy(() => import("@/components/world/native/MerchBench").then((m) => ({ default: m.MerchBench })));
const AccountDesk = lazy(() => import("@/components/world/native/TailDesks").then((m) => ({ default: m.AccountDesk })));
const AccountSettingsDesk = lazy(() => import("@/components/world/native/AccountSettingsDesk").then((m) => ({ default: m.AccountSettingsDesk })));
const ThemePacksWorldDesk = lazy(() => import("@/components/world/native/ThemePacksWorldDesk").then((m) => ({ default: m.ThemePacksWorldDesk })));
const AcademyDesk = lazy(() => import("@/components/world/native/AcademyDesk").then((m) => ({ default: m.AcademyDesk })));
const AnalyticsDesk = lazy(() => import("@/components/world/native/AnalyticsDesk").then((m) => ({ default: m.AnalyticsDesk })));
const BriefDesk = lazy(() => import("@/components/world/native/BriefDesk").then((m) => ({ default: m.BriefDesk })));
const SocialProofDesk = lazy(() => import("@/components/world/native/SocialProofDesk").then((m) => ({ default: m.SocialProofDesk })));
const DjDesk = lazy(() => import("@/components/world/native/DjDesk").then((m) => ({ default: m.DjDesk })));
const SavedDesk = lazy(() => import("@/components/world/native/SavedDesk").then((m) => ({ default: m.SavedDesk })));
const LibraryDesk = lazy(() => import("@/components/world/native/LibraryDesk").then((m) => ({ default: m.LibraryDesk })));
const PurchasesDesk = lazy(() => import("@/components/world/native/PurchasesDesk").then((m) => ({ default: m.PurchasesDesk })));
const SetlistDesk = lazy(() => import("@/components/world/native/SetlistDesk").then((m) => ({ default: m.SetlistDesk })));
const TourDesk = lazy(() => import("@/components/world/native/TourDesk").then((m) => ({ default: m.TourDesk })));
const PublishDesk = lazy(() => import("@/components/world/native/PublishDesk").then((m) => ({ default: m.PublishDesk })));
const TemplatesDesk = lazy(() => import("@/components/world/native/TemplatesDesk").then((m) => ({ default: m.TemplatesDesk })));
const RemixDesk = lazy(() => import("@/components/world/native/RemixDesk").then((m) => ({ default: m.RemixDesk })));
const RepurposeDesk = lazy(() => import("@/components/world/native/RepurposeDesk").then((m) => ({ default: m.RepurposeDesk })));
const AutoClipperDesk = lazy(() => import("@/components/world/native/AutoClipperDesk").then((m) => ({ default: m.AutoClipperDesk })));
const VideoStudioDesk = lazy(() => import("@/components/world/native/VideoStudioDesk").then((m) => ({ default: m.VideoStudioDesk })));
const CatalogImportDesk = lazy(() => import("@/components/world/native/CatalogImportDesk").then((m) => ({ default: m.CatalogImportDesk })));
const TeamDesk = lazy(() => import("@/components/world/native/TeamDesk").then((m) => ({ default: m.TeamDesk })));
const TeamSeatsDesk = lazy(() => import("@/components/world/native/TeamSeatsDesk").then((m) => ({ default: m.TeamSeatsDesk })));
const MoveHomeDesk = lazy(() => import("@/components/world/native/MoveHomeDesk").then((m) => ({ default: m.MoveHomeDesk })));
const IdentitySetsDesk = lazy(() => import("@/components/world/native/IdentitySetsDesk").then((m) => ({ default: m.IdentitySetsDesk })));
const WebsiteBuilderDesk = lazy(() => import("@/components/world/native/WebsiteBuilderDesk").then((m) => ({ default: m.WebsiteBuilderDesk })));
const AdminDesk = lazy(() => import("@/components/world/native/AdminDesk").then((m) => ({ default: m.AdminDesk })));
const GiveawayContestsDesk = lazy(() => import("@/components/world/native/TailDesks").then((m) => ({ default: m.GiveawayContestsDesk })));
const JackpotDesk = lazy(() => import("@/components/world/native/TailDesks").then((m) => ({ default: m.JackpotDesk })));
const WinnersCirclePanel = lazy(() => import("@/components/world/native/WinnersCirclePanel").then((m) => ({ default: m.WinnersCirclePanel })));
const CourtGatheringBlock = lazy(() => import("@/components/world/native/CourtGatheringBlock").then((m) => ({ default: m.CourtGatheringBlock })));
const BeatsDesk = lazy(() => import("@/components/world/native/BeatsDesk").then((m) => ({ default: m.BeatsDesk })));
/* The pattern families round 1 believed rode the /world chunk:
   that was bundler homing, not an eager need — in the panel's own
   graph they are the heaviest remaining static web (the Create
   desks, the Shop stands, the Business desks, the Listening
   booth), so they take the same doors. One pattern each, props
   only — as independent as the desks above. */
const CreateDeskPanel = lazy(() => import("@/components/world/native/CreateDeskPanel").then((m) => ({ default: m.CreateDeskPanel })));
const ShopStand = lazy(() => import("@/components/world/native/ShopStands").then((m) => ({ default: m.ShopStand })));
const ListeningBooth = lazy(() => import("@/components/world/native/ListeningBooth").then((m) => ({ default: m.ListeningBooth })));
const BrandingKitDesk = lazy(() => import("@/components/world/native/BusinessDesks").then((m) => ({ default: m.BrandingKitDesk })));
const PressKitDesk = lazy(() => import("@/components/world/native/BusinessDesks").then((m) => ({ default: m.PressKitDesk })));
const PromoteDesk = lazy(() => import("@/components/world/native/BusinessDesks").then((m) => ({ default: m.PromoteDesk })));
const LabelPitchDesk = lazy(() => import("@/components/world/native/LabelPitchDesk").then((m) => ({ default: m.LabelPitchDesk })));
const EmailListDesk = lazy(() => import("@/components/world/native/EmailListDesk").then((m) => ({ default: m.EmailListDesk })));
const InterviewDesk = lazy(() => import("@/components/world/native/InterviewDesk").then((m) => ({ default: m.InterviewDesk })));
const TrendsDesk = lazy(() => import("@/components/world/native/TrendsDesk").then((m) => ({ default: m.TrendsDesk })));
const TrendsRadarDesk = lazy(() => import("@/components/world/native/TrendsRadarDesk").then((m) => ({ default: m.TrendsRadarDesk })));
/* Stack 300 world parity (Lane B items 7–12): the six benches —
   four stacked at the Hook Desk (Caption Styler, Randomizer,
   Comment-to-Video, Lyric Stories), two at the My Studio board
   (Dream Collab, Link To Hit). Lazy like every stacked bench. */
const CaptionStylerBench = lazy(() => import("@/components/world/native/CaptionStylerBench").then((m) => ({ default: m.CaptionStylerBench })));
const AiInterviewBench = lazy(() => import("@/components/world/native/HookLabBenches").then((m) => ({ default: m.AiInterviewBench })));
const OpeningsBench = lazy(() => import("@/components/world/native/HookLabBenches").then((m) => ({ default: m.OpeningsBench })));
const DiagnosticsBenches = lazy(() => import("@/components/world/native/HookLabBenches").then((m) => ({ default: m.DiagnosticsBenches })));
const RandomizerBench = lazy(() => import("@/components/world/native/RandomizerBench").then((m) => ({ default: m.RandomizerBench })));
const CommentToVideoBench = lazy(() => import("@/components/world/native/CommentToVideoBench").then((m) => ({ default: m.CommentToVideoBench })));
const LyricStoriesBench = lazy(() => import("@/components/world/native/LyricStoriesBench").then((m) => ({ default: m.LyricStoriesBench })));
const DreamCollabBench = lazy(() => import("@/components/world/native/DreamCollabBench").then((m) => ({ default: m.DreamCollabBench })));
const LinkToHitBench = lazy(() => import("@/components/world/native/LinkToHitBench").then((m) => ({ default: m.LinkToHitBench })));
/* Stack 400 world parity (census B-06 + B-08): the Avatar
   Presenter bench inside the Video Desk stack, and the Chat
   Speak bench at the My Studio board (the in-World
   Thy/operator surface). Lazy like every stacked bench. */
const AvatarPresenterBench = lazy(() => import("@/components/world/native/AvatarPresenterBench").then((m) => ({ default: m.AvatarPresenterBench })));
const ChatSpeakBench = lazy(() => import("@/components/world/native/ChatSpeakBench").then((m) => ({ default: m.ChatSpeakBench })));
const TranslatorBench = lazy(() => import("@/components/world/native/TranslatorBench").then((m) => ({ default: m.TranslatorBench })));
const LyricVideoBench = lazy(() => import("@/components/world/native/LyricVideoBench").then((m) => ({ default: m.LyricVideoBench })));
const PromoClipBench = lazy(() => import("@/components/world/native/PromoClipBench").then((m) => ({ default: m.PromoClipBench })));
const MediaImportBench = lazy(() => import("@/components/world/native/MediaImportBench").then((m) => ({ default: m.MediaImportBench })));/* Stack 400 world parity (census B-18): the Wave9 family's
   eight benches — Structure + Lyrics stacked at the Song
   Desk, Beats / Recipes / Background charge / Direct /
   Camera / Director stacked at the Video Desk. Lazy like
   every stacked bench. */
const Wave9StructureBench = lazy(() => import("@/components/world/native/Wave9SongBenches").then((m) => ({ default: m.Wave9StructureBench })));
const Wave9LyricsBench = lazy(() => import("@/components/world/native/Wave9SongBenches").then((m) => ({ default: m.Wave9LyricsBench })));
const Wave9BeatsBench = lazy(() => import("@/components/world/native/Wave9VideoBenches").then((m) => ({ default: m.Wave9BeatsBench })));
const Wave9TemplatesBench = lazy(() => import("@/components/world/native/Wave9VideoBenches").then((m) => ({ default: m.Wave9TemplatesBench })));
const Wave9BgChargeBench = lazy(() => import("@/components/world/native/Wave9VideoBenches").then((m) => ({ default: m.Wave9BgChargeBench })));
const Wave9DirectBench = lazy(() => import("@/components/world/native/Wave9VideoBenches").then((m) => ({ default: m.Wave9DirectBench })));
const Wave9CameraBench = lazy(() => import("@/components/world/native/Wave9VideoBenches").then((m) => ({ default: m.Wave9CameraBench })));
const Wave9DirectorBench = lazy(() => import("@/components/world/native/Wave9VideoBenches").then((m) => ({ default: m.Wave9DirectorBench })));/* Stack 400 world parity (census B-19): the Wave8 singles —
   the Hook Rewriter + Styled Caption Burn-in at the Hook
   Desk, the Highlight Auto-Editor + Ad-Lib Generator at the
   My Studio board, the Media Kit Builder at the Press Kit
   desk, and the Calendar Auto-Fill with the Scheduler family
   in the Promote Room. Lazy like every stacked bench. */
const HookRewriterBench = lazy(() => import("@/components/world/native/Wave8HookBenches").then((m) => ({ default: m.HookRewriterBench })));
const CaptionBurnBench = lazy(() => import("@/components/world/native/Wave8HookBenches").then((m) => ({ default: m.CaptionBurnBench })));
const HighlightsBench = lazy(() => import("@/components/world/native/Wave8RepurposeBenches").then((m) => ({ default: m.HighlightsBench })));
const AdLibBench = lazy(() => import("@/components/world/native/Wave8MusicBenches").then((m) => ({ default: m.AdLibBench })));
const MediaKitBench = lazy(() => import("@/components/world/native/Wave8BusinessBenches").then((m) => ({ default: m.MediaKitBench })));
const CalendarAutofillBench = lazy(() => import("@/components/world/native/Wave8BusinessBenches").then((m) => ({ default: m.CalendarAutofillBench })));
/* Stack 400 world parity (Lane B items 9, 10, 13, 14, 22):
   the Social Kit bench in the Post Office family, the Deal
   Matcher + Sponsor Read + Invoice + One-Sheet benches at the
   Get Paid board, and the Content Calendar + Stock benches at
   the My Studio board beside Publish. Lazy like every bench. */
const SocialKitBench = lazy(() => import("@/components/world/native/SocialKitBench").then((m) => ({ default: m.SocialKitBench })));
const DealMatchBench = lazy(() => import("@/components/world/native/BusinessBenches").then((m) => ({ default: m.DealMatchBench })));
const SponsorReadBench = lazy(() => import("@/components/world/native/BusinessBenches").then((m) => ({ default: m.SponsorReadBench })));
const InvoiceBench = lazy(() => import("@/components/world/native/BusinessBenches").then((m) => ({ default: m.InvoiceBench })));
const OneSheetBench = lazy(() => import("@/components/world/native/BusinessBenches").then((m) => ({ default: m.OneSheetBench })));
const ContentCalendarBench = lazy(() => import("@/components/world/native/BusinessBenches").then((m) => ({ default: m.ContentCalendarBench })));
const StockBench = lazy(() => import("@/components/world/native/BusinessBenches").then((m) => ({ default: m.StockBench })));

/* ─── Round-4 doors (world-perf round 4, stack1200) ─────────────
   After round 3 the frame still statically carried every block
   that renders for exactly ONE custom panel (or one click inside
   one): the Treasury's drop card + catalog and quest widget +
   depths, the Kingdom Board's blocks (with the calendar block
   and the Pitch & Fix board riding inside), the Front Row's
   portrait card (with its tip rail and the money-desks-2 lib),
   the Packs desk (with the Stripe checkout chain), the Season
   Marks wall (with the Crowns chamber), and the Music Hall
   jukebox panel itself — extracted verbatim to native/
   JukeboxPanel.tsx with its listening-party section and their
   shelf/streaming chains. Each now rides its own chunk behind
   the same DeskDoor; the in-file sections that host them (the
   Treasury, the Kingdom Board, the Front Row gallery) stay in
   the frame, only their one-station blocks moved out. */
const DailyDropCard = lazy(() => import("@/components/DailyDropCard").then((m) => ({ default: m.DailyDropCard })));
const DailyDropCatalog = lazy(() => import("@/components/world/native/DailyDropCatalog").then((m) => ({ default: m.DailyDropCatalog })));
const QuestsWidget = lazy(() => import("@/components/QuestsWidget"));
const TreasuryQuestDepths = lazy(() => import("@/components/world/native/TreasuryQuestDepths").then((m) => ({ default: m.TreasuryQuestDepths })));
const KingdomBoardBlocks = lazy(() => import("@/components/world/native/KingdomBoardBlocks").then((m) => ({ default: m.KingdomBoardBlocks })));
const PortraitCard = lazy(() => import("@/components/world/native/PortraitCard").then((m) => ({ default: m.PortraitCard })));
const PacksDesk = lazy(() => import("@/components/world/native/PacksDesk").then((m) => ({ default: m.PacksDesk })));
const SeasonMarksWall = lazy(() => import("@/components/world/native/SeasonMarksWall").then((m) => ({ default: m.SeasonMarksWall })));
const JukeboxPanel = lazy(() => import("@/components/world/native/JukeboxPanel"));

import { PanelBoundary } from "@/components/world/panel-boundary";

/* The Suspense door a lazy desk renders behind: while its chunk
   lands, the desk's own loading state stands in its place — the
   house "Opening the desk…" line, never a blank hole or a fake
   empty (the empty-lie rule). */
function DeskDoor({ isLight, children }: { isLight: boolean; children: ReactNode }) {
  return <Suspense fallback={<NativeLoadingState isLight={isLight} />}>{children}</Suspense>;
}

/* The step-through editor, seeded with its deep link: inside the
   palace there is no real /video-editor URL, so the editor mounts
   under a memory router standing at /video-editor — its useSearch
   reads the seeded ?project= exactly as it reads the site's. When
   the resolved project lands a beat after the door opens, the seed
   updates in place and the editor's own load effect picks it up. */
function StepThroughEditor({
  projectId,
  preset,
  shortSeed,
}: {
  projectId: string | null;
  preset?: { param: "fx" | "textstyle" | "transition" | "remix"; slug: string } | null;
  shortSeed?: { mode: "duet" | "stitch" | "sound"; id: string } | null;
}) {
  const search = editorStepthroughSearch(projectId, preset ?? null, shortSeed ?? null);
  const loc = useMemo(
    () => memoryLocation({ path: "/video-editor", searchPath: search }),
    [search],
  );
  return (
    <Router hook={loc.hook}>
      <PanelEditor />
    </Router>
  );
}

/* ─── The guest pitch ────────────────────────────────────────────────
   A members-only door, met by a guest: the name, the pitch, and
   the sign-in ask. Sign-in itself is never rendered inside the
   palace (plan §3 — phishing hygiene), so the ask points at the
   site's own door. */
function GuestPitch({ station, isLight }: { station: PalaceStation; isLight: boolean }) {
  const { t } = useTranslation();
  return (
    <div className="flex flex-col items-center gap-3 px-4 py-8 text-center">
      <LogIn className="h-7 w-7 text-[#d4af37]" />
      <p className={`max-w-md text-sm ${isLight ? "text-[#6B5B36]" : "text-white/60"}`}>
        {stationTagline(t, station)} {t("worldStationPanel.panel.guestPitchMembers")}
      </p>
      <Link
        href={GUEST_SIGN_IN_HREF}
        className="inline-flex items-center gap-2 rounded-full bg-[#d4af37] px-5 py-2 text-sm font-bold text-black transition hover:scale-105 bdv-touch-target"
      >
        <LogIn className="h-4 w-4" /> {t("worldStationPanel.panel.guestSignIn")}
      </Link>
      <p className={`max-w-sm text-[11px] ${isLight ? "text-[#6B5B36]" : "text-white/40"}`}>
        {t("worldStationPanel.panel.guestSignInNote")}
      </p>
    </div>
  );
}

/* ─── Custom panels: world-native, real data ───────────────────────── */

function KingdomBoard({
  directory,
  currentRoomId,
  isLight,
  isGuest,
  kingLine,
  onJoinPartyTable,
  onEnterRoom,
  onOpenStation,
}: {
  directory: PalaceDirectoryEntry[];
  currentRoomId: string;
  isLight: boolean;
  isGuest: boolean;
  kingLine?: string | null;
  onJoinPartyTable?: (room: import("@/lib/world/games-lobby").PartyOpenRoom) => void;
  onEnterRoom?: (roomId: string) => void;
  onOpenStation?: (stationId: string) => void;
}) {
  const { t } = useTranslation();
  if (directory.length === 0) {
    return (
      <div>
        <p className={`px-1 py-3 text-sm ${isLight ? "text-[#6B5B36]" : "text-white/55"}`}>
          {t("worldStationPanel.panel.boardQuiet")}
        </p>
        <DeskDoor isLight={isLight}><KingdomBoardBlocks directory={directory} isLight={isLight} isGuest={isGuest} kingLine={kingLine} onJoinPartyTable={onJoinPartyTable} currentRoomId={currentRoomId} onEnterRoom={onEnterRoom} onOpenStation={onOpenStation} /></DeskDoor>
      </div>
    );
  }
  return (
    <div className="space-y-1.5">
      {directory.map((r) => {
        const here = r.id === currentRoomId;
        const rowClass = `flex flex-wrap items-center gap-2 rounded-xl border px-3 py-2 ${
          here
            ? "border-[#d4af37] bg-[#d4af37]/10"
            : isLight
              ? "border-[#C9A84C]/40 bg-white/50"
              : "border-white/10 bg-white/5"
        }`;
        const rowLabel = `${r.name}, ${presenceCountText(r.count, r.guestConnections)}${r.live ? t("worldStationPanel.panel.boardLiveNowSuffix") : ""}${here ? t("worldStationPanel.panel.boardYoureHereSuffix") : ""}`;
        const rowInner = (
          <>
            <span className={`text-sm font-bold ${isLight ? "text-[#2a1e07]" : "text-white"}`}>{r.name}</span>
            {r.live && (
              <span className="inline-flex items-center gap-1 text-[11px] font-black text-red-400">
                <span className="h-1.5 w-1.5 animate-pulse rounded-full bg-red-500" /> {t("worldStationPanel.panel.boardLiveBadge")}
              </span>
            )}
            <span className={`inline-flex items-center gap-1 text-xs font-semibold ${isLight ? "text-[#6B5B36]" : "text-white/50"}`}>
              <Users className="h-3.5 w-3.5 text-[#d4af37]" />
              {presenceCountText(r.count, r.guestConnections)}
            </span>
            {here ? (
              <span className="text-[11px] font-black uppercase tracking-wide text-[#e8c86a]">{t("worldStationPanel.panel.boardYoureHereBadge")}</span>
            ) : r.members.length > 0 ? (
              <span className={`max-w-[280px] truncate text-xs ${isLight ? "text-[#6B5B36]" : "text-white/45"}`}>
                {r.members.slice(0, 4).join(", ")}
                {r.count > 4 ? t("worldStationPanel.panel.boardMore", { count: r.count - 4 }) : ""}
              </span>
            ) : null}
          </>
        );
        /* A row is a door when the host wires the walk (the same
           onEnterRoom the calendar's Walk button rides); without a
           host the board stays the look-only directory it was. */
        return onEnterRoom ? (
          <button
            key={r.id}
            type="button"
            data-testid="world-board-room"
            aria-current={here ? "true" : undefined}
            aria-label={rowLabel}
            onClick={() => onEnterRoom(r.id)}
            className={`w-full cursor-pointer text-left bdv-touch-target focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#d4af37] ${isLight ? "focus-visible:ring-offset-[#FBF6E9]" : "focus-visible:ring-offset-[#070605]"} ${rowClass}`}
          >
            {rowInner}
          </button>
        ) : (
          <div key={r.id} data-testid="world-board-room" aria-current={here ? "true" : undefined} className={rowClass}>
            {rowInner}
          </div>
        );
      })}
      <p className={`px-1 pt-1 text-[11px] ${isLight ? "text-[#6B5B36]" : "text-white/40"}`}>
        {t(onEnterRoom ? "worldStationPanel.panel.boardFooterWalk" : "worldStationPanel.panel.boardFooterNoWalk")}
      </p>
      <DeskDoor isLight={isLight}><KingdomBoardBlocks directory={directory} isLight={isLight} isGuest={isGuest} kingLine={kingLine} onJoinPartyTable={onJoinPartyTable} currentRoomId={currentRoomId} onEnterRoom={onEnterRoom} onOpenStation={onOpenStation} /></DeskDoor>
    </div>
  );
}

function FrontRowGallery({
  isLight,
  isGuest,
  onPlayTrack,
}: {
  isLight: boolean;
  isGuest: boolean;
  /** Portrait Card Play seam: the host's jukebox.add intent. */
  onPlayTrack: (trackId: string) => void;
}) {
  const { t } = useTranslation();
  const [members, setMembers] = useState<CourtMember[] | null>(null);
  const [failed, setFailed] = useState(false);
  const [tick, setTick] = useState(0);
  /* The Portrait Card (NATIVE-PLAN §3.4): a portrait click opens the
     creator's CARD in-world — never their profile page. The card
     carries its own /artist/:slug transfer footer. */
  const [selected, setSelected] = useState<CourtMember | null>(null);

  if (selected) {
    return (
      <DeskDoor isLight={isLight}>
        <PortraitCard
          member={selected}
          isLight={isLight}
          isGuest={isGuest}
          onPlayTrack={onPlayTrack}
          onBack={() => setSelected(null)}
        />
      </DeskDoor>
    );
  }

  useEffect(() => {
    let cancelled = false;
    setFailed(false);
    fetchPublicCourt(KING_COURT_SLUG)
      .then((court) => {
        if (!cancelled) setMembers(court);
      })
      .catch(() => {
        if (!cancelled) setFailed(true);
      });
    return () => {
      cancelled = true;
    };
  }, [tick]);

  if (failed) {
    return (
      <div className="flex flex-col items-start gap-2 px-1 py-3">
        <p className={`text-sm ${isLight ? "text-[#6B5B36]" : "text-white/55"}`}>
          {t("worldStationPanel.panel.galleryLoadFailed")}
        </p>
        <button
          type="button"
          onClick={() => setTick((n) => n + 1)}
          className="rounded-full bg-[#d4af37] px-4 py-1.5 text-xs font-bold text-black transition hover:scale-105 bdv-touch-target"
        >
          {t("worldStationPanel.panel.tryAgain")}
        </button>
      </div>
    );
  }
  if (members === null) {
    return (
      <p className={`inline-flex items-center gap-2 px-1 py-3 text-sm ${isLight ? "text-[#6B5B36]" : "text-white/55"}`}>
        <Loader2 className="h-4 w-4 animate-spin text-[#d4af37]" /> {t("worldStationPanel.panel.galleryHanging")}
      </p>
    );
  }
  if (members.length === 0) {
    return (
      <p className={`px-1 py-3 text-sm ${isLight ? "text-[#6B5B36]" : "text-white/55"}`}>
        {t("worldStationPanel.panel.galleryEmpty")}
      </p>
    );
  }
  return (
    <div>
      <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
        {members.map((m) => (
          <button
            key={m.profileId}
            type="button"
            data-testid="world-court-portrait"
            onClick={() => setSelected(m)}
            className={`group flex flex-col items-center gap-1.5 rounded-2xl border px-3 py-3 text-center transition ${
              isLight
                ? "border-[#C9A84C]/50 bg-white/60 hover:border-[#7A5A12]"
                : "border-[#d4af37]/25 bg-white/5 hover:border-[#d4af37]/70"
            }`}
          >
            {m.avatarUrl ? (
              <img loading="lazy"
                src={m.avatarUrl}
                alt={m.displayName}
                className="h-14 w-14 rounded-full border-2 border-[#d4af37] object-cover"
              />
            ) : (
              <span className="flex h-14 w-14 items-center justify-center rounded-full border-2 border-[#d4af37] bg-gradient-to-br from-amber-300 to-amber-600 text-xl font-black text-black">
                {m.displayName.slice(0, 1).toUpperCase()}
              </span>
            )}
            <span className={`w-full truncate text-sm font-bold ${isLight ? "text-[#2a1e07]" : "text-white"}`}>
              {m.displayName}
            </span>
            <span className="inline-flex items-center gap-1 text-[11px] font-black uppercase tracking-wide text-[#e8c86a]">
              <Crown className="h-3 w-3" /> {t("worldStationPanel.panel.gallerySeat", { position: m.position })}
            </span>
            <span className={`text-[11px] font-semibold ${isLight ? "text-[#7A5A12]" : "text-[#e8c86a]/80"}`}>
              {t("worldStationPanel.panel.gallerySeeCard")}
            </span>
          </button>
        ))}
      </div>
      <p className={`px-1 pt-2 text-[11px] ${isLight ? "text-[#6B5B36]" : "text-white/40"}`}>
        {t("worldStationPanel.panel.galleryFooter")}
      </p>
    </div>
  );
}

/* ─── The Treasury: the real drop rails (routes/bonus, retention) ──── */

interface BonusStatus {
  streak: number;
  canClaimDaily: boolean;
  dailyBonusBase: number;
  dailyBonusMilestone: number;
  bonusCredits: number;
  /* GET /api/bonus/status degradation flag: present when one store
     behind the endpoint is down and that side's fields are null. */
  degraded?: "profile" | "crates" | null;
}

function useAuthHeaders() {
  const { getAccessToken } = useAuth();
  return async (): Promise<Record<string, string>> => {
    const token = await getAccessToken();
    return token ? { Authorization: `Bearer ${token}` } : {};
  };
}

function TreasuryDaily({
  isLight,
  onOpenStation,
}: {
  isLight: boolean;
  onOpenStation?: (stationId: string) => void;
}) {
  const { t } = useTranslation();
  const authHeaders = useAuthHeaders();
  const { refreshProfile } = useAuth();
  const [status, setStatus] = useState<BonusStatus | null>(null);
  const [failed, setFailed] = useState(false);
  const [claiming, setClaiming] = useState(false);
  const [note, setNote] = useState<string | null>(null);

  const load = async () => {
    try {
      const res = await fetch("/api/bonus/status", { headers: await authHeaders() });
      if (!res.ok) throw new Error("status");
      const s = (await res.json()) as BonusStatus;
      /* Profile-side degradation: everything this panel renders
         (streak, drop size, claim state, bonus balance) comes from
         the profile read — with it down there is nothing truthful to
         show, so the panel takes its failure state below. A
         crate-side degradation doesn't touch this panel at all. */
      if (s.degraded === "profile" || typeof s.streak !== "number") throw new Error("status");
      setStatus(s);
      setFailed(false);
    } catch {
      setFailed(true);
    }
  };
  useEffect(() => {
    void load();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const claim = async () => {
    if (claiming) return;
    setClaiming(true);
    setNote(null);
    try {
      const res = await fetch("/api/bonus/claim-daily", {
        method: "POST",
        headers: { "Content-Type": "application/json", ...(await authHeaders()) },
      });
      const data = (await res.json().catch(() => ({}))) as {
        claimed?: boolean;
        bonusGranted?: number;
        streak?: number;
        isStreakMilestone?: boolean;
      };
      if (data.claimed) {
        setNote(
          t("worldStationPanel.panel.dailyClaimedNote", {
            amount: data.bonusGranted?.toLocaleString("en-US") ?? "",
            milestone: data.isStreakMilestone ? t("worldStationPanel.panel.dailyMilestoneSuffix") : "",
            day: data.streak,
          }),
        );
        refreshProfile();
        void load();
      } else {
        setNote(t("worldStationPanel.panel.dailyAlreadyClaimed"));
        void load();
      }
    } catch {
      setNote(t("worldStationPanel.panel.dailyClaimFailed"));
    } finally {
      setClaiming(false);
    }
  };

  return (
    <div className="space-y-3">
      <div
        className={`rounded-2xl border px-4 py-3 ${isLight ? "border-[#C9A84C]/40 bg-white/50" : "border-white/10 bg-white/5"}`}
      >
        {failed ? (
          <p className={`text-sm ${isLight ? "text-[#6B5B36]" : "text-white/55"}`}>
            {t("worldStationPanel.panel.dailyLedgerFailed")}
          </p>
        ) : status === null ? (
          <p className={`inline-flex items-center gap-2 text-sm ${isLight ? "text-[#6B5B36]" : "text-white/55"}`}>
            <Loader2 className="h-4 w-4 animate-spin text-[#d4af37]" /> {t("worldStationPanel.panel.dailyOpeningLedger")}
          </p>
        ) : (
          <div className="flex flex-wrap items-center gap-3">
            <span className="inline-flex items-center gap-2 text-sm font-black">
              <Flame className="h-4 w-4 text-[#d4af37]" />
              {t("worldStationPanel.panel.dailyStreak", { count: status.streak })}
            </span>
            <span className={`text-xs font-semibold ${isLight ? "text-[#6B5B36]" : "text-white/50"}`}>
              {t("worldStationPanel.panel.dailyDropToday", { amount: status.dailyBonusBase.toLocaleString("en-US") })}
              {(status.streak + 1) % 7 === 0 && status.canClaimDaily
                ? t("worldStationPanel.panel.dailyMilestoneToday", { amount: status.dailyBonusMilestone.toLocaleString("en-US") })
                : ""}
            </span>
            {status.bonusCredits > 0 && (
              <span className={`text-xs font-semibold ${isLight ? "text-[#6B5B36]" : "text-white/50"}`}>
                {t("worldStationPanel.panel.dailyBonusBalance", { amount: status.bonusCredits.toLocaleString("en-US") })}
              </span>
            )}
            {status.canClaimDaily ? (
              <button
                type="button"
                data-testid="world-treasury-claim-daily"
                onClick={claim}
                disabled={claiming}
                className="ml-auto inline-flex items-center gap-2 rounded-full bg-[#d4af37] px-4 py-2 text-sm font-bold text-black transition hover:scale-105 disabled:opacity-50 bdv-touch-target"
              >
                {claiming ? <Loader2 className="h-4 w-4 animate-spin" /> : <Gift className="h-4 w-4" />}
                {t("worldStationPanel.panel.dailyClaimButton")}
              </button>
            ) : (
              <span className="ml-auto inline-flex items-center gap-2 rounded-full border border-[#d4af37]/40 bg-[#d4af37]/10 px-4 py-2 text-sm font-bold text-[#e8c86a]">
                <Gift className="h-4 w-4" /> {t("worldStationPanel.panel.dailyClaimedBadge")}
              </span>
            )}
          </div>
        )}
        {note && (
          <p className={`mt-2 text-xs font-semibold ${isLight ? "text-[#92600a]" : "text-amber-300"}`}>{note}</p>
        )}
      </div>
      {/* The day's content drop rides the same rail it always has —
          the real card, in the vault. inWorld: its CTA is an
          explicit new-tab transfer, never a same-tab walk-out. */}
      <DeskDoor isLight={isLight}>
        <DailyDropCard inWorld />
      </DeskDoor>
      {/* The whole slate under the day's card (STACK-20 R2 #18):
          use any template, archive the ones you don't want. */}
      <DeskDoor isLight={isLight}>
        <DailyDropCatalog isLight={isLight} onOpenStation={onOpenStation} />
      </DeskDoor>
    </div>
  );
}

interface SharkDropDto {
  id: string;
  amount: number;
  droppedAt: string;
  expiresAt: string;
}

function TreasuryShark({ isLight }: { isLight: boolean }) {
  const { t } = useTranslation();
  const authHeaders = useAuthHeaders();
  const { refreshProfile } = useAuth();
  const [crate, setCrate] = useState<{ available: boolean; nextHourIn: number } | null>(null);
  const [drop, setDrop] = useState<SharkDropDto | null>(null);
  const [dropState, setDropState] = useState<"loading" | "ready" | "failed">("loading");
  const [busy, setBusy] = useState<string | null>(null);
  const [note, setNote] = useState<string | null>(null);

  const load = async () => {
    try {
      const [crateRes, dropRes] = await Promise.all([
        fetch("/api/bonus/hourly-crate-status", { headers: await authHeaders() }),
        fetch("/api/retention/shark-drop", { headers: await authHeaders() }),
      ]);
      if (crateRes.ok) setCrate((await crateRes.json()) as { available: boolean; nextHourIn: number });
      if (dropRes.ok) {
        const data = (await dropRes.json()) as { drop: SharkDropDto | null };
        setDrop(data.drop ?? null);
        setDropState("ready");
      } else {
        setDropState("failed");
      }
    } catch {
      setDropState("failed");
    }
  };
  useEffect(() => {
    void load();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const claimCrate = async () => {
    if (busy) return;
    setBusy("crate");
    setNote(null);
    try {
      const res = await fetch("/api/bonus/spin-wheel", {
        method: "POST",
        headers: { "Content-Type": "application/json", ...(await authHeaders()) },
      });
      const data = (await res.json().catch(() => ({}))) as {
        spun?: boolean;
        prize?: number;
        label?: string;
        isJackpot?: boolean;
        nextHourIn?: number;
      };
      if (data.spun) {
        setNote(
          t("worldStationPanel.panel.crateClaimedNote", {
            amount: data.prize?.toLocaleString("en-US") ?? "",
            jackpot: data.isJackpot ? t("worldStationPanel.panel.crateJackpotSuffix") : "",
          }),
        );
        refreshProfile();
      } else {
        setNote(t("worldStationPanel.panel.crateBeatenNote"));
      }
      void load();
    } catch {
      setNote(t("worldStationPanel.panel.crateFailedNote"));
    } finally {
      setBusy(null);
    }
  };

  const claimDrop = async () => {
    if (busy || !drop) return;
    setBusy("drop");
    setNote(null);
    try {
      const res = await fetch("/api/retention/shark-drop/claim", {
        method: "POST",
        headers: { "Content-Type": "application/json", ...(await authHeaders()) },
        body: JSON.stringify({ dropId: drop.id }),
      });
      const data = (await res.json().catch(() => ({}))) as { claimed?: boolean; amount?: number; error?: string };
      if (res.ok && data.claimed) {
        setNote(t("worldStationPanel.panel.dropClaimedNote", { amount: (data.amount ?? drop.amount).toLocaleString("en-US") }));
        setDrop(null);
        refreshProfile();
      } else {
        setNote(apiErrorMessage(data, t("worldStationPanel.panel.dropSlippedFallback")));
        void load();
      }
    } catch {
      setNote(t("worldStationPanel.panel.dropClaimFailedNote"));
    } finally {
      setBusy(null);
    }
  };

  const mins = crate ? Math.max(1, Math.ceil(crate.nextHourIn / 60)) : null;
  return (
    <div className="space-y-2">
      <div
        className={`flex flex-wrap items-center gap-3 rounded-2xl border px-4 py-3 ${isLight ? "border-[#C9A84C]/40 bg-white/50" : "border-white/10 bg-white/5"}`}
      >
        <span className="inline-flex items-center gap-2 text-sm font-black">
          <Gift className="h-4 w-4 text-[#d4af37]" /> {t("worldStationPanel.panel.crateTitle")}
        </span>
        {crate === null ? (
          <span className={`inline-flex items-center gap-2 text-sm ${isLight ? "text-[#6B5B36]" : "text-white/55"}`}>
            <Loader2 className="h-4 w-4 animate-spin text-[#d4af37]" /> {t("worldStationPanel.panel.crateChecking")}
          </span>
        ) : crate.available ? (
          <>
            <span className={`text-xs font-semibold ${isLight ? "text-[#6B5B36]" : "text-white/50"}`}>
              {t("worldStationPanel.panel.crateUnclaimed")}
            </span>
            <button
              type="button"
              data-testid="world-treasury-claim-crate"
              onClick={claimCrate}
              disabled={busy !== null}
              className="ml-auto rounded-full bg-[#d4af37] px-4 py-2 text-sm font-bold text-black transition hover:scale-105 disabled:opacity-50 bdv-touch-target"
            >
              {busy === "crate" ? t("worldStationPanel.panel.crateOpening") : t("worldStationPanel.panel.crateClaimButton")}
            </button>
          </>
        ) : (
          <span className={`text-xs font-semibold ${isLight ? "text-[#6B5B36]" : "text-white/50"}`}>
            {t("worldStationPanel.panel.crateClaimedThisHour", { mins })}
          </span>
        )}
      </div>

      <div
        className={`flex flex-wrap items-center gap-3 rounded-2xl border px-4 py-3 ${isLight ? "border-[#C9A84C]/40 bg-white/50" : "border-white/10 bg-white/5"}`}
      >
        <span className="inline-flex items-center gap-2 text-sm font-black">
          <Crown className="h-4 w-4 text-[#d4af37]" /> {t("worldStationPanel.panel.dropTitle")}
        </span>
        {dropState === "loading" ? (
          <span className={`inline-flex items-center gap-2 text-sm ${isLight ? "text-[#6B5B36]" : "text-white/55"}`}>
            <Loader2 className="h-4 w-4 animate-spin text-[#d4af37]" /> {t("worldStationPanel.panel.dropListening")}
          </span>
        ) : dropState === "failed" ? (
          <span className={`text-xs font-semibold ${isLight ? "text-[#6B5B36]" : "text-white/50"}`}>
            {t("worldStationPanel.panel.dropRailFailed")}
          </span>
        ) : drop ? (
          <>
            <span className={`text-xs font-semibold ${isLight ? "text-[#6B5B36]" : "text-white/50"}`}>
              {t("worldStationPanel.panel.dropWaiting", { amount: drop.amount.toLocaleString("en-US") })}
            </span>
            <button
              type="button"
              data-testid="world-treasury-claim-drop"
              onClick={claimDrop}
              disabled={busy !== null}
              className="ml-auto rounded-full bg-[#d4af37] px-4 py-2 text-sm font-bold text-black transition hover:scale-105 disabled:opacity-50 bdv-touch-target"
            >
              {busy === "drop" ? t("worldStationPanel.panel.dropClaiming") : t("worldStationPanel.panel.dropClaimButton")}
            </button>
          </>
        ) : (
          <span className={`text-xs font-semibold ${isLight ? "text-[#6B5B36]" : "text-white/50"}`}>
            {t("worldStationPanel.panel.dropNoneWaiting")}
          </span>
        )}
      </div>
      {note && <p className={`px-1 text-xs font-semibold ${isLight ? "text-[#92600a]" : "text-amber-300"}`}>{note}</p>}
    </div>
  );
}

function TreasuryQuests({
  isLight,
  onOpenStation,
}: {
  isLight: boolean;
  onOpenStation?: (stationId: string) => void;
}) {
  const { getAccessToken, refreshProfile } = useAuth();
  return (
    <div>
      <DeskDoor isLight={isLight}>
        <QuestsWidget
          getToken={getAccessToken}
          onBalanceChange={refreshProfile}
          inWorld
          onGoToStation={onOpenStation}
        />
      </DeskDoor>
      {/* Ring 2 depth: the trophy ledger, the full catalog with
          past weeks, and the week's standings — read from the
          retention rails, under the board's live objectives. */}
      <DeskDoor isLight={isLight}>
        <TreasuryQuestDepths isLight={isLight} />
      </DeskDoor>
    </div>
  );
}

/* ─── The host ─────────────────────────────────────────────────────── */

export default function StationPanel(props: StationPanelProps) {
  const { t } = useTranslation();
  const { target, isLight, isGuest, onClose } = props;

  /* The Shelf player: one instance for the panel's whole life (or
     the caller's hoisted one, when passed) — see the prop note. */
  const internalShelfPlayer = useShelfPlayer();
  const shelfPlayer = props.shelfPlayer ?? internalShelfPlayer;

  /* Escape closes the door (the panel pattern, house-wide). */
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);

  /* The Studio Board's Continue: stepping through into the editor
     seeded with the CHOSEN project (not just the newest — that is
     the editor door's own seed, resolved by the page). Local to
     this host: the step-through frame below renders the same
     StepThroughEditor the editor door uses, and Return lands back
     on the board. Cleared whenever the panel's target changes. */
  const [boardProjectId, setBoardProjectId] = useState<string | null>(null);
  useEffect(() => {
    setBoardProjectId(null);
  }, [target]);

  const name = stationName(t, target.station);
  const tagline = stationTagline(t, target.station);

  /* Registry v2: a station target resolves ONCE, here, and every
     render below follows the resolution. Its union has no page
     variant — a station can never mount a website page component
     again. */
  const station = target.station;
  const resolution = resolveStationPanel(station, isGuest);

  /* The step-through: the one heavy desk (the Visual Vibes editor)
     opens full-screen INSIDE /world — no new tab, no lost place;
     the bar at the top is the way back to your exact spot. */
  if (resolution?.type === "stepthrough") {
    /* A library-preset payload addressed to this station (the
       Library desk's "Use") seeds the editor with the picked look —
       parsed defensively for THIS station id; anything else opens
       the editor exactly as blank as it always has. A remix-preset
       payload (the Remix desk's "Remix", stack200 lane B1) seeds
       the editor's own ?remix= deep link the same way. */
    const stepPayload = parsePanelPayloadFor(station.id, target.payload ?? null);
    const presetSeed =
      stepPayload?.kind === "library-preset"
        ? { param: stepPayload.param, slug: stepPayload.slug }
        : stepPayload?.kind === "remix-preset"
          ? { param: "remix" as const, slug: stepPayload.slug }
          : null;
    /* A Shorts seed (stack50 world-shorts): the Shorts desk's
       duet / stitch / use-this-sound doors — the step-through
       seeds the editor with the 2D deep link's own query
       (tab=repurpose&duet=video:<id> and its siblings), taken
       from lib/short-publish's builders by station-panel's
       editorShortSearch, so the Repurpose tab lands exactly
       where the website's buttons land it. */
    const shortSeed =
      stepPayload?.kind === "short-duet"
        ? { mode: "duet" as const, id: stepPayload.videoId }
        : stepPayload?.kind === "short-stitch"
          ? { mode: "stitch" as const, id: stepPayload.videoId }
          : stepPayload?.kind === "short-sound"
            ? { mode: "sound" as const, id: stepPayload.soundId }
            : null;
    return (
      <div className="fixed inset-0 z-[70] flex flex-col bg-black" data-testid="world-station-stepthrough">
        <div
          className={`relative z-10 flex flex-wrap items-center gap-3 border-b px-4 py-2.5 ${
            isLight ? "border-[#C9A84C]/50 bg-[#FBF6E9] text-[#2a1e07]" : "border-[#d4af37]/25 bg-[#070605] text-white"
          }`}
        >
          <span className="inline-flex items-center gap-2 text-sm font-black">
            <DoorOpen className="h-4 w-4 text-[#d4af37]" /> {name}
            <span className={`hidden text-xs font-semibold sm:inline ${isLight ? "text-[#6B5B36]" : "text-white/50"}`}>
              {t("worldStationPanel.panel.stepthroughStepped")}
            </span>
          </span>
          <button
            type="button"
            data-testid="world-station-return"
            onClick={onClose}
            className="bdv-touch-target ml-auto inline-flex items-center gap-2 rounded-full bg-[#d4af37] px-4 py-2 text-sm font-bold text-black transition hover:scale-105"
          >
            <X className="h-4 w-4" /> {t("worldStationPanel.panel.returnToPalace")}
          </button>
        </div>
        <div className="relative min-h-0 flex-1 overflow-hidden">
          <PanelBoundary isLight={isLight} resetKey={resolution.station.id}>
            <Suspense
              fallback={
                <div className="flex h-full items-center justify-center gap-2 text-white/60">
                  <Loader2 className="h-5 w-5 animate-spin text-[#d4af37]" />
                  <span className="text-sm font-semibold">{t("worldStationPanel.panel.openingEditor")}</span>
                </div>
              }
            >
              <StepThroughEditor projectId={props.editorProjectId ?? null} preset={presetSeed} shortSeed={shortSeed} />
            </Suspense>
          </PanelBoundary>
        </div>
      </div>
    );
  }

  /* The Studio Board's step-through: the same full-screen editor
     frame as the editor door's, seeded with the board's chosen
     project; Return goes back to the board (the sheet below). */
  if (boardProjectId !== null && resolution?.type === "native" && station?.id === "my-studio") {
    return (
      <div className="fixed inset-0 z-[70] flex flex-col bg-black" data-testid="world-studio-stepthrough">
        <div
          className={`relative z-10 flex flex-wrap items-center gap-3 border-b px-4 py-2.5 ${
            isLight ? "border-[#C9A84C]/50 bg-[#FBF6E9] text-[#2a1e07]" : "border-[#d4af37]/25 bg-[#070605] text-white"
          }`}
        >
          <span className="inline-flex items-center gap-2 text-sm font-black">
            <DoorOpen className="h-4 w-4 text-[#d4af37]" /> {t("worldStationPanel.panel.studioEditorName")}
            <span className={`hidden text-xs font-semibold sm:inline ${isLight ? "text-[#6B5B36]" : "text-white/50"}`}>
              {t("worldStationPanel.panel.studioSteppedFrom", { name })}
            </span>
          </span>
          <button
            type="button"
            data-testid="world-studio-return"
            onClick={() => setBoardProjectId(null)}
            className="bdv-touch-target ml-auto inline-flex items-center gap-2 rounded-full bg-[#d4af37] px-4 py-2 text-sm font-bold text-black transition hover:scale-105"
          >
            <X className="h-4 w-4" /> {t("worldStationPanel.panel.backToMyStudio")}
          </button>
        </div>
        <div className="relative min-h-0 flex-1 overflow-hidden">
          <PanelBoundary isLight={isLight} resetKey={`studio-${boardProjectId}`}>
            <Suspense
              fallback={
                <div className="flex h-full items-center justify-center gap-2 text-white/60">
                  <Loader2 className="h-5 w-5 animate-spin text-[#d4af37]" />
                  <span className="text-sm font-semibold">{t("worldStationPanel.panel.openingEditor")}</span>
                </div>
              }
            >
              <StepThroughEditor projectId={boardProjectId} />
            </Suspense>
          </PanelBoundary>
        </div>
      </div>
    );
  }

  const body = (() => {
    if (!station || !resolution) return null;
    switch (resolution.type) {
      case "guest-pitch":
        return <GuestPitch station={station} isLight={isLight} />;
      case "guest-tier":
        /* S50 W2-16: the Hook Desk's bounded public tier — the
           guest gets the free-tools panel (the rail's own durable
           daily cap + sign-up door), never the member desk. */
        return (
          <PanelBoundary isLight={isLight} resetKey={station.id}>
            <DeskDoor isLight={isLight}>
              <FreeToolsGuestDesk isLight={isLight} />
            </DeskDoor>
          </PanelBoundary>
        );
      case "native":
        /* The station's pattern surface, framed below by the
           standard transfer footer (rendered once, by the host).
           Each shipped pattern surface renders here; a native
           station whose pattern hasn't shipped keeps the honest
           migration placeholder — never a silent pull-up, never
           a dead end. */
        if (resolution.pattern === "shelf") {
          return (
            <PanelBoundary isLight={isLight} resetKey={station.id}>
              <DeskDoor isLight={isLight}>
                <ListeningBooth
                  isLight={isLight}
                  shelfPlayer={shelfPlayer}
                  onJukeboxAdd={props.onJukeboxAdd}
                />
              </DeskDoor>
            </PanelBoundary>
          );
        }
        if (resolution.pattern === "social") {
          return (
            <PanelBoundary isLight={isLight} resetKey={station.id}>
              {station.id === "post-office" ? (
                <div className="flex flex-col gap-6">
                  <PanelBoundary isLight={isLight} resetKey={station.id}><DeskDoor isLight={isLight}>
                    <PostOfficeDesk isLight={isLight} />
                  </DeskDoor></PanelBoundary>
                  {/* Social Kit (Stack 400 world parity, Lane B
                      item 9): the hub's brand-kit generator —
                      profile picture, banner, header, highlight
                      covers — on the /api/social-kit rail at the
                      registry's 400 Bucs, stacked in the Post
                      Office family; the kit lands in the hub
                      project like the panel's does. */}
                  <PanelBoundary isLight={isLight} resetKey={`${station.id}:social-kit`}><DeskDoor isLight={isLight}>
                    <SocialKitBench isLight={isLight} />
                  </DeskDoor></PanelBoundary>
                </div>
              ) : station.id === "community-hall" ? (
                <div className="flex flex-col gap-6">
                  {/* Stories (stack-50 census item 2): the rail,
                      the viewer and posting on the /api/stories
                      rails, leading the Hall stack the way
                      stories lead the 2D feed. */}
                  <PanelBoundary isLight={isLight} resetKey={station.id}><DeskDoor isLight={isLight}>
                    <StoriesDesk isLight={isLight} isGuest={isGuest} />
                  </DeskDoor></PanelBoundary>
                  <PanelBoundary isLight={isLight} resetKey={station.id}><DeskDoor isLight={isLight}>
                    <CommunityHallBoard isLight={isLight} isGuest={isGuest} />
                  </DeskDoor></PanelBoundary>
                  {/* Shorts (stack50 world parity, census item 1):
                      the whole /shorts surface native in the Hall —
                      the feed as a player (watch, like, comment,
                      follow, share), the duet / stitch / sound
                      doors stepping through into the editor on the
                      page's own deep-link seeds, the tip jar and
                      the priced download on their in-world money
                      rails, the owner's duet switch, and Duet the
                      King with the house pick — on the /api/shorts
                      rails. Guests watch; member actions answer a
                      guest's reach with the sign-in ask. */}
                  <PanelBoundary isLight={isLight} resetKey={`${station.id}:shorts`}><DeskDoor isLight={isLight}>
                    <ShortsDesk isLight={isLight} isGuest={isGuest} onOpenStation={props.onOpenStation} />
                  </DeskDoor></PanelBoundary>
                  {/* Hashtag hub (Stack 50 wave 3, B-10): the
                      /hashtag/:tag aggregation on its own rail,
                      stacked under the Shorts desk — the Shorts
                      desk's challenge-hashtag chips hand their
                      tag here through the panel payload channel
                      (kind "hashtag") instead of sitting inert. */}
                  <PanelBoundary isLight={isLight} resetKey={`${station.id}:hashtag`}><DeskDoor isLight={isLight}>
                    <HashtagDesk isLight={isLight} isGuest={isGuest} panelPayload={target.payload ?? null} />
                  </DeskDoor></PanelBoundary>
                  {/* Explore + creator/work search (stack-100 #81):
                      the blended scene and the discovery box, on the
                      /api/explore + /api/discovery/search rails. */}
                  <PanelBoundary isLight={isLight} resetKey={station.id}><DeskDoor isLight={isLight}>
                    <ExploreDesk isLight={isLight} />
                  </DeskDoor></PanelBoundary>
                  {/* Discovery Browse (Stack 50 wave 4, B4-09):
                      the 2D discovery taxonomy — lanes from
                      /browse, genres from /genres, and the
                      /genre/:genre + /vertical/:vertical hubs
                      drilled into in-panel — on the pages' own
                      public /api/discovery rails, stacked in the
                      Hall beside ExploreDesk (search's sibling:
                      browse is the other primary discovery mode). */}
                  <PanelBoundary isLight={isLight} resetKey={`${station.id}:discovery-browse`}><DeskDoor isLight={isLight}>
                    <DiscoveryBrowseDesk isLight={isLight} isGuest={isGuest} onEnterRoom={props.onEnterRoom} />
                  </DeskDoor></PanelBoundary>
                  {/* Showcase (Stack 50 wave 6, B6-07): the
                      community gallery's audience half — browse
                      the filterable /api/showcase list, open an
                      item in-panel, like it on the free rail —
                      stacked beside Discovery Browse, the browse
                      surfaces it neighbours on 2D. (The publish
                      half already lives on the Studio board.) */}
                  <PanelBoundary isLight={isLight} resetKey={`${station.id}:showcase`}><DeskDoor isLight={isLight}>
                    <ShowcaseDesk isLight={isLight} />
                  </DeskDoor></PanelBoundary>
                  {/* Trending Topics (stack-50 census item 8):
                      the site's own live hashtag board on the
                      public /api/trending/topics rail — not the
                      Promote Room's Predictor or Radar, which
                      are different products. */}
                  <PanelBoundary isLight={isLight} resetKey={station.id}><DeskDoor isLight={isLight}>
                    <TrendingTopicsDesk isLight={isLight} />
                  </DeskDoor></PanelBoundary>
                  {/* Groups + forums (stack-100 #76/#77): the Hall's
                      promised crews, on the /api/groups rails. */}
                  <PanelBoundary isLight={isLight} resetKey={station.id}><DeskDoor isLight={isLight}>
                    <GroupsDesk isLight={isLight} isGuest={isGuest} onOpenStation={props.onOpenStation} />
                  </DeskDoor></PanelBoundary>
                  {/* Events (stack1100 parity): the Hall slate's
                      promised third — browse / RSVP / host on the
                      /api/events rails, in the room. */}
                  <PanelBoundary isLight={isLight} resetKey={station.id}><DeskDoor isLight={isLight}>
                    <EventsDesk isLight={isLight} isGuest={isGuest} />
                  </DeskDoor></PanelBoundary>
                  {/* Collabs (stack1100 parity): creator cards, the
                      100-Buc match report and requests on the
                      /api/collabs rails, in the room. */}
                  <PanelBoundary isLight={isLight} resetKey={station.id}><DeskDoor isLight={isLight}>
                    <CollabsDesk isLight={isLight} isGuest={isGuest} />
                  </DeskDoor></PanelBoundary>
                  {/* Feature Verse (Stack 50 wave 3, B-07): the
                      Collabs page's feature market + Feature
                      Orders on the /api/feature-verse rails —
                      a bench under the Collabs desk, whose own
                      seam rides only /api/collabs. */}
                  <PanelBoundary isLight={isLight} resetKey={`${station.id}:feature-verse`}><DeskDoor isLight={isLight}>
                    <FeatureVerseDesk isLight={isLight} isGuest={isGuest} />
                  </DeskDoor></PanelBoundary>
                  {/* Local Scenes (stack1500 parity wave #3): the
                      declared-city directory + each city's page —
                      creators, shows, scene chart — on the public
                      /api/discovery/scenes rails, in the room for
                      members and guests alike. */}
                  <PanelBoundary isLight={isLight} resetKey={station.id}><DeskDoor isLight={isLight}>
                    <ScenesDesk isLight={isLight} isGuest={isGuest} onEnterRoom={props.onEnterRoom} />
                  </DeskDoor></PanelBoundary>
                  {/* Community Grants (stack1500 parity wave #3):
                      the monthly VB pool — read rounds, submit,
                      vote, report back — on the
                      /api/community-grants rails, in the room. */}
                  <PanelBoundary isLight={isLight} resetKey={station.id}><DeskDoor isLight={isLight}>
                    <GrantsDesk isLight={isLight} isGuest={isGuest} />
                  </DeskDoor></PanelBoundary>
                </div>
              ) : (
                <NativePlaceholder station={station} isLight={isLight} />
              )}
            </PanelBoundary>
          );
        }
        if (resolution.pattern === "games") {
          return (
            <PanelBoundary isLight={isLight} resetKey={station.id}>
              <DeskDoor isLight={isLight}>
                <GamesPanel stationId={station.id} isLight={isLight} partyInvite={props.partyInvite ?? null} />
              </DeskDoor>
            </PanelBoundary>
          );
        }
        return (
          <PanelBoundary isLight={isLight} resetKey={station.id}>
            {resolution.pattern === "create" ? (
              station.id === "video-desk" ? (
                <div className="flex flex-col gap-6">
                  <PanelBoundary isLight={isLight} resetKey={station.id}><DeskDoor isLight={isLight}>
                    <CreateDeskPanel
                      station={station}
                      isLight={isLight}
                      onJukeboxAdd={props.onJukeboxAdd}
                      onOpenEditor={props.onOpenEditorStation}
                      onOpenStation={props.onOpenStation}
                      shelfPlayer={shelfPlayer}
                      panelPayload={target.payload ?? null}
                    />
                  </DeskDoor></PanelBoundary>
                  {/* Avatar Presenter (Stack 400 world parity,
                      census B-06): the make-video flow's
                      presenter option native inside the Video
                      Desk — the panel's own rail behind the
                      registry's per-minute confirmation, and
                      the panel's own honest dark state while
                      the avatar engine is unfunded (it ships
                      dark by the owner's ruling: no generate
                      control, no charge, nothing faked). */}
                  <PanelBoundary isLight={isLight} resetKey={`${station.id}:avatar-presenter`}><DeskDoor isLight={isLight}>
                    <AvatarPresenterBench isLight={isLight} />
                  </DeskDoor></PanelBoundary>
{/* Wave9 editor family (Stack 400 world
                      parity, census B-18): Beat-Sync Cuts —
                      beat markers on the section's own rail,
                      native under the Video Desk. */}
                  <PanelBoundary isLight={isLight} resetKey={`${station.id}:wave9-beats`}><DeskDoor isLight={isLight}>
                    <Wave9BeatsBench isLight={isLight} />
                  </DeskDoor></PanelBoundary>
                  {/* Wave9 editor family (Stack 400, B-18):
                      Timeline Edit Recipes — compiled edit
                      plans on the section's own rail. */}
                  <PanelBoundary isLight={isLight} resetKey={`${station.id}:wave9-templates`}><DeskDoor isLight={isLight}>
                    <Wave9TemplatesBench isLight={isLight} />
                  </DeskDoor></PanelBoundary>
                  {/* Wave9 editor family (Stack 400, B-18):
                      Background Replace — the delivery charge
                      on the section's own rail (the composite
                      itself runs free on-device in the editor). */}
                  <PanelBoundary isLight={isLight} resetKey={`${station.id}:wave9-bg`}><DeskDoor isLight={isLight}>
                    <Wave9BgChargeBench isLight={isLight} />
                  </DeskDoor></PanelBoundary>
                  {/* Wave9 direct family (Stack 400, B-18):
                      Voice-Directed Edits — the planned op
                      list on the section's own rail. */}
                  <PanelBoundary isLight={isLight} resetKey={`${station.id}:wave9-direct`}><DeskDoor isLight={isLight}>
                    <Wave9DirectBench isLight={isLight} />
                  </DeskDoor></PanelBoundary>
                  {/* Wave9 director family (Stack 400, B-18):
                      the Director's Camera Deck — stacked
                      moves woven into a scene prompt on the
                      planner's own rail. */}
                  <PanelBoundary isLight={isLight} resetKey={`${station.id}:wave9-camera`}><DeskDoor isLight={isLight}>
                    <Wave9CameraBench isLight={isLight} />
                  </DeskDoor></PanelBoundary>
                  {/* Wave9 director family (Stack 400, B-18):
                      the Character Director — per-shot
                      generation prompts on the director's own
                      rail. */}
                  <PanelBoundary isLight={isLight} resetKey={`${station.id}:wave9-director`}><DeskDoor isLight={isLight}>
                    <Wave9DirectorBench isLight={isLight} />
                  </DeskDoor></PanelBoundary>
                  {/* Video Translator (Stack-50 world-tools,
                      census item 3): the /translate page's own
                      flow native under the Video Desk — upload,
                      up to six languages, the dubbing voice,
                      and the page's own per-minute-per-language
                      estimate confirmed through the same
                      CreditConfirm the page shows; finished
                      dubs play and download here and flow into
                      the hub project. */}
                  <PanelBoundary isLight={isLight} resetKey={`${station.id}:translator`}><DeskDoor isLight={isLight}>
                    <TranslatorBench isLight={isLight} />
                  </DeskDoor></PanelBoundary>
                </div>
              ) : station.id === "hook-desk" ? (
                <div className="flex flex-col gap-6">
                  <PanelBoundary isLight={isLight} resetKey={station.id}><DeskDoor isLight={isLight}>
                    <CreateDeskPanel
                      station={station}
                      isLight={isLight}
                      onJukeboxAdd={props.onJukeboxAdd}
                      onOpenEditor={props.onOpenEditorStation}
                      onOpenStation={props.onOpenStation}
                      shelfPlayer={shelfPlayer}
                      panelPayload={target.payload ?? null}
                    />
                  </DeskDoor></PanelBoundary>
                  {/* Caption Styler (Stack 300 world parity,
                      Lane B item 7): the burned-in captions
                      bench — the Hooks page's styler tab is
                      the cross-link home for it, and the
                      styler's own job rail now runs natively
                      under the Hook Desk it belongs to. */}
                  <PanelBoundary isLight={isLight} resetKey={`${station.id}:caption-styler`}><DeskDoor isLight={isLight}>
                    <CaptionStylerBench isLight={isLight} />
                  </DeskDoor></PanelBoundary>
                  {/* Randomizer (Stack 300 world parity, Lane B
                      item 8): the dice — free rolls from the
                      page's own lists, AI rolls on
                      /api/randomizer — under the Hook Desk.
                      (Not the giveaway draw in TailDesks.) */}
                  <PanelBoundary isLight={isLight} resetKey={`${station.id}:randomizer`}><DeskDoor isLight={isLight}>
                    <RandomizerBench isLight={isLight} />
                  </DeskDoor></PanelBoundary>
                  {/* Comment-to-Video (Stack 300 world parity,
                      Lane B item 9): the comments tab's
                      response-script writer, native under
                      the Hook Desk. */}
                  <PanelBoundary isLight={isLight} resetKey={`${station.id}:comment-to-video`}><DeskDoor isLight={isLight}>
                    <CommentToVideoBench isLight={isLight} />
                  </DeskDoor></PanelBoundary>
                  {/* Lyric Stories (Stack 300 world parity,
                      Lane B item 10): the lyrics tab's
                      story-card painter, native under the
                      Hook Desk. */}
                  <PanelBoundary isLight={isLight} resetKey={`${station.id}:lyric-stories`}><DeskDoor isLight={isLight}>
                    <LyricStoriesBench isLight={isLight} />
                  </DeskDoor></PanelBoundary>
                  {/* AI Interview (Stack 400 world parity,
                      census B-16): the /hooks page's interview
                      section — 5 sharp questions, then the
                      answers packaged into clips, quote cards
                      and a promo outline — native under the
                      Hook Desk whose page hosts it. */}
                  <PanelBoundary isLight={isLight} resetKey={`${station.id}:ai-interview`}><DeskDoor isLight={isLight}>
                    <AiInterviewBench isLight={isLight} />
                  </DeskDoor></PanelBoundary>
                  {/* 3-Second Lab openings (Stack 400 world
                      parity, census B-17): the editor rail's
                      scored alternate openings, native under
                      the Hook Desk. */}
                  <PanelBoundary isLight={isLight} resetKey={`${station.id}:openings`}><DeskDoor isLight={isLight}>
                    <OpeningsBench isLight={isLight} />
                  </DeskDoor></PanelBoundary>
                  {/* Diagnostics (Stack 400 world parity,
                      census B-20): the loose analysis tools —
                      hook analyzer, SEO score, retention
                      doctor, trend jacker, style stealer — as
                      one bench group under the Hook Desk. */}
                  <PanelBoundary isLight={isLight} resetKey={`${station.id}:diagnostics`}><DeskDoor isLight={isLight}>
                    <DiagnosticsBenches isLight={isLight} />
                  </DeskDoor></PanelBoundary>
{/* Hook Rewriter (Stack 400 world parity,
                      census B-19): the Wave8 single on
                      /api/wave8/hook-rewriter/rewrite at the
                      registry's 50 Bucs, native under the Hook
                      Desk it belongs to. */}
                  <PanelBoundary isLight={isLight} resetKey={`${station.id}:wave8-hook-rewriter`}><DeskDoor isLight={isLight}>
                    <HookRewriterBench isLight={isLight} />
                  </DeskDoor></PanelBoundary>
                  {/* Styled Caption Burn-in (Stack 400 world
                      parity, census B-19): the Wave8 transcript
                      timing rail /api/wave8/caption-styler/burn
                      at the registry's 100 Bucs — NOT the
                      Caption Styler bench's /api/caption-styler
                      video job (300) stacked above; the two
                      caption rails sit side by side here, each
                      on its own price. */}
                  <PanelBoundary isLight={isLight} resetKey={`${station.id}:wave8-caption-burn`}><DeskDoor isLight={isLight}>
                    <CaptionBurnBench isLight={isLight} />
                  </DeskDoor></PanelBoundary>
                </div>
              ) : station.id === "song-desk" ? (
                <div className="flex flex-col gap-6">
                  <PanelBoundary isLight={isLight} resetKey={station.id}><DeskDoor isLight={isLight}>
                    <CreateDeskPanel
                      station={station}
                      isLight={isLight}
                      onJukeboxAdd={props.onJukeboxAdd}
                      onOpenEditor={props.onOpenEditorStation}
                      onOpenStation={props.onOpenStation}
                      shelfPlayer={shelfPlayer}
                      panelPayload={target.payload ?? null}
                    />
                  </DeskDoor></PanelBoundary>
                  {/* Wave9 music family (Stack 400 world parity,
                      census B-18): the Song Structure Builder
                      bench — the Music Studio panel's own rail,
                      native under the Song Desk it belongs to. */}
                  <PanelBoundary isLight={isLight} resetKey={`${station.id}:wave9-structure`}><DeskDoor isLight={isLight}>
                    <Wave9StructureBench isLight={isLight} />
                  </DeskDoor></PanelBoundary>
                  {/* Wave9 music family (Stack 400, B-18): the
                      Lyrics-to-Timeline bench — timed lyric
                      lines on the panel's own rail, native
                      under the Song Desk. */}
                  <PanelBoundary isLight={isLight} resetKey={`${station.id}:wave9-lyrics`}><DeskDoor isLight={isLight}>
                    <Wave9LyricsBench isLight={isLight} />
                  </DeskDoor></PanelBoundary>
                  {/* Lyric Video maker (Stack-50 world-tools,
                      census item 5): the /lyric-video page's own
                      flow native under the Song Desk — library
                      pick or upload, the align on its rail at
                      the registry's 200 confirmed in-desk, the
                      free timing review with the .lrc export,
                      and the render on its job rail at the
                      page's 500, confirmed at the same figure;
                      the finished video plays here. */}
                  <PanelBoundary isLight={isLight} resetKey={`${station.id}:lyric-video`}><DeskDoor isLight={isLight}>
                    <LyricVideoBench isLight={isLight} />
                  </DeskDoor></PanelBoundary>
                </div>
              ) : (
                <PanelBoundary isLight={isLight} resetKey={station.id}><DeskDoor isLight={isLight}>
                  <CreateDeskPanel
                    station={station}
                    isLight={isLight}
                    onJukeboxAdd={props.onJukeboxAdd}
                    onOpenEditor={props.onOpenEditorStation}
                    onOpenStation={props.onOpenStation}
                    shelfPlayer={shelfPlayer}
                    panelPayload={target.payload ?? null}
                  />
                </DeskDoor></PanelBoundary>
              )
            ) : resolution.pattern === "shop" ? (
              <div className="flex flex-col gap-6">
                <PanelBoundary isLight={isLight} resetKey={station.id}><DeskDoor isLight={isLight}>
                  <ShopStand station={station} isLight={isLight} isGuest={isGuest} />
                </DeskDoor></PanelBoundary>
                {/* Product gifting — send side (Stack 50 wave 4,
                    B4-11): the storefront product page's "Send as
                    a gift" panel as a desk in the World's shop
                    context — pick a creator store's giftable
                    product on the public storefront rail and gift
                    the PRODUCT itself at its listed price in
                    Visual Bucs via POST /api/product-gifts/purchase
                    through the confirmed spend seam. Distinct
                    from gift CARDS (stored value, GiftCardsDesk
                    inside the stand) — different feature,
                    different rails. */}
                <PanelBoundary isLight={isLight} resetKey={`${station.id}:product-gift-send`}><DeskDoor isLight={isLight}>
                  <ProductGiftSendDesk isLight={isLight} isGuest={isGuest} />
                </DeskDoor></PanelBoundary>
              </div>
            ) : resolution.pattern === "board" && station.id === "charts-desk" ? (
              <div className="flex flex-col gap-6">
                <PanelBoundary isLight={isLight} resetKey={station.id}><DeskDoor isLight={isLight}>
                  <ChartsBoard
                    isLight={isLight}
                    isGuest={isGuest}
                    jukeboxDenied={props.jukeboxDenied}
                    onPlayTrack={props.onJukeboxAdd}
                    shelfPlayer={shelfPlayer}
                  />
                </DeskDoor></PanelBoundary>
                {/* Takeovers (stack1500 parity wave #3): the
                    Spotlight + Loading Screen offers with their
                    inquiry forms on the public offer/inquire
                    rails — inquiries, never purchases — stacked
                    at the Charts board. */}
                <PanelBoundary isLight={isLight} resetKey={station.id}><DeskDoor isLight={isLight}>
                  <TakeoversDesk isLight={isLight} />
                </DeskDoor></PanelBoundary>
              </div>
            ) : resolution.pattern === "board" && station.id === "get-paid-room" ? (
              <div className="flex flex-col gap-6">
                <PanelBoundary isLight={isLight} resetKey={station.id}><DeskDoor isLight={isLight}>
                  <EarningsBoard isLight={isLight} isGuest={isGuest} />
                </DeskDoor></PanelBoundary>
                {/* LLC Guide (stack1500 parity wave #3): ask +
                    filing plan on the /api/llc-guide rails at
                    the registry's 100 Bucs each, stacked at the
                    Get Paid board under Earnings. */}
                <PanelBoundary isLight={isLight} resetKey={station.id}><DeskDoor isLight={isLight}>
                  <LlcDesk isLight={isLight} isGuest={isGuest} />
                </DeskDoor></PanelBoundary>
                {/* Copyright Assistant (stack1500 parity wave
                    #3): registration draft + Q&A on the
                    /api/copyright rails at the registry's 100
                    Bucs each, stacked at the Get Paid board. */}
                <PanelBoundary isLight={isLight} resetKey={station.id}><DeskDoor isLight={isLight}>
                  <CopyrightDesk isLight={isLight} isGuest={isGuest} />
                </DeskDoor></PanelBoundary>
                {/* Brand Deal Calculator (stack1500 parity wave
                    #3): the rate card on the
                    /api/brand-calculator rail at the registry's
                    200 Bucs, stacked at the Get Paid board. */}
                <PanelBoundary isLight={isLight} resetKey={station.id}><DeskDoor isLight={isLight}>
                  <BrandCalculatorDesk isLight={isLight} isGuest={isGuest} />
                </DeskDoor></PanelBoundary>
                {/* Deal Matcher (Stack 400 world parity, Lane B
                    item 10): the Brand Deals page's "Find my
                    matches" on the /api/sponsors/match rail at
                    the owner-ruled 100 Bucs, stacked at the Get
                    Paid board beside the Brand Deals desk family
                    (the Charts board's outreach panel). */}
                <PanelBoundary isLight={isLight} resetKey={`${station.id}:deal-match`}><DeskDoor isLight={isLight}>
                  <DealMatchBench isLight={isLight} />
                </DeskDoor></PanelBoundary>
                {/* Sponsor Read (Stack 400 world parity, Lane B
                    item 22): the outreach panel's spoken-read
                    writer on the /api/sponsor-read rail at the
                    registry's 100 Bucs, beside the matcher. */}
                <PanelBoundary isLight={isLight} resetKey={`${station.id}:sponsor-read`}><DeskDoor isLight={isLight}>
                  <SponsorReadBench isLight={isLight} />
                </DeskDoor></PanelBoundary>
                {/* Invoice Generator (Stack 400 world parity,
                    Lane B item 13): the outreach panel's invoice
                    rail — generate at the registry's 50 Bucs,
                    the PDF downloads, and the saved list flips
                    paid/unpaid on the free rails — stacked at
                    the Get Paid board. */}
                <PanelBoundary isLight={isLight} resetKey={`${station.id}:invoice`}><DeskDoor isLight={isLight}>
                  <InvoiceBench isLight={isLight} />
                </DeskDoor></PanelBoundary>
                {/* Sync One-Sheet (Stack 400 world parity, Lane
                    B item 14): the Sync Pitch tab's one-sheet
                    generator on the /api/sync-pitch/one-sheet
                    rail at the registry's 150 Bucs, typed-title
                    form, stacked at the Get Paid board with the
                    business desks. */}
                <PanelBoundary isLight={isLight} resetKey={`${station.id}:one-sheet`}><DeskDoor isLight={isLight}>
                  <OneSheetBench isLight={isLight} />
                </DeskDoor></PanelBoundary>
              </div>
            ) : resolution.pattern === "board" && station.id === "my-studio" ? (
              <div className="flex flex-col gap-6">
                <PanelBoundary isLight={isLight} resetKey={station.id}><DeskDoor isLight={isLight}>
                  <StudioBoard isLight={isLight} onContinueProject={(projectId) => setBoardProjectId(projectId)} />
                </DeskDoor></PanelBoundary>
                {/* Morning Brief (stack1500 parity wave #3): the
                    Command Center's written brief — summary + the
                    one drafted next move — on the free
                    /api/command/brief rail, stacked at the My
                    Studio board under the digest's raw halves. */}
                <PanelBoundary isLight={isLight} resetKey={station.id}><DeskDoor isLight={isLight}>
                  <BriefDesk isLight={isLight} />
                </DeskDoor></PanelBoundary>
                {/* My public page (stack-100 #83/#84): view as a
                    visitor + the profile editor, on the creator-
                    profile rails. Members only — a guest never
                    reaches the board pattern (guest-pitch instead). */}
                <PanelBoundary isLight={isLight} resetKey={station.id}><DeskDoor isLight={isLight}>
                  <MyProfileDesk isLight={isLight} />
                </DeskDoor></PanelBoundary>
                {/* Fan Art review queue (Stack 50 Wave 6, B6-02):
                    the artist-setup FanArtReviewDesk, mounted
                    whole beside the profile desk it sits beside
                    on 2D (the B5-06 mount-the-2D-component
                    pattern) — approve / reject / revoke fan
                    submissions in-World on the free
                    lib/profile-website rails (GET + PATCH
                    /api/creator-profiles/me/fan-art). Its own
                    honest states ride along: 404 = no creator
                    profile yet (honest empty), any other failure
                    is an error + retry, never a fake-empty queue. */}
                <PanelBoundary isLight={isLight} resetKey={`${station.id}:fan-art-review`}><DeskDoor isLight={isLight}>
                  <FanArtReviewDesk />
                </DeskDoor></PanelBoundary>
                {/* Choose Artist (Stack 50 wave 4, B4-10): the
                    /choose-artist pick in-World — set the active
                    artist through the same ActiveArtistContext
                    every desk reads, skip the pick for the visit,
                    and arrange the spotlight order with up/down
                    moves persisted on PUT
                    /api/artist-vaults/spotlight-order — stacked
                    at the My Studio board, the studio door that
                    names the vault, beside the profile desk. */}
                <PanelBoundary isLight={isLight} resetKey={`${station.id}:choose-artist`}><DeskDoor isLight={isLight}>
                  <ChooseArtistDesk isLight={isLight} />
                </DeskDoor></PanelBoundary>
                {/* Account settings (stack-100 #94): fields, cursor,
                    preference switches and the danger zone — export
                    completes here; deletion hands off to the 2D
                    settings confirmations by design. */}
                <PanelBoundary isLight={isLight} resetKey={station.id}><DeskDoor isLight={isLight}>
                  <AccountDesk isLight={isLight} />
                </DeskDoor></PanelBoundary>
                {/* Account settings — the rest (STACK-50 census
                    item 10): the Settings page remainder the first
                    account slice never covered — change-email,
                    sounds, device push, Month Wrapped, currency,
                    viral spike, Second Life, feedback prompts,
                    group digest, content warnings, the Discord
                    webhook, developer API keys + webhooks, and the
                    Vault — each on its 2D card's own rails, stacked
                    at the My Studio board under the Account Desk. */}
                <PanelBoundary isLight={isLight} resetKey={`${station.id}:account-settings`}><DeskDoor isLight={isLight}>
                  <AccountSettingsDesk isLight={isLight} />
                </DeskDoor></PanelBoundary>
                {/* Theme Packs (Stack 50 wave 3, item B-11):
                    the Settings → Appearance Theme Packs desk —
                    the site-reskinning packs, premium at 1,000 VB
                    one-time — as a native desk in the My Studio
                    account stack, on the 2D desk's own rails
                    (GET /api/theme-packs/state, POST
                    /api/theme-packs/purchase through the credit
                    confirmation). Applying a pack reskins the 2D
                    site; the desk copy says the palace keeps its
                    own light/dark. */}
                <PanelBoundary isLight={isLight} resetKey={`${station.id}:theme-packs`}><DeskDoor isLight={isLight}>
                  <ThemePacksWorldDesk isLight={isLight} />
                </DeskDoor></PanelBoundary>
                {/* Social Proof (stack1500 parity wave #3): the
                    verified audience figures + their off switches
                    on the free /api/social-proof rails, stacked
                    at the My Studio board beside the account desk. */}
                <PanelBoundary isLight={isLight} resetKey={station.id}><DeskDoor isLight={isLight}>
                  <SocialProofDesk isLight={isLight} />
                </DeskDoor></PanelBoundary>
                {/* Creator Academy (stack1400 parity wave #2): the
                    Academy family — the course catalog + AI learning
                    path / lessons / coach on the /api/academy rails,
                    the How-To Videos on the /api/tutorials rails, the
                    guides index read in-desk, and My Courses on the
                    /api/courses rails — stacked at the My Studio
                    board like the Hall's and Promote Room's stacked
                    desks. Members only, like the board itself and
                    like the locked /academy route on the website. */}
                <PanelBoundary isLight={isLight} resetKey={station.id}><DeskDoor isLight={isLight}>
                  <AcademyDesk isLight={isLight} />
                </DeskDoor></PanelBoundary>
                {/* Analytics Desk (stack100 wave 4, item 24, desk
                    #98): the Analytics Hub's DEPTH tools — the free
                    connected overview, AI Insights + content
                    suggestions over the connected numbers, the
                    Growth Plan over the creator's own hub stats
                    (the same localStorage store the website page
                    keeps), Channel Audit, Virality Pre-Flight,
                    Competitor Tracker and the AI Coach — each on
                    its existing registry-priced rail, stacked at
                    the My Studio board. */}
                <PanelBoundary isLight={isLight} resetKey={station.id}><DeskDoor isLight={isLight}>
                  <AnalyticsDesk isLight={isLight} />
                </DeskDoor></PanelBoundary>
                {/* DJ Set Prep (stack1500 parity wave #3): tempo +
                    key analysis, crates, the harmonic order
                    proposal and Rekordbox/M3U export on the free
                    /api/dj rails, stacked at the My Studio board. */}
                <PanelBoundary isLight={isLight} resetKey={station.id}><DeskDoor isLight={isLight}>
                  <DjDesk isLight={isLight} />
                </DeskDoor></PanelBoundary>
                {/* Saved (stack1500 parity wave #3): the bookmark
                    shelf — posts, tracks, videos, profiles — on
                    the /api/saves rails, stacked at the My Studio
                    board. */}
                <PanelBoundary isLight={isLight} resetKey={station.id}><DeskDoor isLight={isLight}>
                  <SavedDesk isLight={isLight} />
                </DeskDoor></PanelBoundary>
                {/* Fan Collection (stack-50 census item 7): your
                    own collection shelf + its visibility switch
                    on the /api/collections/me rails, through the
                    2D page's own profile-website helpers. */}
                <PanelBoundary isLight={isLight} resetKey={station.id}><DeskDoor isLight={isLight}>
                  <CollectionDesk isLight={isLight} />
                </DeskDoor></PanelBoundary>
                {/* Thy Library (stack1600 wave 4, item 26 — desk
                    #99): the /library page's three un-carried tabs
                    as one native desk — the 65-preset catalog from
                    the page's own data module with the picked look
                    applied live to the desk's preview stage, the
                    31-font catalog with the page's copy-the-CSS
                    apply, and the wishlist on the /api/wishlists
                    rails — stacked at the My Studio board beside
                    Saved; a preset's Use opens the Visual Vibes
                    Editor station in-World. */}
                <PanelBoundary isLight={isLight} resetKey={station.id}><DeskDoor isLight={isLight}>
                  <LibraryDesk isLight={isLight} onOpenStation={props.onOpenStation} />
                </DeskDoor></PanelBoundary>
                {/* Library Purchases (Stack 50 wave 3, item
                    B-06): the Library's Purchases tab — the one
                    tab with no World mirror — as a native desk:
                    buyer downloads on GET /api/shops/my-purchases,
                    digital pre-order cancel-and-full-refund, and
                    the made-to-order buyer panel (proof approve →
                    the embedded payment box, proof reject,
                    cancel) on the /api/preorders rails, stacked
                    at the My Studio board directly under the
                    Library desk it belongs to. */}
                <PanelBoundary isLight={isLight} resetKey={`${station.id}:purchases`}><DeskDoor isLight={isLight}>
                  <PurchasesDesk isLight={isLight} />
                </DeskDoor></PanelBoundary>
                {/* Product gifts — claim side (Stack 50 wave 4,
                    B4-11): the Library's GiftsForYou in-World —
                    received product gifts to claim into your
                    purchases and sent gifts to re-send while
                    unclaimed, on GET /api/product-gifts/mine +
                    POST /:id/claim + /:id/resend — stacked
                    directly under the Purchases desk, in the
                    Library/Purchases area where the 2D section
                    lives. Distinct from gift CARDS (a different
                    feature, at the Marketplace). */}
                <PanelBoundary isLight={isLight} resetKey={`${station.id}:product-gifts`}><DeskDoor isLight={isLight}>
                  <ProductGiftsDesk isLight={isLight} />
                </DeskDoor></PanelBoundary>
                {/* Setlist Builder (stack1500 parity wave #3):
                    the free hand builder + the 100-Buc AI flow on
                    the /api/setlist/flow rail, stacked at the My
                    Studio board beside DJ Set Prep. */}
                <PanelBoundary isLight={isLight} resetKey={station.id}><DeskDoor isLight={isLight}>
                  <SetlistDesk isLight={isLight} />
                </DeskDoor></PanelBoundary>
                {/* Tour Planner (stack1600 parity wave #4, desk
                    #97): the run's dates — city, venue, show date,
                    status, notes — on the /api/tour/dates rails
                    (free CRUD), plus the AI routing + budget
                    optimizer on /api/tour/optimize at the
                    registry's 300 Bucs, confirmed in-desk; the
                    desk and the /tour page are two faces of one
                    list and one cached plan, stacked at the My
                    Studio board beside the Setlist Builder. */}
                <PanelBoundary isLight={isLight} resetKey={station.id}><DeskDoor isLight={isLight}>
                  <TourDesk isLight={isLight} />
                </DeskDoor></PanelBoundary>
                {/* Publish (stack1600 parity wave #4, desk #99):
                    the /publish page's own surface — your tracks
                    and videos on the free /api/publish rails:
                    upload or link finished media, save drafts,
                    go live on your profile, edit, take down,
                    delete — stacked at the My Studio board. The
                    desk and the page are two faces of one
                    library. */}
                <PanelBoundary isLight={isLight} resetKey={station.id}><DeskDoor isLight={isLight}>
                  <PublishDesk isLight={isLight} />
                </DeskDoor></PanelBoundary>
                {/* Content Calendar (Stack 400 world parity,
                    Lane B item 22): Content Intelligence Step 5's
                    30-day posting plan on the /api/content-calendar
                    rail at the registry's 150 Bucs, stacked at the
                    My Studio board beside Publish — the planning
                    step that feeds the scheduler. */}
                <PanelBoundary isLight={isLight} resetKey={`${station.id}:content-calendar`}><DeskDoor isLight={isLight}>
                  <ContentCalendarBench isLight={isLight} />
                </DeskDoor></PanelBoundary>
                {/* Stock Library (Stack 400 world parity, Lane B
                    item 22): the editor panel's stock rails —
                    free search on /api/stock/search, imports on
                    /api/stock/import at the registry's 50 Bucs
                    landing in the hub project — stacked beside
                    Publish at the My Studio board. */}
                <PanelBoundary isLight={isLight} resetKey={`${station.id}:stock`}><DeskDoor isLight={isLight}>
                  <StockBench isLight={isLight} />
                </DeskDoor></PanelBoundary>
                {/* Repurpose (stack200 world parity lane B1,
                    census item 4): the Content Pack mode of the
                    repurpose page as a native desk — analyze a
                    project video / upload / URL on the
                    /api/repurpose rails, watch the pack build,
                    and finished clips + thumbnails flow into the
                    hub project — stacked at the board right
                    after Publish, where a finished video's next
                    step lives. (Join12: wrapped in PanelBoundary
                    like its neighbours, per D5's per-desk
                    isolation.) */}
                <PanelBoundary isLight={isLight} resetKey={station.id}><DeskDoor isLight={isLight}>
                  <RepurposeDesk isLight={isLight} />
                </DeskDoor></PanelBoundary>
                {/* Auto-Clipper (stack1600 auto-clipper step 4): the
                    unified clipper page as a native desk — source
                    picker, found-source confirmation, the durable
                    scan with its real stages, moments + Quick Find,
                    cut + finish and the finished clips' doors — the
                    same flow component the /auto-clipper page renders,
                    stacked at the board right after Repurpose, where
                    a finished stream's next step lives. */}
                <PanelBoundary isLight={isLight} resetKey={`${station.id}:auto-clipper`}><DeskDoor isLight={isLight}>
                  <AutoClipperDesk isLight={isLight} />
                </DeskDoor></PanelBoundary>
                {/* Media Importer (Stack-50 world-tools, census
                    item 6): the /import page's own flow native
                    at the board right after the Auto-Clipper —
                    the clipper pulls a link in to clip it, this
                    bench pulls a link in to KEEP it: rights
                    framing + per-import confirmation, the
                    server-owned job at the page's 200 Bucs
                    confirmed in-desk, and the finished file in
                    the library and the hub project. */}
                <PanelBoundary isLight={isLight} resetKey={`${station.id}:media-import`}><DeskDoor isLight={isLight}>
                  <MediaImportBench isLight={isLight} />
                </DeskDoor></PanelBoundary>
                {/* Stream Highlight Auto-Editor (Stack 400
                    world parity, census B-19): the Repurpose
                    family's Wave8 single — scored moments + a
                    reel edit plan on /api/wave8/highlights/cut
                    at the registry's 300 Bucs, stacked at the
                    board right after Repurpose, where a
                    finished stream's next step lives. */}
                <PanelBoundary isLight={isLight} resetKey={`${station.id}:wave8-highlights`}><DeskDoor isLight={isLight}>
                  <HighlightsBench isLight={isLight} />
                </DeskDoor></PanelBoundary>
                {/* Ad-Lib Generator (Stack 400 world parity,
                    census B-19): the music family's Wave8
                    single on /api/wave8/adlib/generate at the
                    registry's 150 Bucs, stacked at the board
                    with its other music desks. */}
                <PanelBoundary isLight={isLight} resetKey={`${station.id}:wave8-adlib`}><DeskDoor isLight={isLight}>
                  <AdLibBench isLight={isLight} />
                </DeskDoor></PanelBoundary>
                {/* Video Studio (stack200 world parity lane B1,
                    census item 5): the video-studio hub surface —
                    camera-movement picker, one-click presets,
                    text/image modes and the hub spine (project
                    picks in, finished clips into the project) on
                    the gen4.5 runway-clip rail — stacked at the
                    board with the other project desks. (Join12:
                    PanelBoundary wrap as above.) */}
                <PanelBoundary isLight={isLight} resetKey={station.id}><DeskDoor isLight={isLight}>
                  <VideoStudioDesk isLight={isLight} />
                </DeskDoor></PanelBoundary>
                {/* Templates (Stack-100 wave 4, item 27 / desk
                    #100): one browse desk for all four template
                    galleries (videos, hooks, captions, thumbnails)
                    folded from the site's own data libraries — a
                    card's Use rides the panel payload to the
                    owning desk (videos land on the Video Desk's
                    template bench through the video-template
                    payload kind), stacked at the My Studio board
                    in the Create Wing. */}
                <PanelBoundary isLight={isLight} resetKey={station.id}><DeskDoor isLight={isLight}>
                  <TemplatesDesk isLight={isLight} onOpenStation={props.onOpenStation} />
                </DeskDoor></PanelBoundary>
                {/* Remix Trends (stack200 world parity lane B1,
                    census item 2): the Trending Remix Feed's own
                    catalog — category filter, trend-score order,
                    and a Remix tap that hands the preset through
                    the panel payload to the Visual Vibes editor
                    step-through with the preset's own deep-link
                    param — stacked at the My Studio board beside
                    the Library and Templates handoff desks.
                    (Join12: wrapped in PanelBoundary like its
                    neighbours, per D5's per-desk isolation.) */}
                <PanelBoundary isLight={isLight} resetKey={station.id}><DeskDoor isLight={isLight}>
                  <RemixDesk isLight={isLight} onOpenStation={props.onOpenStation} />
                </DeskDoor></PanelBoundary>
                {/* Dream Collab (Stack 300 world parity, Lane B
                    item 11): the /create hub's Dream Collab
                    panel native at the board — a style-blend
                    collab concept on the /api/dream-collab rail,
                    with its song hand-off opening the Song Desk
                    in-world. */}
                <PanelBoundary isLight={isLight} resetKey={station.id}><DeskDoor isLight={isLight}>
                  <DreamCollabBench isLight={isLight} onOpenStation={props.onOpenStation} />
                </DeskDoor></PanelBoundary>
                {/* Chat Speak (Stack 400 world parity, census
                    B-08): the operator's spoken replies native
                    at the board — the chat drawer's own speak
                    rail behind the server-priced confirmation,
                    charged only when it plays; the voice-casting
                    state shows the drawer's own words. This is
                    the in-World Thy/operator surface: the King
                    you talk to, heard out loud, without leaving
                    the room. */}
                <PanelBoundary isLight={isLight} resetKey={`${station.id}:chat-speak`}><DeskDoor isLight={isLight}>
                  <ChatSpeakBench isLight={isLight} />
                </DeskDoor></PanelBoundary>
                {/* Link To Hit (Stack 300 world parity, Lane B
                    item 12): the /create hub's comedy panel
                    native at the board — link and/or a real
                    upload in, the comedy package out, on the
                    shared clip door + /api/link-to-hit rails. */}
                <PanelBoundary isLight={isLight} resetKey={station.id}><DeskDoor isLight={isLight}>
                  <LinkToHitBench isLight={isLight} onOpenStation={props.onOpenStation} />
                </DeskDoor></PanelBoundary>
                {/* Catalog Import (stack1500 parity wave #3):
                    bring your catalog home — scan, fetch,
                    rebuild, approve — on the free
                    /api/catalog-import rails, stacked at the My
                    Studio board. */}
                <PanelBoundary isLight={isLight} resetKey={station.id}><DeskDoor isLight={isLight}>
                  <CatalogImportDesk isLight={isLight} />
                </DeskDoor></PanelBoundary>
                {/* Team Workspace (stack1500 parity wave #4a): the
                    Team family — my teams + invites, the shared
                    credit pool with funding, member roles, pool
                    spending and the duo/group public profile on the
                    /api/teams rails, in the room — stacked at the My
                    Studio board like its neighbours. Members only,
                    like the board itself and like the locked /team
                    route on the website; under Shot Caller the desk
                    renders the rail's own tier gate. */}
                <PanelBoundary isLight={isLight} resetKey={station.id}><DeskDoor isLight={isLight}>
                  <TeamDesk isLight={isLight} />
                </DeskDoor></PanelBoundary>
                {/* Team Seats (stack1500 parity, wave 4a follow-on):
                    the Settings team-seats surface — account-level
                    collaborator seats (manager / collaborator /
                    viewer) on the /api/team-seats rails: permission
                    matrix, invite by email + the shareable link,
                    in-desk invite acceptance, role changes, revoke,
                    and the seats held on other accounts read-only.
                    FREE, like the 2D surface. COMPOSITION AT JOIN:
                    the wave-4a TeamDesk (stack1500/parity-team) mounts
                    at this same anchor on its branch; at join it lands
                    immediately before this door, so the Team Workspace
                    and Team Seats stand side by side in the My Studio
                    stack. Members only, like the board itself and
                    like the sign-in-gated /settings home. */}
                <PanelBoundary isLight={isLight} resetKey={station.id}><DeskDoor isLight={isLight}>
                  <TeamSeatsDesk isLight={isLight} />
</DeskDoor></PanelBoundary>
                {/* Move Home (stack1500 parity wave #4b, census
                    item 31): the guided five-step setup — answers,
                    the free draft run, per-step previews + typed
                    editors, approve / skip / reopen — on the
                    /api/move-home rails, stacked at the My Studio
                    board. Members only, like the board itself. */}
                <PanelBoundary isLight={isLight} resetKey={station.id}><DeskDoor isLight={isLight}>
                  <MoveHomeDesk isLight={isLight} isGuest={isGuest} />
                </DeskDoor></PanelBoundary>
                {/* Identity sets (stack1500 parity wave #4b,
                    census item 38): each vault character's photo
                    set — coverage, add / relabel / remove (owner
                    only), and the pick-for-a-shot rail — on the
                    /api/artist-vaults identity rails, stacked at
                    the My Studio board. */}
                <PanelBoundary isLight={isLight} resetKey={station.id}><DeskDoor isLight={isLight}>
                  <IdentitySetsDesk isLight={isLight} isGuest={isGuest} />
</DeskDoor></PanelBoundary>
                {/* Website Builder (stack100 wave 4, item 23, #97):
                    describe a site and the AI builds the full package
                    on the /api/website-builder rails — generate at
                    the registry's 3,000-Buc Website Build price and
                    conversational edits at 200 Bucs through the
                    standing spend confirm, saved projects + version
                    history + restore on the free projects rails, the
                    private preview and the zip download in the room.
                    Nothing is published or hosted on the site — the
                    member owns the files and hosts them on their own
                    domain, exactly as the 2D builder states. Members
                    only, like the board itself. Brand-system step 5:
                    the host's onOpenStation rides along so the brand
                    step's no-kit door can go in-world to the native
                    Branding Kit desk (station "branding-kit-desk"). */}
                <PanelBoundary isLight={isLight} resetKey={station.id}><DeskDoor isLight={isLight}>
                  <WebsiteBuilderDesk isLight={isLight} onOpenStation={props.onOpenStation} />
                </DeskDoor></PanelBoundary>
                {/* Admin benches (stack1500 parity wave #5, census
                    item 46): the website's /admin benches native in
                    the palace — reports, DMCA, content removal,
                    Pitch & Fix, payment reversals, operator actions,
                    studio gear, challenges, community grants, Remix
                    King, the Bow Challenge, palace drops, spotlight,
                    contact, member admin and store orders — riding
                    the existing /api/admin rails. The desk probes the
                    same /admin/status answer the site enforces with
                    and every rail re-checks the ADMIN_EMAILS
                    allowlist server-side, fail-closed: a non-admin
                    session sees only the gate's own "Not authorized."
                    state, never a bench. */}
                <PanelBoundary isLight={isLight} resetKey={station.id}><DeskDoor isLight={isLight}>
                  <AdminDesk isLight={isLight} />
                </DeskDoor></PanelBoundary>
              </div>
            ) : resolution.pattern === "business" && station.id === "branding-kit-desk" ? (
              <PanelBoundary isLight={isLight} resetKey={station.id}><DeskDoor isLight={isLight}>
                <BrandingKitDesk isLight={isLight} isGuest={isGuest} />
              </DeskDoor></PanelBoundary>
            ) : resolution.pattern === "business" && station.id === "press-kit-desk" ? (
              <div className="flex flex-col gap-6">
                <PanelBoundary isLight={isLight} resetKey={station.id}><DeskDoor isLight={isLight}>
                  <PressKitDesk isLight={isLight} isGuest={isGuest} />
                </DeskDoor></PanelBoundary>
                {/* Media Kit Builder (Stack 400 world parity,
                    census B-19): the one-page kit — bio, rate
                    card, booking contact — on
                    /api/wave8/media-kit/generate at the
                    registry's 100 Bucs, stacked at the Press
                    Kit desk it belongs to. */}
                <PanelBoundary isLight={isLight} resetKey={`${station.id}:wave8-media-kit`}><DeskDoor isLight={isLight}>
                  <MediaKitBench isLight={isLight} />
                </DeskDoor></PanelBoundary>
              </div>
            ) : resolution.pattern === "business" && station.id === "jewelry-bench" ? (
              <PanelBoundary isLight={isLight} resetKey={station.id}><DeskDoor isLight={isLight}>
                <JewelryBench isLight={isLight} isGuest={isGuest} />
              </DeskDoor></PanelBoundary>
            ) : resolution.pattern === "business" && station.id === "smart-cards-stand" ? (
              <PanelBoundary isLight={isLight} resetKey={station.id}><DeskDoor isLight={isLight}>
                <SmartCardsStand isLight={isLight} isGuest={isGuest} />
              </DeskDoor></PanelBoundary>
            ) : resolution.pattern === "business" && station.id === "merch-bench" ? (
              <PanelBoundary isLight={isLight} resetKey={station.id}><DeskDoor isLight={isLight}>
                <MerchBench isLight={isLight} isGuest={isGuest} />
              </DeskDoor></PanelBoundary>
            ) : resolution.pattern === "business" && station.id === "promote-room" ? (
              <div className="flex flex-col gap-6">
                <PanelBoundary isLight={isLight} resetKey={station.id}><DeskDoor isLight={isLight}>
                  <PromoteDesk isLight={isLight} isGuest={isGuest} panelPayload={target.payload ?? null} onOpenStation={props.onOpenStation} />
                </DeskDoor></PanelBoundary>
                {/* Content Calendar Auto-Fill (Stack 400 world
                    parity, census B-19): the Scheduler family's
                    Wave8 single — a drafted Mon–Sun week on
                    /api/wave8/calendar/autofill at the
                    registry's 150 Bucs, stacked in the Promote
                    Room with the Scheduler Desk section inside
                    the Promote Desk above it. */}
                <PanelBoundary isLight={isLight} resetKey={`${station.id}:wave8-calendar`}><DeskDoor isLight={isLight}>
                  <CalendarAutofillBench isLight={isLight} />
                </DeskDoor></PanelBoundary>
                {/* Label Pitch (stack1400 parity wave #1): the
                    label-pitch family — demo kit + directory +
                    tracker, playlist kit + curators + tracker, and
                    the release pitch packet + deadlines — on the
                    /api/label-pitch + /api/playlist-pitch rails,
                    stacked in the Promote Room like the Hall's and
                    Studio's stacked desks. */}
                <PanelBoundary isLight={isLight} resetKey={station.id}><DeskDoor isLight={isLight}>
                  <LabelPitchDesk isLight={isLight} isGuest={isGuest} />
                </DeskDoor></PanelBoundary>
                {/* Email List (stack1400 parity wave #2): the
                    email-list family — subscriber lists + stats,
                    segments, campaigns, the newsletter writer, the
                    four automations, and the read-only Fan Graph —
                    on the /api/email-list rails, stacked in the
                    Promote Room like the Hall's and Studio's
                    stacked desks. */}
                <PanelBoundary isLight={isLight} resetKey={station.id}><DeskDoor isLight={isLight}>
                  <EmailListDesk isLight={isLight} isGuest={isGuest} />
                </DeskDoor></PanelBoundary>
                {/* Interview Prep (stack1500 parity wave #3): the
                    media coach — practice sessions on the
                    /api/interview-prep rails (200 the session, 100
                    a scored answer), stacked in the Promote Room
                    like the desks above it. */}
                <PanelBoundary isLight={isLight} resetKey={station.id}><DeskDoor isLight={isLight}>
                  <InterviewDesk isLight={isLight} isGuest={isGuest} />
                </DeskDoor></PanelBoundary>
                {/* Trend Predictor (stack1500 parity wave #3):
                    the forecast + content ideas on the
                    /api/trend-predictor rails (200 / 100 via
                    the registry), stacked in the Promote Room;
                    the watchlist is the page's own local list. */}
                <PanelBoundary isLight={isLight} resetKey={station.id}><DeskDoor isLight={isLight}>
                  <TrendsDesk isLight={isLight} isGuest={isGuest} />
                </DeskDoor></PanelBoundary>
                {/* Trend Radar (stack200 world parity lane B1):
                    the real-signal radar itself — counted plays
                    behind the verified gates on the free
                    /api/trend-radar rail, with C-30's outside-heat
                    family when the rail sends it — stacked under
                    the Predictor it was always the other half of.
                    (Join12: wrapped in PanelBoundary like its
                    neighbours, per D5's per-desk isolation.) */}
                <PanelBoundary isLight={isLight} resetKey={station.id}><DeskDoor isLight={isLight}>
                  <TrendsRadarDesk isLight={isLight} isGuest={isGuest} />
                </DeskDoor></PanelBoundary>
                {/* Promo Clip generator (Stack-50 world-tools,
                    census item 4): the /promo-clip page's own
                    flow native in the Promote Room — both modes
                    (from a project, from scratch) on the
                    /api/generate-promo-clips rail at the
                    registry's 100 Bucs, confirmed in-desk
                    through the page's own seam; the finished
                    pack renders here and the plan lands in the
                    hub project as a script. */}
                <PanelBoundary isLight={isLight} resetKey={`${station.id}:promo-clip`}><DeskDoor isLight={isLight}>
                  <PromoClipBench isLight={isLight} />
                </DeskDoor></PanelBoundary>
                {/* Unlock Gates (Stack 50 Wave 6, B6-04): the
                    Promote page's creator panel, mounted whole
                    beside the room's promo surfaces (the B5-06
                    mount-the-2D-component pattern) — list /
                    create / turn off follow-or-share unlock
                    gates in-World on the free
                    /api/promote/unlock-gates rails; a failed
                    load is the panel's own error + retry, never
                    a fake-empty gate list. */}
                <PanelBoundary isLight={isLight} resetKey={`${station.id}:unlock-gates`}><DeskDoor isLight={isLight}>
                  <UnlockGatesPanel />
                </DeskDoor></PanelBoundary>
                {/* Results Wall (Stack 50 Wave 8, W8-B10): the
                    Promote page's public results wall + the creator's
                    own opt-in / per-kind hide switches, mounted whole
                    on its own /api/results-wall rails. */}
                <PanelBoundary isLight={isLight} resetKey={`${station.id}:results-wall`}><DeskDoor isLight={isLight}>
                  <div data-testid="world-promote-results-wall">
                    <ResultsWallPanel />
                  </div>
                </DeskDoor></PanelBoundary>
                {/* Viral Spike Kit (Stack 50 Wave 8, W8-B10): the
                    spike-response kit on the free
                    /api/viral-spike-kits rail — server-measured
                    velocity + the response steps, mounted whole. */}
                <PanelBoundary isLight={isLight} resetKey={`${station.id}:viral-spike-kit`}><DeskDoor isLight={isLight}>
                  <div data-testid="world-promote-viral-spike-kit">
                    <ViralSpikeKitPanel />
                  </div>
                </DeskDoor></PanelBoundary>
                {/* Widgets Desk (Stack 50 Wave 8, W8-B10): the
                    embed-widgets desk — pick a widget/track/video/
                    playlist, preview at phone/tablet/desktop widths,
                    copy the iframe code — mounted whole on
                    /api/embed/mine. */}
                <PanelBoundary isLight={isLight} resetKey={`${station.id}:widgets-desk`}><DeskDoor isLight={isLight}>
                  <div data-testid="world-promote-widgets-desk">
                    <WidgetsDeskPanel />
                  </div>
                </DeskDoor></PanelBoundary>
                {/* Stream Overlays (Stack 50 Wave 8, W8-B10): the
                    overlay desk — alert + tip-goal browser-source
                    links keyed by the member's overlay token, test
                    alert + token reset — mounted whole on the
                    /api/overlay rails. */}
                <PanelBoundary isLight={isLight} resetKey={`${station.id}:stream-overlays`}><DeskDoor isLight={isLight}>
                  <div data-testid="world-promote-stream-overlays">
                    <StreamOverlaysPanel />
                  </div>
                </DeskDoor></PanelBoundary>
              </div>
            ) : (
              <NativePlaceholder station={station} isLight={isLight} />
            )}
          </PanelBoundary>
        );
      case "custom":
        switch (resolution.id) {
          case "kingdom-board":
            return (
              <KingdomBoard directory={props.directory} currentRoomId={props.currentRoomId} isLight={isLight} isGuest={isGuest} kingLine={props.kingLine} onJoinPartyTable={props.onJoinPartyTable} onEnterRoom={props.onEnterRoom} onOpenStation={props.onOpenStation} />
            );
          case "front-row":
            return (
              <div className="flex flex-col gap-6">
                <FrontRowGallery
                  isLight={isLight}
                  isGuest={isGuest}
                  onPlayTrack={props.onJukeboxAdd}
                />
                {/* Court gatherings (UPGRADE-PROGRAM 3.6): the
                    calling door stands in the Chamber itself,
                    under the portraits the gathering presents —
                    the winners-circle stacked-desks shape. */}
                <DeskDoor isLight={isLight}>
                  <CourtGatheringBlock isLight={isLight} isGuest={isGuest} />
                </DeskDoor>
              </div>
            );
          case "season-marks":
            return (
              <DeskDoor isLight={isLight}>
                <SeasonMarksWall isLight={isLight} />
              </DeskDoor>
            );
          case "winners-circle":
            return (
              <div className="flex flex-col gap-6">
                <DeskDoor isLight={isLight}>
                  <WinnersCirclePanel isLight={isLight} isGuest={isGuest} />
                </DeskDoor>
                {/* Giveaway contests (stack-100 #95): the 2D fan
                    giveaways (/api/contests) — a separate system from
                    World Contests above — on their own rails. */}
                <DeskDoor isLight={isLight}>
                  <GiveawayContestsDesk isLight={isLight} isGuest={isGuest} />
                </DeskDoor>
                {/* The cheat-code jackpot (stack-100 #96): player
                    entry on the attempt rail + the admin creation
                    surface, fail-closed, on the cheat-code rails. */}
                <DeskDoor isLight={isLight}>
                  <JackpotDesk isLight={isLight} isGuest={isGuest} />
                </DeskDoor>
              </div>
            );
          case "treasury-daily":
            return <TreasuryDaily isLight={isLight} onOpenStation={props.onOpenStation} />;
          case "treasury-shark":
            return <TreasuryShark isLight={isLight} />;
          case "treasury-quests":
            return <TreasuryQuests isLight={isLight} onOpenStation={props.onOpenStation} />;
          case "treasury-packs":
            return (
              <DeskDoor isLight={isLight}>
                <PacksDesk isLight={isLight} />
              </DeskDoor>
            );
          case "beats-desk":
            return (
              <DeskDoor isLight={isLight}>
                <BeatsDesk isLight={isLight} isGuest={isGuest} />
              </DeskDoor>
            );
          case "jukebox":
            return (
              <DeskDoor isLight={isLight}>
                <JukeboxPanel {...props} />
              </DeskDoor>
            );
          case "creator-rooms":
            return (
              <DeskDoor isLight={isLight}>
                <CreatorRoomsDirectory
                  isLight={isLight}
                  mySlug={props.mySlug ?? null}
                  onEnterCreatorRoom={props.onEnterCreatorRoom ?? (() => undefined)}
                />
              </DeskDoor>
            );
          case "creator-music":
          case "creator-screen":
          case "creator-store":
          case "creator-gallery":
          case "creator-front-row": {
            /* Inside a creator's room (3.5): the room the walker
             * stands in names the host — the slug rides the room
             * id itself. */
            const slug = creatorSlugFromRoomId(props.currentRoomId);
            if (!slug) {
              return (
                <p className={`px-1 py-3 text-sm ${isLight ? "text-[#6B5B36]" : "text-white/55"}`}>
                  {t("worldStationPanel.panel.creatorDoorNote")}
                </p>
              );
            }
            return (
              <DeskDoor isLight={isLight}>
                <CreatorRoomStation
                  stationId={resolution.id}
                  slug={slug}
                  isLight={isLight}
                  isGuest={isGuest}
                  isOwnRoom={(props.mySlug ?? null) === slug}
                  onDressingChanged={props.onRoomDressingChanged}
                  mySlug={props.mySlug ?? null}
                  shelfPlayer={shelfPlayer}
                  onPlayTrack={props.onJukeboxAdd}
                />
              </DeskDoor>
            );
          }
          default:
            return (
              <p className={`px-1 py-3 text-sm ${isLight ? "text-[#6B5B36]" : "text-white/55"}`}>
                {t("worldStationPanel.panel.doorNotHung")}
              </p>
            );
        }
      default:
        /* "stepthrough" is narrowed out here — it returned
           full-screen above, before the sheet ever renders. */
        return null;
    }
  })();

  /* Stack-200 hardening C (item 31): the custom station branch
     historically returned bare — a custom desk throw took down the
     whole /world page. It now rides the same PanelBoundary the
     native branches use, keyed by the custom panel's id. */
  const boundedBody =
    resolution?.type === "custom" ? (
      <PanelBoundary isLight={isLight} resetKey={resolution.id}>
        {body}
      </PanelBoundary>
    ) : (
      body
    );

  /* The frame's transfer target, when this panel carries one:
   * native panels always (their exact former page), plus a custom
   * panel whose station names a websitePath — the Beat Marketplace
   * (/beats) and, since S50 W2-18, the creator-room store/music/
   * screen doors (the host's /artist/<slug> page, the same target
   * the room's Portrait Cards carry). Customs born without a page
   * keep websitePath null and render no footer, as always. */
  const transferPath =
    resolution?.type === "native"
      ? resolution.websitePath
      : resolution?.type === "custom"
        ? resolution.websitePath
        : null;

  /* The sheet is anchored to the VIEWPORT, not the page: fixed at
     the bottom of the screen, capped in dvh, scrolling internally.
     It used to mount in page flow below the room box, where a desk
     opened half below the fold (owner's screenshot, 2026-10-27 —
     audit §B5); now it presents over the room the walker is
     standing in, the 3D world still visible above it, and because
     the cap + internal scroll are structural, async desk content
     growing the sheet can never push it off-screen — the clamp is
     the layout, not a scroll that has to be re-run. On desktop the
     sheet floats with a margin and rounded corners; on a phone it
     docks to the screen's bottom edge. The step-throughs above
     keep their own full-screen frame (z-[70], above this sheet). */
  return (
    <div
      className={`fixed inset-x-0 bottom-0 z-40 max-h-[86dvh] w-full overflow-y-auto overscroll-contain rounded-t-2xl border-t px-4 py-3 pb-[max(0.75rem,env(safe-area-inset-bottom))] shadow-[0_-16px_48px_rgba(0,0,0,0.45)] md:inset-x-6 md:bottom-4 md:rounded-2xl md:border ${
        isLight ? "border-[#C9A84C]/50 bg-[#FBF6E9]" : "border-[#d4af37]/25 bg-[#070605]"
      }`}
      data-testid="world-station-panel"
      role="dialog"
      aria-label={name}
    >
      <div className="mb-3 flex flex-wrap items-center gap-2">
        <span className={`inline-flex items-center gap-2 text-sm font-black ${isLight ? "text-[#2a1e07]" : "text-white"}`}>
          <DoorOpen className="h-4 w-4 text-[#d4af37]" /> {name}
        </span>
        {tagline && (
          <span className={`text-xs font-semibold ${isLight ? "text-[#6B5B36]" : "text-white/50"}`}>{tagline}</span>
        )}
        <button
          type="button"
          data-testid="world-station-close"
          onClick={onClose}
          aria-label={t("worldStationPanel.panel.closeStation", { name })}
          className={`bdv-touch-target ml-auto inline-flex items-center gap-1.5 rounded-full border px-3 py-1.5 text-xs font-bold transition ${
            isLight
              ? "border-[#7A5A12]/30 text-[#6B5B36] hover:text-[#2a1e07]"
              : "border-white/15 text-white/75 hover:text-white"
          }`}
        >
          <X className="h-3.5 w-3.5" /> {t("worldStationPanel.panel.backToRoom")}
        </button>
      </div>
      {/* The Shelf's Now Playing card: rendered by the host for
          whichever surface set the player (the Booth, the Charts
          board's Play, a creator room's music rail and screen) —
          one player, one card, above the station's own body. */}
      {(resolution?.type === "native" ||
        (resolution?.type === "custom" && resolution.id.startsWith("creator-"))) &&
        shelfPlayer.current && (
          <PanelBoundary isLight={isLight} resetKey="now-playing">
            <NowPlayingCard player={shelfPlayer} isLight={isLight} />
          </PanelBoundary>
        )}
      {boundedBody}
      {/* The standard transfer footer — exactly one, always the
          frame's last row (NATIVE-PLAN §3.0): every native panel,
          plus the customs whose station names a transfer target
          (the Beat Marketplace, and the creator-room store/music/
          screen doors since S50 W2-18). The guest pitch carries
          its own sign-in transfer by design, and the remaining
          customs keep the frames they have always had. */}
      {transferPath !== null && resolution && (
        <TransferFooter
          context={tagline}
          websitePath={transferPath}
          isLight={isLight}
        />
      )}
    </div>
  );
}
