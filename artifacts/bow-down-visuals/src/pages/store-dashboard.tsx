import { apiErrorMessage, plainErrorText } from "../lib/api-error";
import { useIsLightTheme } from "@/hooks/use-is-light-theme";
import { Fragment, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Link, useSearch } from "wouter";
import {
  Loader2, Wallet, TrendingUp, BadgeDollarSign, PiggyBank, Copy, Check,
  Plus, Minus, Tag, ShoppingBag, CalendarClock, ExternalLink, AlertCircle, Gift,
  CheckCircle2, Sparkles, ArrowRight, CircleDollarSign,
  PlusCircle, ListChecks, CircleDashed, Wand2, Music2, AlertTriangle,
  RotateCcw, Upload, Download, FileSpreadsheet, MessageSquare, BellRing,
} from "lucide-react";
import { useAuth } from "@/contexts/AuthContext";
import { useUserMode } from "@/contexts/UserModeContext";
import { usePageTitle } from "@/hooks/use-page-title";
import { levelInfo } from "@/lib/creator-level";
import {
  listProducts, moneyChecklist, mySales, createProduct, updateProduct, deactivateProduct, setProductBump,
  listDiscounts, createDiscount, updateDiscount, deleteDiscount,
  soldGiftCards, myGiftCards, giftCardBalance, refundGiftCard,
  type GiftCardDTO,
  logSaleToTracker, confirmServiceBooking,
  previewShopifyImport, commitShopifyImport, downloadShopifyExport,
  scheduleProductDrop, cancelProductDrop, getProductDrop,
  KIND_LABELS, KIND_EMOJI, dollarsToCents, usd,
  getStorefrontPixels, saveStorefrontPixels,
  type StoreProductDTO, type StoreOrderDTO, type DiscountCodeDTO,
  type MoneyChecklist, type CreateProductInput, type StoreProductKind,
  type ShopifyImportResultDTO, type ShopifyExportKind,
  type ServiceDetails,
} from "@/lib/storefront-api";
import { formatDropLocal } from "@/lib/product-drop";
import { storefrontFeeCents } from "@/lib/shops";
import {
  availabilityFormFrom, availabilityFromForm, browserTimeZone, emptyAvailabilityForm,
  isOfficeHoursFlagged, officeHoursPriceVb, weekdayShortLabel,
  type AvailabilityForm,
} from "@/lib/office-hours";
import SplitsEditor from "@/components/splits/SplitsEditor";
import PushOptInPrompt from "@/components/PushOptInPrompt";
import { SectionBoundary } from "@/components/SectionBoundary";
import CommercePixelsSettings, {
  pixelsToForm,
  type CommercePixelsFormValue,
} from "@/components/CommercePixelsSettings";
import { useTranslation } from "react-i18next";
import {
  draftsFromPresented, splitsPayload, validateSplitsDraft,
  type SplitCoSellerDraft, type SplitsDraftError,
} from "@/lib/splits-editor";
import PromoteButton from "@/components/storefront/PromoteButton";
import { MadeToOrderSellerPanel } from "@/components/MadeToOrderOrders";
import CalendarSyncCard from "@/components/storefront/CalendarSyncCard";
import SellerReviewsPanel from "@/components/product-reviews/SellerReviewsPanel";
import { AltTextField } from "@/components/accessibility/AltTextField";
import CourseBuilderPanel from "@/components/courses/CourseBuilderPanel";
import SellerOffersInbox from "@/components/offers/SellerOffersInbox";
import {
  allSectionsFailed, initialSectionStates, markSectionLoading, sectionsToRefetch, settleSection,
  type SectionStates,
} from "@/lib/dashboard-sections";
import i18n from "@/lib/i18n";

/* ─── Section resilience (the shared seam, lib/dashboard-sections) ────
   The storefront surface hangs off ONE page-level section — the money
   checklist (GET /api/storefront/money-checklist) — feeding the
   earnings hero, the next-move + checklist cards, and the store slug.
   The payout card and every tab (products / orders / discounts) load
   from their OWN endpoints and already carry their own scoped error
   states. So the overview section settles on its own through the
   seam: its failure renders its failure card in the overview area,
   with its own Retry — it no longer replaces the whole page, and the
   tabs stay open for business. The digital surface below runs the
   same seam over its own three sections. */
type StoreOverviewSectionKey = "overview";
const STORE_OVERVIEW_SECTION_KEYS: readonly StoreOverviewSectionKey[] = ["overview"];

/* ─── /store/dashboard — the seller dashboard, the GET PAID finale ──────
 *
 * This is the money UX for the whole creator platform: earnings FIRST,
 * then the money checklist, then the single sharpest next-money-move nudge.
 *
 * Difficulty ladder (6-star Creator Level — viewing earnings is NEVER gated):
 *  - 1★ Street Punk:  dead-simple product creation (title + AI starting price)
 *  - 2-3★ Hustler/Gangster: guided (kind picker, descriptions, discount nudges)
 *  - 4-6★ Shot Caller+: full commerce control (inventory, compare-at pricing,
 *    media, related links, service details, event links, discount codes)
 *
 * MOUNT (coordinator): add ONE route in App.tsx — no sidebar items.
 *   const StoreDashboard = lazyWithRetry(() => import("@/pages/store-dashboard"));
 *   <Route path="/store/dashboard"><ProtectedRoute><StoreDashboard /></ProtectedRoute></Route>
 *
 * Cheat-code voice throughout: short, money-forward, zero fluff.
 */

type Tab = "overview" | "products" | "orders" | "discounts" | "reviews" | "giftcards";

/* ── Revenue surface: Storefront (original dashboard) · Digital music sales
   (absorbed from /music-sales) · Royalties (link to the dedicated page). */
type Surface = "storefront" | "digital";

/* No 'course' entry on purpose: a course price is ALWAYS the
   creator's own, typed in the Course Builder below — never a
   suggested starting price. */
const KIND_STARTING_PRICE: Record<Exclude<StoreProductKind, "course">, number> = {
  digital: 999, download: 499, merch: 2999, service: 9900, ticket: 2500, gift_card: 2500,
};

function useToken() {
  const { getAccessToken } = useAuth();
  return useCallback(async () => {
    const t = await getAccessToken();
    if (!t) throw new Error(i18n.t("storeDashboard.signInFirst"));
    return t;
  }, [getAccessToken]);
}

/* ── Earnings hero: gross / fee / net, honest math, never gated ───────── */
function EarningsHero({ data }: { data: MoneyChecklist }) {
  const { t } = useTranslation();
  const e = data.earnings;
  const cards = [
    { icon: TrendingUp, label: t("storeDashboard.grossSales"), value: e.gross, sub: `${e.orderCount} order${e.orderCount === 1 ? "" : "s"}` },
    { icon: BadgeDollarSign, label: t("storeDashboard.platformFeePlatformFeePct", { platformFeePct: e.platformFeePct }), value: e.fee, sub: t("storeDashboard.takenFromYourCutBuyers") },
    { icon: Wallet, label: t("storeDashboard.yourNet"), value: e.net, sub: t("storeDashboard.realDollarsNotVisualBucs"), hot: true },
  ];
  return (
    <div>
      <div className="grid grid-cols-1 gap-4 sm:grid-cols-3">
        {cards.map((c) => (
          <div
            key={c.label}
            className={`rounded-2xl border p-5 ${c.hot
              ? "border-primary/50 bg-gradient-to-br from-primary/[0.16] to-transparent shadow-[0_0_36px_rgba(218,165,32,0.15)]"
              : "lux-card"}`}
          >
            <div className="flex items-center gap-2 text-[11px] font-bold uppercase tracking-wider text-white/50">
              <c.icon className={`h-4 w-4 ${c.hot ? "text-primary" : "text-white/50"}`} /> {c.label}
            </div>
            <p className={`mt-2 text-3xl font-black tracking-tight ${c.hot ? "text-primary" : "text-white"}`}>{c.value}</p>
            <p className="mt-1 text-[11px] leading-relaxed text-white/50">{c.sub}</p>
          </div>
        ))}
      </div>
      <div className="mt-3 flex items-start gap-2 rounded-xl border border-white/10 bg-white/[0.03] p-3">
        <PiggyBank className="mt-0.5 h-4 w-4 shrink-0 text-primary" />
        <p className="text-[11px] leading-relaxed text-white/50">
          <span className="font-bold text-white/70">{t("storeDashboard.pendingPayout")} {e.pendingPayout ?? e.net}.</span> {e.pendingPayoutNote}
        </p>
      </div>
    </div>
  );
}

function NextMoveCard({ data }: { data: MoneyChecklist }) {
  const { t } = useTranslation();
  const n = data.nextMove;
  if (!n) {
    return (
      <div className="rounded-2xl border border-green-500/30 bg-green-500/[0.07] p-5">
        <p className="flex items-center gap-2 text-sm font-black text-green-300">
          <CheckCircle2 className="h-5 w-5" /> {t("storeDashboard.moneyChecklistClean")} </p>
        <p className="mt-1 text-xs text-white/55">{t("storeDashboard.everythingThatShouldBeMaking")}</p>
        <Link href={data.links.storeUrl}>
          <span className="mt-3 inline-block cursor-pointer rounded-full bg-gradient-to-b from-[#e8c547] to-[#b8860b] px-4 py-2 text-xs font-black text-black"> {t("storeDashboard.openYourStore")} </span>
        </Link>
      </div>
    );
  }
  return (
    <div className="rounded-2xl border border-primary/40 bg-gradient-to-br from-primary/[0.14] to-transparent p-5 shadow-[0_0_36px_rgba(218,165,32,0.14)]">
      <p className="flex items-center gap-2 text-[11px] font-black uppercase tracking-widest text-primary">
        <Sparkles className="h-4 w-4" /> {t("storeDashboard.yourNextMoneyMove")} </p>
      <h3 className="mt-2 text-xl font-black text-white">{n.title}</h3>
      <p className="mt-1 text-sm leading-relaxed text-white/60">{n.detail}</p>
      <Link href={n.href}>
        <span className="mt-4 inline-flex cursor-pointer items-center gap-2 rounded-full bg-gradient-to-b from-[#e8c547] to-[#b8860b] px-5 py-2.5 text-sm font-black text-black transition hover:brightness-110">
          {n.cta} <ArrowRight className="h-4 w-4" />
        </span>
      </Link>
    </div>
  );
}

function ChecklistCard({ data }: { data: MoneyChecklist }) {
  const { t } = useTranslation();
  return (
    <div className="lux-card rounded-2xl p-5">
      <h3 className="mb-1 text-sm font-black uppercase tracking-wider text-white/70">{t("storeDashboard.moneyChecklist")}</h3>
      <p className="mb-4 text-[11px] text-white/50">{t("storeDashboard.guideToMoneyEveryStep")}</p>
      <ul className="space-y-2.5">
        {data.checklist.map((c) => (
          <li key={c.id} className="flex items-start gap-3">
            {c.done
              ? <CheckCircle2 className="mt-0.5 h-5 w-5 shrink-0 text-green-400" />
              : <span className="mt-1.5 h-2.5 w-2.5 shrink-0 rounded-full border border-primary/60" />}
            <div className="min-w-0 flex-1">
              <p className={`text-sm font-bold ${c.done ? "text-white/50 line-through" : "text-white"}`}>{c.title}</p>
              {!c.done && <p className="text-[11px] leading-relaxed text-white/50">{c.detail}</p>}
              {!c.done && (
                <Link href={c.href}>
                  <span className="mt-0.5 inline-block cursor-pointer text-[11px] font-bold text-primary hover:underline">
                    {c.cta} →
                  </span>
                </Link>
              )}
            </div>
          </li>
        ))}
      </ul>
    </div>
  );
}

/* ── Stripe Connect payouts: "Connect your bank / Get paid" ───────────────
 * The Get Paid finale for the seller dashboard. States:
 *  - not connected → gold "Connect your bank" CTA (Stripe-hosted onboarding)
 *  - connected but unfinished → "Finish setup"
 *  - onboarded → pending total + Cash out button + Manage-in-Stripe link.
 * TEST MODE: transfers exercise Stripe's test API — no real money moves. */
interface ConnectStatus {
  connected: boolean;
  accountId: string | null;
  onboarded: boolean;
  chargesEnabled: boolean;
  payoutsEnabled: boolean;
  /* Server-derived state machine + Stripe's own reasons (payfix
     payout-build). Optional for back-compat: older responses derive
     the state from the flags below. */
  state?: "not_started" | "pending" | "action_needed" | "verified";
  actionNeeded?: string[];
  pendingCents: number;
  minPayoutCents: number;
  testMode: boolean;
}

interface PayoutHistoryRow {
  id: string;
  amountCents: number;
  status: string;
  stripeTransferId: string | null;
  createdAt: string;
}

function ConnectPayoutCard() {
  const { t } = useTranslation();
  const getToken = useToken();
  const search = useSearch();
  const [status, setStatus] = useState<ConnectStatus | null>(null);
  const [history, setHistory] = useState<PayoutHistoryRow[]>([]);
  const [noProfile, setNoProfile] = useState(false);
  const [busy, setBusy] = useState<"connect" | "payout" | "manage" | null>(null);
  const [err, setErr] = useState("");
  const [note, setNote] = useState("");
  const [justReturned, setJustReturned] = useState(false);

  const load = useCallback(async () => {
    const token = await getToken();
    const res = await fetch("/api/connect/status", {
      headers: { Authorization: `Bearer ${token}` },
    });
    if (res.status === 404) { setNoProfile(true); return; }
    const data = (await res.json().catch(() => ({}))) as Record<string, unknown>;
    if (!res.ok) throw new Error(apiErrorMessage(data, t("storeDashboard.couldnTLoadPayoutStatus")));
    setStatus(data as unknown as ConnectStatus);
    /* Payout history rides the same load: the card shows what was
       actually paid out, not just what's pending. A history failure
       never takes the card down — the list just stays as it was. */
    try {
      const hres = await fetch("/api/connect/payouts", {
        headers: { Authorization: `Bearer ${token}` },
      });
      if (hres.ok) {
        const hdata = (await hres.json().catch(() => ({}))) as { payouts?: PayoutHistoryRow[] };
        setHistory(hdata.payouts ?? []);
      }
    } catch { /* history is additive — never fail the card over it */ }
  }, [getToken]);

  useEffect(() => { load().catch((e: Error) => setErr(e.message)); }, [load]);

  /* Returning from Stripe's hosted onboarding (?connect=done): re-check status
     after a beat so the account.updated webhook has time to land. */
  useEffect(() => {
    const params = new URLSearchParams(search);
    if (params.get("connect") === "done") {
      setJustReturned(true);
      window.history.replaceState(null, "", "/store/dashboard");
      const t = setTimeout(() => load().catch(() => {}), 3000);
      return () => clearTimeout(t);
    }
    if (params.get("connect") === "refresh") {
      window.history.replaceState(null, "", "/store/dashboard");
    }
    return undefined;
  }, [search, load]);

  const goOnboard = async (path: "/api/connect/onboard" | "/api/connect/refresh") => {
    setErr(""); setNote(""); setBusy("connect");
    try {
      const token = await getToken();
      const res = await fetch(path, {
        method: "POST",
        headers: { Authorization: `Bearer ${token}` },
      });
      const data = (await res.json().catch(() => ({}))) as { url?: string; error?: string; message?: string };
      if (!res.ok || !data.url) throw new Error(apiErrorMessage(data, i18n.t("storeDashboard.couldnTStartBankSetup")));
      window.location.href = data.url;
    } catch (e) {
      setErr(plainErrorText(e, i18n.t("storeDashboard.couldnTStartBankSetup")));
      setBusy(null);
    }
  };

  const doPayout = async () => {
    setErr(""); setNote(""); setBusy("payout");
    try {
      const token = await getToken();
      const res = await fetch("/api/connect/payout", {
        method: "POST",
        headers: { Authorization: `Bearer ${token}` },
      });
      const data = (await res.json().catch(() => ({}))) as {
        payout?: { amountCents: number }; error?: string; message?: string; note?: string;
        actionNeeded?: string[];
      };
      if (!res.ok) {
        /* A NOT_ONBOARDED refusal now carries Stripe's own reasons —
           show the first one instead of a bare "isn't verified yet". */
        const reason = data.actionNeeded?.[0];
        throw new Error(
          apiErrorMessage(data, i18n.t("storeDashboard.payoutFailed")) + (reason ? ` ${reason}` : ""),
        );
      }
      setNote(
        i18n.t("storeDashboard.cashOutSentToFixedNote", { toFixed: ((data.payout?.amountCents ?? 0) / 100).toFixed(2), note: data.note ? ` — ${data.note}` : "" }),
      );
      await load();
    } catch (e) {
      setErr(plainErrorText(e, i18n.t("storeDashboard.payoutFailed")));
    } finally {
      setBusy(null);
    }
  };

  /* "Manage payout setup" routes through the working onboarding path:
     a fresh hosted setup link for the same account (POST /connect/refresh).
     The old dashboard login-link button was removed — the accounts API
     has no login-link endpoint, so that button could only ever fail. */
  const openManage = async () => {
    await goOnboard("/api/connect/refresh");
  };

  if (noProfile) return null;
  if (!status && !err) {
    return (
      <div className="flex items-center gap-2 rounded-2xl border border-white/10 bg-white/[0.03] p-5 text-white/50">
        <Loader2 className="h-4 w-4 animate-spin" /> <span className="text-xs">{t("storeDashboard.loadingPayoutSetup")}</span>
      </div>
    );
  }

  const dollars = (c: number) => `$${(c / 100).toFixed(2)}`;
  const canCashOut = !!status?.payoutsEnabled && (status?.pendingCents ?? 0) >= (status?.minPayoutCents ?? 100);

  return (
    <div className="rounded-2xl border border-primary/40 bg-gradient-to-br from-primary/[0.14] to-transparent p-5 shadow-[0_0_36px_rgba(218,165,32,0.14)]">
      <p className="flex items-center gap-2 text-[11px] font-black uppercase tracking-widest text-primary">
        <Wallet className="h-4 w-4" /> {t("storeDashboard.getPaid")} {status?.testMode && (
          <span className="rounded-full border border-white/20 px-2 py-0.5 text-[9px] font-bold uppercase tracking-wider text-white/50"> {t("storeDashboard.testMode")} </span>
        )}
      </p>

      {justReturned && (
        <p className="mt-2 flex items-center gap-2 text-xs font-bold text-green-300">
          <CheckCircle2 className="h-4 w-4" /> {t("storeDashboard.welcomeBackCheckingYourPayout")} </p>
      )}

      {!status?.connected && (
        <>
          <h3 className="mt-2 text-xl font-black text-white">{t("storeDashboard.connectYourBankGetYour")}</h3>
          <p className="mt-1 text-sm leading-relaxed text-white/60"> {t("storeDashboard.yourSalesPileUpAs")} </p>
          <button
            onClick={() => goOnboard("/api/connect/onboard")}
            disabled={busy === "connect"}
            className="mt-4 inline-flex items-center gap-2 rounded-full bg-gradient-to-b from-[#e8c547] to-[#b8860b] px-5 py-2.5 text-sm font-black text-black transition hover:brightness-110 disabled:opacity-60"
          >
            {busy === "connect" ? <Loader2 className="h-4 w-4 animate-spin" /> : <CircleDollarSign className="h-4 w-4" />} {t("storeDashboard.connectYourBank")} </button>
        </>
      )}

      {status?.connected && !status.payoutsEnabled && (
        <>
          {(status.state ?? "pending") === "action_needed" ? (
            <>
              <h3 className="mt-2 text-xl font-black text-white">{t("storeDashboard.payoutSetupNeedsLittleMore")}</h3>
              <p className="mt-1 text-sm leading-relaxed text-white/60"> {t("storeDashboard.yourSetupIsPausedUntil")} </p>
              {(status.actionNeeded ?? []).length > 0 && (
                <ul className="mt-3 space-y-1.5">
                  {(status.actionNeeded ?? []).map((reason) => (
                    <li key={reason} className="flex items-start gap-2 text-xs font-bold text-amber-200">
                      <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0" /> {reason}
                    </li>
                  ))}
                </ul>
              )}
            </>
          ) : (
            <>
              <h3 className="mt-2 text-xl font-black text-white">{t("storeDashboard.yourPayoutDetailsAreBeing")}</h3>
              <p className="mt-1 text-sm leading-relaxed text-white/60"> {t("storeDashboard.youVeSubmittedEverythingIt")} </p>
            </>
          )}
          <div className="mt-4 flex flex-wrap items-center gap-3">
            <button
              onClick={() => goOnboard("/api/connect/refresh")}
              disabled={busy === "connect"}
              className="inline-flex items-center gap-2 rounded-full bg-gradient-to-b from-[#e8c547] to-[#b8860b] px-5 py-2.5 text-sm font-black text-black transition hover:brightness-110 disabled:opacity-60"
            >
              {busy === "connect" ? <Loader2 className="h-4 w-4 animate-spin" /> : null} {t("storeDashboard.finishSetup")} </button>
            <button
              onClick={() => { load().catch((e: Error) => setErr(e.message)); }}
              className="inline-flex items-center gap-1.5 text-xs font-bold text-white/55 hover:text-white"
            >
              <RotateCcw className="h-3.5 w-3.5" /> {t("storeDashboard.checkAgain")} </button>
          </div>
        </>
      )}

      {status?.connected && status.payoutsEnabled && (
        <>
          <h3 className="mt-2 text-xl font-black text-white"> {t("storeDashboard.readyToCashOut")} <span className="text-primary">{dollars(status.pendingCents)}</span>
          </h3>
          <p className="mt-1 text-sm leading-relaxed text-white/60">
            <CheckCircle2 className="mr-1 inline h-4 w-4 text-green-400" /> {t("storeDashboard.bankConnectedAndVerifiedMinimum")} {dollars(status.minPayoutCents)}.
          </p>
          <div className="mt-4 flex flex-wrap items-center gap-3">
            <button
              onClick={doPayout}
              disabled={!canCashOut || busy === "payout"}
              className="inline-flex items-center gap-2 rounded-full bg-gradient-to-b from-[#e8c547] to-[#b8860b] px-5 py-2.5 text-sm font-black text-black transition hover:brightness-110 disabled:opacity-40"
            >
              {busy === "payout" ? <Loader2 className="h-4 w-4 animate-spin" /> : <ArrowRight className="h-4 w-4" />} {t("storeDashboard.cashOut")} {dollars(status.pendingCents)}
            </button>
            <button
              onClick={openManage}
              disabled={busy === "connect"}
              className="inline-flex items-center gap-1.5 text-xs font-bold text-white/55 hover:text-white"
            >
              {busy === "connect" ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <ExternalLink className="h-3.5 w-3.5" />} {t("storeDashboard.managePayoutSetup")} </button>
          </div>
        </>
      )}

      {history.length > 0 && (
        <div className="mt-5 border-t border-white/10 pt-4">
          <p className="text-[11px] font-black uppercase tracking-wider text-white/50">{t("storeDashboard.payoutHistory")}</p>
          <ul className="mt-2 space-y-1.5">
            {history.map((p) => (
              <li key={p.id} className="flex items-center justify-between gap-3 text-xs">
                <span className="font-bold text-white">{dollars(p.amountCents)}</span>
                <span className="flex-1 text-white/50">
                  {new Date(p.createdAt).toLocaleDateString(undefined, { month: "short", day: "numeric", year: "numeric" })}
                </span>
                <span className={`rounded-full border px-2 py-0.5 text-[10px] font-black uppercase tracking-wide ${
                  p.status === "paid" || p.status === "pending"
                    ? "border-green-400/40 text-green-300"
                    : p.status === "failed"
                      ? "border-red-400/40 text-red-300"
                      : "border-white/20 text-white/55"
                }`}>
                  {p.status === "pending" ? t("storeDashboard.onItsWay") : p.status}
                </span>
              </li>
            ))}
          </ul>
        </div>
      )}

      {err && (
        <>
          <p className="mt-3 flex items-start gap-2 text-xs font-bold text-red-300">
            <AlertCircle className="mt-0.5 h-4 w-4 shrink-0" /> {err}
          </p>
          {/* The error text alone was a dead end — the only recovery was
              a silent timer on the Stripe-return path. Give every error
              here a visible retry that re-runs the payout-status load. */}
          <button
            type="button"
            onClick={() => { setErr(""); load().catch((e: Error) => setErr(e.message)); }}
            className="mt-3 inline-flex items-center gap-2 rounded-full bg-primary px-6 py-2.5 font-bold text-black hover:brightness-110"
          >
            <RotateCcw className="h-4 w-4" /> {t("storeDashboard.tryAgain")} </button>
        </>
      )}
      {note && (
        <p className="mt-3 flex items-start gap-2 text-xs font-bold text-green-300">
          <CheckCircle2 className="mt-0.5 h-4 w-4 shrink-0" /> {note}
        </p>
      )}
    </div>
  );
}

/* ── #16: per-product affiliate cell ─────────────────────────────────────
   The creator's fan-resale switch for an EXISTING product, living in the
   product row where the product is managed. Saving rides the same
   PATCH /storefront/products/:id the rest of the row uses; the server
   refuses to enable without a stored rate, and that refusal shows here. */
