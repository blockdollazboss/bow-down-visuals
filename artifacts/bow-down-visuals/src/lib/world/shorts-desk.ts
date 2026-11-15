/**
 * shorts-desk.ts — the pure seam for the in-World Shorts desk
 * (stack50 world parity, census item 1).
 *
 * The website's /shorts page is a full short-video surface: the
 * For You feed (watch, like, comment, follow, share), duet/stitch
 * doors into the editor, the sound door, the tip + priced-download
 * money rail, and Duet the King. The World had none of it — only a
 * six-title trending list inside the Explore desk. This desk is
 * the native surface, and it rides the EXACT rails the page rides:
 *
 *   GET    /api/shorts/feed                 the feed (keyset cursor)
 *   GET    /api/shorts/:id                  one short, fully linked
 *   GET    /api/shorts/king-duet            the King's rail (lib/king-duet)
 *   POST   /api/media/video/:id/play        the view count
 *   POST   /api/media/video/:id/like        like   (DELETE …/unlike)
 *   GET    /api/media/video/:id/comments    comments (POST to add)
 *   POST   /api/creator-profiles/:id/follow follow (DELETE …/unfollow)
 *   PATCH  /api/videos/:id/duet-settings    the owner's duet switch
 *   GET    /api/videos/:id/duets|stitches   the children linkage
 *   GET    /api/store/item/video/:id        the download's store card
 *   POST   /api/store/checkout              the download checkout
 *
 * No rail here charges Visual Bucs — the feed's actions are free,
 * featuring is free (lib/king-duet), and the two dollar doors ride
 * the same embedded-checkout rails their 2D twins ride (the tip
 * jar through PortraitTip, the download through /api/store). So
 * there is no CreditConfirm to mirror on this desk; nothing is
 * priced in credit-costs.ts for any of these paths, and no price
 * changes ride along.
 *
 * Guest law (the palace's standing rule): guests may WATCH — the
 * feed, the King's rail, the comments as a reader — and every
 * member action (like, comment, follow, duet, stitch, sound, buy,
 * the duet switch, the King's pick) is members' business. A guest
 * who reaches for one gets the sign-in ask in plain words, never
 * a dead button and never a silent no-op.
 */
import type { ShortItem } from "@/pages/shorts";

/* ─── Rail paths — the page's own strings ─────────────────────── */

export const SHORTS_FEED_PATH = "/api/shorts/feed";

export function shortsFeedPath(cursor: string | null): string {
  return cursor ? `${SHORTS_FEED_PATH}?cursor=${encodeURIComponent(cursor)}` : SHORTS_FEED_PATH;
}

export function shortPath(id: string): string {
  return `/api/shorts/${encodeURIComponent(id)}`;
}

export function shortPlayPath(id: string): string {
  return `/api/media/video/${encodeURIComponent(id)}/play`;
}

export function shortLikePath(id: string, like: boolean): string {
  return `/api/media/video/${encodeURIComponent(id)}/${like ? "like" : "unlike"}`;
}

export function shortCommentsPath(id: string): string {
  return `/api/media/video/${encodeURIComponent(id)}/comments`;
}

export function creatorFollowPath(profileId: string, follow: boolean): string {
  return `/api/creator-profiles/${encodeURIComponent(profileId)}/${follow ? "follow" : "unfollow"}`;
}

export function duetSettingsPath(id: string): string {
  return `/api/videos/${encodeURIComponent(id)}/duet-settings`;
}

export function shortChildrenPath(id: string, kind: "duet" | "stitch"): string {
  /* The server's route names are duets / stitches — spelled out
     here, never pluralized by suffix: the 2D page's `${kind}s`
     construction built "/stitchs", a route that does not exist,
     so its stitch linkage could only ever read empty. */
  return `/api/videos/${encodeURIComponent(id)}/${kind === "duet" ? "duets" : "stitches"}`;
}

export const MY_PROFILE_PATH = "/api/creator-profiles/me";
export const REFERRAL_CODE_PATH = "/api/referrals/me";

export function storeItemPath(kind: string, id: string): string {
  return `/api/store/item/${encodeURIComponent(kind)}/${encodeURIComponent(id)}`;
}

export const STORE_CHECKOUT_PATH = "/api/store/checkout";

/* ─── The guest gate ──────────────────────────────────────────── */

/** A member action may fire only for a signed-in walker. Guests
 *  watch; the desk answers their reach with the sign-in ask. */
export function memberActionAllowed(isGuest: boolean): boolean {
  return !isGuest;
}

/* ─── Feed shaping ────────────────────────────────────────────── */

/** Append a freshly loaded page of the feed: order kept, an id
 *  already on the rail never lands twice (the ranking can shift
 *  under the cursor while the walker reads). */
export function mergeFeedItems(
  prev: readonly ShortItem[],
  incoming: readonly ShortItem[],
): ShortItem[] {
  const ids = new Set(prev.map((i) => i.id));
  return [...prev, ...incoming.filter((i) => !ids.has(i.id))];
}

/** Bring a short the walker jumped to (a duet parent, a child, a
 *  King clip) onto the rail: an id already present keeps its seat;
 *  a new one takes the front so it can play at once. Returns the
 *  rail and the index to select. */
