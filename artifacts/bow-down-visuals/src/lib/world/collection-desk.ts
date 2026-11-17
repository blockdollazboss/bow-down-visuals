/**
 * collection-desk — the seam behind the My Studio board's
 * native Fan Collection desk (stack-50 census item 7: your
 * own collection and its visibility switch were 2D-only).
 *
 * Source of truth: artifacts/api-server/src/routes/
 * profile-website.ts (the collections family), rendered on
 * the website by pages/fan-collection.tsx through the
 * lib/profile-website.ts helpers. The desk rides the SAME
 * owner rails through the SAME helpers — no second client:
 *   GET /api/collections/me              (auth) the owner's
 *                                        own copy, visible
 *                                        even when private
 *   PUT /api/collections/me/visibility   (auth) { visibility }
 *                                        → { visibility }
 * Both are FREE — no /api/collections row exists in
 * lib/credit-costs.ts, so the desk confirms no spend,
 * exactly like its 2D twin.
 *
 * The owner read never carries the public page's "private"
 * view: /me is the owner's own shelf, so the desk's only
 * content states are items / honestly-empty. The visibility
 * itself renders as the switch's state — public or private,
 * in words, with the flip riding the twin's own saver and
 * the SAVED value (never the optimistic guess) landing back
 * on the desk.
 *
 * The share door (stack-20 item 15, the 2D parity gap the
 * stack-50 lane named): the page's owner copies the public
 * address of their shelf — collectionSharePath(slug) under
 * the site origin — from the page itself. The desk carries
 * the SAME action natively (World interaction law: no page
 * bounce to copy a link), building the address through the
 * page's own helper so the two surfaces can never hand out
 * different links. Copying is free, like every rail here.
 */
import { collectionSharePath, type FanCollection } from "@/lib/profile-website";

export const COLLECTION_ME_PATH = "/api/collections/me";
export const COLLECTION_VISIBILITY_PATH = "/api/collections/me/visibility";

export type CollectionVisibility = FanCollection["visibility"];

/** The switch's other side — the only two states the rail
 *  accepts, so the flip is total by construction. */
export function nextCollectionVisibility(v: CollectionVisibility): CollectionVisibility {
  return v === "public" ? "private" : "public";
}

/** The full address the desk's copy action puts on the
 *  clipboard: the page's own share path under the caller's
 *  origin — byte-identical to what the 2D page copies. */
export function collectionDeskShareUrl(origin: string, slug: string): string {
  return `${origin}${collectionSharePath(slug)}`;
}

export type CollectionDeskView = "items" | "empty";

/** The desk's render decision once the owner's copy is in:
 *  a shelf with purchases, or the honest empty shelf. (The
 *  public page's private/not-found states belong to the
 *  public read; the owner's own read has neither.) */
export function collectionDeskView(collection: FanCollection): CollectionDeskView {
  return collection.items.length > 0 ? "items" : "empty";
}
