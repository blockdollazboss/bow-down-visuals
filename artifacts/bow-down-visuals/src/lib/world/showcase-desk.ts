/**
 * showcase-desk — the seam behind the Community Hall's native
 * Showcase desk (Stack 50 Wave 6, B6-07).
 *
 * The 2D community gallery (/showcase, pages/showcase) had
 * only its PUBLISH half in-World (CreateDesks / StudioBoard
 * POST /api/showcase/publish): a walker could put a creation
 * on the wall but could not browse the gallery, open an item,
 * or like one without ejecting to the website. This seam
 * carries the audience half on the pages' own public rails:
 *
 *   list  GET  /api/showcase[?type=image|video|song]
 *   item  GET  /api/showcase/:slug   (404 = genuinely gone)
 *   like  POST /api/showcase/:slug/like   (free rail)
 *
 * All three are public — no account, no charge, no
 * CreditConfirm (the like pays nothing and charges nothing;
 * it is the gallery's only verb). The parsers are defensive
 * in the house style: a payload that isn't the rail's shape
 * reads as null (the desk's error state), and a row missing
 * its slug, title or media drops rather than rendering a
 * broken card — while a well-formed EMPTY list stays an
 * empty list, never an error.
 */

export const SHOWCASE_PATH = "/api/showcase";

export type ShowcaseMediaType = "image" | "video" | "song";
export type ShowcaseTypeFilter = "" | ShowcaseMediaType;

/* The gallery's filter row, keyed by the rail's type enum —
   the seam's labels stay its en record; the desk renders
   through the catalog (worldShowcaseDesk). */
export const SHOWCASE_TYPE_FILTERS: ReadonlyArray<{ key: ShowcaseTypeFilter; label: string }> = [
  { key: "", label: "All" },
  { key: "image", label: "Thumbnails" },
  { key: "video", label: "Videos" },
  { key: "song", label: "Songs" },
];

export function showcaseListPath(type: ShowcaseTypeFilter): string {
  return type ? `${SHOWCASE_PATH}?type=${encodeURIComponent(type)}` : SHOWCASE_PATH;
}

export function showcaseItemPath(slug: string): string {
  return `${SHOWCASE_PATH}/${encodeURIComponent(slug)}`;
}

export function showcaseLikePath(slug: string): string {
  return `${SHOWCASE_PATH}/${encodeURIComponent(slug)}/like`;
}

export interface ShowcaseRow {
  id: string;
  slug: string;
  title: string;
  description: string;
  mediaType: ShowcaseMediaType;
  mediaUrl: string;
  thumbnailUrl: string | null;
  creatorName: string;
  likes: number;
  views: number;
  createdAt: string;
}

function isObj(v: unknown): v is Record<string, unknown> {
  return typeof v === "object" && v !== null && !Array.isArray(v);
}

function str(v: unknown): string | null {
  return typeof v === "string" && v.length > 0 ? v : null;
}

function num(v: unknown): number {
  return typeof v === "number" && Number.isFinite(v) ? v : 0;
}

const MEDIA_TYPES: readonly string[] = ["image", "video", "song"];

/** Shape one rail row for the desk; null when the row can't
 *  render honestly (no slug to open, no title, no media). */
export function showcaseRowOf(raw: unknown): ShowcaseRow | null {
  if (!isObj(raw)) return null;
  const slug = str(raw.slug);
  const title = str(raw.title);
  const mediaUrl = str(raw.media_url);
  const mediaType = typeof raw.media_type === "string" && MEDIA_TYPES.includes(raw.media_type)
    ? (raw.media_type as ShowcaseMediaType)
    : null;
  if (!slug || !title || !mediaUrl || !mediaType) return null;
  return {
    id: str(raw.id) ?? slug,
    slug,
    title,
    description: typeof raw.description === "string" ? raw.description : "",
    mediaType,
    mediaUrl,
    thumbnailUrl: str(raw.thumbnail_url),
    creatorName: str(raw.creator_name) ?? "",
    likes: num(raw.likes),
    views: num(raw.views),
    createdAt: typeof raw.created_at === "string" ? raw.created_at : "",
  };
}

/** The list rail's payload ({ items: [...] }). Null when the
 *  payload isn't that shape at all — the desk's error state;
 *  a real empty array stays []. */
export function parseShowcaseList(payload: unknown): ShowcaseRow[] | null {
  if (!isObj(payload) || !Array.isArray(payload.items)) return null;
  return payload.items.map(showcaseRowOf).filter((r): r is ShowcaseRow => r !== null);
}

/** The item rail's payload ({ item: {...} }). Null on any
 *  other shape — the desk separates that (error + retry)
 *  from a genuine 404 (not found), exactly like the 2D page. */
export function parseShowcaseItem(payload: unknown): ShowcaseRow | null {
  if (!isObj(payload)) return null;
  return showcaseRowOf(payload.item);
}

/** The like rail's answer ({ likes }) — the server's count
 *  settles the heart; null when it doesn't carry one. */
export function showcaseLikeCountOf(payload: unknown): number | null {
  if (!isObj(payload)) return null;
  return typeof payload.likes === "number" && Number.isFinite(payload.likes) ? payload.likes : null;
}
