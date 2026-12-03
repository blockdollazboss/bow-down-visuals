import { apiErrorMessage, plainErrorText } from "../lib/api-error";
import { useIsLightTheme } from "@/hooks/use-is-light-theme";
import { useTranslation } from "react-i18next";
import { useState } from "react";
import { Link } from "wouter";
import {
  Megaphone, Loader2, Copy, Check, Sparkles, ArrowLeft, ArrowRight, Hash, GalleryHorizontal, Mic,
} from "lucide-react";
import type { LucideIcon } from "lucide-react";
import { useAuth } from "@/contexts/AuthContext";
import { useConfirmedApi } from "@/hooks/use-confirmed-api";
import { OutOfCredits } from "@/components/OutOfCredits";
import { SITE_FEATURES, featureName, featureTagline } from "@/data/features";
import { SocialKitPanel } from "@/components/hub/SocialKitPanel";
import { PromoCardsPanel } from "@/components/hub/PromoCardsPanel";
import { UgcAdsPanel } from "@/components/hub/UgcAdsPanel";
import { UnlockGatesPanel } from "@/components/promote/UnlockGatesPanel";
import { StreamOverlaysPanel } from "@/components/promote/StreamOverlaysPanel";
import { LinkInBioBuilder } from "@/components/promote/LinkInBioBuilder";
import { ReferEarnCard } from "@/components/promote/ReferEarnCard";
import { ResultsWallPanel } from "@/components/promote/ResultsWallPanel";
import { ViralSpikeKitPanel } from "@/components/promote/ViralSpikeKitPanel";
import { DropDayPanel } from "@/components/promote/DropDayPanel";
import { AudienceAutoSegment } from "@/components/promote/AudienceAutoSegment";
import { WidgetsDeskPanel } from "@/components/promote/WidgetsDeskPanel";
import { SectionBoundary } from "@/components/SectionBoundary";
import { usePageTitle } from "@/hooks/use-page-title";
import { getCreditCost } from "@/lib/credit-costs";

/* ─── Promo Content Generator ─────────────────────────────────────────────
   Pick a feature, pick a format and tone, and get ready-to-post marketing
   copy: social posts, email blasts, banner headlines, ad copy — with
   hashtags and CTAs included. POSTs to /api/promo-generator at 1 credit
   per generation on GPT-6 Sol. Content-type and tone keys must stay in sync
   with the backend route's CONTENT_TYPES / TONES enums. */

type ContentTypeKey = "twitter" | "instagram" | "tiktok" | "email" | "banner" | "ad";
type ToneKey = "hype" | "professional" | "funny" | "luxury";

interface ContentType {
  key: ContentTypeKey;
  i18nKey: string;
}

const CONTENT_TYPES: ContentType[] = [
  { key: "twitter", i18nKey: "twitter" },
  { key: "instagram", i18nKey: "instagram" },
  { key: "tiktok", i18nKey: "tiktok" },
  { key: "email", i18nKey: "email" },
  { key: "banner", i18nKey: "banner" },
  { key: "ad", i18nKey: "ad" },
];

interface Tone {
  key: ToneKey;
  i18nKey: string;
}

const TONES: Tone[] = [
  { key: "hype", i18nKey: "hype" },
  { key: "professional", i18nKey: "professional" },
  { key: "funny", i18nKey: "funny" },
  { key: "luxury", i18nKey: "luxury" },
];

/* Price single-sourced from the FE credit registry (src/lib/credit-costs.ts):
   the literal is only the fallback for a missing registry row, and the
   x100-off-registry bug family dies here — pinned by
   price-registry-single-source.test.ts (Stack 400 A-07). */
const CREDIT_COST = getCreditCost("/api/promo-generator")?.cost ?? 100;

interface PromoResponse {
  title?: string;
  body?: string;
  extras?: string[];
  hashtags?: string[];
  cta?: string;
  creditsUsed?: number;
  creditsRemaining?: number;
  error?: string;
  message?: string;
}

