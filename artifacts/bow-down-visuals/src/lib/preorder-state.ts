/* ─── Pre-order buyer-facing state (Stack 20 item 1) ──────────────────
   The one gate every pre-order surface consults: a product shows its
   pre-order badge / "arrives <date>" state ONLY while the release
   instant is still ahead — a released pre-order is just a normal
   product again. Kept in a plain .ts lib (not the .tsx badge) so the
   state pins can import it without JSX. */

export function isUnreleasedPreorder(isPreorder: boolean | null | undefined, releaseAt: string | null | undefined): boolean {
  if (!isPreorder || !releaseAt) return false;
  const t = new Date(releaseAt).getTime();
  return Number.isFinite(t) && t > Date.now();
}
