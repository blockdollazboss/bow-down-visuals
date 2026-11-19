import { useCallback, useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { Link } from "wouter";
import { BadgeDollarSign, Loader2, Mic2, PackageCheck, PenLine, ShieldCheck } from "lucide-react";
import { apiErrorMessage, plainErrorText } from "@/lib/api-error";
import { useAuth } from "@/contexts/AuthContext";
import { useConfirmedApi } from "@/hooks/use-confirmed-api";
import { NativeCard } from "@/components/world/native/NativeCard";
import { NativeEmptyState, NativeErrorState, NativeLoadingState } from "@/components/world/native/NativeStates";
import { deskInputCls, useDeskAuthHeaders } from "@/components/world/native/CreateDeskLeaf";
import { GUEST_SIGN_IN_HREF } from "@/lib/world/guest-honest";
import {
  FEATURE_VERSE_NOTICE,
  featureSplitValidationError,
  featureVerseStatusLabel,
  featureVerseViewerActions,
  newFeatureOrderKey,
  type FeatureVerseAction,
  type FeatureVerseSplitRow,
} from "@/lib/feature-verse";
import {
  FEATURE_VERSE_FUND_FEATURE,
  FEATURE_VERSE_LISTINGS_PATH,
  FEATURE_VERSE_MY_LISTING_PATH,
  FEATURE_VERSE_ORDERS_PATH,
  featureVerseActionPath,
  featureVersePriceReady,
  featureVersePriceVb,
  parseFeatureVerseListings,
  parseFeatureVerseMyListing,
  parseFeatureVerseOrders,
  type FeatureVerseListing,
  type FeatureVerseOrder,
} from "@/lib/world/feature-verse-desk";

/* ─── Feature Verse, in-world (Stack 50 wave 3, item B-07) ──────
   The Feature Verse market + Feature Orders (the Collabs page's
   FeatureVersePanel and the Library's "Feature Orders" tab) had
   no World form — the World's CollabsDesk rides only the
   /api/collabs rails. This bench stacks under that desk in the
   Community Hall and rides the panel's own /api/feature-verse
   rails (lib/world/feature-verse-desk.ts is the seam): browse
   the market, propose written terms with track splits, list
   your own feature at your own price, and work the orders —
   sign, decline, fund, deliver, confirm, dispute, refund.
   The one charge, funding escrow, holds the order's own
   creator-set price and rides the standing CreditConfirm path
   (confirmedFetch, priced by the order — a cancel sends
   nothing). A failed load renders the failed state with a
   retry, never an invented empty market. Guests get the
   sign-in pitch: every feature-verse rail is members-only. */

const goldBtn =
  "inline-flex items-center gap-1.5 rounded-full bg-[#d4af37] px-3.5 py-1.5 text-xs font-bold text-black transition hover:scale-105 disabled:opacity-50 disabled:hover:scale-100 bdv-touch-target";
const chipBtn = (isLight: boolean) =>
  `inline-flex items-center gap-1.5 rounded-full border px-3 py-1.5 text-xs font-bold transition bdv-touch-target disabled:opacity-50 ${
    isLight
      ? "border-[#7A5A12]/30 text-[#6B5B36] hover:text-[#2a1e07]"
      : "border-white/15 text-white/75 hover:text-white"
  }`;

const ACTION_KEY: Record<FeatureVerseAction, string> = {
  sign: "worldFeatureVerse.actionSign",
  decline: "worldFeatureVerse.actionDecline",
  fund: "worldFeatureVerse.actionFund",
  deliver: "worldFeatureVerse.actionDeliver",
  confirm: "worldFeatureVerse.actionConfirm",
  dispute: "worldFeatureVerse.actionDispute",
  refund: "worldFeatureVerse.actionRefund",
};

export function FeatureVerseDesk({ isLight, isGuest }: { isLight: boolean; isGuest: boolean }) {
  const { t, i18n } = useTranslation();
  const { user } = useAuth();
  const authHeaders = useDeskAuthHeaders();
  const { confirmedFetch } = useConfirmedApi();
  const muted = isLight ? "text-[#6B5B36]" : "text-white/50";
  const strong = isLight ? "text-[#2a1e07]" : "text-white";
  const rowCls = `space-y-1.5 rounded-xl border px-3 py-2.5 ${isLight ? "border-[#C9A84C]/40 bg-white/50" : "border-white/10 bg-white/5"}`;

  const [state, setState] = useState<"loading" | "ready" | "failed">("loading");
  const [listings, setListings] = useState<FeatureVerseListing[]>([]);
  const [myListing, setMyListing] = useState<FeatureVerseListing | null>(null);
  const [orders, setOrders] = useState<FeatureVerseOrder[]>([]);
  const [msg, setMsg] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);

  const [price, setPrice] = useState("");
  const [title, setTitle] = useState("Feature verse");
  const [description, setDescription] = useState("");
  const [turnaround, setTurnaround] = useState("");
  const [active, setActive] = useState(true);

  const [selected, setSelected] = useState<FeatureVerseListing | null>(null);
  const [trackContext, setTrackContext] = useState("");
  const [usageTerms, setUsageTerms] = useState("");
  const [deadlineAsk, setDeadlineAsk] = useState("");
  const [splits, setSplits] = useState<FeatureVerseSplitRow[]>([
    { name: "", sharePct: 50 },
    { name: "", sharePct: 50 },
  ]);
  const [orderKey, setOrderKey] = useState<string>(() => newFeatureOrderKey());
  const [deliveryNote, setDeliveryNote] = useState<Record<string, string>>({});
  const [disputeReason, setDisputeReason] = useState<Record<string, string>>({});
  const orderKeyRef = useRef(orderKey);
  orderKeyRef.current = orderKey;

  const load = useCallback(async () => {
    setState("loading");
    try {
      const headers = await authHeaders();
      const [lRes, mRes, oRes] = await Promise.all([
        fetch(FEATURE_VERSE_LISTINGS_PATH, { headers }),
        fetch(FEATURE_VERSE_MY_LISTING_PATH, { headers }),
        fetch(FEATURE_VERSE_ORDERS_PATH, { headers }),
      ]);
      if (!lRes.ok || !mRes.ok || !oRes.ok) throw new Error("load");
      const parsedListings = parseFeatureVerseListings(await lRes.json());
      const parsedMine = parseFeatureVerseMyListing(await mRes.json());
      const parsedOrders = parseFeatureVerseOrders(await oRes.json());
      if (!parsedListings || parsedMine === undefined || !parsedOrders) throw new Error("shape");
      setListings(parsedListings);
      setMyListing(parsedMine);
      if (parsedMine) {
        setPrice(String(parsedMine.priceVb));
        setTitle(parsedMine.title);
        setDescription(parsedMine.description);
        setTurnaround(parsedMine.turnaroundDays ? String(parsedMine.turnaroundDays) : "");
        setActive(parsedMine.active);
      }
      setOrders(parsedOrders);
      setState("ready");
    } catch {
      setState("failed");
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    if (isGuest) return;
    void load();
  }, [isGuest, load]);

  async function saveListing() {
    if (!featureVersePriceReady(price)) {
      setMsg(t("worldFeatureVerse.priceRule"));
      return;
    }
    setBusy("listing");
    try {
      const res = await fetch(FEATURE_VERSE_MY_LISTING_PATH, {
        method: "PUT",
        headers: { "Content-Type": "application/json", ...(await authHeaders()) },
        body: JSON.stringify({
          priceVb: featureVersePriceVb(price),
          title: title.trim() || "Feature verse",
          description: description.trim(),
          turnaroundDays: turnaround ? Number(turnaround) : null,
          active,
          creatorName: (user as { user_metadata?: { full_name?: string } } | null)?.user_metadata?.full_name,
        }),
      });
      const data = (await res.json().catch(() => ({}))) as Record<string, unknown>;
      if (!res.ok) throw new Error(apiErrorMessage(data, t("worldFeatureVerse.saveFailed")));
      setMsg(t("worldFeatureVerse.savedNote"));
      await load();
    } catch (e) {
      setMsg(plainErrorText(e, t("worldFeatureVerse.saveFailed")));
    } finally {
      setBusy(null);
    }
  }

  const splitError = selected ? featureSplitValidationError(splits) : null;

  async function placeOrder() {
    if (!selected || splitError) return;
    setBusy("order");
    try {
      const res = await fetch(FEATURE_VERSE_ORDERS_PATH, {
        method: "POST",
        headers: { "Content-Type": "application/json", ...(await authHeaders()) },
        body: JSON.stringify({
          listingId: selected.id,
          trackContext: trackContext.trim(),
          usageTerms: usageTerms.trim(),
          deadlineAsk: deadlineAsk.trim() || undefined,
          splits,
          idempotencyKey: orderKeyRef.current,
        }),
      });
      const data = (await res.json().catch(() => ({}))) as Record<string, unknown>;
      if (!res.ok) throw new Error(apiErrorMessage(data, t("worldFeatureVerse.orderFailed")));
      setMsg(t("worldFeatureVerse.orderPlacedNote"));
      setSelected(null);
      setOrderKey(newFeatureOrderKey());
      await load();
    } catch (e) {
      setMsg(plainErrorText(e, t("worldFeatureVerse.orderFailed")));
    } finally {
      setBusy(null);
    }
  }

  async function act(order: FeatureVerseOrder, action: FeatureVerseAction) {
    const note = (deliveryNote[order.id] ?? "").trim();
    const reason = (disputeReason[order.id] ?? "").trim();
    if (action === "deliver" && !note) {
      setMsg(t("worldFeatureVerse.deliverNoteRequired"));
      return;
    }
    if (action === "dispute" && !reason) {
      setMsg(t("worldFeatureVerse.disputeReasonRequired"));
      return;
    }
    setBusy(`${order.id}:${action}`);
    try {
      const body =
        action === "deliver" ? { deliveryNote: note }
        : action === "dispute" ? { reason }
        : undefined;
      const init: RequestInit = {
        method: "POST",
        headers: { "Content-Type": "application/json", ...(await authHeaders()) },
        ...(body ? { body: JSON.stringify(body) } : {}),
      };
      /* The fund is the one charge: it holds the buyer's fee at
         the order's own price, behind the standing CreditConfirm.
         A cancel returns null — nothing was sent, nothing held. */
      const res = action === "fund"
        ? await confirmedFetch(featureVerseActionPath(order.id, action), {
            ...init,
            overrideCost: order.priceVb,
            overrideFeature: FEATURE_VERSE_FUND_FEATURE,
          })
        : await fetch(featureVerseActionPath(order.id, action), init);
      if (!res) return;
      const data = (await res.json().catch(() => ({}))) as Record<string, unknown>;
      if (!res.ok) throw new Error(apiErrorMessage(data, t("worldFeatureVerse.actionFailed")));
      await load();
    } catch (e) {
      setMsg(plainErrorText(e, t("worldFeatureVerse.actionFailed")));
    } finally {
      setBusy(null);
    }
  }

  return (
    <NativeCard isLight={isLight} title={t("worldFeatureVerse.deskTitle")}>
      <div data-testid="world-feature-verse-desk" className="space-y-4">
        {isGuest ? (
          <p className={`text-sm ${muted}`}>
            {t("worldFeatureVerse.guestLead")}
            <Link href={GUEST_SIGN_IN_HREF} className="font-bold text-[#d4af37] underline">
              {t("worldFeatureVerse.signIn")}
            </Link>
            {t("worldFeatureVerse.guestTail")}
          </p>
        ) : state === "loading" ? (
          <NativeLoadingState isLight={isLight} message={t("worldFeatureVerse.loading")} />
        ) : state === "failed" ? (
          <div data-testid="world-feature-verse-failed">
            <NativeErrorState
              isLight={isLight}
              title={t("worldFeatureVerse.loadFailedTitle")}
              message={t("worldFeatureVerse.loadFailedMessage")}
              onRetry={() => void load()}
            />
          </div>
        ) : (
          <>
            <div className="space-y-1.5">
              <p className={`flex items-start gap-2 text-xs ${muted}`}>
                <ShieldCheck className="mt-0.5 h-3.5 w-3.5 shrink-0 text-[#d4af37]" />
                <span>{FEATURE_VERSE_NOTICE}</span>
              </p>
              <p className={`text-xs ${muted}`}>{t("worldFeatureVerse.priceNote")}</p>
              {msg && (
                <p className={`rounded-xl border px-3 py-2 text-xs font-semibold ${strong} ${isLight ? "border-[#C9A84C]/40 bg-white/50" : "border-white/10 bg-white/5"}`}>
                  {msg}
                </p>
              )}
            </div>

            {/* ── Market ── */}
            <div className="space-y-2">
              <p className={`inline-flex items-center gap-1.5 text-xs font-black uppercase tracking-[0.12em] ${muted}`}>
                <Mic2 className="h-3.5 w-3.5" /> {t("worldFeatureVerse.marketHeading")}
              </p>
              {listings.length === 0 ? (
                <NativeEmptyState
                  isLight={isLight}
                  message={t("worldFeatureVerse.marketEmptyMessage")}
                  detail={t("worldFeatureVerse.marketEmptyDetail")}
                />
              ) : (
                listings.map((l) => (
                  <div key={l.id} data-testid="world-feature-verse-listing" className={rowCls}>
                    <p className={`text-sm font-bold ${strong}`}>{l.creatorName}</p>
                    <p className={`text-xs ${muted}`}>
                      {l.title}
                      {l.description ? ` — ${l.description}` : ""}
                    </p>
                    <p className="text-sm font-extrabold text-[#d4af37]">
                      {t("worldFeatureVerse.priceLine", { price: l.priceVb.toLocaleString(i18n.language) })}
                    </p>
                    {l.turnaroundDays ? (
                      <p className={`text-xs ${muted}`}>
                        {t("worldFeatureVerse.turnaroundLine", { days: l.turnaroundDays })}
                      </p>
                    ) : null}
                    {l.isMine ? (
                      <p className={`text-xs ${muted}`}>{t("worldFeatureVerse.yourListingNote")}</p>
                    ) : (
                      <button
                        type="button"
                        className={goldBtn}
                        onClick={() => {
                          setSelected(l);
                          setSplits([
                            { name: "", sharePct: 50 },
                            { name: l.creatorName, sharePct: 50 },
                          ]);
                        }}
                      >
                        <PenLine className="h-3.5 w-3.5" /> {t("worldFeatureVerse.proposeTerms")}
                      </button>
                    )}
                  </div>
                ))
              )}
            </div>

            {/* ── Order form: the written terms ── */}
            {selected && (
              <div className="space-y-2" data-testid="world-feature-verse-order-form">
                <p className={`text-sm font-extrabold ${strong}`}>
                  {t("worldFeatureVerse.orderFormTitle", {
                    name: selected.creatorName,
                    price: selected.priceVb.toLocaleString(i18n.language),
                  })}
                </p>
                <p className={`text-xs ${muted}`}>{t("worldFeatureVerse.orderFormNote")}</p>
                <input
                  className={deskInputCls(isLight)}
                  value={trackContext}
                  onChange={(e) => setTrackContext(e.target.value)}
                  placeholder={t("worldFeatureVerse.trackField")}
                  aria-label={t("worldFeatureVerse.trackField")}
                />
                <textarea
                  className={deskInputCls(isLight)}
                  value={usageTerms}
                  onChange={(e) => setUsageTerms(e.target.value)}
                  placeholder={t("worldFeatureVerse.usageField")}
                  aria-label={t("worldFeatureVerse.usageField")}
                  rows={3}
                />
                <input
                  className={deskInputCls(isLight)}
                  value={deadlineAsk}
                  onChange={(e) => setDeadlineAsk(e.target.value)}
                  placeholder={t("worldFeatureVerse.deadlineField")}
                  aria-label={t("worldFeatureVerse.deadlineField")}
                />
                <p className={`text-xs font-bold uppercase tracking-widest ${muted}`}>
                  {t("worldFeatureVerse.splitsHeading")}
                </p>
                {splits.map((s, i) => (
                  <div key={i} className="flex gap-2">
                    <input
                      className={deskInputCls(isLight)}
                      value={s.name}
                      onChange={(e) => setSplits(splits.map((r, j) => (j === i ? { ...r, name: e.target.value } : r)))}
                      placeholder={t("worldFeatureVerse.writerField")}
                      aria-label={t("worldFeatureVerse.writerField")}
                    />
                    <input
                      className={`${deskInputCls(isLight)} max-w-[110px]`}
                      type="number"
                      min="0"
                      max="100"
                      step="0.01"
                      value={s.sharePct}
                      onChange={(e) => setSplits(splits.map((r, j) => (j === i ? { ...r, sharePct: Number(e.target.value) } : r)))}
                      aria-label={t("worldFeatureVerse.shareField")}
                    />
                  </div>
                ))}
                <button type="button" className={chipBtn(isLight)} onClick={() => setSplits([...splits, { name: "", sharePct: 0 }])}>
                  {t("worldFeatureVerse.addWriter")}
                </button>
                {splitError && <p className="text-xs font-semibold text-red-400">{splitError}</p>}
                <div className="flex flex-wrap gap-2">
                  <button
                    type="button"
                    className={goldBtn}
                    disabled={!!splitError || !trackContext.trim() || !usageTerms.trim() || busy === "order"}
                    onClick={() => void placeOrder()}
                  >
                    {busy === "order" ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <PenLine className="h-3.5 w-3.5" />}
                    {t("worldFeatureVerse.proposeButton")}
                  </button>
                  <button type="button" className={chipBtn(isLight)} onClick={() => setSelected(null)}>
                    {t("worldFeatureVerse.cancel")}
                  </button>
                </div>
              </div>
            )}

            {/* ── My listing ── */}
            <div className="space-y-2">
              <p className={`inline-flex items-center gap-1.5 text-xs font-black uppercase tracking-[0.12em] ${muted}`}>
                <BadgeDollarSign className="h-3.5 w-3.5" /> {t("worldFeatureVerse.myListingHeading")}
              </p>
              <p className={`text-xs ${muted}`}>
                {myListing ? t("worldFeatureVerse.myListingLiveNote") : t("worldFeatureVerse.myListingNoneNote")}
              </p>
              <div className="grid gap-2 sm:grid-cols-2">
                <input
                  className={deskInputCls(isLight)}
                  type="number"
                  min="1"
                  step="1"
                  value={price}
                  onChange={(e) => setPrice(e.target.value)}
                  placeholder={t("worldFeatureVerse.priceField")}
                  aria-label={t("worldFeatureVerse.priceField")}
                />
                <input
                  className={deskInputCls(isLight)}
                  value={title}
                  onChange={(e) => setTitle(e.target.value)}
                  placeholder={t("worldFeatureVerse.titleField")}
                  aria-label={t("worldFeatureVerse.titleField")}
                />
                <input
                  className={deskInputCls(isLight)}
                  value={turnaround}
                  onChange={(e) => setTurnaround(e.target.value)}
                  type="number"
                  min="1"
                  placeholder={t("worldFeatureVerse.turnaroundField")}
                  aria-label={t("worldFeatureVerse.turnaroundField")}
                />
                <label className={`flex items-center gap-2 text-xs font-bold ${strong}`}>
                  <input type="checkbox" checked={active} onChange={(e) => setActive(e.target.checked)} className="h-4 w-4 accent-[#d4af37]" />
                  {t("worldFeatureVerse.activeLabel")}
                </label>
              </div>
              <textarea
                className={deskInputCls(isLight)}
                value={description}
                onChange={(e) => setDescription(e.target.value)}
                placeholder={t("worldFeatureVerse.descriptionField")}
                aria-label={t("worldFeatureVerse.descriptionField")}
                rows={2}
              />
              <button type="button" className={goldBtn} disabled={busy === "listing"} onClick={() => void saveListing()}>
                {busy === "listing" ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : null}
                {myListing ? t("worldFeatureVerse.updateListing") : t("worldFeatureVerse.listMyFeature")}
              </button>
            </div>

            {/* ── Orders, both sides ── */}
            <div className="space-y-2">
              <p className={`inline-flex items-center gap-1.5 text-xs font-black uppercase tracking-[0.12em] ${muted}`}>
                <PackageCheck className="h-3.5 w-3.5" /> {t("worldFeatureVerse.ordersHeading")}
              </p>
              {orders.length === 0 ? (
                <NativeEmptyState
                  isLight={isLight}
                  message={t("worldFeatureVerse.ordersEmptyMessage")}
                  detail={t("worldFeatureVerse.ordersEmptyDetail")}
                />
              ) : (
                orders.map((o) => {
                  const actions = featureVerseViewerActions(o);
                  return (
                    <div key={o.id} data-testid="world-feature-verse-order" className={rowCls}>
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <p className={`text-sm font-bold ${strong}`}>
                          {o.isBuyer ? t("worldFeatureVerse.buyingLine") : t("worldFeatureVerse.sellingLine")} ·{" "}
                          {t("worldFeatureVerse.priceLine", { price: o.priceVb.toLocaleString(i18n.language) })}
                        </p>
                        <span className="rounded-full bg-[#d4af37]/15 px-2.5 py-0.5 text-[11px] font-bold text-[#d4af37]">
                          {featureVerseStatusLabel(o.status)}
                        </span>
                      </div>
                      <p className={`text-xs ${muted}`}>{o.trackContext}</p>
                      <p className={`text-xs ${muted}`}>
                        {t("worldFeatureVerse.termsLine", { terms: o.usageTerms })}
                      </p>
                      <p className={`text-xs ${muted}`}>
                        {t("worldFeatureVerse.splitsLine", {
                          splits: o.splits.map((s) => `${s.name} ${s.sharePct}%`).join(" · "),
                        })}{" "}
                        {o.escrowLabel}.{" "}
                        {t("worldFeatureVerse.signedLine", {
                          buyer: o.buyerSignedAt ? t("worldFeatureVerse.yes") : t("worldFeatureVerse.notYet"),
                          creator: o.creatorSignedAt ? t("worldFeatureVerse.yes") : t("worldFeatureVerse.notYet"),
                        })}
                      </p>
                      {o.deliveryNote && (
                        <p className={`text-xs ${muted}`}>
                          {t("worldFeatureVerse.deliveryLine", { note: o.deliveryNote })}
                          {o.deliveryUrl ? (
                            <>
                              {" · "}
                              <a className="font-bold text-[#d4af37] underline" href={o.deliveryUrl} target="_blank" rel="noreferrer">
                                {t("worldFeatureVerse.openDelivery")}
                              </a>
                            </>
                          ) : null}
                        </p>
                      )}
                      {o.disputeReason && (
                        <p className="text-xs font-semibold text-red-400">
                          {t("worldFeatureVerse.disputeLine", { reason: o.disputeReason })}
                        </p>
                      )}
                      {actions.includes("deliver") && (
                        <input
                          className={deskInputCls(isLight)}
                          value={deliveryNote[o.id] ?? ""}
                          onChange={(e) => setDeliveryNote({ ...deliveryNote, [o.id]: e.target.value })}
                          placeholder={t("worldFeatureVerse.deliveryField")}
                          aria-label={t("worldFeatureVerse.deliveryField")}
                        />
                      )}
                      {actions.includes("dispute") && (
                        <input
                          className={deskInputCls(isLight)}
                          value={disputeReason[o.id] ?? ""}
                          onChange={(e) => setDisputeReason({ ...disputeReason, [o.id]: e.target.value })}
                          placeholder={t("worldFeatureVerse.disputeField")}
                          aria-label={t("worldFeatureVerse.disputeField")}
                        />
                      )}
                      {actions.length > 0 && (
                        <div className="flex flex-wrap gap-2 pt-1">
                          {actions.map((a) => (
                            <button
                              key={a}
                              type="button"
                              className={a === "sign" || a === "fund" || a === "confirm" ? goldBtn : chipBtn(isLight)}
                              disabled={busy === `${o.id}:${a}`}
                              onClick={() => void act(o, a)}
                            >
                              {busy === `${o.id}:${a}` ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : null}
                              {t(ACTION_KEY[a])}
                            </button>
                          ))}
                        </div>
                      )}
                    </div>
                  );
                })
              )}
            </div>
          </>
        )}
      </div>
    </NativeCard>
  );
}
