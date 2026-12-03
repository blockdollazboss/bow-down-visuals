import { useEffect, useState } from "react";
import { Download, Loader2, ShoppingBag } from "lucide-react";
import { useTranslation } from "react-i18next";
import { useAuth } from "@/contexts/AuthContext";
import { useIsLightTheme } from "@/hooks/use-is-light-theme";
import { apiErrorMessage } from "@/lib/api-error";
import { MadeToOrderBuyerPanel } from "@/components/MadeToOrderOrders";

/* ─── Purchases — the buyer's downloads home (stack400 lane 2) ─────────
   Every digital product this account bought from a creator shop, with
   its download/access link and order id — served by
   GET /api/shops/my-purchases (one shop_deliveries row per PAID sale
   line, written by the paid flip). Until this tab existed the endpoint
   had NO frontend surface: buyers paid, the delivery row was written,
   and there was nowhere in the site to find it (payments gate, Oct 26
   + Oct 28). Docked in the Library like every buyer surface — never a
   standalone page. */

interface ShopPurchase {
  /* The API's field name (GET /api/shops/my-purchases sends
     saleId: sale_event_id, the name the whole shops module uses).
     This interface once declared the id under a different name, so
     every row keyed by it was undefined. */
  saleId: string;
  orderId: string;
  productId: string | null;
  productName: string | null;
  /* Null when the sale produced no delivery row (the product carried
     nothing deliverable): the API marks those deliveryMissing and the
     row renders as an order record, never a dead Download button. */
  downloadUrl: string | null;
  fileName: string | null;
  deliveredAt: string;
  deliveryMissing?: boolean;
  productType?: string | null;
  /* Product pre-orders (Stack 20 item 1): an awaiting pre-order shows
     "arrives <date>" with a cancel-and-refund door instead of a
     download; at release the delivery row replaces this entry. */
  preorder?: boolean;
  preorderId?: string | null;
  releaseAt?: string | null;
}

