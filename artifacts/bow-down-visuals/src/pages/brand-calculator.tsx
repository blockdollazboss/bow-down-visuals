import { apiErrorMessage } from "../lib/api-error";
import { useIsLightTheme } from "@/hooks/use-is-light-theme";
import { useState } from "react";
import { Link } from "wouter";
import { useTranslation } from "react-i18next";
import {
  DollarSign, Loader2, Sparkles, Handshake, FileDown,
  BadgeDollarSign, Package, ShieldCheck, Lightbulb, AlertTriangle,
} from "lucide-react";
import { useAuth } from "@/contexts/AuthContext";
import { useConfirmedApi } from "@/hooks/use-confirmed-api";
import { OutOfCredits } from "@/components/OutOfCredits";
import { usePageTitle } from "@/hooks/use-page-title";
import { getCreditCost } from "@/lib/credit-costs";

/* ─── Brand Deal Calculator ─────────────────────────────────────────────
   Know what to charge brands: AI-calculated fair rate ranges, per-post
   pricing, package deals, usage-rights guidance, and negotiation tips.
   POSTs to /api/brand-calculator/calculate at 2 credits per calculation
   on GPT-6 Sol. The printable rate card is pure client-side rendering —
   free with every calculation.
   Platform keys / content types must stay in sync with the backend route. */

type PlatformKey = "youtube" | "tiktok" | "instagram" | "twitch" | "x";
type ContentTypeKey =
  | "sponsored_post"
  | "video_integration"
  | "dedicated_video"
  | "story_set"
  | "livestream"
  | "ambassadorship";

/* Display strings for these live inside the component (via t()); the keys
   stay stable because platform/content-type keys are sent to the backend. */
const PLATFORM_DEFS: { key: PlatformKey; label: string; blurbKey: string }[] = [
  { key: "tiktok", label: "TikTok", blurbKey: "tiktok" },
  { key: "instagram", label: "Instagram", blurbKey: "instagram" },
  { key: "youtube", label: "YouTube", blurbKey: "youtube" },
  { key: "twitch", label: "Twitch", blurbKey: "twitch" },
  { key: "x", label: "X (Twitter)", blurbKey: "x" },
];

const CONTENT_TYPE_DEFS: { key: ContentTypeKey; labelKey: string; blurbKey: string }[] = [
  { key: "sponsored_post", labelKey: "sponsoredPost", blurbKey: "sponsoredPost" },
  { key: "video_integration", labelKey: "videoIntegration", blurbKey: "videoIntegration" },
  { key: "dedicated_video", labelKey: "dedicatedVideo", blurbKey: "dedicatedVideo" },
  { key: "story_set", labelKey: "storySet", blurbKey: "storySet" },
  { key: "livestream", labelKey: "livestream", blurbKey: "livestream" },
  { key: "ambassadorship", labelKey: "ambassadorship", blurbKey: "ambassadorship" },
];

/* Niche values stay English (sent to the API); only the button labels translate. */
const NICHE_DEFS: { value: string; labelKey: string }[] = [
  { value: "Music", labelKey: "music" },
  { value: "Gaming", labelKey: "gaming" },
  { value: "Comedy", labelKey: "comedy" },
  { value: "Fitness", labelKey: "fitness" },
  { value: "Beauty & Fashion", labelKey: "beautyFashion" },
  { value: "Tech", labelKey: "tech" },
  { value: "Education", labelKey: "education" },
  { value: "Lifestyle", labelKey: "lifestyle" },
];

/* Price single-sourced from the FE credit registry (src/lib/credit-costs.ts):
   the literal is only the fallback for a missing registry row, and the
   x100-off-registry bug family dies here — pinned by
   price-registry-single-source.test.ts (Stack 400 A-07). */
const CREDIT_COST = getCreditCost("/api/brand-calculator/calculate")?.cost ?? 200;

interface RateBreakdownItem {
  deliverable: string;
  low: number;
  high: number;
}

interface UsageRight {
  term: string;
  surcharge: string;
}