export function seedShortIntoFeed(
  prev: readonly ShortItem[],
  item: ShortItem,
): { items: ShortItem[]; index: number } {
  const at = prev.findIndex((i) => i.id === item.id);
  if (at >= 0) return { items: [...prev], index: at };
  return { items: [item, ...prev], index: 0 };
}

export function clampFeedIndex(index: number, length: number): number {
  if (length <= 0) return 0;
  return Math.min(Math.max(index, 0), length - 1);
}

/** A view counts once per short per desk visit — the same
 *  seen-set rule the page keeps. */
export function shouldCountView(seen: ReadonlySet<string>, id: string): boolean {
  return !seen.has(id);
}

/** The page's count format, verbatim: 999 → "999", 1.2K, 3.4M. */
export function fmtShortCount(n: number): string {
  if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(1)}M`;
  if (n >= 1_000) return `${(n / 1_000).toFixed(1)}K`;
  return String(n);
}

/* ─── Small payload parsers (the normalizer pattern: a partial
 *      payload coerces to the honest shape, never undefined) ──── */

function isRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === "object" && v !== null && !Array.isArray(v);
}
function str(v: unknown): string | null {
  return typeof v === "string" ? v : null;
}
function num(v: unknown): number {
  return typeof v === "number" && Number.isFinite(v) ? v : 0;
}

/** GET /api/creator-profiles/me as the desk reads it: my profile
 *  id (whose shorts carry the duet switch) and whether the
 *  profile is the house's (whose hands hold the King's pick). */
export function parseMyProfile(payload: unknown): { id: string; isOfficial: boolean } | null {
  if (!isRecord(payload)) return null;
  const id = str(payload.id);
  if (!id) return null;
  return { id, isOfficial: payload.is_official === true };
}

/** GET /api/referrals/me: my share code, or "" — share works
 *  without it, the ref just doesn't ride along. */
export function parseRefCode(payload: unknown): string {
  if (!isRecord(payload)) return "";
  return str(payload.code) ?? "";
}

export interface ShortCommentRow {
  id: string;
  body: string;
  created_at: string | null;
  user_id: string | null;
}

/** GET …/comments rows: id + body are the render floor; a row
 *  without either cannot render honestly and drops. */
export function normalizeShortComments(payload: unknown): ShortCommentRow[] {
  if (!isRecord(payload) || !Array.isArray(payload.comments)) return [];
  return payload.comments
    .filter(isRecord)
    .map((c): ShortCommentRow | null => {
      const id = str(c.id);
      const body = str(c.body);
      if (!id || body === null) return null;
      return {
        id,
        body,
        created_at: str(c.created_at) ?? str(c.createdAt),
        user_id: str(c.user_id),
      };
    })
    .filter((x): x is ShortCommentRow => x !== null);
}

export interface ShortChildRow {
  id: string;
  title: string;
  thumbnail_url: string | null;
  king_featured_at: string | null;
  creator_name: string | null;
}

/** GET /api/videos/:id/duets|stitches rows (the children rail the
 *  page's linkage list reads): id + title render; the King's-pick
 *  stamp rides along so a featured child says so here too. */
export function normalizeShortChildren(payload: unknown): ShortChildRow[] {
  if (!isRecord(payload) || !Array.isArray(payload.items)) return [];
  return payload.items
    .filter(isRecord)
    .map((r): ShortChildRow | null => {
      const id = str(r.id);
      if (!id) return null;
      const creator = isRecord(r.creator) ? r.creator : null;
      return {
        id,
        title: str(r.title) ?? "",
        thumbnail_url: str(r.thumbnail_url),
        king_featured_at: str(r.king_featured_at),
        creator_name: creator ? (str(creator.display_name) ?? str(creator.displayName)) : null,
      };
    })
    .filter((x): x is ShortChildRow => x !== null);
}

/* ─── The download's store card ───────────────────────────────── */

export interface ShortStoreItem {
  title: string;
  artistName: string;
  /** The server's own formatted price ("$5.00") — displayed
   *  verbatim; the desk never formats money itself. */
  price: string;
  priceCents: number;
}

/** GET /api/store/item/video/:id as the desk reads it. The
 *  server's price is the price — the feed's download_price_cents
 *  only decides whether the door exists at all. */
export function parseShortStoreItem(payload: unknown): ShortStoreItem | null {
  if (!isRecord(payload) || !isRecord(payload.item)) return null;
  const item = payload.item;
  const price = str(item.price);
  if (!price) return null;
  return {
    title: str(item.title) ?? "",
    artistName: str(item.artistName) ?? "",
    price,
    priceCents: num(item.priceCents),
  };
}

/* ─── Share — the page's own words and link shape ─────────────── */

export function shortShareUrl(origin: string, itemId: string, refCode: string): string {
  return `${origin}/shorts?start=${encodeURIComponent(itemId)}${refCode ? `&ref=${encodeURIComponent(refCode)}` : ""}`;
}

export function shortShareText(title: string, creatorName: string): string {
  return `⚡ ${title} by ${creatorName}\nMade with Bow Down Visuals 🦈`;
}
