import { apiErrorMessage } from "../lib/api-error";
import { useCallback, useEffect, useMemo, useState } from "react";
import { useIsLightTheme } from "@/hooks/use-is-light-theme";
import { Link, useSearch } from "wouter";
import {
  Check, Crown, Loader2, ArrowLeft, ArrowRight, Sparkles,
  BadgeCheck, Info, Star,
} from "lucide-react";
import { usePageTitle } from "@/hooks/use-page-title";
import { PricingSwitcher } from "@/components/PricingSwitcher";
import { useAuth } from "@/contexts/AuthContext";
import { useCreatorTier } from "@/hooks/use-creator-tier";
import TierBadge from "@/components/TierBadge";
import SubscriptionHistory from "@/components/SubscriptionHistory";
import { SocialProofBand } from "@/components/SocialProofBand";
import GiftMembership from "@/components/GiftMembership";
import ProfileHosting from "@/components/ProfileHosting";
import { SectionBoundary } from "@/components/SectionBoundary";
import { useTranslation } from "react-i18next";
import { EmbeddedPaymentForm } from "@/components/checkout/EmbeddedCheckout";
import { checkoutFailureCopy, postJsonWithTransportRetry } from "@/lib/checkout-fetch";
import { loginPathWithNext } from "@/lib/auth-next";
import { LocalCurrencyPrice, CurrencyHonestyNote } from "@/components/LocalCurrencyPrice";
import { CREATOR_PLANS } from "@/lib/pricing-plans";
import { useStripeMode } from "@/hooks/use-stripe-mode";
import { shouldShowTestModeNote } from "@/lib/stripe-mode";
import { pricingCardCta, paidPlanCta } from "@/lib/pricing-card-state";
import i18n from "@/lib/i18n";

/* ─── Creator pricing — Worker 12 ──────────────────────────────────────────
   The tier upgrade page. Sells the MONEY MATH, not vibes: every tier
     pays the same flat 5% platform fee (the checkout rails' truth);
     paid tiers sell their features — domain, products, analytics, boosts.
   Real USD only — Visual Bucs copy never appears here.

   Link-graph (both ways, never a dead end):
     - ?returnTo=… is THIS page's own param: checkout success/cancel links
       BACK to what the creator was doing, and a "← Back" link is always
       visible. /login does NOT read it — the signed-out checkout bounce
       rides the shared ?next= contract (loginPathWithNext) carrying this
       page and its returnTo, so sign-in lands back here, context intact.
     - Every feature row links to its feature details (detailsUrl).
     - TierBadge / MoneyWidgets / UpgradeNudge all link HERE.             */

interface PlanFeature { label: string; detailsUrl: string }
interface Plan {
  tier: "free" | "pro" | "elite";
  name: string;
  tagline: string;
  priceUsdPerMonth: number | null;
  priceConfigured: boolean;
  feeBps: number;
  feePct: string;
  aiBoostsPerMonth: number;
  features: PlanFeature[];
  breakEvenSalesUsd: number | null;
  savingsAt1kUsd: number;
}

const STAR_RANKS = [i18n.t("creatorPricing.streetPunk"), i18n.t("creatorPricing.hustler"), i18n.t("creatorPricing.gangster"), i18n.t("creatorPricing.shotCaller"), i18n.t("creatorPricing.crimeBoss"), i18n.t("creatorPricing.kingpin")];
const STAR_BLURBS = [
  i18n.t("creatorPricing.turboJustCreate"),
  i18n.t("creatorPricing.aiRunsItYouApprove"),
  i18n.t("creatorPricing.aiYourTweaks"),
  i18n.t("creatorPricing.yourCallAIAssists"),
  i18n.t("creatorPricing.proControlsUnlocked"),
  i18n.t("creatorPricing.everyKnobEverySetting"),
];

function useQuery() {
  const search = useSearch();
  return useMemo(() => new URLSearchParams(search.startsWith("?") ? search : `?${search}`), [search]);
}

