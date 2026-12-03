import { Switch, Route, Router as WouterRouter, useLocation, useSearch, Redirect } from "wouter";
import { CreateRedirect } from "@/components/create-redirect";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { Suspense, lazy, useEffect, Component, type ComponentType, type ErrorInfo, type ReactNode } from "react";
import i18n from "i18next";
import { Toaster } from "@/components/ui/toaster";
import InquiryModalHost from "@/components/InquiryModalHost";
import { TooltipProvider } from "@/components/ui/tooltip";
import { Loader2 } from "lucide-react";
import { AuthProvider, useAuth } from "@/contexts/AuthContext";
import { loadSoundPrefsIntoEngine } from "@/lib/signature-sounds";
import {
  buildBoundaryReport,
  clearChunkReloadGuard,
  reportBoundaryTrip,
  tryChunkAutoReload,
} from "@/lib/boundary-report";
import { HubProjectProvider } from "@/lib/hub-project";
import { ActiveArtistProvider } from "@/contexts/ActiveArtistContext";
import { CharacterThemeApplier } from "@/components/CharacterThemeApplier";
import PushSubscriptionRepair from "@/components/PushSubscriptionRepair";
import { ThemePlayerProvider } from "@/contexts/ThemePlayerContext";
import { UserModeProvider } from "@/contexts/UserModeContext";
import { CreditConfirmProvider } from "@/contexts/CreditConfirmContext";
import { StreamingPlayerProvider } from "@/contexts/StreamingPlayerContext";
import { StreamingPlayerBar } from "@/components/player/StreamingPlayerBar";
import { ProtectedRoute } from "@/components/ProtectedRoute";
import { GuestGate } from "@/components/GuestGate";
import { AdminRoute } from "@/components/AdminRoute";
import { BowDownAIGuide } from "@/components/BowDownAIGuide";
import { FloatingThemeToggle } from "@/components/FloatingThemeToggle";
import { EnterWorldButton } from "@/components/EnterWorldButton";
import { ThyCheatCodeChat } from "@/components/ThyCheatCodeChat";
import { ThyCheatCodeHost } from "@/components/ThyCheatCodeHost";
import { GuideMe } from "@/components/GuideMe";
import { HelpPanel } from "@/components/HelpPanel";
import { CheatCodeEasterEgg } from "@/components/cheat-code-easter-egg";
import { CheatCodeJackpot } from "@/components/cheat-code-jackpot";
import { DailyBonusModal } from "@/components/DailyBonusModal";
import ExtensionPromoModal from "@/components/ExtensionPromoModal";
import { MysteryCrate } from "@/components/MysteryCrate";
import { CustomCursor } from "@/components/CustomCursor";
import { OnboardingTour } from "@/components/OnboardingTour";
import { SiteFooter } from "@/components/layout/footer";
import { MarbleTopStrip, MarbleFootStrip } from "@/components/layout/marble-strips";
import { VideoBanner } from "@/components/layout/video-banner";
import { MobileSidebarTrigger } from "@/components/layout/mobile-sidebar-trigger";
import { FloatingStarLevel } from "@/components/layout/floating-star-level";
import { FloatingAdminPanel } from "@/components/layout/floating-admin-panel";
import { FloatingLanguageSwitcher } from "@/components/layout/floating-language-switcher";
import { PWAInstallPrompt } from "@/components/PWAInstallPrompt";
import { FeedbackPromptHost } from "@/components/FeedbackPromptHost";
import { LiveBadge } from "@/components/LiveBadge";
import { SidebarProvider } from "@/components/ui/sidebar";
import { AppSidebar } from "@/components/layout/app-sidebar";
import { ExpandSidebarButton } from "@/components/layout/expand-sidebar-button";
import { useSidebarCollapsed } from "@/hooks/use-sidebar-collapsed";
import { useSidebarAutoCollapse } from "@/hooks/use-sidebar-auto-collapse";
import { isRegisteredRoutePath } from "@/lib/guest-gate-verdict";
import WittyLoader from "@/components/delight/witty-loader";

/*
 * Stack-28 #49 (A5-P3): the marketing/SEO page modules that used to be
 * statically imported here (≈280 KB of source: home, pricing, templates,
 * SEO hubs, showcase…) are now behind the same lazyWithRetry route pattern
 * as every other page, so the entry chunk no longer carries them for every
 * visitor. Crawlers are unaffected: the build-time prerender
 * (src/entry-server.tsx) imports the home page directly from its module,
 * not through this file, and the routes render inside the shell's existing
 * Suspense/RouteFallback. lazyWithRetry is a hoisted function declaration
 * below, so these consts can use it at module scope like the others.
 */
const Home    = lazyWithRetry(() => import("@/pages/home"));
const Pricing = lazyWithRetry(() => import("@/pages/pricing"));
const CreatorPricing = lazyWithRetry(() => import("@/pages/creator-pricing"));
const Extension = lazyWithRetry(() => import("@/pages/extension"));
const Download = lazyWithRetry(() => import("@/pages/download"));
const AppPage = lazyWithRetry(() => import("@/pages/app"));
const TemplatesHub = lazyWithRetry(() => import("@/pages/templates/index"));
const VideoTemplates = lazyWithRetry(() => import("@/pages/templates/videos"));
const ThumbnailTemplates = lazyWithRetry(() => import("@/pages/templates/thumbnails"));
const HookTemplates = lazyWithRetry(() => import("@/pages/templates/hooks"));
const CaptionPacks = lazyWithRetry(() => import("@/pages/templates/captions"));
/* SEO programmatic pages (Worker 9, virality wave) — lazy since Stack-28 #49. */
const ToolsIndex = lazyWithRetry(() => import("@/pages/seo/tools-index"));
const FreeTools = lazyWithRetry(() => import("@/pages/free-tools"));
const ForIndex = lazyWithRetry(() => import("@/pages/seo/for-index"));
const ToolPageBySlug = lazyWithRetry(() => import("@/pages/seo/tool-page").then((m) => ({ default: m.ToolPageBySlug })));
const VerticalHubBySlug = lazyWithRetry(() => import("@/pages/seo/vertical-hub").then((m) => ({ default: m.VerticalHubBySlug })));
const GenreHubBySlug = lazyWithRetry(() => import("@/pages/seo/genre-hub").then((m) => ({ default: m.GenreHubBySlug })));
const Showcase = lazyWithRetry(() => import("@/pages/showcase/index"));
const ShowcaseItemPage = lazyWithRetry(() => import("@/pages/showcase/item"));
const PublicAlbumPage = lazyWithRetry(() => import("@/pages/albums/public"));
const PlanPublic = lazyWithRetry(() => import("@/pages/plan-public"));

/* Discovery (Worker 6): charts, search, browse, verticals, genres, feed. */
const Charts = lazyWithRetry(() => import("@/pages/discovery/charts"));
const DiscoverySearch = lazyWithRetry(() => import("@/pages/discovery/search"));
const Browse = lazyWithRetry(() => import("@/pages/discovery/browse"));
const VerticalPage = lazyWithRetry(() => import("@/pages/discovery/vertical"));
const Genres = lazyWithRetry(() => import("@/pages/discovery/genres"));
const GenrePage = lazyWithRetry(() => import("@/pages/discovery/genre"));
const ScenesDirectory = lazyWithRetry(() => import("@/pages/discovery/scenes"));
const SceneCityPage = lazyWithRetry(() => import("@/pages/discovery/scene"));

/* Social (Worker 8): home timeline, trending, saved. */
const SocialHome = lazyWithRetry(() => import("@/pages/feed"));
const Trending = lazyWithRetry(() => import("@/pages/trending"));
const Remix = lazyWithRetry(() => import("@/pages/remix"));
const Saved = lazyWithRetry(() => import("@/pages/saved"));
const PostPage = lazyWithRetry(() => import("@/pages/post"));

