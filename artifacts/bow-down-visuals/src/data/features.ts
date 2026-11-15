import {
  Clapperboard, Mic, Music, Fingerprint, AudioWaveform, Camera, Film,
  Image, Palette, Play, Megaphone, Zap, Gauge, MessageCircle, CalendarDays,
  Layers, Radio, TrendingUp, GraduationCap, Dices, ShieldCheck, Briefcase,
  SlidersHorizontal, Paintbrush, Handshake, Rocket, DollarSign, Star,
  Store, ShoppingBag, Newspaper, Compass, Users, Trophy, Gift,
  Search, Languages, LayoutGrid, MonitorPlay,
  FolderOpen, Library, Disc3, Upload, Puzzle, Smartphone, Scissors,
  GalleryHorizontal, ScanSearch, BookOpen, Gem, Nfc, Globe, ShoppingCart,
  MapPin, ListMusic, Send, Mail, Bookmark, Gamepad2, Swords, Lightbulb,
  HandCoins, Crown, BarChart3, FileText,
} from "lucide-react";
import type { LucideIcon } from "lucide-react";

/* ─── Bow Down Visuals feature registry ───────────────────────────────────
   The single source of truth for every user-facing feature on the site.
   Powers the /features showcase page and the /promote generator's feature
   picker. To add a feature: append one entry here — both pages pick it up
   automatically. Keep `creditCost` in sync with the backend route's price.
   `route` always names the feature's REAL home — never a legacy redirect
   alias; a tab/panel deep link (?tab=…, ?panel=…) is part of the address. */

export type FeatureCategory = "create" | "branding" | "promote" | "social" | "business" | "studio";

interface FeatureCategoryMeta {
  key: FeatureCategory;
  label: string;
  blurb: string;
}

export const FEATURE_CATEGORIES: FeatureCategoryMeta[] = [
  { key: "create", label: "Create", blurb: "Make music, videos, images & brand assets" },
  { key: "branding", label: "Branding", blurb: "Logos, pages & a look that sells" },
  { key: "promote", label: "Promote", blurb: "Hooks, clips, calendars & stream hype" },
  { key: "social", label: "Social", blurb: "Feed, groups & your crowd" },
  { key: "business", label: "Business", blurb: "Get paid, protected & formalized" },
  { key: "studio", label: "My Studio", blurb: "Your projects, vault & library" },
];

interface SiteFeature {
  /** Stable machine key — also used by /promote's feature picker. */
  key: string;
  name: string;
  tagline: string;
  /** Alias words the /features search matches beyond name + tagline —
      the registry twin of the sidebar's searchTerms (search-truth,
      Stack1000 N5): the plain words a newcomer types for this feature
      ("get paid", "sell beats", "now playing") that its real name
      doesn't happen to contain. English, lowercase. */
  keywords?: string;
  route: string;
  category: FeatureCategory;
  /** Display price, e.g. "1 credit", "1.5 credits/sec", "Free". */
  creditCost: string;
  icon: LucideIcon;
  badge?: "POPULAR" | "NEW";
}