export default function CreatorPricing() {
  /* W3 A-06/A-10: the two hardcoded test-mode lines on this page
     (the break-even footnote and the "Is this Visual Bucs?" FAQ
     answer) ride the server-reported mode (W2-34 pattern:
     useStripeMode → GET /api/payments/config). Only a
     server-reported LIVE mode drops the test-mode claims; test mode
     — and any unknown/unreachable answer — keeps them (fail-safe).
     The footnote is also provider-free now (A-10): it no longer
     names the payment provider in either variant. */
  const showTestModeNote = shouldShowTestModeNote(useStripeMode());
  const { t } = useTranslation();
  const isLight = useIsLightTheme();
  usePageTitle(t("creatorPricing.creatorPlansGoProKeep"), t("creatorPricing.creatorPlansForEveryLevel"));
  const query = useQuery();
  const { user, getAccessToken } = useAuth();
  const returnTo = query.get("returnTo") && query.get("returnTo")!.startsWith("/") ? query.get("returnTo")! : "/dashboard";
  const upgrade = query.get("upgrade");
  const upgradeTier = query.get("tier");

  // Plan names, prices and feature claims come from the ONE shared
  // pricing source (@/lib/pricing-plans) — the same module /pricing
  // renders — so the two pages cannot drift. The server fetch below only
  // overlays live configuration (priceConfigured, fee, break-even math).
  const sharedPlans: Plan[] = CREATOR_PLANS.map((sp) => ({
    tier: sp.tier,
    name: sp.name,
    tagline: sp.tagline,
    priceUsdPerMonth: sp.priceUsdPerMonth === 0 ? null : sp.priceUsdPerMonth,
    priceConfigured: sp.tier === "free",
    feeBps: sp.feeBps,
    feePct: sp.feePct,
    aiBoostsPerMonth: sp.aiBoostsPerMonth,
    features: sp.features,
    breakEvenSalesUsd: null,
    savingsAt1kUsd: 0,
  }));
  const [plans, setPlans] = useState<Plan[]>(sharedPlans);
  const [loading, setLoading] = useState(true);
  /* stack1300 staging-gate-api: a FAILED plans load is tracked as its
     own fact. Before this, any failure (non-ok — the staging gate's
     401 included — or a network throw) was swallowed and the static
     fallback's priceConfigured:false rendered "price coming soon"
     even with prices fully configured server-side. The paid cards now
     derive through paidPlanCta: failed load → an honest retry state,
     never a fake configuration fact. */
  const [plansLoadFailed, setPlansLoadFailed] = useState(false);
  const [buying, setBuying] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [volume, setVolume] = useState(1000); // monthly sales USD for the calculator

  const loadPlans = useCallback(async () => {
    try {
      const res = await fetch("/api/creator-tiers/plans");
      if (!res.ok) {
        setPlansLoadFailed(true);
        return;
      }
      const data = await res.json();
      const serverPlans: Plan[] = data.plans ?? [];
      setPlansLoadFailed(false);
      if (serverPlans.length > 0) {
        // Overlay live config only — names/prices/features stay on
        // the shared source above, never on a second copy.
        setPlans((prev) =>
          prev.map((sp) => {
            const srv = serverPlans.find((x) => x.tier === sp.tier);
            return srv
              ? { ...sp, priceConfigured: srv.priceConfigured, feeBps: srv.feeBps, feePct: srv.feePct, breakEvenSalesUsd: srv.breakEvenSalesUsd, savingsAt1kUsd: srv.savingsAt1kUsd }
              : sp;
          }),
        );
      }
    } catch {
      setPlansLoadFailed(true);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadPlans();
  }, [loadPlans]);

  /* Stack-300 A6: the #feature-site anchor below names the Hosting
     price twice (prose + the siteAnchorNote interpolation). The figure
     now rides the rail — the same public GET /creator-hosting/plan the
     Profile Hosting card reads — instead of a second typed copy that
     would silently lie the day the server knob (HOSTING price env)
     turns. The literal fallback is only the DTO's own ruled default,
     shown until the plan lands or if the rail is unreachable; the
     Hosting card above always shows the live configured price. */
  const [hostingPriceUsd, setHostingPriceUsd] = useState<number | null>(null);
  useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        const res = await fetch("/api/creator-hosting/plan");
        if (!res.ok) return;
        const data = (await res.json().catch(() => ({}))) as {
          plan?: { priceUsdPerMonth?: number };
        };
        const price = data.plan?.priceUsdPerMonth;
        if (!cancelled && typeof price === "number" && Number.isFinite(price)) {
          setHostingPriceUsd(price);
        }
      } catch {
        /* readout unreachable — the ruled-default fallback stands */
      }
    })();
    return () => {
      cancelled = true;
    };
  }, []);
  const hostingPrice = hostingPriceUsd ?? 9;
  const hostingPriceLabel = Number.isInteger(hostingPrice)
    ? String(hostingPrice)
    : hostingPrice.toFixed(2);

  /* Embedded checkout (2026-10-26): the plan PaymentElement mounts on
     THIS page — no redirect to a Stripe-hosted page. The legacy hosted
     /creator-tiers/checkout endpoint stays server-side as fallback. */
  const [embedded, setEmbedded] = useState<{
    tier: "pro" | "elite";
    clientSecret: string;
    subscriptionId: string;
    label: string;
  } | null>(null);
  const [embeddedDone, setEmbeddedDone] = useState<string | null>(null);

  /* stack600 plan-tier-change: an existing subscriber never hits a
     dead end here. The intent route answers mode:"change" with a
     prorated preview; the confirm panel below shows exactly what is
     charged today before anything moves, and confirming applies the
     change on the SAME subscription (price swap, never a second sub).
     currentTier comes from useCreatorTier — the same source the
     sidebar badge and Settings → Billing read.
     stack700 creator-pricing-free-card: the Free card's CTA derives
     through pricingCardCta (shared with /pricing) — a free member
     gets the "Your current plan" marker, a visitor keeps "Start
     free", and a PAID member gets no CTA at all: Free is not a
     tier-change target (the change module takes pro|elite only) and
     leaving a paid plan is the Billing cancel-and-glide path, so an
     actionable "Start free" here would promise a downgrade the
     product deliberately does not perform. */
  const me = useCreatorTier();
  const currentTier = me?.tier ?? null;
  const [changeConfirm, setChangeConfirm] = useState<{
    fromTier: string;
    fromPlanName: string;
    toTier: "pro" | "elite";
    toPlanName: string;
    amountDueTodayCents: number;
    creditCents: number;
    currency: string;
    renewalDate: string | null;
    clearsPendingCancel: boolean;
  } | null>(null);
  const [changing, setChanging] = useState(false);

  async function checkout(tier: "pro" | "elite" | "free") {
    if (tier === "free") return; // free tier has no checkout
    const paidTier: "pro" | "elite" = tier;
    if (!user) {
      window.location.href = loginPathWithNext("/creator-pricing", `returnTo=${encodeURIComponent(returnTo)}`);
      return;
    }
    setBuying(paidTier);
    setError(null);
    setEmbeddedDone(null);
    try {
      const token = await getAccessToken();
      /* Transport-resilient (stack400 lane 1): the intent POST is
         idempotency-keyed server-side, so retrying a transport
         failure replays the same subscription — never a second one.
         A server JSON answer is never retried; its message shows. */
      const { ok, data } = await postJsonWithTransportRetry(
        "/api/embedded-checkout/subscription/intent",
        { token, body: { tier: paidTier } },
      );
      if (ok && data.changed) {
        // Tier change applied in place (same subscription, prorated) —
        // no checkout redirect; land on the success banner.
        window.location.href = i18n.t("creatorPricing.creatorPricingUpgradeSuccessTier", { paidTier: paidTier, returnTo: encodeURIComponent(returnTo) });
        return;
      }
      if (ok && data.mode === "change" && data.changePreview) {
        // Existing subscriber: nothing charged yet — show the prorated
        // preview and let them confirm the switch on this page.
        setChangeConfirm(data.changePreview);
        return;
      }
      if (ok && data.clientSecret && data.subscriptionId) {
        setEmbedded({
          tier: paidTier,
          clientSecret: data.clientSecret,
          subscriptionId: data.subscriptionId,
          label: data.label ?? paidTier,
        });
        return;
      }
      setError(apiErrorMessage(data, i18n.t("creatorPricing.checkoutDidnTStartTry")));
    } catch (err) {
      /* Every attempt failed at transport level (the helper only
         throws for those; a server JSON answer — including the
         route's own error messages — is returned above, never
         thrown). checkoutFailureCopy keeps the copy honest: if the
         server DID answer with an error status whose body never
         arrived readable, it says so and names the status instead
         of claiming the server couldn't be reached. */
      setError(checkoutFailureCopy(err));
    } finally {
      setBuying(null);
    }
  }

  async function handleSubscriptionConfirmed() {
    if (!embedded) return;
    try {
      const token = await getAccessToken();
      const res = await fetch("/api/embedded-checkout/subscription/verify", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          ...(token ? { Authorization: `Bearer ${token}` } : {}),
        },
        body: JSON.stringify({ subscriptionId: embedded.subscriptionId }),
      });
      const data = await res.json();
      if (!res.ok || !data.success) {
        setError(apiErrorMessage(data, i18n.t("creatorPricing.yourPaymentWentThroughWe")));
        return;
      }
      setEmbeddedDone(embedded.tier);
      setEmbedded(null);
    } catch {
      setError(i18n.t("creatorPricing.yourPaymentWentThroughWe"));
    }
  }

  async function applyChange() {
    if (!changeConfirm || changing) return;
    setChanging(true);
    setError(null);
    try {
      const token = await getAccessToken();
      const res = await fetch("/api/creator-tiers/change", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          ...(token ? { Authorization: `Bearer ${token}` } : {}),
        },
        body: JSON.stringify({ tier: changeConfirm.toTier }),
      });
      const data = await res.json();
      if (!res.ok || !data.changed) {
        setError(apiErrorMessage(data, i18n.t("creatorPricing.couldnTSwitchYourPlan")));
        return;
      }
      setChangeConfirm(null);
      window.location.href = i18n.t("creatorPricing.creatorPricingUpgradeSuccessTier2", { toTier: changeConfirm.toTier, returnTo: encodeURIComponent(returnTo) });
    } catch {
      setError(i18n.t("creatorPricing.couldnTSwitchYourPlan"));
    } finally {
      setChanging(false);
    }
  }

  // Extra kept vs the Free tier's fee. Every tier pays the same flat 5%
  // platform fee (Stack-28 #4), so this is $0 for all tiers — the figure
  // is computed from the server-sent feeBps, never a hardcoded ladder.
  const freeFeeBps = plans.find((pl) => pl.tier === "free")?.feeBps ?? 500;
  const savings = (plan: Plan) => Math.round(volume * ((freeFeeBps - plan.feeBps) / 10_000) * 100) / 100;

  return (
    <div className="min-h-screen bg-black text-white">
      <main className="mx-auto max-w-6xl px-4 pb-24 pt-10">
        {/* back link — a gate is never a dead end */}
        <Link href={returnTo} className="inline-flex items-center gap-1.5 text-sm text-white/50 hover:text-white">
          <ArrowLeft className="h-4 w-4" /> {t("creatorPricing.backToWhatIWas")} </Link>

        {/* upgrade result banners */}
        {upgrade === "success" && (
          <div className="mt-6 rounded-2xl border border-emerald-400/40 bg-emerald-400/10 p-5">
            <div className="flex items-center gap-2 font-black text-emerald-200">
              <BadgeCheck className="h-5 w-5" /> {t("creatorPricing.youRe")} {upgradeTier === "elite" ? t("creatorPricing.elite") : t("creatorPricing.pro")} {t("creatorPricing.nowLetSGetThis")} </div>
            <p className="mt-1 text-sm text-white/60"> {t("creatorPricing.yourPlanAppliesToEvery")} </p>
            <Link
              href={returnTo}
              className="mt-3 inline-flex items-center gap-1.5 rounded-full bg-gradient-to-b from-amber-200 to-amber-500 px-5 py-2 text-sm font-black text-black hover:brightness-110"
            > {t("creatorPricing.backToWhatIWas")} <ArrowRight className="h-4 w-4" />
            </Link>
          </div>
        )}
        {upgrade === "cancelled" && (
          <div className={`mt-6 rounded-2xl border p-5 text-sm ${isLight ? "border-[#C9A84C]/40 bg-[#F7ECD2]/80 text-[#6B5B36]" : "border-white/15 bg-gradient-to-b from-[#14100a] to-[#0d0a04] text-white/60"}`}> {t("creatorPricing.checkoutCancelledNoChargeNothing")} <Link href={returnTo} className={`ml-2 font-bold ${isLight ? "text-[#7A5A12] hover:text-[#2A1E07]" : "text-amber-300 hover:text-amber-200"}`}> {t("creatorPricing.backToCreating")} </Link>
          </div>
        )}

        {/* hero */}
        <SectionBoundary name="creator-pricing-hero">
        <div className="mt-8 text-center">
          <div className={`inline-flex items-center gap-2 rounded-full border px-4 py-1.5 text-xs font-bold uppercase tracking-widest ${isLight ? "border-[#C9A84C]/50 bg-[#C9A84C]/10 text-[#7A5A12]" : "border-amber-400/30 bg-amber-400/10 text-amber-300"}`}>
            <Crown className="h-3.5 w-3.5" /> {t("creatorPricing.creatorPlans")} </div>
          <h1 className="mt-5 text-4xl font-black tracking-tight sm:text-6xl"> {t("creatorPricing.goPro")} <span className={isLight ? "bg-gradient-to-b from-[#A97F1F] to-[#7A5A12] bg-clip-text text-transparent" : "bg-gradient-to-b from-amber-200 to-amber-500 bg-clip-text text-transparent"}>{t("creatorPricing.keepMoreOfYourMoney")}</span>
          </h1>
          <p className="mx-auto mt-4 max-w-2xl text-white/55"> {t("creatorPricing.freeEarnsFromDayOne")} </p>
          <div className="mt-4 flex justify-center"><TierBadge /></div>
          <SubscriptionHistory />
        </div>
        </SectionBoundary>

        {/* Phase 3: cross-link to the other pricing product (credit packs). */}
        <div className="mt-8 flex justify-center">
          <PricingSwitcher active="plans" />
        </div>

        {/* Live social proof — real platform numbers, musicians flavor */}
        <SectionBoundary name="creator-pricing-proof">
          <SocialProofBand vertical="music" className="mt-10 rounded-3xl" />
        </SectionBoundary>

        {/* money math — the cheat code, spelled out */}
        <SectionBoundary name="creator-pricing-money-math">
        <section id="money-math" className={`mt-12 rounded-3xl border p-6 sm:p-8 ${isLight ? "border-[#C9A84C]/40 bg-gradient-to-br from-[#C9A84C]/[0.10] via-[#FBF6E9] to-[#F4E7C3] text-[#2A1E07]" : "border-amber-400/25 bg-gradient-to-br from-amber-400/10 via-black to-black"}`}>
          <h2 className="text-2xl font-black">
            <Sparkles className={`mr-2 inline h-5 w-5 ${isLight ? "text-[#7A5A12]" : "text-amber-300"}`} /> {t("creatorPricing.moneyMath")} </h2>
          <p className="mt-2 text-sm text-white/55"> {t("creatorPricing.pickYourMonthlySalesEvery")} <strong className="text-white"> {t("creatorPricing.flat5PlatformFee")}</strong> {t("creatorPricing.onEverySalePaidTiers")} </p>
          <div className="mt-4 flex flex-wrap gap-2">
            {[250, 500, 1000, 2500].map((v) => (
              <button
                key={v}
                onClick={() => setVolume(v)}
                className={`rounded-full border px-4 py-1.5 text-sm font-bold transition ${
                  volume === v
                    ? isLight
                      ? "border-[#C9A84C] bg-[#C9A84C]/25 text-[#7A5A12]"
                      : "border-amber-300 bg-amber-400/20 text-amber-200"
                    : isLight
                      ? "border-[#C9A84C]/35 text-[#6B5B36] hover:border-[#C9A84C]/60 hover:text-[#2A1E07]"
                      : "border-white/15 text-white/60 hover:border-white/35 hover:text-white"
                }`}
              >
                ${v.toLocaleString()}{t("creatorPricing.mo")} </button>
            ))}
          </div>
          {loading ? (
            <div className="mt-6 flex items-center gap-2 text-white/50"><Loader2 className="h-5 w-5 animate-spin" /> {t("creatorPricing.loadingPlans")}</div>
          ) : plans.length === 0 ? (
            <p className={`mt-6 text-sm ${isLight ? "text-[#6B5B36]" : "text-white/50"}`}> {t("creatorPricing.planMathIsWarmingUp")} </p>
          ) : (
            <div className="mt-6 grid gap-4 md:grid-cols-3">
              {plans.map((p) => (
                <div key={p.tier} className={`rounded-2xl border p-5 ${isLight ? "border-[#C9A84C]/35 bg-[#FBF6E9] text-[#2A1E07]" : "border-white/10 bg-black/40"}`}>
                  <div className="flex items-center justify-between">
                    <span className="font-black">{p.name}</span>
                    <span className={`text-xs font-bold ${isLight ? "text-[#7A5A12]" : "text-amber-300"}`}>{p.feePct} {t("creatorPricing.fee")}</span>
                  </div>
                  <div className={`mt-3 text-3xl font-black ${isLight ? "text-emerald-700" : "text-emerald-300"}`}>
                    ${savings(p).toLocaleString()}
                    <span className="text-sm font-semibold text-white/50"> {t("creatorPricing.extraKeptMo")}</span>
                  </div>
                  {p.breakEvenSalesUsd != null && (
                    <div className="mt-2 flex items-start gap-1.5 text-xs text-white/50">
                      <Info className="mt-0.5 h-3.5 w-3.5 shrink-0" /> {t("creatorPricing.paysForItselfAt")}{p.breakEvenSalesUsd.toLocaleString()}{t("creatorPricing.moInSales")} </div>
                  )}
                  {p.tier === "free" && (
                    <div className="mt-2 text-xs text-white/50">{t("creatorPricing.baselineEveryDollarAboveThis")}</div>
                  )}
                </div>
              ))}
            </div>
          )}
          <p className="mt-4 text-xs text-white/50">
            {showTestModeNote
              ? t("creatorPricing.realUSDTestModePrices")
              : t("creatorPricing.realUSDPricesApproved2026")}
          </p>
        </section>
        </SectionBoundary>

        {/* tier cards */}
        <div className="mt-10 grid gap-5 md:grid-cols-3">
          {plans.map((p) => (
            <SectionBoundary key={p.tier} variant="compact" name={`creator-pricing-tier-${p.tier}`}>
            <div
              className={`flex flex-col rounded-3xl border p-6 ${
                p.tier === "pro"
                  ? isLight
                    ? "border-[#C9A84C]/70 bg-gradient-to-b from-[#C9A84C]/25 to-[#F4E7C3] text-[#2A1E07] shadow-[0_0_40px_rgba(201,168,76,0.25)]"
                    : "border-amber-400/60 bg-gradient-to-b from-amber-400/15 to-black shadow-[0_0_40px_rgba(251,191,36,0.15)]"
                  : isLight
                    ? "border-[#C9A84C]/40 bg-gradient-to-b from-[#FCF7EA] to-[#F4E7C3] text-[#2A1E07] shadow-[0_10px_30px_rgba(122,90,18,0.12)]"
                    : "border-primary/25 bg-gradient-to-b from-[#14100a] to-[#0d0a04]"
              }`}
            >
              {p.tier === "pro" && (
                <div className="mb-3 inline-flex w-fit items-center gap-1 rounded-full bg-amber-400 px-3 py-0.5 text-xs font-black uppercase tracking-wider text-black"> {t("creatorPricing.mostCreatorsPickThis")} </div>
              )}
              <h3 className="text-xl font-black">{p.name}</h3>
              <p className="mt-1 min-h-10 text-sm text-white/55">{p.tagline}</p>
              <div className="mt-4 flex items-end gap-1">
                {p.priceUsdPerMonth == null ? (
                  <span className="text-4xl font-black">$0</span>
                ) : (
                  <>
                    <span className="text-4xl font-black">${p.priceUsdPerMonth}</span>
                    <span className="pb-1 text-sm text-white/50">{t("creatorPricing.month")}</span>
                  </>
                )}
              </div>
              {/* Wave-4 #46: display-only local-currency rendering of the
                  tier price — the charge stays the USD figure above. */}
              {p.priceUsdPerMonth != null && p.priceUsdPerMonth > 0 && (
                <LocalCurrencyPrice usd={p.priceUsdPerMonth} className="text-xs mt-1" />
              )}
              <div className={`mt-1 text-sm font-bold ${isLight ? "text-[#7A5A12]" : "text-amber-300"}`}>{p.feePct} {t("creatorPricing.platformFeeOnEverySale")}</div>
              <ul className="mt-5 flex-1 space-y-2.5 text-sm">
                {p.features.map((f) => (
                  <li key={f.label} className="flex items-start gap-2">
                    <Check className={`mt-0.5 h-4 w-4 shrink-0 ${isLight ? "text-emerald-700" : "text-emerald-300"}`} />
                    <span className="text-white/75">
                      {f.label}{" "}
                      <Link href={f.detailsUrl} className={`whitespace-nowrap text-xs font-semibold ${isLight ? "text-[#7A5A12] hover:text-[#2A1E07]" : "text-amber-300/90 hover:text-amber-200"}`}> {t("creatorPricing.details")} </Link>
                    </span>
                  </li>
                ))}
              </ul>
              <div className="mt-6">
                {p.tier === "free" ? (
                  pricingCardCta(p.tier, currentTier) === "your-plan" ? (
                    <div className={`rounded-full border py-2.5 text-center text-sm font-black opacity-60 ${isLight ? "border-[#C9A84C]/60 text-[#2A1E07]" : "border-white/25 text-white"}`}> {t("creatorPricing.yourCurrentPlan")} </div>
                  ) : pricingCardCta(p.tier, currentTier) === "start-free" ? (
                    <Link
                      href="/dashboard"
                      className={`block rounded-full border py-2.5 text-center text-sm font-black transition ${isLight ? "border-[#C9A84C]/60 text-[#2A1E07] hover:border-[#C9A84C]" : "border-white/25 text-white hover:border-white/50"}`}
                    > {t("creatorPricing.startFree")} </Link>
                  ) : (
                    <div className="h-10" aria-hidden="true" />
                  )
                ) : currentTier === p.tier ? (
                  <div className="w-full rounded-full border border-emerald-400/50 py-2.5 text-center text-sm font-black text-emerald-300"> {t("creatorPricing.yourCurrentPlan")} </div>
                ) : (
                  <button
                    onClick={() => {
                      /* A failed plans load retries the LOAD — it never
                         opens a checkout against unknown configuration,
                         and it never sits there labelled as a price
                         fact (paidPlanCta, pricing-card-state). */
                      if (paidPlanCta(p.priceConfigured, plansLoadFailed) === "retry-load") {
                        void loadPlans();
                        return;
                      }
                      void checkout(p.tier);
                    }}
                    disabled={buying != null || paidPlanCta(p.priceConfigured, plansLoadFailed) === "coming-soon"}
                    className="w-full rounded-full bg-gradient-to-b from-amber-200 to-amber-500 py-2.5 text-sm font-black text-black transition hover:brightness-110 disabled:opacity-50"
                  >
                    {buying === p.tier ? (
                      <span className="inline-flex items-center gap-2"><Loader2 className="h-4 w-4 animate-spin" /> {t("creatorPricing.openingCheckout")}</span>
                    ) : paidPlanCta(p.priceConfigured, plansLoadFailed) === "buy" ? (
                      currentTier === "pro" || currentTier === "elite"
                        ? t("creatorPricing.switchToPNamePriceUsdPerMonthMo", { pName: p.name, priceUsdPerMonth: p.priceUsdPerMonth })
                        : t("creatorPricing.goPNamePriceUsdPerMonthMo", { pName: p.name, priceUsdPerMonth: p.priceUsdPerMonth })
                    ) : paidPlanCta(p.priceConfigured, plansLoadFailed) === "retry-load" ? (
                      t("creatorPricing.couldnTLoadPlansTap")
                    ) : (
                      t("creatorPricing.pnamePriceComingSoon", { pName: p.name })
                    )}
                  </button>
                )}
              </div>
            </div>
            </SectionBoundary>
          ))}
        </div>
        {error && (
          <div role="alert" className="mt-4 rounded-xl border border-red-400/40 bg-red-400/10 p-4 text-sm text-red-200">{error}</div>
        )}
        <CurrencyHonestyNote className="mt-4 text-center" />

        {/* gift a membership — docks here on the upgrade path: embedded
            checkout on this page, one-time payment, no auto-renew */}
        <SectionBoundary name="creator-pricing-gift">
          <GiftMembership isLight={isLight} />
        </SectionBoundary>

        {/* profile hosting — the $9/mo plan's door (Stack-200 A5):
            docks here in the money flow; embedded checkout on this
            page, state read live from /creator-hosting/me */}
        <SectionBoundary name="creator-pricing-hosting">
          <ProfileHosting isLight={isLight} />
        </SectionBoundary>

        {embeddedDone && (
          <div className="mt-4 rounded-2xl border border-emerald-400/40 bg-emerald-400/10 p-5">
            <div className="flex items-center gap-2 font-black text-emerald-200">
              <BadgeCheck className="h-5 w-5" /> {t("creatorPricing.youRe")} {embeddedDone === "elite" ? t("creatorPricing.elite") : t("creatorPricing.pro")} {t("creatorPricing.nowLetSGetThis")} </div>
            <p className="mt-1 text-sm text-white/60"> {t("creatorPricing.yourPlanIsActivePaid")} </p>
          </div>
        )}
        {changeConfirm && (
          <SectionBoundary name="creator-pricing-change-confirm">
          <div data-testid="pricing-change-confirm" className="mx-auto mt-6 max-w-md rounded-2xl border border-amber-400/40 bg-amber-400/10 p-5">
            <p className="font-black">{t("creatorPricing.switchTo")} {changeConfirm.toPlanName}?</p>
            {changeConfirm.amountDueTodayCents > 0 ? (
              <p className="mt-1 text-sm text-white/70"> {t("creatorPricing.yourSavedCardWillBe")}{(changeConfirm.amountDueTodayCents / 100).toFixed(2)} {t("creatorPricing.todayProratedDifferenceBetween")} {changeConfirm.fromPlanName} {t("creatorPricing.and")} {changeConfirm.toPlanName} {t("creatorPricing.forRestOfThisBilling")} </p>
            ) : changeConfirm.creditCents > 0 ? (
              <p className="mt-1 text-sm text-white/70"> {t("creatorPricing.nothingIsChargedTodayUnused")} {changeConfirm.fromPlanName} {t("creatorPricing.becomes")}{(changeConfirm.creditCents / 100).toFixed(2)} {t("creatorPricing.creditTowardYourNextInvoices")} </p>
            ) : (
              <p className="mt-1 text-sm text-white/70">{t("creatorPricing.nothingIsChargedToday")}</p>
            )}
            <p className="mt-1 text-sm text-white/70">
              {changeConfirm.toPlanName} {t("creatorPricing.startsRightAwaySameSubscription")}{changeConfirm.renewalDate ? t("creatorPricing.andYourRenewalDateStays", { toLocaleDateString: new Date(changeConfirm.renewalDate).toLocaleDateString() }) : t("creatorPricing.sameRenewalDate")}.
            </p>
            {changeConfirm.clearsPendingCancel && (
              <p className="mt-1 text-sm font-semibold text-amber-300"> {t("creatorPricing.youHadCancellationPendingSwitching")} </p>
            )}
            <div className="mt-4 flex gap-2">
              <button
                data-testid="pricing-change-confirm-button"
                onClick={applyChange}
                disabled={changing}
                className="flex-1 rounded-full bg-gradient-to-b from-amber-200 to-amber-500 py-2.5 text-sm font-black text-black transition hover:brightness-110 disabled:opacity-50"
              >
                {changing ? (
                  <span className="inline-flex items-center gap-2"><Loader2 className="h-4 w-4 animate-spin" /> {t("creatorPricing.switching")}</span>
                ) : (
                  t("creatorPricing.yesSwitchToToPlanName", { toPlanName: changeConfirm.toPlanName })
                )}
              </button>
              <button
                onClick={() => setChangeConfirm(null)}
                disabled={changing}
                className="rounded-full border border-white/25 px-5 py-2.5 text-sm font-bold text-white/80 hover:border-white/50 disabled:opacity-50"
              > {t("creatorPricing.notNow")} </button>
            </div>
          </div>
          </SectionBoundary>
        )}
        {embedded && (
          <SectionBoundary name="creator-pricing-checkout">
          <div className="mx-auto mt-6 max-w-md">
            <p className="mb-2 text-center text-sm font-bold"> {t("creatorPricing.finishYour")} {embedded.tier === "elite" ? t("creatorPricing.elite") : t("creatorPricing.pro")} {t("creatorPricing.upgradeRightHere")} </p>
            <EmbeddedPaymentForm
              clientSecret={embedded.clientSecret}
              submitLabel={embedded.label}
              onConfirmed={handleSubscriptionConfirmed}
              onError={(msg) => setError(msg)}
            />
            <button
              onClick={() => setEmbedded(null)}
              className="mt-2 w-full text-center text-xs text-white/50 hover:text-white/70"
            > {t("creatorPricing.cancelNoCharge")} </button>
          </div>
          </SectionBoundary>
        )}

        {/* earned rank — stars come from work, never from a tier */}
        <SectionBoundary name="creator-pricing-stars">
        <section id="stars" className={`mt-12 rounded-3xl border p-6 sm:p-8 ${isLight ? "border-[#C9A84C]/40 bg-gradient-to-b from-[#FCF7EA] to-[#F4E7C3] text-[#2A1E07] shadow-[0_10px_30px_rgba(122,90,18,0.12)]" : "border-primary/25 bg-gradient-to-b from-[#14100a] to-[#0d0a04]"}`}>
          <h2 className="text-2xl font-black">{t("creatorPricing.starsAreEarnedNeverSold")}</h2>
          <p className="mt-2 max-w-2xl text-sm text-white/55"> {t("creatorPricing.creatorLevelIsRankAnd")}{" "}
            <strong className="text-white">{t("creatorPricing.noPlanRaisesYourStars")}</strong> {t("creatorPricing.freeCreatorCanEarnAll")} </p>
          <div className="mt-6 grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
            {STAR_RANKS.map((rank, i) => {
              const stars = i + 1;
              const cost = [t("creatorPricing.startingRank"), t("creatorPricing.n25PtsOfWork"), t("creatorPricing.n100PtsOfWork"), t("creatorPricing.n300PtsOfWork"), t("creatorPricing.n700PtsFirstSales"), t("creatorPricing.n1400PtsRealBusiness")][i];
              return (
                <div key={rank} className={`rounded-2xl border p-4 ${isLight ? "border-[#C9A84C]/35 bg-[#FBF6E9] text-[#2A1E07]" : "border-white/10 bg-black/40"}`}>
                  <div className="flex items-center gap-1" aria-label={`${stars} stars`}>
                    {Array.from({ length: 6 }).map((_, s) => (
                      <Star key={s} className={`h-4 w-4 ${s < stars ? "fill-amber-400 text-amber-400" : "text-white/50"}`} />
                    ))}
                  </div>
                  <div className="mt-2 font-black">{stars}★ {rank}</div>
                  <div className="text-sm text-white/50">{STAR_BLURBS[i]}</div>
                  <div className={`mt-2 inline-block rounded-full border px-2.5 py-0.5 text-xs font-black uppercase tracking-wider ${isLight ? "border-[#C9A84C]/40 text-[#6B5B36]" : "border-white/20 text-white/60"}`}>
                    {cost}
                  </div>
                </div>
              );
            })}
          </div>
        </section>
        </SectionBoundary>

        {/* feature detail anchors — link targets for "details →" rows */}
        <SectionBoundary name="creator-pricing-features">
        <section className="mt-12 space-y-8 text-sm text-white/60">
          <div id="feature-site" className={`scroll-mt-24 rounded-2xl border p-5 ${isLight ? "border-[#C9A84C]/30 bg-[#FBF6E9]/70" : "border-primary/25 bg-gradient-to-b from-[#14100a] to-[#0d0a04]"}`}>
            <h3 className="font-black text-white">{t("creatorPricing.yourSite")}</h3>
            <p className="mt-1">{t("creatorPricing.freeGetsYouSubdomainOn")}{hostingPriceLabel}{t("creatorPricing.moAndItSIncluded")}</p>
            {/* Stack-200 A5: this anchor is where every Hosting plan
                feature row points — it now names the plan itself.
                The sentence is money copy (profileHosting.siteAnchorNote,
                English verbatim in all 10 catalogs). Stack-300 A6: the
                price figure rides GET /creator-hosting/plan (fetched
                above) — the same DTO the Hosting card reads — instead
                of a typed copy of the ruled standalone price. */}
            <p className="mt-1">
              {t("profileHosting.siteAnchorNote", { price: hostingPriceLabel })}{" "}
              <a href="#profile-hosting" className={`whitespace-nowrap text-xs font-semibold ${isLight ? "text-[#7A5A12] hover:text-[#2A1E07]" : "text-amber-300/90 hover:text-amber-200"}`}> {t("creatorPricing.seeProfileHosting")} </a>
            </p>
          </div>
          <div id="feature-streaming" className={`scroll-mt-24 rounded-2xl border p-5 ${isLight ? "border-[#C9A84C]/30 bg-[#FBF6E9]/70" : "border-primary/25 bg-gradient-to-b from-[#14100a] to-[#0d0a04]"}`}>
            <h3 className="font-black text-white">{t("creatorPricing.streaming")}</h3>
            <p className="mt-1">{t("creatorPricing.livestreamToYourFansOn")}</p>
          </div>
          <div id="feature-themes" className={`scroll-mt-24 rounded-2xl border p-5 ${isLight ? "border-[#C9A84C]/30 bg-[#FBF6E9]/70" : "border-primary/25 bg-gradient-to-b from-[#14100a] to-[#0d0a04]"}`}>
            <h3 className="font-black text-white">{t("creatorPricing.themes")}</h3>
            <p className="mt-1">{t("creatorPricing.twoHouseThemesAreFree")}</p>
          </div>
          <div id="feature-boosts" className={`scroll-mt-24 rounded-2xl border p-5 ${isLight ? "border-[#C9A84C]/30 bg-[#FBF6E9]/70" : "border-primary/25 bg-gradient-to-b from-[#14100a] to-[#0d0a04]"}`}>
            <h3 className="font-black text-white">{t("creatorPricing.aiPromotionBoosts")}</h3>
            <p className="mt-1">{t("creatorPricing.aiWrittenPromoPushesFor")}</p>
          </div>
          <div id="feature-discovery" className={`scroll-mt-24 rounded-2xl border p-5 ${isLight ? "border-[#C9A84C]/30 bg-[#FBF6E9]/70" : "border-primary/25 bg-gradient-to-b from-[#14100a] to-[#0d0a04]"}`}>
            <h3 className="font-black text-white">{t("creatorPricing.discoveryPriority")}</h3>
            <p className="mt-1">{t("creatorPricing.eliteCreatorsGetPriorityPlacement")}</p>
          </div>
          <div id="feature-support" className={`scroll-mt-24 rounded-2xl border p-5 ${isLight ? "border-[#C9A84C]/30 bg-[#FBF6E9]/70" : "border-primary/25 bg-gradient-to-b from-[#14100a] to-[#0d0a04]"}`}>
            <h3 className="font-black text-white">{t("creatorPricing.eliteSupport")}</h3>
            <p className="mt-1">{t("creatorPricing.dedicatedSupportBadgeOnYour")}</p>
          </div>
        </section>
        </SectionBoundary>

        {/* FAQ */}
        <SectionBoundary name="creator-pricing-faq">
        <section className="mx-auto mt-12 max-w-3xl space-y-4">
          <h2 className="text-center text-2xl font-black">{t("creatorPricing.quickAnswers")}</h2>
          {[
            [t("creatorPricing.canIReallyEarnOn"), t("creatorPricing.yesFreeSellsWithSame")],
            [t("creatorPricing.doPaidTiersLowerMy"), t("creatorPricing.noPlatformFeeIsFlat")],
            [t("creatorPricing.whatIfICancel"), t("creatorPricing.youKeepYourTierUntil")],
            [t("creatorPricing.canIGiftMembership"), t("creatorPricing.yesUseGiftDeskOn")],
            [t("creatorPricing.isThisVisualBucs"), showTestModeNote ? t("creatorPricing.noTiersAreRealUSD") : t("creatorPricing.noTiersAreRealUSD2")],
          ].map(([q, a]) => (
            <div key={q} className={`rounded-2xl border p-5 ${isLight ? "border-[#C9A84C]/40 bg-gradient-to-b from-[#FCF7EA] to-[#F4E7C3]" : "border-primary/25 bg-gradient-to-b from-[#14100a] to-[#0d0a04]"}`}>
              <div className="font-black text-white">{q}</div>
              <div className="mt-1 text-sm text-white/55">{a}</div>
            </div>
          ))}
        </section>
        </SectionBoundary>

        <div className="mt-12 text-center">
          <Link href={returnTo} className="inline-flex items-center gap-1.5 text-sm text-white/50 hover:text-white">
            <ArrowLeft className="h-4 w-4" /> {t("creatorPricing.backToWhatIWas")} </Link>
        </div>
      </main>
    </div>
  );
}