const Dashboard     = lazyWithRetry(() => import("@/pages/dashboard"));
const ChooseArtist  = lazyWithRetry(() => import("@/pages/choose-artist"));
const Create        = lazyWithRetry(() => import("@/pages/create"));
const ArtistVault   = lazyWithRetry(() => import("@/pages/artist-vault"));
const MyProjects    = lazyWithRetry(() => import("@/pages/my-projects"));
const VideoEditor   = lazyWithRetry(() => import("@/pages/video-editor"));
const AutoClipper   = lazyWithRetry(() => import("@/pages/auto-clipper"));
const BetaAccess    = lazyWithRetry(() => import("@/pages/beta-access"));
const InvitePage    = lazyWithRetry(() => import("@/pages/invite"));
const Contact       = lazyWithRetry(() => import("@/pages/contact"));
const Login         = lazyWithRetry(() => import("@/pages/login"));
const Signup        = lazyWithRetry(() => import("@/pages/signup"));
const QRLoginApprove = lazyWithRetry(() => import("@/pages/qr-login"));
const ResetPassword  = lazyWithRetry(() => import("@/pages/reset-password"));
const NotFoundPage  = lazyWithRetry(() => import("@/pages/not-found"));
const CreditHistory = lazyWithRetry(() => import("@/pages/credit-history"));
const Admin         = lazyWithRetry(() => import("@/pages/admin"));
const Terms         = lazyWithRetry(() => import("@/pages/terms"));
const Privacy       = lazyWithRetry(() => import("@/pages/privacy"));
const RefundPolicy  = lazyWithRetry(() => import("@/pages/refund-policy"));
const ModerationPolicy = lazyWithRetry(() => import("@/pages/moderation"));
const HookStudio    = lazyWithRetry(() => import("@/pages/hooks"));
const ShortsFeed      = lazyWithRetry(() => import("@/pages/shorts"));
const SoundDetailPage = lazyWithRetry(() => import("@/pages/sound"));
const ChallengePage   = lazyWithRetry(() => import("@/pages/challenge"));
const WinnersPage     = lazyWithRetry(() => import("@/pages/winners"));
const HashtagPage     = lazyWithRetry(() => import("@/pages/hashtag"));
// ── Creator Streaming Platform pages ──
const ArtistPublic = lazyWithRetry(() => import("@/pages/artist-public"));
const PhotoPresetPage = lazyWithRetry(() => import("@/pages/photo-preset"));
const FanCollection = lazyWithRetry(() => import("@/pages/fan-collection"));
const ArtistSetup = lazyWithRetry(() => import("@/pages/artist-setup"));
const Publish = lazyWithRetry(() => import("@/pages/publish"));
const StreamTrackPage = lazyWithRetry(() => import("@/pages/stream/track"));
const StreamWatchPage = lazyWithRetry(() => import("@/pages/stream/watch"));
const StreamPlaylistPage = lazyWithRetry(() => import("@/pages/stream/playlist"));
const CreatorDomainsPage = lazyWithRetry(() => import("@/pages/creator-domains"));
const StoreDashboard = lazyWithRetry(() => import("@/pages/store-dashboard"));
import { SiteModeGate } from "@/components/site-mode/SiteMode";
import { NotificationsBell } from "@/components/discovery/NotificationsBell";
const CursorLab     = lazyWithRetry(() => import("@/pages/cursor-lab"));
const TourPlanner = lazyWithRetry(() => import("@/pages/tour"));
const MonetizationCoach = lazyWithRetry(() => import("@/pages/coach"));
const BrandDealCalculator = lazyWithRetry(() => import("@/pages/brand-calculator"));
const CreatorAcademy = lazyWithRetry(() => import("@/pages/academy"));
const Presave = lazyWithRetry(() => import("@/pages/presave"));
const UnlockGate = lazyWithRetry(() => import("@/pages/unlock"));
const SplitsAgreement = lazyWithRetry(() => import("@/pages/splits-agreement"));
const Scheduler = lazyWithRetry(() => import("@/pages/scheduler"));
const MoveHome = lazyWithRetry(() => import("@/pages/move-home"));
const CatalogImport = lazyWithRetry(() => import("@/pages/catalog-import"));
const TipPage = lazyWithRetry(() => import("@/pages/tip-page"));
const InterviewPrep = lazyWithRetry(() => import("@/pages/interview-prep"));
const AudioStudio = lazyWithRetry(() => import("@/pages/audio-studio"));
const MediaImport = lazyWithRetry(() => import("@/pages/import"));
const BrandingKit = lazyWithRetry(() => import("@/pages/branding-kit"));
const AnalyticsHub = lazyWithRetry(() => import("@/pages/analytics-hub"));
const SetlistBuilder = lazyWithRetry(() => import("@/pages/setlist"));
const Features = lazyWithRetry(() => import("@/pages/features"));
const Promote = lazyWithRetry(() => import("@/pages/promote"));
const OverlayAlertsPage = lazyWithRetry(() => import("@/pages/overlay-alerts"));
const OverlayGoalPage = lazyWithRetry(() => import("@/pages/overlay-goal"));
const OverlayNowPlayingPage = lazyWithRetry(() => import("@/pages/overlay-now-playing"));
const GoLive = lazyWithRetry(() => import("@/pages/go-live"));
const World = lazyWithRetry(() => import("@/pages/world"));
const StreamControllerPage = lazyWithRetry(() => import("@/pages/stream-controller"));
const LiveWatch = lazyWithRetry(() => import("@/pages/live-watch"));
const LiveGuest = lazyWithRetry(() => import("@/pages/live-guest"));
const PremierePage = lazyWithRetry(() => import("@/pages/premiere"));
const NfcCards = lazyWithRetry(() => import("@/pages/nfc-cards"));
const JewelryShop = lazyWithRetry(() => import("@/pages/jewelry-shop"));
const NfcCardProfile = lazyWithRetry(() => import("@/pages/nfc-card-profile"));
const BioPublic = lazyWithRetry(() => import("@/pages/bio-public"));
const ReviewPage = lazyWithRetry(() => import("@/pages/review"));
const SyncOneSheetPublic = lazyWithRetry(() => import("@/pages/sync-one-sheet-public"));
const Settings = lazyWithRetry(() => import("@/pages/settings"));
const LinkGame = lazyWithRetry(() => import("@/pages/link-game"));
const ThumbnailStudio = lazyWithRetry(() => import("@/pages/thumbnail-studio"));
const CarouselMaker = lazyWithRetry(() => import("@/pages/carousel-maker"));
const Books = lazyWithRetry(() => import("@/pages/books"));
const Library = lazyWithRetry(() => import("@/pages/library"));
const LabelPitch = lazyWithRetry(() => import("@/pages/label-pitch"));
const Contracts = lazyWithRetry(() => import("@/pages/contracts"));
const Movies = lazyWithRetry(() => import("@/pages/movies"));
const WebsiteBuilder = lazyWithRetry(() => import("@/pages/website-builder"));
const MediaDetector = lazyWithRetry(() => import("@/pages/media-detector"));
/* ── Worker 9: community — groups / events / DMs / explore ── */
const Groups = lazyWithRetry(() => import("@/pages/groups"));
const GroupDetail = lazyWithRetry(() => import("@/pages/group-detail"));
const Events = lazyWithRetry(() => import("@/pages/events"));
const EventDetailPage = lazyWithRetry(() => import("@/pages/event-detail"));
const Messages = lazyWithRetry(() => import("@/pages/messages"));
const Explore = lazyWithRetry(() => import("@/pages/explore"));
/* ── Orphaned feature pages wired up (site organization) ── */
const PressPublic = lazyWithRetry(() => import("@/pages/press-public"));
const SponsorDealDetail = lazyWithRetry(() => import("@/pages/sponsor-deal-detail"));
/* ── Phase 2 de-hosted pages: formerly Coach tabs, now real routes ── */
const BrandDeals = lazyWithRetry(() => import("@/pages/brand-deals"));
const Distribute = lazyWithRetry(() => import("@/pages/distribute"));
const Tips = lazyWithRetry(() => import("@/pages/tips"));
const Beats = lazyWithRetry(() => import("@/pages/beats"));
const Memberships = lazyWithRetry(() => import("@/pages/memberships"));
const Shoutouts = lazyWithRetry(() => import("@/pages/shoutouts"));
const Referrals = lazyWithRetry(() => import("@/pages/referrals"));
const TeamPage = lazyWithRetry(() => import("@/pages/team"));
const GroupPublic = lazyWithRetry(() => import("@/pages/group-public"));
const PressKit = lazyWithRetry(() => import("@/pages/press-kit"));
const EmailList = lazyWithRetry(() => import("@/pages/email-list"));
const Collabs = lazyWithRetry(() => import("@/pages/collabs"));
const Contests = lazyWithRetry(() => import("@/pages/contests"));
const ArcadePage = lazyWithRetry(() => import("@/pages/arcade"));
const PartyPage = lazyWithRetry(() => import("@/pages/party"));
const Storefronts = lazyWithRetry(() => import("@/pages/storefronts"));
const MyShop = lazyWithRetry(() => import("@/pages/my-shop"));
const Earnings = lazyWithRetry(() => import("@/pages/earnings"));
/* ── Phase 2: Academy / Go Live de-hosted pages ── */
const LlcGuide = lazyWithRetry(() => import("@/pages/llc-guide"));
const CopyrightAssistant = lazyWithRetry(() => import("@/pages/copyright"));
const CommunityManager = lazyWithRetry(() => import("@/pages/community"));
const PitchFixPage = lazyWithRetry(() => import("@/pages/pitch-fix"));
const CommunityGrantsPage = lazyWithRetry(() => import("@/pages/community-grants"));
const LiveShopping = lazyWithRetry(() => import("@/pages/live-shopping"));
const StoreBuy = lazyWithRetry(() => import("@/pages/store-buy"));
const StorefrontProduct = lazyWithRetry(() => import("@/pages/storefront-product"));
const StoreSuccess = lazyWithRetry(() => import("@/pages/store-success"));
const MyMusic = lazyWithRetry(() => import("@/pages/my-music"));
const StorefrontBuilder = lazyWithRetry(() => import("@/pages/storefront-builder"));
const ShopStorefront = lazyWithRetry(() => import("@/pages/shop"));
const Join = lazyWithRetry(() => import("@/pages/join"));/**
 * lazy() with a retry for chunk-load failures.
 *
 * A route chunk can fail to load for transient reasons (network blip) or
 * because a fresh deploy replaced the hashed chunk files (deploy skew) while
 * this tab still references the old names. Without a retry, the rejected
 * import unmounts the whole app into a dead blank page and only a manual
 * reload recovers. So: wait a beat and retry once; if the chunk is still
 * unreachable, do a full reload — that fetches a fresh index.html with the
 * current chunk hashes, which is exactly the manual recovery, automated.
 */