export default function PurchasesPanel({ onCountChange }: { onCountChange?: (n: number) => void }) {
  const { t } = useTranslation();
  const isLight = useIsLightTheme();
  const { user, getAccessToken } = useAuth();
  const [purchases, setPurchases] = useState<ShopPurchase[] | null>(null);
  const [cancellingId, setCancellingId] = useState<string | null>(null);
  const [cancelMsg, setCancelMsg] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  /* Cancel an unreleased pre-order: the server refunds in full first,
     then flips the state — a success here means the money went back. */
  async function cancelPreorder(p: ShopPurchase) {
    if (!p.preorderId || cancellingId) return;
    setCancellingId(p.preorderId);
    setCancelMsg(null);
    try {
      const token = await getAccessToken();
      const res = await fetch(`/api/preorders/${p.preorderId}/cancel`, {
        method: "POST",
        headers: token ? { Authorization: `Bearer ${token}` } : {},
      });
      const data = (await res.json().catch(() => ({}))) as { error?: string; message?: string } & Record<string, unknown>;
      if (!res.ok) throw new Error(apiErrorMessage(data, t("library.preorderCancelFailed")));
      setPurchases((ps) => (ps ?? []).filter((x) => x.preorderId !== p.preorderId));
      setCancelMsg(t("library.preorderRefunded"));
    } catch {
      setCancelMsg(t("library.preorderCancelFailed"));
    } finally {
      setCancellingId(null);
    }
  }
  /* The failure state carries a working Retry: bumping the nonce
     re-runs the load instead of leaving a reload as the only way back. */
  const [retryNonce, setRetryNonce] = useState(0);

  useEffect(() => {
    if (!user) {
      setPurchases([]);
      return;
    }
    let alive = true;
    setError(null);
    (async () => {
      try {
        const token = await getAccessToken();
        const res = await fetch("/api/shops/my-purchases", {
          headers: token ? { Authorization: `Bearer ${token}` } : {},
        });
        if (!res.ok) throw new Error("load failed");
        const data = (await res.json().catch(() => ({}))) as { purchases?: ShopPurchase[] };
        if (!alive) return;
        const rows = Array.isArray(data.purchases) ? data.purchases : [];
        setPurchases(rows);
        onCountChange?.(rows.length);
      } catch {
        if (alive) setError(t("library.purchasesError", { defaultValue: "Your purchases couldn't load just now — try again in a moment." }));
      }
    })();
    return () => { alive = false; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [user, getAccessToken, retryNonce]);

  if (!user) {
    return (
      <div className="py-16 text-center">
        <ShoppingBag className="mx-auto h-10 w-10 text-white/50" />
        <p className="mt-4 text-sm text-white/50">
          {t("library.purchasesSignIn", { defaultValue: "Sign in to see the digital products you've bought — downloads live here." })}
        </p>
      </div>
    );
  }
  if (error) {
    return (
      <div className="py-16 text-center">
        <p className="text-sm text-red-300" role="alert">{error}</p>
        <button
          type="button"
          onClick={() => setRetryNonce((n) => n + 1)}
          className="mt-4 inline-flex items-center gap-2 rounded-full bg-primary px-6 py-2.5 text-sm font-bold text-black hover:brightness-110"
        >
          {t("library.purchasesRetry", { defaultValue: "Try again" })}
        </button>
      </div>
    );
  }
  if (purchases === null) {
    return (
      <div className="flex justify-center py-16">
        <Loader2 className="h-8 w-8 animate-spin text-amber-400" />
      </div>
    );
  }
  if (purchases.length === 0) {
    return (
      <div className="mx-auto max-w-3xl">
        <div className="py-16 text-center">
          <ShoppingBag className="mx-auto h-10 w-10 text-white/50" />
          <p className="mt-4 text-sm text-white/50">
            {t("library.purchasesEmpty", { defaultValue: "Nothing here yet — digital products you buy from creator shops land here with their downloads." })}
          </p>
        </div>
        {/* Made-to-order reservations live here too (0348) — a buyer
            whose only orders are physical must still find them. */}
        <MadeToOrderBuyerPanel />
      </div>
    );
  }
  return (
    <div className="mx-auto max-w-3xl space-y-3" data-testid="library-purchases">
      {cancelMsg && <p className="text-center text-sm text-amber-200" role="status">{cancelMsg}</p>}
      {purchases.map((p) => (
        <div
          key={p.saleId}
          className={`flex items-center gap-3 rounded-2xl border p-4 ${
            isLight ? "border-[#C9A84C]/40 bg-[#FCF7EA]" : "border-white/10 bg-black/40"
          }`}
        >
          <div className="flex h-11 w-11 shrink-0 items-center justify-center rounded-xl bg-[#c9a84c]/15">
            <ShoppingBag className="h-5 w-5 text-[#e8c86a]" />
          </div>
          <div className="min-w-0 flex-1">
            <div className="truncate text-sm font-bold">{p.productName || p.fileName || t("library.purchasesDigitalProduct", { defaultValue: "Digital product" })}</div>
            <div className={`mt-0.5 truncate text-[11px] ${isLight ? "text-black/50" : "text-white/40"}`}>
              {p.fileName ? <span className="mr-2">{p.fileName}</span> : null}
              <span>{new Date(p.deliveredAt).toLocaleDateString()}</span>
              <span className="ml-2 font-mono">{t("library.purchasesOrder", { defaultValue: "Order" })} {p.orderId.slice(0, 8)}</span>
            </div>
          </div>
          {p.preorder ? (
            <span className="flex shrink-0 flex-col items-end gap-1.5" data-testid="preorder-arrives">
              <span className="inline-flex items-center rounded-full bg-amber-400/15 px-3 py-2 text-[11px] font-bold text-amber-300">
                {t("library.preorderArrives", { date: p.releaseAt ? new Date(p.releaseAt).toLocaleDateString() : "" })}
              </span>
              <button
                type="button"
                disabled={cancellingId === p.preorderId}
                onClick={() => void cancelPreorder(p)}
                className="text-[11px] font-semibold text-white/50 underline-offset-2 hover:text-white hover:underline disabled:opacity-50"
              >
                {cancellingId === p.preorderId ? t("library.preorderCancelling") : t("library.preorderCancel")}
              </button>
            </span>
          ) : p.deliveryMissing ? (
            <span
              className={`inline-flex shrink-0 items-center rounded-full px-3 py-2 text-[11px] font-bold ${
                isLight ? "bg-black/5 text-black/50" : "bg-white/5 text-white/40"
              }`}
            >
              {p.productType === "digital"
                ? t("library.purchasesAwaitingFile", { defaultValue: "Waiting on the seller's file" })
                : t("library.purchasesOrderRecorded", { defaultValue: "Order recorded" })}
            </span>
          ) : (
            <a
              href={p.downloadUrl ?? undefined}
              target="_blank"
              rel="noreferrer"
              className="inline-flex shrink-0 items-center gap-1.5 rounded-full bg-gradient-to-b from-amber-200 to-amber-500 px-4 py-2 text-xs font-black text-black transition hover:brightness-110"
            >
              <Download className="h-3.5 w-3.5" />
              {t("library.purchasesDownload", { defaultValue: "Download" })}
            </a>
          )}
        </div>
      ))}
      <MadeToOrderBuyerPanel />
    </div>
  );
}