interface CalcResult {
  rateRange: { low: number; high: number; currency: string };
  perPost: number;
  package3: number;
  breakdown: RateBreakdownItem[];
  usageRights: UsageRight[];
  negotiationTips: string[];
  disclaimer: string;
}

interface CalcResponse {
  result?: CalcResult;
  creditsUsed?: number;
  creditsRemaining?: number;
  error?: string;
  message?: string;
}

const inputClass =
  "w-full rounded-xl border border-white/10 bg-black/60 px-4 py-3 text-sm text-white placeholder:text-white/50 outline-none transition focus:border-primary/60 focus:ring-1 focus:ring-primary/40";

function fmtMoney(n: number): string {
  return "$" + Math.round(n).toLocaleString("en-US");
}

function fmtRange(low: number, high: number): string {
  return `${fmtMoney(low)} – ${fmtMoney(high)}`;
}

export default function BrandDealCalculator() {
  const isLight = useIsLightTheme();
  usePageTitle("Brand Deal Calculator", "Estimate what to charge brands for sponsored posts and deals.");
  const { t } = useTranslation();
  const { user, getAccessToken, refreshProfile } = useAuth();
  const { confirmedFetch } = useConfirmedApi();

  /* Translated display strings for the option grids above. */
  const PLATFORM_OPTS = PLATFORM_DEFS.map((p) => ({
    ...p,
    blurb: t(`brandCalculator.platforms.${p.blurbKey}.blurb`),
  }));
  const CONTENT_TYPE_OPTS = CONTENT_TYPE_DEFS.map((c) => ({
    ...c,
    label: t(`brandCalculator.contentTypes.${c.labelKey}.label`),
    blurb: t(`brandCalculator.contentTypes.${c.blurbKey}.blurb`),
  }));

  const [platform, setPlatform] = useState<PlatformKey>("tiktok");
  const [followers, setFollowers] = useState("");
  const [avgViews, setAvgViews] = useState("");
  const [engagementRate, setEngagementRate] = useState("");
  const [contentType, setContentType] = useState<ContentTypeKey>("dedicated_video");
  const [niche, setNiche] = useState("Music");
  const [customNiche, setCustomNiche] = useState("");

  const [result, setResult] = useState<CalcResult | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [outOfCredits, setOutOfCredits] = useState(false);

  const digitsOnly = (v: string) => v.replace(/[^0-9]/g, "").slice(0, 10);

  async function calculate() {
    if (loading || !user) return;
    const followersNum = parseInt(followers || "0", 10) || 0;
    if (followersNum < 100) {
      setError(t("brandCalculator.errorFollowers"));
      return;
    }
    const finalNiche = (customNiche.trim() || niche).slice(0, 120);
    if (!finalNiche) {
      setError(t("brandCalculator.errorNiche"));
      return;
    }
    const avgViewsNum = parseInt(avgViews || "0", 10) || 0;
    const engagementNum = Math.max(0, Math.min(100, parseFloat(engagementRate) || 0));

    setLoading(true);
    setError(null);
    setOutOfCredits(false);
    try {
      const token = await getAccessToken();
      /* A4-13: paid call (200 VB, flat registry rail) — rides the
         CreditConfirm dialog via confirmedFetch. */
      const res = await confirmedFetch("/api/brand-calculator/calculate", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          ...(token ? { Authorization: `Bearer ${token}` } : {}),
        },
        body: JSON.stringify({
          platform,
          followers: followersNum,
          avgViews: avgViewsNum,
          engagementRate: engagementNum,
          contentType,
          niche: finalNiche,
        }),
      });
      if (!res) return; // user cancelled the credit confirmation
      const data = (await res.json().catch(() => ({}))) as CalcResponse;
      if (res.status === 402 || data.error === "out_of_credits") {
        setOutOfCredits(true);
        refreshProfile();
        return;
      }
      if (!res.ok || !data.result) {
        setError(apiErrorMessage(data, t("brandCalculator.errorCalcFailed")));
        return;
      }
      setResult(data.result);
      refreshProfile();
      setTimeout(() => {
        document.getElementById("rate-result")?.scrollIntoView({ behavior: "smooth", block: "start" });
      }, 100);
    } catch {
      setError(t("brandCalculator.errorNetwork"));
    } finally {
      setLoading(false);
    }
  }

  /* Printable rate card — pure client-side window.print() with print CSS,
     the same honest pattern as the press-kit PDF. No server cost. */
  function downloadRateCard() {
    window.print();
  }

  const platformLabel = PLATFORM_OPTS.find((p) => p.key === platform)?.label ?? platform;
  const contentLabel = CONTENT_TYPE_OPTS.find((c) => c.key === contentType)?.label ?? contentType;

  return (
    <div className="min-h-screen bg-black text-white">
      <div className="mx-auto max-w-5xl px-5 pb-24 pt-12 md:px-8 md:pt-16">
        <Link href="/dashboard" className="mb-8 inline-flex items-center gap-2 text-sm text-white/50 transition hover:text-white">
          {t("brandCalculator.backToDashboard")}
        </Link>

        <div className="mb-4 inline-flex items-center gap-2 rounded-full border border-primary/40 bg-primary/10 px-4 py-1.5 text-xs font-bold uppercase tracking-widest text-primary">
          <Handshake className="h-4 w-4" aria-hidden="true" />
          {t("brandCalculator.costBadge", { n: CREDIT_COST })}
        </div>
        <h1 className="text-4xl font-black tracking-tight md:text-5xl">
          {t("brandCalculator.title")} <span className="bg-gradient-to-r from-[#f5d67b] to-primary bg-clip-text text-transparent">{t("brandCalculator.titleAccent")}</span>
        </h1>
        <p className="mt-4 max-w-2xl text-lg text-white/50">
          {t("brandCalculator.subtitle")}
        </p>

        {/* ── INPUTS ─────────────────────────────────────────────────── */}
        <div className={`${isLight ? "relative mt-10 overflow-hidden rounded-3xl border border-primary/25 bg-gradient-to-b from-[#F7ECD2] to-[#FCF7EA] p-6 md:p-10" : "relative mt-10 overflow-hidden rounded-3xl border border-primary/25 bg-gradient-to-b from-[#14100a] to-[#0d0a04] p-6 md:p-10"}`}>
          {/* platform */}
          <p className="mb-3 text-[11px] font-bold uppercase tracking-widest text-white/50" data-min-stars="2">
            {t("brandCalculator.sectionPlatform")}
          </p>
          <div className="grid grid-cols-2 gap-2.5 sm:grid-cols-5" data-min-stars="2">
            {PLATFORM_OPTS.map((p) => {
              const selected = platform === p.key;
              return (
                <button
                  key={p.key}
                  onClick={() => setPlatform(p.key)}
                  className={`rounded-2xl border p-3 text-left transition ${
                    selected
                      ? "border-primary bg-primary/10 shadow-[0_0_16px_rgba(212,175,55,0.2)]"
                      : "border-white/10 bg-white/[0.03] hover:border-primary/40"
                  }`}
                >
                  <span className={`block text-sm font-bold ${selected ? "text-white" : "text-white/70"}`}>
                    {p.label}
                  </span>
                  <span className="block text-[11px] text-white/50">{p.blurb}</span>
                </button>
              );
            })}
          </div>

          {/* stats */}
          <div className="mt-8 grid grid-cols-1 gap-5 sm:grid-cols-3">
            <div>
              <label htmlFor="followers" className="mb-2 block text-[11px] font-bold uppercase tracking-widest text-white/50">
                {t("brandCalculator.followersLabel")}
              </label>
              <input
                id="followers"
                value={followers}
                onChange={(e) => setFollowers(digitsOnly(e.target.value))}
                inputMode="numeric"
                placeholder={t("brandCalculator.followersPlaceholder")}
                className={inputClass}
              />
            </div>
            <div data-min-stars="3">
              <label htmlFor="avgviews" className="mb-2 block text-[11px] font-bold uppercase tracking-widest text-white/50">
                {t("brandCalculator.avgViewsLabel")}
              </label>
              <input
                id="avgviews"
                value={avgViews}
                onChange={(e) => setAvgViews(digitsOnly(e.target.value))}
                inputMode="numeric"
                placeholder={t("brandCalculator.avgViewsPlaceholder")}
                className={inputClass}
              />
            </div>
            <div data-min-stars="3">
              <label htmlFor="engagement" className="mb-2 block text-[11px] font-bold uppercase tracking-widest text-white/50">
                {t("brandCalculator.engagementLabel")}
              </label>
              <input
                id="engagement"
                value={engagementRate}
                onChange={(e) => setEngagementRate(e.target.value.replace(/[^0-9.]/g, "").slice(0, 5))}
                inputMode="decimal"
                placeholder={t("brandCalculator.engagementPlaceholder")}
                className={inputClass}
              />
            </div>
          </div>

          {/* content type */}
          <p className="mb-3 mt-8 text-[11px] font-bold uppercase tracking-widest text-white/50" data-min-stars="2">
            {t("brandCalculator.sectionContentType")}
          </p>
          <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2 lg:grid-cols-3" data-min-stars="2">
            {CONTENT_TYPE_OPTS.map((c) => {
              const selected = contentType === c.key;
              return (
                <button
                  key={c.key}
                  onClick={() => setContentType(c.key)}
                  className={`rounded-2xl border p-3.5 text-left transition ${
                    selected
                      ? "border-primary bg-primary/10 shadow-[0_0_16px_rgba(212,175,55,0.2)]"
                      : "border-white/10 bg-white/[0.03] hover:border-primary/40"
                  }`}
                >
                  <span className={`block text-sm font-bold ${selected ? "text-white" : "text-white/70"}`}>
                    {c.label}
                  </span>
                  <span className="block text-[11px] text-white/50">{c.blurb}</span>
                </button>
              );
            })}
          </div>

          {/* niche */}
          <p className="mb-3 mt-8 text-[11px] font-bold uppercase tracking-widest text-white/50" data-min-stars="2">
            {t("brandCalculator.sectionNiche")}
          </p>
          <div className="flex flex-wrap gap-2" data-min-stars="2">
            {NICHE_DEFS.map((n) => {
              const selected = !customNiche.trim() && niche === n.value;
              return (
                <button
                  key={n.value}
                  onClick={() => { setNiche(n.value); setCustomNiche(""); }}
                  className={`rounded-full px-4 py-2 text-sm font-semibold transition ${
                    selected
                      ? "bg-primary text-black shadow-[0_0_16px_rgba(212,175,55,0.3)]"
                      : "border border-white/10 bg-white/[0.03] text-white/60 hover:border-primary/40 hover:text-white"
                  }`}
                >
                  {t(`brandCalculator.niches.${n.labelKey}`)}
                </button>
              );
            })}
          </div>
          <input aria-label={t("brandCalculator.customNichePlaceholder")}
            value={customNiche}
            onChange={(e) => setCustomNiche(e.target.value)}
            maxLength={120}
            placeholder={t("brandCalculator.customNichePlaceholder")}
            className={`${inputClass} mt-3`}
          />

          {/* CTA */}
          <div className="mt-8 text-center">
            {user ? (
              <button
                onClick={calculate}
                disabled={loading}
                className="inline-flex items-center gap-2 rounded-2xl bg-gradient-to-br from-[#f5d67b] via-primary to-[#8a6d1f] px-8 py-4 text-lg font-black text-black shadow-[0_4px_28px_rgba(212,175,55,0.4)] transition hover:scale-[1.03] active:scale-95 disabled:opacity-50"
              >
                {loading ? (
                  <Loader2 className="h-6 w-6 animate-spin" aria-hidden="true" />
                ) : (
                  <DollarSign className="h-6 w-6" aria-hidden="true" />
                )}
                {loading ? t("brandCalculator.calculatingButton") : t("brandCalculator.calculateButton")}
              </button>
            ) : (
              <Link
                href="/login"
                className="inline-flex items-center gap-2 rounded-2xl border border-primary/50 bg-primary/10 px-8 py-4 text-lg font-bold text-primary transition hover:bg-primary hover:text-black"
              >
                <Sparkles className="h-5 w-5" aria-hidden="true" />
                {t("brandCalculator.signInToCalculate", { n: CREDIT_COST })}
              </Link>
            )}
          </div>
        </div>

        {outOfCredits && <div className="mt-6"><OutOfCredits /></div>}
        {error && (
          <div className="mt-6 rounded-2xl border border-red-500/30 bg-red-500/5 p-4">
            <p role="alert" className="text-sm font-semibold text-red-300">{error}</p>
          </div>
        )}

        {/* ── RESULT ─────────────────────────────────────────────────── */}
        {result && (
          <div id="rate-result" className="mt-10">
            {/* rate card */}
            <div className={`${isLight ? "rate-card-print overflow-hidden rounded-3xl border border-primary/30 bg-gradient-to-b from-[#F7ECD2] to-[#FCF7EA]" : "rate-card-print overflow-hidden rounded-3xl border border-primary/30 bg-gradient-to-b from-[#171207] to-[#0d0a04]"}`}>
              <div className="border-b border-primary/20 p-6 md:p-8">
                <div className="flex flex-wrap items-start justify-between gap-4">
                  <div>
                    <p className="text-[11px] font-bold uppercase tracking-widest text-primary">
                      {t("brandCalculator.rateCardLabel")}
                    </p>
                    <h2 className="mt-2 text-3xl font-black md:text-4xl">
                      {fmtRange(result.rateRange.low, result.rateRange.high)}
                    </h2>
                    <p className="mt-1 text-sm text-white/50">
                      {platformLabel} · {contentLabel} · {(customNiche.trim() || niche)}
                    </p>
                  </div>
                  <button
                    onClick={downloadRateCard}
                    className="no-print inline-flex items-center gap-2 rounded-xl border border-primary/40 bg-primary/10 px-5 py-3 text-sm font-bold text-primary transition hover:bg-primary hover:text-black"
                  >
                    <FileDown className="h-4 w-4" aria-hidden="true" />
                    {t("brandCalculator.printRateCard")}
                  </button>
                </div>
              </div>

              <div className="grid grid-cols-1 gap-6 p-6 md:grid-cols-2 md:p-8">
                {/* per-post + package */}
                <div className="rounded-2xl border border-white/10 bg-white/[0.03] p-5">
                  <div className="mb-4 flex items-center gap-2">
                    <BadgeDollarSign className="h-5 w-5 text-primary" aria-hidden="true" />
                    <h3 className="font-bold">{t("brandCalculator.perPostTitle")}</h3>
                  </div>
                  <p className="text-2xl font-black text-primary">{fmtMoney(result.perPost)}</p>
                  <p className="mt-1 text-xs text-white/50">{t("brandCalculator.perPostNote", { contentType: contentLabel.toLowerCase() })}</p>
                  <div className="mt-5 border-t border-white/10 pt-4">
                    <div className="mb-2 flex items-center gap-2">
                      <Package className="h-5 w-5 text-primary" aria-hidden="true" />
                      <h3 className="font-bold">{t("brandCalculator.packageTitle")}</h3>
                    </div>
                    <p className="text-2xl font-black text-primary">{fmtMoney(result.package3)}</p>
                    <p className="mt-1 text-xs text-white/50">{t("brandCalculator.packageNote")}</p>
                  </div>
                </div>

                {/* breakdown */}
                {result.breakdown.length > 0 && (
                  <div className="rounded-2xl border border-white/10 bg-white/[0.03] p-5">
                    <h3 className="mb-4 font-bold">{t("brandCalculator.breakdownTitle")}</h3>
                    <div className="space-y-3">
                      {result.breakdown.map((b, i) => (
                        <div key={i} className="flex items-center justify-between gap-3 border-b border-white/5 pb-3 last:border-0 last:pb-0">
                          <span className="text-sm text-white/70">{b.deliverable}</span>
                          <span className="text-sm font-bold text-white">{fmtRange(b.low, b.high)}</span>
                        </div>
                      ))}
                    </div>
                  </div>
                )}

                {/* usage rights */}
                {result.usageRights.length > 0 && (
                  <div className="rounded-2xl border border-white/10 bg-white/[0.03] p-5">
                    <div className="mb-4 flex items-center gap-2">
                      <ShieldCheck className="h-5 w-5 text-primary" aria-hidden="true" />
                      <h3 className="font-bold">{t("brandCalculator.usageRightsTitle")}</h3>
                    </div>
                    <div className="space-y-3">
                      {result.usageRights.map((u, i) => (
                        <div key={i} className="flex items-center justify-between gap-3 border-b border-white/5 pb-3 last:border-0 last:pb-0">
                          <span className="text-sm text-white/70">{u.term}</span>
                          <span className="text-sm font-bold text-primary">{u.surcharge}</span>
                        </div>
                      ))}
                    </div>
                  </div>
                )}

                {/* negotiation tips */}
                <div className="rounded-2xl border border-white/10 bg-white/[0.03] p-5">
                  <div className="mb-4 flex items-center gap-2">
                    <Lightbulb className="h-5 w-5 text-primary" aria-hidden="true" />
                    <h3 className="font-bold">{t("brandCalculator.tipsTitle")}</h3>
                  </div>
                  <ul className="space-y-3">
                    {result.negotiationTips.map((t, i) => (
                      <li key={i} className="flex gap-2.5 text-sm text-white/70">
                        <span className="mt-0.5 flex h-5 w-5 shrink-0 items-center justify-center rounded-full bg-primary/15 text-[11px] font-black text-primary">
                          {i + 1}
                        </span>
                        {t}
                      </li>
                    ))}
                  </ul>
                </div>
              </div>

              <div className="flex gap-2.5 border-t border-primary/20 bg-primary/[0.04] p-5 md:px-8">
                <AlertTriangle className="h-4 w-4 shrink-0 text-primary" aria-hidden="true" />
                <p className="text-xs leading-relaxed text-white/50">{result.disclaimer}</p>
              </div>
            </div>

            <div className="no-print mt-6 flex flex-col items-center gap-3">
              <Link
                href={`/brand-deals?niche=${encodeURIComponent(customNiche.trim() || niche)}&rate=${encodeURIComponent(fmtRange(result.rateRange.low, result.rateRange.high))}`}
                className="inline-flex items-center gap-2 rounded-2xl bg-gradient-to-br from-[#f5d67b] via-primary to-[#8a6d1f] px-8 py-4 text-base font-black text-black shadow-[0_4px_28px_rgba(212,175,55,0.4)] transition hover:scale-[1.03] active:scale-95"
              >
                <BadgeDollarSign className="h-5 w-5" aria-hidden="true" />
                {t("brandCalculator.findBrands", { defaultValue: "Find brands to pitch" })}
              </Link>
              <button
                onClick={() => { setResult(null); }}
                className="text-sm font-semibold text-white/50 underline-offset-4 transition hover:text-white hover:underline"
              >
                {t("brandCalculator.newCalculation", { n: CREDIT_COST })}
              </button>
            </div>
          </div>
        )}
      </div>

      {/* Print CSS: only the rate card prints, no nav/footer/buttons. */}
      <style>{`
        @media print {
          body * { visibility: hidden; }
          .rate-card-print, .rate-card-print * { visibility: visible; }
          .rate-card-print { position: absolute; left: 0; top: 0; width: 100%; border: none; }
          .no-print { display: none !important; }
        }
      `}</style>

      <div className="no-print">

      </div>
    </div>
  );
}