function lazyWithRetry<T extends ComponentType<any>>(
  importer: () => Promise<{ default: T }>,
) {
  return lazy(async () => {
    try {
      return await importer();
    } catch (firstError) {
      await new Promise((resolve) => setTimeout(resolve, 1500));
      try {
        return await importer();
      } catch {
        window.location.reload();
        throw firstError;
      }
    }
  });
}

/**
 * Catches render errors anywhere inside the routed page (including a chunk
 * that failed even after retry) and shows a one-click recovery instead of
 * unmounting the app into a dead blank page. Keyed by location so navigating
 * to another route clears a previous failure.
 */
/* App-shell copy helper (W9-C13): the error boundary is a class component,
   so it cannot call the useTranslation hook — resolve through i18n.t with
   the English source as fallback, same contract as lib/audio-context-menu. */
function appT(key: string, en: string): string {
  const v = i18n.t(key) as unknown as string;
  if (typeof v === "string" && v && v !== key) return v;
  return en;
}

class RouteErrorBoundary extends Component<
  { children: ReactNode },
  { error: Error | null }
> {
  state: { error: Error | null } = { error: null };

  static getDerivedStateFromError(error: Error) {
    return { error };
  }

  componentDidMount() {
    /* A mount with no error means routed content just rendered
       healthily — re-arm the one-shot chunk auto-reload for the next
       separate incident. A mount that is ALREADY tripped (the chunk
       is still failing after an auto-reload) leaves the guard set,
       which is what makes an auto-reload loop impossible. */
    if (!this.state.error) {
      try {
        clearChunkReloadGuard(window.sessionStorage);
      } catch {
        /* storage refusal — the guard simply stays as it was */
      }
    }
  }

  componentDidCatch(error: Error, info: ErrorInfo) {
    console.error("[RouteErrorBoundary]", error, info.componentStack);
    /* Self-report the trip (lib/boundary-report): route path, error
       name + truncated message, chunk-shaped or not, build id when
       the bundle carries one → POST /api/client-errors → one server
       log line. Until this existed, a trip's only trace was the
       console line above in the visitor's own browser, and two owner
       trips on Oct 28 2026 were undiagnosable by construction. The
       helpers never throw; the extra try/catch is belt-and-braces so
       telemetry can never take down the fallback screen itself. */
    try {
      reportBoundaryTrip(
        buildBoundaryReport(error, {
          route: window.location.pathname,
          build:
            (import.meta.env as { VITE_BUILD_ID?: string }).VITE_BUILD_ID ??
            null,
        }),
      );
      /* Chunk-shaped trips get ONE automatic reload — the manual
         "Try again" tap, automated — guarded by a sessionStorage
         flag so it can never loop (see lib/boundary-report). */
      tryChunkAutoReload(error, {
        storage: window.sessionStorage,
        reload: () => window.location.reload(),
      });
    } catch {
      /* the fallback screen below is the recovery — protect it */
    }
  }

  render() {
    if (this.state.error) {
      return (
        <div className="min-h-[60vh] flex items-center justify-center px-6 py-16 relative overflow-hidden">
          <div
            aria-hidden
            className="absolute left-1/2 top-1/2 -translate-x-1/2 -translate-y-1/2 w-[480px] h-[480px] rounded-full bg-primary/[0.06] blur-[120px] pointer-events-none"
          />
          <div className="relative max-w-sm text-center space-y-4">
            <div className="mx-auto h-14 w-14 rounded-2xl bg-primary/10 border border-primary/30 flex items-center justify-center overflow-hidden">
              {/* The King himself, never a stock emoji glyph — the
                  character icon asset (same mark as the app icon). */}
              <img
                src={`${import.meta.env.BASE_URL}icon-192.png`}
                alt={appT("appShell.thy_cheat_code_the_king_shark", "Thy Cheat Code, the King Shark")}
                className="h-full w-full object-cover"
                draggable={false}
              />
            </div>
            <p className="text-white font-bold text-lg">
              {appT("delight.errorTitle", "The vault guards tripped.")}
            </p>
            <p className="text-white/50 text-sm leading-relaxed">
              {appT("appShell.something_glitched_on_our_side_nothing", "Something glitched on our side — nothing you made was lost. Give it a second and try again, your highness.")}
            </p>
            <button
              type="button"
              onClick={() => window.location.reload()}
              className="inline-flex items-center justify-center px-5 py-2.5 rounded-xl text-sm font-semibold bg-primary text-black hover:brightness-110 transition"
            >
              {appT("shop.retryLoad", "Try again")}
            </button>
          </div>
        </div>
      );
    }
    return this.props.children;
  }
}

const queryClient = new QueryClient();

function ScrollToTop() {
  const [location] = useLocation();
  useEffect(() => { window.scrollTo(0, 0); }, [location]);
  return null;
}

function RouteFallback() {

  return (
    <div className="min-h-screen flex items-center justify-center bg-black no-throne-bg">
      <Loader2 className="h-8 w-8 animate-spin text-primary" />
    </div>
  );
}

/**
 * Authenticated app layout: the interactive video banner strip sits on top
 * (exactly where the old toolbar lived), with persistent sidebar navigation
 * (plus the admin-only Admin link) beside the page content. The sidebar is
 * collapsible on desktop — the collapsed choice persists in localStorage —
 * and a floating expand button guarantees the user can always bring it
 * back. On mobile the sidebar renders as a drawer opened by the floating
 * MobileSidebarTrigger (the old desktop-only expand button had no mobile
 * equivalent). The video editor keeps its full-viewport studio surface and
 * stays outside this layout.
 */
/* Query-preserving redirect — wouter's <Redirect> drops the incoming query
   string, which breaks deep-links like /thumbnail-maker?template=<slug>
   (used by the public /templates/thumbnails gallery). Merges the target's
   own params with any incoming ones (incoming wins). */
function QueryPreservingRedirect({ to }: { to: string }) {
  const [, navigate] = useLocation();
  useEffect(() => {
    const [base, existing] = to.split("?");
    const merged = new URLSearchParams(existing ?? "");
    const incoming = new URLSearchParams(window.location.search);
    incoming.forEach((value, key) => merged.set(key, value));
    const qs = merged.toString();
    navigate(qs ? `${base}?${qs}` : base, { replace: true });
  }, [to, navigate]);
  return null;
}

