import { apiErrorMessage, plainErrorText } from "../lib/api-error";
import { useIsLightTheme } from "@/hooks/use-is-light-theme";
import { useEffect, useState } from "react";
import { Link, useParams, useLocation } from "wouter";
import {
  ArrowLeft, Loader2, Briefcase, CalendarClock, BadgeDollarSign,
  PenLine, Sparkles, Copy, CheckCircle2, ShieldCheck, Wallet,
  Play, PackageCheck, Banknote, Users, XCircle, AlertTriangle, Mic2,
} from "lucide-react";
import { useAuth } from "@/contexts/AuthContext";
import { OutOfCredits } from "@/components/OutOfCredits";
import { EmbeddedSessionCheckout, hasStripePublishableKey } from "@/components/checkout/EmbeddedCheckout";
import { formatBudgetRange, daysLeftLabel } from "@/lib/sponsors";
import { useConfirmedApi } from "@/hooks/use-confirmed-api";
import { usePageTitle } from "@/hooks/use-page-title";
import { useTranslation } from "react-i18next";
import { getCreditCost } from "@/lib/credit-costs";

/* ─── /sponsors/:id — deal detail ──────────────────────────────────────────
   Creators: apply with a pitch (+ AI pitch writer, 100 credits), track status,
   start work, mark delivered.
   Brands: review applications, accept/reject, fund escrow (Stripe or
   sandbox), release payment (15% platform fee).
   Deal lifecycle: active → funded → in_progress → completed → paid. */

interface FullDeal {
  id: string;
  brandName: string;
  budgetMin: number;
  budgetMax: number;
  niche: string;
  deliverables: string;
  description: string;
  deadline: string;
  status: string;
  createdAt: string;
  postedBy: string;
  agreedAmountCents: number | null;
  escrowStatus: string;
  platformFeeCents: number | null;
  creatorPayoutCents: number | null;
  acceptedApplicationId: string | null;
  acceptedUserId: string | null;
  paidAt: string | null;
  applicationCount: number;
  myApplicationStatus: string | null;
}

interface Application {
  id: string;
  deal_id: string;
  user_id: string;
  pitch: string;
  status: string;
  portfolio_url: string | null;
  decided_at: string | null;
  created_at: string;
}

/* Display mirror of the rail charge (SPONSOR_AI_CREDIT_COST, 100 Visual Bucs —
   the pitch writer shares the matcher rail constant). Pinned by
   lib/sponsor-ai-price-truth.test.ts. */
/* Price single-sourced from the FE credit registry (src/lib/credit-costs.ts):
   the literal is only the fallback for a missing registry row, and the
   x100-off-registry bug family dies here — pinned by
   price-registry-single-source.test.ts (Stack 400 A-07). */
const AI_COST = getCreditCost("/api/sponsors/pitch")?.cost ?? 100;
/* Tone display strings live in the component (via t()); keys stay stable
   because tone values are sent to the backend. */
const TONES = [
  { key: "professional", labelKey: "toneProfessional" },
  { key: "bold", labelKey: "toneBold" },
  { key: "friendly", labelKey: "toneFriendly" },
] as const;
type ToneKey = (typeof TONES)[number]["key"];

const inputClass =
  "w-full rounded-xl border border-white/10 bg-black/60 px-4 py-3 text-sm text-white placeholder:text-white/50 outline-none transition focus:border-primary/60 focus:ring-1 focus:ring-primary/40";

const sectionLabel =
  "mb-3 text-[11px] font-bold uppercase tracking-widest text-white/50";

const STEPS = ["active", "funded", "in_progress", "completed", "paid"] as const;
/* Step labels are resolved via t() at render; keys stay stable. */
const STEP_LABEL_KEYS: Record<string, string> = {
  active: "stepOpen",
  funded: "stepFunded",
  in_progress: "stepInProgress",
  completed: "stepDelivered",
  paid: "stepPaid",
};

function moneyCents(cents: number | null): string {
  if (cents == null) return "—";
  return "$" + (cents / 100).toLocaleString("en-US", { maximumFractionDigits: 2 });
}