const inputClass =
  "w-full rounded-xl border border-white/10 bg-black/60 px-4 py-3 text-sm text-white placeholder:text-white/50 outline-none transition focus:border-primary/60 focus:ring-1 focus:ring-primary/40";

function CopyButton({ text, label }: { text: string; label: string }) {
  const { t } = useTranslation();
  const [copied, setCopied] = useState(false);
  return (
    <button
      onClick={async () => {
        try {
          await navigator.clipboard.writeText(text);
          setCopied(true);
          setTimeout(() => setCopied(false), 1600);
        } catch {
          /* clipboard unavailable — user can still select manually */
        }
      }}
      className="inline-flex shrink-0 items-center gap-1.5 rounded-lg border border-white/15 bg-white/[0.05] px-3 py-1.5 text-xs font-semibold text-white/70 transition hover:border-primary/50 hover:text-white"
      aria-label={t("promote.copyLabel", { label })}
    >
      {copied ? <Check className="h-3.5 w-3.5 text-emerald-400" /> : <Copy className="h-3.5 w-3.5" />}
      {copied ? t("promote.copied") : t("promote.copy")}
    </button>
  );
}

function ResultBlock({ label, text }: { label: string; text: string }) {
  const isLight = useIsLightTheme();
  if (!text.trim()) return null;
  return (
    <div className={`rounded-xl border p-5 ${isLight ? "border-[#C9A84C]/30 bg-[#F7ECD2]/70" : "border-white/10 bg-black/50"}`}>
      <div className="mb-2.5 flex items-center justify-between gap-3">
        <span className="text-[11px] font-bold uppercase tracking-widest text-primary">{label}</span>
        <CopyButton text={text} label={label} />
      </div>
      <p className="whitespace-pre-wrap text-[15px] leading-relaxed text-white/90">{text}</p>
    </div>
  );
}

