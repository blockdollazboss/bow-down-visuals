/* Dynamic OG/Twitter link-preview cards for shareable public URLs.
   ---------------------------------------------------------------------------
   The frontend is a client-rendered SPA: social scrapers (X/Twitter, Facebook,
   Discord, Telegram, WhatsApp, LinkedIn, Slack, iMessage…) never run its JS,
   so every shareable URL used to unfurl the generic homepage card.

   This module fixes that at the edge: a middleware (mounted in app.ts before
   the SPA fallback) sniffs bot User-Agents on shareable routes, resolves the
   entity from the same Drizzle tables the public API endpoints use, and
   answers with a tiny self-contained HTML document carrying per-entity
   og:title / og:description / og:image / og:url / twitter:card tags plus
   schema.org JSON-LD. Humans are never intercepted — they keep getting
   index.html exactly as before.

   The viral loop: share link → beautiful card with the entity's own artwork
   → clicks → new users. Any shareable URL whose entity is missing or has no
   artwork gets the branded gold/black fallback card (/og-fallback.png) —
   never the generic homepage card.

   No DB migration, no sidebar changes, no paid services. Bot HTML responses
   are cacheable for 10 minutes; resolver failures degrade to the branded
   fallback card rather than 500s. */

import { createHash } from "node:crypto";
import type { Request, Response, NextFunction } from "express";
import { db } from "@workspace/db";
import {
  creatorProfilesTable,
  groupsTable,
  profileTracksTable,
  profileVideosTable,
  playlistsTable,
  showcaseItemsTable,
  challengesTable,
  albumsTable,
  bioPagesTable,
  contentPlansTable,
  reviewLinksTable,
  shopsTable,
  nfcProfilesTable,
  pressKitsTable,
  premieresTable,
  liveStreamsTable,
  shopProductsTable,
  photoPresetsTable,
  socialUnlockGatesTable,
  postsTable,
  eventsTable,
  generatedClipsTable,
  beatsTable,
  type Attachment,
} from "@workspace/db";
import { eq, and, desc, sql } from "drizzle-orm";
import { logger } from "./logger";
import { cityKey, cityNamePart, slugToCityKey } from "./scenes";

/* ── Site origin ─────────────────────────────────────────────────────────── */

export function siteOrigin(): string {
  const base =
    process.env["PUBLIC_SITE_URL"] ??
    process.env["SITE_URL"] ??
    "https://bowdownvisuals.com";
  return base.replace(/\/+$/, "");
}

/** Absolute URL for an og:image. Media rows store absolute R2/Supabase URLs,
    site-relative paths, or bare storage keys; the frontend's mediaUrl()
    resolves the latter two against the site origin when MEDIA_CDN_URL is
    empty — we mirror that here so cards always carry fetchable images. */
export function absoluteMediaUrl(
  raw: string | null | undefined,
  origin: string,
): string | null {
  if (!raw) return null;
  const s = raw.trim();
  if (!s) return null;
  if (/^(https?:|data:|blob:)/i.test(s)) return s;
  const clean = s.startsWith("/") ? s.slice(1) : s;
  const cdn = (process.env["MEDIA_CDN_URL"] ?? "").replace(/\/+$/, "");
  return cdn ? `${cdn}/${clean}` : `${origin}/${clean}`;
}

/* ── HTML safety ─────────────────────────────────────────────────────────── */