export const SITE_FEATURES: SiteFeature[] = [
  /* ── Create ── */
  {
    key: "creation-hub",
    name: "Creation Hub",
    tagline: "Guided workflows — one project, every tool, nothing lost",
    route: "/create?panel=hub",
    category: "create",
    creditCost: "Free",
    icon: Zap,
    badge: "POPULAR",
  },
  {
    key: "video-generator",
    name: "AI Video Generator",
    tagline: "Cinematic AI video scenes",
    route: "/create?panel=video",
    category: "create",
    creditCost: "400 Visual Bucs",
    icon: Clapperboard,
    badge: "POPULAR",
  },
  {
    key: "lip-sync",
    name: "AI Lip Sync",
    tagline: "Perfect mouth-synced vocals on any clip",
    route: "/video-editor",
    category: "create",
    creditCost: "300 Visual Bucs per clip up to 50s · 600 Visual Bucs for 50–60s",
    icon: Mic,
    badge: "POPULAR",
  },
  {
    key: "music-maker",
    name: "Music Maker",
    tagline: "Full original songs with vocals in minutes",
    route: "/create?panel=song",
    category: "create",
    creditCost: "400 Visual Bucs",
    icon: Music,
  },
  {
    key: "audio-studio",
    name: "Audio Studio",
    tagline: "Clean up, split stems, master & polish any track",
    route: "/audio-studio",
    category: "create",
    creditCost: "From 75 Visual Bucs",
    icon: SlidersHorizontal,
    badge: "POPULAR",
  },
  {
    key: "video-editor",
    name: "Visual Vibes",
    tagline: "Pro timeline editor with transitions & effects",
    keywords: "video editor subtitles captions caption styler translate",
    route: "/video-editor",
    category: "create",
    creditCost: "Free–400 Visual Bucs/export",
    icon: Film,
  },
  {
    key: "thumbnail-maker",
    name: "Thumbnail Maker",
    tagline: "Click-magnet thumbnails that get the click",
    route: "/thumbnail-studio?tab=generate",
    category: "create",
    creditCost: "From 200 Visual Bucs",
    icon: Image,
  },
  {
    key: "hook-studio",
    name: "Hook Studio",
    tagline: "First-3-second hooks that stop the scroll",
    route: "/hooks",
    category: "create",
    creditCost: "100 Visual Bucs",
    icon: Zap,
    badge: "POPULAR",
  },
  {
    key: "randomizer",
    name: "Content Randomizer",
    tagline: "Never run out of content ideas again",
    route: "/hooks?tab=dice",
    category: "create",
    creditCost: "Free / 100 Visual Bucs AI",
    icon: Dices,
  },
  {
    key: "beats-marketplace",
    name: "Beats Marketplace",
    tagline: "Buy and sell beats, leases & exclusives",
    keywords: "instrumentals producer store",
    route: "/beats",
    category: "create",
    creditCost: "Free to browse",
    icon: Music,
  },
  {
    key: "video-translator",
    name: "Video Translator",
    tagline: "Dub your videos into any language",
    keywords: "translate dub subtitles captions languages translation",
    route: "/video-editor?tab=translate",
    category: "create",
    creditCost: "500 Visual Bucs/min per language",
    icon: Languages,
  },
  {
    key: "thumbnail-duels",
    name: "Thumbnail Duels",
    tagline: "Two thumbnails enter — your fans pick the winner",
    keywords: "duels versus vote a/b test",
    route: "/thumbnail-studio",
    category: "create",
    creditCost: "Free",
    icon: Trophy,
    badge: "NEW",
  },

  {
    key: "auto-clipper",
    name: "Auto-Clipper",
    tagline: "AI finds the best moments in your streams & cuts ready clips",
    keywords: "clips stream vod twitch youtube scan moments shorts",
    route: "/auto-clipper",
    category: "create",
    creditCost: "300 Visual Bucs · +150 per extra hour",
    icon: Scissors,
    badge: "NEW",
  },
  {
    key: "carousel-maker",
    name: "Carousel Maker",
    tagline: "Swipeable multi-slide posts for your socials",
    keywords: "carousel posts slides swipe instagram",
    route: "/carousel-maker",
    category: "create",
    creditCost: "100 Visual Bucs per export",
    icon: GalleryHorizontal,
  },
  {
    key: "media-detector",
    name: "Media Detector",
    tagline: "Check whether a photo, video or song was made by AI",
    keywords: "detector ai check scan authenticity",
    route: "/detector",
    category: "create",
    creditCost: "200 Visual Bucs",
    icon: ScanSearch,
  },
  {
    key: "thy-books",
    name: "Thy Books",
    tagline: "Write, design & publish your own books",
    keywords: "books book ebook read write publish",
    route: "/books",
    category: "create",
    creditCost: "From 100 Visual Bucs",
    icon: BookOpen,
  },

  /* ── Branding ── */
  {
    key: "branding-kit",
    name: "Branding Kit",
    tagline: "Your whole identity — logos, intros, stream packs & shop",
    route: "/branding-kit",
    category: "branding",
    creditCost: "Free to open",
    icon: Paintbrush,
  },
  {
    key: "logo-maker",
    name: "Logo Maker",
    tagline: "A brand mark worthy of your name",
    route: "/branding-kit?tab=logo",
    category: "branding",
    creditCost: "From 100 Visual Bucs",
    icon: Palette,
  },
  {
    key: "intros-outros",
    name: "Intros & Outros",
    tagline: "Signature openers and closers for your videos",
    route: "/branding-kit?tab=intros",
    category: "branding",
    creditCost: "750 Visual Bucs",
    icon: Play,
  },
  {
    key: "stream-packs",
    name: "Stream Packs",
    tagline: "Overlays, alerts & panels for your stream",
    route: "/branding-kit?tab=stream",
    category: "branding",
    creditCost: "100 Visual Bucs/image",
    icon: Layers,
  },

  {
    key: "jewelry-shop",
    name: "Jewelry Shop",
    tagline: "Rings, chains & gold pieces in the shop",
    keywords: "jewelry rings chains gold merch pieces",
    route: "/jewelry-shop",
    category: "branding",
    creditCost: "Free to browse",
    icon: Gem,
  },
  {
    key: "nfc-cards",
    name: "NFC Cards",
    tagline: "Tap-to-share cards that open your profile",
    keywords: "nfc cards business card tap share",
    route: "/nfc-cards",
    category: "branding",
    creditCost: "Free to browse",
    icon: Nfc,
  },
  {
    key: "creator-domains",
    name: "Creator Domains",
    tagline: "Your own custom domain for your page",
    keywords: "domains custom domain website url",
    route: "/creator/domains",
    category: "branding",
    creditCost: "Rides the $9/mo Hosting plan",
    icon: Globe,
  },

  /* ── Promote ── */
  {
    key: "promo-clips",
    name: "Promo Clips",
    tagline: "Scroll-stopping promo clips from your music",
    route: "/video-editor?tab=promo-clips",
    category: "promote",
    creditCost: "100 Visual Bucs",
    icon: Megaphone,
  },
  {
    key: "virality-check",
    name: "Virality Pre-flight",
    tagline: "An honest 0–100 readiness scorecard for your post",
    route: "/analytics-hub?tab=virality",
    category: "promote",
    creditCost: "200 Visual Bucs",
    icon: Gauge,
  },
  {
    key: "content-calendar",
    name: "Content Calendar",
    tagline: "A month of content planned in minutes",
    route: "/scheduler?tab=calendar",
    category: "promote",
    creditCost: "150 Visual Bucs",
    icon: CalendarDays,
  },
  {
    key: "discord-live",
    name: "Discord Go Live",
    tagline: "Hype your Discord stream like a premiere",
    route: "/go-live",
    category: "promote",
    creditCost: "Free",
    icon: Radio,
    badge: "NEW",
  },
  {
    key: "refer-earn",
    name: "Refer & Earn",
    tagline: "Earn 25% of what creators you bring in spend — in Visual Bucs",
    route: "/referrals",
    category: "promote",
    creditCost: "Free",
    icon: Gift,
  },
  {
    key: "show-finder",
    name: "Show Finder",
    tagline: "Gigs and performance opportunities matched to you",
    keywords: "book a show booking gigs live performance venues",
    route: "/go-live?tab=shows",
    category: "promote",
    creditCost: "200 Visual Bucs/search",
    icon: Search,
  },
  {
    key: "green-screen",
    name: "Green Screen",
    tagline: "Swap your live background with the Behind Me engine",
    keywords: "backdrop virtual background behind me",
    route: "/go-live",
    category: "promote",
    creditCost: "Free",
    icon: Camera,
  },
  {
    key: "widgets-desk",
    name: "Widgets Desk",
    tagline: "Widgets and embeds for your other pages",
    keywords: "embed embeds tip jar latest video widgets desk",
    route: "/promote",
    category: "promote",
    creditCost: "Free",
    icon: LayoutGrid,
    badge: "NEW",
  },
  {
    key: "stream-overlays",
    name: "Stream Overlays",
    tagline: "Live alert, goal & now playing overlays for your stream",
    keywords: "obs streamlabs alerts tip goal now playing overlay",
    route: "/promote",
    category: "promote",
    creditCost: "Free",
    icon: MonitorPlay,
    badge: "NEW",
  },
  {
    key: "drop-day-kit",
    name: "Drop Day Kit",
    tagline: "Everything your release day needs, in one kit",
    keywords: "release day launch countdown checklist drop",
    route: "/promote",
    category: "promote",
    creditCost: "Free",
    icon: CalendarDays,
    badge: "NEW",
  },

  {
    key: "live-shopping",
    name: "Live Shopping",
    tagline: "Sell your products live on stream",
    keywords: "live shopping shop live sell stream",
    route: "/live-shopping",
    category: "promote",
    creditCost: "Free",
    icon: ShoppingCart,
  },
  {
    key: "publish",
    name: "Publish",
    tagline: "Release & post your work to every platform",
    keywords: "publish release post share upload platforms",
    route: "/publish",
    category: "promote",
    creditCost: "Free",
    icon: Send,
  },
  {
    key: "press-kit",
    name: "Press Kit",
    tagline: "Your media kit — bio, photos & stats in one link",
    keywords: "press kit media kit epk bio",
    route: "/press-kit",
    category: "promote",
    creditCost: "300 Visual Bucs",
    icon: Newspaper,
  },
  {
    key: "tour-planner",
    name: "Tour Planner",
    tagline: "Plan your tour dates, routes & budgets",
    keywords: "tour planner dates shows route gigs travel",
    route: "/tour",
    category: "promote",
    creditCost: "Free / 300 Visual Bucs AI",
    icon: MapPin,
  },
  {
    key: "setlist-builder",
    name: "Setlist Builder",
    tagline: "Build the perfect setlist for your show",
    keywords: "setlist set list builder show songs order",
    route: "/setlist",
    category: "promote",
    creditCost: "Free / 100 Visual Bucs AI",
    icon: ListMusic,
  },
  {
    key: "interview-prep",
    name: "Interview Prep",
    tagline: "Practice interviews & get scored feedback",
    keywords: "interview prep questions press media talk show",
    route: "/interview-prep",
    category: "promote",
    creditCost: "200 Visual Bucs per session",
    icon: Mic,
  },
  {
    key: "label-pitch",
    name: "Label Pitch",
    tagline: "Pitch your demo kit to record labels",
    keywords: "label pitch record labels demo deal sign",
    route: "/label-pitch",
    category: "promote",
    creditCost: "300 Visual Bucs",
    icon: Send,
  },
  {
    key: "email-list",
    name: "Email List",
    tagline: "Grow your list & send newsletters to your fans",
    keywords: "email list subscribers newsletter audience",
    route: "/email-list",
    category: "promote",
    creditCost: "Free / 100 Visual Bucs AI",
    icon: Mail,
  },

  /* ── Social ── */
  {
    key: "social-feed",
    name: "Creator Feed",
    tagline: "New drops from the creators you follow",
    route: "/home",
    category: "social",
    creditCost: "Free",
    icon: Newspaper,
  },
  {
    key: "explore",
    name: "Explore",
    tagline: "Find creators, sounds & trends worth riding",
    route: "/explore",
    category: "social",
    creditCost: "Free",
    icon: Compass,
  },
  {
    key: "groups",
    name: "Groups",
    tagline: "Communities for your niche & your fans",
    route: "/groups",
    category: "social",
    creditCost: "Free",
    icon: Users,
  },
  {
    key: "contests",
    name: "Creator Contests",
    tagline: "Compete, climb the board, land in the Winners' Circle",
    route: "/contests",
    category: "social",
    creditCost: "Free",
    icon: Trophy,
  },
  {
    key: "comment-replies",
    name: "Comment Replies",
    tagline: "AI replies that turn comments into fans",
    route: "/community?tab=replies",
    category: "social",
    creditCost: "100 Visual Bucs",
    icon: MessageCircle,
  },

  {
    key: "shorts",
    name: "Shorts",
    tagline: "Quick vertical clips from creators",
    keywords: "shorts short video reels clips",
    route: "/shorts",
    category: "social",
    creditCost: "Free",
    icon: Clapperboard,
  },
  {
    key: "trending",
    name: "Trending",
    tagline: "What's hot on the platform right now",
    keywords: "trending trends hashtags viral hot topics",
    route: "/trending",
    category: "social",
    creditCost: "Free",
    icon: TrendingUp,
  },
  {
    key: "movies",
    name: "Movies",
    tagline: "Watch movies & series from creators",
    keywords: "movies films watch cinema videos",
    route: "/movies",
    category: "social",
    creditCost: "Free",
    icon: Film,
  },
  {
    key: "saved",
    name: "Saved",
    tagline: "Everything you've bookmarked for later",
    keywords: "saved bookmarks favorites collection",
    route: "/saved",
    category: "social",
    creditCost: "Free",
    icon: Bookmark,
  },
  {
    key: "events",
    name: "Events",
    tagline: "Shows, bookings & events near you",
    keywords: "events shows calendar bookings",
    route: "/events",
    category: "social",
    creditCost: "Free",
    icon: CalendarDays,
  },
  {
    key: "messages",
    name: "Messages",
    tagline: "Your inbox — fans, collabs & priority messages",
    keywords: "messages chat dm inbox",
    route: "/messages",
    category: "social",
    creditCost: "Free",
    icon: MessageCircle,
  },
  {
    key: "collabs",
    name: "Collabs",
    tagline: "Find creators to make something with",
    keywords: "collabs collaborations features partners",
    route: "/collabs",
    category: "social",
    creditCost: "Free",
    icon: Users,
  },
  {
    key: "fan-shoutouts",
    name: "Fan Shoutouts",
    tagline: "Fans book personal shoutouts from you",
    keywords: "shoutouts fan shoutouts requests",
    route: "/shoutouts",
    category: "social",
    creditCost: "Free to open",
    icon: Megaphone,
  },
  {
    key: "arcade",
    name: "Arcade",
    tagline: "Games — Crownfall, Shark Runner & more",
    keywords: "arcade games crownfall play",
    route: "/arcade",
    category: "social",
    creditCost: "Free",
    icon: Gamepad2,
    badge: "NEW",
  },
  {
    key: "party-games",
    name: "Party Games",
    tagline: "Play live party games with friends",
    keywords: "party games play friends",
    route: "/party",
    category: "social",
    creditCost: "Free",
    icon: Swords,
    badge: "NEW",
  },
  {
    key: "pitch-fix",
    name: "Pitch & Fix",
    tagline: "Share ideas, report bugs & earn Visual Bucs when they ship",
    keywords: "pitch fix ideas suggestions report bug feedback board",
    route: "/pitch-fix",
    category: "social",
    creditCost: "Free",
    icon: Lightbulb,
    badge: "NEW",
  },
  {
    key: "community-grants",
    name: "Community Grants",
    tagline: "The community funds creator projects with Visual Bucs",
    keywords: "community grants grant pool vote project funding",
    route: "/community-grants",
    category: "social",
    creditCost: "Free",
    icon: HandCoins,
    badge: "NEW",
  },
  {
    key: "winners-circle",
    name: "Winners' Circle",
    tagline: "The champions board — top creators & contest winners",
    keywords: "winners circle leaderboard champions",
    route: "/winners",
    category: "social",
    creditCost: "Free",
    icon: Crown,
  },
  {
    key: "the-world",
    name: "The World",
    tagline: "Step into the virtual world — your room, your stage",
    keywords: "world virtual palace room stage visit",
    route: "/world",
    category: "social",
    creditCost: "Free",
    icon: Globe,
  },

  /* ── Business ── */
  {
    key: "money-coach",
    name: "Monetization Coach",
    tagline: "Your money plan: eligibility, RPMs, next moves",
    route: "/coach",
    category: "business",
    creditCost: "100 Visual Bucs",
    icon: TrendingUp,
    badge: "POPULAR",
  },
  {
    key: "brand-deals",
    name: "Brand Deals",
    tagline: "Find sponsors & send pitch kits that land deals",
    route: "/brand-deals",
    category: "business",
    creditCost: "200 Visual Bucs/search",
    icon: Handshake,
  },
  {
    key: "distribute",
    name: "Distribute",
    tagline: "Put your music on every streaming platform",
    route: "/distribute",
    category: "business",
    creditCost: "From 1,000 Visual Bucs",
    icon: Rocket,
  },
  {
    key: "tips",
    name: "Tips",
    tagline: "Your tip page — fans support you right from your profile",
    route: "/tips",
    category: "business",
    creditCost: "Free",
    icon: DollarSign,
  },
  {
    key: "memberships",
    name: "Memberships",
    tagline: "Paid fan memberships with member-only perks",
    route: "/memberships",
    category: "business",
    creditCost: "Free",
    icon: Star,
  },
  {
    key: "storefronts",
    name: "Storefronts",
    tagline: "Your own shop front for music & digital products",
    route: "/storefronts",
    category: "business",
    creditCost: "Free",
    icon: Store,
  },
  {
    key: "my-shop",
    name: "My Shop",
    tagline: "Sell your products, music & merch in one shop",
    route: "/my-shop",
    category: "business",
    creditCost: "Free",
    icon: ShoppingBag,
  },
  {
    key: "creator-academy",
    name: "Creator Academy",
    tagline: "Courses that turn talent into a career",
    route: "/academy",
    category: "business",
    creditCost: "Free to browse",
    icon: GraduationCap,
  },
  {
    key: "copyright",
    name: "Copyright Assistant",
    tagline: "Protect your music the right way",
    route: "/copyright",
    category: "business",
    creditCost: "100 Visual Bucs",
    icon: ShieldCheck,
  },
  {
    key: "llc-guide",
    name: "LLC Guide",
    tagline: "Form your LLC without the lawyer bill",
    route: "/llc-guide",
    category: "business",
    creditCost: "100 Visual Bucs",
    icon: Briefcase,
  },
  {
    key: "earnings",
    name: "Earnings",
    tagline: "See what you've earned and what's ready to pay out",
    keywords: "get paid money payouts income revenue",
    route: "/earnings",
    category: "business",
    creditCost: "Free",
    icon: DollarSign,
  },

  {
    key: "analytics-hub",
    name: "Analytics Hub",
    tagline: "Your numbers across every platform in one hub",
    keywords: "analytics hub stats insights views numbers",
    route: "/analytics-hub",
    category: "business",
    creditCost: "Free",
    icon: BarChart3,
  },
  {
    key: "contracts",
    name: "Contracts",
    tagline: "Generate & check contracts in plain words",
    keywords: "contracts agreements legal analyzer deals",
    route: "/contracts",
    category: "business",
    creditCost: "300 Visual Bucs",
    icon: FileText,
  },
  {
    key: "team",
    name: "Team",
    tagline: "Your workspace — invite your team & work together",
    keywords: "team workspace collaborators staff",
    route: "/team",
    category: "business",
    creditCost: "Free",
    icon: Users,
  },

  /* ── My Studio ── */
  {
    key: "artist-vault",
    name: "Creator Vault",
    tagline: "Your face, voice & brand assets in one vault",
    route: "/artist-vault",
    category: "studio",
    creditCost: "Free vault",
    icon: Fingerprint,
  },
  {
    key: "voice-lock",
    name: "Artist Voice Lock",
    tagline: "Lock your AI voice across every song",
    route: "/artist-vault",
    category: "studio",
    creditCost: "From 200 Visual Bucs",
    icon: AudioWaveform,
  },
  {
    key: "photo-shoot",
    name: "Artist Photo Shoot",
    tagline: "Pro artist photos in any style or location",
    route: "/artist-vault",
    category: "studio",
    creditCost: "From 100 Visual Bucs",
    icon: Camera,
  },
  {
    key: "my-projects",
    name: "My Projects",
    tagline: "Every project you're building, in one place",
    keywords: "projects my projects work",
    route: "/my-projects",
    category: "studio",
    creditCost: "Free",
    icon: FolderOpen,
  },
  {
    key: "library",
    name: "Library",
    tagline: "All your uploads, saved media & files",
    keywords: "library saved media uploads files",
    route: "/library",
    category: "studio",
    creditCost: "Free",
    icon: Library,
  },
  {
    key: "my-music",
    name: "My Music",
    tagline: "Your songs, albums & tracks",
    keywords: "my music songs tracks albums mine",
    route: "/my-music",
    category: "studio",
    creditCost: "Free",
    icon: Disc3,
  },
  {
    key: "import-media",
    name: "Import Media",
    tagline: "Bring your music & videos in from anywhere",
    keywords: "import media upload files bring in migrate",
    route: "/import",
    category: "studio",
    creditCost: "200 Visual Bucs",
    icon: Upload,
  },
  {
    key: "chrome-extension",
    name: "Chrome Extension",
    tagline: "Thy Cheat Code in your browser toolbar",
    keywords: "chrome extension browser capture",
    route: "/extension",
    category: "studio",
    creditCost: "Free",
    icon: Puzzle,
  },
  {
    key: "get-the-app",
    name: "Get the App",
    tagline: "The full studio as an app on your phone & computer",
    keywords: "app mobile android download phone install",
    route: "/app",
    category: "studio",
    creditCost: "Free",
    icon: Smartphone,
  },
];