export default function Promote() {
  const isLight = useIsLightTheme();
  usePageTitle("Promote", "Promote your content — campaigns, shoutouts, and spotlight placements.");
  const { t } = useTranslation();
  const { user, getAccessToken, refreshProfile } = useAuth();
  const { confirmedFetch } = useConfirmedApi();
  const [tab, setTab] = useState<"copy" | "bio">("copy");
  const [featureKey, setFeatureKey] = useState(SITE_FEATURES[0]!.key);
  const [contentType, setContentType] = useState<ContentTypeKey>("twitter");
  const [tone, setTone] = useState<ToneKey>("hype");
  /* Deep-link prefill: /promote?focus=... (from the Milestone Tracker's
     "Celebrate" button) seeds the promo-copy focus line. */
  const [focus, setFocus] = useState(() => {
    try {
      return new URLSearchParams(window.location.search).get("focus")?.slice(0, 500) ?? "";
    } catch {
      return "";
    }
  });
  const [result, setResult] = useState<PromoResponse | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [outOfCredits, setOutOfCredits] = useState(false);

  const feature = SITE_FEATURES.find((f) => f.key === featureKey) ?? SITE_FEATURES[0]!;
  const FeatureIcon: LucideIcon = feature.icon;

  async function generate() {
    if (loading || !user) return;
    setLoading(true);
    setError(null);
    setOutOfCredits(false);
    try {
      const token = await getAccessToken();
      /* A4-13: paid call (100 VB, flat registry rail) — rides the
         CreditConfirm dialog via confirmedFetch. */
      const res = await confirmedFetch("/api/promo-generator", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          ...(token ? { Authorization: `Bearer ${token}` } : {}),
        },
        body: JSON.stringify({
          featureName: feature.name,
          featureTagline: feature.tagline,
          featureRoute: feature.route,
          contentType,
          tone,
          focus: focus.trim(),
        }),
      });
      if (!res) return; // user cancelled the credit confirmation
      const data = (await res.json().catch(() => ({}))) as PromoResponse;
      if (res.status === 402 || data.error === "out_of_credits") {
        setOutOfCredits(true);
        refreshProfile();
        return;
      }
      if (!res.ok || (!data.title && !data.body)) {
        throw new Error(apiErrorMessage(data, t("promote.errorGenerationFailed")));
      }
      setResult(data);
      refreshProfile();
      setTimeout(() => {
        document.getElementById("promo-results")?.scrollIntoView({ behavior: "smooth", block: "nearest" });
      }, 100);
    } catch (err) {
      setError(plainErrorText(err, t("promote.errorGenerationFailed")));
    } finally {
      setLoading(false);
    }
  }

  const pill = (active: boolean) =>
    "rounded-xl px-4 py-2.5 text-sm font-semibold transition border " +
    (active
      ? "border-primary/60 bg-primary/15 text-white"
      : "border-white/10 bg-white/[0.03] text-white/55 hover:border-white/25 hover:text-white");

  return (
    <div className={`${isLight ? "text-[#2A1E07]" : "bg-black text-white"}`}>

      <section className="relative overflow-hidden">
        <div
          className="pointer-events-none absolute inset-0"
          style={{
            background:
              "radial-gradient(ellipse 70% 55% at 50% -5%, rgba(212,175,55,0.14), transparent 70%)",
          }}
        />
        <div className="relative mx-auto max-w-4xl px-5 md:px-8 pt-14 md:pt-20 pb-8 text-center">
          <div className="inline-flex items-center gap-2 rounded-full border border-primary/30 bg-primary/10 px-4 py-1.5 text-xs font-semibold uppercase tracking-widest text-primary">
            <Megaphone className="h-3.5 w-3.5" />
            {t("promote.hero.badge")}
          </div>
          <h1 className="mt-6 text-4xl md:text-5xl font-extrabold tracking-tight">
            {t("promote.hero.title")}{" "}
            <span className="bg-gradient-to-r from-amber-200 via-primary to-amber-200 bg-clip-text text-transparent">
              {t("promote.hero.titleAccent")}
            </span>
          </h1>
          <p className="mx-auto mt-4 max-w-xl text-white/60">
            {t("promote.hero.subtitle", { cost: CREDIT_COST })}
          </p>
          <Link href="/features">
            <span className="mt-4 inline-flex cursor-pointer items-center gap-1.5 text-sm text-white/50 transition hover:text-primary">
              <ArrowLeft className="h-4 w-4" /> {t("promote.hero.back")}
            </span>
          </Link>
        </div>
      </section>

      {/* Tab bar: Promo Copy | Link in Bio (builder docked, no new sidebar item).
          Carousel Maker stays its own tool page, so it rides the tab bar as a
          link-out — it was orphaned with zero inbound links before this. */}
      <div className="mx-auto max-w-4xl px-5 md:px-8">
        <div className={`flex gap-2 rounded-2xl border p-1.5 ${isLight ? "border-[#C9A84C]/40 bg-[#F7ECD2]/80" : "border-primary/25 bg-gradient-to-b from-[#14100a] to-[#0d0a04]"}`}>
          {(
            [
              { key: "copy", label: t("promote.tabs.promoCopy") },
              { key: "bio", label: t("promote.tabs.linkInBio") },
            ] as const
          ).map((tb) => (
            <button
              key={tb.key}
              onClick={() => setTab(tb.key)}
              className={`flex-1 rounded-xl px-4 py-2.5 text-sm font-bold transition ${
                tab === tb.key
                  ? "bg-gradient-to-r from-amber-400 to-yellow-500 text-black"
                  : "text-white/55 hover:text-white"
              }`}
            >
              {tb.label}
            </button>
          ))}
          <Link
            href="/carousel-maker"
            className="flex flex-1 items-center justify-center gap-1.5 rounded-xl px-4 py-2.5 text-sm font-bold text-white/55 transition hover:text-white"
          >
            <GalleryHorizontal className="h-4 w-4" />
            {t("promote.tabs.carouselMaker", { defaultValue: "Carousel Maker" })}
          </Link>
          <Link
            href="/interview-prep"
            className="flex flex-1 items-center justify-center gap-1.5 rounded-xl px-4 py-2.5 text-sm font-bold text-white/55 transition hover:text-white"
          >
            <Mic className="h-4 w-4" />
            {t("promote.tabs.interviewPrep", { defaultValue: "Interview Prep" })}
          </Link>
        </div>
      </div>

      {/* Refer & Earn cross-surface — visible in both tabs, above the panels */}
      <div className="mx-auto max-w-4xl px-5 md:px-8 mt-4">
        <ReferEarnCard />
      </div>

      {/* Audience auto-segment (rank 6b) — the promote step attaches the
          biggest live fan segment automatically; visible in both tabs,
          like the panels around it. */}
      <div className="mx-auto max-w-4xl px-5 md:px-8 mt-4">
        <AudienceAutoSegment />
      </div>

      {/* Results Wall (Stack-200 #177) — public, platform-verified creator
          outcomes + the creator's opt-in controls, docked in the Promote
          flow (never a standalone page). Visible in both tabs, like the
          Refer & Earn handoff above it. */}
      <div className="mx-auto max-w-4xl px-5 md:px-8 mt-4">
        <SectionBoundary name="promote-results-wall">
          <ResultsWallPanel />
        </SectionBoundary>
      </div>
      {/* Viral-spike response kit — visible in both tabs, above the panels.
          Renders only what the server measured: a fired kit's steps, an
          honest still-measuring note, or the opted-out state. */}
      <div className="mx-auto max-w-4xl px-5 md:px-8 mt-4">
        <SectionBoundary name="promote-viral-spike">
          <ViralSpikeKitPanel />
        </SectionBoundary>
      </div>
      {/* Drop Day Kit (#169) — the kit's Promote home: every release,
          its kit state, and the release-day checklist the server
          derives from the real rails. The kit itself is assembled in
          the Distribute release editor; this panel works the same
          endpoints and never posts, sends, or schedules itself.
          Visible in both tabs, like the panels above it. */}
      <div className="mx-auto max-w-4xl px-5 md:px-8 mt-4">
        <SectionBoundary name="promote-drop-day">
          <DropDayPanel />
        </SectionBoundary>
      </div>

      {/* Widgets Desk (Stack900 C1) — the creator's embed widgets for
          OTHER people's sites and devices: profile card, latest video,
          tip jar, live badge, shop item, with live previews at phone /
          tablet / desktop widths and one-tap iframe code. Docked in
          Promote like every other panel — never a standalone page. */}
      <div className="mx-auto max-w-4xl px-5 md:px-8 mt-4">
        <SectionBoundary name="promote-widgets-desk">
          <WidgetsDeskPanel />
        </SectionBoundary>
      </div>

      <section className="mx-auto max-w-4xl px-5 md:px-8 pb-20">
        {tab === "bio" ? (
          <div className="pt-6">
            <LinkInBioBuilder />
          </div>
        ) : (
          <>
        <div className={`rounded-2xl border p-6 md:p-8 ${isLight ? "border-[#C9A84C]/40 bg-gradient-to-b from-white/[0.05] to-[#F4E7C3]" : "border-primary/25 bg-gradient-to-b from-white/[0.05] to-[#0d0a04]"}`}>
          {/* Feature picker */}
          <label className="text-xs font-bold uppercase tracking-widest text-white/50">
            {t("promote.form.feature")}
          </label>
          <div className="mt-2 flex items-center gap-3">
            <div className="flex h-11 w-11 shrink-0 items-center justify-center rounded-xl border border-primary/30 bg-gradient-to-br from-amber-400/25 to-yellow-600/10">
              <FeatureIcon className="h-5 w-5 text-primary" />
            </div>
            <select aria-label={t("promote.form.feature")}
              value={featureKey}
              onChange={(e) => setFeatureKey(e.target.value)}
              className={`${inputClass} cursor-pointer appearance-none`}
            >
              {SITE_FEATURES.map((f) => (
                <option key={f.key} value={f.key} className="bg-black">
                  {featureName(f, t)} — {featureTagline(f, t)}
                </option>
              ))}
            </select>
          </div>

          {/* Content type */}
          <label className="mt-7 block text-xs font-bold uppercase tracking-widest text-white/50">
            {t("promote.form.contentType")}
          </label>
          <div className="mt-2 grid grid-cols-2 gap-2 sm:grid-cols-3">
            {CONTENT_TYPES.map((ct) => (
              <button
                key={ct.key}
                onClick={() => setContentType(ct.key)}
                className={pill(contentType === ct.key) + " text-left"}
              >
                <div className="font-semibold">{t(`promote.contentTypes.${ct.i18nKey}.label`)}</div>
                <div className="mt-0.5 text-xs font-normal text-white/50">{t(`promote.contentTypes.${ct.i18nKey}.blurb`)}</div>
              </button>
            ))}
          </div>

          {/* Tone */}
          <label className="mt-7 block text-xs font-bold uppercase tracking-widest text-white/50">
            {t("promote.form.tone")}
          </label>
          <div className="mt-2 flex flex-wrap gap-2">
            {TONES.map((tn) => (
              <button key={tn.key} onClick={() => setTone(tn.key)} className={pill(tone === tn.key)}>
                {t(`promote.tones.${tn.i18nKey}`)}
              </button>
            ))}
          </div>

          {/* Focus */}
          <label className="mt-7 block text-xs font-bold uppercase tracking-widest text-white/50">
            {t("promote.form.angle")} <span className="normal-case text-white/50">{t("promote.form.optional")}</span>
          </label>
          <input aria-label={t("promote.form.angle")}
            value={focus}
            onChange={(e) => setFocus(e.target.value)}
            placeholder={t("promote.form.focusPlaceholder")}
            maxLength={300}
            className={`${inputClass} mt-2`}
          />

          {error && (
            <div role="alert" className="mt-5 rounded-xl border border-red-500/30 bg-red-500/10 px-4 py-3 text-sm text-red-200">
              {error}
            </div>
          )}

          {outOfCredits ? (
            <div className="mt-6">
              <OutOfCredits />
            </div>
          ) : !user ? (
            <div className={`mt-6 rounded-xl border p-6 text-center ${isLight ? "border-[#C9A84C]/40 bg-gradient-to-b from-[#FCF7EA] to-[#F4E7C3]" : "border-primary/25 bg-gradient-to-b from-[#14100a] to-[#0d0a04]"}`}>
              <p className="text-white/70">{t("promote.signIn.message")}</p>
              <Link href="/login">
                <span className="mt-3 inline-block cursor-pointer rounded-xl bg-gradient-to-r from-amber-400 to-yellow-500 px-6 py-2.5 text-sm font-bold text-black transition hover:brightness-110">
                  {t("promote.signIn.cta")}
                </span>
              </Link>
            </div>
          ) : (
            <button
              onClick={generate}
              disabled={loading}
              className="mt-6 inline-flex w-full items-center justify-center gap-2 rounded-xl bg-gradient-to-r from-amber-400 to-yellow-500 px-6 py-3.5 text-sm font-bold text-black transition hover:brightness-110 disabled:opacity-50"
            >
              {loading ? (
                <>
                  <Loader2 className="h-4 w-4 animate-spin" /> {t("promote.generating")}
                </>
              ) : (
                <>
                  <Sparkles className="h-4 w-4" /> {t("promote.generate", { cost: CREDIT_COST })}
                </>
              )}
            </button>
          )}
        </div>

        {/* Results */}
        {result && (
          <div id="promo-results" className="mt-8">
            <div className="mb-4 flex items-center justify-between">
              <h2 className="text-xl font-bold">
                {t("promote.results.titlePrefix")} <span className="text-primary">{featureName(feature, t)}</span>
              </h2>
              <button
                onClick={generate}
                disabled={loading}
                className="text-sm font-semibold text-white/50 transition hover:text-primary disabled:opacity-50"
              >
                {t("promote.results.regenerate")}
              </button>
            </div>
            <div className="space-y-4">
              {result.title && <ResultBlock label={t("promote.results.headline")} text={result.title} />}
              {result.body && <ResultBlock label={t("promote.results.copy")} text={result.body} />}
              {(result.extras ?? []).map((ex, i) => (
                <ResultBlock key={i} label={t("promote.results.alternate", { n: i + 1 })} text={ex} />
              ))}
              {result.cta && <ResultBlock label={t("promote.results.cta")} text={result.cta} />}
              {(result.hashtags ?? []).length > 0 && (
                <div className={`rounded-xl border p-5 ${isLight ? "border-[#C9A84C]/30 bg-[#F7ECD2]/70" : "border-white/10 bg-black/50"}`}>
                  <div className="mb-2.5 flex items-center justify-between gap-3">
                    <span className="inline-flex items-center gap-1.5 text-[11px] font-bold uppercase tracking-widest text-primary">
                      <Hash className="h-3.5 w-3.5" /> {t("promote.results.hashtags")}
                    </span>
                    <CopyButton
                      text={(result.hashtags ?? []).map((h) => `#${h}`).join(" ")}
                      label={t("promote.results.hashtags")}
                    />
                  </div>
                  <div className="flex flex-wrap gap-2">
                    {(result.hashtags ?? []).map((h) => (
                      <span
                        key={h}
                        className="rounded-full border border-primary/25 bg-primary/10 px-3 py-1 text-xs font-medium text-primary"
                      >
                        #{h}
                      </span>
                    ))}
                  </div>
                </div>
              )}
            </div>

            {/* Next step in the promote flow: turn the drop into a swipeable
                social carousel (Carousel Maker, 100 Visual Bucs per export). */}
            <Link
              href="/carousel-maker"
              className="group mt-6 flex flex-wrap items-center gap-3 rounded-2xl border border-primary/25 bg-gradient-to-r from-primary/[0.08] to-transparent px-5 py-4 transition hover:border-primary/50"
            >
              <span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-primary/15 text-primary">
                <GalleryHorizontal className="h-5 w-5" />
              </span>
              <span className="min-w-0 flex-1">
                <span className="block text-sm font-bold text-white">{t("promote.results.carouselTitle", { defaultValue: "Turn this drop into a carousel" })}</span>
                <span className="block text-xs text-white/50">{t("promote.results.carouselBody", { defaultValue: "Design a scroll-stopping Instagram/TikTok carousel for this release in the Carousel Maker." })}</span>
              </span>
              <span className="inline-flex items-center gap-1.5 text-sm font-bold text-primary transition group-hover:translate-x-0.5">
                {t("promote.results.carouselCta", { defaultValue: "Open Carousel Maker" })} <ArrowRight className="h-4 w-4" />
              </span>
            </Link>
          </div>
        )}

        {/* Social Kit — the orphaned /api/social-kit backend, mounted here.
            Brand kit for the project's socials, prefilled from the hub. */}
        <div className="mt-10">
          <SectionBoundary name="promote-social-kit">
            <SocialKitPanel />
          </SectionBoundary>
        </div>

        {/* Release Promo Cards — DistroKid promo-cards parity, docked in the
            social-kit flow. Deep-linked from /distribute and /presave/:slug. */}
        <div className="mt-10">
          <SectionBoundary name="promote-promo-cards">
            <PromoCardsPanel />
          </SectionBoundary>
        </div>

        {/* UGC Product Ads (owner order Oct 19, 2026) — creator-style video
            ads for products + the brand briefs board, in the same Promote
            family as Promo Clips and the promo cards above. */}
        <div className="mt-10">
          <SectionBoundary name="promote-ugc-ads">
            <UgcAdsPanel />
          </SectionBoundary>
        </div>

        {/* Stack 11 #8 — generalized follow/share-to-unlock gates. */}
        <div className="mt-10">
          <SectionBoundary name="promote-unlock-gates">
            <UnlockGatesPanel />
          </SectionBoundary>
        </div>

        {/* Stream overlays (stack900 C2) — the widgets that live OUTSIDE
            the website, on the creator's own stream in OBS/Streamlabs.
            Docked in the Promote family beside the other share-out
            tools; when the embed-widgets desk (lane C1) lands, the two
            desks sit side by side here. */}
        <div className="mt-10">
          <SectionBoundary name="promote-stream-overlays">
            <StreamOverlaysPanel />
          </SectionBoundary>
        </div>
          </>
        )}
      </section>


    </div>
  );
}
