import { useCallback, useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { useAuth } from "@/contexts/AuthContext";
import { useIsLightTheme } from "@/hooks/use-is-light-theme";
import { apiErrorMessage, plainErrorText } from "@/lib/api-error";
import { EmbeddedSessionCheckout } from "@/components/checkout/EmbeddedCheckout";

/* ─── Made-to-order pre-orders (migration 0348) ───────────────────────
   The buyer + seller panels for physical pre-orders, docked where
   pre-orders already live: the buyer's panel rides the Library
   purchases tab, the seller's rides the shop/store dashboards. The
   money story is the panel's spine: reserved = nothing charged;
   proof ready = approve (pay) or send back (never charged);
   in production = paid, with a cancel that refunds in full. */

export interface PhysicalPreorder {
  id: string;
  rail: "storefront" | "shop";
  productId: string;
  productTitle: string;
  amountCents: number;
  status: "awaiting_proof" | "proof_ready" | "charge_pending" | "in_production" | "proof_rejected" | "cancelled";
  releaseAt: string;
  shippingAddress: { street: string; city: string; state: string; zip: string; country: string } | null;
  proofUrl: string | null;
  proofNote: string | null;
  chargedAt: string | null;
  createdAt: string;
}

function money(cents: number): string {
  return `$${(cents / 100).toFixed(2)}`;
}

async function callApi(
  getAccessToken: () => Promise<string | null>,
  path: string,
  method: "GET" | "POST",
  body?: unknown,
): Promise<{ ok: boolean; data: Record<string, unknown> }> {
  const token = await getAccessToken();
  const res = await fetch(path, {
    method,
    headers: {
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
      ...(body ? { "Content-Type": "application/json" } : {}),
    },
    ...(body ? { body: JSON.stringify(body) } : {}),
  });
  const data = (await res.json().catch(() => ({}))) as Record<string, unknown>;
  return { ok: res.ok, data };
}

/* W2-27 richness pass: both panels take the same ivory/gold light branch
   their sibling rows in the Library Purchases panel use
   (border-[#C9A84C]/40 bg-[#FCF7EA], ink #2A1E07, muted #6B5B36).
   Every dark string below is byte-identical to the pre-branch classes. */
const mtoRowCls = (isLight: boolean) =>
  isLight
    ? "rounded-xl border border-[#C9A84C]/40 bg-[#FCF7EA] p-4"
    : "rounded-xl border border-white/10 bg-white/[0.03] p-4";
const mtoTitleCls = (isLight: boolean) =>
  isLight ? "text-sm font-semibold text-[#2A1E07]" : "text-sm font-semibold text-white";
const mtoMetaCls = (isLight: boolean) =>
  isLight ? "mt-0.5 text-xs text-[#6B5B36]" : "mt-0.5 text-xs text-white/50";
const mtoShipCls = (isLight: boolean) =>
  isLight ? "mt-0.5 text-xs text-[#6B5B36]/80" : "mt-0.5 text-xs text-white/50";
const mtoOutlineBtnCls = (isLight: boolean) =>
  isLight
    ? "rounded-lg border border-[#C9A84C]/40 px-3 py-1.5 text-xs font-semibold text-[#6B5B36] hover:bg-white/50 disabled:opacity-50"
    : "rounded-lg border border-white/15 px-3 py-1.5 text-xs font-semibold text-white/70 hover:bg-white/5 disabled:opacity-50";
const mtoInputCls = (isLight: boolean) =>
  isLight
    ? "w-full rounded-lg border border-[#C9A84C]/40 bg-white/60 px-3 py-2 text-xs text-[#2A1E07] placeholder:text-[#6B5B36]/50"
    : "w-full rounded-lg border border-white/15 bg-black/30 px-3 py-2 text-xs text-white placeholder:text-white/50";

const STATUS_KEY: Record<PhysicalPreorder["status"], string> = {
  awaiting_proof: "library.mtoAwaitingProof",
  proof_ready: "library.mtoProofReady",
  charge_pending: "library.mtoChargePending",
  in_production: "library.mtoInProduction",
  proof_rejected: "library.mtoRejected",
  cancelled: "library.mtoCancelled",
};

export function MadeToOrderBuyerPanel() {
  const { t } = useTranslation();
  const isLight = useIsLightTheme();
  const { user, getAccessToken } = useAuth();
  const [rows, setRows] = useState<PhysicalPreorder[] | null>(null);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [msg, setMsg] = useState<string | null>(null);
  const [payFor, setPayFor] = useState<{ id: string; clientSecret: string } | null>(null);

  const load = useCallback(async () => {
    if (!user) { setRows([]); return; }
    const { ok, data } = await callApi(getAccessToken, "/api/preorders/mine/physical", "GET");
    if (ok && Array.isArray(data.preorders)) {
      const list = data.preorders as PhysicalPreorder[];
      setRows(list);
      /* Returning from the payment box: a charge_pending row gets its
         payment verified server-side — paid flips it to production. */
      for (const r of list) {
        if (r.status === "charge_pending") {
          const c = await callApi(getAccessToken, `/api/preorders/${r.id}/confirm-charge`, "POST");
          if (c.ok) {
            const again = await callApi(getAccessToken, "/api/preorders/mine/physical", "GET");
            if (again.ok && Array.isArray(again.data.preorders)) setRows(again.data.preorders as PhysicalPreorder[]);
          }
        }
      }
    }
  }, [user, getAccessToken]);

  useEffect(() => { void load(); }, [load]);

  if (!rows || rows.length === 0) return null;

  async function act(id: string, action: "approve" | "reject" | "cancel") {
    if (busyId) return;
    setBusyId(id);
    setMsg(null);
    try {
      if (action === "approve") {
        const { ok, data } = await callApi(getAccessToken, `/api/preorders/${id}/proof/approve`, "POST");
        if (!ok) throw new Error(apiErrorMessage(data, t("library.mtoActionFailed")));
        setPayFor({ id, clientSecret: String(data.clientSecret ?? "") });
      } else if (action === "reject") {
        const { ok, data } = await callApi(getAccessToken, `/api/preorders/${id}/proof/reject`, "POST");
        if (!ok) throw new Error(apiErrorMessage(data, t("library.mtoActionFailed")));
        setMsg(t("library.mtoRejectedNote"));
        await load();
      } else {
        const { ok, data } = await callApi(getAccessToken, `/api/preorders/${id}/cancel-physical`, "POST");
        if (!ok) throw new Error(apiErrorMessage(data, t("library.mtoActionFailed")));
        setMsg(String(data.message ?? t("library.mtoCancelled")));
        await load();
      }
    } catch (e) {
      setMsg(plainErrorText(e, t("library.mtoActionFailed")));
    } finally {
      setBusyId(null);
    }
  }

  return (
    <section className="mt-8" data-testid="made-to-order-buyer-panel">
      <h3 className="text-sm font-bold uppercase tracking-wide text-amber-200/90">{t("library.mtoTitle")}</h3>
      {msg && <p className="mt-2 text-xs text-amber-100/80">{msg}</p>}
      <div className="mt-3 space-y-3">
        {rows.map((r) => (
          <div key={r.id} className={mtoRowCls(isLight)}>
            <div className="flex flex-wrap items-start justify-between gap-2">
              <div>
                <p className={mtoTitleCls(isLight)}>{r.productTitle}</p>
                <p className={mtoMetaCls(isLight)}>
                  {money(r.amountCents)} · {t(STATUS_KEY[r.status])}
                </p>
                {r.shippingAddress && (
                  <p className={mtoShipCls(isLight)}>
                    {t("library.mtoShipTo")}: {r.shippingAddress.street}, {r.shippingAddress.city}, {r.shippingAddress.state} {r.shippingAddress.zip}, {r.shippingAddress.country}
                  </p>
                )}
              </div>
              {r.status !== "cancelled" && (
                <button
                  type="button"
                  disabled={busyId === r.id}
                  onClick={() => void act(r.id, "cancel")}
                  className={mtoOutlineBtnCls(isLight)}
                >
                  {r.status === "in_production" ? t("library.mtoCancelRefund") : t("library.mtoCancel")}
                </button>
              )}
            </div>
            {r.status === "proof_ready" && (
              <div className="mt-3">
                {r.proofUrl && (
                  <a href={r.proofUrl} target="_blank" rel="noreferrer" className="text-xs font-semibold text-amber-300 underline">
                    {t("library.mtoViewProof")}
                  </a>
                )}
                {r.proofNote && <p className={`mt-1 text-xs ${isLight ? "text-[#6B5B36]" : "text-white/55"}`}>{r.proofNote}</p>}
                <div className="mt-2 flex flex-wrap gap-2">
                  <button
                    type="button"
                    disabled={busyId === r.id}
                    onClick={() => void act(r.id, "approve")}
                    className="rounded-lg bg-amber-400 px-3 py-1.5 text-xs font-bold text-black hover:bg-amber-300 disabled:opacity-50"
                  >
                    {t("library.mtoApprovePay", { amount: money(r.amountCents) })}
                  </button>
                  <button
                    type="button"
                    disabled={busyId === r.id}
                    onClick={() => void act(r.id, "reject")}
                    className={mtoOutlineBtnCls(isLight)}
                  >
                    {t("library.mtoRejectProof")}
                  </button>
                </div>
                {payFor?.id === r.id && payFor.clientSecret && (
                  <div className="mt-3" data-testid="made-to-order-pay-box">
                    <EmbeddedSessionCheckout clientSecret={payFor.clientSecret} />
                  </div>
                )}
              </div>
            )}
          </div>
        ))}
      </div>
    </section>
  );
}

export function MadeToOrderSellerPanel() {
  const { t } = useTranslation();
  const isLight = useIsLightTheme();
  const { user, getAccessToken } = useAuth();
  const [rows, setRows] = useState<PhysicalPreorder[] | null>(null);
  const [drafts, setDrafts] = useState<Record<string, { url: string; note: string }>>({});
  const [busyId, setBusyId] = useState<string | null>(null);
  const [msg, setMsg] = useState<string | null>(null);

  const load = useCallback(async () => {
    if (!user) { setRows([]); return; }
    const { ok, data } = await callApi(getAccessToken, "/api/preorders/selling/physical", "GET");
    if (ok && Array.isArray(data.preorders)) setRows(data.preorders as PhysicalPreorder[]);
  }, [user, getAccessToken]);

  useEffect(() => { void load(); }, [load]);

  if (!rows || rows.length === 0) return null;

  async function upload(id: string) {
    const draft = drafts[id];
    if (!draft?.url || busyId) return;
    setBusyId(id);
    setMsg(null);
    try {
      const { ok, data } = await callApi(getAccessToken, `/api/preorders/${id}/proof`, "POST", {
        proofUrl: draft.url,
        proofNote: draft.note,
      });
      if (!ok) throw new Error(apiErrorMessage(data, t("library.mtoActionFailed")));
      setMsg(t("library.mtoProofSent"));
      await load();
    } catch (e) {
      setMsg(plainErrorText(e, t("library.mtoActionFailed")));
    } finally {
      setBusyId(null);
    }
  }

  return (
    <section className="mt-8" data-testid="made-to-order-seller-panel">
      <h3 className="text-sm font-bold uppercase tracking-wide text-amber-200/90">{t("library.mtoSellerTitle")}</h3>
      {msg && <p className="mt-2 text-xs text-amber-100/80">{msg}</p>}
      <div className="mt-3 space-y-3">
        {rows.map((r) => {
          const draft = drafts[r.id] ?? { url: "", note: "" };
          const canProof = r.status === "awaiting_proof" || r.status === "proof_ready" || r.status === "proof_rejected";
          return (
            <div key={r.id} className={mtoRowCls(isLight)}>
              <p className={mtoTitleCls(isLight)}>{r.productTitle}</p>
              <p className={mtoMetaCls(isLight)}>
                {money(r.amountCents)} · {t(STATUS_KEY[r.status])}
              </p>
              {r.shippingAddress && (
                <p className={mtoShipCls(isLight)}>
                  {t("library.mtoShipTo")}: {r.shippingAddress.street}, {r.shippingAddress.city}, {r.shippingAddress.state} {r.shippingAddress.zip}, {r.shippingAddress.country}
                </p>
              )}
              {canProof && (
                <div className="mt-3 space-y-2">
                  <input
                    type="url"
                    value={draft.url}
                    onChange={(e) => setDrafts((d) => ({ ...d, [r.id]: { ...draft, url: e.target.value } }))}
                    placeholder={t("library.mtoProofUrlLabel")}
                    aria-label={t("library.mtoProofUrlLabel")}
                    className={mtoInputCls(isLight)}
                    data-testid="made-to-order-proof-url"
                  />
                  <input
                    type="text"
                    value={draft.note}
                    onChange={(e) => setDrafts((d) => ({ ...d, [r.id]: { ...draft, note: e.target.value } }))}
                    placeholder={t("library.mtoProofNoteLabel")}
                    aria-label={t("library.mtoProofNoteLabel")}
                    className={mtoInputCls(isLight)}
                  />
                  <button
                    type="button"
                    disabled={busyId === r.id || !draft.url}
                    onClick={() => void upload(r.id)}
                    className="rounded-lg bg-amber-400 px-3 py-1.5 text-xs font-bold text-black hover:bg-amber-300 disabled:opacity-50"
                  >
                    {t("library.mtoUploadProof")}
                  </button>
                </div>
              )}
            </div>
          );
        })}
      </div>
    </section>
  );
}
