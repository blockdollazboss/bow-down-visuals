import { useTranslation } from "react-i18next";

/* ─── Pre-order badge + honest money note (Stack 20 item 1) ───────────
   The buyer-facing pre-order state, shared by the shop product cards /
   detail view and the storefront product page. It renders ONLY while
   the release instant is still ahead — a released pre-order is just a
   normal product again. The badge never renders alone: the release
   date and the charge-at-order fact (digital pre-orders charge at
   order, Oct 27 2026 ruling) ride with it, BEFORE the buy button, so
   nobody pays without seeing both facts first. */

export { isUnreleasedPreorder } from "@/lib/preorder-state";
import { isUnreleasedPreorder } from "@/lib/preorder-state";

export default function PreorderBadge({
  isPreorder,
  releaseAt,
  withNote = false,
  requiresProof = false,
}: {
  isPreorder: boolean | null | undefined;
  releaseAt: string | null | undefined;
  /** The full pre-pay note (badge + arrives + charged-at-order). The
   *  compact form (cards) is badge + arrives only; the detail/buy
   *  surfaces pass withNote so the money fact precedes the buy button. */
  withNote?: boolean;
  /** Made-to-order / physical (0348): the money fact flips — reserve
   *  with NO charge, pay at design-proof approval. A proof product
   *  never renders the charged-at-order note. */
  requiresProof?: boolean | null;
}) {
  const { t, i18n } = useTranslation();
  if (!isUnreleasedPreorder(isPreorder, releaseAt)) return null;
  const dateLabel = new Date(releaseAt!).toLocaleDateString(i18n.language, {
    year: "numeric",
    month: "long",
    day: "numeric",
  });
  return (
    <div data-testid="preorder-badge">
      <span className="inline-flex items-center gap-1 rounded-full bg-amber-400/15 px-2.5 py-1 text-[11px] font-bold text-amber-300">
        {requiresProof ? t("shop.madeToOrderBadge") : t("shop.preorderBadge")}
      </span>
      <p className="mt-1.5 text-xs text-white/55">
        {t("shop.preorderArrives", { date: dateLabel })}
      </p>
      {withNote && (
        <p className="mt-1 text-xs font-semibold text-amber-200/90">
          {requiresProof ? t("shop.preorderProofNote") : t("shop.preorderChargedNote")}
        </p>
      )}
    </div>
  );
}