export default function SponsorDealDetail() {
  const isLight = useIsLightTheme();
  usePageTitle("Sponsor Deal", "Review this sponsorship deal on Bow Down Visuals — the offer, deliverables and terms, all in one place.");
  const { t } = useTranslation();
  const params = useParams<{ id: string }>();
  const [, navigate] = useLocation();
  const { user, getAccessToken, refreshProfile } = useAuth();
  const { confirmedFetch } = useConfirmedApi();
  const dealId = params.id ?? "";

  const [deal, setDeal] = useState<FullDeal | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [outOfCredits, setOutOfCredits] = useState(false);

  // apply
  const [pitch, setPitch] = useState("");
  const [portfolioUrl, setPortfolioUrl] = useState("");
  // AI pitch writer
  const [creatorName, setCreatorName] = useState("");
  const [creatorNiche, setCreatorNiche] = useState("");
  const [creatorFollowers, setCreatorFollowers] = useState("");
  const [achievements, setAchievements] = useState("");
  const [tone, setTone] = useState<ToneKey>("professional");
  const [pitchLoading, setPitchLoading] = useState(false);
  const [copied, setCopied] = useState(false);
  // brand
  const [applications, setApplications] = useState<Application[]>([]);
  const [appsLoading, setAppsLoading] = useState(false);
  const [appsError, setAppsError] = useState(false);
  const [agreedDollars, setAgreedDollars] = useState("");
  const [reviewingId, setReviewingId] = useState<string | null>(null);

  async function authHeaders(): Promise<Record<string, string>> {
    const token = await getAccessToken();
    return {
      "Content-Type": "application/json",
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
    };
  }

  async function load() {
    if (!user || !dealId) { setLoading(false); return; }
    setLoading(true);
    setError(null);
    try {
      const res = await fetch(`/api/sponsors/deals/${dealId}`, { headers: await authHeaders() });
      const data = (await res.json().catch(() => ({}))) as { deal?: FullDeal; error?: string };
      if (!res.ok) throw new Error(apiErrorMessage(data, t("sponsorDealDetail.errorLoadDeal")));
      setDeal(data.deal ?? null);
      if (data.deal && data.deal.postedBy === user.id) loadApplications(data.deal.id);
    } catch (err) {
      setError(plainErrorText(err, t("sponsorDealDetail.errorLoadDeal")));
    } finally {
      setLoading(false);
    }
  }

  async function loadApplications(id: string) {
    setAppsLoading(true);
    setAppsError(false);
    try {
      const res = await fetch(`/api/sponsors/deals/${id}/applications`, { headers: await authHeaders() });
      const data = (await res.json().catch(() => ({}))) as { applications?: Application[] };
      if (!res.ok) throw new Error("applications load failed");
      setApplications(Array.isArray(data.applications) ? data.applications : []);
    } catch {
      /* Empty-lie fix: a failed load must NOT fall through to the
         "No applications yet" copy under a heading that counts the
         real applications. Keep any loaded rows; raise the error
         state with a retry instead. */
      setAppsError(true);
    } finally {
      setAppsLoading(false);
    }
  }

  useEffect(() => {
    load();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [user, dealId]);

  async function postAction(path: string, method: string, body?: unknown, busyKey?: string) {
    setBusy(busyKey ?? path);
    setError(null);
    try {
      const res = await fetch(path, {
        method,
        headers: await authHeaders(),
        ...(body ? { body: JSON.stringify(body) } : {}),
      });
      const data = (await res.json().catch(() => ({}))) as Record<string, unknown> & { error?: string };
      if (!res.ok) throw new Error(apiErrorMessage(data, t("sponsorDealDetail.errorActionFailed")));
      await load();
      return data;
    } catch (err) {
      setError(plainErrorText(err, t("sponsorDealDetail.errorActionFailed")));
      return null;
    } finally {
      setBusy(null);
    }
  }

  async function applyToDeal() {
    if (!pitch.trim()) { setError(t("sponsorDealDetail.errorPitchFirst")); return; }
    const data = await postAction(`/api/sponsors/deals/${dealId}/apply`, "POST",
      { pitch: pitch.trim(), portfolioUrl: portfolioUrl.trim() || undefined }, "apply");
    if (data) {
      setPitch("");
      setPortfolioUrl("");
    }
  }

  async function writePitch() {
    if (!creatorNiche.trim()) { setError(t("sponsorDealDetail.errorNicheFirst")); return; }
    setPitchLoading(true);
    setError(null);
    try {
      const res = await confirmedFetch("/api/sponsors/pitch", {
        method: "POST",
        headers: await authHeaders(),
        body: JSON.stringify({
          dealId,
          creatorName: creatorName.trim(),
          niche: creatorNiche.trim(),
          followers: Number(creatorFollowers.replace(/[^0-9]/g, "")) || 0,
          platforms: [],
          achievements: achievements.trim(),
          tone,
        }),
      });
      if (!res) return; /* user cancelled the credit confirmation */
      const data = (await res.json().catch(() => ({}))) as { pitch?: string; error?: string };
      if (res.status === 402) { setOutOfCredits(true); refreshProfile(); return; }
      if (!res.ok || !data.pitch) throw new Error(apiErrorMessage(data, t("sponsorDealDetail.errorPitchWriter")));
      setPitch(data.pitch);
      refreshProfile();
    } catch (err) {
      setError(plainErrorText(err, t("sponsorDealDetail.errorPitchWriter")));
    } finally {
      setPitchLoading(false);
    }
  }

  function copyPitch() {
    navigator.clipboard?.writeText(pitch).catch(() => undefined);
    setCopied(true);
    setTimeout(() => setCopied(false), 1500);
  }

  async function reviewApplication(appId: string, action: "accept" | "reject") {
    if (action === "accept" && !agreedDollars.trim()) {
      setError(t("sponsorDealDetail.errorAgreedPayout"));
      return;
    }
    setReviewingId(appId);
    const ok = await postAction(`/api/sponsors/applications/${appId}`, "PATCH", {
      action,
      ...(action === "accept" ? { agreedAmountCents: Math.round(Number(agreedDollars) * 100) } : {}),
    }, "review");
    setReviewingId(null);
    if (ok) {
      setAgreedDollars("");
      loadApplications(dealId);
    }
  }

  /* Embedded escrow funding: the payment form mounts on this page
     (owner law 2026-10-26: never leave the site); the hosted page is
     only the fallback when no clientSecret comes back. */
  const [fundSecret, setFundSecret] = useState<string | null>(null);

  async function fundDeal() {
    const amountCents = deal?.agreedAmountCents ?? Math.round(Number(agreedDollars) * 100);
    if (!amountCents || amountCents <= 0) { setError(t("sponsorDealDetail.errorNoAgreedPayout")); return; }
    setFundSecret(null);
    const data = await postAction(`/api/sponsors/deals/${dealId}/fund`, "POST",
      { amountCents, uiMode: hasStripePublishableKey() ? "embedded" : undefined }, "fund") as
      { sandbox?: boolean; sessionId?: string; checkoutUrl?: string | null; clientSecret?: string } | null;
    if (!data) return;
    if (data.sandbox && data.sessionId) {
      /* Sandbox: simulate the card payment completing. */
      const confirm = await postAction("/api/sponsors/escrow/confirm", "POST",
        { dealId, sessionId: data.sessionId }, "fund-confirm");
      if (confirm) setError(null);
    } else if (data.clientSecret) {
      setFundSecret(data.clientSecret);
    } else if (data.checkoutUrl) {
      window.location.href = data.checkoutUrl;
    }
  }

  const isBrand = !!user && !!deal && deal.postedBy === user.id;
  const isCreator = !!user && !!deal && deal.acceptedUserId === user.id;
  const stepIndex = deal ? STEPS.indexOf(deal.status as (typeof STEPS)[number]) : -1;

  return (
    <div className="min-h-screen bg-black text-white">
      <main className="mx-auto max-w-4xl px-4 pb-24 pt-28 md:pt-32">
        <button onClick={() => navigate("/brand-deals?tab=marketplace")}
          className="inline-flex items-center gap-1.5 text-sm text-white/50 transition hover:text-white">
          <ArrowLeft className="h-4 w-4" aria-hidden="true" /> {t("sponsorDealDetail.backToDeals")}
        </button>

        {error && (
          <p role="alert" className="mt-6 rounded-xl border border-red-500/30 bg-red-500/10 px-4 py-3 text-sm text-red-300">{error}</p>
        )}

        {loading ? (
          <div className="flex items-center justify-center gap-2 py-20 text-white/50">
            <Loader2 className="h-5 w-5 animate-spin" aria-hidden="true" /> {t("sponsorDealDetail.loadingDeal")}
          </div>
        ) : !deal ? (
          <p className="mt-10 text-center text-white/50">{t("sponsorDealDetail.dealNotFound")}</p>
        ) : (
          <>
            {/* ── deal header ── */}
            <div className={`mt-6 rounded-3xl border p-6 md:p-8 ${isLight ? "border-[#C9A84C]/40 bg-gradient-to-b from-[#FCF7EA] to-[#F4E7C3]" : "border-primary/25 bg-gradient-to-b from-[#14100a] to-[#0d0a04]"}`}>
              <div className="flex flex-wrap items-start justify-between gap-4">
                <div>
                  <p className="flex items-center gap-2 text-[11px] font-bold uppercase tracking-widest text-primary/80">
                    <Briefcase className="h-3.5 w-3.5" aria-hidden="true" /> {deal.niche}
                  </p>
                  <h1 className="mt-2 font-display text-3xl font-black md:text-4xl">{deal.brandName}</h1>
                  <p className="mt-1 inline-flex items-center gap-1.5 text-sm text-white/50">
                    <CalendarClock className="h-4 w-4 text-primary/70" aria-hidden="true" />
                    {daysLeftLabel(deal.deadline)}
                  </p>
                </div>
                <span className="inline-flex items-center gap-1 rounded-full border border-primary/40 bg-primary/10 px-4 py-1.5 text-lg font-black text-primary">
                  <BadgeDollarSign className="h-5 w-5" aria-hidden="true" />
                  {formatBudgetRange(deal.budgetMin, deal.budgetMax)}
                </span>
              </div>

              <p className="mt-5 text-sm leading-relaxed text-white/75">{deal.description}</p>
              <div className="mt-4 rounded-2xl border border-white/10 bg-black/40 p-4 text-sm">
                <p className={sectionLabel}>{t("sponsorDealDetail.deliverables")}</p>
                <p className="text-white/80">{deal.deliverables}</p>
              </div>

              {/* status timeline */}
              <div className="mt-6">
                <p className={sectionLabel}>{t("sponsorDealDetail.dealProgress")}</p>
                <div className="flex items-center gap-1">
                  {STEPS.map((s, i) => {
                    const done = stepIndex >= 0 && i <= stepIndex;
                    return (
                      <div key={s} className="flex flex-1 items-center">
                        <div className="flex flex-col items-center gap-1">
                          <span className={`flex h-7 w-7 items-center justify-center rounded-full border text-[11px] font-black ${
                            done ? "border-primary bg-primary text-black" : "border-white/15 text-white/50"
                          }`}>
                            {i + 1}
                          </span>
                          <span className={`text-[10px] font-bold ${done ? "text-primary" : "text-white/50"}`}>
                            {t(`sponsorDealDetail.${STEP_LABEL_KEYS[s]}`)}
                          </span>
                        </div>
                        {i < STEPS.length - 1 && (
                          <div className={`mx-1 mb-5 h-0.5 flex-1 ${done && stepIndex > i ? "bg-primary" : "bg-white/10"}`} />
                        )}
                      </div>
                    );
                  })}
                </div>
              </div>

              {/* escrow box */}
              <div className={`${isLight ? "mt-6 rounded-2xl border border-primary/25 bg-gradient-to-b from-[#F7ECD2] to-[#FCF7EA] p-5" : "mt-6 rounded-2xl border border-primary/25 bg-gradient-to-b from-[#14100a] to-[#0d0a04] p-5"}`}>
                <p className="flex items-center gap-1.5 text-[11px] font-bold uppercase tracking-widest text-primary/80">
                  <ShieldCheck className="h-3.5 w-3.5" aria-hidden="true" /> {t("sponsorDealDetail.escrow")}
                </p>
                <div className="mt-3 grid grid-cols-2 gap-3 text-sm md:grid-cols-4">
                  <div>
                    <p className="text-white/50 text-xs">{t("sponsorDealDetail.escrowStatusLabel")}</p>
                    <p className="font-bold capitalize text-white">{deal.escrowStatus.replace("_", " ")}</p>
                  </div>
                  <div>
                    <p className="text-white/50 text-xs">{t("sponsorDealDetail.agreedPayoutLabel")}</p>
                    <p className="font-bold text-white">{moneyCents(deal.agreedAmountCents)}</p>
                  </div>
                  <div>
                    <p className="text-white/50 text-xs">{t("sponsorDealDetail.platformFeeLabel")}</p>
                    <p className="font-bold text-white">{moneyCents(deal.platformFeeCents)}</p>
                  </div>
                  <div>
                    <p className="text-white/50 text-xs">{t("sponsorDealDetail.creatorGetsLabel")}</p>
                    <p className="font-bold text-primary">{moneyCents(deal.creatorPayoutCents)}</p>
                  </div>
                </div>
                <p className="mt-3 text-xs text-white/50">
                  {t("sponsorDealDetail.escrowExplainer")}
                </p>
              </div>
            </div>

            {/* ── creator: apply ── */}
            {!isBrand && deal.status === "active" && (
              <div className={`mt-6 rounded-3xl border p-6 md:p-8 ${isLight ? "border-[#C9A84C]/40 bg-gradient-to-b from-[#FCF7EA] to-[#F4E7C3]" : "border-primary/25 bg-gradient-to-b from-[#14100a] to-[#0d0a04]"}`}>
                {deal.myApplicationStatus ? (
                  <p className="inline-flex items-center gap-1.5 rounded-full border border-emerald-500/40 bg-emerald-500/10 px-4 py-2 text-sm font-bold text-emerald-300">
                    <CheckCircle2 className="h-4 w-4" aria-hidden="true" />
                    {t("sponsorDealDetail.applicationStatus", { status: deal.myApplicationStatus })}
                  </p>
                ) : (
                  <>
                    <h2 className="flex items-center gap-2 font-display text-xl font-black">
                      <PenLine className="h-5 w-5 text-primary" aria-hidden="true" /> {t("sponsorDealDetail.applyTitle")}
                    </h2>
                    <div className="mt-4 grid gap-3 md:grid-cols-2">
                      <div>
                        <p className={sectionLabel}>{t("sponsorDealDetail.nameLabel")}</p>
                        <input aria-label={t("sponsorDealDetail.namePlaceholder")} value={creatorName} onChange={(e) => setCreatorName(e.target.value)} maxLength={120}
                          placeholder={t("sponsorDealDetail.namePlaceholder")} className={inputClass} />
                      </div>
                      <div>
                        <p className={sectionLabel}>{t("sponsorDealDetail.nicheLabel")}</p>
                        <input aria-label={t("sponsorDealDetail.nichePlaceholder")} value={creatorNiche} onChange={(e) => setCreatorNiche(e.target.value)} maxLength={120}
                          placeholder={t("sponsorDealDetail.nichePlaceholder")} className={inputClass} />
                      </div>
                      <div>
                        <p className={sectionLabel}>{t("sponsorDealDetail.followersLabel")}</p>
                        <input aria-label={t("sponsorDealDetail.followersPlaceholder")} value={creatorFollowers} onChange={(e) => setCreatorFollowers(e.target.value.replace(/[^0-9]/g, "").slice(0, 10))}
                          inputMode="numeric" placeholder={t("sponsorDealDetail.followersPlaceholder")} className={inputClass} />
                      </div>
                      <div>
                        <p className={sectionLabel}>{t("sponsorDealDetail.toneLabel")}</p>
                        <div className="flex gap-2">
                          {TONES.map((toneDef) => (
                            <button key={toneDef.key} onClick={() => setTone(toneDef.key)}
                              className={`rounded-xl border px-4 py-2.5 text-sm font-bold capitalize transition ${
                                tone === toneDef.key ? "border-primary bg-primary/15 text-primary" : "border-white/15 text-white/60 hover:text-white"
                              }`}>
                              {t(`sponsorDealDetail.${toneDef.labelKey}`)}
                            </button>
                          ))}
                        </div>
                      </div>
                    </div>
                    <p className={`${sectionLabel} mt-4`}>{t("sponsorDealDetail.winsLabel")}</p>
                    <input aria-label={t("sponsorDealDetail.winsPlaceholder")} value={achievements} onChange={(e) => setAchievements(e.target.value)} maxLength={500}
                      placeholder={t("sponsorDealDetail.winsPlaceholder")} className={inputClass} />
                    <button onClick={writePitch} disabled={pitchLoading}
                      className="mt-4 inline-flex items-center gap-2 rounded-xl border border-primary/50 bg-primary/10 px-5 py-2.5 text-sm font-bold text-primary transition hover:bg-primary hover:text-black disabled:opacity-50">
                      {pitchLoading ? <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" /> : <Sparkles className="h-4 w-4" aria-hidden="true" />}
                      {pitchLoading ? t("sponsorDealDetail.writingPitch") : t("sponsorDealDetail.aiPitchWriter", { count: AI_COST })}
                    </button>

                    <p className={`${sectionLabel} mt-6`}>{t("sponsorDealDetail.pitchLabel")}</p>
                    <textarea aria-label={t("sponsorDealDetail.pitchPlaceholder")} value={pitch} onChange={(e) => setPitch(e.target.value)} maxLength={2000} rows={5}
                      placeholder={t("sponsorDealDetail.pitchPlaceholder")} className={`${inputClass} resize-y`} />
                    <div className="mt-3 flex flex-wrap items-center gap-2">
                      <button onClick={copyPitch} disabled={!pitch.trim()}
                        className="inline-flex items-center gap-1.5 rounded-xl border border-white/15 px-4 py-2.5 text-sm text-white/70 transition hover:text-white disabled:opacity-40">
                        {copied ? <CheckCircle2 className="h-4 w-4 text-emerald-400" aria-hidden="true" /> : <Copy className="h-4 w-4" aria-hidden="true" />}
                        {copied ? t("sponsorDealDetail.copied") : t("sponsorDealDetail.copy")}
                      </button>
                    </div>
                    <p className={`${sectionLabel} mt-4`}>{t("sponsorDealDetail.portfolioLabel")}</p>
                    <input aria-label={t("sponsorDealDetail.portfolioPlaceholder")} value={portfolioUrl} onChange={(e) => setPortfolioUrl(e.target.value)} maxLength={500}
                      placeholder={t("sponsorDealDetail.portfolioPlaceholder")} className={inputClass} />
                    <button onClick={applyToDeal} disabled={busy === "apply" || !pitch.trim()}
                      className={`mt-5 inline-flex items-center gap-2 rounded-2xl px-8 py-3.5 text-base font-black transition disabled:cursor-not-allowed ${!pitch.trim() && busy !== "apply" ? (isLight ? "border border-[#C9A84C]/60 bg-[#EFE3C2] text-[#7A5A12] shadow-none" : "border border-primary/30 bg-primary/20 text-primary/70 shadow-none") : "bg-gradient-to-br from-[#f5d67b] via-primary to-[#8a6d1f] text-black shadow-[0_4px_28px_rgba(212,175,55,0.4)] hover:scale-[1.03]"}`}>
                      {busy === "apply" ? <Loader2 className="h-5 w-5 animate-spin" aria-hidden="true" /> : <PenLine className="h-5 w-5" aria-hidden="true" />}
                      {busy === "apply" ? t("sponsorDealDetail.sending") : t("sponsorDealDetail.sendApplication")}
                    </button>
                  </>
                )}
              </div>
            )}

            {/* ── creator: work actions ── */}
            {isCreator && (
              <div className={`${isLight ? "mt-6 rounded-3xl border border-primary/25 bg-gradient-to-b from-[#F7ECD2] to-[#FCF7EA] p-6 md:p-8" : "mt-6 rounded-3xl border border-primary/25 bg-gradient-to-b from-[#14100a] to-[#0d0a04] p-6 md:p-8"}`}>
                <h2 className="font-display text-xl font-black">{t("sponsorDealDetail.yourDeal")}</h2>
                <p className="mt-2 text-sm text-white/55">
                  {deal.status === "funded" && t("sponsorDealDetail.statusFundedNote")}
                  {deal.status === "in_progress" && t("sponsorDealDetail.statusInProgressNote")}
                  {deal.status === "completed" && t("sponsorDealDetail.statusCompletedNote")}
                  {deal.status === "paid" && t("sponsorDealDetail.statusPaidNote", { amount: moneyCents(deal.creatorPayoutCents) })}
                </p>
                <div className="mt-4 flex gap-2">
                  {deal.status === "funded" && (
                    <button onClick={() => postAction(`/api/sponsors/deals/${dealId}/start`, "POST", undefined, "start")}
                      disabled={!!busy}
                      className="inline-flex items-center gap-2 rounded-2xl bg-primary px-6 py-3 text-sm font-black text-black transition hover:brightness-110 disabled:opacity-50">
                      {busy === "start" ? <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" /> : <Play className="h-4 w-4" aria-hidden="true" />}
                      {t("sponsorDealDetail.startWork")}
                    </button>
                  )}
                  {deal.status === "in_progress" && (
                    <>
                      <button onClick={() => postAction(`/api/sponsors/deals/${dealId}/complete`, "POST", undefined, "complete")}
                        disabled={!!busy}
                        className="inline-flex items-center gap-2 rounded-2xl bg-primary px-6 py-3 text-sm font-black text-black transition hover:brightness-110 disabled:opacity-50">
                        {busy === "complete" ? <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" /> : <PackageCheck className="h-4 w-4" aria-hidden="true" />}
                        {t("sponsorDealDetail.markDelivered")}
                      </button>
                      <Link
                        href="/brand-deals?tab=pitch"
                        className="inline-flex items-center gap-2 rounded-2xl border border-primary/40 bg-primary/10 px-6 py-3 text-sm font-bold text-primary transition hover:bg-primary/20"
                      >
                        <Mic2 className="h-4 w-4" aria-hidden="true" />
                        {t("sponsorDealDetail.writeSponsorRead", { defaultValue: "Write the sponsor read" })}
                      </Link>
                    </>
                  )}
                </div>
              </div>
            )}

            {/* ── brand: applications ── */}
            {isBrand && (
              <div className={`mt-6 rounded-3xl border p-6 md:p-8 ${isLight ? "border-[#C9A84C]/40 bg-gradient-to-b from-[#FCF7EA] to-[#F4E7C3]" : "border-primary/25 bg-gradient-to-b from-[#14100a] to-[#0d0a04]"}`}>
                <h2 className="flex items-center gap-2 font-display text-xl font-black">
                  <Users className="h-5 w-5 text-primary" aria-hidden="true" />
                  {t("sponsorDealDetail.applicationsTitle", { count: deal.applicationCount })}
                </h2>
                {appsError && !appsLoading && applications.length > 0 && (
                  <p className="mt-4 flex flex-wrap items-center gap-2 text-sm text-red-300" data-testid="deal-applications-reload-error">
                    <span role="alert">{t("sponsorDealDetail.applicationsLoadError")}</span>
                    <button type="button" onClick={() => void loadApplications(dealId)}
                      className="inline-flex items-center gap-1.5 rounded-xl border border-white/15 px-3 py-1 text-xs text-white/70 transition hover:text-white">
                      {t("sponsorDealDetail.retryLoad")}
                    </button>
                  </p>
                )}
                {appsLoading ? (
                  <p className="mt-4 flex items-center gap-2 text-sm text-white/50">
                    <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" /> {t("sponsorDealDetail.loadingShort")}
                  </p>
                ) : appsError && applications.length === 0 ? (
                  <div className="mt-4" data-testid="deal-applications-load-error">
                    <p role="alert" className="text-sm text-red-300">{t("sponsorDealDetail.applicationsLoadError")}</p>
                    <button type="button" onClick={() => void loadApplications(dealId)}
                      className="mt-3 inline-flex items-center gap-1.5 rounded-xl border border-white/15 px-4 py-2 text-sm text-white/70 transition hover:text-white">
                      {t("sponsorDealDetail.retryLoad")}
                    </button>
                  </div>
                ) : applications.length === 0 ? (
                  <p className="mt-4 text-sm text-white/50">{t("sponsorDealDetail.noApplications")}</p>
                ) : (
                  <div className="mt-4 space-y-3">
                    {applications.map((a) => (
                      <div key={a.id} className="rounded-2xl border border-white/10 bg-black/40 p-4">
                        <div className="flex flex-wrap items-center justify-between gap-2">
                          <span className={`rounded-full border px-3 py-1 text-xs font-bold capitalize ${
                            a.status === "accepted" ? "border-emerald-500/40 bg-emerald-500/10 text-emerald-300"
                            : a.status === "rejected" ? "border-red-500/40 bg-red-500/10 text-red-300"
                            : "border-white/15 text-white/60"
                          }`}>
                            {a.status}
                          </span>
                          <span className="text-xs text-white/50">{new Date(a.created_at).toLocaleDateString()}</span>
                        </div>
                        <p className="mt-3 text-sm leading-relaxed text-white/80">{a.pitch}</p>
                        {a.portfolio_url && (
                          <a href={a.portfolio_url} target="_blank" rel="noreferrer"
                            className="mt-2 inline-block text-sm font-bold text-primary hover:underline">
                            {t("sponsorDealDetail.viewPortfolio")}
                          </a>
                        )}
                        {a.status === "pending" && deal.status === "active" && (
                          <div className="mt-4 flex flex-wrap items-center gap-2">
                            <input aria-label={t("sponsorDealDetail.agreedPlaceholder", { min: deal.budgetMin, max: deal.budgetMax })} value={agreedDollars}
                              onChange={(e) => setAgreedDollars(e.target.value.replace(/[^0-9.]/g, "").slice(0, 10))}
                              inputMode="decimal" placeholder={t("sponsorDealDetail.agreedPlaceholder", { min: deal.budgetMin, max: deal.budgetMax })}
                              className="w-48 rounded-xl border border-white/10 bg-black/60 px-3 py-2 text-sm text-white placeholder:text-white/50 outline-none focus:border-primary/60" />
                            <button onClick={() => reviewApplication(a.id, "accept")}
                              disabled={reviewingId === a.id}
                              className="inline-flex items-center gap-1.5 rounded-xl bg-primary px-4 py-2 text-sm font-black text-black transition hover:brightness-110 disabled:opacity-50">
                              {reviewingId === a.id ? <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" /> : <CheckCircle2 className="h-4 w-4" aria-hidden="true" />}
                              {t("sponsorDealDetail.accept")}
                            </button>
                            <button onClick={() => reviewApplication(a.id, "reject")}
                              disabled={reviewingId === a.id}
                              className="inline-flex items-center gap-1.5 rounded-xl border border-white/15 px-4 py-2 text-sm text-white/60 transition hover:text-white disabled:opacity-50">
                              <XCircle className="h-4 w-4" aria-hidden="true" /> {t("sponsorDealDetail.reject")}
                            </button>
                          </div>
                        )}
                      </div>
                    ))}
                  </div>
                )}

                {/* brand: fund / release */}
                {deal.acceptedApplicationId && deal.escrowStatus === "unfunded" && (
                  <div className="mt-6 rounded-2xl border border-primary/25 bg-black/40 p-5">
                    <p className="flex items-center gap-1.5 text-sm font-bold text-white">
                      <Wallet className="h-4 w-4 text-primary" aria-hidden="true" />
                      {t("sponsorDealDetail.fundEscrowTitle", { amount: moneyCents(deal.agreedAmountCents) })}
                    </p>
                    <p className="mt-1 text-xs text-white/50">
                      {t("sponsorDealDetail.fundEscrowHint")}
                    </p>
                    <button onClick={fundDeal} disabled={busy === "fund" || busy === "fund-confirm"}
                      className="mt-3 inline-flex items-center gap-2 rounded-2xl bg-gradient-to-br from-[#f5d67b] via-primary to-[#8a6d1f] px-6 py-3 text-sm font-black text-black transition hover:scale-[1.03] disabled:opacity-50">
                      {(busy === "fund" || busy === "fund-confirm") ? <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" /> : <ShieldCheck className="h-4 w-4" aria-hidden="true" />}
                      {busy ? t("sponsorDealDetail.processing") : t("sponsorDealDetail.fundButton", { amount: moneyCents(deal.agreedAmountCents) })}
                    </button>
                  </div>
                )}
                {fundSecret && (
                  <div className="mt-6 space-y-2" data-testid="sponsor-fund-embedded-checkout">
                    <p className="text-xs text-white/50">
                      Finish funding the escrow right here — the deal shows as funded the moment the payment lands.
                    </p>
                    <EmbeddedSessionCheckout clientSecret={fundSecret} />
                    <button onClick={() => setFundSecret(null)} className="text-xs text-white/50 hover:text-white">
                      Close — the escrow stays unfunded until a payment completes
                    </button>
                  </div>
                )}
                {deal.status === "completed" && (
                  <div className="mt-6 rounded-2xl border border-emerald-500/30 bg-emerald-500/5 p-5">
                    <p className="flex items-center gap-1.5 text-sm font-bold text-white">
                      <Banknote className="h-4 w-4 text-emerald-400" aria-hidden="true" />
                      {t("sponsorDealDetail.releaseTitle", { amount: moneyCents(deal.agreedAmountCents) })}
                    </p>
                    <p className="mt-1 text-xs text-white/50">
                      {t("sponsorDealDetail.releaseHint", { payout: moneyCents(deal.agreedAmountCents ? Math.round(deal.agreedAmountCents * 0.85) : null) })}
                    </p>
                    <button onClick={() => postAction(`/api/sponsors/deals/${dealId}/release`, "POST", undefined, "release")}
                      disabled={busy === "release"}
                      className="mt-3 inline-flex items-center gap-2 rounded-2xl bg-emerald-500 px-6 py-3 text-sm font-black text-black transition hover:brightness-110 disabled:opacity-50">
                      {busy === "release" ? <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" /> : <Banknote className="h-4 w-4" aria-hidden="true" />}
                      {busy === "release" ? t("sponsorDealDetail.releasing") : t("sponsorDealDetail.releasePayment")}
                    </button>
                  </div>
                )}
                {deal.status === "paid" && (
                  <div className="mt-6 flex flex-wrap items-center gap-3">
                    <p className="inline-flex items-center gap-1.5 rounded-full border border-emerald-500/40 bg-emerald-500/10 px-4 py-2 text-sm font-bold text-emerald-300">
                      <CheckCircle2 className="h-4 w-4" aria-hidden="true" />
                      {t("sponsorDealDetail.paidOut", { amount: moneyCents(deal.creatorPayoutCents) })}
                    </p>
                    {deal.creatorPayoutCents != null && deal.creatorPayoutCents > 0 && (
                      <Link
                        href={`/coach?tab=money&income=${(deal.creatorPayoutCents / 100).toFixed(2)}&note=${encodeURIComponent(`Sponsor deal: ${deal.brandName}`)}`}
                        className="inline-flex items-center gap-2 rounded-2xl border border-primary/40 bg-primary/10 px-5 py-2.5 text-sm font-bold text-primary transition hover:bg-primary/20"
                      >
                        <Wallet className="h-4 w-4" aria-hidden="true" />
                        {t("moneyTracker.addIncomeFromDeal")}
                      </Link>
                    )}
                  </div>
                )}
              </div>
            )}

            {!isBrand && !isCreator && deal.status !== "active" && (
              <p className={`mt-6 flex items-center gap-2 rounded-2xl border p-4 text-sm ${isLight ? "border-[#C9A84C]/40 bg-gradient-to-b from-[#FCF7EA] to-[#F4E7C3] text-[#6B5B36]" : "border-primary/25 bg-gradient-to-b from-[#14100a] to-[#0d0a04] text-white/50"}`}>
                <AlertTriangle className="h-4 w-4 text-primary/70" aria-hidden="true" />
                {t("sponsorDealDetail.dealClosedNotice", { status: STEP_LABEL_KEYS[deal.status] ? t(`sponsorDealDetail.${STEP_LABEL_KEYS[deal.status]}`) : deal.status })}
              </p>
            )}
          </>
        )}
      </main>

      {outOfCredits && <OutOfCredits onClose={() => setOutOfCredits(false)} />}
    </div>
  );
}