export function escapeHtml(s: string): string {
  return s
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

export function truncate(s: string, max: number): string {
  const t = s.replace(/\s+/g, " ").trim();
  return t.length > max ? `${t.slice(0, max - 1).trimEnd()}…` : t;
}

/* ── Bot detection ───────────────────────────────────────────────────────── */

/* Social/SEO scrapers that fetch pages without running JS. Kept generous on
   purpose: a false positive only serves a bot a static preview of the same
   page it asked for (plus a meta-refresh into the SPA), never a different
   experience. Normal browser UAs never match. */
const BOT_RE =
  /bot|crawler|spider|scraper|preview|facebookexternalhit|facebot|twitterbot|discordbot|telegrambot|linkedinbot|slackbot|slack-imgproxy|whatsapp|pinterest|redditbot|tumblr|skypeuripreview|embedly|ifttt|quora|flipboard|hatena|vkshare|nuzzel|newsblur|feedly|bitlybot|googlebot|bingbot|duckduckbot|yandexbot|baiduspider|sogou|exabot/i;

export function isSocialBot(userAgent: string | undefined | null): boolean {
  if (!userAgent) return false;
  return BOT_RE.test(userAgent);
}

/* ── Shareable routes ────────────────────────────────────────────────────── */

type ShareKind =
  | "track"
  | "video"
  | "playlist"
  | "post"
  | "event"
  | "shorts"
  | "charts"
  | "storefronts"
  | "world"
  | "beats"
  | "scenes"
  | "scene"
  | "free-tools"
  | "terms"
  | "privacy"
  | "refund-policy"
  | "moderation"
  | "shoutouts"
  | "memberships"
  | "contests"
  | "winners"
  | "app"
  | "group"
  | "artist"
  | "showcase"
  | "challenge"
  | "album"
  | "bio"
  | "plan"
  | "review"
  | "sync-one-sheet"
  | "live-guest"
  | "sound"
  | "shop"
  | "templates"
  | "templates-thumbnails"
  | "templates-hooks"
  | "templates-captions"
  | "templates-videos"
  | "hashtag"
  | "genre"
  | "vertical"
  | "presave"
  | "tips"
  | "join"
  | "card"
  | "press"
  | "premiere"
  | "live"
  | "product"
  | "photo-preset"
  | "collection"
  | "splits"
  | "unlock"
  | "challenge-winners";

interface ShareMatch {
  kind: ShareKind;
  param: string;
}

const ID_RE = "[A-Za-z0-9_-]{6,64}";
const SLUG_RE = "[A-Za-z0-9_.-]{1,120}";

const ROUTE_PATTERNS: Array<{ kind: ShareKind; re: RegExp }> = [
  { kind: "track", re: new RegExp(`^/track/(${ID_RE})$`) },
  { kind: "video", re: new RegExp(`^/watch/(${ID_RE})$`) },
  { kind: "playlist", re: new RegExp(`^/playlist/(${ID_RE})$`) },
  /* Stack1000 P4 (share truth): posts and events are public, shareable
     surfaces (GET /api/posts/:id and /api/events/:id are public) that had
     no bot card at all — scrapers fell through to the generic homepage
     card. */
  { kind: "post", re: new RegExp(`^/post/(${ID_RE})$`) },
  { kind: "event", re: new RegExp(`^/events/(${ID_RE})$`) },
  /* Shorts share links are /shorts?start=<videoId> (the feed page's own
     share URL) — the route is the feed path; the middleware lifts the
     start id out of the query into the match param. Charts and
     Storefronts are param-less public surfaces, templates-style. */
  { kind: "shorts", re: /^\/shorts\/?$/ },
  { kind: "charts", re: /^\/charts\/?$/ },
  { kind: "storefronts", re: /^\/storefronts\/?$/ },
  /* Stack-300 SEO #83: public surfaces that had no bot card at all —
     scrapers fell through to the generic homepage card. /world is one
     of the two always-public surfaces by owner law; /beats, /scenes,
     /shoutouts, /memberships, /contests, /winners and /app are the
     public marketplace/app set in public-routes.ts; /scenes/:slug and
     /group/:slug are their parameterized public neighbours. */
  { kind: "world", re: /^\/world\/?$/ },
  { kind: "beats", re: /^\/beats\/?$/ },
  { kind: "scenes", re: /^\/scenes\/?$/ },
  { kind: "scene", re: new RegExp(`^/scenes/(${SLUG_RE})$`) },
  /* Stack 1000 C02: /free-tools is public and sitemap-listed but had
     no bot card — shares fell through to the generic homepage card. */
  { kind: "free-tools", re: /^\/free-tools\/?$/ },
  /* Stack 1000 Round 2 C01–C04: the four legal pages are public,
     indexed and sitemap-listed but had no bot card — shares fell
     through to the generic homepage card. Same class as C02. */
  { kind: "terms", re: /^\/terms\/?$/ },
  { kind: "privacy", re: /^\/privacy\/?$/ },
  { kind: "refund-policy", re: /^\/refund-policy\/?$/ },
  { kind: "moderation", re: /^\/moderation\/?$/ },
  { kind: "shoutouts", re: /^\/shoutouts\/?$/ },
  { kind: "memberships", re: /^\/memberships\/?$/ },
  { kind: "contests", re: /^\/contests\/?$/ },
  { kind: "winners", re: /^\/winners\/?$/ },
  { kind: "app", re: /^\/app\/?$/ },
  { kind: "group", re: new RegExp(`^/group/(${SLUG_RE})$`) },
  { kind: "artist", re: new RegExp(`^/artist/(${SLUG_RE})$`) },
  { kind: "showcase", re: new RegExp(`^/showcase/(${SLUG_RE})$`) },
  { kind: "challenge", re: new RegExp(`^/challenge/(${SLUG_RE})$`) },
  { kind: "album", re: new RegExp(`^/albums/(${SLUG_RE})$`) },
  { kind: "bio", re: new RegExp(`^/bio/(${SLUG_RE})$`) },
  { kind: "plan", re: new RegExp(`^/plan/(${SLUG_RE})$`) },
  { kind: "review", re: new RegExp(`^/review/(${ID_RE})$`) },
  /* S1000-R4-C03: the shareable supervisor one-sheet link had no bot
     card — previews fell through to the generic homepage card. Same
     noindex token treatment as its siblings /review/:token and
     /splits/:slug (robots.txt already disallows the path family). */
  { kind: "sync-one-sheet", re: new RegExp(`^/sync-one-sheet/(${ID_RE})$`) },
  /* S1000-R5-C02: the shareable live guest invite link had no bot
     card — previews fell through to the generic homepage card. Same
     noindex token treatment as its siblings /review/:token,
     /splits/:slug and /sync-one-sheet/:token (robots.txt already
     disallows the path family). The guest token is a base64url
     randomBytes(32) mint (lib/live-backstage.ts), so ID_RE fits. */
  { kind: "live-guest", re: new RegExp(`^/live/guest/(${ID_RE})$`) },
  { kind: "sound", re: new RegExp(`^/sound/(${SLUG_RE})$`) },
  { kind: "shop", re: new RegExp(`^/shop/(${SLUG_RE})$`) },
  { kind: "templates", re: /^\/templates\/?$/ },
  { kind: "templates-thumbnails", re: /^\/templates\/thumbnails\/?$/ },
  { kind: "templates-hooks", re: /^\/templates\/hooks\/?$/ },
  { kind: "templates-captions", re: /^\/templates\/captions\/?$/ },
  { kind: "templates-videos", re: /^\/templates\/videos\/?$/ },
  { kind: "hashtag", re: new RegExp(`^/hashtag/(${SLUG_RE})$`) },
  { kind: "genre", re: new RegExp(`^/genre/(${SLUG_RE})$`) },
  { kind: "vertical", re: new RegExp(`^/vertical/(${SLUG_RE})$`) },
  { kind: "presave", re: new RegExp(`^/presave/(${SLUG_RE})$`) },
  { kind: "tips", re: new RegExp(`^/tips/(${SLUG_RE})$`) },
  { kind: "join", re: new RegExp(`^/join/(${SLUG_RE})$`) },
  { kind: "card", re: new RegExp(`^/c/(${SLUG_RE})$`) },
  { kind: "press", re: new RegExp(`^/press/(${SLUG_RE})$`) },
  /* Stack-100 #3 W3 lane 16 (D-6): public per-item landings that had no
     bot card at all — bots fell through to the generic homepage card. */
  { kind: "premiere", re: new RegExp(`^/premiere/(${ID_RE})$`) },
  { kind: "live", re: new RegExp(`^/live/(${ID_RE})$`) },
  { kind: "product", re: new RegExp(`^/storefront/product/(${ID_RE})$`) },
  { kind: "photo-preset", re: new RegExp(`^/photo-preset/(${SLUG_RE})$`) },
  { kind: "collection", re: new RegExp(`^/collection/(${SLUG_RE})$`) },
  { kind: "splits", re: new RegExp(`^/splits/(${SLUG_RE})$`) },
  { kind: "unlock", re: new RegExp(`^/unlock/(${SLUG_RE})$`) },
  { kind: "challenge-winners", re: new RegExp(`^/challenge/(${SLUG_RE})/winners$`) },
];

/** Match a request path against the shareable route table. Returns null for
    non-shareable paths so the middleware passes through untouched. */
export function matchShareableRoute(path: string): ShareMatch | null {
  const normalized =
    path.length > 1 && path.endsWith("/") ? path.slice(0, -1) : path;
  for (const { kind, re } of ROUTE_PATTERNS) {
    const m = re.exec(normalized);
    if (m) return { kind, param: m[1] ?? "" };
  }
  return null;
}

/* ── Card model ──────────────────────────────────────────────────────────── */

export interface ShareCard {
  /** <title> and og:title — entity title + creator name. */
  title: string;
  /** og:description — one or two sentences, plain text. */
  description: string;
  /** Absolute URL for og:image / twitter:image. Always set (fallback card). */
  image: string;
  imageAlt: string;
  /** Canonical share URL (og:url + <link rel=canonical>). */
  url: string;
  /** Clean canonical URL when `url` carries a tracking suffix (the
      album/bio ?ref= viral loop): og:url keeps the ref so shares credit
      the creator, but <link rel=canonical> must be the clean URL or
      every referral mints a duplicate index entry (W3 lane 16, D-5). */
  canonicalUrl?: string;
  /** og:type. */
  ogType: "website" | "music.song" | "video.other" | "profile" | "music.album" | "music.playlist";
  /** twitter:card — always summary_large_image for rich previews. */
  twitterCard: "summary_large_image";
  /** robots meta. Review links are noindex; everything else is indexable. */
  robots: string;
  /** Optional playable media (og:video) — videos only. */
  videoUrl?: string;
  videoType?: string;
  /** Optional schema.org JSON-LD. */
  jsonLd?: Record<string, unknown>;
}

const FALLBACK_IMAGE = "/og-fallback.png";
const SITE_NAME = "Bow Down Visuals";

function fallbackImage(origin: string): string {
  return `${origin}${FALLBACK_IMAGE}`;
}

/** First usable image from a chain of raw stored values, absolutized,
    with the branded fallback card last — the image ladder the resolvers
    climb: the content's own art first, the creator's art next, the brand
    card only when neither exists. */
export function firstCardImage(
  origin: string,
  ...raws: Array<string | null | undefined>
): string {
  for (const raw of raws) {
    const abs = absoluteMediaUrl(raw, origin);
    if (abs) return abs;
  }
  return fallbackImage(origin);
}

/** Branded fallback card for a shareable URL whose entity is missing,
    private, or has no artwork. Typed per route so it never reads as the
    generic homepage card. */
export function genericCard(match: ShareMatch, origin: string): ShareCard {
  const path = {
    track: `/track/${match.param}`,
    video: `/watch/${match.param}`,
    playlist: `/playlist/${match.param}`,
    post: `/post/${match.param}`,
    event: `/events/${match.param}`,
    shorts: "/shorts",
    charts: "/charts",
    storefronts: "/storefronts",
    world: "/world",
    beats: "/beats",
    scenes: "/scenes",
    scene: `/scenes/${match.param}`,
    "free-tools": "/free-tools",
    terms: "/terms",
    privacy: "/privacy",
    "refund-policy": "/refund-policy",
    moderation: "/moderation",
    shoutouts: "/shoutouts",
    memberships: "/memberships",
    contests: "/contests",
    winners: "/winners",
    app: "/app",
    group: `/group/${match.param}`,
    artist: `/artist/${match.param}`,
    showcase: `/showcase/${match.param}`,
    challenge: `/challenge/${match.param}`,
    album: `/albums/${match.param}`,
    bio: `/bio/${match.param}`,
    plan: `/plan/${match.param}`,
    review: `/review/${match.param}`,
    "sync-one-sheet": `/sync-one-sheet/${match.param}`,
    "live-guest": `/live/guest/${match.param}`,
    sound: `/sound/${match.param}`,
    shop: `/shop/${match.param}`,
    templates: "/templates",
    "templates-thumbnails": "/templates/thumbnails",
    "templates-hooks": "/templates/hooks",
    "templates-captions": "/templates/captions",
    "templates-videos": "/templates/videos",
    hashtag: `/hashtag/${match.param}`,
    genre: `/genre/${match.param}`,
    vertical: `/vertical/${match.param}`,
    presave: `/presave/${match.param}`,
    tips: `/tips/${match.param}`,
    join: `/join/${match.param}`,
    card: `/c/${match.param}`,
    press: `/press/${match.param}`,
    premiere: `/premiere/${match.param}`,
    live: `/live/${match.param}`,
    product: `/storefront/product/${match.param}`,
    "photo-preset": `/photo-preset/${match.param}`,
    collection: `/collection/${match.param}`,
    splits: `/splits/${match.param}`,
    unlock: `/unlock/${match.param}`,
    "challenge-winners": `/challenge/${match.param}/winners`,
  }[match.kind];

  const copy: Record<ShareKind, { title: string; description: string }> = {
    track: { title: "Listen on Bow Down Visuals", description: "Stream creator audio on Bow Down Visuals — the content creator's cheat code." },
    video: { title: "Watch on Bow Down Visuals", description: "Watch creator videos on Bow Down Visuals — the content creator's cheat code." },
    playlist: { title: "Playlist on Bow Down Visuals", description: "A creator playlist on Bow Down Visuals — the content creator's cheat code." },
    post: { title: "Post on Bow Down Visuals", description: "A creator post on Bow Down Visuals." },
    event: { title: "Event on Bow Down Visuals", description: "An event on Bow Down Visuals — streams, drops, and premieres." },
    shorts: { title: "Shorts on Bow Down Visuals", description: "Watch creator shorts on Bow Down Visuals." },
    charts: { title: "Charts on Bow Down Visuals", description: "The hottest tracks, videos, and creators on Bow Down Visuals right now." },
    storefronts: { title: "Creator Storefronts — Bow Down Visuals", description: "Every creator gets their own shop on Bow Down Visuals — merch, music, and digital drops, all in one gold-standard storefront." },
    world: { title: "The World — The King's Plaza | Bow Down Visuals", description: "Step into the King's Plaza, the palace's front square. Six districts stand open around it: Stage Grounds, Listening Gardens, Creation Row, The Ateliers, The Boardwalk and Creator Heights. Inside, palace desks mirror the site's Create, Brand, Promote and Money features." },
    beats: { title: "Beat Marketplace | Bow Down Visuals", description: "Buy and sell beats: producers list instrumentals, and artists preview and license them by tier." },
    scenes: { title: "Local Scenes | Bow Down Visuals", description: "Every city with a real scene — the creators who declared it, their real shows, and the city's own chart." },
    scene: { title: "Local Scenes | Bow Down Visuals", description: "One city's scene page: the creators who declared the city, its real upcoming shows, and the city's own chart." },
    /* Stack 1000 C02: copy is the page's own words (its usePageTitle
       call in free-tools.tsx, en.json verbatim). */
    "free-tools": { title: "Free Hook & Title Check — Score Your Video Opening Instantly | Bow Down Visuals", description: "Score your video's opening hook or title free — 3 instant checks a day, no account needed. See what's leaking views, then sign up for the full AI analysis and rewrites." },
    /* Stack 1000 Round 2 C01–C04: copy is each page's own words (its
       usePageTitle call, en.json verbatim). */
    terms: { title: "Terms of Service | Bow Down Visuals", description: "The terms governing your use of Bow Down Visuals." },
    privacy: { title: "Privacy Policy | Bow Down Visuals", description: "How Bow Down Visuals handles your data." },
    "refund-policy": { title: "Refund Policy | Bow Down Visuals", description: "Our refund policy for Visual Bucs and purchases." },
    moderation: { title: "Moderation and Takedown Rules | Bow Down Visuals", description: "What is not allowed on Bow Down Visuals, how reporting and review work, the repeat-offender ladder, copyright takedowns, and appeals." },
    shoutouts: { title: "Shoutouts | Bow Down Visuals", description: "Sell personalized video shoutouts to fans — set your price and manage requests in one place." },
    memberships: { title: "Memberships | Bow Down Visuals", description: "Launch your fan club with paid membership tiers, member perks, and tracking." },
    contests: { title: "Contests | Bow Down Visuals", description: "Run fan contests and giveaways with entry tracking and a provably fair winner draw." },
    winners: { title: "Winners' Circle — Hall of Fame | Bow Down Visuals", description: "The Winners' Circle: meet the creators taking home Bow Down Visuals challenge crowns, and see the winning work that earned them." },
    app: { title: "Get the App — Bow Down Visuals | Bow Down Visuals", description: "Get the Bow Down Visuals app — download the Android APK or the Chrome extension, or install the web app on iPhone, iPad, Windows and Mac." },
    group: { title: "Group on Bow Down Visuals", description: "A creator community on Bow Down Visuals." },
    artist: { title: "Creator on Bow Down Visuals", description: "A creator profile on Bow Down Visuals — the content creator's cheat code." },
    showcase: { title: "Showcase on Bow Down Visuals", description: "Community showcase on Bow Down Visuals — the content creator's cheat code." },
    challenge: { title: "Challenge on Bow Down Visuals", description: "A creator challenge on Bow Down Visuals — join in and take the crown." },
    album: { title: "Album on Bow Down Visuals", description: "An album on Bow Down Visuals — the content creator's cheat code." },
    bio: { title: "Link in bio on Bow Down Visuals", description: "A creator's link-in-bio page on Bow Down Visuals." },
    plan: { title: "Content plan on Bow Down Visuals", description: "A creator content plan on Bow Down Visuals." },
    review: { title: "Private review link", description: "A private video review link on Bow Down Visuals." },
    "sync-one-sheet": { title: "Private sync one-sheet", description: "A private sync one-sheet link on Bow Down Visuals." },
    "live-guest": { title: "Private live guest invite", description: "A private live guest invite link on Bow Down Visuals." },
    sound: { title: "Sound on Bow Down Visuals", description: "A trending sound on Bow Down Visuals — use it in your next video." },
    shop: { title: "Shop on Bow Down Visuals", description: "A creator shop on Bow Down Visuals." },
    templates: { title: "Templates — Bow Down Visuals", description: "Free creator templates on Bow Down Visuals — thumbnails, hooks, captions, video templates." },
    "templates-thumbnails": { title: "Thumbnail Templates — Bow Down Visuals", description: "30 pro thumbnail templates on Bow Down Visuals — click-to-remix for your next video." },
    "templates-hooks": { title: "Hook Templates — Bow Down Visuals", description: "30 viral hook templates on Bow Down Visuals — openers that stop the scroll." },
    "templates-captions": { title: "Caption Packs — Bow Down Visuals", description: "30 caption packs on Bow Down Visuals — captions engineered to convert." },
    "templates-videos": { title: "Video Templates — Bow Down Visuals", description: "Video templates on Bow Down Visuals — pro motion, one click away." },
    hashtag: { title: `#${match.param} on Bow Down Visuals`, description: `Explore #${match.param} on Bow Down Visuals — videos, sounds, and creators.` },
    genre: { title: `${match.param} on Bow Down Visuals`, description: `Explore ${match.param} on Bow Down Visuals — tracks, videos, and creators.` },
    vertical: { title: `${match.param} creators on Bow Down Visuals`, description: `Discover ${match.param} creators on Bow Down Visuals.` },
    presave: { title: "Presave on Bow Down Visuals", description: "Presave this release on Bow Down Visuals — be first when it drops." },
    tips: { title: "Tip a creator on Bow Down Visuals", description: "Support a creator directly with tips on Bow Down Visuals." },
    join: { title: "Join on Bow Down Visuals", description: "Join a creator's list on Bow Down Visuals." },
    card: { title: "Digital card on Bow Down Visuals", description: "A creator's NFC digital card on Bow Down Visuals — tap in." },
    press: { title: "Press kit on Bow Down Visuals", description: "A creator press kit on Bow Down Visuals." },
    premiere: { title: "Premiere on Bow Down Visuals", description: "A scheduled first showing on Bow Down Visuals." },
    live: { title: "Live on Bow Down Visuals", description: "A live broadcast on Bow Down Visuals." },
    product: { title: "Product on Bow Down Visuals", description: "A product in a creator shop on Bow Down Visuals." },
    "photo-preset": { title: "Photo preset on Bow Down Visuals", description: "A creator photo preset on Bow Down Visuals." },
    collection: { title: "Collection on Bow Down Visuals", description: "A fan collection on Bow Down Visuals." },
    splits: { title: "Splits agreement on Bow Down Visuals", description: "A royalty splits agreement on Bow Down Visuals." },
    unlock: { title: "Unlock on Bow Down Visuals", description: "Unlock exclusive creator content on Bow Down Visuals." },
    "challenge-winners": { title: "Challenge winners on Bow Down Visuals", description: "The winners of a creator challenge on Bow Down Visuals." },
  };
  const entry = copy[match.kind];

  return {
    title: entry.title,
    description: entry.description,
    image: fallbackImage(origin),
    imageAlt: "Bow Down Visuals — the content creator's cheat code",
    url: `${origin}${path}`,
    ogType: "website",
    twitterCard: "summary_large_image",
    /* Review links, splits agreements, sync one-sheets and live
       guest invites are unguessable share slugs/tokens — noindex
       like the review rail (D-6). */
    robots:
      match.kind === "review" || match.kind === "splits" || match.kind === "sync-one-sheet" || match.kind === "live-guest"
        ? "noindex, nofollow"
        : "index, follow",
  };
}

/* ── Entity resolvers ────────────────────────────────────────────────────── */

type ProfileRow = typeof creatorProfilesTable.$inferSelect;

async function publicProfileById(id: string): Promise<ProfileRow | null> {
  const [p] = await db
    .select()
    .from(creatorProfilesTable)
    .where(eq(creatorProfilesTable.id, id))
    .limit(1);
  return p && p.isPublic ? p : null;
}

function formatCount(n: number | null | undefined): string {
  const v = n ?? 0;
  if (v >= 1_000_000) return `${(v / 1_000_000).toFixed(1).replace(/\.0$/, "")}M`;
  if (v >= 1_000) return `${(v / 1_000).toFixed(1).replace(/\.0$/, "")}K`;
  return String(v);
}

function artistJsonLd(p: ProfileRow, origin: string): Record<string, unknown> {
  return {
    "@context": "https://schema.org",
    "@type": "ProfilePage",
    name: p.displayName,
    url: `${origin}/artist/${p.slug}`,
    ...(p.bio ? { description: truncate(p.bio, 200) } : {}),
    mainEntity: {
      "@type": "Person",
      name: p.displayName,
      url: `${origin}/artist/${p.slug}`,
      ...(p.avatarUrl ? { image: absoluteMediaUrl(p.avatarUrl, origin) } : {}),
      ...(p.bio ? { description: truncate(p.bio, 200) } : {}),
    },
  };
}

async function resolveTrack(id: string, origin: string): Promise<ShareCard | null> {
  const [t] = await db.select().from(profileTracksTable).where(eq(profileTracksTable.id, id)).limit(1);
  if (!t || !t.isPublished) return null;
  const p = await publicProfileById(t.profileId);
  if (!p) return null;
  const image = absoluteMediaUrl(t.artworkUrl, origin) ?? absoluteMediaUrl(p.avatarUrl, origin) ?? fallbackImage(origin);
  const bits = [`"${t.title}" by ${p.displayName}`];
  if (t.genre) bits.push(t.genre);
  if (t.playCount) bits.push(`${formatCount(t.playCount)} plays`);
  return {
    title: `${t.title} — ${p.displayName}`,
    description: truncate(`Listen to ${bits.join(" · ")} on Bow Down Visuals.`, 200),
    image,
    imageAlt: `${t.title} by ${p.displayName} — artwork`,
    url: `${origin}/track/${t.id}`,
    ogType: "music.song",
    twitterCard: "summary_large_image",
    robots: "index, follow",
    jsonLd: {
      "@context": "https://schema.org",
      "@type": "MusicRecording",
      name: t.title,
      url: `${origin}/track/${t.id}`,
      image,
      byArtist: { "@type": "MusicGroup", name: p.displayName, url: `${origin}/artist/${p.slug}` },
      ...(t.genre ? { genre: t.genre } : {}),
      ...(t.durationSec ? { duration: `PT${t.durationSec}S` } : {}),
      interactionStatistic: {
        "@type": "InteractionCounter",
        interactionType: "https://schema.org/ListenAction",
        userInteractionCount: t.playCount ?? 0,
      },
    },
  };
}

async function resolveVideo(id: string, origin: string): Promise<ShareCard | null> {
  const [v] = await db.select().from(profileVideosTable).where(eq(profileVideosTable.id, id)).limit(1);
  if (!v || !v.isPublished) return null;
  const p = await publicProfileById(v.profileId);
  if (!p) return null;
  const image = absoluteMediaUrl(v.thumbnailUrl, origin) ?? absoluteMediaUrl(p.avatarUrl, origin) ?? fallbackImage(origin);
  const videoUrl = absoluteMediaUrl(v.videoUrl, origin);
  const bits = [`"${v.title}" by ${p.displayName}`];
  if (v.viewCount) bits.push(`${formatCount(v.viewCount)} views`);
  return {
    title: `${v.title} — ${p.displayName}`,
    description: truncate(v.description ? `${v.description} — Watch ${bits.join(" · ")} on Bow Down Visuals.` : `Watch ${bits.join(" · ")} on Bow Down Visuals.`, 200),
    image,
    imageAlt: `${v.title} by ${p.displayName} — thumbnail`,
    url: `${origin}/watch/${v.id}`,
    ogType: "video.other",
    twitterCard: "summary_large_image",
    robots: "index, follow",
    ...(videoUrl && /^https?:/i.test(videoUrl) ? { videoUrl, videoType: "video/mp4" } : {}),
    jsonLd: {
      "@context": "https://schema.org",
      "@type": "VideoObject",
      name: v.title,
      description: truncate(v.description || `Watch "${v.title}" by ${p.displayName} on Bow Down Visuals.`, 200),
      thumbnailUrl: image,
      uploadDate: v.createdAt instanceof Date ? v.createdAt.toISOString() : String(v.createdAt),
      ...(v.durationSec ? { duration: `PT${v.durationSec}S` } : {}),
      ...(videoUrl ? { contentUrl: videoUrl } : {}),
      interactionStatistic: {
        "@type": "InteractionCounter",
        interactionType: "https://schema.org/WatchAction",
        userInteractionCount: v.viewCount ?? 0,
      },
    },
  };
}

async function resolvePlaylist(id: string, origin: string): Promise<ShareCard | null> {
  const [pl] = await db.select().from(playlistsTable).where(eq(playlistsTable.id, id)).limit(1);
  if (!pl || !pl.isPublic) return null;
  const owner = await publicProfileById(pl.ownerProfileId);
  if (!owner) return null;
  const image = absoluteMediaUrl(pl.coverUrl, origin) ?? absoluteMediaUrl(owner.avatarUrl, origin) ?? fallbackImage(origin);
  const count = Array.isArray(pl.items) ? pl.items.length : 0;
  return {
    title: `${pl.title} — ${owner.displayName}`,
    description: truncate(pl.description ? `${pl.description} — a ${pl.kind} by ${owner.displayName} (${count} items) on Bow Down Visuals.` : `A ${pl.kind} by ${owner.displayName} (${count} items) on Bow Down Visuals.`, 200),
    image,
    imageAlt: `${pl.title} — playlist cover`,
    url: `${origin}/playlist/${pl.id}`,
    ogType: "music.playlist",
    twitterCard: "summary_large_image",
    robots: "index, follow",
    jsonLd: {
      "@context": "https://schema.org",
      "@type": "MusicPlaylist",
      name: pl.title,
      url: `${origin}/playlist/${pl.id}`,
      image,
      numTracks: count,
      ...(pl.description ? { description: truncate(pl.description, 200) } : {}),
    },
  };
}

/* ── Stack1000 P4 (share truth): posts ─────────────────────────────────────
   /post/:id is a public, shareable surface (GET /api/posts/:id is public)
   that had no bot card: a pasted post link unfurled as the generic
   homepage card. The card below speaks in the post's own words — its text
   is the title/description, its first attachment image is the card image. */

/** First shareable image on a post, from its own attachments: a photo, a
    video's cover frame, a track's artwork, a watch link's thumbnail, or a
    product shot — the attachment kinds the schema defines
    (creator-stories-posts.ts). Returns the raw stored value. */
export function postAttachmentImage(
  media: Attachment[] | null | undefined,
): { url: string; alt?: string } | null {
  if (!Array.isArray(media)) return null;
  for (const att of media) {
    if (!att) continue;
    const pick = (url: string, alt?: string) => ({ url, ...(alt ? { alt } : {}) });
    if (att.kind === "image" && att.url) return pick(att.url, att.alt);
    if (att.kind === "video" && att.thumb) return pick(att.thumb, att.alt);
    if (att.kind === "track" && att.artwork) return pick(att.artwork, att.alt);
    if (att.kind === "watch" && att.thumb) return pick(att.thumb, att.alt);
    if (att.kind === "product" && att.image) return pick(att.image, att.alt);
  }
  return null;
}

export interface PostCardSource {
  id: string;
  body: string;
  mediaUrls: Attachment[] | null | undefined;
  contentWarnings: readonly string[] | null | undefined;
  createdAt: Date | string;
}

interface CardAuthor {
  displayName: string;
  slug: string;
  avatarUrl: string | null;
}

/** Pure card builder for a public post; the audience/visibility gates live
    in resolvePost. */
export function buildPostCard(post: PostCardSource, author: CardAuthor, origin: string): ShareCard {
  const text = (post.body ?? "").replace(/\s+/g, " ").trim();
  /* Content-warned posts keep their media covered on-site until a viewer
     taps to reveal it — the card must not splash that media into every
     chat app, so a warned post's card falls back to the author's avatar. */
  const warned = Array.isArray(post.contentWarnings) && post.contentWarnings.length > 0;
  const att = warned ? null : postAttachmentImage(post.mediaUrls);
  const attImage = att ? absoluteMediaUrl(att.url, origin) : null;
  const image = attImage ?? absoluteMediaUrl(author.avatarUrl, origin) ?? fallbackImage(origin);
  return {
    title: text
      ? `${truncate(text, 80)} — ${author.displayName}`
      : `${author.displayName} — post on Bow Down Visuals`,
    description: truncate(text || `A post by ${author.displayName} on Bow Down Visuals.`, 200),
    image,
    imageAlt: att?.alt ?? `${author.displayName} — post`,
    url: `${origin}/post/${post.id}`,
    ogType: "website",
    twitterCard: "summary_large_image",
    robots: "index, follow",
    jsonLd: {
      "@context": "https://schema.org",
      "@type": "SocialMediaPosting",
      headline: text ? truncate(text, 110) : `${author.displayName} on Bow Down Visuals`,
      ...(text ? { articleBody: truncate(text, 200) } : {}),
      author: {
        "@type": "Person",
        name: author.displayName,
        url: `${origin}/artist/${author.slug}`,
      },
      datePublished:
        post.createdAt instanceof Date ? post.createdAt.toISOString() : String(post.createdAt),
      image,
      url: `${origin}/post/${post.id}`,
    },
  };
}

async function resolvePost(id: string, origin: string): Promise<ShareCard | null> {
  const [post] = await db.select().from(postsTable).where(eq(postsTable.id, id)).limit(1);
  if (!post) return null;
  /* Only the post's own public surface gets a card: scoped audiences
     (followers / close friends / members), moderation-removed posts, and
     not-yet-published scheduled posts resolve to no card — nothing leaks.
     Reposts and thread replies are pointers/context, not the shareable
     surface itself. */
  if (post.audience !== "public") return null;
  if (post.kind !== "post" && post.kind !== "quote") return null;
  if (post.removedAt) return null;
  if (post.scheduledFor && post.scheduledFor.getTime() > Date.now()) return null;
  const author = await publicProfileById(post.profileId);
  if (!author) return null;
  return buildPostCard(post, author, origin);
}

/* ── Stack1000 P4 (share truth): events ────────────────────────────────────
   /events/:id is public (GET /api/events/:id answers signed-out) and is a
   natural paste-into-chat surface — it had no bot card either. */

export interface EventCardSource {
  id: string;
  title: string;
  description: string;
  startsAt: Date | string;
  coverUrl: string | null;
  rsvpCount: number;
}

/** Pure card builder for a public event; the host-visibility gate lives in
    resolveEvent. */
export function buildEventCard(event: EventCardSource, host: CardAuthor, origin: string): ShareCard {
  const startIso =
    event.startsAt instanceof Date ? event.startsAt.toISOString() : String(event.startsAt);
  const bits = [`Hosted by ${host.displayName}`, startIso.slice(0, 10)];
  if (event.rsvpCount) bits.push(`${formatCount(event.rsvpCount)} going`);
  const desc = (event.description ?? "").replace(/\s+/g, " ").trim();
  const image =
    absoluteMediaUrl(event.coverUrl, origin) ??
    absoluteMediaUrl(host.avatarUrl, origin) ??
    fallbackImage(origin);
  return {
    title: `${event.title} — hosted by ${host.displayName}`,
    description: truncate(
      desc
        ? `${desc} — ${bits.join(" · ")} on Bow Down Visuals.`
        : `${bits.join(" · ")} on Bow Down Visuals.`,
      200,
    ),
    image,
    imageAlt: `${event.title} — event cover`,
    url: `${origin}/events/${event.id}`,
    ogType: "website",
    twitterCard: "summary_large_image",
    robots: "index, follow",
    jsonLd: {
      "@context": "https://schema.org",
      "@type": "Event",
      name: event.title,
      startDate: startIso,
      url: `${origin}/events/${event.id}`,
      image,
      ...(desc ? { description: truncate(desc, 200) } : {}),
      organizer: {
        "@type": "Person",
        name: host.displayName,
        url: `${origin}/artist/${host.slug}`,
      },
    },
  };
}

async function resolveEvent(id: string, origin: string): Promise<ShareCard | null> {
  const [event] = await db.select().from(eventsTable).where(eq(eventsTable.id, id)).limit(1);
  if (!event) return null;
  /* Same gate as every other profile-backed resolver: a non-public host
     profile means no card — the event's title/cover never leak. */
  const host = await publicProfileById(event.profileId);
  if (!host) return null;
  return buildEventCard(event, host, origin);
}

/* ── Stack1000 P4 (share truth): shorts ────────────────────────────────────
   The Shorts feed shares as /shorts?start=<videoId>&ref=CODE — the single
   most-pasted creator link shape on the site — and bots got the generic
   homepage card for it: the route was not in the table at all, and the
   item id rides the query string where matchShareableRoute never looks.
   The middleware lifts ?start= into the match param for this kind. */

export interface ShortCardSource {
  id: string;
  title: string;
  description: string;
  thumbnailUrl: string | null;
  videoUrl: string;
  viewCount: number;
  durationSec: number;
  createdAt: Date | string;
}

/** Pure card builder for one short; gates live in resolveShorts. Mirrors
    resolveVideo's composition, with the canonical URL kept in the Shorts
    surface the link was actually shared from. */
export function buildShortCard(video: ShortCardSource, author: CardAuthor, origin: string): ShareCard {
  const image =
    absoluteMediaUrl(video.thumbnailUrl, origin) ??
    absoluteMediaUrl(author.avatarUrl, origin) ??
    fallbackImage(origin);
  const videoUrl = absoluteMediaUrl(video.videoUrl, origin);
  const bits = [`"${video.title}" by ${author.displayName}`];
  if (video.viewCount) bits.push(`${formatCount(video.viewCount)} views`);
  const url = `${origin}/shorts?start=${video.id}`;
  return {
    title: `${video.title} — ${author.displayName}`,
    description: truncate(
      video.description
        ? `${video.description} — Watch ${bits.join(" · ")} in Shorts on Bow Down Visuals.`
        : `Watch ${bits.join(" · ")} in Shorts on Bow Down Visuals.`,
      200,
    ),
    image,
    imageAlt: `${video.title} by ${author.displayName} — short`,
    url,
    ogType: "video.other",
    twitterCard: "summary_large_image",
    robots: "index, follow",
    ...(videoUrl && /^https?:/i.test(videoUrl) ? { videoUrl, videoType: "video/mp4" } : {}),
    jsonLd: {
      "@context": "https://schema.org",
      "@type": "VideoObject",
      name: video.title,
      description: truncate(
        video.description || `Watch "${video.title}" by ${author.displayName} in Shorts on Bow Down Visuals.`,
        200,
      ),
      thumbnailUrl: image,
      uploadDate:
        video.createdAt instanceof Date ? video.createdAt.toISOString() : String(video.createdAt),
      ...(video.durationSec ? { duration: `PT${video.durationSec}S` } : {}),
      ...(videoUrl ? { contentUrl: videoUrl } : {}),
      interactionStatistic: {
        "@type": "InteractionCounter",
        interactionType: "https://schema.org/WatchAction",
        userInteractionCount: video.viewCount ?? 0,
      },
    },
  };
}

async function resolveShorts(match: ShareMatch, origin: string): Promise<ShareCard | null> {
  const id = match.param;
  if (id && new RegExp(`^${ID_RE}$`).test(id)) {
    const [v] = await db.select().from(profileVideosTable).where(eq(profileVideosTable.id, id)).limit(1);
    if (v && v.isPublished) {
      const p = await publicProfileById(v.profileId);
      if (p) return buildShortCard(v, p, origin);
    }
  }
  /* No start id, or one that doesn't resolve: the /shorts feed itself is
     the page the link opens, so its own card is the honest answer (the
     feed card, 200 — not a 404 generic). */
  return staticCard({ kind: "shorts", param: "" }, origin);
}

/* Stack-300 SEO #83: /group/:slug is public (public-routes.ts) but had
   no bot card. Mirrors resolveArtist: the group's own cover is the card
   image, its name + member count the copy. A private group returns
   null — the route's guest read (routes/community.ts GET /groups/:slug)
   refuses non-members, so the card rail must not leak its name or cover
   either; the middleware then serves the typed generic card. */
async function resolveGroup(slug: string, origin: string): Promise<ShareCard | null> {
  const [g] = await db
    .select()
    .from(groupsTable)
    .where(eq(groupsTable.slug, slug.toLowerCase()))
    .limit(1);
  if (!g || !g.isPublic) return null;
  const image = absoluteMediaUrl(g.coverUrl, origin) ?? fallbackImage(origin);
  const bits = [g.name];
  if (g.memberCount) bits.push(`${formatCount(g.memberCount)} members`);
  return {
    title: `${g.name} — group on Bow Down Visuals`,
    description: truncate(g.description ? `${bits.join(" · ")} — ${g.description}` : `${bits.join(" · ")} — a creator community on Bow Down Visuals.`, 200),
    image,
    imageAlt: `${g.name} — group cover`,
    url: `${origin}/group/${g.slug}`,
    ogType: "website",
    twitterCard: "summary_large_image",
    robots: "index, follow",
    jsonLd: {
      "@context": "https://schema.org",
      "@type": "WebPage",
      name: g.name,
      url: `${origin}/group/${g.slug}`,
      ...(g.description ? { description: truncate(g.description, 200) } : {}),
    },
  };
}

async function resolveArtist(slug: string, origin: string): Promise<ShareCard | null> {
  const [p] = await db
    .select()
    .from(creatorProfilesTable)
    .where(eq(creatorProfilesTable.slug, slug.toLowerCase()))
    .limit(1);
  if (!p || !p.isPublic) return null;
  const image = absoluteMediaUrl(p.avatarUrl, origin) ?? absoluteMediaUrl(p.bannerUrl, origin) ?? fallbackImage(origin);
  const bits = [p.displayName];
  if (p.vertical) bits.push(p.vertical);
  if (p.followerCount) bits.push(`${formatCount(p.followerCount)} followers`);
  return {
    title: `${p.displayName} — creator on Bow Down Visuals`,
    description: truncate(p.bio ? `${bits.join(" · ")} — ${p.bio}` : `${bits.join(" · ")} on Bow Down Visuals.`, 200),
    image,
    imageAlt: `${p.displayName} — creator avatar`,
    url: `${origin}/artist/${p.slug}`,
    ogType: "profile",
    twitterCard: "summary_large_image",
    robots: "index, follow",
    jsonLd: artistJsonLd(p, origin),
  };
}

async function resolveShowcase(slug: string, origin: string): Promise<ShareCard | null> {
  const [item] = await db.select().from(showcaseItemsTable).where(eq(showcaseItemsTable.slug, slug)).limit(1);
  if (!item) return null;
  const isVideo = item.media_type === "video";
  const image =
    absoluteMediaUrl(item.thumbnail_url, origin) ??
    (!isVideo ? absoluteMediaUrl(item.media_url, origin) : null) ??
    fallbackImage(origin);
  const videoUrl = isVideo ? absoluteMediaUrl(item.media_url, origin) : null;
  return {
    title: `${item.title} — ${item.creator_name}`,
    description: truncate(item.description ? `${item.description} — showcased by ${item.creator_name} on Bow Down Visuals.` : `Showcased by ${item.creator_name} on Bow Down Visuals.`, 200),
    image,
    imageAlt: `${item.title} — showcase`,
    url: `${origin}/showcase/${item.slug}`,
    ogType: isVideo ? "video.other" : "website",
    twitterCard: "summary_large_image",
    robots: "index, follow",
    ...(videoUrl && /^https?:/i.test(videoUrl) ? { videoUrl, videoType: "video/mp4" } : {}),
    jsonLd: {
      "@context": "https://schema.org",
      "@type": isVideo ? "VideoObject" : "VisualArtwork",
      name: item.title,
      url: `${origin}/showcase/${item.slug}`,
      image,
      ...(item.description ? { description: truncate(item.description, 200) } : {}),
      creator: { "@type": "Person", name: item.creator_name },
    },
  };
}

async function resolveChallenge(slug: string, origin: string): Promise<ShareCard | null> {
  const [ch] = await db.select().from(challengesTable).where(eq(challengesTable.slug, slug)).limit(1);
  if (!ch) return null;
  const image = absoluteMediaUrl(ch.coverUrl, origin) ?? fallbackImage(origin);
  const bits: string[] = [];
  if (ch.hashtag) bits.push(ch.hashtag);
  if (ch.entryCount) bits.push(`${formatCount(ch.entryCount)} entries`);
  if (ch.prizeText) bits.push(`Prize: ${ch.prizeText}`);
  return {
    title: `${ch.title} — challenge on Bow Down Visuals`,
    description: truncate(ch.description ? `${bits.join(" · ")} — ${ch.description}` : `${bits.join(" · ")} — join the challenge on Bow Down Visuals.`, 200),
    image,
    imageAlt: `${ch.title} — challenge cover`,
    url: `${origin}/challenge/${ch.slug}`,
    ogType: "website",
    twitterCard: "summary_large_image",
    robots: "index, follow",
    jsonLd: {
      "@context": "https://schema.org",
      "@type": "CreativeWork",
      name: ch.title,
      url: `${origin}/challenge/${ch.slug}`,
      image,
      ...(ch.description ? { description: truncate(ch.description, 200) } : {}),
    },
  };
}

async function resolveAlbum(slug: string, origin: string): Promise<ShareCard | null> {
  const [album] = await db
    .select()
    .from(albumsTable)
    .where(and(eq(albumsTable.slug, slug), eq(albumsTable.status, "published")))
    .limit(1);
  if (!album) return null;
  const image = absoluteMediaUrl(album.cover_art_url, origin) ?? fallbackImage(origin);
  // Artist display name via the owner's creator profile (best effort).
  let artistName: string | null = null;
  try {
    const [prof] = await db
      .select({ displayName: creatorProfilesTable.displayName, isPublic: creatorProfilesTable.isPublic })
      .from(creatorProfilesTable)
      .where(eq(creatorProfilesTable.userId, album.user_id))
      .limit(1);
    if (prof && prof.isPublic) artistName = prof.displayName;
  } catch { /* best effort */ }
  // Owner's referral code so shared album links carry ?ref=CODE (viral earning loop).
  let refSuffix = "";
  try {
    const { getSupabaseAdmin } = await import("./supabase-admin");
    const { data } = await getSupabaseAdmin()
      .from("referral_codes")
      .select("code")
      .eq("user_id", album.user_id)
      .maybeSingle();
    const code = (data as { code?: string } | null)?.code;
    if (code) refSuffix = `?ref=${encodeURIComponent(code)}`;
  } catch { /* best effort */ }
  return {
    title: artistName ? `${album.title} — ${artistName}` : `${album.title} — album on Bow Down Visuals`,
    description: truncate(album.release_notes ? `${album.release_notes} — an album${artistName ? ` by ${artistName}` : ""} on Bow Down Visuals.` : `An album${artistName ? ` by ${artistName}` : ""} on Bow Down Visuals.`, 200),
    image,
    imageAlt: `${album.title} — album cover`,
    url: `${origin}/albums/${album.slug}${refSuffix}`,
    canonicalUrl: `${origin}/albums/${album.slug}`,
    ogType: "music.album",
    twitterCard: "summary_large_image",
    robots: "index, follow",
    jsonLd: {
      "@context": "https://schema.org",
      "@type": "MusicAlbum",
      name: album.title,
      url: `${origin}/albums/${album.slug}`,
      image,
      ...(album.release_notes ? { description: truncate(album.release_notes, 200) } : {}),
      ...(artistName ? { byArtist: { "@type": "MusicGroup", name: artistName } } : {}),
    },
  };
}

async function resolveBio(slug: string, origin: string): Promise<ShareCard | null> {
  const [page] = await db
    .select()
    .from(bioPagesTable)
    .where(and(eq(bioPagesTable.slug, slug), eq(bioPagesTable.isPublished, true)))
    .limit(1);
  if (!page) return null;
  const image = absoluteMediaUrl(page.avatarUrl, origin) ?? fallbackImage(origin);
  let refSuffix = "";
  try {
    const { getSupabaseAdmin } = await import("./supabase-admin");
    const { data } = await getSupabaseAdmin()
      .from("referral_codes")
      .select("code")
      .eq("user_id", page.userId)
      .maybeSingle();
    const code = (data as { code?: string } | null)?.code;
    if (code) refSuffix = `?ref=${encodeURIComponent(code)}`;
  } catch { /* best effort */ }
  const name = page.displayName || "Creator";
  return {
    title: `${name} — links on Bow Down Visuals`,
    description: truncate(page.headline || page.bio ? `${page.headline || ""}${page.headline && page.bio ? " — " : ""}${page.bio || ""}`.trim() || `${name}'s link-in-bio page on Bow Down Visuals.` : `${name}'s link-in-bio page on Bow Down Visuals.`, 200),
    image,
    imageAlt: `${name} — avatar`,
    url: `${origin}/bio/${page.slug}${refSuffix}`,
    canonicalUrl: `${origin}/bio/${page.slug}`,
    ogType: "profile",
    twitterCard: "summary_large_image",
    robots: "index, follow",
    jsonLd: {
      "@context": "https://schema.org",
      "@type": "ProfilePage",
      name,
      url: `${origin}/bio/${page.slug}`,
      ...(page.bio ? { description: truncate(page.bio, 200) } : {}),
    },
  };
}

async function resolvePlan(slug: string, origin: string): Promise<ShareCard | null> {
  const [plan] = await db.select().from(contentPlansTable).where(eq(contentPlansTable.slug, slug)).limit(1);
  if (!plan) return null;
  return {
    title: `${plan.title} — content plan on Bow Down Visuals`,
    description: truncate(`A content plan by ${plan.creator_name} on Bow Down Visuals.`, 200),
    image: fallbackImage(origin),
    imageAlt: `${plan.title} — content plan`,
    url: `${origin}/plan/${plan.slug}`,
    ogType: "website",
    twitterCard: "summary_large_image",
    robots: "index, follow",
    jsonLd: {
      "@context": "https://schema.org",
      "@type": "CreativeWork",
      name: plan.title,
      url: `${origin}/plan/${plan.slug}`,
      creator: { "@type": "Person", name: plan.creator_name },
    },
  };
}

/** sha256 hex of the public URL token — mirrors review-links.ts (raw token is never stored). */
function hashReviewToken(token: string): string {
  return createHash("sha256").update(token, "utf8").digest("hex");
}

async function resolveReview(token: string, origin: string): Promise<ShareCard | null> {
  if (!/^[A-Za-z0-9_-]{20,64}$/.test(token)) return null;
  const [link] = await db
    .select()
    .from(reviewLinksTable)
    .where(eq(reviewLinksTable.token_hash, hashReviewToken(token)))
    .limit(1);
  if (!link) return null;
  // Expired, closed, or password-locked links stay private: no title leak,
  // generic noindex card.
  const expired = link.expires_at && new Date(link.expires_at).getTime() < Date.now();
  if (expired || link.status === "closed" || link.password_hash) {
    return {
      title: "Private review link",
      description: "A private video review link on Bow Down Visuals.",
      image: fallbackImage(origin),
      imageAlt: "Bow Down Visuals — the content creator's cheat code",
      url: `${origin}/review/${token}`,
      ogType: "website",
      twitterCard: "summary_large_image",
      robots: "noindex, nofollow",
    };
  }
  return {
    title: `${link.title} — review this cut`,
    description: truncate("Review this cut on Bow Down Visuals — leave timestamped feedback, no account needed.", 200),
    image: fallbackImage(origin),
    imageAlt: `${link.title} — review link`,
    url: `${origin}/review/${token}`,
    ogType: "website",
    twitterCard: "summary_large_image",
    robots: "noindex, nofollow",
  };
}

async function resolveSound(id: string, origin: string): Promise<ShareCard | null> {
  const [meta] = (await db.execute(sql`
    SELECT MAX(sound_title) AS title, COUNT(*)::int AS use_count
    FROM profile_videos WHERE sound_id = ${id} AND is_published = true
  `)).rows as Array<{ title: string | null; use_count: number }>;
  const useCount = Number(meta?.use_count ?? 0);
  if (!useCount || !meta?.title) return null;
  const [top] = await db
    .select({ thumbnailUrl: profileVideosTable.thumbnailUrl })
    .from(profileVideosTable)
    .where(and(eq(profileVideosTable.soundId, id), eq(profileVideosTable.isPublished, true)))
    .orderBy(desc(profileVideosTable.viewCount))
    .limit(1);
  const image = absoluteMediaUrl(top?.thumbnailUrl, origin) ?? fallbackImage(origin);
  return {
    title: `${meta.title} — sound on Bow Down Visuals`,
    description: truncate(`"${meta.title}" — used in ${formatCount(useCount)} videos. Use this sound in your next video on Bow Down Visuals.`, 200),
    image,
    imageAlt: `${meta.title} — sound`,
    url: `${origin}/sound/${id}`,
    ogType: "website",
    twitterCard: "summary_large_image",
    robots: "index, follow",
    jsonLd: {
      "@context": "https://schema.org",
      "@type": "MusicRecording",
      name: meta.title,
      url: `${origin}/sound/${id}`,
      image,
    },
  };
}

async function resolveShop(handle: string, origin: string): Promise<ShareCard | null> {
  const [shop] = await db
    .select()
    .from(shopsTable)
    .where(eq(shopsTable.handle, handle.toLowerCase()))
    .limit(1);
  if (!shop) return null;
  const image = absoluteMediaUrl(shop.banner_image_url, origin) ?? fallbackImage(origin);
  return {
    title: `${shop.name} — shop on Bow Down Visuals`,
    description: truncate(shop.tagline || shop.description || `Shop ${shop.name} on Bow Down Visuals.`, 200),
    image,
    imageAlt: `${shop.name} — shop`,
    url: `${origin}/shop/${shop.handle}`,
    ogType: "website",
    twitterCard: "summary_large_image",
    robots: "index, follow",
    jsonLd: {
      "@context": "https://schema.org",
      "@type": "Store",
      name: shop.name,
      url: `${origin}/shop/${shop.handle}`,
      image,
      ...(shop.description ? { description: truncate(shop.description, 200) } : {}),
    },
  };
}

/* ── W3 lane 16 (D-6) resolvers: public landings that had no card ──────── */

export interface PremiereCardSource {
  id: string;
  title: string;
  status: string;
  scheduledAt: Date | string;
  durationSeconds: number;
  videoUrl: string | null;
  clipThumb: string | null;
}

/** Pure card builder for a premiere; the cancelled/visibility gates live
    in resolvePremiere. Stack 1000 C04: carries BroadcastEvent JSON-LD
    (startDate from the real scheduled_at, endDate from start +
    duration) with the video itself as workPerformed VideoObject once a
    video URL exists — the shape mirrors buildEventCard's Event block. */
export function buildPremiereCard(premiere: PremiereCardSource, host: CardAuthor, origin: string): ShareCard {
  const image = firstCardImage(origin, premiere.clipThumb, host.avatarUrl);
  const startIso =
    premiere.scheduledAt instanceof Date ? premiere.scheduledAt.toISOString() : String(premiere.scheduledAt);
  const when =
    premiere.status === "live"
      ? "live now"
      : premiere.status === "ended"
        ? "premiered"
        : `premieres ${startIso.slice(0, 10)}`.trim();
  const videoUrl = absoluteMediaUrl(premiere.videoUrl, origin);
  const startMs = Date.parse(startIso);
  const endIso =
    Number.isFinite(startMs) && premiere.durationSeconds > 0
      ? new Date(startMs + premiere.durationSeconds * 1000).toISOString()
      : undefined;
  return {
    title: `${premiere.title} — premiere by ${host.displayName}`,
    description: truncate(`"${premiere.title}" by ${host.displayName} ${when} on Bow Down Visuals.`, 200),
    image,
    imageAlt: `${premiere.title} — premiere`,
    url: `${origin}/premiere/${premiere.id}`,
    ogType: "video.other",
    twitterCard: "summary_large_image",
    robots: "index, follow",
    ...(videoUrl && /^https?:/i.test(videoUrl) ? { videoUrl, videoType: "video/mp4" } : {}),
    jsonLd: {
      "@context": "https://schema.org",
      "@type": "BroadcastEvent",
      name: premiere.title,
      startDate: startIso,
      ...(endIso ? { endDate: endIso } : {}),
      url: `${origin}/premiere/${premiere.id}`,
      image,
      ...(premiere.status === "live" ? { isLiveBroadcast: true } : {}),
      organizer: {
        "@type": "Person",
        name: host.displayName,
        url: `${origin}/artist/${host.slug}`,
      },
      ...(videoUrl && /^https?:/i.test(videoUrl)
        ? {
            workPerformed: {
              "@type": "VideoObject",
              name: premiere.title,
              contentUrl: videoUrl,
              thumbnailUrl: image,
            },
          }
        : {}),
    },
  };
}

async function resolvePremiere(id: string, origin: string): Promise<ShareCard | null> {
  const [row] = await db.select().from(premieresTable).where(eq(premieresTable.id, id)).limit(1);
  if (!row || row.status === "cancelled") return null;
  const p = await publicProfileById(row.profile_id);
  if (!p) return null;
  /* The premiere's own art is its clip's thumbnail — the card used to
     skip it and show the creator's avatar for a video surface
     (Stack1000 P4). Avatar remains the next rung, brand card last. */
  let clipThumb: string | null = null;
  if (row.clip_id) {
    const [clip] = await db
      .select({ thumb: generatedClipsTable.thumbnail_url })
      .from(generatedClipsTable)
      .where(eq(generatedClipsTable.id, row.clip_id))
      .limit(1);
    clipThumb = clip?.thumb ?? null;
  }
  return buildPremiereCard(
    {
      id: row.id,
      title: row.title,
      status: row.status,
      scheduledAt: row.scheduled_at,
      durationSeconds: row.duration_seconds,
      videoUrl: row.video_url,
      clipThumb,
    },
    p,
    origin,
  );
}

async function resolveLive(id: string, origin: string): Promise<ShareCard | null> {
  const [row] = await db.select().from(liveStreamsTable).where(eq(liveStreamsTable.id, id)).limit(1);
  if (!row) return null;
  const p = await publicProfileById(row.profile_id);
  if (!p) return null;
  /* An ended stream has its own art — the registered VOD clip's
     thumbnail; a live one has none yet, so the creator's avatar is the
     honest rung (Stack1000 P4). */
  let vodThumb: string | null = null;
  if (row.vod_clip_id) {
    const [clip] = await db
      .select({ thumb: generatedClipsTable.thumbnail_url })
      .from(generatedClipsTable)
      .where(eq(generatedClipsTable.id, row.vod_clip_id))
      .limit(1);
    vodThumb = clip?.thumb ?? null;
  }
  const image = firstCardImage(origin, vodThumb, p.avatarUrl);
  const live = row.status === "live";
  return {
    title: `${row.title} — ${live ? "live" : "stream"} by ${p.displayName}`,
    description: truncate(
      live
        ? `${p.displayName} is live now: "${row.title}" on Bow Down Visuals.`
        : `Watch "${row.title}" by ${p.displayName} on Bow Down Visuals.`,
      200,
    ),
    image,
    imageAlt: `${row.title} — live stream`,
    url: `${origin}/live/${row.id}`,
    ogType: "video.other",
    twitterCard: "summary_large_image",
    robots: "index, follow",
  };
}

async function resolveProduct(id: string, origin: string): Promise<ShareCard | null> {
  const [prod] = await db
    .select()
    .from(shopProductsTable)
    .where(and(eq(shopProductsTable.id, id), eq(shopProductsTable.status, "active")))
    .limit(1);
  if (!prod) return null;
  const [shop] = await db.select().from(shopsTable).where(eq(shopsTable.id, prod.shop_id)).limit(1);
  const image = absoluteMediaUrl(prod.image_url, origin) ?? fallbackImage(origin);
  const price = `$${(prod.price_cents / 100).toFixed(2)}`;
  return {
    title: shop ? `${prod.name} — ${shop.name}` : `${prod.name} — Bow Down Visuals`,
    description: truncate(
      prod.description
        ? `${prod.description} — ${price}${shop ? ` at ${shop.name}` : ""} on Bow Down Visuals.`
        : `${prod.name} — ${price}${shop ? ` at ${shop.name}` : ""} on Bow Down Visuals.`,
      200,
    ),
    image,
    imageAlt: `${prod.name} — product`,
    url: `${origin}/storefront/product/${prod.id}`,
    ogType: "website",
    twitterCard: "summary_large_image",
    robots: "index, follow",
    jsonLd: {
      "@context": "https://schema.org",
      "@type": "Product",
      name: prod.name,
      url: `${origin}/storefront/product/${prod.id}`,
      image,
      ...(prod.description ? { description: truncate(prod.description, 200) } : {}),
      offers: {
        "@type": "Offer",
        price: (prod.price_cents / 100).toFixed(2),
        priceCurrency: "USD",
        availability: "https://schema.org/InStock",
      },
    },
  };
}

async function resolvePhotoPreset(slug: string, origin: string): Promise<ShareCard | null> {
  const [row] = await db
    .select()
    .from(photoPresetsTable)
    .where(and(eq(photoPresetsTable.share_slug, slug), eq(photoPresetsTable.is_public, true)))
    .limit(1);
  if (!row) return null;
  return {
    title: `${row.name} — photo preset on Bow Down Visuals`,
    description: truncate(`"${row.name}" — a creator photo preset on Bow Down Visuals.`, 200),
    image: fallbackImage(origin),
    imageAlt: `${row.name} — photo preset`,
    url: `${origin}/photo-preset/${slug}`,
    ogType: "website",
    twitterCard: "summary_large_image",
    robots: "index, follow",
  };
}

async function resolveCollection(slug: string, origin: string): Promise<ShareCard | null> {
  const [p] = await db
    .select()
    .from(creatorProfilesTable)
    .where(eq(creatorProfilesTable.slug, slug.toLowerCase()))
    .limit(1);
  /* Mirrors GET /collections/:slug: no public profile, or a private
     collection, resolves to no card (generic 404) — nothing leaks. */
  if (!p || !p.isPublic || p.collectionVisibility === "private") return null;
  const image = absoluteMediaUrl(p.avatarUrl, origin) ?? fallbackImage(origin);
  return {
    title: `${p.displayName}'s collection — Bow Down Visuals`,
    description: truncate(`What ${p.displayName} has collected on Bow Down Visuals.`, 200),
    image,
    imageAlt: `${p.displayName} — collection`,
    url: `${origin}/collection/${p.slug}`,
    ogType: "profile",
    twitterCard: "summary_large_image",
    robots: "index, follow",
  };
}

async function resolveSplits(slug: string, origin: string): Promise<ShareCard | null> {
  /* Split-share slugs are 10-hex tokens (see GET /distribution/splits/:slug);
     anything else is not a splits link. Title-level card only — payee
     names/shares never go in a share card — and noindex like review links. */
  if (!/^[a-f0-9]{10}$/.test(slug)) return null;
  const [rel] = (await db.execute(sql`
    SELECT title, artist_name FROM distribution_releases
    WHERE split_share_slug = ${slug} LIMIT 1
  `)).rows as Array<{ title: string; artist_name: string }>;
  if (!rel) return null;
  return {
    title: `${rel.title} — splits agreement`,
    description: truncate(`The royalty splits agreement for "${rel.title}" by ${rel.artist_name} on Bow Down Visuals.`, 200),
    image: fallbackImage(origin),
    imageAlt: `${rel.title} — splits agreement`,
    url: `${origin}/splits/${slug}`,
    ogType: "website",
    twitterCard: "summary_large_image",
    robots: "noindex, nofollow",
  };
}

async function resolveUnlock(slug: string, origin: string): Promise<ShareCard | null> {
  const [gate] = await db
    .select()
    .from(socialUnlockGatesTable)
    .where(and(eq(socialUnlockGatesTable.slug, slug), eq(socialUnlockGatesTable.active, true)))
    .limit(1);
  if (!gate) return null;
  /* The gate's content_url is the prize behind the gate — it is NEVER
     put in a card, a description, or JSON-LD. Title only. */
  return {
    title: `${gate.title} — unlock on Bow Down Visuals`,
    description: truncate(`Unlock "${gate.title}" on Bow Down Visuals.`, 200),
    image: fallbackImage(origin),
    imageAlt: `${gate.title} — unlock`,
    url: `${origin}/unlock/${gate.slug}`,
    ogType: "website",
    twitterCard: "summary_large_image",
    robots: "index, follow",
  };
}

async function resolveChallengeWinners(slug: string, origin: string): Promise<ShareCard | null> {
  const [ch] = await db.select().from(challengesTable).where(eq(challengesTable.slug, slug)).limit(1);
  if (!ch) return null;
  const image = absoluteMediaUrl(ch.coverUrl, origin) ?? fallbackImage(origin);
  return {
    title: `${ch.title} — winners on Bow Down Visuals`,
    description: truncate(`See who won "${ch.title}" on Bow Down Visuals.`, 200),
    image,
    imageAlt: `${ch.title} — winners`,
    url: `${origin}/challenge/${ch.slug}/winners`,
    ogType: "website",
    twitterCard: "summary_large_image",
    robots: "index, follow",
  };
}

/* ── Static curated cards (no DB) ────────────────────────────────────────── */

async function resolveNfcCard(slug: string, origin: string): Promise<ShareCard | null> {
  const [card] = await db
    .select()
    .from(nfcProfilesTable)
    .where(and(eq(nfcProfilesTable.slug, slug), eq(nfcProfilesTable.isActive, true)))
    .limit(1);
  if (!card) return null;
  const image = absoluteMediaUrl(card.avatarUrl, origin) ?? fallbackImage(origin);
  const name = card.displayName || "Creator";
  return {
    title: card.title ? `${name} — ${card.title}` : `${name} — digital card`,
    description: truncate(card.bio || `${name}'s NFC digital card on Bow Down Visuals — tap in.`, 200),
    image,
    imageAlt: `${name} — digital card`,
    url: `${origin}/c/${card.slug}`,
    ogType: "profile",
    twitterCard: "summary_large_image",
    robots: "index, follow",
    jsonLd: {
      "@context": "https://schema.org",
      "@type": "ProfilePage",
      name,
      url: `${origin}/c/${card.slug}`,
      ...(card.bio ? { description: truncate(card.bio, 200) } : {}),
    },
  };
}

async function resolvePressKit(handle: string, origin: string): Promise<ShareCard | null> {
  const [kit] = await db
    .select()
    .from(pressKitsTable)
    .where(and(eq(pressKitsTable.handle, handle.toLowerCase()), eq(pressKitsTable.is_public, true)))
    .limit(1);
  if (!kit) return null;
  const photos = Array.isArray(kit.photo_urls) ? kit.photo_urls.filter((u): u is string => typeof u === "string") : [];
  const image = absoluteMediaUrl(photos[0], origin) ?? fallbackImage(origin);
  return {
    title: `${kit.artist_name} — press kit`,
    description: truncate(kit.tagline || kit.bio || `${kit.artist_name}'s press kit on Bow Down Visuals.`, 200),
    image,
    imageAlt: `${kit.artist_name} — press kit`,
    url: `${origin}/press/${kit.handle}`,
    ogType: "profile",
    twitterCard: "summary_large_image",
    robots: "index, follow",
    jsonLd: {
      "@context": "https://schema.org",
      "@type": "ProfilePage",
      name: kit.artist_name,
      url: `${origin}/press/${kit.handle}`,
      ...(kit.bio ? { description: truncate(kit.bio, 200) } : {}),
    },
  };
}

/* ── Stack 1000 C01/C05/C06 — listing cards built from real rows ─────────
   The static kinds below used to share one generic card each. The scene
   card now names its city, and the beats/storefronts cards now carry
   the listing's own JSON-LD — all from the same public rows the pages
   themselves render (declared-city creators, the beats table, the
   shops table). Every resolver degrades to the static card on any DB
   failure, so a database hiccup never turns a share into a 500 or a
   generic homepage card. */

export function buildSceneCard(cityName: string | null, slug: string, origin: string): ShareCard {
  const base = genericCard({ kind: "scene", param: slug }, origin);
  if (!cityName) return base;
  return {
    ...base,
    title: `${cityName} — Local Scenes | Bow Down Visuals`,
    description: `The ${cityName} scene on Bow Down Visuals: the creators who declared ${cityName} home, its real upcoming shows, and the city's own chart.`,
  };
}

/** One city's display name from the declared-city rows — the form the
    most creators actually wrote, the same rule routes/scenes.ts uses
    for the page itself. Null when no public creator declared the city
    (no scene), so the caller can answer the honest 404. */
async function resolveScene(slug: string, origin: string): Promise<ShareCard | null> {
  try {
    const key = slugToCityKey(slug);
    if (!key) return staticCard({ kind: "scene", param: slug }, origin);
    const rows = await db.execute(sql`
      SELECT declared_city FROM creator_profiles
      WHERE is_public
        AND declared_city IS NOT NULL
        AND TRIM(declared_city) <> ''`);
    const forms = new Map<string, number>();
    for (const row of rows.rows as Array<{ declared_city: string | null }>) {
      if (cityKey(row.declared_city) !== key) continue;
      const name = cityNamePart(row.declared_city);
      if (name) forms.set(name, (forms.get(name) ?? 0) + 1);
    }
    let displayName: string | null = null;
    let best = -1;
    for (const [form, n] of forms) {
      if (n > best) { best = n; displayName = form; }
    }
    if (!displayName) return null;
    return buildSceneCard(displayName, slug, origin);
  } catch {
    return staticCard({ kind: "scene", param: slug }, origin);
  }
}

export interface BeatCardSource {
  title: string;
  description: string | null;
  basicPriceCents: number;
}

/** Pure card builder for the beats listing: the static card's own
    title/description plus an ItemList of Product — each beat with its
    from-price (basic tier) Offer, the shape resolveProduct uses for a
    single product. At most the 10 newest beats ride the block;
    numberOfItems is the honest count the resolver saw. */
export function buildBeatsCard(beats: BeatCardSource[], origin: string): ShareCard {
  const base =
    staticCard({ kind: "beats", param: "" }, origin) ??
    genericCard({ kind: "beats", param: "" }, origin);
  const items = beats.slice(0, 10);
  return {
    ...base,
    jsonLd: {
      "@context": "https://schema.org",
      "@type": "ItemList",
      name: "Beat Marketplace",
      url: `${origin}/beats`,
      numberOfItems: beats.length,
      itemListElement: items.map((b, i) => ({
        "@type": "ListItem",
        position: i + 1,
        item: {
          "@type": "Product",
          name: b.title,
          ...(b.description ? { description: truncate(b.description, 200) } : {}),
          offers: {
            "@type": "Offer",
            price: (b.basicPriceCents / 100).toFixed(2),
            priceCurrency: "USD",
            availability: "https://schema.org/InStock",
          },
        },
      })),
    },
  };
}

async function resolveBeats(origin: string): Promise<ShareCard | null> {
  try {
    const rows = await db
      .select({
        title: beatsTable.title,
        description: beatsTable.description,
        basicPriceCents: beatsTable.basic_price_cents,
      })
      .from(beatsTable)
      .orderBy(desc(beatsTable.created_at))
      .limit(10);
    if (rows.length === 0) return staticCard({ kind: "beats", param: "" }, origin);
    return buildBeatsCard(rows, origin);
  } catch {
    return staticCard({ kind: "beats", param: "" }, origin);
  }
}

export interface ShopCardSource {
  name: string;
  handle: string;
  tagline: string | null;
  description: string | null;
}

/** Pure card builder for the storefront directory: the static card's
    own title/description plus a CollectionPage whose ItemList names
    the shops — the same shape seo-shell's collectionJsonLd builds for
    the SPA. At most the 20 newest shops ride the block. */
export function buildStorefrontsCard(shops: ShopCardSource[], origin: string): ShareCard {
  const base =
    staticCard({ kind: "storefronts", param: "" }, origin) ??
    genericCard({ kind: "storefronts", param: "" }, origin);
  return {
    ...base,
    jsonLd: {
      "@context": "https://schema.org",
      "@type": "CollectionPage",
      name: "Creator Storefronts",
      description: base.description,
      url: `${origin}/storefronts`,
      mainEntity: {
        "@type": "ItemList",
        numberOfItems: shops.length,
        itemListElement: shops.slice(0, 20).map((s, i) => ({
          "@type": "ListItem",
          position: i + 1,
          name: s.name,
          url: `${origin}/shop/${s.handle}`,
          ...(s.tagline || s.description
            ? { description: truncate(s.tagline ?? s.description ?? "", 200) }
            : {}),
        })),
      },
    },
  };
}

async function resolveStorefronts(origin: string): Promise<ShareCard | null> {
  try {
    const rows = await db
      .select({
        name: shopsTable.name,
        handle: shopsTable.handle,
        tagline: shopsTable.tagline,
        description: shopsTable.description,
      })
      .from(shopsTable)
      .orderBy(desc(shopsTable.created_at))
      .limit(20);
    if (rows.length === 0) return staticCard({ kind: "storefronts", param: "" }, origin);
    return buildStorefrontsCard(rows, origin);
  } catch {
    return staticCard({ kind: "storefronts", param: "" }, origin);
  }
}

function staticCard(match: ShareMatch, origin: string): ShareCard | null {
  const base = genericCard(match, origin);
  const overrides: Partial<Record<ShareKind, { title: string; description: string; image?: string; jsonLd?: Record<string, unknown> }>> = {
    templates: {
      title: "Creator Templates — Bow Down Visuals",
      description: "Free, remixable creator templates: thumbnails, hooks, captions, and video templates. Pick one, make it yours — Bow Down Visuals.",
    },
    "templates-thumbnails": {
      title: "30 Thumbnail Templates — Bow Down Visuals",
      description: "30 pro thumbnail templates built to win the click. Remix any of them in one tap on Bow Down Visuals.",
    },
    "templates-hooks": {
      title: "30 Hook Templates — Bow Down Visuals",
      description: "30 viral hook templates — openers engineered to stop the scroll. Remix yours on Bow Down Visuals.",
    },
    "templates-captions": {
      title: "30 Caption Packs — Bow Down Visuals",
      description: "30 caption packs engineered to convert views into follows and sales. Remix yours on Bow Down Visuals.",
    },
    "templates-videos": {
      title: "Video Templates — Bow Down Visuals",
      description: "Pro video templates — motion, pacing, and style handled. Remix yours on Bow Down Visuals.",
    },
    hashtag: {
      title: `#${match.param} — explore on Bow Down Visuals`,
      description: `Videos, sounds, and creators tagged #${match.param} on Bow Down Visuals.`,
    },
    genre: {
      title: `${match.param} — explore on Bow Down Visuals`,
      description: `Tracks, videos, and creators in ${match.param} on Bow Down Visuals.`,
    },
    vertical: {
      title: `${match.param} creators — Bow Down Visuals`,
      description: `Discover ${match.param} creators on Bow Down Visuals — watch, listen, and follow.`,
    },
    presave: {
      title: "Presave this release — Bow Down Visuals",
      description: "Presave on Bow Down Visuals and be first in line when it drops.",
    },
    tips: {
      title: `Tip @${match.param} — Bow Down Visuals`,
      description: `Support @${match.param} directly with a tip on Bow Down Visuals.`,
    },
    join: {
      title: `Join @${match.param} — Bow Down Visuals`,
      description: `Join @${match.param}'s list on Bow Down Visuals — drops, presaves, and exclusives.`,
    },
    /* Stack1000 P4: copy is each page's own words (its usePageTitle /
       hero copy), not a new invention. */
    shorts: {
      title: "Shorts — Bow Down Visuals",
      description: "Watch creator shorts on Bow Down Visuals.",
    },
    charts: {
      title: "Charts — Bow Down Visuals",
      description: "The hottest tracks, videos, and creators on Bow Down Visuals right now.",
    },
    storefronts: {
      title: "Creator Storefronts — Bow Down Visuals",
      description: "Every creator gets their own shop on Bow Down Visuals — merch, music, and digital drops, all in one gold-standard storefront.",
    },
    /* Stack-300 SEO #83: the public surfaces that had no card at all.
       Copy is each page's own words (its usePageTitle call), per the
       P4 convention above. /world additionally carries the flagship
       lockup card (/opengraph.jpg — the real logo lockup at 1200×630)
       instead of the generic fallback: it is one of the two
       always-public surfaces, and its share image now actually
       differs per page instead of reusing the fallback everywhere. */
    world: {
      title: "The World — The King's Plaza | Bow Down Visuals",
      description: "Step into the King's Plaza, the palace's front square. Six districts stand open around it: Stage Grounds, Listening Gardens, Creation Row, The Ateliers, The Boardwalk and Creator Heights. Inside, palace desks mirror the site's Create, Brand, Promote and Money features.",
      image: `${origin}/opengraph.jpg`,
    },
    beats: {
      title: "Beat Marketplace | Bow Down Visuals",
      description: "Buy and sell beats: producers list instrumentals, and artists preview and license them by tier.",
    },
    scenes: {
      title: "Local Scenes | Bow Down Visuals",
      description: "Every city with a real scene — the creators who declared it, their real shows, and the city's own chart.",
    },
    scene: {
      title: "Local Scenes | Bow Down Visuals",
      description: "One city's scene page: the creators who declared the city, its real upcoming shows, and the city's own chart.",
    },
    /* Stack 1000 C02 + C07: the free-tools card in the page's own
       words (free-tools.tsx, en.json verbatim). The JSON-LD carries
       BOTH blocks crawlers need and can never get from the SPA —
       the SoftwareApplication (mirroring seo-shell's toolJsonLd,
       offers copy verbatim) and the BreadcrumbList for the trail the
       page renders — as a @graph, the only shape that holds two
       top-level types in one card. */
    "free-tools": {
      title: "Free Hook & Title Check — Score Your Video Opening Instantly | Bow Down Visuals",
      description: "Score your video's opening hook or title free — 3 instant checks a day, no account needed. See what's leaking views, then sign up for the full AI analysis and rewrites.",
      jsonLd: {
        "@context": "https://schema.org",
        "@graph": [
          {
            "@type": "SoftwareApplication",
            name: "Free Hook & Title Check — Score Your Video Opening Instantly",
            description: "Score your video's opening hook or title free — 3 instant checks a day, no account needed. See what's leaking views, then sign up for the full AI analysis and rewrites.",
            url: `${origin}/free-tools`,
            applicationCategory: "MultimediaApplication",
            operatingSystem: "Web browser",
            offers: {
              "@type": "Offer",
              price: "0",
              priceCurrency: "USD",
              description:
                "Free to browse; Visual Bucs apply when generating. New accounts start with free trial Visual Bucs.",
            },
          },
          {
            "@type": "BreadcrumbList",
            itemListElement: [
              { "@type": "ListItem", position: 1, name: "Home", item: `${origin}/` },
              { "@type": "ListItem", position: 2, name: "AI Tools", item: `${origin}/tools` },
              { "@type": "ListItem", position: 3, name: "Free Hook & Title Check", item: `${origin}/free-tools` },
            ],
          },
        ],
      },
    },
    /* Stack 1000 Round 2 C01–C04: the legal-page cards in each page's
       own words (its usePageTitle call, en.json verbatim). */
    terms: {
      title: "Terms of Service | Bow Down Visuals",
      description: "The terms governing your use of Bow Down Visuals.",
    },
    privacy: {
      title: "Privacy Policy | Bow Down Visuals",
      description: "How Bow Down Visuals handles your data.",
    },
    "refund-policy": {
      title: "Refund Policy | Bow Down Visuals",
      description: "Our refund policy for Visual Bucs and purchases.",
    },
    moderation: {
      title: "Moderation and Takedown Rules | Bow Down Visuals",
      description: "What is not allowed on Bow Down Visuals, how reporting and review work, the repeat-offender ladder, copyright takedowns, and appeals.",
    },
    shoutouts: {
      title: "Shoutouts | Bow Down Visuals",
      description: "Sell personalized video shoutouts to fans — set your price and manage requests in one place.",
    },
    memberships: {
      title: "Memberships | Bow Down Visuals",
      description: "Launch your fan club with paid membership tiers, member perks, and tracking.",
    },
    contests: {
      title: "Contests | Bow Down Visuals",
      description: "Run fan contests and giveaways with entry tracking and a provably fair winner draw.",
    },
    winners: {
      title: "Winners' Circle — Hall of Fame | Bow Down Visuals",
      description: "The Winners' Circle: meet the creators taking home Bow Down Visuals challenge crowns, and see the winning work that earned them.",
    },
    app: {
      title: "Get the App — Bow Down Visuals | Bow Down Visuals",
      description: "Get the Bow Down Visuals app — download the Android APK or the Chrome extension, or install the web app on iPhone, iPad, Windows and Mac.",
    },
  };
  const o = overrides[match.kind];
  if (!o) return null;
  return { ...base, title: o.title, description: o.description, ...(o.image ? { image: o.image } : {}), ...(o.jsonLd ? { jsonLd: o.jsonLd } : {}) };
}

/** Resolve a shareable route to its rich card. Returns null when the entity
    doesn't exist or isn't public — the caller then serves the branded
    generic card with a 404 status. */
export async function resolveShareCard(
  match: ShareMatch,
  origin: string,
): Promise<ShareCard | null> {
  switch (match.kind) {
    case "track": return resolveTrack(match.param, origin);
    case "video": return resolveVideo(match.param, origin);
    case "playlist": return resolvePlaylist(match.param, origin);
    case "post": return resolvePost(match.param, origin);
    case "event": return resolveEvent(match.param, origin);
    case "shorts": return resolveShorts(match, origin);
    case "beats": return resolveBeats(origin);
    case "storefronts": return resolveStorefronts(origin);
    case "scene": return resolveScene(match.param, origin);
    case "group": return resolveGroup(match.param, origin);
    case "artist": return resolveArtist(match.param, origin);
    case "showcase": return resolveShowcase(match.param, origin);
    case "challenge": return resolveChallenge(match.param, origin);
    case "album": return resolveAlbum(match.param, origin);
    case "bio": return resolveBio(match.param, origin);
    case "plan": return resolvePlan(match.param, origin);
    case "review": return resolveReview(match.param, origin);
    case "sound": return resolveSound(match.param, origin);
    case "shop": return resolveShop(match.param, origin);
    case "card": return resolveNfcCard(match.param, origin);
    case "press": return resolvePressKit(match.param.toLowerCase(), origin);
    case "premiere": return resolvePremiere(match.param, origin);
    case "live": return resolveLive(match.param, origin);
    case "product": return resolveProduct(match.param, origin);
    case "photo-preset": return resolvePhotoPreset(match.param, origin);
    case "collection": return resolveCollection(match.param, origin);
    case "splits": return resolveSplits(match.param, origin);
    case "unlock": return resolveUnlock(match.param, origin);
    case "challenge-winners": return resolveChallengeWinners(match.param, origin);
    default: return staticCard(match, origin);
  }
}

/* ── HTML document ───────────────────────────────────────────────────────── */

function metaTag(property: string, content: string): string {
  return `<meta property="${property}" content="${escapeHtml(content)}" />`;
}

function metaName(name: string, content: string): string {
  return `<meta name="${name}" content="${escapeHtml(content)}" />`;
}

/** Minimal self-contained preview document for scrapers. Includes a
    meta-refresh + visible link so any human whose UA matched the bot list
    lands in the real SPA instantly. */
/** The only share images whose pixel size this server actually knows:
    both brand cards are 1200×630 (pinned by the frontend invariant
    test). Entity artwork is user media of arbitrary size — declaring
    1200×630 for it was false metadata (W3 lane 16, D-4), so width /
    height are emitted only for the known cards and omitted otherwise
    (scrapers measure the real image themselves). */
function knownImageDims(image: string): { width: string; height: string } | null {
  if (image.endsWith(FALLBACK_IMAGE) || image.endsWith("/opengraph.jpg")) {
    return { width: "1200", height: "630" };
  }
  return null;
}

export function buildOgHtml(card: ShareCard): string {
  const dims = knownImageDims(card.image);
  const tags: string[] = [
    `<title>${escapeHtml(card.title)}</title>`,
    metaName("description", card.description),
    metaName("robots", card.robots),
    `<link rel="canonical" href="${escapeHtml(card.canonicalUrl ?? card.url)}" />`,
    metaTag("og:site_name", SITE_NAME),
    metaTag("og:type", card.ogType),
    metaTag("og:title", card.title),
    metaTag("og:description", card.description),
    metaTag("og:url", card.url),
    metaTag("og:image", card.image),
    ...(dims
      ? [metaTag("og:image:width", dims.width), metaTag("og:image:height", dims.height)]
      : []),
    metaTag("og:image:alt", card.imageAlt),
    `<meta name="twitter:card" content="${card.twitterCard}" />`,
    metaName("twitter:title", card.title),
    metaName("twitter:description", card.description),
    metaName("twitter:image", card.image),
    metaName("twitter:image:alt", card.imageAlt),
  ];
  if (card.videoUrl) {
    tags.push(
      metaTag("og:video", card.videoUrl),
      metaTag("og:video:secure_url", card.videoUrl),
      metaTag("og:video:type", card.videoType ?? "video/mp4"),
      metaTag("og:video:width", "1280"),
      metaTag("og:video:height", "720"),
    );
  }
  if (card.jsonLd) {
    // JSON-LD is machine-generated from DB rows; escape the closing script
    // sequence so a hostile title/description can't break out of the block.
    const json = JSON.stringify(card.jsonLd).replace(/<\//g, "<\\/");
    tags.push(`<script type="application/ld+json">${json}</script>`);
  }
  tags.push(`<meta http-equiv="refresh" content="0;url=${escapeHtml(card.url)}" />`);

  return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width, initial-scale=1" />
${tags.join("\n")}
<style>
  body{background:#0a0a0a;color:#e8d9a8;font-family:Georgia,serif;display:flex;align-items:center;justify-content:center;min-height:100vh;margin:0;text-align:center;padding:2rem}
  a{color:#d4af37}
  .crown{font-size:3rem}
</style>
</head>
<body>
<main>
<div class="crown">👑</div>
<h1>${escapeHtml(card.title)}</h1>
<p>${escapeHtml(card.description)}</p>
<p><a href="${escapeHtml(card.url)}">Open on ${escapeHtml(SITE_NAME)} →</a></p>
</main>
</body>
</html>`;
}

/* ── Middleware ──────────────────────────────────────────────────────────── */

/**
 * Bot-aware link-preview middleware. Mount BEFORE the SPA static fallback.
 * Only handles GET requests with a scraper User-Agent on shareable routes;
 * everything else passes through untouched (humans always get index.html).
 */
export function ogPreviewMiddleware() {
  return async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      if (req.method !== "GET") {
        next();
        return;
      }
      if (!isSocialBot(req.get("user-agent"))) {
        next();
        return;
      }
      const match = matchShareableRoute(req.path);
      if (!match) {
        next();
        return;
      }
      /* Shorts share links are /shorts?start=<videoId> — the item id rides
         the query string, so lift it into the match param for that kind
         (Stack1000 P4). Every other kind resolves from the path alone. */
      const effectiveMatch: ShareMatch =
        match.kind === "shorts" && typeof req.query["start"] === "string"
          ? { ...match, param: req.query["start"] as string }
          : match;
      const origin = siteOrigin();
      let card: ShareCard | null = null;
      try {
        card = await resolveShareCard(effectiveMatch, origin);
      } catch (err) {
        // Resolver failure degrades to the branded fallback card — a bot
        // must never get a 500 or the generic homepage card.
        logger.warn({ err, kind: effectiveMatch.kind, param: effectiveMatch.param }, "og-preview resolve failed; serving fallback card");
      }
      const found = card !== null;
      const finalCard = card ?? genericCard(effectiveMatch, origin);
      res.status(found ? 200 : 404);
      res.set("Content-Type", "text/html; charset=utf-8");
      res.set("Cache-Control", "public, max-age=600");
      res.set("Vary", "User-Agent");
      res.send(buildOgHtml(finalCard));
    } catch (err) {
      next(err);
    }
  };
}
