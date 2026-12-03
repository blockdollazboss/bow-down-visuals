import { useCallback, useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { Download, Loader2, ShoppingBag } from "lucide-react";
import { useAuth } from "@/contexts/AuthContext";
import { NativeCard } from "./NativeCard";
import { NativeEmptyState, NativeErrorState, NativeLoadingState } from "./NativeStates";
import { useDeskAuthHeaders } from "./CreateDeskLeaf";
import { apiErrorMessage, plainErrorText } from "@/lib/api-error";
import { EmbeddedSessionCheckout } from "@/components/checkout/EmbeddedCheckout";
import {
  MTO_MINE_ENDPOINT,
  PURCHASES_ENDPOINT,
  mtoCancelPhysicalEndpoint,
  mtoConfirmChargeEndpoint,
  mtoMoney,
  mtoProofApproveEndpoint,
  mtoProofRejectEndpoint,
  parseApproveClientSecret,
  parseShopPurchases,
  preorderCancelEndpoint,
  purchaseOrderShort,
  purchaseRowAction,
  type ShopPurchaseRow,
} from "@/lib/world/purchases-desk";
import {
  PHYSICAL_PREORDER_STATUS_KEY,
  parsePhysicalPreorders,
  type PhysicalPreorderDto,
} from "@/lib/world/shop-stands";

/* ─── PurchasesDesk — the Library Purchases tab, in-World ────────
   Stack 50 wave 3, item B-06, stacked at the My Studio board
   beside the Library desk (its natural home — the 2D Purchases
   tab lives in the Library, and the Library desk already mirrors
   the Library's other tabs there).
   The 2D surface is components/library/PurchasesPanel.tsx plus
   the made-to-order buyer panel docked inside it
   (components/MadeToOrderOrders.tsx). This desk rides their
   exact rails (lib/world/purchases-desk.ts):
   - DOWNLOADS: GET /api/shops/my-purchases — every digital
     product this account bought, with its download link; a row
     with no delivery renders as an order record, never a dead
     Download button.
   - DIGITAL PRE-ORDERS: an awaiting pre-order shows "arrives
     <date>" with the cancel-and-refund door (POST
     /api/preorders/:id/cancel — the server refunds in full
     first, then flips state).
   - MADE-TO-ORDER: GET /api/preorders/mine/physical — proof
     approve (→ the same EmbeddedSessionCheckout the 2D panel
     mounts, on the rail's clientSecret), proof reject (never
     charged), and cancel (POST …/cancel-physical; in production
     the server refunds in full). A charge_pending row gets its
     payment verified on load (POST …/confirm-charge), exactly
     as the 2D panel does when a buyer returns from the payment
     box.
   Money honesty: no Visual Bucs move on any of these rails —
   the charges are card charges settled at proof approval — so,
   exactly as on the 2D panels (plain fetch throughout), no
   credit confirmation is invented here; payment itself happens
   only inside the embedded checkout at proof approval, the
   truth W2-13 recorded for the stand's reserve door.
   Honest states throughout: each shelf loads, fails (error +
   retry, never dressed as "nothing here"), or reads empty on
   its own — a failed MTO read never hides the downloads, and
   vice versa. Members only: the board pattern never reaches
   guests, and the desk also self-gates on the signed-in user
   like the 2D panel does. */

function chipBtn(isLight: boolean) {
  return `inline-flex items-center gap-1.5 rounded-full border px-3 py-1.5 text-xs font-bold transition bdv-touch-target disabled:opacity-50 ${
    isLight ? "border-[#7A5A12]/30 text-[#6B5B36] hover:text-[#2a1e07]" : "border-white/15 text-white/75 hover:text-white"
  }`;
}
function goldBtn(disabled = false) {
  return `inline-flex items-center justify-center gap-2 rounded-full bg-[#d4af37] px-4 py-2 text-xs font-bold text-black transition hover:scale-105 bdv-touch-target ${disabled ? "opacity-50 hover:scale-100" : ""}`;
}
function muted(isLight: boolean) {
  return isLight ? "text-[#6B5B36]" : "text-white/50";
}
function rowCls(isLight: boolean) {
  return `rounded-xl border px-3 py-2 ${isLight ? "border-[#C9A84C]/40 bg-white/50" : "border-white/10 bg-white/5"}`;
}
function sectionTitle(isLight: boolean) {
  return `text-xs font-black uppercase tracking-[0.14em] ${isLight ? "text-[#7A5A12]" : "text-[#e8c86a]"}`;
}

type ListState<T> = { kind: "loading" } | { kind: "error" } | { kind: "ready"; rows: T[] };

export function PurchasesDesk({ isLight }: { isLight: boolean }) {
  const { t, i18n } = useTranslation();
  const { user } = useAuth();
  const deskHeaders = useDeskAuthHeaders();

  const [purchases, setPurchases] = useState<ListState<ShopPurchaseRow>>({ kind: "loading" });
  const [cancellingId, setCancellingId] = useState<string | null>(null);
  const [cancelMsg, setCancelMsg] = useState<string | null>(null);

  const [mto, setMto] = useState<ListState<PhysicalPreorderDto>>({ kind: "loading" });
  const [mtoBusyId, setMtoBusyId] = useState<string | null>(null);
  const [mtoMsg, setMtoMsg] = useState<string | null>(null);
  const [payFor, setPayFor] = useState<{ id: string; clientSecret: string } | null>(null);

  const loadPurchases = useCallback(async () => {
    setPurchases({ kind: "loading" });
    try {
      const res = await fetch(PURCHASES_ENDPOINT, { headers: await deskHeaders() });
      if (!res.ok) throw new Error("purchases read failed");
      const parsed = parseShopPurchases(await res.json().catch(() => null));
      if (!parsed) throw new Error("purchases shape failed");
      setPurchases({ kind: "ready", rows: parsed });
    } catch {
      setPurchases({ kind: "error" });
    }
  }, [deskHeaders]);

  const loadMto = useCallback(async () => {
    setMto({ kind: "loading" });
    try {
      const res = await fetch(MTO_MINE_ENDPOINT, { headers: await deskHeaders() });
      if (!res.ok) throw new Error("mto read failed");
      const parsed = parsePhysicalPreorders(await res.json().catch(() => null));
      if (!parsed) throw new Error("mto shape failed");
      setMto({ kind: "ready", rows: parsed });
      /* Returning from the payment box (the 2D panel's own load
         behavior): a charge_pending row gets its payment verified
         server-side — paid flips it to production — then the
         shelf re-reads so the walker sees the settled state. */
      if (parsed.some((r) => r.status === "charge_pending")) {
        let settled = false;
        for (const r of parsed) {
          if (r.status !== "charge_pending") continue;
          const c = await fetch(mtoConfirmChargeEndpoint(r.id), {
            method: "POST",
            headers: await deskHeaders(),
          }).catch(() => null);
          if (c?.ok) settled = true;
        }
        if (settled) {
          const again = await fetch(MTO_MINE_ENDPOINT, { headers: await deskHeaders() }).catch(() => null);
          if (again?.ok) {
            const reparsed = parsePhysicalPreorders(await again.json().catch(() => null));
            if (reparsed) setMto({ kind: "ready", rows: reparsed });
          }
        }
      }
    } catch {
      setMto({ kind: "error" });
    }
  }, [deskHeaders]);

  useEffect(() => {
    if (!user) return;
    void loadPurchases();
    void loadMto();
  }, [user, loadPurchases, loadMto]);

  /* The 2D panel renders its sign-in state for signed-out
     visitors; the board never reaches guests, but the desk keeps
     the same gate so it can never render a member shelf empty. */
  if (!user) return null;

  const cancelPreorder = async (p: ShopPurchaseRow) => {
    if (!p.preorderId || cancellingId) return;
    setCancellingId(p.preorderId);
    setCancelMsg(null);
    try {
      const res = await fetch(preorderCancelEndpoint(p.preorderId), {
        method: "POST",
        headers: await deskHeaders(),
      });
      const data = (await res.json().catch(() => ({}))) as Record<string, unknown>;
      if (!res.ok) throw new Error(apiErrorMessage(data, t("library.preorderCancelFailed")));
      setPurchases((s) =>
        s.kind === "ready" ? { kind: "ready", rows: s.rows.filter((x) => x.preorderId !== p.preorderId) } : s,
      );
      setCancelMsg(t("library.preorderRefunded"));
    } catch {
      setCancelMsg(t("library.preorderCancelFailed"));
    } finally {
      setCancellingId(null);
    }
  };

  const mtoAct = async (id: string, action: "approve" | "reject" | "cancel") => {
    if (mtoBusyId) return;
    setMtoBusyId(id);
    setMtoMsg(null);
    try {
      const endpoint =
        action === "approve"
          ? mtoProofApproveEndpoint(id)
          : action === "reject"
            ? mtoProofRejectEndpoint(id)
            : mtoCancelPhysicalEndpoint(id);
      const res = await fetch(endpoint, { method: "POST", headers: await deskHeaders() });
      const data = (await res.json().catch(() => ({}))) as Record<string, unknown>;
      if (!res.ok) throw new Error(apiErrorMessage(data, t("library.mtoActionFailed")));
      if (action === "approve") {
        const clientSecret = parseApproveClientSecret(data);
        if (!clientSecret) throw new Error(t("library.mtoActionFailed"));
        setPayFor({ id, clientSecret });
      } else if (action === "reject") {
        setMtoMsg(t("library.mtoRejectedNote"));
        await loadMto();
      } else {
        setMtoMsg(typeof data["message"] === "string" && data["message"] ? data["message"] : t("library.mtoCancelled"));
        await loadMto();
      }
    } catch (e) {
      setMtoMsg(plainErrorText(e, t("library.mtoActionFailed")));
    } finally {
      setMtoBusyId(null);
    }
  };

  const formatDate = (iso: string) => new Date(iso).toLocaleDateString(i18n.language);

  return (
    <NativeCard isLight={isLight} title={t("worldPurchases.title")}>
      <div className="space-y-4" data-testid="world-purchases">
        <p className={`text-xs ${muted(isLight)}`}>{t("worldPurchases.intro")}</p>

        {/* ── Downloads + digital pre-orders ── */}
        <div data-testid="world-purchases-downloads">
          {cancelMsg ? (
            <p className={`mb-2 text-xs font-semibold ${isLight ? "text-[#92600a]" : "text-amber-200"}`} role="status">
              {cancelMsg}
            </p>
          ) : null}
          {purchases.kind === "loading" ? (
            <NativeLoadingState isLight={isLight} message={t("worldPurchases.loading")} />
          ) : purchases.kind === "error" ? (
            <div data-testid="world-purchases-error">
              <NativeErrorState
                isLight={isLight}
                title={t("worldPurchases.loadFailedTitle")}
                message={t("worldPurchases.loadFailed")}
                onRetry={() => void loadPurchases()}
              />
            </div>
          ) : purchases.rows.length === 0 ? (
            <NativeEmptyState isLight={isLight} message={t("worldPurchases.empty")} />
          ) : (
            <ul className="space-y-1.5">
              {purchases.rows.map((p) => {
                const action = purchaseRowAction(p);
                return (
                  <li key={p.saleId} data-testid="world-purchases-row" className={rowCls(isLight)}>
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg bg-[#d4af37]/15">
                        <ShoppingBag className="h-4 w-4 text-[#d4af37]" />
                      </span>
                      <div className="min-w-0 flex-1">
                        <p className={`truncate text-sm font-bold ${isLight ? "text-[#2a1e07]" : "text-white"}`}>
                          {p.productName || p.fileName || t("worldPurchases.digitalProduct")}
                        </p>
                        <p className={`mt-0.5 truncate text-[11px] ${muted(isLight)}`}>
                          {p.fileName ? <span className="mr-2">{p.fileName}</span> : null}
                          {p.deliveredAt ? <span>{formatDate(p.deliveredAt)}</span> : null}
                          <span className="ml-2 font-mono">
                            {t("worldPurchases.orderLabel")} {purchaseOrderShort(p.orderId)}
                          </span>
                        </p>
                      </div>
                      {action === "preorder" ? (
                        <span className="flex shrink-0 flex-col items-end gap-1.5" data-testid="world-purchases-preorder">
                          <span className="inline-flex items-center rounded-full bg-amber-400/15 px-3 py-1.5 text-[11px] font-bold text-amber-300">
                            {t("library.preorderArrives", { date: p.releaseAt ? formatDate(p.releaseAt) : "" })}
                          </span>
                          <button
                            type="button"
                            disabled={cancellingId === p.preorderId}
                            onClick={() => void cancelPreorder(p)}
                            data-testid="world-purchases-preorder-cancel"
                            className="text-[11px] font-semibold text-white/50 underline-offset-2 hover:text-white hover:underline disabled:opacity-50 bdv-touch-target"
                          >
                            {cancellingId === p.preorderId ? t("library.preorderCancelling") : t("library.preorderCancel")}
                          </button>
                        </span>
                      ) : action === "record" ? (
                        <span
                          data-testid="world-purchases-record"
                          className={`inline-flex shrink-0 items-center rounded-full px-3 py-1.5 text-[11px] font-bold ${
                            isLight ? "bg-black/5 text-black/50" : "bg-white/5 text-white/50"
                          }`}
                        >
                          {p.productType === "digital" ? t("worldPurchases.awaitingFile") : t("worldPurchases.orderRecorded")}
                        </span>
                      ) : (
                        <a
                          href={p.downloadUrl ?? undefined}
                          target="_blank"
                          rel="noreferrer"
                          data-testid="world-purchases-download"
                          className={`${goldBtn()} shrink-0`}
                        >
                          <Download className="h-3.5 w-3.5" />
                          {t("worldPurchases.download")}
                        </a>
                      )}
                    </div>
                  </li>
                );
              })}
            </ul>
          )}
        </div>

        {/* ── Made-to-order buyer orders ── */}
        <div className="border-t border-[#d4af37]/25 pt-3" data-testid="world-purchases-mto">
          <p className={sectionTitle(isLight)}>{t("library.mtoTitle")}</p>
          {mtoMsg ? (
            <p className={`mt-2 text-xs ${muted(isLight)}`} role="status">{mtoMsg}</p>
          ) : null}
          <div className="mt-2">
            {mto.kind === "loading" ? (
              <NativeLoadingState isLight={isLight} message={t("worldPurchases.loading")} />
            ) : mto.kind === "error" ? (
              <div data-testid="world-purchases-mto-error">
                <NativeErrorState
                  isLight={isLight}
                  title={t("worldPurchases.loadFailedTitle")}
                  message={t("worldPurchases.mtoLoadFailed")}
                  onRetry={() => void loadMto()}
                />
              </div>
            ) : mto.rows.length === 0 ? (
              <NativeEmptyState isLight={isLight} message={t("worldPurchases.mtoEmpty")} />
            ) : (
              <ul className="space-y-1.5">
                {mto.rows.map((r) => (
                  <li key={r.id} data-testid="world-purchases-mto-row" className={rowCls(isLight)}>
                    <div className="flex flex-wrap items-start justify-between gap-2">
                      <div className="min-w-0">
                        <p className={`text-sm font-semibold ${isLight ? "text-[#2a1e07]" : "text-white"}`}>{r.productTitle}</p>
                        <p className={`mt-0.5 text-xs ${muted(isLight)}`}>
                          {mtoMoney(r.amountCents)} · {t(PHYSICAL_PREORDER_STATUS_KEY[r.status])}
                        </p>
                        {r.shippingAddress ? (
                          <p className={`mt-0.5 text-xs ${muted(isLight)}`}>
                            {t("library.mtoShipTo")}: {r.shippingAddress.street}, {r.shippingAddress.city},{" "}
                            {r.shippingAddress.state} {r.shippingAddress.zip}, {r.shippingAddress.country}
                          </p>
                        ) : null}
                      </div>
                      {r.status !== "cancelled" ? (
                        <button
                          type="button"
                          disabled={mtoBusyId === r.id}
                          onClick={() => void mtoAct(r.id, "cancel")}
                          data-testid="world-purchases-mto-cancel"
                          className={chipBtn(isLight)}
                        >
                          {mtoBusyId === r.id ? <Loader2 className="h-3 w-3 animate-spin" /> : null}
                          {r.status === "in_production" ? t("library.mtoCancelRefund") : t("library.mtoCancel")}
                        </button>
                      ) : null}
                    </div>
                    {r.status === "proof_ready" ? (
                      <div className="mt-3" data-testid="world-purchases-mto-proof">
                        {r.proofUrl ? (
                          <a href={r.proofUrl} target="_blank" rel="noreferrer" className="text-xs font-semibold text-amber-300 underline">
                            {t("library.mtoViewProof")}
                          </a>
                        ) : null}
                        {r.proofNote ? <p className={`mt-1 text-xs ${muted(isLight)}`}>{r.proofNote}</p> : null}
                        <div className="mt-2 flex flex-wrap gap-2">
                          <button
                            type="button"
                            disabled={mtoBusyId === r.id}
                            onClick={() => void mtoAct(r.id, "approve")}
                            data-testid="world-purchases-mto-approve"
                            className={goldBtn(mtoBusyId === r.id)}
                          >
                            {mtoBusyId === r.id ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : null}
                            {t("library.mtoApprovePay", { amount: mtoMoney(r.amountCents) })}
                          </button>
                          <button
                            type="button"
                            disabled={mtoBusyId === r.id}
                            onClick={() => void mtoAct(r.id, "reject")}
                            data-testid="world-purchases-mto-reject"
                            className={chipBtn(isLight)}
                          >
                            {t("library.mtoRejectProof")}
                          </button>
                        </div>
                        {payFor?.id === r.id && payFor.clientSecret ? (
                          <div className="mt-3" data-testid="world-purchases-mto-pay-box">
                            <EmbeddedSessionCheckout clientSecret={payFor.clientSecret} />
                          </div>
                        ) : null}
                      </div>
                    ) : null}
                  </li>
                ))}
              </ul>
            )}
          </div>
        </div>
      </div>
    </NativeCard>
  );
}