/* Phase 2 route wrappers: inside Coach, ?subtab= was forwarded to these
   two pages as initialTab. The wrappers keep that contract on the
   standalone routes (the pages also self-read ?tab= when it is absent). */
function BrandDealsRoute() {
  const subtab = new URLSearchParams(useSearch()).get("subtab");
  return (
    <BrandDeals
      initialTab={subtab === "pitch" || subtab === "finder" || subtab === "marketplace" ? subtab : undefined}
    />
  );
}

function DistributeRoute() {
  const subtab = new URLSearchParams(useSearch()).get("subtab");
  return (
    <Distribute
      initialTab={subtab === "plan" || subtab === "new" || subtab === "releases" ? subtab : undefined}
    />
  );
}

function AuthedLayout({ children }: { children: ReactNode }) {
  /* Signature sounds (UPGRADES 183): load the signed-in account's
     sound switches into the one engine as soon as the session is
     known — every surface (bell, World, toasts, King's moments)
     gates on them, so no sound can outrun the account's settings. */
  const { user, getAccessToken } = useAuth();
  useEffect(() => {
    if (user) void loadSoundPrefsIntoEngine(getAccessToken);
  }, [user, getAccessToken]);

  const [sidebarCollapsed, setSidebarCollapsed] = useSidebarCollapsed();
  const [location] = useLocation();
  /* Homepage keeps its full-bleed stage design — no content panel. */
  const isHome = location === "/";

  // Sidebar preview: start open so the user sees where everything is,
  // then auto-close after a moment — but NEVER out from under an
  // active user (QC-200 fix #3). The auto-collapse controller holds
  // off while the pointer is over the sidebar or focus is inside it,
  // honours an interaction grace window after the sidebar is used,
  // restarts the full delay when engagement ends, and is cancelled
  // outright by any manual toggle. See hooks/use-sidebar-auto-collapse.
  useEffect(() => {
    setSidebarCollapsed(false);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  const { noteManualToggle } = useSidebarAutoCollapse({
    onCollapse: () => setSidebarCollapsed(true),
  });

  const handleOpenChange = (open: boolean) => {
    noteManualToggle();
    setSidebarCollapsed(!open);
  };

  return (
    <SidebarProvider
      open={!sidebarCollapsed}
      onOpenChange={handleOpenChange}
    >
      <div className="flex min-h-svh w-full">
        {/* S1000-A01: skip link — keyboard users jump straight to the
            content instead of tabbing through the header + sidebar on
            every page. Visually hidden until focused. */}
        <a
          href="#main-content"
          className="sr-only focus:not-sr-only focus:absolute focus:left-4 focus:top-4 focus:z-[100] focus:rounded-lg focus:bg-[#d4af37] focus:px-4 focus:py-2 focus:font-bold focus:text-black"
        >
          {appT("appShell.skipToContent", "Skip to main content")}
        </a>
        {!isHome && <AppSidebar />}
        <div className="min-w-0 flex-1 flex flex-col">
          <div className="sticky top-0 z-40 relative">
            {!location.startsWith("/video-editor") && <VideoBanner />}
            <div className="absolute right-3 top-1/2 -translate-y-1/2">
              <NotificationsBell />
            </div>
          </div>
          <main id="main-content" className="min-w-0 flex-1 relative">
            <ThyCheatCodeHost />
            {isHome ? (
              children
            ) : (
              <div className="content-panel mx-4 my-4 md:mx-6 md:my-6 p-4 md:p-6 min-h-[calc(100%-2rem)]">
                {children}
              </div>
            )}
          </main>
        </div>
        {/* Homepage D2 fix (owner-approved Gate-1 preview, Nov 11,
            2026): the sidebar is never mounted on the homepage, so
            the expand button is gated off there exactly like
            MobileSidebarTrigger below — on the homepage it was a
            dead control toggling state with no visible effect. On
            every other route it renders and works as before. */}
        {!isHome && (
          <ExpandSidebarButton
            collapsed={sidebarCollapsed}
            onExpand={() => {
              /* Re-opening by hand is a manual toggle too: it cancels
                 the auto-collapse instead of fighting it (the old bare
                 setSidebarCollapsed call never marked the sidebar as
                 user-touched). */
              noteManualToggle();
              setSidebarCollapsed(false);
            }}
          />
        )}
        <LiveBadge />
        {!isHome && <MobileSidebarTrigger />}
        <FloatingStarLevel />
        <FloatingAdminPanel />
        {(isHome || location.startsWith("/settings")) && <FloatingLanguageSwitcher />}
        <PWAInstallPrompt />
        <FeedbackPromptHost />
        {typeof window !== "undefined" && <OnboardingTour />}
        {typeof window !== "undefined" && <StreamingPlayerBar />}
      </div>
    </SidebarProvider>
  );
}

/**
 * NotFound — the router catch-all, with the C-14 (Stack 400) re-check.
 *
 * The Switch lands here when no declared route matched the location it
 * evaluated. On a cold load that evaluation can run against a mid-auth-
 * flip location and fall through for a page that EXISTS (the transient
 * /tools/* 404s of Nov 8): the gate now holds its settled verdict
 * through flips (GuestGate + holdGateVerdict), and this wrapper is the
 * second half — before painting the 404, re-check the path against the
 * route matrix (isRegisteredRoutePath, lib/guest-gate-verdict.ts). A
 * REGISTERED path is a real page, so the catch-all shows the house
 * loader instead of the 404: the fallback is transient by construction,
 * because the moment the tree re-renders on the settled location the
 * real route matches and this unmounts. A genuinely unknown path is
 * not registered and keeps the honest 404 immediately.
 */
function NotFound() {
  const [location] = useLocation();
  if (isRegisteredRoutePath(location)) {
    return <WittyLoader />;
  }
  return <NotFoundPage />;
}

function AppShell() {
  const [location] = useLocation();
  /* Capture referral code from ?ref= (e.g. /?ref=ABC123) — persisted for
   * post-signup credit award. Runs on every navigation, not just first
   * mount: a ?ref= that arrives via in-app navigation (no remount)
   * would otherwise be missed. AuthContext binds the stored code to the
   * account once a session exists (after email confirmation). */
  useEffect(() => {
    try {
      const params = new URLSearchParams(window.location.search);
      const ref = params.get("ref");
      if (ref && /^[A-Za-z0-9]{4,16}$/.test(ref)) {
        localStorage.setItem("bdv_referral_code", ref.toUpperCase());
      }
      /* Capture waitlist invite code from ?invite= (e.g. /invite/ABC123 deep
       * links) — persisted so signup can auto-apply it to the inviter. */
      const invite = params.get("invite");
      if (invite && /^[A-Za-z0-9]{4,16}$/.test(invite)) {
        localStorage.setItem("bdv_waitlist_invite", invite.toUpperCase());
      }
    } catch { /* noop */ }
  }, [location]);
  /* The video editor is a full-viewport studio surface — the marketing site
   * footer doesn't belong under it. Same for the client review page: it's a
   * focused, premium client surface, not a marketing page. */
  const hideFooter = location.startsWith("/video-editor") || location.startsWith("/review");
  /* Marketing pages (outside the sidebar layout) where Thy Cheat Code coaches
   * in-flow. Auth/legal/fan pages are excluded by the host itself. */
  const marketingCoachRoute = ["/pricing", "/shows"]
    .includes(location.split("?")[0].split("#")[0]);
  /* Stream overlays (stack900 C2 + D3): /overlay/* pages are browser
   * sources for OBS / Streamlabs — the program output itself. They
   * render with NO shell at all (no sidebar, no floating furniture,
   * no chat, no guest gate): the page must be a clean transparent
   * stage, and the overlay token in the URL is its only credential.
   * An unknown /overlay/* path renders nothing — a browser source
   * showing a 404 page on stream would be worse than a blank one.
   * One Switch holds all three overlay routes (composed at the
   * stack900 join from C2's and D3's twin branches). */
  if (location.startsWith("/overlay/")) {
    return (
      <Suspense fallback={null}>
        <Switch>
          <Route path="/overlay/alerts"><OverlayAlertsPage /></Route>
          <Route path="/overlay/goal"><OverlayGoalPage /></Route>
          <Route path="/overlay/now-playing"><OverlayNowPlayingPage /></Route>
        </Switch>
      </Suspense>
    );
  }
  return (
    <>
      {/* Marble Splash (owner ruling, Nov 8, 2026): the slim stone
          strip is the shell's first in-flow element, riding every
          route this shell renders. The /overlay/* early return above
          keeps stream overlays shell-less, as designed. */}
      <MarbleTopStrip />
      <PushSubscriptionRepair />
      <ScrollToTop />
      {typeof window !== "undefined" && <FloatingThemeToggle />}
      {/* The Reverse Door (owner, 2026-10-17): every page carries a way
          into the World. Shell furniture beside the theme toggle, so it
          shows on every route AppShell renders — guests included; the
          button hides itself only on /world. */}
      {typeof window !== "undefined" && <EnterWorldButton />}
      {typeof window !== "undefined" && !location.startsWith("/video-editor") && <BowDownAIGuide />}
      {typeof window !== "undefined" && <ThyCheatCodeChat />}
      {typeof window !== "undefined" && <GuideMe />}
      {typeof window !== "undefined" && <HelpPanel />}
      {typeof window !== "undefined" && <CheatCodeEasterEgg />}
      {typeof window !== "undefined" && <CheatCodeJackpot />}
      {typeof window !== "undefined" && <DailyBonusModal />}
      {typeof window !== "undefined" && <ExtensionPromoModal />}
      {typeof window !== "undefined" && <MysteryCrate />}
      {typeof window !== "undefined" && <CustomCursor />}
      {marketingCoachRoute && <ThyCheatCodeHost />}
      <Suspense fallback={<RouteFallback />}>
        <RouteErrorBoundary key={location}>
        {/* Access lockdown (Lane 2): the GuestGate wraps the whole
            routed tree — both Switches — and judges every navigation
            at the shell level. SiteMode never reaches here:
            SiteModeGate renders INSTEAD of AppShell on creator
            custom domains, so those hosts stay gate-free. */}
        <GuestGate>
        <Switch>
          {/* Auth routes */}
          <Route path="/login"><Login /></Route>
          <Route path="/signup"><Signup /></Route>
          <Route path="/qr-login"><QRLoginApprove /></Route>
          <Route path="/reset-password"><ResetPassword /></Route>

          {/* Marketing (home lives inside the sidebar layout below) */}
          <Route path="/pricing"><Pricing /></Route>
          <Route path="/creator-pricing"><CreatorPricing /></Route>
          <Route path="/waitlist"><Redirect to="/beta-access" /></Route>
          {/* /extension and /app moved inside AuthedLayout with the
              other My Studio doors (stack-50 find-shell) — /download
              keeps its outer marketing placement. */}
          <Route path="/download"><Download /></Route>
          <Route path="/templates"><TemplatesHub /></Route>
          <Route path="/templates/videos"><VideoTemplates /></Route>
          <Route path="/templates/thumbnails"><ThumbnailTemplates /></Route>
          <Route path="/templates/hooks"><HookTemplates /></Route>
          <Route path="/templates/captions"><CaptionPacks /></Route>
          {/* SEO programmatic pages — public, no login, prerendered at build */}
          <Route path="/tools"><ToolsIndex /></Route>
          <Route path="/tools/ai-thumbnail-maker"><ToolPageBySlug slug="ai-thumbnail-maker" /></Route>
          <Route path="/tools/ai-hook-generator"><ToolPageBySlug slug="ai-hook-generator" /></Route>
          <Route path="/tools/ai-music-video-maker"><ToolPageBySlug slug="ai-music-video-maker" /></Route>
          <Route path="/tools/ai-caption-generator"><ToolPageBySlug slug="ai-caption-generator" /></Route>
          <Route path="/tools/ai-clip-maker"><ToolPageBySlug slug="ai-clip-maker" /></Route>
          <Route path="/tools/ai-song-maker"><ToolPageBySlug slug="ai-song-maker" /></Route>
          <Route path="/free-tools"><FreeTools /></Route>
          <Route path="/for"><ForIndex /></Route>
          <Route path="/for/youtubers"><VerticalHubBySlug slug="youtubers" /></Route>
          <Route path="/for/podcasters"><VerticalHubBySlug slug="podcasters" /></Route>
          <Route path="/for/streamers"><VerticalHubBySlug slug="streamers" /></Route>
          <Route path="/for/musicians"><VerticalHubBySlug slug="musicians" /></Route>
          <Route path="/for/tiktokers"><VerticalHubBySlug slug="tiktokers" /></Route>
          <Route path="/for/educators"><VerticalHubBySlug slug="educators" /></Route>
          <Route path="/genres/hip-hop"><GenreHubBySlug slug="hip-hop" /></Route>
          <Route path="/genres/pop"><GenreHubBySlug slug="pop" /></Route>
          <Route path="/genres/edm"><GenreHubBySlug slug="edm" /></Route>
          <Route path="/genres/rock"><GenreHubBySlug slug="rock" /></Route>
          <Route path="/genres/rnb"><GenreHubBySlug slug="rnb" /></Route>
          <Route path="/genres/lofi"><GenreHubBySlug slug="lofi" /></Route>
          <Route path="/genres/country"><GenreHubBySlug slug="country" /></Route>
          <Route path="/genres/trap"><GenreHubBySlug slug="trap" /></Route>
          {/* Discovery — public, no login: charts + Local Scenes stay
              out here. The member discovery family (search, browse,
              vertical + genre hubs, showcase) moved inside
              AuthedLayout with Explore and Trending — see the
              discovery ring in the inner Switch (stack-50 find-shell). */}
          <Route path="/charts"><Charts /></Route>
          {/* Local Scenes (Stack-200 N10) — declared-city pages inside the discovery family */}
          <Route path="/scenes"><ScenesDirectory /></Route>
          <Route path="/scenes/:slug"><SceneCityPage /></Route>
          <Route path="/albums/:slug"><PublicAlbumPage /></Route>
          <Route path="/plan/:slug"><PlanPublic /></Route>
          <Route path="/beta-access"><BetaAccess /></Route>
          <Route path="/invite/:code"><InvitePage /></Route>
          <Route path="/contact"><Contact /></Route>
          <Route path="/terms"><Terms /></Route>
          <Route path="/privacy"><Privacy /></Route>
          <Route path="/refund-policy"><RefundPolicy /></Route>
          <Route path="/moderation"><ModerationPolicy /></Route>
          <Route path="/randomizer"><Redirect to="/hooks?tab=dice" /></Route>
          <Route path="/sounds"><Redirect to="/audio-studio?tab=sounds" /></Route>
          <Route path="/sound-library"><Redirect to="/audio-studio?tab=sounds" /></Route>
          {/* Shorts — vertical feed, sound pages, challenge pages, hashtag hub (public) */}
          <Route path="/shorts"><ShortsFeed /></Route>
          <Route path="/sound/:id"><SoundDetailPage /></Route>
          {/* Winners' circle — before /challenge/:slug so the Switch matches the longer path first */}
          <Route path="/challenge/:slug/winners"><WinnersPage /></Route>
          <Route path="/winners"><WinnersPage /></Route>
          <Route path="/challenge/:slug"><ChallengePage /></Route>
          <Route path="/hashtag/:tag"><HashtagPage /></Route>
          {/* Creator Streaming Platform — public surfaces */}
          <Route path="/artist/:slug"><ArtistPublic /></Route>
          <Route path="/group/:slug"><GroupPublic /></Route>
          <Route path="/photo-preset/:slug"><PhotoPresetPage /></Route>
          <Route path="/collection/:slug"><FanCollection /></Route>
          <Route path="/track/:id"><StreamTrackPage /></Route>
          <Route path="/watch/:id"><StreamWatchPage /></Route>
          <Route path="/live/:id"><LiveWatch /></Route>
          <Route path="/live/guest/:token"><LiveGuest /></Route>
          <Route path="/premiere/:id"><PremierePage /></Route>
          {/* Broadcast channels + premieres live in /go-live's Broadcast
              tab (BroadcastChannelsPanel — docked there by Stack 200
              Lane C item 2 after the standalone page was retired by the
              2026-10-18 findability fix). The old path keeps working as
              a redirect — no inbound link breaks. */}
          <Route path="/broadcast"><Redirect to="/go-live" /></Route>
          {/* Dead-link aliases (Stack-100 #3, Lane A): the Stack-100 #2
              push report linked these seven paths and every one 404'd —
              page-file names and bare index paths that were never routes.
              Each alias lands on the real surface: the renamed page, the
              index, or the hub where the param'd pages are discovered.
              Detail pages keep their param routes (/challenge/:slug,
              /albums/:slug, /hashtag/:tag, /groups/:slug, /tips/:handle,
              /c/:slug) — the bare names just needed a front door. */}
          <Route path="/sponsor-dashboard"><Redirect to="/brand-deals?tab=manage" /></Route>
          <Route path="/tip-page"><Redirect to="/tips" /></Route>
          <Route path="/nfc-card-profile"><Redirect to="/nfc-cards" /></Route>
          <Route path="/group-detail"><Redirect to="/groups" /></Route>
          <Route path="/challenge"><Redirect to="/contests" /></Route>
          <Route path="/albums"><Redirect to="/my-projects?tab=songs" /></Route>
          <Route path="/hashtag"><Redirect to="/trending" /></Route>
          <Route path="/playlist/:id"><StreamPlaylistPage /></Route>
          <Route path="/comment-replies"><QueryPreservingRedirect to="/community?tab=replies" /></Route>
          <Route path="/content-calendar"><QueryPreservingRedirect to="/scheduler?tab=calendar" /></Route>
          <Route path="/sponsors"><Redirect to="/brand-deals?tab=marketplace" /></Route>
          <Route path="/shows"><Redirect to="/go-live?tab=shows" /></Route>
          {/* Bare /presave front door (route-truth J4): presaves live
              at /presave/:slug; the Spotify account-presave callback
              redirects failures (and slug-less successes) to the BARE
              path, which had no route and served the 404. Presave
              campaigns are managed at /distribute — the bare name
              lands there, like the other bare-name front doors. */}
          <Route path="/presave"><Redirect to="/distribute" /></Route>
          <Route path="/presave/:slug"><Presave /></Route>
          <Route path="/unlock/:slug"><UnlockGate /></Route>
          <Route path="/splits/:slug"><SplitsAgreement /></Route>
          <Route path="/upscale"><Redirect to="/video-editor?tab=upscale" /></Route>
          <Route path="/tips/:handle"><TipPage /></Route>
          {/* Bare /shop front door (stack700): storefronts live at
              /shop/:slug, are displayed as "/shop/{handle}", and are
              discovered at /storefronts — the same fallback
              lib/profile-shop-link.ts encodes for a shop with no
              handle. The bare name had no route and served the 404. */}
          <Route path="/shop"><Redirect to="/storefronts" /></Route>
          <Route path="/shop/:slug"><ShopStorefront /></Route>
          <Route path="/storefront/product/:id"><StorefrontProduct /></Route>
          <Route path="/watermark-removal"><Redirect to="/video-editor?tab=upscale" /></Route>
          <Route path="/audio-cleanup"><Redirect to="/audio-studio?tab=cleanup" /></Route>
          <Route path="/analytics"><Redirect to="/analytics-hub?tab=connected" /></Route>
          <Route path="/logo-maker"><Redirect to="/branding-kit?tab=logo" /></Route>
          <Route path="/virality-check"><Redirect to="/analytics-hub?tab=virality" /></Route>
          <Route path="/intros-outros"><Redirect to="/branding-kit?tab=intros" /></Route>
          <Route path="/stream-pack"><Redirect to="/branding-kit?tab=stream" /></Route>
          {/* Public press kit view + email-list join landing (fan-facing) */}
          <Route path="/press/:handle"><PressPublic /></Route>
          <Route path="/join/:handle"><Join /></Route>
          <Route path="/guides"><Redirect to="/academy?tab=guides" /></Route>
          <Route path="/clip-maker"><Redirect to="/video-editor?tab=repurpose" /></Route>
          {/* Query-preserving: Stripe's branding-shop return lands here
              carrying ?order=…&paid=1, and BrandingShop needs that query
              to land the buyer on My Orders with the payment-received
              banner — wouter's <Redirect> would drop it. */}
          <Route path="/branding-shop"><QueryPreservingRedirect to="/branding-kit?tab=shop" /></Route>
          {/* Public NFC smart-card profile (tap/QR destination) */}
          <Route path="/c/:slug"><NfcCardProfile /></Route>
          {/* Public link-in-bio page (no login) — viral fan surface */}
          <Route path="/bio/:slug"><BioPublic /></Route>
          {/* Public client review page (tokenized, no login) — the client's handshake with the product */}
          <Route path="/review/:token"><ReviewPage /></Route>
          {/* Public sync one-sheet (tokenized, no login) — shareable supervisor link with ?ref=CODE */}
          <Route path="/sync-one-sheet/:token"><SyncOneSheetPublic /></Route>

          {/* Protected app pages — inside the sidebar layout */}
          {/* The video editor keeps its full-viewport studio surface. */}
          <Route path="/video-editor"><ProtectedRoute><VideoEditor /></ProtectedRoute></Route>
          <Route>
            <AuthedLayout>
              <Switch>
                {/* Home is public: signed-in visitors are redirected to
                    /choose-artist by the page itself; everyone gets the
                    sidebar + banner shell. */}
                <Route path="/"><Home /></Route>
                <Route path="/dashboard"><ProtectedRoute><Dashboard /></ProtectedRoute></Route>
                <Route path="/choose-artist"><ProtectedRoute><ChooseArtist /></ProtectedRoute></Route>
                <Route path="/my-projects"><ProtectedRoute><MyProjects /></ProtectedRoute></Route>
                <Route path="/generations"><Redirect to="/my-projects?tab=history" /></Route>
                <Route path="/artist-vault"><ProtectedRoute><ArtistVault /></ProtectedRoute></Route>
                <Route path="/make-song"><CreateRedirect to="/create?panel=song" /></Route>
                <Route path="/make-video"><CreateRedirect to="/create?panel=video" /></Route>
                {/* Legacy video-studio surface retired (findability fix,
                    2026-10-18): Visual Vibes at /video-editor is the one
                    video editor. The old path keeps working as a redirect. */}
                <Route path="/video-studio"><Redirect to="/video-editor" /></Route>
                <Route path="/song-and-video"><CreateRedirect to="/create?panel=song-video" /></Route>
                <Route path="/create"><ProtectedRoute><Create /></ProtectedRoute></Route>
                {/* Auto-Clipper (stack1600 step 4): the unified clipper
                    docked in CREATE — one front door over the scan,
                    Quick Find, cut, reframe, captions and export rails. */}
                <Route path="/auto-clipper"><ProtectedRoute><AutoClipper /></ProtectedRoute></Route>
                <Route path="/promo-clip"><QueryPreservingRedirect to="/video-editor?tab=promo-clips" /></Route>
                <Route path="/thumbnail"><QueryPreservingRedirect to="/thumbnail-studio?tab=generate" /></Route>
                <Route path="/thumbnails"><QueryPreservingRedirect to="/thumbnail-studio?tab=library" /></Route>
                <Route path="/credit-history"><ProtectedRoute><CreditHistory /></ProtectedRoute></Route>
                <Route path="/settings"><ProtectedRoute><Settings /></ProtectedRoute></Route>
                {/* Link Crownfall Run (Stack D): the short path the
                    game names on its link screen — the member enters
                    the game's device code here and the install is
                    bound to their account. Locked route (access law):
                    signed-out visitors get the sign-in door with the
                    return-to this page. */}
                <Route path="/link-game"><ProtectedRoute><LinkGame /></ProtectedRoute></Route>
                {/* Cursor Settings — permanent page (linked from
                    Settings; no sidebar link). One-website shell
                    (stack-50 find-shell): it used to render OUTSIDE
                    the shell with no door back, stranding the member
                    on a chrome-less page — now inside AuthedLayout
                    like its sibling Settings surfaces, and the page
                    itself carries a back door to /settings. */}
                <Route path="/cursor-lab"><CursorLab /></Route>
                <Route path="/my-clips"><Redirect to="/my-projects?tab=myclips" /></Route>
                <Route path="/admin"><ProtectedRoute><Admin /></ProtectedRoute></Route>
                <Route path="/songs"><QueryPreservingRedirect to="/my-projects?tab=songs" /></Route>
                <Route path="/locations"><Redirect to="/video-editor?tab=locations" /></Route>
                <Route path="/thumbnail-maker"><QueryPreservingRedirect to="/thumbnail-studio?tab=generate" /></Route>
                <Route path="/thumbnail-studio"><ProtectedRoute><ThumbnailStudio /></ProtectedRoute></Route>
                <Route path="/carousel-maker"><ProtectedRoute><CarouselMaker /></ProtectedRoute></Route>
                <Route path="/books"><ProtectedRoute><Books /></ProtectedRoute></Route>
                <Route path="/library"><ProtectedRoute><Library /></ProtectedRoute></Route>
                <Route path="/cartoon-studio"><Redirect to="/create?panel=cartoon" /></Route>
                <Route path="/merch"><QueryPreservingRedirect to="/branding-kit?tab=shop&subtab=merch" /></Route>
                <Route path="/playlist-pitch"><QueryPreservingRedirect to="/label-pitch?mode=playlists" /></Route>
                <Route path="/label-pitch"><ProtectedRoute><LabelPitch /></ProtectedRoute></Route>
                <Route path="/channel-audit"><Redirect to="/analytics-hub?tab=channel-audit" /></Route>
                <Route path="/contracts"><ProtectedRoute><Contracts /></ProtectedRoute></Route>
                <Route path="/movies"><ProtectedRoute><Movies /></ProtectedRoute></Route>
                {/* Parked until after launch (owner order): admins only —
                    AdminRoute bounces signed-in non-admins to /dashboard. */}
                <Route path="/website-builder"><ProtectedRoute><AdminRoute><WebsiteBuilder /></AdminRoute></ProtectedRoute></Route>
                <Route path="/detector"><ProtectedRoute><MediaDetector /></ProtectedRoute></Route>
                <Route path="/sponsorship-outreach"><Redirect to="/brand-deals?tab=pitch" /></Route>
                <Route path="/release-checklist"><Redirect to="/distribute?tab=plan" /></Route>
                <Route path="/go-live"><ProtectedRoute><GoLive /></ProtectedRoute></Route>
                <Route path="/go-live/controller"><ProtectedRoute><StreamControllerPage /></ProtectedRoute></Route>
                {/* The World is open to guests (look-only) — no ProtectedRoute on purpose. */}
                <Route path="/world"><World /></Route>
                <Route path="/discord-bot"><Redirect to="/go-live?tab=discord" /></Route>
                <Route path="/jewelry"><Redirect to="/branding-kit?tab=jewelry" /></Route>
                <Route path="/gamers"><Redirect to="/go-live?tab=gamers" /></Route>
                {/* ── Wired-up orphaned pages (site organization) ── */}
                <Route path="/caption-styler"><QueryPreservingRedirect to="/hooks?tab=styler" /></Route>
                <Route path="/cover-art"><QueryPreservingRedirect to="/create?panel=coverart" /></Route>
                <Route path="/lyric-video"><Redirect to="/video-editor?tab=lyric-video" /></Route>
                <Route path="/translate"><QueryPreservingRedirect to="/video-editor?tab=translate" /></Route>
                <Route path="/script-writer"><Redirect to="/hooks?tab=scripts" /></Route>
                <Route path="/repurpose"><QueryPreservingRedirect to="/video-editor?tab=repurpose" /></Route>
                <Route path="/trends"><Redirect to="/scheduler?tab=trends" /></Route>
                {/* Discovery feed — new drops from followed creators (auth) */}
                <Route path="/feed"><Redirect to="/home?view=drops" /></Route>
                <Route path="/thumbnail-test"><QueryPreservingRedirect to="/thumbnail-studio?tab=abtest" /></Route>
                <Route path="/audio-studio"><ProtectedRoute><AudioStudio /></ProtectedRoute></Route>
                <Route path="/ai-audio"><QueryPreservingRedirect to="/audio-studio?tab=aiaudio" /></Route>
                <Route path="/vocal-removal"><Redirect to="/audio-studio?tab=stems&mode=vocals" /></Route>
                <Route path="/voiceover"><Redirect to="/audio-studio?tab=voiceover" /></Route>
                {/* C-21 one-door consolidation: posting and managing
                    marketplace deals live inside Brand Deals now — the
                    old standalone routes redirect to their tabs so old
                    bookmarks and links land in the right place. The
                    deal-detail page stays a page (notifications and
                    Stripe escrow returns carry /sponsors/:id links). */}
                <Route path="/sponsors/post"><Redirect to="/brand-deals?tab=post" /></Route>
                <Route path="/sponsors/dashboard"><Redirect to="/brand-deals?tab=manage" /></Route>
                <Route path="/sponsors/:id"><ProtectedRoute><SponsorDealDetail /></ProtectedRoute></Route>
                <Route path="/titles"><Redirect to="/hooks?tab=titles" /></Route>
                <Route path="/community"><CommunityManager /></Route>
                {/* Pitch & Fix (UPGRADES 196): inside the shell in the
                    Social/community flow — boards are public reads,
                    the doors require sign-in at the API. */}
                <Route path="/pitch-fix"><PitchFixPage /></Route>
                <Route path="/community-grants"><CommunityGrantsPage /></Route>
                <Route path="/mastering"><Redirect to="/audio-studio?tab=master&mode=quick" /></Route>
                <Route path="/mix-master"><QueryPreservingRedirect to="/audio-studio?tab=master" /></Route>
                <Route path="/stems"><QueryPreservingRedirect to="/audio-studio?tab=stems" /></Route>
                <Route path="/sfx"><QueryPreservingRedirect to="/audio-studio?tab=aiaudio&sub=sfx" /></Route>
                <Route path="/samples"><QueryPreservingRedirect to="/audio-studio?tab=aiaudio&sub=samples" /></Route>
                <Route path="/podcast"><QueryPreservingRedirect to="/audio-studio?tab=podcast" /></Route>
                <Route path="/beat-maker"><QueryPreservingRedirect to="/audio-studio?tab=aiaudio&sub=beats" /></Route>
                <Route path="/hub"><CreateRedirect to="/create?panel=hub" /></Route>
                <Route path="/messages"><ProtectedRoute><Messages /></ProtectedRoute></Route>
                {/* One-website shell, social ring (stack1400 org wave,
                    audit §1a): the signed-in social surfaces — the Feed
                    home (a sidebar door), Saved, Post, Trending, Remix,
                    and the Worker 9 community trio Explore / Groups /
                    Events with their detail pages — rendered OUTSIDE
                    the sidebar layout. All are locked for guests in
                    the public-routes matrix (GuestGate bounces guests
                    to /login before either Switch renders), so the
                    wrap changes nothing signed-out; signed-in, the
                    sidebar now survives the whole Social section.
                    Same pages, same ProtectedRoute guards — placement
                    only. (The old outer comment called groups/events/
                    explore "public": the gate has locked them since
                    the access lockdown; DMs were already inside.) */}
                <Route path="/home"><ProtectedRoute><SocialHome /></ProtectedRoute></Route>
                <Route path="/trending"><Trending /></Route>
                <Route path="/remix"><Remix /></Route>
                <Route path="/saved"><ProtectedRoute><Saved /></ProtectedRoute></Route>
                <Route path="/post/:id"><ProtectedRoute><PostPage /></ProtectedRoute></Route>
                <Route path="/explore"><Explore /></Route>
                <Route path="/groups"><Groups /></Route>
                <Route path="/groups/:slug"><GroupDetail /></Route>
                <Route path="/events"><Events /></Route>
                <Route path="/events/:id"><EventDetailPage /></Route>
                {/* One-website shell, discovery ring (stack-50
                    find-shell): Explore and Trending already live
                    inside the shell, but their own family — Search,
                    Browse, the genre and vertical hubs, Showcase —
                    rendered OUTSIDE it, so one tap on Explore's own
                    Browse/Search doors threw the member out of the
                    sidebar mid-flow and the family pinballed in and
                    out of the shell. Same pages, same elements —
                    placement only. GuestGate judges by path above
                    both Switches, so the signed-out lock on every
                    one of these paths is unchanged; the prerendered
                    SEO hubs (/for/* and /genres/<slug>) are a
                    separate family and stay outside by design, as
                    does public /charts. */}
                <Route path="/search"><DiscoverySearch /></Route>
                <Route path="/browse"><Browse /></Route>
                <Route path="/vertical/:vertical"><VerticalPage /></Route>
                <Route path="/genres"><Genres /></Route>
                <Route path="/genre/:genre"><GenrePage /></Route>
                <Route path="/showcase"><Showcase /></Route>
                <Route path="/showcase/:slug"><ShowcaseItemPage /></Route>
                {/* One-website shell, My Studio doors (stack-50
                    find-shell): "Chrome Extension" and "Get the App"
                    are sidebar doors in My Studio, but both pages
                    rendered OUTSIDE the sidebar layout in marketing
                    dress — clicking a nav door made the whole
                    navigation vanish. Same pages, same elements —
                    placement only. /extension stays locked and /app
                    stays public in the route matrix (GuestGate
                    judges by path above both Switches); /download
                    keeps its outer marketing placement. */}
                <Route path="/extension"><Extension /></Route>
                <Route path="/app"><AppPage /></Route>
                <Route path="/live-shopping"><ProtectedRoute><LiveShopping /></ProtectedRoute></Route>
                {/* One-website shell (findability fix, 2026-10-18): the
                    money-ops doors and the feature registry used to render
                    OUTSIDE the sidebar layout, so following the nav dropped
                    the menu and the page felt like a separate website.
                    Same pages, same elements — now inside AuthedLayout. */}
                <Route path="/earnings"><Earnings /></Route>
                <Route path="/memberships"><Memberships /></Route>
                <Route path="/team"><TeamPage /></Route>
                <Route path="/tips"><Tips /></Route>
                <Route path="/nfc-cards"><ProtectedRoute><NfcCards /></ProtectedRoute></Route>
                <Route path="/features"><Features /></Route>
                {/* One-website shell, second ring (2026-10-18): Hook
                    Studio, the scheduler, the analytics hub, the
                    promote/social tools, the shops, the games and the
                    legal guides rendered OUTSIDE the sidebar layout
                    too — following the nav dropped the menu and the
                    page felt like a separate website. Same pages, same
                    elements, same protection — now inside AuthedLayout.
                    /beats and /shoutouts gain their sidebar doors with
                    this wrap (Create and Social sections). */}
                <Route path="/hooks"><HookStudio /></Route>
                <Route path="/scheduler"><ProtectedRoute><Scheduler /></ProtectedRoute></Route>
                <Route path="/move-home"><ProtectedRoute><MoveHome /></ProtectedRoute></Route>
                <Route path="/catalog-import"><ProtectedRoute><CatalogImport /></ProtectedRoute></Route>
                {/* One-website shell, studio ring (stack1400 org wave,
                    audit §1a): Media Import — a My Studio door the
                    audit listed as an orphan — rendered OUTSIDE the
                    sidebar layout beside its Catalog Import sibling.
                    Same page, same ProtectedRoute — placement only. */}
                <Route path="/import"><ProtectedRoute><MediaImport /></ProtectedRoute></Route>
                <Route path="/analytics-hub"><AnalyticsHub /></Route>
                <Route path="/referrals"><Referrals /></Route>
                <Route path="/press-kit"><PressKit /></Route>
                <Route path="/email-list"><EmailList /></Route>
                <Route path="/collabs"><Collabs /></Route>
                <Route path="/contests"><Contests /></Route>
                <Route path="/storefronts"><Storefronts /></Route>
                <Route path="/my-shop"><MyShop /></Route>
                <Route path="/arcade"><ProtectedRoute><ArcadePage /></ProtectedRoute></Route>
                <Route path="/party"><ProtectedRoute><PartyPage /></ProtectedRoute></Route>
                <Route path="/copyright"><CopyrightAssistant /></Route>
                <Route path="/llc-guide"><LlcGuide /></Route>
                <Route path="/beats"><Beats /></Route>
                <Route path="/shoutouts"><Shoutouts /></Route>
                {/* One-website shell, the big four (2026-10-18): the last
                    four nav-led pages that still rendered OUTSIDE the
                    sidebar layout — /promote, /coach, /academy and
                    /branding-kit. Same pages, same elements, same
                    signed-out lock (GuestGate judges by path, above both
                    Switches) — now inside AuthedLayout. */}
                <Route path="/promote"><Promote /></Route>
                <Route path="/coach"><MonetizationCoach /></Route>
                <Route path="/academy"><CreatorAcademy /></Route>
                <Route path="/branding-kit"><BrandingKit /></Route>
                {/* One-website shell, money-flow ring (stack1400 org wave,
                    audit §1a): the Phase 2 de-hosted money-hub pages —
                    /brand-deals and /distribute — plus the Brand Deals
                    calculator and the Promote orphans (Tour, Interview
                    Prep, Setlist) rendered OUTSIDE the sidebar layout,
                    so following the nav dropped the menu mid-flow. Same
                    pages, same elements, same wrappers and signed-out
                    states (no ProtectedRoute — parity with their
                    Coach-tab rendering; GuestGate still judges by path
                    above both Switches) — now inside AuthedLayout.
                    /brand-deals leaves marketingCoachRoute above for the
                    same reason /coach and /academy did: AuthedLayout
                    already renders ThyCheatCodeHost in <main>, and the
                    shell-level marketing host would double-render him. */}
                <Route path="/brand-deals"><BrandDealsRoute /></Route>
                <Route path="/distribute"><DistributeRoute /></Route>
                <Route path="/brand-calculator"><BrandDealCalculator /></Route>
                <Route path="/tour"><TourPlanner /></Route>
                <Route path="/interview-prep"><InterviewPrep /></Route>
                <Route path="/setlist"><SetlistBuilder /></Route>
                {/* Jewelry Shop (stack1400 org wave, audit §1a/§1b):
                    the Branding Kit shop surface, guest-locked in the
                    matrix, rendered OUTSIDE the shell while every
                    sibling shop surface sits inside. Same page — the
                    public creator shop stays outside at /shop/:slug. */}
                <Route path="/jewelry-shop"><JewelryShop /></Route>
                <Route path="/royalties"><Redirect to="/coach?tab=money&view=royalties" /></Route>
                <Route path="/store/buy/:kind/:id"><ProtectedRoute><StoreBuy /></ProtectedRoute></Route>
                <Route path="/store/success"><StoreSuccess /></Route>
                <Route path="/my-music"><ProtectedRoute><MyMusic /></ProtectedRoute></Route>
                {/* Creator Streaming Platform — creator tools */}
                <Route path="/artist-setup"><ProtectedRoute><ArtistSetup /></ProtectedRoute></Route>
                <Route path="/publish"><ProtectedRoute><Publish /></ProtectedRoute></Route>
                <Route path="/creator/domains"><ProtectedRoute><CreatorDomainsPage /></ProtectedRoute></Route>
                <Route path="/store/dashboard"><ProtectedRoute><StoreDashboard /></ProtectedRoute></Route>
                <Route path="/music-sales"><Redirect to="/store/dashboard?view=digital" /></Route>
                <Route path="/storefronts/builder"><ProtectedRoute><StorefrontBuilder /></ProtectedRoute></Route>

                <Route component={NotFound} />
              </Switch>
            </AuthedLayout>
          </Route>
        </Switch>
        </GuestGate>
        </RouteErrorBoundary>
      </Suspense>
      {!hideFooter && (
        <>
          <SiteFooter />
          {/* Marble Splash foot strip — closes the shell wherever the
              shell has a foot. Where the footer is suppressed by
              design (the full-viewport video editor, the client
              review surface) the strip is suppressed with it. */}
          <MarbleFootStrip />
        </>
      )}
    </>
  );
}

/**
 * `ssrPath` is only ever supplied by the build-time prerender entry
 * (see `entry-server.tsx`) so wouter renders the requested marketing
 * route without needing a real browser `window.location`.
 */
function App({ ssrPath }: { ssrPath?: string }) {
  return (
    <QueryClientProvider client={queryClient}>
      <TooltipProvider>
        <WouterRouter
          base={import.meta.env.BASE_URL.replace(/\/$/, "")}
          ssrPath={ssrPath}
        >
          <ThemePlayerProvider>
            <AuthProvider>
              <HubProjectProvider>
              <UserModeProvider>
                <CreditConfirmProvider>
                  <ActiveArtistProvider>
                    <StreamingPlayerProvider>
                      <CharacterThemeApplier />
                      <SiteModeGate>
                        <AppShell />
                      </SiteModeGate>
                    </StreamingPlayerProvider>
                  </ActiveArtistProvider>
                </CreditConfirmProvider>
              </UserModeProvider>
              </HubProjectProvider>
            </AuthProvider>
          </ThemePlayerProvider>
        </WouterRouter>
        <InquiryModalHost />
        <Toaster />
      </TooltipProvider>
    </QueryClientProvider>
  );
}

export default App;