function AffiliateCell({ p, getToken, onChanged }: { p: StoreProductDTO; getToken: () => Promise<string>; onChanged: () => void }) {
  const { t } = useTranslation();
  const [pct, setPct] = useState(p.affiliateCommissionBps != null ? String(p.affiliateCommissionBps / 100) : "");
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState("");
  const enabled = p.affiliatesEnabled === true;

  const save = async (nextEnabled: boolean) => {
    setMsg("");
    let bps: number | null = p.affiliateCommissionBps ?? null;
    if (nextEnabled) {
      const v = Number(pct);
      if (!Number.isFinite(v) || v <= 0 || v > 100) { setMsg(i18n.t("storeDashboard.setFirst0100Of")); return; }
      bps = Math.round(v * 100);
    }
    setBusy(true);
    try {
      const token = await getToken();
      await updateProduct(token, p.id, { affiliateEnabled: nextEnabled, affiliateCommissionBps: bps });
      onChanged();
    } catch (e) {
      setMsg(plainErrorText(e, i18n.t("storeDashboard.couldnTSave")));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="min-w-[150px]">
      {enabled ? (
        <span className="inline-flex items-center gap-1.5">
          <span className="rounded bg-amber-400/15 px-1.5 py-0.5 text-[10px] font-bold uppercase tracking-wide text-amber-300"> {t("storeDashboard.affiliates")} {p.affiliateCommissionPct ?? ""}
          </span>
          <button onClick={() => save(false)} disabled={busy} className="text-[10px] font-bold text-white/50 underline hover:text-white">{t("storeDashboard.off")}</button>
        </span>
      ) : (
        <span className="inline-flex items-center gap-1.5">
          <input aria-label="%"
            value={pct}
            onChange={(e) => setPct(e.target.value)}
            placeholder="%"
            inputMode="decimal"
            className="w-14 rounded border border-white/15 bg-black/40 px-2 py-1 text-xs text-white"
          />
          <button onClick={() => save(true)} disabled={busy} className="rounded-full border border-amber-400/40 px-2.5 py-1 text-[10px] font-black uppercase text-amber-300 hover:bg-amber-400/10"> {t("storeDashboard.letFansResell")} </button>
        </span>
      )}
      {msg && <p className="mt-1 text-[10px] text-red-400">{msg}</p>}
    </div>
  );
}

/* ── #36: co-seller splits cell + row editor ────────────────────────────
   The visual half of the splits machine (API lib/sale-splits): the
   cell lives in the product row beside the affiliate cell; the editor
   expands under the row, the same dock as the bump editor. Shares are
   the sellers' own numbers — the editor's math (lib/splits-editor)
   derives the owner's share so the list always totals 100, and saving
   rides the same PATCH /storefront/products/:id as the rest of the
   row. The server re-validates the whole list on save. */
function splitsErrorText(reason: SplitsDraftError): string {
  switch (reason) {
    case "owner-crowded-out":
      return i18n.t("storeDashboard.yourCoSellersSharesAdd");
    case "too-many-sellers":
      return i18n.t("storeDashboard.productCanListAtMost");
    case "duplicate-seller":
      return i18n.t("storeDashboard.thatCreatorIsAlreadySplitting");
    case "self-listed":
      return i18n.t("storeDashboard.thatSYouYourShare");
    default:
      return i18n.t("storeDashboard.everyCoSellerShareMust");
  }
}

function SplitsCell({ p, open, onToggle }: { p: StoreProductDTO; open: boolean; onToggle: () => void }) {
  const { t } = useTranslation();
  const splits = p.splits ?? null;
  const summary = splits && splits.length > 1
    ? splits.map((s) => `${Number.isInteger(s.sharePct) ? s.sharePct : s.sharePct.toFixed(2)}%`).join(" / ")
    : null;
  return (
    <div className="mt-2 min-w-[150px]">
      {summary ? (
        <span className="inline-flex items-center gap-1.5">
          <span className="rounded bg-amber-400/15 px-1.5 py-0.5 text-[10px] font-bold uppercase tracking-wide text-amber-300"> {t("storeDashboard.split")} {summary}
          </span>
          <button onClick={onToggle} aria-expanded={open} className="text-[10px] font-bold text-white/50 underline hover:text-white">
            {open ? t("storeDashboard.close") : t("storeDashboard.edit")}
          </button>
        </span>
      ) : (
        <button
          onClick={onToggle}
          aria-expanded={open}
          className="rounded-full border border-white/15 px-2.5 py-1 text-[10px] font-black uppercase text-white/60 hover:border-amber-400/40 hover:text-amber-300"
        > {t("storeDashboard.splitNet")} </button>
      )}
    </div>
  );
}

function SplitsRowEditor({ p, ownerUserId, getAccessToken, onDone, onCancel }: {
  p: StoreProductDTO;
  ownerUserId: string;
  getAccessToken: () => Promise<string | null>;
  onDone: () => void;
  onCancel: () => void;
}) {
  const { t } = useTranslation();
  const getToken = useToken();
  const [drafts, setDrafts] = useState<SplitCoSellerDraft[]>(() => draftsFromPresented(p.splits, ownerUserId));
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState("");
  const ownerName = p.splits?.find((s) => s.userId === ownerUserId)?.name ?? null;

  const save = async () => {
    const check = validateSplitsDraft(ownerUserId, drafts);
    if (!check.ok) { setMsg(splitsErrorText(check.reason)); return; }
    const payload = splitsPayload(ownerUserId, drafts);
    /* Nothing to write: solo product, empty editor — close quietly
       instead of sending a clearing write for a split that isn't. */
    if (payload === null && !p.splits) { onDone(); return; }
    setBusy(true);
    setMsg("");
    try {
      const token = await getToken();
      /* Empty drafts → null payload → the split clears back to solo. */
      await updateProduct(token, p.id, { splits: payload });
      onDone();
    } catch (e) {
      setMsg(plainErrorText(e, i18n.t("storeDashboard.couldnTSaveSplit")));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div>
      <p className="text-xs font-bold text-white">{t("storeDashboard.coSellerSplitFor")}{p.title}”</p>
      <p className="mt-0.5 text-[11px] text-white/50"> {t("storeDashboard.whoSharesThisProductS")} </p>
      <div className="mt-3 max-w-xl">
        <SplitsEditor
          ownerUserId={ownerUserId}
          ownerName={ownerName}
          drafts={drafts}
          onChange={setDrafts}
          getAccessToken={getAccessToken}
          disabled={busy}
        />
      </div>
      <div className="mt-3 flex items-center gap-2">
        <button
          onClick={save}
          disabled={busy}
          className="rounded-full bg-gradient-to-b from-[#e8c547] to-[#b8860b] px-4 py-2 text-xs font-black text-black hover:brightness-110 disabled:opacity-60"
        >
          {busy ? t("storeDashboard.saving") : t("storeDashboard.saveSplit")}
        </button>
        <button onClick={onCancel} disabled={busy} className="rounded-full border border-white/15 px-4 py-2 text-xs text-white/60"> {t("storeDashboard.cancel")} </button>
        {msg && <p className="text-xs font-semibold text-red-300">{msg}</p>}
      </div>
    </div>
  );
}

/* ── Timed drop controls (#25) ───────────────────────────────────────────
   Docked in the product's own row (PROMOTE): the creator picks the drop
   moment in THEIR local time (datetime-local), the browser converts it
   to a UTC instant (toISOString) and the server stores that instant —
   fans everywhere count down to the same moment, each shown their own
   local time. While upcoming, the product page is the drop page
   (countdown + capture onto the creator's email list) and the product
   can't be bought early; at the moment it goes live and the capture
   list gets exactly one email. */
function DropControls({ product, getToken, onChanged }: {
  product: StoreProductDTO;
  getToken: () => Promise<string>;
  onChanged: () => void;
}) {
  const { t } = useTranslation();
  const [open, setOpen] = useState(false);
  const [when, setWhen] = useState("");
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState("");
  const [captureCount, setCaptureCount] = useState<number | null>(null);
  const drop = product.drop;
  const isUpcoming = !!drop?.isUpcoming;

  const loadCount = useCallback(async () => {
    try {
      const token = await getToken();
      const r = await getProductDrop(token, product.id);
      setCaptureCount(r.captureCount);
    } catch { /* count is a nicety — the controls still work without it */ }
  }, [getToken, product.id]);

  useEffect(() => { if (open && isUpcoming) loadCount(); }, [open, isUpcoming, loadCount]);

  const schedule = async () => {
    setErr("");
    if (!when) { setErr(i18n.t("storeDashboard.pickDropDateAndTime")); return; }
    const moment = new Date(when);
    if (!Number.isFinite(moment.getTime()) || moment.getTime() <= Date.now()) {
      setErr(i18n.t("storeDashboard.dropHasToBeIn"));
      return;
    }
    setBusy(true);
    try {
      const token = await getToken();
      await scheduleProductDrop(token, product.id, moment.toISOString());
      setOpen(false);
      onChanged();
    } catch (e) {
      setErr(plainErrorText(e, i18n.t("storeDashboard.couldnTScheduleThisDrop")));
    } finally {
      setBusy(false);
    }
  };

  const cancel = async () => {
    setErr("");
    setBusy(true);
    try {
      const token = await getToken();
      await cancelProductDrop(token, product.id);
      setOpen(false);
      onChanged();
    } catch (e) {
      setErr(plainErrorText(e, i18n.t("storeDashboard.couldnTCancelThisDrop")));
    } finally {
      setBusy(false);
    }
  };

  const inputCls = "w-full rounded-lg border border-white/10 bg-black/40 px-3 py-2 text-sm text-white [color-scheme:dark]";

  return (
    <div className="inline-block text-left align-top">
      <button
        aria-expanded={open}
        onClick={() => setOpen((o) => !o)}
        className={`inline-flex items-center gap-1.5 rounded-full px-3 py-1.5 text-[11px] font-black ${
          isUpcoming
            ? "bg-amber-500/20 text-amber-300"
            : drop
              ? "bg-green-500/15 text-green-300"
              : "border border-white/15 text-white/60 hover:text-white"
        }`}
        title={isUpcoming ? t("storeDashboard.timedDropScheduled") : t("storeDashboard.scheduleTimedDrop")}
      >
        <CalendarClock className="h-3.5 w-3.5" />
        {isUpcoming ? `Drops ${formatDropLocal(drop?.dropAt) ?? ""}` : drop ? t("storeDashboard.dropped") : t("storeDashboard.drop")}
      </button>
      {open && (
        <div className="mt-2 w-64 rounded-xl border border-white/10 bg-[#14100a] p-3 shadow-xl">
          {drop && !isUpcoming ? (
            <p className="text-xs text-white/60"> {t("storeDashboard.thisDropWentLive")}{drop.dropAt ? ` ${formatDropLocal(drop.dropAt)}` : ""} {t("storeDashboard.itSNormalProductNow")} </p>
          ) : (
            <>
              <p className="text-[11px] font-bold text-white/70">
                {isUpcoming ? t("storeDashboard.moveOrCancelDrop") : t("storeDashboard.scheduleTimedDrop")}
              </p>
              <p className="mt-1 text-[11px] leading-relaxed text-white/50"> {t("storeDashboard.untilMomentProductPageIs")} </p>
              {isUpcoming && (
                <p className="mt-2 text-[11px] font-bold text-amber-300">
                  {captureCount === null ? t("storeDashboard.loadingList") : t("storeDashboard.capturecountFanSOnDrop", { captureCount: captureCount, s: captureCount === 1 ? "" : "s" })}
                </p>
              )}
              <input
                type="datetime-local"
                value={when}
                onChange={(e) => setWhen(e.target.value)}
                className={`${inputCls} mt-2`}
                aria-label={t("storeDashboard.dropDateAndTimeYour")}
              />
              <p className="mt-1 text-[10px] text-white/50">{t("storeDashboard.yourLocalTimeFansSee")}</p>
              {err && <p role="alert" className="mt-2 text-[11px] font-bold text-red-400">{err}</p>}
              <div className="mt-3 flex gap-2">
                <button
                  onClick={schedule}
                  disabled={busy}
                  className="rounded-full bg-gradient-to-b from-[#e8c547] to-[#b8860b] px-4 py-1.5 text-xs font-black text-black hover:brightness-110 disabled:opacity-60"
                >
                  {busy ? t("storeDashboard.saving") : isUpcoming ? t("storeDashboard.moveDrop") : t("storeDashboard.scheduleDrop")}
                </button>
                {isUpcoming && (
                  <button
                    onClick={cancel}
                    disabled={busy}
                    className="rounded-full border border-red-400/40 px-3 py-1.5 text-xs font-bold text-red-300 hover:bg-red-400/10 disabled:opacity-60"
                  > {t("storeDashboard.cancelDrop")} </button>
                )}
              </div>
            </>
          )}
        </div>
      )}
    </div>
  );
}

/* ── Products tab ────────────────────────────────────────────────────── */
/* ── Office Hours availability editor (#167) ──────────────────────────
   The seller's weekly grid for the one VB-priced service shape: one
   window per weekday in the creator's own timezone, exactly the
   shape the booking rail consumes (lib/office-hours converts both
   ways; saving validates through availabilityFromForm, so a grid the
   server would call unbookable never leaves this form). Shared by
   the create form and the per-product row editor. */
function AvailabilityWindowsEditor({ form, onChange, disabled }: {
  form: AvailabilityForm;
  onChange: (f: AvailabilityForm) => void;
  disabled?: boolean;
}) {
  const { t, i18n } = useTranslation();
  const inputCls = "rounded-lg border border-white/10 bg-black/40 px-2 py-1.5 text-sm text-white disabled:opacity-40";
  const setDay = (weekday: number, patch: Partial<AvailabilityForm["days"][number]>) =>
    onChange({ ...form, days: form.days.map((d) => (d.weekday === weekday ? { ...d, ...patch } : d)) });
  return (
    <div>
      <p className="text-xs font-bold text-white/70">{t("officeHours.availabilityTitle", { defaultValue: "Weekly availability" })}</p>
      <label className="mt-2 flex items-center gap-2 text-xs text-white/50">
        {t("officeHours.timezoneLabel", { defaultValue: "Time zone" })}
        <input
          aria-label={t("officeHours.timezoneLabel", { defaultValue: "Time zone" })}
          value={form.timezone}
          onChange={(e) => onChange({ ...form, timezone: e.target.value })}
          disabled={disabled}
          className={`${inputCls} w-56`}
        />
      </label>
      <div className="mt-2 space-y-1.5">
        {form.days.map((day) => (
          <div key={day.weekday} className="flex flex-wrap items-center gap-2 text-sm">
            <label className="flex w-24 cursor-pointer items-center gap-2 text-white/70">
              <input
                type="checkbox"
                checked={day.on}
                onChange={(e) => setDay(day.weekday, { on: e.target.checked })}
                disabled={disabled}
                className="h-4 w-4 accent-amber-400"
              />
              {weekdayShortLabel(day.weekday, i18n.language)}
            </label>
            <input
              type="time"
              aria-label={`${weekdayShortLabel(day.weekday, i18n.language)} ${t("officeHours.fromLabel", { defaultValue: "From" })}`}
              value={day.start}
              onChange={(e) => setDay(day.weekday, { start: e.target.value })}
              disabled={disabled || !day.on}
              className={inputCls}
            />
            <span className="text-white/50">{t("officeHours.toLabel", { defaultValue: "To" })}</span>
            <input
              type="time"
              aria-label={`${weekdayShortLabel(day.weekday, i18n.language)} ${t("officeHours.toLabel", { defaultValue: "To" })}`}
              value={day.end}
              onChange={(e) => setDay(day.weekday, { end: e.target.value })}
              disabled={disabled || !day.on}
              className={inputCls}
            />
          </div>
        ))}
      </div>
    </div>
  );
}

function ProductsTab({ slug, onChanged }: { slug: string; onChanged: () => void }) {
  const isLight = useIsLightTheme();
  const { t } = useTranslation();
  const getToken = useToken();
  const { user, getAccessToken } = useAuth();
  const ownerUserId = user?.id ?? "";
  const { gateStars: stars } = useUserMode();
  const [products, setProducts] = useState<StoreProductDTO[] | null>(null);
  /* Product-list load failures are NOT "your shelves are empty" — they
     get their own error state with a retry, scoped to the list only
     (the header and create form above stay usable). The empty state
     renders ONLY for a successful load with zero products. */
  const [loadError, setLoadError] = useState(false);
  const [retryNonce, setRetryNonce] = useState(0);
  const [showForm, setShowForm] = useState(false);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState("");
  const [form, setForm] = useState({
    kind: "digital" as StoreProductKind,
    title: "",
    description: "",
    priceDollars: "",
    compareAtDollars: "",
    inventory: "-1",
    mediaUrl: "",
    mediaAlt: "",
    relatedLabel: "",
    relatedUrl: "",
    durationMin: "",
    location: "",
    calendarLink: "",
    eventId: "",
    /* #16 affiliates: fan-resale switch + my chosen commission %. */
    affiliatesEnabled: false,
    affiliatePct: "",
    /* kind='gift_card': seller-set amounts, comma-separated dollars. */
    denominations: "25, 50, 100",
    /* Office Hours (#167): the VB-priced 1:1 session shape — its own
       price field, because the dollar price is NOT used for it. */
    officeHours: false,
    ohPriceVb: "",
    /* Product pre-orders (Stack 20 item 1): sell a digital product
       before release day — charged at order, delivered at release. */
    isPreorder: false,
    preorderRelease: "",
    preorderProof: false,
  });
  /* The create form's Office Hours weekly grid (creator-local). */
  const [ohAvailability, setOhAvailability] = useState<AvailabilityForm>(() => emptyAvailabilityForm(browserTimeZone()));

  const load = useCallback(async () => {
    setLoadError(false);
    try {
      const r = await listProducts(slug);
      setProducts(r.products);
    } catch {
      setLoadError(true);
    }
  }, [slug]);

  useEffect(() => { load(); }, [load, retryNonce]);

  const aiStartingPrice = () => {
    const starting = KIND_STARTING_PRICE[form.kind as keyof typeof KIND_STARTING_PRICE] as number | undefined;
    if (starting === undefined) return; /* courses: priced by the creator in the Course Builder, never suggested */
    setForm((f) => ({ ...f, priceDollars: (starting / 100).toFixed(2) }));
  };

  const submit = async () => {
    setErr("");
    if (!form.title.trim()) { setErr(i18n.t("storeDashboard.giveItTitle")); return; }
    const cents = dollarsToCents(form.priceDollars);
    /* Office Hours (#167): a service sold in Visual Bucs — the dollar
       price field does not apply to it at all (price_cents stays 0 by
       design), so it skips the dollars check and validates its own
       three facts instead: a session length, a whole VB price, and a
       bookable weekly grid. */
    const ohOn = form.kind === "service" && form.officeHours;
    if (ohOn) {
      const dur = parseInt(form.durationMin, 10);
      if (!Number.isInteger(dur) || dur < 1) { setErr(t("officeHours.needDuration", { defaultValue: "Set the session length first — Office Hours need a duration." })); return; }
      const vb = Number(form.ohPriceVb);
      if (!Number.isInteger(vb) || vb < 1 || vb > 1_000_000) { setErr(t("officeHours.needPrice", { defaultValue: "Set the price in Visual Bucs — a whole number above zero." })); return; }
      if (!availabilityFromForm(ohAvailability)) { setErr(t("officeHours.needAvailability", { defaultValue: "Turn on at least one day, with an end time after its start time." })); return; }
    }
    /* $0 is a real price here: a free lead magnet (0190) — fans claim
       it with their email instead of checking out. Negative isn't.
       Gift cards skip this: their price IS their amounts list (the
       server sets the listing price to the smallest denomination). */
    if (!ohOn && form.kind !== "gift_card" && (!Number.isFinite(cents) || cents < 0)) { setErr(i18n.t("storeDashboard.setPrice0MakesIt")); return; }
    /* #16: the commission is the creator's own number — required when
       affiliates are on, never invented. */
    let affiliateBps: number | null = null;
    if (form.affiliatesEnabled) {
      const pct = Number(form.affiliatePct);
      if (!Number.isFinite(pct) || pct <= 0 || pct > 100) { setErr(i18n.t("storeDashboard.setCommissionYouLlPay")); return; }
      affiliateBps = Math.round(pct * 100);
    }
    /* #36: co-seller splits — the sellers' own percentages, validated
       by the same contract the server enforces (lib/splits-editor);
       the payload is owner-first with the derived owner share, or
       null when the product is solo. */
    const splitCheck = validateSplitsDraft(ownerUserId, splitDrafts);
    if (!splitCheck.ok) { setErr(splitsErrorText(splitCheck.reason)); return; }
    setBusy(true);
    try {
      const token = await getToken();
      const input: CreateProductInput = {
        kind: form.kind,
        title: form.title.trim(),
        description: form.description.trim(),
        /* Gift cards: placeholder 0 — the server sets the real listing
           price from the amounts list (smallest denomination).
           Office Hours: 0 by design — its price is price_vb. */
        priceCents: ohOn || form.kind === "gift_card" ? 0 : cents,
        compareAtCents: ohOn ? null : form.compareAtDollars ? dollarsToCents(form.compareAtDollars) : null,
        inventory: form.kind === "digital" || form.kind === "download" ? -1 : parseInt(form.inventory, 10) || -1,
        mediaUrls: form.mediaUrl.trim() ? [form.mediaUrl.trim()] : [],
        mediaAltTexts: form.mediaUrl.trim() && form.mediaAlt.trim() ? [form.mediaAlt.trim()] : [],
        relatedLinks: form.relatedLabel.trim() && form.relatedUrl.trim()
          ? [{ label: form.relatedLabel.trim(), url: form.relatedUrl.trim() }] : [],
        serviceDetails: form.kind === "service" ? (ohOn ? {
          duration_min: parseInt(form.durationMin, 10),
          location: form.location.trim() || undefined,
          booking_calendar_link: form.calendarLink.trim() || undefined,
          office_hours: true,
          price_vb: Number(form.ohPriceVb),
          booking_enabled: true,
          availability: availabilityFromForm(ohAvailability) ?? undefined,
        } : {
          duration_min: form.durationMin ? parseInt(form.durationMin, 10) : undefined,
          location: form.location.trim() || undefined,
          booking_calendar_link: form.calendarLink.trim() || undefined,
        }) : null,
        eventId: form.kind === "ticket" && form.eventId.trim() ? form.eventId.trim() : null,
        giftCardDenominationsCents: form.kind === "gift_card"
          ? form.denominations.split(",").map((s) => dollarsToCents(s.trim())).filter((c) => Number.isFinite(c) && c > 0)
          : null,
        isActive: true,
        affiliateEnabled: form.affiliatesEnabled,
        affiliateCommissionBps: affiliateBps,
        /* Product pre-orders (Stack 20 item 1 + 0348 made-to-order):
           digital kinds charge at order; kind 'merch' pre-orders only
           as made-to-order with the design-proof step — the server
           validates the set (future release required). */
        isPreorder: (form.kind === "digital" || form.kind === "download" || form.kind === "merch") ? form.isPreorder : false,
        preorderReleaseAt: (form.kind === "digital" || form.kind === "download" || form.kind === "merch") && form.isPreorder && form.preorderRelease
          ? new Date(form.preorderRelease).toISOString()
          : null,
        preorderProofRequired: form.kind === "merch" && form.isPreorder ? form.preorderProof : false,
        /* The splits key rides only when it sets a split — on the
           server an explicit null is a (clearing) write, and any
           splits write pre-migration answers 503; a solo product's
           create must never carry it. */
        ...(splitsPayload(ownerUserId, splitDrafts) !== null
          ? { splits: splitsPayload(ownerUserId, splitDrafts) }
          : {}),
      };
      if (form.kind === "gift_card" && (!input.giftCardDenominationsCents || input.giftCardDenominationsCents.length === 0)) {
        setErr(i18n.t("storeDashboard.giftCardsNeedAmountsList"));
        setBusy(false);
        return;
      }
      await createProduct(token, input);
      setShowForm(false);
      setForm({ kind: "digital", title: "", description: "", priceDollars: "", compareAtDollars: "", inventory: "-1", mediaUrl: "", mediaAlt: "", relatedLabel: "", relatedUrl: "", durationMin: "", location: "", calendarLink: "", eventId: "", affiliatesEnabled: false, affiliatePct: "", denominations: "25, 50, 100", officeHours: false, ohPriceVb: "", isPreorder: false, preorderRelease: "", preorderProof: false });
      setOhAvailability(emptyAvailabilityForm(browserTimeZone()));
      setSplitDrafts([]);
      await load();
      onChanged();
    } catch (e) {
      setErr(plainErrorText(e, i18n.t("storeDashboard.couldnTCreateThatProduct")));
    } finally {
      setBusy(false);
    }
  };

  const setInventory = async (p: StoreProductDTO, inv: number) => {
    try {
      const token = await getToken();
      await updateProduct(token, p.id, { inventory: inv });
      await load();
      onChanged();
    } catch { /* inventory stepper never hard-fails the page */ }
  };

  const toggleActive = async (p: StoreProductDTO) => {
    try {
      const token = await getToken();
      if (p.isActive) await deactivateProduct(token, p.id);
      else await updateProduct(token, p.id, { isActive: true } as Partial<CreateProductInput>);
      await load();
      onChanged();
    } catch { /* noop */ }
  };

  /* ── Order bump editor (feature #13) ────────────────────────────────
     One add-on per product: another of the seller's own products, at
     its price or a seller-set % off. The server re-validates and
     re-prices everything at checkout — this editor only sets the
     attachment. */
  const [bumpEditId, setBumpEditId] = useState<string | null>(null);
  /* #36: co-seller splits — the create form's drafts + which product
     row's split editor is open. */
  const [splitDrafts, setSplitDrafts] = useState<SplitCoSellerDraft[]>([]);
  const [splitsEditId, setSplitsEditId] = useState<string | null>(null);
  const [bumpTargetId, setBumpTargetId] = useState("");
  const [bumpPercentOff, setBumpPercentOff] = useState("0");
  const [bumpBusy, setBumpBusy] = useState(false);
  const [bumpErr, setBumpErr] = useState("");
  const [bumpMsg, setBumpMsg] = useState("");

  const openBumpEditor = (p: StoreProductDTO) => {
    setBumpErr("");
    setBumpMsg("");
    if (bumpEditId === p.id) { setBumpEditId(null); return; }
    setBumpEditId(p.id);
    setBumpTargetId(p.bumpConfig?.bumpProductId ?? "");
    setBumpPercentOff(String(p.bumpConfig?.percentOff ?? 0));
  };

  const saveBump = async (p: StoreProductDTO) => {
    setBumpErr("");
    setBumpMsg("");
    if (!bumpTargetId) { setBumpErr(i18n.t("storeDashboard.pickAddOnProductFirst")); return; }
    const pct = Math.max(0, Math.min(90, Math.floor(Number(bumpPercentOff) || 0)));
    setBumpBusy(true);
    try {
      const token = await getToken();
      const r = await setProductBump(token, p.id, { bumpProductId: bumpTargetId, percentOff: pct });
      await load();
      onChanged();
      setBumpMsg(r.offerLive
        ? i18n.t("storeDashboard.addOnIsLiveBuyers")
        : i18n.t("storeDashboard.savedItGoesLiveWhen"));
    } catch (e) {
      setBumpErr(plainErrorText(e, i18n.t("storeDashboard.couldnTSaveAddOn")));
    } finally {
      setBumpBusy(false);
    }
  };

  const removeBump = async (p: StoreProductDTO) => {
    setBumpErr("");
    setBumpMsg("");
    setBumpBusy(true);
    try {
      const token = await getToken();
      await setProductBump(token, p.id, { bumpProductId: null });
      await load();
      onChanged();
      setBumpEditId(null);
    } catch (e) {
      setBumpErr(plainErrorText(e, i18n.t("storeDashboard.couldnTRemoveAddOn")));
    } finally {
      setBumpBusy(false);
    }
  };

  /* ── Office Hours row editor (#167) ────────────────────────────────
     Turn an existing service into an Office Hours session (or back).
     PATCH replaces service_details WHOLESALE server-side, so the
     save always sends the full merged object — the product's other
     service fields (location, notes, …) ride along untouched. */
  const [ohEditId, setOhEditId] = useState<string | null>(null);
  const [ohEnabled, setOhEnabled] = useState(false);
  const [ohPriceVb, setOhPriceVb] = useState("");
  const [ohDuration, setOhDuration] = useState("");
  const [ohGrid, setOhGrid] = useState<AvailabilityForm>(() => emptyAvailabilityForm(browserTimeZone()));
  const [ohBusy, setOhBusy] = useState(false);
  const [ohErr, setOhErr] = useState("");
  const [ohMsg, setOhMsg] = useState("");

  const openOhEditor = (p: StoreProductDTO) => {
    setOhErr("");
    setOhMsg("");
    if (ohEditId === p.id) { setOhEditId(null); return; }
    setOhEditId(p.id);
    const sd = p.serviceDetails;
    setOhEnabled(isOfficeHoursFlagged(sd));
    setOhPriceVb(sd?.price_vb ? String(sd.price_vb) : "");
    setOhDuration(sd?.duration_min ? String(sd.duration_min) : "");
    setOhGrid(availabilityFormFrom(sd?.availability, browserTimeZone()));
  };

  const saveOh = async (p: StoreProductDTO) => {
    setOhErr("");
    setOhMsg("");
    const base: ServiceDetails = { ...(p.serviceDetails ?? {}) };
    let merged: ServiceDetails;
    if (!ohEnabled) {
      /* Off is the flag alone: the rail ignores a stored price while
         the flag is off, so the seller's last price survives the
         toggle and comes back if they re-enable. */
      merged = { ...base, office_hours: false };
    } else {
      const dur = parseInt(ohDuration, 10);
      if (!Number.isInteger(dur) || dur < 1) { setOhErr(t("officeHours.needDuration", { defaultValue: "Set the session length first — Office Hours need a duration." })); return; }
      const vb = Number(ohPriceVb);
      if (!Number.isInteger(vb) || vb < 1 || vb > 1_000_000) { setOhErr(t("officeHours.needPrice", { defaultValue: "Set the price in Visual Bucs — a whole number above zero." })); return; }
      const availability = availabilityFromForm(ohGrid);
      if (!availability) { setOhErr(t("officeHours.needAvailability", { defaultValue: "Turn on at least one day, with an end time after its start time." })); return; }
      merged = { ...base, duration_min: dur, office_hours: true, price_vb: vb, booking_enabled: true, availability };
    }
    setOhBusy(true);
    try {
      const token = await getToken();
      await updateProduct(token, p.id, { serviceDetails: merged } as Partial<CreateProductInput>);
      await load();
      onChanged();
      setOhMsg(ohEnabled
        ? t("officeHours.savedOnNote", { defaultValue: "Office Hours are on — fans can book this session." })
        : t("officeHours.savedOffNote", { defaultValue: "Office Hours are off for this service." }));
    } catch (e) {
      setOhErr(plainErrorText(e, t("officeHours.saveError", { defaultValue: "Couldn't save Office Hours." })));
    } finally {
      setOhBusy(false);
    }
  };

  const inputCls = "w-full rounded-lg border border-white/10 bg-black/40 px-3 py-2 text-sm text-white placeholder:text-white/50";

  return (
    <div>
      <div className="mb-4 flex items-center justify-between">
        <p className="text-xs text-white/50"> {t("storeDashboard.playingAt")} <span className="font-bold text-primary">{stars}★ {levelInfo(stars).rank}</span> —{" "}
          {stars <= 1 ? t("storeDashboard.deadSimpleTitlePriceThy")
            : stars <= 3 ? t("storeDashboard.guidedModeKindsDescriptionsDiscount")
            : t("storeDashboard.fullCommerceControlInventoryCompare")}
        </p>
        <button aria-expanded={showForm}
          onClick={() => setShowForm((s) => !s)}
          className="inline-flex items-center gap-1.5 rounded-full bg-gradient-to-b from-[#e8c547] to-[#b8860b] px-4 py-2 text-xs font-black text-black hover:brightness-110"
        >
          <Plus className="h-3.5 w-3.5" /> {t("storeDashboard.newProduct")} </button>
      </div>

      {showForm && (
        <div className="mb-6 rounded-2xl border border-primary/30 bg-[#14100a] p-5">
          <h3 className="mb-1 text-base font-black text-white">{t("storeDashboard.listItPriceItGet")}</h3>
          <p className="mb-4 text-[11px] text-white/50">
            {stars <= 1
              ? t("storeDashboard.streetPunkModeJustTitle")
              : t("storeDashboard.fillWhatYouWantAdvanced")}
          </p>
          {err && <p className="mb-3 flex items-center gap-2 text-xs text-red-400"><AlertCircle className="h-4 w-4" />{err}</p>}

          {/* 1★: title + price only */}
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <input aria-label={t("storeDashboard.productTitle")} value={form.title} onChange={(e) => setForm({ ...form, title: e.target.value })} placeholder={t("storeDashboard.productTitleEGMidnight")} className={inputCls} />
            <div className="flex gap-2">
              <input aria-label={t("storeDashboard.priceInDollars")} value={form.priceDollars} onChange={(e) => setForm({ ...form, priceDollars: e.target.value })} placeholder={t("storeDashboard.price")} inputMode="decimal" className={inputCls} />
              <button onClick={aiStartingPrice} title={t("storeDashboard.letThyCheatCodeSuggest")} className="shrink-0 rounded-lg border border-primary/40 bg-primary/10 px-3 text-xs font-bold text-primary hover:bg-primary/20"> {t("storeDashboard.priceIt")} </button>
            </div>
          </div>
          <p className="mt-2 text-[11px] text-white/50"> {t("storeDashboard.setPriceTo0And")} <span className="font-bold text-primary">{t("storeDashboard.freeLeadMagnet")}</span> {t("storeDashboard.fansClaimItWithTheir")} </p>

          {/* 2-3★: guided */}
          <div className="mt-3 grid grid-cols-1 gap-3 sm:grid-cols-2" data-min-stars="2">
            <select aria-label={t("storeDashboard.productType")} value={form.kind} onChange={(e) => setForm({ ...form, kind: e.target.value as StoreProductKind })} className={inputCls}>
              {/* 'course' is not listed here on purpose: a course needs
                  a curriculum, so it is created in the Course Builder
                  docked below this tab — never as a bare product. */}
              {(Object.keys(KIND_LABELS) as StoreProductKind[]).filter((k) => k !== "course").map((k) => (
                <option key={k} value={k}>{KIND_EMOJI[k]} {KIND_LABELS[k]}</option>
              ))}
            </select>
            <input aria-label={t("storeDashboard.productDescription")} value={form.description} onChange={(e) => setForm({ ...form, description: e.target.value })} placeholder={t("storeDashboard.oneLinePitchOptional")} className={inputCls} />
          </div>

          {/* 4★+: full commerce control */}
          <div data-min-stars="4">
            <div className="mt-3 grid grid-cols-1 gap-3 sm:grid-cols-3">
              <input aria-label={t("storeDashboard.compareAtPriceInDollars")} value={form.compareAtDollars} onChange={(e) => setForm({ ...form, compareAtDollars: e.target.value })} placeholder={t("storeDashboard.compareAtSaleAnchor")} inputMode="decimal" className={inputCls} />
              <input aria-label={t("storeDashboard.inventory")} value={form.inventory} onChange={(e) => setForm({ ...form, inventory: e.target.value })} placeholder={t("storeDashboard.inventory1Unlimited")} inputMode="numeric" className={inputCls} />
              <input aria-label={t("storeDashboard.coverImageURL")} value={form.mediaUrl} onChange={(e) => setForm({ ...form, mediaUrl: e.target.value })} placeholder={t("storeDashboard.coverImageURL")} className={inputCls} />
            </div>
            {/* #29 cover accessibility description */}
            <AltTextField
              compact
              imageUrl={form.mediaUrl.trim() || null}
              value={form.mediaAlt}
              onChange={(v) => setForm({ ...form, mediaAlt: v })}
              label={t("storeDashboard.describeCoverImageForScreen")}
              context={form.title || undefined}
            />
            <div className="mt-3 grid grid-cols-1 gap-3 sm:grid-cols-2">
              <input aria-label={t("storeDashboard.relatedLinkLabel")} value={form.relatedLabel} onChange={(e) => setForm({ ...form, relatedLabel: e.target.value })} placeholder={t("storeDashboard.relatedLinkLabelEG")} className={inputCls} />
              <input aria-label={t("storeDashboard.relatedLinkURL")} value={form.relatedUrl} onChange={(e) => setForm({ ...form, relatedUrl: e.target.value })} placeholder={t("storeDashboard.relatedLinkURLEG")} className={inputCls} />
            </div>
            {form.kind === "service" && (
              <div className="mt-3 grid grid-cols-1 gap-3 sm:grid-cols-3">
                <input aria-label={t("storeDashboard.durationInMinutes")} value={form.durationMin} onChange={(e) => setForm({ ...form, durationMin: e.target.value })} placeholder={t("storeDashboard.durationMin")} inputMode="numeric" className={inputCls} />
                <input aria-label={t("storeDashboard.location")} value={form.location} onChange={(e) => setForm({ ...form, location: e.target.value })} placeholder={t("storeDashboard.location")} className={inputCls} />
                <input aria-label={t("storeDashboard.bookingCalendarLink")} value={form.calendarLink} onChange={(e) => setForm({ ...form, calendarLink: e.target.value })} placeholder={t("storeDashboard.bookingCalendarLinkStub")} className={inputCls} />
              </div>
            )}
            {/* Office Hours (#167): the VB-priced session shape, docked
                in the service section of this same form — its price is
                Visual Bucs, its calendar is the grid below, and the
                dollar price above is ignored for it. */}
            {form.kind === "service" && (
              <div className="mt-3 rounded-xl border border-white/10 bg-black/30 p-4">
                <label className="flex cursor-pointer items-center gap-3">
                  <input
                    type="checkbox"
                    checked={form.officeHours}
                    onChange={(e) => setForm({ ...form, officeHours: e.target.checked })}
                    className="h-4 w-4 accent-amber-400"
                  />
                  <span className="text-sm font-bold text-white">{t("officeHours.sellerToggle", { defaultValue: "Office Hours — 1:1 sessions" })}</span>
                </label>
                <p className="mt-1 text-[11px] text-white/50">
                  {t("officeHours.sellerBlurb", { defaultValue: "Fans pick a time from your availability and pay in Visual Bucs — the dollar price isn't used for Office Hours. The session happens as a video call in your Messages." })}
                </p>
                {form.officeHours && (
                  <div className="mt-3 space-y-3">
                    <label className="flex items-center gap-2 text-xs text-white/50">
                      {t("officeHours.priceVbLabel", { defaultValue: "Price (Visual Bucs)" })}
                      <input
                        aria-label={t("officeHours.priceVbLabel", { defaultValue: "Price (Visual Bucs)" })}
                        value={form.ohPriceVb}
                        onChange={(e) => setForm({ ...form, ohPriceVb: e.target.value })}
                        placeholder="500"
                        inputMode="numeric"
                        className="w-28 rounded-lg border border-white/10 bg-black/40 px-3 py-2 text-sm text-white"
                      />
                    </label>
                    <AvailabilityWindowsEditor form={ohAvailability} onChange={setOhAvailability} disabled={busy} />
                  </div>
                )}
              </div>
            )}
            {form.kind === "ticket" && (
              <div className="mt-3">
                <input aria-label={t("storeDashboard.eventID")} value={form.eventId} onChange={(e) => setForm({ ...form, eventId: e.target.value })} placeholder={t("storeDashboard.eventIDFromYourShows")} className={inputCls} />
                <p className="mt-1 text-[10px] text-white/50">{t("storeDashboard.ticketSalesCreateEventRSVP")}</p>
              </div>
            )}
            {form.kind === "gift_card" && (
              <div className="mt-3">
                <input aria-label={t("storeDashboard.amountsFansCanPickE")} value={form.denominations} onChange={(e) => setForm({ ...form, denominations: e.target.value })} placeholder={t("storeDashboard.amountsFansCanPickE")} className={inputCls} />
                <p className="mt-1 text-[10px] text-white/50"> {t("storeDashboard.youSetAmounts5500")} </p>
              </div>
            )}
          </div>

          {/* Product pre-orders (Stack 20 item 1) — docked in the product
              form for digital kinds: charged at order, delivered at release. */}
          {(form.kind === "digital" || form.kind === "download") && (
            <div className="mt-4 rounded-xl border border-white/10 bg-black/30 p-4">
              <label className="flex cursor-pointer items-center gap-3">
                <input
                  type="checkbox"
                  checked={form.isPreorder}
                  onChange={(e) => setForm({ ...form, isPreorder: e.target.checked })}
                  className="h-4 w-4 accent-amber-400"
                  data-testid="preorder-toggle"
                />
                <span className="text-sm font-bold text-white">{t("myShop.preorderToggle")}</span>
              </label>
              <p className="mt-1 text-[11px] text-white/50">{t("myShop.preorderHelp")}</p>
              {form.isPreorder && (
                <div className="mt-3">
                  <label htmlFor={t("storeDashboard.storePreorderRelease")} className="text-xs font-semibold text-white/50">{t("myShop.preorderReleaseLabel")}</label>
                  <input
                    id="store-preorder-release"
                    type="datetime-local"
                    value={form.preorderRelease}
                    onChange={(e) => setForm({ ...form, preorderRelease: e.target.value })}
                    className="mt-1 w-full rounded-lg border border-white/10 bg-black/40 px-3 py-2 text-sm text-white"
                    data-testid="preorder-release"
                  />
                </div>
              )}
            </div>
          )}

          {/* Made-to-order pre-orders (0348) — merch kind: reserve with
              no charge, the buyer's design-proof approval pays. */}
          {form.kind === "merch" && (
            <div className="mt-4 rounded-xl border border-white/10 bg-black/30 p-4">
              <label className="flex cursor-pointer items-center gap-3">
                <input
                  type="checkbox"
                  checked={form.isPreorder}
                  onChange={(e) => setForm({ ...form, isPreorder: e.target.checked, preorderProof: e.target.checked ? true : form.preorderProof })}
                  className="h-4 w-4 accent-amber-400"
                  data-testid="preorder-toggle-physical"
                />
                <span className="text-sm font-bold text-white">{t("myShop.preorderToggle")}</span>
              </label>
              <p className="mt-1 text-[11px] text-white/50">{t("myShop.preorderProofHelp")}</p>
              {form.isPreorder && (
                <div className="mt-3 space-y-3">
                  <label className="flex cursor-pointer items-center gap-3">
                    <input
                      type="checkbox"
                      checked={form.preorderProof}
                      onChange={(e) => setForm({ ...form, preorderProof: e.target.checked })}
                      className="h-4 w-4 accent-amber-400"
                      data-testid="preorder-proof-toggle"
                    />
                    <span className="text-sm font-bold text-white">{t("myShop.preorderProofToggle")}</span>
                  </label>
                  <div>
                    <label htmlFor={t("storeDashboard.storePreorderReleasePhysical")} className="text-xs font-semibold text-white/50">{t("myShop.preorderReleaseLabel")}</label>
                    <input
                      id="store-preorder-release-physical"
                      type="datetime-local"
                      value={form.preorderRelease}
                      onChange={(e) => setForm({ ...form, preorderRelease: e.target.value })}
                      className="mt-1 w-full rounded-lg border border-white/10 bg-black/40 px-3 py-2 text-sm text-white"
                      data-testid="preorder-release-physical"
                    />
                  </div>
                </div>
              )}
            </div>
          )}

          {/* #16: Creator Product Affiliates — docked in the product form. */}
          <div className="mt-4 rounded-xl border border-white/10 bg-black/30 p-4">
            <label className="flex cursor-pointer items-center gap-3">
              <input
                type="checkbox"
                checked={form.affiliatesEnabled}
                onChange={(e) => setForm({ ...form, affiliatesEnabled: e.target.checked })}
                className="h-4 w-4 accent-amber-400"
              />
              <span className="text-sm font-bold text-white">{t("storeDashboard.letFansResellThisProduct")}</span>
            </label>
            <p className="mt-1 text-[11px] text-white/50"> {t("storeDashboard.fansGrabShareLinkFrom")} <em>{t("storeDashboard.your")}</em> {t("storeDashboard.cutNeverAddedToBuyer")} </p>
            {form.affiliatesEnabled && (
              <div className="mt-3 flex items-center gap-2">
                <label className="text-xs font-semibold text-white/50">{t("storeDashboard.commissionYouPay")}</label>
                <input aria-label={t("storeDashboard.commissionYouPay")}
                  value={form.affiliatePct}
                  onChange={(e) => setForm({ ...form, affiliatePct: e.target.value })}
                  placeholder="10"
                  inputMode="decimal"
                  className="w-24 rounded-lg border border-white/10 bg-black/40 px-3 py-2 text-sm text-white"
                />
                <span className="text-sm text-white/60">{t("storeDashboard.ofYourCut")}</span>
              </div>
            )}
          </div>

          {/* #36: Co-seller splits — docked in the product form under
              the affiliate block; the shares ride the create payload. */}
          <div className="mt-4">
            <SplitsEditor
              ownerUserId={ownerUserId}
              drafts={splitDrafts}
              onChange={setSplitDrafts}
              getAccessToken={getAccessToken}
              disabled={busy}
            />
          </div>

          <div className="mt-4 flex gap-2">
            <button
              onClick={submit} disabled={busy}
              className="rounded-full bg-gradient-to-b from-[#e8c547] to-[#b8860b] px-5 py-2 text-sm font-black text-black hover:brightness-110 disabled:opacity-60"
            >
              {busy ? t("storeDashboard.listing") : t("storeDashboard.listIt")}
            </button>
            <button onClick={() => setShowForm(false)} className="rounded-full border border-white/15 px-4 py-2 text-sm text-white/60"> {t("storeDashboard.cancel")} </button>
          </div>
          <p className="mt-2 text-[10px] text-white/50">{t("storeDashboard.realMoneyListing5Platform")}</p>
        </div>
      )}

      {/* Made-to-order orders + design proofs (0348). */}
      <MadeToOrderSellerPanel />

      {loadError ? (
        <div className={`rounded-2xl border p-10 text-center ${isLight ? "border-[#C9A84C]/50 bg-[#F7ECD2]" : "border-primary/25 bg-zinc-950"}`}>
          <AlertTriangle className="mx-auto h-10 w-10 text-primary" />
          <p className={`mt-3 font-bold ${isLight ? "text-[#2A1E07]" : "text-white"}`}>{t("storeDashboard.couldnTLoadYourProducts")}</p>
          <p className={`mt-1 text-sm ${isLight ? "text-[#6B5B36]" : "text-white/50"}`}> {t("storeDashboard.somethingWentWrongOnOur")} </p>
          <button
            type="button"
            onClick={() => setRetryNonce((n) => n + 1)}
            className="mt-4 inline-flex items-center gap-2 rounded-full bg-primary px-6 py-2.5 font-bold text-black hover:brightness-110"
          >
            <RotateCcw className="h-4 w-4" /> {t("storeDashboard.tryAgain")} </button>
        </div>
      ) : !products ? (
        <div className="flex justify-center py-10 text-white/50"><Loader2 className="h-6 w-6 animate-spin" /></div>
      ) : products.length === 0 ? (
        <div>
          <div className="rounded-2xl border border-dashed border-white/15 p-10 text-center">
            <p className="text-sm font-bold text-white/70">{t("storeDashboard.yourShelvesAreEmpty")}</p>
            <p className="mt-1 text-xs text-white/50">{t("storeDashboard.oneProductOnePriceOne")}</p>
          </div>
          <MadeToOrderSellerPanel />
        </div>
      ) : (
        <div className="overflow-x-auto rounded-2xl border border-white/10">
          <table className="w-full min-w-[860px] text-left text-sm">
            <thead>
              <tr className="border-b border-white/10 text-[11px] uppercase tracking-wider text-white/50">
                <th className="px-4 py-3">{t("storeDashboard.product")}</th>
                <th className="px-4 py-3">{t("storeDashboard.kind")}</th>
                <th className="px-4 py-3">{t("storeDashboard.price2")}</th>
                <th className="px-4 py-3" data-min-stars="4">{t("storeDashboard.inventory")}</th>
                <th className="px-4 py-3">{t("storeDashboard.status")}</th>
                <th className="px-4 py-3" data-min-stars="4">{t("storeDashboard.addOn")}</th>
                <th className="px-4 py-3">{t("storeDashboard.affiliates")}</th>
                <th className="px-4 py-3 text-right">{t("storeDashboard.actions")}</th>
              </tr>
            </thead>
            <tbody>
              {products.map((p) => (
                <Fragment key={p.id}>
                <tr className="border-b border-white/[0.06] last:border-0 hover:bg-white/[0.02]">
                  <td className="px-4 py-3">
                    <Link href={p.links.productUrl}>
                      <span className="cursor-pointer font-bold text-white hover:text-primary">{p.title}</span>
                    </Link>
                    <p className="text-[10px] text-white/50">→ {p.links.productUrl}</p>
                  </td>
                  <td className="px-4 py-3 text-xs text-white/60">{KIND_EMOJI[p.kind]} {KIND_LABELS[p.kind]}</td>
                  <td className="px-4 py-3 font-bold text-primary">
                    {isOfficeHoursFlagged(p.serviceDetails) ? (
                      /* Office Hours (#167): priceCents is 0 by design —
                         "FREE / Lead magnet" here would be a lie; the
                         price is Visual Bucs and the badge says so. */
                      <span className="inline-flex items-center gap-1.5">
                        {officeHoursPriceVb(p.serviceDetails) != null ? `${officeHoursPriceVb(p.serviceDetails)} VB` : "—"}
                        <span className="rounded bg-primary/15 px-1.5 py-0.5 text-[10px] font-bold uppercase tracking-wide text-primary">{t("officeHours.rowBadge", { defaultValue: "Office Hours" })}</span>
                      </span>
                    ) : p.priceCents === 0 ? (
                      <span className="inline-flex items-center gap-1.5"> {t("storeDashboard.free")} <span className="rounded bg-primary/15 px-1.5 py-0.5 text-[10px] font-bold uppercase tracking-wide text-primary">{t("storeDashboard.leadMagnet")}</span>
                      </span>
                    ) : (
                      p.price
                    )}
                  </td>
                  <td className="px-4 py-3" data-min-stars="4">
                    {p.unlimited ? (
                      <span className="text-xs text-white/50">{t("storeDashboard.unlimited")}</span>
                    ) : (
                      <span className="inline-flex items-center gap-1">
                        <button aria-label={t("storeDashboard.decrease")} onClick={() => setInventory(p, Math.max(0, p.inventory - 1))} className="rounded border border-white/15 p-1 text-white/60 hover:text-white" title={t("storeDashboard.decrease")}>
                          <Minus className="h-3 w-3" />
                        </button>
                        <span className={`min-w-[3ch] text-center text-xs font-bold ${p.soldOut ? "text-red-400" : "text-white"}`}>
                          {p.inventory}
                        </span>
                        <button aria-label={t("storeDashboard.increase")} onClick={() => setInventory(p, p.inventory + 1)} className="rounded border border-white/15 p-1 text-white/60 hover:text-white" title={t("storeDashboard.increase")}>
                          <Plus className="h-3 w-3" />
                        </button>
                      </span>
                    )}
                    {/* Back-in-stock demand signal (#37): fans who tapped
                        "tell me when it's back" on this sold-out product.
                        Restocking pings every one of them, once. */}
                    {p.soldOut && (p.stockAlertWaiting ?? 0) > 0 && (
                      <p className="mt-1.5 inline-flex items-center gap-1 text-[11px] font-bold text-amber-300">
                        <BellRing className="h-3 w-3" />
                        {p.stockAlertWaiting} {p.stockAlertWaiting === 1 ? "fan" : "fans"} {t("storeDashboard.waitingRestockPingsThem")} </p>
                    )}
                  </td>
                  <td className="px-4 py-3">
                    <button onClick={() => toggleActive(p)} className={`rounded-full px-2.5 py-1 text-[10px] font-black uppercase ${p.isActive ? "bg-green-500/15 text-green-300" : "bg-white/10 text-white/50"}`}>
                      {p.isActive ? t("storeDashboard.live") : t("storeDashboard.draft")}
                    </button>
                  </td>
                  <td className="px-4 py-3" data-min-stars="4">
                    {p.priceCents === 0 ? (
                      <span className="text-[11px] text-white/50">—</span>
                    ) : (
                      <button
                        onClick={() => openBumpEditor(p)}
                        className={`rounded-full border px-2.5 py-1 text-[10px] font-bold ${p.bumpConfig ? "border-primary/50 bg-primary/10 text-primary" : "border-white/15 text-white/50 hover:text-white"}`}
                        title={t("storeDashboard.offerOneOfYourOther")}
                      >
                        {p.bump
                          ? `➕ ${p.bump.title} · ${p.bump.price}`
                          : p.bumpConfig
                            ? t("storeDashboard.setAddOnNotLive")
                            : t("storeDashboard.addOne")}
                      </button>
                    )}
                  </td>
                  <td className="px-4 py-3">
                    <AffiliateCell p={p} getToken={getToken} onChanged={load} />
                    <SplitsCell
                      p={p}
                      open={splitsEditId === p.id}
                      onToggle={() => setSplitsEditId(splitsEditId === p.id ? null : p.id)}
                    />
                    {p.kind === "service" && (
                      <div className="mt-2">
                        <button
                          onClick={() => openOhEditor(p)}
                          className={`rounded-full border px-2.5 py-1 text-[10px] font-black uppercase ${isOfficeHoursFlagged(p.serviceDetails) ? "border-primary/50 bg-primary/10 text-primary" : "border-white/15 text-white/60 hover:border-amber-400/40 hover:text-amber-300"}`}
                          title={t("storeDashboard.sellThisServiceAsOffice")}
                        >
                          <CalendarClock className="mr-1 inline h-3 w-3" />
                          {t("officeHours.editButton", { defaultValue: "Office Hours" })}
                          {isOfficeHoursFlagged(p.serviceDetails) ? t("storeDashboard.on") : ""}
                        </button>
                      </div>
                    )}
                  </td>
                  <td className="px-4 py-3 text-right">
                    <div className="flex items-start justify-end gap-2">
                      <DropControls product={p} getToken={getToken} onChanged={() => { load(); onChanged(); }} />
                      <PromoteButton product={p} />
                    </div>
                  </td>
                </tr>
                {bumpEditId === p.id && (
                  <tr className="border-b border-white/[0.06] bg-white/[0.02]">
                    <td colSpan={7} className="px-4 py-4">
                      <p className="text-xs font-bold text-white">{t("storeDashboard.addOnOfferFor")}{p.title}”</p>
                      <p className="mt-0.5 text-[11px] text-white/50"> {t("storeDashboard.atCheckoutBuyersSeeThis")} </p>
                      <div className="mt-3 flex flex-wrap items-center gap-2">
                        <select
                          value={bumpTargetId}
                          onChange={(e) => setBumpTargetId(e.target.value)}
                          aria-label={t("storeDashboard.addOnProduct")}
                          className="min-w-[220px] flex-1 rounded-lg border border-white/10 bg-black/40 px-3 py-2 text-sm text-white"
                        >
                          <option value="">{t("storeDashboard.pickOneOfYourProducts")}</option>
                          {products.filter((q) => q.id !== p.id && q.priceCents > 0).map((q) => (
                            <option key={q.id} value={q.id}>
                              {q.title} — {q.price}{q.isActive ? "" : t("storeDashboard.draft2")}
                            </option>
                          ))}
                        </select>
                        <label className="inline-flex items-center gap-1.5 text-xs text-white/50"> {t("storeDashboard.off2")} <input
                            value={bumpPercentOff}
                            onChange={(e) => setBumpPercentOff(e.target.value)}
                            inputMode="numeric"
                            aria-label={t("storeDashboard.percentOffAddOn")}
                            className="w-16 rounded-lg border border-white/10 bg-black/40 px-2 py-2 text-sm text-white"
                          />
                        </label>
                        <button
                          onClick={() => saveBump(p)} disabled={bumpBusy}
                          className="rounded-full bg-gradient-to-b from-[#e8c547] to-[#b8860b] px-4 py-2 text-xs font-black text-black hover:brightness-110 disabled:opacity-60"
                        >
                          {bumpBusy ? t("storeDashboard.saving") : t("storeDashboard.saveAddOn")}
                        </button>
                        {p.bumpConfig && (
                          <button
                            onClick={() => removeBump(p)} disabled={bumpBusy}
                            className="rounded-full border border-red-400/40 px-4 py-2 text-xs font-bold text-red-300 hover:bg-red-400/10 disabled:opacity-60"
                          > {t("storeDashboard.remove")} </button>
                        )}
                      </div>
                      {bumpErr && <p className="mt-2 flex items-center gap-2 text-xs text-red-400"><AlertCircle className="h-4 w-4" />{bumpErr}</p>}
                      {bumpMsg && <p className="mt-2 flex items-center gap-2 text-xs text-green-300"><CheckCircle2 className="h-4 w-4" />{bumpMsg}</p>}
                    </td>
                  </tr>
                )}
                {splitsEditId === p.id && (
                  <tr className="border-b border-white/[0.06] bg-white/[0.02]">
                    <td colSpan={7} className="px-4 py-4">
                      <SplitsRowEditor
                        p={p}
                        ownerUserId={ownerUserId}
                        getAccessToken={getAccessToken}
                        onDone={() => { setSplitsEditId(null); load(); onChanged(); }}
                        onCancel={() => setSplitsEditId(null)}
                      />
                    </td>
                  </tr>
                )}
                {ohEditId === p.id && (
                  <tr className="border-b border-white/[0.06] bg-white/[0.02]">
                    <td colSpan={7} className="px-4 py-4">
                      <p className="text-xs font-bold text-white">{t("officeHours.editorTitle", { title: p.title, defaultValue: "Office Hours — {{title}}" })}</p>
                      <p className="mt-0.5 text-[11px] text-white/50">
                        {t("officeHours.sellerBlurb", { defaultValue: "Fans pick a time from your availability and pay in Visual Bucs — the dollar price isn't used for Office Hours. The session happens as a video call in your Messages." })}
                      </p>
                      <label className="mt-3 flex cursor-pointer items-center gap-3">
                        <input
                          type="checkbox"
                          checked={ohEnabled}
                          onChange={(e) => setOhEnabled(e.target.checked)}
                          className="h-4 w-4 accent-amber-400"
                        />
                        <span className="text-sm font-bold text-white">{t("officeHours.sellerToggle", { defaultValue: "Office Hours — 1:1 sessions" })}</span>
                      </label>
                      {ohEnabled && (
                        <div className="mt-3 space-y-3">
                          <div className="flex flex-wrap items-center gap-3">
                            <label className="flex items-center gap-2 text-xs text-white/50">
                              {t("officeHours.priceVbLabel", { defaultValue: "Price (Visual Bucs)" })}
                              <input
                                aria-label={t("officeHours.priceVbLabel", { defaultValue: "Price (Visual Bucs)" })}
                                value={ohPriceVb}
                                onChange={(e) => setOhPriceVb(e.target.value)}
                                placeholder="500"
                                inputMode="numeric"
                                className="w-28 rounded-lg border border-white/10 bg-black/40 px-3 py-2 text-sm text-white"
                              />
                            </label>
                            <label className="flex items-center gap-2 text-xs text-white/50">
                              {t("officeHours.durationMinLabel", { defaultValue: "Session length (minutes)" })}
                              <input
                                aria-label={t("officeHours.durationMinLabel", { defaultValue: "Session length (minutes)" })}
                                value={ohDuration}
                                onChange={(e) => setOhDuration(e.target.value)}
                                placeholder="60"
                                inputMode="numeric"
                                className="w-24 rounded-lg border border-white/10 bg-black/40 px-3 py-2 text-sm text-white"
                              />
                            </label>
                          </div>
                          <AvailabilityWindowsEditor form={ohGrid} onChange={setOhGrid} disabled={ohBusy} />
                        </div>
                      )}
                      <div className="mt-3 flex flex-wrap items-center gap-2">
                        <button
                          onClick={() => saveOh(p)} disabled={ohBusy}
                          className="rounded-full bg-gradient-to-b from-[#e8c547] to-[#b8860b] px-4 py-2 text-xs font-black text-black hover:brightness-110 disabled:opacity-60"
                        >
                          {ohBusy ? t("storeDashboard.saving") : t("officeHours.saveButton", { defaultValue: "Save Office Hours" })}
                        </button>
                        {ohEnabled && isOfficeHoursFlagged(p.serviceDetails) && (
                          <button
                            onClick={() => setOhEnabled(false)} disabled={ohBusy}
                            className="rounded-full border border-red-400/40 px-4 py-2 text-xs font-bold text-red-300 hover:bg-red-400/10 disabled:opacity-60"
                          >
                            {t("officeHours.turnOffButton", { defaultValue: "Turn off Office Hours" })}
                          </button>
                        )}
                        <button
                          onClick={() => setOhEditId(null)}
                          className="rounded-full border border-white/15 px-4 py-2 text-xs text-white/60"
                        > {t("storeDashboard.cancel")} </button>
                      </div>
                      {ohErr && <p className="mt-2 flex items-center gap-2 text-xs text-red-400"><AlertCircle className="h-4 w-4" />{ohErr}</p>}
                      {ohMsg && <p className="mt-2 flex items-center gap-2 text-xs text-green-300"><CheckCircle2 className="h-4 w-4" />{ohMsg}</p>}
                    </td>
                  </tr>
                )}
                </Fragment>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}

/* ── Orders tab ──────────────────────────────────────────────────────── */
function OrdersTab() {
  const { t } = useTranslation();
  const isLight = useIsLightTheme();
  const getToken = useToken();
  const [orders, setOrders] = useState<StoreOrderDTO[] | null>(null);
  const [totals, setTotals] = useState<{ gross: string; fee: string; net: string; platformFeePct: number } | null>(null);
  const [logged, setLogged] = useState<Set<string>>(new Set());
  const [busyId, setBusyId] = useState<string | null>(null);
  /* Orders load failures are NOT "no sales yet" — they get their own
     error state with a retry, scoped to this tab only. The empty state
     renders ONLY for a successful load with zero orders. */
  const [loadError, setLoadError] = useState(false);
  const [retryNonce, setRetryNonce] = useState(0);

  const load = useCallback(async () => {
    setLoadError(false);
    try {
      const token = await getToken();
      const r = await mySales(token);
      setOrders(r.orders);
      setTotals(r.totals);
    } catch {
      setLoadError(true);
    }
  }, [getToken]);

  useEffect(() => { load(); }, [load, retryNonce]);

  const logToTracker = async (o: StoreOrderDTO) => {
    setBusyId(o.id);
    try {
      const token = await getToken();
      await logSaleToTracker(token, o.id);
      setLogged((s) => new Set(s).add(o.id));
    } catch (e) {
      if (e instanceof Error && e.message.includes("already")) setLogged((s) => new Set(s).add(o.id));
    } finally {
      setBusyId(null);
    }
  };

  const confirmBooking = async (o: StoreOrderDTO, confirmed: boolean) => {
    setBusyId(o.id);
    try {
      const token = await getToken();
      await confirmServiceBooking(token, o.id, confirmed);
      await load();
    } finally {
      setBusyId(null);
    }
  };

  if (loadError) {
    return (
      <div className={`rounded-2xl border p-10 text-center ${isLight ? "border-[#C9A84C]/50 bg-[#F7ECD2]" : "border-primary/25 bg-zinc-950"}`}>
        <AlertTriangle className="mx-auto h-10 w-10 text-primary" />
        <p className={`mt-3 font-bold ${isLight ? "text-[#2A1E07]" : "text-white"}`}>{t("storeDashboard.couldnTLoadYourOrders")}</p>
        <p className={`mt-1 text-sm ${isLight ? "text-[#6B5B36]" : "text-white/50"}`}> {t("storeDashboard.somethingWentWrongOnOur2")} </p>
        <button
          type="button"
          onClick={() => setRetryNonce((n) => n + 1)}
          className="mt-4 inline-flex items-center gap-2 rounded-full bg-primary px-6 py-2.5 font-bold text-black hover:brightness-110"
        >
          <RotateCcw className="h-4 w-4" /> {t("storeDashboard.tryAgain")} </button>
      </div>
    );
  }

  if (!orders) return <div className="flex justify-center py-10 text-white/50"><Loader2 className="h-6 w-6 animate-spin" /></div>;

  return (
    <div>
      {totals && (
        <div className="mb-4 flex flex-wrap items-center gap-x-6 gap-y-1 rounded-2xl border border-white/10 bg-white/[0.03] px-5 py-3 text-sm">
          <span className="text-white/50">{t("storeDashboard.gross")} <b className="text-white">{totals.gross}</b></span>
          <span className="text-white/50">{t("storeDashboard.fee")}{totals.platformFeePct}%) <b className="text-white">{totals.fee}</b></span>
          <span className="text-white/50">{t("storeDashboard.yourNet")} <b className="text-primary">{totals.net}</b></span>
        </div>
      )}
      {orders.length === 0 ? (
        <div className="rounded-2xl border border-dashed border-white/15 p-10 text-center">
          <p className="text-sm font-bold text-white/70">{t("storeDashboard.noSalesYetButShelves")}</p>
          <p className="mt-1 text-xs text-white/50">{t("storeDashboard.hitPromoteButtonOnProduct")}</p>
        </div>
      ) : (
        <div className="overflow-x-auto rounded-2xl border border-white/10">
          <table className="w-full min-w-[820px] text-left text-sm">
            <thead>
              <tr className="border-b border-white/10 text-[11px] uppercase tracking-wider text-white/50">
                <th className="px-4 py-3">{t("storeDashboard.order")}</th>
                <th className="px-4 py-3">{t("storeDashboard.gross")}</th>
                <th className="px-4 py-3">{t("storeDashboard.fee2")}</th>
                <th className="px-4 py-3">{t("storeDashboard.yourNet")}</th>
                <th className="px-4 py-3">{t("storeDashboard.fulfillment")}</th>
                <th className="px-4 py-3 text-right">{t("storeDashboard.actions")}</th>
              </tr>
            </thead>
            <tbody>
              {orders.map((o) => (
                <tr key={o.id} className="border-b border-white/[0.06] last:border-0 hover:bg-white/[0.02]">
                  <td className="px-4 py-3">
                    {o.links.productUrl ? (
                      <Link href={o.links.productUrl}><span className="cursor-pointer font-bold text-white hover:text-primary">{o.productTitle}</span></Link>
                    ) : (
                      <span className="font-bold text-white">{o.productTitle}</span>
                    )}
                    <p className="text-[10px] text-white/50">
                      {o.source === "shop"
                        ? <>{t("storeDashboard.shopSale")}{o.shopName ? ` · ${o.shopName}` : ""}</>
                        : <>{KIND_EMOJI[o.productKind as StoreProductKind] ?? "📦"} {o.productKind}</>} · ×{o.quantity}
                      {o.discountCode && <span className="ml-1 rounded bg-primary/15 px-1.5 py-0.5 text-primary">🏷️ {o.discountCode}</span>}
                      {" · "}{new Date(o.createdAt).toLocaleDateString()}
                    </p>
                    {o.lines?.filter((l) => l.role === "bump").map((l) => (
                      <p key={l.productId ?? l.title} className="mt-1 text-[11px] text-primary/90"> {t("storeDashboard.addOn2")} <span className="font-bold">{l.title}</span> — {l.gross}
                        <span className="text-white/50"> {t("storeDashboard.fee3")} {l.platformFee} {t("storeDashboard.youKeep")} {l.net})</span>
                      </p>
                    ))}
                  </td>
                  <td className="px-4 py-3 text-white/80">{o.gross}</td>
                  <td className="px-4 py-3 text-white/50">{o.platformFee}</td>
                  <td className="px-4 py-3 font-black text-primary">{o.net}</td>
                  <td className="max-w-[220px] px-4 py-3 text-[11px] leading-relaxed text-white/50">
                    {o.fulfillmentNote ?? "—"}
                    {o.productKind === "service" && o.status === "completed" && !o.fulfillmentNote?.startsWith(t("storeDashboard.bookingConfirmed")) && !o.fulfillmentNote?.startsWith(t("storeDashboard.bookingDeclined")) && (
                      <span className="mt-1 flex gap-1.5">
                        <button disabled={busyId === o.id} onClick={() => confirmBooking(o, true)} className="rounded-full bg-green-500/20 px-2.5 py-1 text-[10px] font-bold text-green-300 hover:bg-green-500/30"> {t("storeDashboard.confirm")} </button>
                        <button disabled={busyId === o.id} onClick={() => confirmBooking(o, false)} className="rounded-full bg-red-500/20 px-2.5 py-1 text-[10px] font-bold text-red-300 hover:bg-red-500/30"> {t("storeDashboard.decline")} </button>
                      </span>
                    )}
                  </td>
                  <td className="px-4 py-3 text-right">
                    {logged.has(o.id) ? (
                      <span className="inline-flex items-center gap-1 text-[11px] font-bold text-green-400">
                        <Check className="h-3.5 w-3.5" /> {t("storeDashboard.inTracker")} </span>
                    ) : (
                      <button
                        disabled={busyId === o.id}
                        onClick={() => logToTracker(o)}
                        className="inline-flex items-center gap-1 rounded-full border border-white/15 px-3 py-1.5 text-[11px] font-bold text-white/70 hover:border-primary/40 hover:text-white"
                        title={t("storeDashboard.pushThisSaleIntoYour")}
                      >
                        {busyId === o.id ? <Loader2 className="h-3 w-3 animate-spin" /> : <CircleDollarSign className="h-3.5 w-3.5" />} {t("storeDashboard.logToTracker")} </button>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      <p className="mt-3 text-[11px] text-white/50"> {t("storeDashboard.honestMathOnEveryRow")}{totals?.platformFeePct ?? 5}{t("storeDashboard.whatSYoursRealDollars")} </p>
    </div>
  );
}

/* ── Gift cards tab (Stack-100 #3 #26) ───────────────────────────────────
   The seller's stored-value desk: cards sold against this store and
   the outstanding LIABILITY (value sold, not yet spent — held for the
   holder, not the seller's money until redemption), plus the buyer's
   own cards with balance lookup by code and unspent-balance refunds. */
function GiftCardsTab() {
  const { t } = useTranslation();
  const getToken = useToken();
  const [sold, setSold] = useState<Awaited<ReturnType<typeof soldGiftCards>> | null>(null);
  const [mine, setMine] = useState<{ bought: GiftCardDTO[]; received: GiftCardDTO[] } | null>(null);
  const [loadError, setLoadError] = useState(false);
  const [lookupCode, setLookupCode] = useState("");
  const [lookup, setLookup] = useState<{ balance: string; status: string; store: string } | null>(null);
  const [lookupError, setLookupError] = useState<string | null>(null);
  const [refundMsg, setRefundMsg] = useState<string | null>(null);
  const [refunding, setRefunding] = useState<string | null>(null);

  const load = useCallback(async () => {
    setLoadError(false);
    try {
      const token = await getToken();
      const [s, m] = await Promise.all([
        soldGiftCards(token).catch(() => null),
        myGiftCards(token).catch(() => null),
      ]);
      if (!s && !m) { setLoadError(true); return; }
      setSold(s);
      setMine(m);
    } catch {
      setLoadError(true);
    }
  }, [getToken]);

  useEffect(() => { load(); }, [load]);

  const doLookup = async () => {
    setLookup(null);
    setLookupError(null);
    try {
      const r = await giftCardBalance(lookupCode.trim());
      setLookup({ balance: r.card.balance, status: r.card.status, store: r.store?.name ?? i18n.t("storeDashboard.thisStore") });
    } catch (e) {
      setLookupError(plainErrorText(e, i18n.t("storeDashboard.couldnTCheckThatCard")));
    }
  };

  const doRefund = async (card: GiftCardDTO) => {
    setRefunding(card.id);
    setRefundMsg(null);
    try {
      const token = await getToken();
      const r = await refundGiftCard(token, card.id);
      setRefundMsg(r.note || i18n.t("storeDashboard.refundedRefundedToYourOriginal", { refunded: r.refunded }));
      await load();
    } catch (e) {
      setRefundMsg(plainErrorText(e, i18n.t("storeDashboard.couldnTRefundThatCard")));
    } finally {
      setRefunding(null);
    }
  };

  const cardRow = (c: GiftCardDTO, withRefund: boolean) => (
    <tr key={c.id} className="border-t border-white/5">
      <td className="px-4 py-3 font-mono text-xs text-white/70">…{c.codeLast4}</td>
      <td className="px-4 py-3 text-white/80">{c.recipientEmail}</td>
      <td className="px-4 py-3 text-white/80">{usd(c.initialCents)}</td>
      <td className="px-4 py-3 font-bold text-white">{usd(c.balanceCents)}</td>
      <td className="px-4 py-3 text-white/60">{c.status}</td>
      {withRefund && (
        <td className="px-4 py-3">
          {c.status === "active" && c.balanceCents > 0 && (
            <button
              onClick={() => doRefund(c)}
              disabled={refunding === c.id}
              className="rounded-full border border-white/15 px-3 py-1 text-xs font-bold text-white/80 hover:bg-white/10 disabled:opacity-50"
            >
              {refunding === c.id ? t("storeDashboard.refunding") : t("storeDashboard.refundUnspent")}
            </button>
          )}
        </td>
      )}
    </tr>
  );

  return (
    <div>
      <h3 className="mb-1 text-base font-black text-white">{t("storeDashboard.giftCards")}</h3>
      <p className="mb-4 text-xs text-white/50"> {t("storeDashboard.storedValueForYourWhole")} </p>
      {loadError ? (
        <div className="rounded-2xl border border-primary/25 bg-zinc-950 p-8 text-center">
          <p className="font-bold text-white">{t("storeDashboard.couldnTLoadGiftCards")}</p>
          <p className="mt-1 text-sm text-white/50">{t("storeDashboard.yourCardsAreSafeThis")}</p>
          <button onClick={load} className="mt-4 rounded-full border border-white/15 px-4 py-2 text-sm text-white/80">{t("storeDashboard.retry")}</button>
        </div>
      ) : !sold && !mine ? (
        <div className="flex justify-center py-10"><Loader2 className="h-6 w-6 animate-spin text-primary" /></div>
      ) : (
        <>
          {sold && (
            <div className="mb-6 grid gap-3 sm:grid-cols-3">
              <div className="rounded-2xl border border-white/10 bg-black/40 p-4">
                <div className="text-[11px] uppercase tracking-wider text-white/50">{t("storeDashboard.soldAllTime")}</div>
                <div className="mt-1 text-2xl font-black text-white">{sold.liability.issued}</div>
                <div className="text-xs text-white/50">{sold.liability.cardCount} {t("storeDashboard.cards")}</div>
              </div>
              <div className="rounded-2xl border border-primary/30 bg-primary/5 p-4">
                <div className="text-[11px] uppercase tracking-wider text-white/50">{t("storeDashboard.stillOutThereLiability")}</div>
                <div className="mt-1 text-2xl font-black text-primary">{sold.liability.outstanding}</div>
                <div className="text-xs text-white/50">{t("storeDashboard.heldForHoldersBecomesYour")}</div>
              </div>
              <div className="rounded-2xl border border-white/10 bg-black/40 p-4">
                <div className="text-[11px] uppercase tracking-wider text-white/50">{t("storeDashboard.howYouGetPaid")}</div>
                <p className="mt-1 text-xs leading-relaxed text-white/60">{sold.liability.note}</p>
              </div>
            </div>
          )}

          <div className="mb-6 rounded-2xl border border-white/10 bg-black/40 p-4">
            <div className="text-sm font-bold text-white">{t("storeDashboard.checkCardSBalance")}</div>
            <div className="mt-2 flex gap-2">
              <input
                value={lookupCode}
                onChange={(e) => setLookupCode(e.target.value)}
                placeholder={t("storeDashboard.bdvXXXXXXXXXXXXXXXX")}
                aria-label={t("storeDashboard.giftCardCode")}
                className="min-w-0 flex-1 rounded-lg border border-white/10 bg-black/60 px-3 py-2 font-mono text-sm text-white placeholder:text-white/50"
              />
              <button onClick={doLookup} disabled={!lookupCode.trim()} className="shrink-0 rounded-lg border border-white/15 px-4 py-2 text-sm font-bold text-white/80 hover:bg-white/10 disabled:opacity-50"> {t("storeDashboard.check")} </button>
            </div>
            {lookup && <p className="mt-2 text-sm text-emerald-300">{lookup.balance} {t("storeDashboard.leftOnThisCard")}{lookup.status}{t("storeDashboard.goodAt")} {lookup.store}.</p>}
            {lookupError && <p className="mt-2 text-sm text-red-300">{lookupError}</p>}
          </div>

          {sold && sold.cards.length > 0 && (
            <>
              <h4 className="mb-2 text-sm font-bold text-white">{t("storeDashboard.soldAgainstYourStore")}</h4>
              <div className="mb-6 overflow-x-auto rounded-2xl border border-white/10">
                <table className="w-full min-w-[640px] text-left text-sm">
                  <thead><tr className="text-[11px] uppercase tracking-wider text-white/50">
                    <th className="px-4 py-2">{t("storeDashboard.card")}</th><th className="px-4 py-2">{t("storeDashboard.recipient")}</th><th className="px-4 py-2">{t("storeDashboard.soldFor")}</th><th className="px-4 py-2">{t("storeDashboard.balance")}</th><th className="px-4 py-2">{t("storeDashboard.status")}</th>
                  </tr></thead>
                  <tbody>{sold.cards.map((c) => cardRow(c, false))}</tbody>
                </table>
              </div>
            </>
          )}

          {mine && (mine.bought.length > 0 || mine.received.length > 0) && (
            <>
              <h4 className="mb-2 text-sm font-bold text-white">{t("storeDashboard.cardsYouBought")}</h4>
              {refundMsg && <p className="mb-2 text-sm text-amber-200">{refundMsg}</p>}
              <div className="overflow-x-auto rounded-2xl border border-white/10">
                <table className="w-full min-w-[720px] text-left text-sm">
                  <thead><tr className="text-[11px] uppercase tracking-wider text-white/50">
                    <th className="px-4 py-2">{t("storeDashboard.card")}</th><th className="px-4 py-2">{t("storeDashboard.recipient")}</th><th className="px-4 py-2">{t("storeDashboard.boughtFor")}</th><th className="px-4 py-2">{t("storeDashboard.balance")}</th><th className="px-4 py-2">{t("storeDashboard.status")}</th><th className="px-4 py-2"></th>
                  </tr></thead>
                  <tbody>{mine.bought.map((c) => cardRow(c, true))}</tbody>
                </table>
              </div>
              {mine.received.length > 0 && (
                <p className="mt-3 text-xs text-white/50">{mine.received.length} {t("storeDashboard.card2")}{mine.received.length === 1 ? "" : "s"} {t("storeDashboard.sentToYourEmailCodes")}</p>
              )}
            </>
          )}
          {sold && sold.cards.length === 0 && (!mine || (mine.bought.length === 0 && mine.received.length === 0)) && (
            <p className="text-sm text-white/50">{t("storeDashboard.noGiftCardsYetList")}</p>
          )}
        </>
      )}
    </div>
  );
}

/* ── Discounts tab ───────────────────────────────────────────────────── */
function DiscountsTab() {
  const { t } = useTranslation();
  const isLight = useIsLightTheme();
  const getToken = useToken();
  const [codes, setCodes] = useState<DiscountCodeDTO[] | null>(null);
  const [form, setForm] = useState({ code: "", percentOff: "15", maxUses: "-1", expiresAt: "" });
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState("");
  const [copied, setCopied] = useState<string | null>(null);
  /* Discount load failures are NOT "no codes yet" — they get their own
     error state with a retry, scoped to the code list only (the
     generator form above stays usable). The empty state renders ONLY
     for a successful load with zero codes. */
  const [loadError, setLoadError] = useState(false);
  const [retryNonce, setRetryNonce] = useState(0);

  const load = useCallback(async () => {
    setLoadError(false);
    try {
      const token = await getToken();
      const r = await listDiscounts(token);
      setCodes(r.codes);
    } catch {
      setLoadError(true);
    }
  }, [getToken]);

  useEffect(() => { load(); }, [load, retryNonce]);

  const randomCode = () => {
    const words = ["BOWDOWN", "CHEATCODE", "KING", "SHARK", "GOLD", "LAUNCH", "VIP"];
    const w = words[Math.floor(Math.random() * words.length)];
    const n = Math.floor(10 + Math.random() * 89);
    setForm((f) => ({ ...f, code: `${w}${n}` }));
  };

  const submit = async () => {
    setErr("");
    if (!form.code.trim()) { setErr(i18n.t("storeDashboard.nameYourCode")); return; }
    const pct = parseInt(form.percentOff, 10);
    if (!pct || pct < 1 || pct > 90) { setErr(i18n.t("storeDashboard.percentOffMustBe1")); return; }
    setBusy(true);
    try {
      const token = await getToken();
      await createDiscount(token, {
        code: form.code.trim(),
        percentOff: pct,
        maxUses: parseInt(form.maxUses, 10) || -1,
        expiresAt: form.expiresAt ? new Date(form.expiresAt).toISOString() : null,
      });
      setForm({ code: "", percentOff: "15", maxUses: "-1", expiresAt: "" });
      await load();
    } catch (e) {
      setErr(plainErrorText(e, i18n.t("storeDashboard.couldnTCreateThatCode")));
    } finally {
      setBusy(false);
    }
  };

  const toggle = async (c: DiscountCodeDTO) => {
    const token = await getToken();
    await updateDiscount(token, c.id, { isActive: !c.isActive });
    await load();
  };

  const remove = async (c: DiscountCodeDTO) => {
    if (!window.confirm(i18n.t("storeDashboard.deleteCodeCode", { code: c.code }))) return;
    const token = await getToken();
    await deleteDiscount(token, c.id);
    await load();
  };

  const copy = async (code: string) => {
    try {
      await navigator.clipboard.writeText(code);
      setCopied(code);
      setTimeout(() => setCopied(null), 2000);
    } catch { /* clipboard blocked — user can select manually */ }
  };

  const inputCls = "w-full rounded-lg border border-white/10 bg-black/40 px-3 py-2 text-sm text-white placeholder:text-white/50";

  return (
    <div>
      {/* Generator — guided at 2★+, full control 4★+ (max uses / expiry). */}
      <div className="mb-6 rounded-2xl border border-primary/30 bg-[#14100a] p-5" data-min-stars="2">
        <h3 className="mb-1 text-base font-black text-white">{t("storeDashboard.discountCodeGenerator")}</h3>
        <p className="mb-4 text-[11px] text-white/50">{t("storeDashboard.codesApplyToYourWhole")}</p>
        {err && <p className="mb-3 flex items-center gap-2 text-xs text-red-400"><AlertCircle className="h-4 w-4" />{err}</p>}
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-4">
          <div className="flex gap-2">
            <input aria-label={t("storeDashboard.discountCodeName")} value={form.code} onChange={(e) => setForm({ ...form, code: e.target.value.toUpperCase() })} placeholder={t("storeDashboard.codeName")} className={inputCls} />
            <button aria-label={t("storeDashboard.generateCodeName")} onClick={randomCode} title={t("storeDashboard.generateCodeName")} className="shrink-0 rounded-lg border border-primary/40 bg-primary/10 px-3 text-xs font-bold text-primary hover:bg-primary/20">
              <Sparkles className="h-4 w-4" />
            </button>
          </div>
          <input aria-label={t("storeDashboard.percentOff")} value={form.percentOff} onChange={(e) => setForm({ ...form, percentOff: e.target.value })} placeholder={t("storeDashboard.off190")} inputMode="numeric" className={inputCls} />
          <div data-min-stars="4" className="contents">
            <input aria-label={t("storeDashboard.maxUses")} value={form.maxUses} onChange={(e) => setForm({ ...form, maxUses: e.target.value })} placeholder={t("storeDashboard.maxUses1")} inputMode="numeric" className={inputCls} />
            <input type="datetime-local" aria-label={t("storeDashboard.discountExpiryDateAndTime")} value={form.expiresAt} onChange={(e) => setForm({ ...form, expiresAt: e.target.value })} className={inputCls} />
          </div>
        </div>
        <button onClick={submit} disabled={busy} className="mt-4 rounded-full bg-gradient-to-b from-[#e8c547] to-[#b8860b] px-5 py-2 text-sm font-black text-black hover:brightness-110 disabled:opacity-60">
          {busy ? t("storeDashboard.creating") : t("storeDashboard.createCode")}
        </button>
      </div>

      {loadError ? (
        <div className={`rounded-2xl border p-10 text-center ${isLight ? "border-[#C9A84C]/50 bg-[#F7ECD2]" : "border-primary/25 bg-zinc-950"}`}>
          <AlertTriangle className="mx-auto h-10 w-10 text-primary" />
          <p className={`mt-3 font-bold ${isLight ? "text-[#2A1E07]" : "text-white"}`}>{t("storeDashboard.couldnTLoadYourDiscount")}</p>
          <p className={`mt-1 text-sm ${isLight ? "text-[#6B5B36]" : "text-white/50"}`}> {t("storeDashboard.somethingWentWrongOnOur3")} </p>
          <button
            type="button"
            onClick={() => setRetryNonce((n) => n + 1)}
            className="mt-4 inline-flex items-center gap-2 rounded-full bg-primary px-6 py-2.5 font-bold text-black hover:brightness-110"
          >
            <RotateCcw className="h-4 w-4" /> {t("storeDashboard.tryAgain")} </button>
        </div>
      ) : !codes ? (
        <div className="flex justify-center py-10 text-white/50"><Loader2 className="h-6 w-6 animate-spin" /></div>
      ) : codes.length === 0 ? (
        <div className="rounded-2xl border border-dashed border-white/15 p-10 text-center">
          <p className="text-sm font-bold text-white/70">{t("storeDashboard.noCodesYet")}</p>
          <p className="mt-1 text-xs text-white/50">{t("storeDashboard.n15OffLaunchCodeTurns")}</p>
        </div>
      ) : (
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-3">
          {codes.map((c) => (
            <div key={c.id} className={`rounded-2xl border p-4 ${c.isActive ? "border-white/10 lux-card" : "border-white/[0.06] opacity-50"}`}>
              <div className="flex items-center justify-between">
                <span className="flex items-center gap-1.5 font-mono text-base font-black text-primary">
                  <Tag className="h-4 w-4" /> {c.code}
                </span>
                <button onClick={() => copy(c.code)} className="rounded-lg border border-white/10 p-1.5 text-white/60 hover:text-white" title={t("storeDashboard.copyCode")}>
                  {copied === c.code ? <Check className="h-3.5 w-3.5 text-green-400" /> : <Copy className="h-3.5 w-3.5" />}
                </button>
              </div>
              <p className="mt-2 text-sm font-bold text-white">{c.percentOff}{t("storeDashboard.off2")}</p>
              <p className="mt-0.5 text-[11px] text-white/50">
                {c.usedCount} {t("storeDashboard.used")}{c.maxUses === -1 ? "" : ` / ${c.maxUses} max`}
                {c.expiresAt && t("storeDashboard.expiresToLocaleDateString", { toLocaleDateString: new Date(c.expiresAt).toLocaleDateString() })}
              </p>
              {c.appliesTo && (
                <p className="mt-1 text-[11px] text-white/50">{t("storeDashboard.appliesTo")} {c.appliesTo}</p>
              )}
              <div className="mt-3 flex gap-2">
                <button onClick={() => toggle(c)} className="rounded-full border border-white/15 px-3 py-1 text-[11px] font-bold text-white/70 hover:text-white">
                  {c.isActive ? t("storeDashboard.deactivate") : t("storeDashboard.activate")}
                </button>
                <button onClick={() => remove(c)} className="rounded-full border border-white/15 px-3 py-1 text-[11px] font-bold text-red-400/80 hover:text-red-300"> {t("storeDashboard.delete")} </button>
              </div>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}

/* ── Page ────────────────────────────────────────────────────────────── */
/* ── Commerce tracking pixels card (wave-4 #41) ──────────────────────
   The storefront's own Meta/TikTok/Google IDs, docked in the Store
   Dashboard overview (MONEY workflow) — the same fields the release
   rail carries per release. Loads the owner's current IDs; a
   pre-migration install answers ready=false and the card says so
   honestly instead of faking a save. */
function StorefrontPixelsCard() {
  const { t } = useTranslation();
  const getToken = useToken();
  const [state, setState] = useState<
    | { phase: "loading" }
    | { phase: "not-ready" }
    | { phase: "error" }
    | { phase: "ready"; initial: CommercePixelsFormValue }
  >({ phase: "loading" });

  useEffect(() => {
    let alive = true;
    (async () => {
      try {
        const token = await getToken();
        const dto = await getStorefrontPixels(token);
        if (!alive) return;
        setState(dto.ready ? { phase: "ready", initial: pixelsToForm(dto.pixels) } : { phase: "not-ready" });
      } catch {
        if (alive) setState({ phase: "error" });
      }
    })();
    return () => { alive = false; };
  }, [getToken]);

  async function save(value: CommercePixelsFormValue) {
    const token = await getToken();
    await saveStorefrontPixels(token, value);
  }

  return (
    <div className="mt-5 rounded-2xl border border-white/10 bg-white/[0.03] p-5">
      {state.phase === "ready" ? (
        <CommercePixelsSettings initial={state.initial} onSave={save} testIdPrefix="storefront-pixels" />
      ) : (
        <>
          <h3 className="text-sm font-black uppercase tracking-wider text-white/70">{t("commercePixels.title")}</h3>
          <p className="mt-1 text-xs leading-relaxed text-white/50">
            {state.phase === "loading"
              ? t("commercePixels.loading")
              : state.phase === "not-ready"
                ? t("commercePixels.notReady")
                : t("commercePixels.loadFailed")}
          </p>
        </>
      )}
    </div>
  );
}

export default function StoreDashboard() {
  const { t } = useTranslation();
  usePageTitle(t("storeDashboard.storeDashboardGetPaid"), t("storeDashboard.yourStoreEarningsOrdersProducts"));
  const isLight = useIsLightTheme();
  const getToken = useToken();
  const { gateStars: stars } = useUserMode();
  const search = useSearch();
  const initialTab = useMemo<Tab>(() => {
    const t = new URLSearchParams(search).get("tab");
    return t === "products" || t === "orders" || t === "discounts" || t === "reviews" || t === "giftcards" ? t : "overview";
  }, [search]);
  const [tab, setTab] = useState<Tab>(initialTab);
  /* Revenue surface — ?view=digital deep link; defaults to storefront so
     existing ?tab=products|orders|discounts links keep working. */
  const [surface, setSurface] = useState<Surface>(() => {
    try {
      if (new URLSearchParams(window.location.search).get("view") === "digital") return "digital";
    } catch { /* non-browser — ignore */ }
    return "storefront";
  });
  const [checklist, setChecklist] = useState<MoneyChecklist | null>(null);
  const [slug, setSlug] = useState("");
  /* The money-checklist endpoint answers a genuine no-profile account
     with 404 { error: "NO_PROFILE" } — that case keeps the setup-CTA
     box below: a settled, honest state, NOT a failure, so the section
     settles ok alongside it. Every OTHER failure (500s, network)
     fails the overview section alone — its card renders in the
     overview area with its own retry, and the payout card, the tabs,
     and the digital surface keep working. */
  const [noProfile, setNoProfile] = useState(false);
  const [overviewStates, setOverviewStates] = useState<SectionStates<StoreOverviewSectionKey>>(
    () => initialSectionStates(STORE_OVERVIEW_SECTION_KEYS),
  );

  const load = useCallback(async () => {
    setNoProfile(false);
    try {
      const token = await getToken();
      const c = await moneyChecklist(token);
      setChecklist(c);
      const storeUrl: string = c.links.storeUrl ?? "";
      setSlug(storeUrl.split("/artist/")[1] ?? "");
      setOverviewStates((prev) => settleSection(prev, "overview", true));
    } catch (e) {
      if (e instanceof Error && e.message === "NO_PROFILE") {
        setNoProfile(true);
        setOverviewStates((prev) => settleSection(prev, "overview", true));
      } else {
        setOverviewStates((prev) => settleSection(prev, "overview", false));
      }
    }
  }, [getToken]);

  useEffect(() => { load(); }, [load]);

  /* The overview card's Retry refetches the overview section alone —
     never the payout card's or the tabs' sections. */
  const retryOverview = () => {
    const plan = sectionsToRefetch(STORE_OVERVIEW_SECTION_KEYS, overviewStates, "overview");
    setOverviewStates((prev) => plan.reduce((s, k) => markSectionLoading(s, k), prev));
    void load();
  };
  useEffect(() => { setTab(initialTab); }, [initialTab]);

  const tabs: { id: Tab; label: string; icon: typeof Wallet }[] = [
    { id: "overview", label: t("storeDashboard.getPaid2"), icon: Wallet },
    { id: "products", label: t("storeDashboard.products"), icon: ShoppingBag },
    { id: "orders", label: t("storeDashboard.orders"), icon: TrendingUp },
    { id: "discounts", label: t("storeDashboard.discounts"), icon: Tag },
    { id: "reviews", label: t("storeDashboard.reviews"), icon: MessageSquare },
    { id: "giftcards", label: t("storeDashboard.giftCards2"), icon: Gift },
  ];

  return (
    <div className="mx-auto w-full max-w-6xl px-4 py-8">
      <div className="mb-6 flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="text-3xl font-black tracking-tight text-white"> {t("storeDashboard.storeDashboard")} </h1>
          <p className="mt-1 text-sm text-white/50"> {t("storeDashboard.getPaidFinaleYourEarnings")}{" "}
            <span className="font-bold text-primary">{stars}★ {levelInfo(stars).rank}</span>.
          </p>
        </div>
        {slug && (
          <Link href={`/artist/${slug}`}>
            <span className="inline-flex cursor-pointer items-center gap-1.5 rounded-full border border-white/15 px-4 py-2 text-xs font-bold text-white/70 hover:text-white"> {t("storeDashboard.viewYourPublicStore")} <ExternalLink className="h-3.5 w-3.5" />
            </span>
          </Link>
        )}
      </div>

      {/* Wave 4 #43: buyer offers on storefront products land here —
          accept / decline / counter; renders only when offers exist. */}
      <SectionBoundary name="store-offers-inbox"><SellerOffersInbox itemKind="store_product" className="mb-6" /></SectionBoundary>

      {noProfile ? (
        <div className="rounded-2xl border border-red-500/30 bg-red-500/[0.06] p-8 text-center">
          <p className="text-sm font-bold text-white">{t("storeDashboard.couldnTLoadYourDashboard")}</p>
          <p className="mt-1 text-xs text-white/50">{t("storeDashboard.youNeedCreatorProfileFirst")}</p>
          <Link href="/choose-artist">
            <span className="mt-4 inline-block cursor-pointer rounded-full bg-gradient-to-b from-[#e8c547] to-[#b8860b] px-5 py-2 text-sm font-black text-black"> {t("storeDashboard.setUpYourCreatorProfile")} </span>
          </Link>
        </div>
      ) : (
        <>
          {/* ── Revenue surface switcher ── */}
          <div className="mb-6 flex flex-wrap gap-2">
            {(
              [
                { key: "storefront", label: t("storeDashboard.storefrontSales"), icon: ShoppingBag },
                { key: "digital", label: t("storeDashboard.digitalSales"), icon: Music2 },
              ] as { key: Surface; label: string; icon: typeof ShoppingBag }[]
            ).map((s) => (
              <button
                key={s.key}
                onClick={() => setSurface(s.key)}
                className={`inline-flex items-center gap-1.5 rounded-full px-4 py-2 text-sm font-bold transition ${
                  surface === s.key
                    ? "bg-gradient-to-b from-[#e8c547] to-[#b8860b] text-black shadow-[0_0_16px_rgba(218,165,32,0.35)]"
                    : "border border-white/10 bg-white/[0.03] text-white/60 hover:border-primary/40 hover:text-white"
                }`}
              >
                <s.icon className="h-4 w-4" /> {s.label}
              </button>
            ))}
            <Link href="/royalties">
              <span className="inline-flex cursor-pointer items-center gap-1.5 rounded-full border border-white/10 bg-white/[0.03] px-4 py-2 text-sm font-bold text-white/60 transition hover:border-primary/40 hover:text-white">
                <BadgeDollarSign className="h-4 w-4" /> {t("storeDashboard.royalties")} <ExternalLink className="h-3.5 w-3.5" />
              </span>
            </Link>
          </div>

          {surface === "storefront" && (
          <>
          {/* The overview section's own states: its failure card sits
              HERE, in the overview's area — the payout card and the
              tabs below are separate sections and stay up. */}
          {overviewStates.overview === "failed" ? (
            <div data-testid="store-overview-failure" className={`rounded-2xl border p-10 text-center ${isLight ? "border-[#C9A84C]/50 bg-[#F7ECD2]" : "border-primary/25 bg-zinc-950"}`}>
              <AlertTriangle className="mx-auto h-10 w-10 text-primary" />
              <p className={`mt-3 font-bold ${isLight ? "text-[#2A1E07]" : "text-white"}`}>{t("storeDashboard.couldnTLoadYourStore")}</p>
              <p className={`mt-1 text-sm ${isLight ? "text-[#6B5B36]" : "text-white/50"}`}> {t("storeDashboard.somethingWentWrongOnOur4")} </p>
              <button
                type="button"
                onClick={retryOverview}
                className="mt-4 inline-flex items-center gap-2 rounded-full bg-primary px-6 py-2.5 font-bold text-black hover:brightness-110"
              >
                <RotateCcw className="h-4 w-4" /> {t("storeDashboard.tryAgain")} </button>
            </div>
          ) : !checklist ? (
            <div className="flex justify-center py-20 text-white/50"><Loader2 className="h-8 w-8 animate-spin" /></div>
          ) : (
            <SectionBoundary name="store-earnings-hero"><EarningsHero data={checklist} /></SectionBoundary>
          )}

          {/* In-context push ask (EVERYTHING SMART): only once the
              seller has a sale does the value of a sale ping exist —
              ask here, never on a cold first page load. */}
          {checklist && checklist.earnings.orderCount > 0 && (
            <div className="mt-5">
              <SectionBoundary name="store-push-prompt">
              <PushOptInPrompt
                when
                context="first-sale"
                headline={t("storeDashboard.wantNextSaleToPing")}
                body={t("storeDashboard.turnOnDeviceNotificationsAnd")}
              />
              </SectionBoundary>
            </div>
          )}

          <SectionBoundary name={t("storeDashboard.storeConnectPayout")}><div className="mt-5"><ConnectPayoutCard /></div></SectionBoundary>

          {/* Bookings settings: Google Calendar connect (Google-only
              v1, 0346) — confirmed bookings land on the creator's
              Google calendar; its busy times block slots here. */}
          <SectionBoundary name="store-calendar-sync"><div className="mt-5"><CalendarSyncCard /></div></SectionBoundary>

          <div className="mb-6 mt-6 flex gap-2 overflow-x-auto border-b border-white/10 pb-px">
            {tabs.map((t) => (
              <button
                key={t.id}
                onClick={() => setTab(t.id)}
                className={`flex shrink-0 items-center gap-1.5 border-b-2 px-4 py-2.5 text-sm font-bold transition ${
                  tab === t.id
                    ? "border-primary text-primary"
                    : "border-transparent text-white/50 hover:text-white"
                }`}
              >
                <t.icon className="h-4 w-4" /> {t.label}
              </button>
            ))}
          </div>

          {tab === "overview" && overviewStates.overview === "ok" && checklist && (
            <SectionBoundary name="store-overview-grid">
            <div className="grid grid-cols-1 gap-5 lg:grid-cols-5">
              <div className="lg:col-span-3"><NextMoveCard data={checklist} /></div>
              <div className="lg:col-span-2"><ChecklistCard data={checklist} /></div>
              <div className="rounded-2xl border border-white/10 bg-white/[0.03] p-5 lg:col-span-5" data-min-stars="2">
                <h3 className="mb-1 flex items-center gap-2 text-sm font-black uppercase tracking-wider text-white/70">
                  <CalendarClock className="h-4 w-4 text-primary" /> {t("storeDashboard.promoteLikeYouMeanIt")} </h3>
                <p className="text-xs leading-relaxed text-white/50"> {t("storeDashboard.everyProductOnYour")} <Link href={checklist.links.storeUrl}><span className="cursor-pointer font-bold text-primary hover:underline">{t("storeDashboard.publicStore")}</span></Link> {t("storeDashboard.has")}{" "}
                  <b className="text-white/70">{t("storeDashboard.promote")}</b> {t("storeDashboard.buttonShareLinkWithYour")} <i>{t("storeDashboard.today")}</i>.
                </p>
              </div>
              {/* Streaming royalties live in their own tracker — one tap away. */}
              <Link href="/royalties" className="lg:col-span-5">
                <span className="block cursor-pointer rounded-2xl border border-primary/40 bg-gradient-to-br from-primary/[0.14] to-transparent p-5 shadow-[0_0_36px_rgba(218,165,32,0.14)] transition hover:brightness-110">
                  <span className="flex items-center gap-2 text-sm font-black uppercase tracking-wider text-primary">
                    <BadgeDollarSign className="h-4 w-4" /> {t("storeDashboard.streamingRoyalties")} </span>
                  <span className="mt-1 block text-xs leading-relaxed text-white/50"> {t("storeDashboard.everyDollarYourMusicEarns")} <span className="font-bold text-primary">{t("storeDashboard.openRoyaltyTracker")}</span>
                  </span>
                </span>
              </Link>
            </div>
            </SectionBoundary>
          )}
          <SectionBoundary name="store-pixels">{tab === "overview" && <StorefrontPixelsCard />}</SectionBoundary>
          <SectionBoundary name="store-tab-products">{tab === "products" && <ProductsTab slug={slug} onChanged={load} />}</SectionBoundary>
          <SectionBoundary name={t("storeDashboard.storeCourseBuilder")}>{tab === "products" && <CourseBuilderPanel />}</SectionBoundary>
          {tab === "products" && (
            <div className="mt-5">
              <SectionBoundary name={t("storeDashboard.storeShopifyBridge")}><ShopifyBridgeCard onImported={load} /></SectionBoundary>
            </div>
          )}
          <SectionBoundary name="store-tab-orders">{tab === "orders" && <OrdersTab />}</SectionBoundary>
          <SectionBoundary name="store-tab-discounts">{tab === "discounts" && <DiscountsTab />}</SectionBoundary>
          <SectionBoundary name="store-tab-reviews">{tab === "reviews" && <SellerReviewsPanel productType="store_product" />}</SectionBoundary>
          <SectionBoundary name="store-tab-giftcards">{tab === "giftcards" && <GiftCardsTab />}</SectionBoundary>
          </>
          )}
          <SectionBoundary name="store-tab-digital">{surface === "digital" && <DigitalSalesTab />}</SectionBoundary>
        </>
      )}
    </div>
  );
}

/* ════════════════════════════════════════════════════════════════════════
   SHOPIFY CSV BRIDGE — docked in shop management (Products tab).
   "Shopify" is named only as the file format's label. Import previews
   EVERY row (create / update / image / reject-with-reason) before a
   single listing saves; exports hand the creator their catalog, orders,
   and fan list in Shopify's CSV shapes. No lock-in, either direction. */
function ShopifyBridgeCard({ onImported }: { onImported: () => void }) {
  const { t } = useTranslation();
  const isLight = useIsLightTheme();
  const getToken = useToken();
  const fileRef = useRef<HTMLInputElement | null>(null);
  const [fileName, setFileName] = useState("");
  const [csvText, setCsvText] = useState("");
  const [report, setReport] = useState<ShopifyImportResultDTO | null>(null);
  const [committed, setCommitted] = useState(false);
  const [busy, setBusy] = useState<string | null>(null);
  const [err, setErr] = useState("");

  const headCls = isLight ? "text-[#2A1E07]" : "text-white";
  const subCls = isLight ? "text-[#6B5B36]" : "text-white/50";
  const cellCls = isLight ? "text-[#2A1E07]" : "text-white/80";
  const borderCls = isLight ? "border-[#C9A84C]/40" : "border-white/10";

  const runPreview = async (csv: string) => {
    setBusy("preview"); setErr("");
    try {
      const token = await getToken();
      setReport(await previewShopifyImport(token, csv));
      setCommitted(false);
    } catch (e) {
      setReport(null);
      setErr(plainErrorText(e, i18n.t("storeDashboard.couldnTReadThatFile")));
    } finally { setBusy(null); }
  };

  const onFile = async (files: FileList | null) => {
    const f = files?.[0];
    if (!f) return;
    setFileName(f.name);
    setReport(null); setCommitted(false); setErr("");
    const text = await f.text();
    setCsvText(text);
    await runPreview(text);
  };

  const doCommit = async () => {
    setBusy("commit"); setErr("");
    try {
      const token = await getToken();
      setReport(await commitShopifyImport(token, csvText));
      setCommitted(true);
      onImported();
    } catch (e) {
      setErr(plainErrorText(e, i18n.t("storeDashboard.couldnTImportThatFile")));
    } finally { setBusy(null); }
  };

  const doExport = async (kind: ShopifyExportKind) => {
    setBusy(`export-${kind}`); setErr("");
    try {
      const token = await getToken();
      const { blob, filename } = await downloadShopifyExport(token, kind);
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url; a.download = filename; a.click();
      setTimeout(() => URL.revokeObjectURL(url), 5000);
    } catch (e) {
      setErr(plainErrorText(e, i18n.t("storeDashboard.exportFailed")));
    } finally { setBusy(null); }
  };

  const actionChip = (action: string) => {
    const styles: Record<string, string> = {
      create: "bg-emerald-500/15 text-emerald-500",
      update: "bg-sky-500/15 text-sky-500",
      image: "bg-zinc-500/15 text-zinc-400",
      reject: "bg-red-500/15 text-red-500",
    };
    const labels: Record<string, string> = {
      create: committed ? t("storeDashboard.created") : t("storeDashboard.new"),
      update: committed ? t("storeDashboard.updated") : t("storeDashboard.update"),
      image: t("storeDashboard.image"),
      reject: t("storeDashboard.skipped"),
    };
    return (
      <span className={`inline-block rounded-full px-2 py-0.5 text-[10px] font-black uppercase tracking-wide ${styles[action] ?? ""}`}>
        {labels[action] ?? action}
      </span>
    );
  };

  const actionable = report ? report.summary.creates + report.summary.updates : 0;

  return (
    <div className={`rounded-2xl border p-5 ${isLight ? "border-[#C9A84C]/50 bg-[#F7ECD2]" : "border-white/10 bg-white/[0.03]"}`}>
      <h3 className={`flex items-center gap-2 text-sm font-black uppercase tracking-wider ${headCls}`}>
        <FileSpreadsheet className="h-4 w-4 text-primary" /> {t("storeDashboard.shopifyCSVBridge")} </h3>
      <p className={`mt-1 text-xs leading-relaxed ${subCls}`}> {t("storeDashboard.bringShopifyCatalogInOr")} </p>

      <div className="mt-4 grid grid-cols-1 gap-4 lg:grid-cols-2">
        <div>
          <p className={`text-xs font-bold ${headCls}`}>{t("storeDashboard.importProducts")}</p>
          <p className={`mt-0.5 text-[11px] ${subCls}`}> {t("storeDashboard.exportYourProductsCSVFrom")} </p>
          <input
            ref={fileRef}
            type="file"
            accept=".csv,text/csv"
            className="hidden"
            onChange={(e) => { void onFile(e.target.files); e.target.value = ""; }}
          />
          <button
            type="button"
            onClick={() => fileRef.current?.click()}
            className="mt-2 inline-flex items-center gap-2 rounded-full border border-primary/50 px-4 py-2 text-xs font-bold text-primary transition hover:bg-primary hover:text-black"
          >
            {busy === "preview" ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Upload className="h-3.5 w-3.5" />}
            {fileName ? `Chosen: ${fileName}` : t("storeDashboard.chooseShopifyProductsCSV")}
          </button>
        </div>
        <div>
          <p className={`text-xs font-bold ${headCls}`}>{t("storeDashboard.exportInShopifyFormat")}</p>
          <p className={`mt-0.5 text-[11px] ${subCls}`}>{t("storeDashboard.yourDataInShapeShopify")}</p>
          <div className="mt-2 flex flex-wrap gap-2">
            {([
              { kind: "products", label: t("storeDashboard.productsCSV") },
              { kind: "orders", label: t("storeDashboard.ordersCSV") },
              { kind: "customers", label: t("storeDashboard.customersCSVFanList") },
            ] as { kind: ShopifyExportKind; label: string }[]).map((b) => (
              <button
                key={b.kind}
                type="button"
                onClick={() => { void doExport(b.kind); }}
                className={`inline-flex items-center gap-2 rounded-full border px-4 py-2 text-xs font-bold transition ${borderCls} ${headCls} hover:border-primary/50 hover:text-primary`}
              >
                {busy === `export-${b.kind}` ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Download className="h-3.5 w-3.5" />}
                {b.label}
              </button>
            ))}
          </div>
        </div>
      </div>

      {err && (
        <p className="mt-3 flex items-start gap-1.5 text-xs font-bold text-red-500">
          <AlertCircle className="mt-0.5 h-3.5 w-3.5 shrink-0" /> {err}
        </p>
      )}

      {report && (
        <div className="mt-4">
          <div className={`flex flex-wrap items-center gap-2 text-xs font-bold ${headCls}`}>
            <span>{report.summary.products} {t("storeDashboard.products2")}</span>
            <span className="text-emerald-500">{report.summary.creates} {t("storeDashboard.new2")}</span>
            <span className="text-sky-500">{report.summary.updates} {t("storeDashboard.updates")}</span>
            <span className={subCls}>{report.summary.images} {t("storeDashboard.imageRows")}</span>
            {report.summary.rejected > 0 && <span className="text-red-500">{report.summary.rejected} {t("storeDashboard.skipped2")}</span>}
            {committed && <span className="inline-flex items-center gap-1 text-emerald-500"><CheckCircle2 className="h-3.5 w-3.5" /> {t("storeDashboard.imported")}</span>}
          </div>
          <div className={`mt-2 max-h-64 overflow-y-auto rounded-xl border ${borderCls}`}>
            <table className="w-full text-left text-xs">
              <thead>
                <tr className={`${subCls} border-b ${borderCls}`}>
                  <th className="px-3 py-2 font-bold">{t("storeDashboard.row")}</th>
                  <th className="px-3 py-2 font-bold">{t("storeDashboard.listing2")}</th>
                  <th className="px-3 py-2 font-bold">{t("storeDashboard.action")}</th>
                  <th className="px-3 py-2 font-bold">{t("storeDashboard.notes")}</th>
                </tr>
              </thead>
              <tbody>
                {report.rows.map((r) => (
                  <tr key={r.row} className={`border-b last:border-0 ${borderCls}`}>
                    <td className={`px-3 py-1.5 ${subCls}`}>{r.row}</td>
                    <td className={`px-3 py-1.5 font-bold ${cellCls}`}>{r.title ?? "—"}{r.sku ? <span className={`font-normal ${subCls}`}> · {r.sku}</span> : null}</td>
                    <td className="px-3 py-1.5">{actionChip(r.action)}</td>
                    <td className={`px-3 py-1.5 ${r.action === "reject" ? "text-red-500" : subCls}`}>
                      {r.reason ?? r.warnings.join(" ")}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          {!committed && actionable > 0 && (
            <button
              type="button"
              onClick={() => { void doCommit(); }}
              disabled={busy === "commit"}
              className="mt-3 inline-flex items-center gap-2 rounded-full bg-gradient-to-b from-[#e8c547] to-[#b8860b] px-5 py-2 text-sm font-black text-black transition hover:brightness-110 disabled:opacity-60"
            >
              {busy === "commit" ? <Loader2 className="h-4 w-4 animate-spin" /> : <Check className="h-4 w-4" />} {t("storeDashboard.import")} {actionable} {t("storeDashboard.listing3")}{actionable === 1 ? "" : "s"}
            </button>
          )}
          {!committed && actionable === 0 && (
            <p className={`mt-3 text-xs ${subCls}`}>{t("storeDashboard.nothingImportableInThisFile")}</p>
          )}
        </div>
      )}
    </div>
  );
}

/* ════════════════════════════════════════════════════════════════════════
   DIGITAL SALES — the full /music-sales page, absorbed as a surface.
   Creator sales dashboard for digital content: every sale, your cut,
   per-drop breakdown, and one-tap logging into the Money Tracker.

   Data sources preserved verbatim: GET /api/store/sales,
   GET /api/store/checklist, GET /api/store/products,
   GET /api/store/price-guide, PATCH /api/store/price,
   POST /api/store/suggest-price, POST /api/store/log-to-tracker.
   All money actions are real dollars (Stripe) — no Visual Bucs, no credit
   costs on any action here. */

interface DigitalSale {
  id: string;
  itemKind: string;
  itemId: string;
  itemTitle: string;
  gross: string;
  platformFee: string;
  creatorAmount: string;
  soldAt: string;
  loggedToTracker: boolean;
  buyUrl: string;
  /* Receipt lines (feature #13): main + bump when an add-on rode the
     sale — the bump renders as its own line under the sale. */
  lines?: Array<{
    kind: "main" | "bump";
    title: string;
    grossCents: number;
    platformFeeCents: number;
    creatorAmountCents: number;
  }>;
}

interface DigitalSalesData {
  totals: { sales: number; gross: string; platformFee: string; pendingPayout: string; pendingPayoutCents: number };
  byKind: { kind: string; sales: number; gross: string; creatorAmount: string }[];
  sales: DigitalSale[];
  platformFeePct: number;
  payoutNote: string;
  profileUrl: string;
}

interface DigitalChecklistStep {
  id: string;
  label: string;
  detail: string;
  done: boolean;
  cta: { label: string; href: string };
}

interface DigitalProduct {
  kind: string;
  id: string;
  title: string;
  priceCents: number;
  price: string;
  youKeep: string;
  isPublished: boolean;
  forSale: boolean;
  artworkUrl: string | null;
  buyUrl: string;
  pwyw?: { enabled: boolean; minCents: number; minPrice: string };
  /* Order-bump setting (feature #13): the raw add-on attachment for
     the editor below; buyer reads carry the resolved offer instead. */
  bumpConfig?: { bumpKind: string; bumpItemId: string; percentOff: number } | null;
  /* License-key settings (Wave 4 #35): the raw opt-in + per-buyer
     download cap for the license editor below; null when never set. */
  licenseConfig?: { licenseKeysEnabled: boolean; maxDownloads: number | null } | null;
}

/* One issued key as the SELLER sees it — masked, never the full key. */
interface SellerLicenseRow {
  id: string;
  maskedKey: string;
  buyerUserId: string;
  status: "active" | "revoked";
  revokedReason: string | null;
  maxDownloads: number | null;
  downloadsUsed: number;
  downloadsLeft: number | null;
  reissueCount: number;
  issuedAt: string;
}

interface DigitalProductsData {
  vertical: string;
  verticalLabel: string;
  profileUrl: string;
  products: DigitalProduct[];
}

async function digitalAuthed(path: string, token: string | null, init?: RequestInit) {
  return fetch(path, {
    ...init,
    headers: {
      "Content-Type": "application/json",
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
      ...(init?.headers ?? {}),
    },
  });
}

/* The digital surface's three sections — one endpoint each: sales
   (totals + recent sales), checklist (the Get Paid checklist), and
   products (the pricing list). They settle independently through the
   shared seam; see the state block inside DigitalSalesTab. */
type DigitalSectionKey = "sales" | "checklist" | "products";
const DIGITAL_SECTION_KEYS: readonly DigitalSectionKey[] = ["sales", "checklist", "products"];

/* A failed digital section's own note, rendered in that section's
   area — never the section's empty state, never a surface takeover.
   Same shape as the page's other failure cards, in this surface's
   amber styling, with the section's own Retry. */
function DigitalSectionFailure({ label, onRetry, testId }: {
  label: string;
  onRetry: () => void;
  testId: string;
}) {
  const { t } = useTranslation();
  const isLight = useIsLightTheme();
  return (
    <div data-testid={testId} className={`mt-6 rounded-2xl border p-8 text-center ${isLight ? "border-amber-500/30 bg-gradient-to-b from-[#F7ECD2] to-[#FCF7EA]" : "border-amber-500/30 bg-gradient-to-b from-[#171204] to-[#0d0a04]"}`}>
      <AlertTriangle className="mx-auto h-8 w-8 text-primary" />
      <p className={`mt-3 font-bold ${isLight ? "text-[#2A1E07]" : "text-amber-200"}`}>{label} {t("storeDashboard.couldnTLoad")}</p>
      <p className={`mt-1 text-sm ${isLight ? "text-[#6B5B36]" : "text-amber-100/60"}`}> {t("storeDashboard.somethingWentWrongOnOur5")} </p>
      <button
        type="button"
        onClick={onRetry}
        className="mt-4 inline-flex items-center gap-2 rounded-full bg-primary px-5 py-2 font-bold text-black hover:brightness-110"
      >
        <RotateCcw className="h-4 w-4" /> {t("storeDashboard.tryAgain")} </button>
    </div>
  );
}

/* Order-bump editor (feature #13): attach ONE of your own priced
   tracks/videos as the add-on buyers can tick on this item's drop
   page. Saved on its own rail (PUT /api/store/item/:kind/:id/bump);
   the server re-resolves and re-prices it at every checkout. */
function DigitalBumpEditor({ product, candidates }: { product: DigitalProduct; candidates: DigitalProduct[] }) {
  const { t } = useTranslation();
  const { getAccessToken } = useAuth();
  const cfgKey = product.bumpConfig ? `${product.bumpConfig.bumpKind}:${product.bumpConfig.bumpItemId}` : "";
  const [targetKey, setTargetKey] = useState(cfgKey);
  const [percent, setPercent] = useState(String(product.bumpConfig?.percentOff ?? 0));
  const [saving, setSaving] = useState(false);
  const [msg, setMsg] = useState<string | null>(null);
  useEffect(() => {
    setTargetKey(cfgKey);
    setPercent(String(product.bumpConfig?.percentOff ?? 0));
  }, [cfgKey, product.bumpConfig?.percentOff]);

  const options = candidates.filter(
    (c) => !(c.kind === product.kind && c.id === product.id) && c.priceCents > 0 && !c.pwyw?.enabled,
  );

  async function save() {
    const pct = Number.parseInt(percent, 10);
    if (!Number.isInteger(pct) || pct < 0 || pct > 90) {
      setMsg(i18n.t("storeDashboard.percentOffMustBeWhole"));
      return;
    }
    setSaving(true);
    setMsg(null);
    try {
      const token = await getAccessToken();
      const [bumpKind, bumpItemId] = targetKey ? targetKey.split(":") : [null, null];
      const res = await digitalAuthed(`/api/store/item/${product.kind}/${product.id}/bump`, token, {
        method: "PUT",
        body: JSON.stringify({
          bumpKind: bumpKind ?? null,
          bumpItemId: bumpItemId ?? null,
          percentOff: targetKey ? pct : 0,
        }),
      });
      const data = (await res.json().catch(() => ({}))) as { offerLive?: boolean; error?: string; message?: string };
      if (!res.ok) throw new Error(apiErrorMessage(data, i18n.t("storeDashboard.couldNotSaveAddOn")));
      setMsg(
        !targetKey
          ? i18n.t("storeDashboard.addOnOfferRemoved")
          : data.offerLive
            ? i18n.t("storeDashboard.addOnIsLiveBuyers2")
            : i18n.t("storeDashboard.savedAddOnIsnT"),
      );
    } catch (err) {
      setMsg(plainErrorText(err, i18n.t("storeDashboard.couldNotSaveAddOn")));
    } finally {
      setSaving(false);
    }
  }

  return (
    <div className="mt-3 rounded-lg border border-amber-500/15 bg-amber-500/[0.03] px-3 py-2.5">
      <div className="flex flex-wrap items-center gap-2">
        <span className="text-[11px] font-bold uppercase tracking-widest text-amber-400/70">{t("storeDashboard.addOnOffer")}</span>
        <select
          className="min-w-[180px] flex-1 rounded-lg border border-amber-500/25 bg-black px-2 py-1.5 text-xs text-amber-100 outline-none"
          value={targetKey}
          onChange={(e) => setTargetKey(e.target.value)}
          aria-label={t("storeDashboard.addOnForTitle", { title: product.title })}
        >
          <option value="">{t("storeDashboard.noAddOn")}</option>
          {options.map((c) => (
            <option key={`${c.kind}:${c.id}`} value={`${c.kind}:${c.id}`}>
              {c.title} — {c.price}
            </option>
          ))}
        </select>
        <span className="flex items-center gap-1">
          <input
            className="w-14 rounded-lg border border-amber-500/25 bg-black px-2 py-1.5 text-xs text-amber-100 outline-none"
            value={percent}
            onChange={(e) => setPercent(e.target.value)}
            inputMode="numeric"
            aria-label={t("storeDashboard.percentOffAddOn")}
          />
          <span className="text-[11px] text-amber-100/50">{t("storeDashboard.off2")}</span>
        </span>
        <button
          onClick={save}
          disabled={saving}
          className="rounded-full border border-amber-500/40 px-3 py-1.5 text-xs font-bold text-amber-200 hover:bg-amber-500/10 disabled:opacity-40"
        >
          {saving ? t("storeDashboard.saving") : t("storeDashboard.saveAddOn")}
        </button>
      </div>
      <p className="mt-1.5 text-[11px] text-amber-100/50"> {t("storeDashboard.buyersCanTickItAt")} </p>
      {msg && <p className="mt-1 text-[11px] font-semibold text-amber-200/90">{msg}</p>}
    </div>
  );
}

/* License keys (Wave 4 #35): opt this item into per-buyer license
   keys and set the download cap each purchase includes. Keys issue
   automatically at purchase (exactly one per buyer per item, shown in
   the buyer's library and receipt); downloads count against the key,
   so a fresh link never resets them. The seller manages issued keys
   here — masked only — with revoke (downloads stop at once) and
   re-issue (a fresh key for the same buyer, count reset). */
function DigitalLicenseEditor({ product }: { product: DigitalProduct }) {
  const { t } = useTranslation();
  const { getAccessToken } = useAuth();
  const cfgOn = product.licenseConfig?.licenseKeysEnabled ?? false;
  const cfgMax = product.licenseConfig?.maxDownloads ?? null;
  const [enabled, setEnabled] = useState(cfgOn);
  const [maxText, setMaxText] = useState(cfgMax === null ? "" : String(cfgMax));
  const [saving, setSaving] = useState(false);
  const [msg, setMsg] = useState<string | null>(null);
  const [keys, setKeys] = useState<SellerLicenseRow[] | null>(null);
  const [keysBusy, setKeysBusy] = useState(false);
  const [actingKey, setActingKey] = useState<string | null>(null);

  useEffect(() => {
    setEnabled(cfgOn);
    setMaxText(cfgMax === null ? "" : String(cfgMax));
  }, [cfgOn, cfgMax]);

  const loadKeys = useCallback(async () => {
    setKeysBusy(true);
    try {
      const token = await getAccessToken();
      const res = await digitalAuthed(`/api/store/item/${product.kind}/${product.id}/licenses`, token);
      const data = (await res.json().catch(() => ({}))) as { licenses?: SellerLicenseRow[] };
      if (res.ok) setKeys(data.licenses ?? []);
    } catch {
      /* The list is best-effort here; saving settings still works. */
    } finally {
      setKeysBusy(false);
    }
  }, [getAccessToken, product.kind, product.id]);

  useEffect(() => {
    if (enabled) void loadKeys();
  }, [enabled, loadKeys]);

  async function save() {
    const trimmed = maxText.trim();
    let maxDownloads: number | null = null;
    if (trimmed !== "") {
      const n = Number.parseInt(trimmed, 10);
      if (!Number.isInteger(n) || n < 1 || n > 100000 || String(n) !== trimmed) {
        setMsg(i18n.t("storeDashboard.downloadLimitMustBeWhole"));
        return;
      }
      maxDownloads = n;
    }
    setSaving(true);
    setMsg(null);
    try {
      const token = await getAccessToken();
      const res = await digitalAuthed(`/api/store/item/${product.kind}/${product.id}/license-settings`, token, {
        method: "PUT",
        body: JSON.stringify({ licenseKeysEnabled: enabled, maxDownloads }),
      });
      const data = (await res.json().catch(() => ({}))) as { error?: string; message?: string };
      if (!res.ok) throw new Error(apiErrorMessage(data, i18n.t("storeDashboard.couldNotSaveLicenseSettings")));
      setMsg(
        enabled
          ? i18n.t("storeDashboard.licenseKeysOnNewPurchases") +
            (maxDownloads === null ? i18n.t("storeDashboard.unlimitedDownloads") : i18n.t("storeDashboard.maxdownloadsDownloadLimit", { maxDownloads: maxDownloads }))
          : i18n.t("storeDashboard.licenseKeysOffForNew"),
      );
      if (enabled) void loadKeys();
    } catch (err) {
      setMsg(plainErrorText(err, i18n.t("storeDashboard.couldNotSaveLicenseSettings")));
    } finally {
      setSaving(false);
    }
  }

  async function act(keyId: string, action: "revoke" | "reissue") {
    setActingKey(keyId);
    setMsg(null);
    try {
      const token = await getAccessToken();
      const res = await digitalAuthed(`/api/store/licenses/${keyId}/${action}`, token, { method: "POST" });
      const data = (await res.json().catch(() => ({}))) as { error?: string; message?: string };
      if (!res.ok) throw new Error(apiErrorMessage(data, i18n.t("storeDashboard.couldNotActionKey", { action: action })));
      setMsg(action === "revoke" ? i18n.t("storeDashboard.keyRevokedItsDownloadsAre") : i18n.t("storeDashboard.keyReIssuedBuyerHas"));
      await loadKeys();
    } catch (err) {
      setMsg(plainErrorText(err, i18n.t("storeDashboard.couldNotActionKey", { action: action })));
    } finally {
      setActingKey(null);
    }
  }

  return (
    <div className="mt-3 rounded-lg border border-amber-500/15 bg-amber-500/[0.03] px-3 py-2.5">
      <div className="flex flex-wrap items-center gap-2">
        <span className="text-[11px] font-bold uppercase tracking-widest text-amber-400/70">{t("storeDashboard.licenseKeys")}</span>
        <label className="inline-flex cursor-pointer items-center gap-1.5 text-xs text-amber-100">
          <input
            type="checkbox"
            checked={enabled}
            onChange={(e) => setEnabled(e.target.checked)}
            aria-label={t("storeDashboard.issueLicenseKeysForTitle", { title: product.title })}
            className="h-4 w-4 accent-amber-500"
          /> {t("storeDashboard.giveEachBuyerLicenseKey")} </label>
        <span className="flex items-center gap-1">
          <input
            className="w-20 rounded-lg border border-amber-500/25 bg-black px-2 py-1.5 text-xs text-amber-100 outline-none disabled:opacity-40"
            value={maxText}
            onChange={(e) => setMaxText(e.target.value.replace(/[^0-9]/g, ""))}
            inputMode="numeric"
            placeholder="∞"
            disabled={!enabled}
            aria-label={t("storeDashboard.downloadsPerBuyerBlankUnlimited")}
          />
          <span className="text-[11px] text-amber-100/50">{t("storeDashboard.downloadsPerBuyerBlankUnlimited2")}</span>
        </span>
        <button
          onClick={save}
          disabled={saving}
          className="rounded-full border border-amber-500/40 px-3 py-1.5 text-xs font-bold text-amber-200 hover:bg-amber-500/10 disabled:opacity-40"
        >
          {saving ? t("storeDashboard.saving") : t("storeDashboard.saveLicenseSettings")}
        </button>
      </div>
      <p className="mt-1.5 text-[11px] text-amber-100/50"> {t("storeDashboard.keyIsBuyerSProof")} </p>
      {msg && <p className="mt-1 text-[11px] font-semibold text-amber-200/90">{msg}</p>}
      {enabled && (
        <div className="mt-2">
          {keysBusy && keys === null ? (
            <p className="text-[11px] text-amber-100/50">{t("storeDashboard.loadingIssuedKeys")}</p>
          ) : keys && keys.length === 0 ? (
            <p className="text-[11px] text-amber-100/50">{t("storeDashboard.noKeysIssuedYetFirst")}</p>
          ) : keys ? (
            <ul className="divide-y divide-amber-500/10">
              {keys.map((k) => (
                <li key={k.id} className="flex flex-wrap items-center gap-x-3 gap-y-1 py-1.5 text-[11px]">
                  <span className="font-mono text-amber-100">{k.maskedKey}</span>
                  <span className="text-amber-100/50">{t("storeDashboard.buyer")} {k.buyerUserId.slice(0, 8)}…</span>
                  <span className="text-amber-100/50">{new Date(k.issuedAt).toLocaleDateString()}</span>
                  <span className="text-amber-100/50">
                    {k.maxDownloads === null ? t("storeDashboard.downloadsusedDownloadsUnlimited", { downloadsUsed: k.downloadsUsed }) : t("storeDashboard.downloadsusedOfMaxDownloadsDownloadsUsed", { downloadsUsed: k.downloadsUsed, maxDownloads: k.maxDownloads })}
                  </span>
                  {k.status === "revoked" ? (
                    <span className="font-bold text-red-300">{t("storeDashboard.revoked")}{k.revokedReason === "refund" ? t("storeDashboard.refunded") : ""}</span>
                  ) : (
                    <span className="font-bold text-emerald-300/90">{t("storeDashboard.active")}</span>
                  )}
                  {k.status === "active" && (
                    <button
                      onClick={() => act(k.id, "revoke")}
                      disabled={actingKey === k.id}
                      className="rounded-full border border-red-400/40 px-2 py-0.5 font-bold text-red-200 hover:bg-red-500/10 disabled:opacity-40"
                    > {t("storeDashboard.revoke")} </button>
                  )}
                  {k.revokedReason !== "refund" && (
                    <button
                      onClick={() => act(k.id, "reissue")}
                      disabled={actingKey === k.id}
                      className="rounded-full border border-amber-500/40 px-2 py-0.5 font-bold text-amber-200 hover:bg-amber-500/10 disabled:opacity-40"
                    > {t("storeDashboard.reIssue")} </button>
                  )}
                </li>
              ))}
            </ul>
          ) : null}
        </div>
      )}
    </div>
  );
}

function DigitalSalesTab() {
  const { t } = useTranslation();
  const isLight = useIsLightTheme();
  const { getAccessToken } = useAuth();
  const { gateStars: stars } = useUserMode();
  const [data, setData] = useState<DigitalSalesData | null>(null);
  const [checklist, setChecklist] = useState<DigitalChecklistStep[] | null>(null);
  const [checklistComplete, setChecklistComplete] = useState(false);
  const [products, setProducts] = useState<DigitalProductsData | null>(null);
  const [guide, setGuide] = useState<{ smart: string; low: string; high: string; blurb: string } | null>(null);
  /* Per-section load states, driven by the shared seam. The three
     endpoints used to load in ONE Promise.all: a sales failure nuked
     the whole surface behind an error panel (which also claimed "No
     creator profile yet" for plain outages), while a checklist or
     products failure was silently swallowed — the section rendered
     missing, or the pricing list rendered as a fake empty. Now each
     section settles on its own: a failure shows that section's own
     note with its own Retry in its own area, and the big card is
     reserved for all three failing at once. */
  const [sectionStates, setSectionStates] = useState<SectionStates<DigitalSectionKey>>(
    () => initialSectionStates(DIGITAL_SECTION_KEYS),
  );
  /* Every digital endpoint answers a profile-less account with the
     same 404 { error: "NO_PROFILE" } — a settled state, not a
     failure; it keeps the setup panel below. */
  const [noProfile, setNoProfile] = useState(false);
  const [logging, setLogging] = useState<string | null>(null);
  const [pricing, setPricing] = useState<string | null>(null);
  const [customPrices, setCustomPrices] = useState<Record<string, string>>({});
  const [notice, setNotice] = useState<string | null>(null);

  /* One section's fetch. Resolves true when the account has no
     creator profile (the endpoint's 404 NO_PROFILE) so the caller
     settles the section ok and the tab shows its setup panel. */
  const fetchDigitalSection = useCallback(async (key: DigitalSectionKey): Promise<boolean> => {
    const token = await getAccessToken();
    if (key === "sales") {
      const res = await digitalAuthed("/api/store/sales", token);
      const body = (await res.json().catch(() => ({}))) as DigitalSalesData & { error?: string; message?: string };
      if (!res.ok) {
        if (res.status === 404 && body.error === "NO_PROFILE") return true;
        throw new Error(apiErrorMessage(body, t("storeDashboard.couldnTLoadYourSales")));
      }
      setData(body);
      return false;
    }
    if (key === "checklist") {
      const res = await digitalAuthed("/api/store/checklist", token);
      const body = (await res.json().catch(() => ({}))) as { steps?: DigitalChecklistStep[]; complete?: boolean; error?: string };
      if (!res.ok) {
        if (res.status === 404 && body.error === "NO_PROFILE") return true;
        throw new Error(t("storeDashboard.couldnTLoadYourChecklist"));
      }
      setChecklist(body.steps ?? []);
      setChecklistComplete(!!body.complete);
      return false;
    }
    const res = await digitalAuthed("/api/store/products", token);
    const body = (await res.json().catch(() => ({}))) as DigitalProductsData & { error?: string };
    if (!res.ok) {
      if (res.status === 404 && body.error === "NO_PROFILE") return true;
      throw new Error(t("storeDashboard.couldnTLoadYourProducts"));
    }
    setProducts(body);
    /* Empty-state guide: what creators in YOUR vertical charge. A
       garnish on this section — its failure never fails the section
       (the products themselves already loaded). */
    if (body.products.length === 0) {
      try {
        const g = await fetch(`/api/store/price-guide?vertical=${encodeURIComponent(body.vertical)}&kind=track`);
        const gb = (await g.json().catch(() => ({}))) as {
          guide?: { track?: { smart: string; low: string; high: string; blurb: string } };
        };
        if (gb.guide?.track) setGuide(gb.guide.track);
      } catch { /* the guide is a garnish — the section already loaded */ }
    }
    return false;
  }, [getAccessToken]);

  const loadSection = useCallback(async (key: DigitalSectionKey) => {
    setSectionStates((prev) => markSectionLoading(prev, key));
    try {
      const noProf = await fetchDigitalSection(key);
      if (noProf) setNoProfile(true);
      setSectionStates((prev) => settleSection(prev, key, true));
    } catch {
      setSectionStates((prev) => settleSection(prev, key, false));
    }
  }, [fetchDigitalSection]);

  const loadAllSections = useCallback(() => {
    void Promise.allSettled(DIGITAL_SECTION_KEYS.map((k) => loadSection(k)));
  }, [loadSection]);

  useEffect(() => {
    loadAllSections();
  }, [loadAllSections]);

  /* A section's Retry refetches ONLY that section. */
  const retryDigitalSection = (key: DigitalSectionKey) => {
    void loadSection(key);
  };

  /* The total-failure card's Try again refetches the failed set. */
  const retryFailedDigitalSections = () => {
    for (const k of sectionsToRefetch(DIGITAL_SECTION_KEYS, sectionStates)) {
      void loadSection(k);
    }
  };

  async function applyPrice(kind: string, id: string, priceCents: number) {
    const key = `${kind}:${id}`;
    setPricing(key);
    setNotice(null);
    try {
      const token = await getAccessToken();
      const res = await digitalAuthed("/api/store/price", token, {
        method: "PATCH",
        body: JSON.stringify({ kind, id, priceCents }),
      });
      const body = (await res.json().catch(() => ({}))) as {
        error?: string; message?: string;
        product?: { price: string; youKeep: string; title: string; forSale: boolean };
      };
      if (!res.ok || !body.product) throw new Error(apiErrorMessage(body, i18n.t("storeDashboard.couldnTSetPrice")));
      setNotice(
        i18n.t("storeDashboard.titlePricedAtPriceYou", { title: body.product.title, price: body.product.price, youKeep: body.product.youKeep, selling: body.product.forSale ? "It's live. Go get paid. 👑" : "Publish it to start selling." })
      );
      /* A price change moves the products list AND the sales totals —
         refresh exactly those two sections, not the whole surface. */
      await Promise.allSettled([loadSection("sales"), loadSection("products")]);
    } catch (err) {
      setNotice(plainErrorText(err, i18n.t("storeDashboard.couldnTSetPrice")));
    } finally {
      setPricing(null);
    }
  }

  async function smartPrice(p: DigitalProduct) {
    const key = `${p.kind}:${p.id}`;
    setPricing(key);
    setNotice(null);
    try {
      const token = await getAccessToken();
      const res = await digitalAuthed("/api/store/suggest-price", token, {
        method: "POST",
        body: JSON.stringify({ kind: p.kind, itemId: p.id }),
      });
      const body = (await res.json().catch(() => ({}))) as {
        error?: string; message?: string; suggestedCents?: number; suggested?: string; youKeep?: string; blurb?: string;
      };
      if (!res.ok || body.suggestedCents == null) throw new Error(apiErrorMessage(body, i18n.t("storeDashboard.couldnTSuggestPrice")));
      setPricing(null);
      await applyPrice(p.kind, p.id, body.suggestedCents);
    } catch (err) {
      setNotice(plainErrorText(err, i18n.t("storeDashboard.couldnTSuggestPrice")));
      setPricing(null);
    }
  }

  async function logToTracker(saleId: string) {
    setLogging(saleId);
    setNotice(null);
    try {
      const token = await getAccessToken();
      const res = await digitalAuthed("/api/store/log-to-tracker", token, {
        method: "POST",
        body: JSON.stringify({ saleId }),
      });
      const body = (await res.json().catch(() => ({}))) as { error?: string; message?: string; entry?: { amount: string } };
      if (!res.ok) throw new Error(apiErrorMessage(body, i18n.t("storeDashboard.couldnTLogThisSale")));
      setNotice(i18n.t("storeDashboard.loggedAmountToYourMoney", { amount: body.entry?.amount ?? "" }));
      /* The logged flag lives in the sales section — refresh it alone. */
      await loadSection("sales");
    } catch (err) {
      setNotice(plainErrorText(err, i18n.t("storeDashboard.couldnTLogThisSale")));
    } finally {
      setLogging(null);
    }
  }

  function feePreview(cents: number): string {
    /* The digital-store rail charges the flat shop fee (5%,
       STOREFRONT_PLATFORM_FEE_BPS via routes/store.ts) — the preview
       derives from the same mirror constant, never its own percent. */
    const fee = storefrontFeeCents(cents);
    return i18n.t("storeDashboard.youKeepToFixedToFixedPlatform", { toFixed: (fee / 100).toFixed(2) });
  }

  return (
    <div>
      <div className="flex items-center gap-3">
        <TrendingUp className="h-8 w-8 text-amber-300" />
        <div>
          <h2 className="text-2xl font-bold text-amber-200">{t("storeDashboard.digitalSales")}</h2>
          <p className="mt-1 text-sm text-amber-100/60"> {t("storeDashboard.createItPublishItSell")} </p>
          {data?.profileUrl && (
            <Link href={data.profileUrl} className="mt-2 inline-flex items-center gap-1.5 text-sm text-amber-300 hover:underline">
              <ExternalLink className="h-4 w-4" /> {t("storeDashboard.viewYourPublicProfile")} </Link>
          )}
        </div>
      </div>

      {notice && (
        <div className="mt-4 rounded-xl border border-amber-500/30 bg-amber-950/30 p-4 text-sm text-amber-200">
          {notice}
        </div>
      )}

      {noProfile ? (
        <div className={`${isLight ? "mt-8 rounded-2xl border border-amber-500/30 bg-gradient-to-b from-[#F7ECD2] to-[#FCF7EA] p-10 text-center" : "mt-8 rounded-2xl border border-amber-500/30 bg-gradient-to-b from-[#171204] to-[#0d0a04] p-10 text-center"}`}>
          <div className="text-4xl">🎤</div>
          <h2 className="mt-4 text-xl font-bold text-amber-200">{t("storeDashboard.noCreatorProfileYet")}</h2>
          <p className="mt-2 text-amber-100/60"> {t("storeDashboard.setUpYourCreatorProfile2")} </p>
          <button
            type="button"
            onClick={loadAllSections}
            className="mt-4 inline-flex items-center gap-2 rounded-full bg-primary px-6 py-2.5 font-bold text-black hover:brightness-110"
          >
            <RotateCcw className="h-4 w-4" /> {t("storeDashboard.tryAgain")} </button>
        </div>
      ) : allSectionsFailed(DIGITAL_SECTION_KEYS, sectionStates) ? (
        /* The big card is reserved for a TOTAL failure — all three
           sections down. Anything less renders the sections that
           loaded, with notes on the ones that didn't. */
        <div data-testid="store-digital-total-failure" className={`${isLight ? "mt-8 rounded-2xl border border-amber-500/30 bg-gradient-to-b from-[#F7ECD2] to-[#FCF7EA] p-10 text-center" : "mt-8 rounded-2xl border border-amber-500/30 bg-gradient-to-b from-[#171204] to-[#0d0a04] p-10 text-center"}`}>
          <AlertTriangle className="mx-auto h-10 w-10 text-primary" />
          <h2 className="mt-4 text-xl font-bold text-amber-200">{t("storeDashboard.couldnTLoadYourDigital")}</h2>
          <p className="mt-2 text-amber-100/60"> {t("storeDashboard.somethingWentWrongOnOur6")} </p>
          <button
            type="button"
            onClick={retryFailedDigitalSections}
            className="mt-4 inline-flex items-center gap-2 rounded-full bg-primary px-6 py-2.5 font-bold text-black hover:brightness-110"
          >
            <RotateCcw className="h-4 w-4" /> {t("storeDashboard.tryAgain")} </button>
        </div>
      ) : (
        <>
          {/* ── GET PAID CHECKLIST — the finale, leading the dashboard ── */}
          {sectionStates.checklist === "failed" ? (
            <DigitalSectionFailure testId={t("storeDashboard.storeDigitalChecklistFailure")} label={t("storeDashboard.yourGetPaidChecklist")} onRetry={() => retryDigitalSection("checklist")} />
          ) : sectionStates.checklist === "loading" && !checklist ? (
            <div className="mt-6 flex justify-center py-6"><Loader2 className="h-6 w-6 animate-spin text-amber-400" /></div>
          ) : checklist && (
            <div className={`${isLight ? "mt-6 rounded-2xl border border-amber-400/40 bg-gradient-to-b from-[#F7ECD2] to-[#FCF7EA] p-6 shadow-[0_0_30px_rgba(201,162,39,0.15)]" : "mt-6 rounded-2xl border border-amber-400/40 bg-gradient-to-b from-[#1d1606] to-[#0d0a04] p-6 shadow-[0_0_30px_rgba(201,162,39,0.15)]"}`}>
              <h2 className="flex items-center gap-2 text-lg font-bold text-amber-200">
                <ListChecks className="h-5 w-5" /> {t("storeDashboard.getPaidChecklist")} {checklistComplete && <span className="text-sm font-normal text-amber-300">{t("storeDashboard.youReFullyLive")}</span>}
              </h2>
              <div className="mt-4 space-y-3">
                {checklist.map((s) => (
                  <div
                    key={s.id}
                    className={`flex items-center gap-4 rounded-xl border p-4 ${
                      s.done ? "border-green-500/30 bg-green-950/20" : isLight ? "border-[#C9A84C]/30 bg-[#F7ECD2]/70" : "border-amber-500/15 bg-black/40"
                    }`}
                  >
                    {s.done ? (
                      <CheckCircle2 className="h-6 w-6 shrink-0 text-green-400" />
                    ) : (
                      <CircleDashed className="h-6 w-6 shrink-0 text-amber-400/60" />
                    )}
                    <div className="min-w-0 flex-1">
                      <div className={`font-bold ${s.done ? "text-green-200" : "text-amber-100"}`}>{s.label}</div>
                      <div className="text-sm text-amber-100/50">{s.detail}</div>
                    </div>
                    {!s.done &&
                      (s.cta.href.startsWith("#") ? (
                        <a
                          href={s.cta.href}
                          className="shrink-0 rounded-full bg-gradient-to-b from-amber-300 to-amber-600 px-4 py-2 text-xs font-bold text-black hover:brightness-110"
                        >
                          {s.cta.label}
                        </a>
                      ) : (
                        <Link
                          href={s.cta.href}
                          className="shrink-0 rounded-full bg-gradient-to-b from-amber-300 to-amber-600 px-4 py-2 text-xs font-bold text-black hover:brightness-110"
                        >
                          {s.cta.label}
                        </Link>
                      ))}
                  </div>
                ))}
              </div>
            </div>
          )}

          {/* ── PRICING — difficulty ladder ── */}
          {sectionStates.products === "failed" ? (
            <DigitalSectionFailure testId={t("storeDashboard.storeDigitalProductsFailure")} label={t("storeDashboard.yourPricingList")} onRetry={() => retryDigitalSection("products")} />
          ) : (
          <div id="pricing" className={`${isLight ? "mt-6 scroll-mt-6 rounded-2xl border border-amber-500/20 bg-gradient-to-b from-[#F7ECD2] to-[#FCF7EA] p-6" : "mt-6 scroll-mt-6 rounded-2xl border border-amber-500/20 bg-gradient-to-b from-[#141004] to-[#0d0a04] p-6"}`}>
            <h2 className="flex items-center gap-2 text-lg font-bold text-amber-200">
              <Tag className="h-5 w-5" /> {t("storeDashboard.priceYourContent")} </h2>
            <p className="mt-1 text-sm text-amber-100/60">
              {stars === 1
                ? t("storeDashboard.oneTapAndItS")
                : stars <= 3
                  ? t("storeDashboard.pickProvenPricePointOr")
                  : t("storeDashboard.fullControlAnyPriceYou")}{" "} {t("storeDashboard.youAlwaysKeep95")} </p>

            {sectionStates.products === "loading" && !products ? (
              <div className="mt-4 flex justify-center py-6"><Loader2 className="h-6 w-6 animate-spin text-amber-400" /></div>
            ) : products && products.products.length === 0 ? (
              <div className={`mt-4 rounded-xl border p-6 text-center ${isLight ? "border-[#C9A84C]/30 bg-[#F7ECD2]/70" : "border-amber-500/20 bg-black/40"}`}>
                <div className="text-4xl">💰</div>
                <h3 className="mt-2 text-lg font-bold text-amber-200">{t("storeDashboard.listYourFirstProduct")}</h3>
                <p className="mx-auto mt-2 max-w-md text-sm text-amber-100/60"> {t("storeDashboard.uploadTrackVideoCourseOr")} {guide && products && (
                    <>
                      {" "}{t("storeDashboard.hereSWhat")} {products.verticalLabel.toLowerCase()} {t("storeDashboard.creatorsChargeForTrack")}{" "}
                      <span className="font-bold text-amber-300">{guide.smart}</span> {t("storeDashboard.usually")} {guide.low}–{guide.high}).
                    </>
                  )}
                </p>
                {guide && <p className="mx-auto mt-2 max-w-md text-xs text-amber-100/50">{guide.blurb}</p>}
                {products.profileUrl && (
                  <Link
                    href={products.profileUrl}
                    className="mt-4 inline-flex items-center gap-1.5 rounded-full bg-gradient-to-b from-amber-300 to-amber-600 px-5 py-2.5 text-sm font-bold text-black hover:brightness-110"
                  >
                    <ExternalLink className="h-4 w-4" /> {t("storeDashboard.goToYourProfile")} </Link>
                )}
              </div>
            ) : (
              <div className="mt-4 space-y-3">
                {products?.products.map((p) => {
                  const key = `${p.kind}:${p.id}`;
                  const busy = pricing === key;
                  const custom = customPrices[key] ?? "";
                  const customCents = Math.round(Number(custom) * 100);
                  return (
                    <div key={key} className={`rounded-xl border p-4 ${isLight ? "border-[#C9A84C]/30 bg-[#F7ECD2]/70" : "border-amber-500/10 bg-black/40"}`}>
                      <div className="flex items-center gap-3">
                        {p.artworkUrl ? (
                          <img loading="lazy" src={p.artworkUrl} alt={p.title} className="h-12 w-12 rounded-lg object-cover" />
                        ) : (
                          <div className="flex h-12 w-12 items-center justify-center rounded-lg bg-amber-900/30 text-xl">👑</div>
                        )}
                        <div className="min-w-0 flex-1">
                          <div className="text-xs uppercase tracking-widest text-amber-400/70">
                            {(KIND_LABELS as Record<string, string>)[p.kind] ?? p.kind}
                          </div>
                          <div className="truncate font-bold text-amber-100">{p.title}</div>
                          <div className="text-xs text-amber-100/50">
                            {p.forSale ? (
                              <>{t("storeDashboard.onSaleAt")} <span className="font-semibold text-amber-300">{p.price}</span> {t("storeDashboard.youKeep")} {p.youKeep}</>
                            ) : p.isPublished ? (
                              t("storeDashboard.publishedNoPriceYetPrice")
                            ) : (
                              t("storeDashboard.draftPublishItFromYour")
                            )}
                          </div>
                        </div>
                        <Link href={p.buyUrl} className="shrink-0 text-xs text-amber-300 hover:underline"> {t("storeDashboard.dropPage")} </Link>
                      </div>

                      {/* 1★ — always visible: the primary pricing action is never gated */}
                      <div className="mt-3 flex flex-wrap items-center gap-2">
                        <button
                          onClick={() => smartPrice(p)}
                          disabled={busy}
                          className="inline-flex items-center gap-1.5 rounded-full bg-gradient-to-b from-amber-300 to-amber-600 px-4 py-2 text-xs font-bold text-black hover:brightness-110 disabled:opacity-60"
                        >
                          {busy ? <Loader2 className="h-4 w-4 animate-spin" /> : <Wand2 className="h-4 w-4" />} {t("storeDashboard.smartPriceItForMe")} </button>

                        {/* 2-3★ — guided presets */}
                        <span data-min-stars="2" className="inline-flex flex-wrap items-center gap-2">
                          <DigitalPresetButtons
                            kind={p.kind}
                            busy={busy}
                            onPick={(cents) => applyPrice(p.kind, p.id, cents)}
                          />
                        </span>

                        {/* 4-6★ — full control */}
                        <span data-min-stars="4" className="inline-flex items-center gap-2">
                          <span className="text-xs text-amber-100/50">$</span>
                          <input
                            aria-label={t("storeDashboard.customPriceInDollars")}
                            value={custom}
                            onChange={(e) => setCustomPrices((m) => ({ ...m, [key]: e.target.value.replace(/[^0-9.]/g, "") }))}
                            placeholder="9.99"
                            inputMode="decimal"
                            className="w-20 rounded-lg border border-amber-500/30 bg-black px-2 py-1.5 text-sm text-amber-100 placeholder:text-amber-100/50"
                          />
                          <button
                            onClick={() => customCents > 0 && applyPrice(p.kind, p.id, customCents)}
                            disabled={busy || !(customCents > 0)}
                            className="rounded-full border border-amber-500/40 px-3 py-1.5 text-xs font-bold text-amber-200 hover:bg-amber-500/10 disabled:opacity-40"
                          > {t("storeDashboard.setPrice")} </button>
                        </span>
                      </div>
                      <span data-min-stars="4" className="mt-1 block text-xs text-amber-100/50">
                        {customCents > 0 ? feePreview(customCents) : t("storeDashboard.typeCustomPriceToSee")}
                      </span>
                      <DigitalBumpEditor product={p} candidates={products?.products ?? []} />
                      <DigitalLicenseEditor product={p} />
                    </div>
                  );
                })}
              </div>
            )}
          </div>
          )}

          {/* ── Bundles (Stack-100 #3 F15): the seller's bundle desk —
               its own section with its own load state, like the rest. ── */}
          <BundlesPanel />

          {/* ── Totals (never gated): a sales failure shows its own
               note here — never fake zero totals in its place. ── */}
          {sectionStates.sales === "failed" ? (
            <DigitalSectionFailure testId={t("storeDashboard.storeDigitalSalesFailure")} label={t("storeDashboard.yourSalesTotals")} onRetry={() => retryDigitalSection("sales")} />
          ) : sectionStates.sales === "loading" && !data ? (
            <div className="mt-6 flex justify-center py-6"><Loader2 className="h-6 w-6 animate-spin text-amber-400" /></div>
          ) : null}
          {data && sectionStates.sales !== "failed" && (
            <>
              <div className="mt-6 grid grid-cols-2 gap-4 md:grid-cols-4">
                <div className={`${isLight ? "rounded-2xl border border-amber-500/20 bg-gradient-to-b from-[#F7ECD2] to-[#FCF7EA] p-5" : "rounded-2xl border border-amber-500/20 bg-gradient-to-b from-[#141004] to-[#0d0a04] p-5"}`}>
                  <div className="text-xs uppercase tracking-widest text-amber-400/70">{t("storeDashboard.sales")}</div>
                  <div className="mt-1 text-2xl font-bold text-amber-200">{data.totals.sales}</div>
                </div>
                <div className={`${isLight ? "rounded-2xl border border-amber-500/20 bg-gradient-to-b from-[#F7ECD2] to-[#FCF7EA] p-5" : "rounded-2xl border border-amber-500/20 bg-gradient-to-b from-[#141004] to-[#0d0a04] p-5"}`}>
                  <div className="text-xs uppercase tracking-widest text-amber-400/70">{t("storeDashboard.gross")}</div>
                  <div className="mt-1 text-2xl font-bold text-amber-200">{data.totals.gross}</div>
                </div>
                <div className={`${isLight ? "rounded-2xl border border-amber-500/20 bg-gradient-to-b from-[#F7ECD2] to-[#FCF7EA] p-5" : "rounded-2xl border border-amber-500/20 bg-gradient-to-b from-[#141004] to-[#0d0a04] p-5"}`}>
                  <div className="text-xs uppercase tracking-widest text-amber-400/70"> {t("storeDashboard.platformFee")}{data.platformFeePct}%)
                  </div>
                  <div className="mt-1 text-2xl font-bold text-amber-100/70">{data.totals.platformFee}</div>
                </div>
                <div className={`${isLight ? "rounded-2xl border border-amber-400/40 bg-gradient-to-b from-[#F7ECD2] to-[#FCF7EA] p-5 shadow-[0_0_30px_rgba(201,162,39,0.15)]" : "rounded-2xl border border-amber-400/40 bg-gradient-to-b from-[#1d1606] to-[#0d0a04] p-5 shadow-[0_0_30px_rgba(201,162,39,0.15)]"}`}>
                  <div className="flex items-center gap-1.5 text-xs uppercase tracking-widest text-amber-300">
                    <PiggyBank className="h-4 w-4" /> {t("storeDashboard.yourCutPendingPayout")} </div>
                  <div className="mt-1 text-2xl font-bold text-amber-300">{data.totals.pendingPayout}</div>
                </div>
              </div>

              <div className={`mt-4 flex items-start gap-2 rounded-xl border p-4 text-xs ${isLight ? "border-[#C9A84C]/30 bg-[#F7ECD2]/70 text-[#6B5B36]" : "border-amber-500/20 bg-black/40 text-amber-100/60"}`}>
                <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-amber-400" />
                <span>
                  {data.payoutNote} {t("storeDashboard.realMoneyRealDollarsCompletely")} </span>
              </div>

              {data.byKind.length > 0 && (
                <div className={`${isLight ? "mt-6 rounded-2xl border border-amber-500/20 bg-gradient-to-b from-[#F7ECD2] to-[#FCF7EA] p-6" : "mt-6 rounded-2xl border border-amber-500/20 bg-gradient-to-b from-[#141004] to-[#0d0a04] p-6"}`}>
                  <h2 className="flex items-center gap-2 text-lg font-bold text-amber-200">
                    <Sparkles className="h-5 w-5" /> {t("storeDashboard.whatSSelling")} </h2>
                  <div className="mt-4 grid gap-3 sm:grid-cols-2 md:grid-cols-3">
                    {data.byKind.map((k) => (
                      <div key={k.kind} className={`rounded-xl border p-4 ${isLight ? "border-[#C9A84C]/30 bg-[#F7ECD2]/70" : "border-amber-500/10 bg-black/40"}`}>
                        <div className="text-xs uppercase tracking-widest text-amber-400/70">
                          {(KIND_LABELS as Record<string, string>)[k.kind] ?? k.kind}
                        </div>
                        <div className="mt-1 text-xl font-bold text-amber-200">{k.gross}</div>
                        <div className="text-xs text-amber-100/50">
                          {k.sales} {t("storeDashboard.sale")}{k.sales === 1 ? "" : "s"} {t("storeDashboard.youKeep")} {k.creatorAmount}
                        </div>
                      </div>
                    ))}
                  </div>
                </div>
              )}

              <div className={`${isLight ? "mt-6 rounded-2xl border border-amber-500/20 bg-gradient-to-b from-[#F7ECD2] to-[#FCF7EA] p-6" : "mt-6 rounded-2xl border border-amber-500/20 bg-gradient-to-b from-[#141004] to-[#0d0a04] p-6"}`}>
                <h2 className="flex items-center gap-2 text-lg font-bold text-amber-200">
                  <BadgeDollarSign className="h-5 w-5" /> {t("storeDashboard.recentSales")} </h2>
                {data.sales.length === 0 ? (
                  <p className="mt-4 text-amber-100/60"> {t("storeDashboard.noSalesYetPutPrice")} </p>
                ) : (
                  <div className="mt-4 space-y-3">
                    {data.sales.map((s) => (
                      <div key={s.id} className={`flex items-center gap-4 rounded-xl border p-4 ${isLight ? "border-[#C9A84C]/30 bg-[#F7ECD2]/70" : "border-amber-500/10 bg-black/40"}`}>
                        <div className="min-w-0 flex-1">
                          <div className="text-xs uppercase tracking-widest text-amber-400/70">
                            {(KIND_LABELS as Record<string, string>)[s.itemKind] ?? s.itemKind}
                          </div>
                          <Link href={s.buyUrl} className="truncate font-bold text-amber-100 hover:text-amber-300 hover:underline">
                            {s.itemTitle}
                          </Link>
                          <div className="text-xs text-amber-100/50">
                            {new Date(s.soldAt).toLocaleString()} · {s.gross} {t("storeDashboard.sale2")} {s.platformFee} {t("storeDashboard.fee4")}{" "}
                            <span className="font-semibold text-amber-200">{t("storeDashboard.youKeep2")} {s.creatorAmount}</span>
                          </div>
                          {s.lines?.filter((l) => l.kind === "bump").map((l, i) => (
                            <div key={i} className="mt-0.5 text-xs text-amber-100/60"> {t("storeDashboard.addOn3")} <span className="font-semibold text-amber-200">{l.title}</span> ·{" "}
                              ${(l.grossCents / 100).toFixed(2)} {t("storeDashboard.youKeep3")}{(l.creatorAmountCents / 100).toFixed(2)}
                            </div>
                          ))}
                        </div>
                        {s.loggedToTracker ? (
                          <span className="inline-flex shrink-0 items-center gap-1.5 rounded-full border border-green-500/30 bg-green-950/30 px-3 py-1.5 text-xs font-semibold text-green-300">
                            <CheckCircle2 className="h-4 w-4" /> {t("storeDashboard.inMoneyTracker")} </span>
                        ) : (
                          <button
                            onClick={() => logToTracker(s.id)}
                            disabled={logging === s.id}
                            className="inline-flex shrink-0 items-center gap-1.5 rounded-full bg-gradient-to-b from-amber-300 to-amber-600 px-4 py-2 text-xs font-bold text-black hover:brightness-110 disabled:opacity-60"
                          >
                            {logging === s.id ? <Loader2 className="h-4 w-4 animate-spin" /> : <PlusCircle className="h-4 w-4" />} {t("storeDashboard.logToMoneyTracker")} </button>
                        )}
                      </div>
                    ))}
                  </div>
                )}
                <Link href="/coach?tab=money" className="mt-4 inline-flex items-center gap-1.5 text-sm text-amber-300 hover:underline">
                  <Wallet className="h-4 w-4" /> {t("storeDashboard.openMoneyTracker")} </Link>
              </div>
            </>
          )}
        </>
      )}
    </div>
  );
}

/* ── Bundles desk (Stack-100 #3, feature #15) ─────────────────────────────
   A bundle is 2+ of the seller's own sellable products at one price
   (server: a playlists row with kind='bundle'). This panel is fully
   self-contained — own load, own failure state, own retry — so a
   bundles outage never touches the rest of the dashboard. Edits apply
   to future sales only; the server note says so on every save. */

interface BundleContentDTO {
  kind: string;
  id: string;
  title: string;
  listPriceCents: number;
  listPrice: string;
  sellable?: boolean;
}
interface BundleDTO {
  id: string;
  title: string;
  priceCents: number;
  price: string;
  isPublic: boolean;
  contents: BundleContentDTO[];
  sumCents: number;
  sum: string;
  savingsCents: number;
  savings: string;
  buyUrl: string;
  sellable?: boolean;
  salesCount?: number;
}
interface SellableItemDTO {
  kind: string;
  id: string;
  title: string;
  listPriceCents: number;
  listPrice: string;
}
interface BundlesData {
  bundles: BundleDTO[];
  sellable: SellableItemDTO[];
}

function BundlesPanel() {
  const { t } = useTranslation();
  const isLight = useIsLightTheme();
  const { getAccessToken } = useAuth();
  const [data, setData] = useState<BundlesData | null>(null);
  const [failed, setFailed] = useState(false);
  const [noProfile, setNoProfile] = useState(false);
  const [title, setTitle] = useState("");
  const [priceDollars, setPriceDollars] = useState("");
  const [picked, setPicked] = useState<Set<string>>(new Set());
  const [busy, setBusy] = useState(false);
  const [formError, setFormError] = useState<string | null>(null);
  const [savedNote, setSavedNote] = useState<string | null>(null);
  const [editPrices, setEditPrices] = useState<Record<string, string>>({});
  const [savingId, setSavingId] = useState<string | null>(null);

  const load = useCallback(async () => {
    setFailed(false);
    try {
      const token = await getAccessToken();
      const res = await digitalAuthed("/api/store/bundles", token);
      if (res.status === 404) {
        setNoProfile(true);
        return;
      }
      if (!res.ok) throw new Error(t("storeDashboard.loadFailed"));
      setData((await res.json()) as BundlesData);
    } catch {
      setFailed(true);
    }
  }, [getAccessToken]);

  useEffect(() => {
    void load();
  }, [load]);

  if (noProfile) return null;

  const cardCls = isLight
    ? "mt-6 rounded-2xl border border-amber-500/20 bg-gradient-to-b from-[#F7ECD2] to-[#FCF7EA] p-6"
    : "mt-6 rounded-2xl border border-amber-500/20 bg-gradient-to-b from-[#141004] to-[#0d0a04] p-6";
  const headCls = isLight ? "text-[#2A1E07]" : "text-amber-200";
  const subCls = isLight ? "text-[#6B5B36]" : "text-amber-100/60";

  const pickedItems = (data?.sellable ?? []).filter((s) => picked.has(`${s.kind}:${s.id}`));
  const pickedSumCents = pickedItems.reduce((a, s) => a + s.listPriceCents, 0);
  const priceCents = Math.round(Number.parseFloat(priceDollars || "0") * 100);
  const savingCents = pickedSumCents > 0 && priceCents > 0 ? Math.max(0, pickedSumCents - priceCents) : 0;
  const canCreate = title.trim().length > 0 && priceCents >= 50 && pickedItems.length >= 2 && !busy;

  function togglePick(key: string) {
    setPicked((prev) => {
      const next = new Set(prev);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });
  }

  async function createBundle() {
    if (!canCreate) return;
    setBusy(true);
    setFormError(null);
    setSavedNote(null);
    try {
      const token = await getAccessToken();
      const res = await digitalAuthed("/api/store/bundles", token, {
        method: "POST",
        body: JSON.stringify({
          title: title.trim(),
          priceCents,
          items: pickedItems.map((s) => ({ kind: s.kind, id: s.id })),
        }),
      });
      const body = (await res.json().catch(() => ({}))) as { message?: string; error?: string };
      if (!res.ok) throw new Error(apiErrorMessage(body, i18n.t("storeDashboard.couldNotCreateBundle")));
      setTitle("");
      setPriceDollars("");
      setPicked(new Set());
      setSavedNote(i18n.t("storeDashboard.bundleCreatedItSLive"));
      await load();
    } catch (err) {
      setFormError(plainErrorText(err, i18n.t("storeDashboard.couldNotCreateBundle")));
    } finally {
      setBusy(false);
    }
  }

  async function patchBundle(id: string, patch: Record<string, unknown>) {
    setSavingId(id);
    setSavedNote(null);
    try {
      const token = await getAccessToken();
      const res = await digitalAuthed(`/api/store/bundles/${id}`, token, {
        method: "PATCH",
        body: JSON.stringify(patch),
      });
      const body = (await res.json().catch(() => ({}))) as { message?: string; error?: string; note?: string };
      if (!res.ok) throw new Error(apiErrorMessage(body, i18n.t("storeDashboard.couldNotSave")));
      setSavedNote(body.note ?? i18n.t("storeDashboard.saved"));
      await load();
    } catch (err) {
      setFormError(plainErrorText(err, i18n.t("storeDashboard.couldNotSave")));
    } finally {
      setSavingId(null);
    }
  }

  return (
    <div className={cardCls} data-testid="store-bundles-panel">
      <h2 className={`flex items-center gap-2 text-lg font-bold ${headCls}`}>
        <ShoppingBag className="h-5 w-5" /> {t("storeDashboard.bundles")} </h2>
      <p className={`mt-1 text-sm ${subCls}`}> {t("storeDashboard.package2OrMoreOf")} </p>

      {failed && !data ? (
        <div className="mt-4 text-center">
          <p className={`text-sm ${subCls}`}>{t("storeDashboard.yourBundlesCouldnTLoad")}</p>
          <button
            type="button"
            onClick={() => void load()}
            className="mt-3 inline-flex items-center gap-2 rounded-full bg-primary px-5 py-2 font-bold text-black hover:brightness-110"
          >
            <RotateCcw className="h-4 w-4" /> {t("storeDashboard.tryAgain")} </button>
        </div>
      ) : !data ? (
        <div className="mt-6 flex justify-center py-4">
          <Loader2 className="h-6 w-6 animate-spin text-amber-400" />
        </div>
      ) : (
        <>
          {data.bundles.length > 0 && (
            <div className="mt-4 space-y-3">
              {data.bundles.map((b) => (
                <div
                  key={b.id}
                  className={`rounded-xl border p-4 ${isLight ? "border-[#C9A84C]/30 bg-[#F7ECD2]/70" : "border-amber-500/10 bg-black/40"}`}
                >
                  <div className="flex flex-wrap items-start justify-between gap-3">
                    <div className="min-w-0">
                      <Link href={b.buyUrl} className={`font-bold hover:underline ${headCls}`}>
                        {b.title}
                      </Link>
                      <div className={`text-xs ${subCls}`}>
                        {b.contents.length} {t("storeDashboard.items")} {b.salesCount ?? 0} {t("storeDashboard.sale")}{(b.salesCount ?? 0) === 1 ? "" : "s"} ·{" "} {t("storeDashboard.boughtSeparately")} {b.sum}
                        {b.savingsCents > 0 ? t("storeDashboard.fansSaveSavings", { savings: b.savings }) : ""}
                      </div>
                      <div className={`mt-1 text-xs ${subCls}`}>
                        {b.contents.map((c) => c.title).join(" · ")}
                      </div>
                    </div>
                    <span
                      className={`inline-flex shrink-0 items-center rounded-full border px-3 py-1 text-xs font-semibold ${
                        !b.isPublic
                          ? "border-amber-500/30 text-amber-200/70"
                          : b.sellable
                            ? "border-green-500/30 bg-green-950/30 text-green-300"
                            : "border-red-500/30 bg-red-950/30 text-red-300"
                      }`}
                    >
                      {!b.isPublic ? t("storeDashboard.private") : b.sellable ? t("storeDashboard.live") : t("storeDashboard.needsAttentionItemStoppedSelling")}
                    </span>
                  </div>
                  <div className="mt-3 flex flex-wrap items-center gap-2">
                    <span className={`text-sm ${subCls}`}>{t("storeDashboard.bundlePrice")}</span>
                    <input
                      value={editPrices[b.id] ?? (b.priceCents / 100).toFixed(2)}
                      onChange={(e) => setEditPrices((p) => ({ ...p, [b.id]: e.target.value }))}
                      inputMode="decimal"
                      aria-label={t("storeDashboard.priceForTitle", { title: b.title })}
                      className="w-24 rounded-lg border border-amber-500/30 bg-black/40 px-2 py-1.5 text-sm font-bold text-amber-200 outline-none focus:border-amber-400"
                    />
                    <button
                      type="button"
                      disabled={savingId === b.id}
                      onClick={() => {
                        const cents = Math.round(Number.parseFloat(editPrices[b.id] ?? "0") * 100);
                        if (Number.isFinite(cents) && cents >= 50) void patchBundle(b.id, { priceCents: cents });
                      }}
                      className="rounded-full border border-amber-500/40 px-3 py-1.5 text-xs font-bold text-amber-200 hover:bg-amber-500/10 disabled:opacity-40"
                    >
                      {savingId === b.id ? t("storeDashboard.saving") : t("storeDashboard.savePrice")}
                    </button>
                    <button
                      type="button"
                      disabled={savingId === b.id}
                      onClick={() => void patchBundle(b.id, { isPublic: !b.isPublic })}
                      className="rounded-full border border-amber-500/40 px-3 py-1.5 text-xs font-bold text-amber-200 hover:bg-amber-500/10 disabled:opacity-40"
                    >
                      {b.isPublic ? t("storeDashboard.makePrivate") : t("storeDashboard.makePublic")}
                    </button>
                    <Link href={b.buyUrl} className="inline-flex items-center gap-1 text-xs text-amber-300 hover:underline">
                      <ExternalLink className="h-3.5 w-3.5" /> {t("storeDashboard.dropPage")} </Link>
                  </div>
                </div>
              ))}
            </div>
          )}

          <div className={`mt-5 rounded-xl border p-4 ${isLight ? "border-[#C9A84C]/30 bg-[#F7ECD2]/70" : "border-amber-500/10 bg-black/40"}`}>
            <div className={`text-sm font-bold ${headCls}`}>{t("storeDashboard.buildNewBundle")}</div>
            {data.sellable.length < 2 ? (
              <p className={`mt-2 text-sm ${subCls}`}> {t("storeDashboard.youNeedAtLeast2")} </p>
            ) : (
              <>
                <div className="mt-3 grid gap-2 sm:grid-cols-2">
                  {data.sellable.map((s) => {
                    const key = `${s.kind}:${s.id}`;
                    const on = picked.has(key);
                    return (
                      <button
                        key={key}
                        type="button"
                        onClick={() => togglePick(key)}
                        aria-pressed={on}
                        className={`flex items-center justify-between gap-2 rounded-lg border px-3 py-2 text-left text-sm transition ${
                          on
                            ? "border-amber-400 bg-amber-500/15 text-amber-100"
                            : "border-amber-500/20 text-amber-100/70 hover:bg-amber-500/5"
                        }`}
                      >
                        <span className="min-w-0">
                          <span className="block truncate font-semibold">{s.title}</span>
                          <span className="block text-xs opacity-60">
                            {(KIND_LABELS as Record<string, string>)[s.kind] ?? s.kind}
                          </span>
                        </span>
                        <span className="shrink-0 font-bold">{s.listPrice}</span>
                      </button>
                    );
                  })}
                </div>
                <div className="mt-3 flex flex-wrap items-center gap-2">
                  <input
                    value={title}
                    onChange={(e) => setTitle(e.target.value)}
                    placeholder={t("storeDashboard.bundleNameEGFull")}
                    aria-label={t("storeDashboard.bundleName")}
                    className="min-w-52 flex-1 rounded-lg border border-amber-500/30 bg-black/40 px-3 py-2 text-sm text-amber-100 outline-none focus:border-amber-400"
                  />
                  <span className={`text-sm ${subCls}`}>$</span>
                  <input
                    value={priceDollars}
                    onChange={(e) => setPriceDollars(e.target.value)}
                    inputMode="decimal"
                    placeholder="12.99"
                    aria-label={t("storeDashboard.bundlePriceInDollars")}
                    className="w-24 rounded-lg border border-amber-500/30 bg-black/40 px-2 py-2 text-sm font-bold text-amber-200 outline-none focus:border-amber-400"
                  />
                  <button
                    type="button"
                    onClick={() => void createBundle()}
                    disabled={!canCreate}
                    className="inline-flex items-center gap-1.5 rounded-full bg-gradient-to-b from-amber-300 to-amber-600 px-5 py-2 text-sm font-bold text-black hover:brightness-110 disabled:opacity-50"
                  >
                    {busy ? <Loader2 className="h-4 w-4 animate-spin" /> : <Plus className="h-4 w-4" />} {t("storeDashboard.createBundle")} </button>
                </div>
                <p className={`mt-2 text-xs ${subCls}`}>
                  {pickedItems.length < 2
                    ? t("storeDashboard.pickAtLeast2Items", { length: pickedItems.length })
                    : t("storeDashboard.boughtSeparatelyToFixed", { toFixed: (pickedSumCents / 100).toFixed(2) }) +
                      (savingCents > 0
                        ? t("storeDashboard.atThisPriceFansSave", { toFixed: (savingCents / 100).toFixed(2) })
                        : t("storeDashboard.thisPriceShowsNoSaving"))}
                </p>
              </>
            )}
            {formError && <p role="alert" className="mt-2 text-sm font-semibold text-red-300">{formError}</p>}
            {savedNote && <p role="status" className="mt-2 text-sm font-semibold text-green-300">{savedNote}</p>}
          </div>
        </>
      )}
    </div>
  );
}

/* Guided presets (2-3★): fetched per kind from the price guide. */
function DigitalPresetButtons({ kind, busy, onPick }: { kind: string; busy: boolean; onPick: (cents: number) => void }) {
  const [presets, setPresets] = useState<{ cents: number; label: string }[] | null>(null);
  useEffect(() => {
    let alive = true;
    fetch(`/api/store/price-guide?kind=${encodeURIComponent(kind)}`)
      .then((r) => r.json())
      .then((b: { guide?: Record<string, { presets?: { cents: number; label: string }[] }> }) => {
        if (alive) setPresets(b.guide?.[kind]?.presets ?? null);
      })
      .catch(() => {});
    return () => {
      alive = false;
    };
  }, [kind]);
  if (!presets) return null;
  return (
    <>
      {presets.map((p) => (
        <button
          key={p.cents}
          onClick={() => onPick(p.cents)}
          disabled={busy}
          className="rounded-full border border-amber-500/40 px-3 py-1.5 text-xs font-bold text-amber-200 hover:bg-amber-500/10 disabled:opacity-40"
        >
          {p.label}
        </button>
      ))}
    </>
  );
}