export function getFeature(key: string): SiteFeature | undefined {
  return SITE_FEATURES.find((f) => f.key === key);
}

export function featuresByCategory(category: FeatureCategory): SiteFeature[] {
  return SITE_FEATURES.filter((f) => f.category === category);
}

/* ─── Display copy (Stack 200 Lane E1, item E-2) ─────────────────────
   The registry above stays the English source of truth (names,
   taglines, category labels/blurbs — search also matches against
   these literals by design). Display resolves through the locale
   catalogs, keyed by each entry's stable machine key
   (features.registry.<key>.name/.tagline and
   features.category.<key>.label/.blurb), whenever the caller hands
   over its translator; the literal rides as the defaultValue, so
   an entry the catalogs don't know yet still reads exactly as the
   registry names it. creditCost is NOT resolved here — it is price
   display and rides the money rails' own copy. */

export type FeatureTranslate = (
  key: string,
  opts?: Record<string, unknown>,
) => string;

export function featureName(feature: SiteFeature, t?: FeatureTranslate): string {
  return t
    ? t(`features.registry.${feature.key}.name`, { defaultValue: feature.name })
    : feature.name;
}

export function featureTagline(feature: SiteFeature, t?: FeatureTranslate): string {
  return t
    ? t(`features.registry.${feature.key}.tagline`, { defaultValue: feature.tagline })
    : feature.tagline;
}

export function featureCategoryLabel(category: FeatureCategoryMeta, t?: FeatureTranslate): string {
  return t
    ? t(`features.category.${category.key}.label`, { defaultValue: category.label })
    : category.label;
}

export function featureCategoryBlurb(category: FeatureCategoryMeta, t?: FeatureTranslate): string {
  return t
    ? t(`features.category.${category.key}.blurb`, { defaultValue: category.blurb })
    : category.blurb;
}
