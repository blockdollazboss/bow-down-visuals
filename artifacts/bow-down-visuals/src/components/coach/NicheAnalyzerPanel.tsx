import { apiErrorMessage, plainErrorText } from "../../lib/api-error";
import { useIsLightTheme } from "@/hooks/use-is-light-theme";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { Link } from "wouter";
import {
  Loader2, Sparkles, Crosshair, Users, Trophy, Flame, Layers,
  CalendarRange, ArrowRight, CheckCircle2, AlertTriangle,
  Lightbulb, CalendarDays,
} from "lucide-react";
import { useAuth } from "@/contexts/AuthContext";
import { OutOfCredits } from "@/components/OutOfCredits";
import { useConfirmedApi } from "@/hooks/use-confirmed-api";
import { getCreditCost } from "@/lib/credit-costs";

/* ─── Niche Analyzer panel (mounted INSIDE the /coach page as a tab) ─────
   Deep niche intelligence: audience profile, underserved content gaps,
   ranked monetization paths, competition score, 5 starter content pillars,
   and a 30-day angle roadmap. POSTs to /api/analyze-niche at 150 VB.
   Handoffs (coach workflow only, no new pages):
   - inline idea validator for this niche (POST /api/validate-idea)
   - deep-link into the existing /content-calendar with ?niche= prefilled. */

type Platform = "tiktok" | "instagram" | "youtube" | "x" | "all";
type ExperienceLevel = "beginner" | "intermediate" | "advanced";

const PLATFORM_OPTS: { id: Platform; labelKey: string }[] = [
  { id: "all", labelKey: "nicheAnalyzerPanel.platformAll" },
  { id: "tiktok", labelKey: "nicheAnalyzerPanel.platformTiktok" },
  { id: "instagram", labelKey: "nicheAnalyzerPanel.platformInstagram" },
  { id: "youtube", labelKey: "nicheAnalyzerPanel.platformYoutube" },
  { id: "x", labelKey: "nicheAnalyzerPanel.platformX" },
];

const EXPERIENCE_OPTS: { id: ExperienceLevel; labelKey: string }[] = [
  { id: "beginner", labelKey: "nicheAnalyzerPanel.expBeginner" },
  { id: "intermediate", labelKey: "nicheAnalyzerPanel.expIntermediate" },
  { id: "advanced", labelKey: "nicheAnalyzerPanel.expAdvanced" },
];

/* Price single-sourced from the FE credit registry (src/lib/credit-costs.ts):
   the literal is only the fallback for a missing registry row, and the
   x100-off-registry bug family dies here — pinned by
   price-registry-single-source.test.ts (Stack 400 A-07). */
const IDEA_VALIDATOR_COST = getCreditCost("/api/validate-idea")?.cost ?? 75;

interface AudienceProfile { demographics: string; interests: string[] }
interface ContentGap { angle: string; whyUnderserved: string; opportunity: string }
interface MonetizationPath { path: string; fitScore: number; why: string; firstStep: string }
interface ContentPillar { name: string; description: string; exampleIdeas: string[] }
interface RoadmapWeek { week: number; focus: string; angles: string[] }

interface NicheAnalysis {
  niche: string;
  targetPlatform: Platform;
  experienceLevel: ExperienceLevel;
  audienceProfile: AudienceProfile;
  contentGaps: ContentGap[];
  monetizationPaths: MonetizationPath[];
  competitionLevel: { score: number; label: string };
  contentPillars: ContentPillar[];
  roadmap30Day: RoadmapWeek[];
  summary: string;
}

interface GroundedIn {
  derivedNiche: string | null;
  songs: number;
  releases: number;
  topGenres: string[];
  signals: string[];
}

interface AnalyzeResponse {
  analysis?: NicheAnalysis;
  creditsRemaining?: number;
  groundedIn?: GroundedIn | null;
  error?: string;
  message?: string;
}

interface ValidateResponse {
  verdict?: {
    verdict: "go" | "pivot" | "no-go";
    overallScore: number;
    summary: string;
  };
  error?: string;
  message?: string;
}

function competitionColor(score: number): string {
  if (score <= 25) return "text-emerald-400";
  if (score <= 45) return "text-lime-400";
  if (score <= 70) return "text-amber-400";
  return "text-red-400";
}

function competitionBar(score: number): string {
  if (score <= 25) return "from-emerald-500 to-emerald-300";
  if (score <= 45) return "from-lime-500 to-lime-300";
  if (score <= 70) return "from-amber-500 to-amber-300";
  return "from-red-500 to-red-300";
}

function verdictBadge(verdict: "go" | "pivot" | "no-go"): string {
  if (verdict === "go") return "border-emerald-500/40 bg-emerald-500/10 text-emerald-300";
  if (verdict === "pivot") return "border-amber-500/40 bg-amber-500/10 text-amber-300";
  return "border-red-500/40 bg-red-500/10 text-red-300";
}

const inputClass =
  "w-full rounded-xl border border-white/10 bg-black/60 px-4 py-3 text-sm text-white placeholder:text-white/50 outline-none transition focus:border-primary/60 focus:ring-1 focus:ring-primary/40";

const sectionTitle =
  "mb-4 flex items-center gap-1.5 text-[11px] font-bold uppercase tracking-widest text-primary/80";

export default function NicheAnalyzerPanel() {
  const { t } = useTranslation();
  const isLight = useIsLightTheme();
  const { user, refreshProfile } = useAuth();
  const { confirmedFetch } = useConfirmedApi();

  const [niche, setNiche] = useState("");
  const [platform, setPlatform] = useState<Platform>("all");
  const [experience, setExperience] = useState<ExperienceLevel>("beginner");
  /* Ground the analysis in the creator's own profile + catalog; the
     niche can then be left blank and read from their real work. */
  const [useMyData, setUseMyData] = useState(false);
  const [groundedIn, setGroundedIn] = useState<GroundedIn | null>(null);

  const [analysis, setAnalysis] = useState<NicheAnalysis | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [outOfCredits, setOutOfCredits] = useState(false);

  // save-the-roadmap handoff into the coach Action Tracker
  const [savingRoadmap, setSavingRoadmap] = useState(false);
  const [roadmapMsg, setRoadmapMsg] = useState<string | null>(null);

  async function saveRoadmap() {
    if (savingRoadmap || !analysis) return;
    setSavingRoadmap(true);
    setRoadmapMsg(null);
    try {
      const res = await confirmedFetch("/api/coach/action-items", {
        skipConfirm: true,
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          titles: analysis.roadmap30Day.map((w) => `Week ${w.week}: ${w.focus}`),
          source: "niche",
        }),
      });
      if (!res) return;
      const data = (await res.json().catch(() => ({}))) as { items?: unknown[]; error?: string };
      if (!res.ok) throw new Error(apiErrorMessage(data, t("nicheAnalyzerPanel.roadmapSaveFailedFallback")));
      const saved = Array.isArray(data.items) ? data.items.length : 0;
      setRoadmapMsg(
        saved > 0
          ? t("nicheAnalyzerPanel.roadmapSavedMsg")
          : t("nicheAnalyzerPanel.roadmapAlreadyMsg"),
      );
    } catch (err) {
      setRoadmapMsg(plainErrorText(err, t("nicheAnalyzerPanel.roadmapSaveFailedFallback")));
    } finally {
      setSavingRoadmap(false);
    }
  }

  // inline idea-validator handoff
  const [idea, setIdea] = useState("");
  const [ideaPlatform, setIdeaPlatform] = useState<"tiktok" | "instagram" | "youtube" | "x">("tiktok");
  const [validating, setValidating] = useState(false);
  const [verdict, setVerdict] = useState<ValidateResponse["verdict"] | null>(null);
  const [validateError, setValidateError] = useState<string | null>(null);

  async function analyze() {
    if (loading || !user) return;
    const finalNiche = niche.trim().slice(0, 120);
    if (!useMyData && finalNiche.length < 2) {
      setError(t("nicheAnalyzerPanel.nicheRequiredError"));
      return;
    }
    if (useMyData && finalNiche.length === 1) {
      setError(t("nicheAnalyzerPanel.nicheTooShortError"));
      return;
    }
    setLoading(true);
    setError(null);
    setOutOfCredits(false);
    setVerdict(null);
    setGroundedIn(null);
    setRoadmapMsg(null);
    try {
      const res = await confirmedFetch("/api/analyze-niche", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          ...(finalNiche.length >= 2 ? { niche: finalNiche } : {}),
          targetPlatform: platform,
          experienceLevel: experience,
          useMyData,
        }),
      });
      if (!res) return; // user cancelled the credit confirmation
      const data = (await res.json().catch(() => ({}))) as AnalyzeResponse;
      if (res.status === 402 || data.error === "out_of_credits") {
        setOutOfCredits(true);
        refreshProfile();
        return;
      }
      if (!res.ok || !data.analysis || !data.analysis.contentPillars?.length) {
        throw new Error(apiErrorMessage(data, t("nicheAnalyzerPanel.analysisFailedFallback")));
      }
      setAnalysis(data.analysis);
      setGroundedIn(data.groundedIn ?? null);
      refreshProfile();
      setTimeout(() => {
        document.getElementById("niche-results")?.scrollIntoView({ behavior: "smooth", block: "nearest" });
      }, 100);
    } catch (err) {
      setError(plainErrorText(err, t("nicheAnalyzerPanel.analysisFailedFallback")));
    } finally {
      setLoading(false);
    }
  }

  async function validateIdea() {
    if (validating || !user || !analysis) return;
    const finalIdea = idea.trim().slice(0, 500);
    if (finalIdea.length < 5) {
      setValidateError(t("nicheAnalyzerPanel.ideaTooShortError"));
      return;
    }
    setValidating(true);
    setValidateError(null);
    try {
      const res = await confirmedFetch("/api/validate-idea", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          idea: finalIdea,
          niche: analysis.niche,
          platform: ideaPlatform,
          targetAudience: "",
        }),
        overrideCost: IDEA_VALIDATOR_COST,
        overrideFeature: t("nicheAnalyzerPanel.idea_validator"),
      });
      if (!res) return;
      const data = (await res.json().catch(() => ({}))) as ValidateResponse;
      if (res.status === 402 || data.error === "out_of_credits") {
        setOutOfCredits(true);
        refreshProfile();
        return;
      }
      if (!res.ok || !data.verdict) {
        throw new Error(apiErrorMessage(data, t("nicheAnalyzerPanel.validationFailedFallback")));
      }
      setVerdict(data.verdict);
      refreshProfile();
    } catch (err) {
      setValidateError(plainErrorText(err, t("nicheAnalyzerPanel.validationFailedFallback")));
    } finally {
      setValidating(false);
    }
  }

  return (
    <div className={`${isLight ? "relative mt-10 overflow-hidden rounded-3xl border border-primary/25 bg-gradient-to-b from-[#F7ECD2] to-[#FCF7EA] p-6 md:p-10" : "relative mt-10 overflow-hidden rounded-3xl border border-primary/25 bg-gradient-to-b from-[#14100a] to-[#0d0a04] p-6 md:p-10"}`}>
      {/* inputs */}
      <p className="mb-3 text-[11px] font-bold uppercase tracking-widest text-white/50">
        {t("nicheAnalyzerPanel.nicheHeading")}
      </p>
      <input aria-label={useMyData ? t("nicheAnalyzerPanel.nicheOptionalPlaceholder") : t("nicheAnalyzerPanel.nichePlaceholder")}
        value={niche}
        onChange={(e) => setNiche(e.target.value)}
        maxLength={120}
        placeholder={useMyData ? t("nicheAnalyzerPanel.nicheOptionalPlaceholder") : t("nicheAnalyzerPanel.nichePlaceholder")}
        className={inputClass}
      />
      {/* Ground it in my real work — profile lane, media-kit niches, and
          catalog genres/titles feed the analysis (same 150 Bucs). */}
      <button
        onClick={() => setUseMyData((v) => !v)}
        aria-pressed={useMyData}
        className={`mt-3 flex w-full items-center gap-2.5 rounded-xl border px-4 py-3 text-left transition ${
          useMyData ? "border-primary/60 bg-primary/[0.08]" : "border-white/10 bg-white/[0.02] hover:border-primary/30"
        }`}
      >
        <span
          className={`flex h-5 w-5 shrink-0 items-center justify-center rounded-md border transition ${
            useMyData ? "border-primary bg-primary text-black" : "border-white/25 text-transparent"
          }`}
        >
          <CheckCircle2 className="h-3.5 w-3.5" aria-hidden="true" />
        </span>
        <span>
          <span className="block text-sm font-bold text-white">{t("nicheAnalyzerPanel.realNicheTitle")}</span>
          <span className="block text-[11px] text-white/50">
            {t("nicheAnalyzerPanel.realNicheDesc")}
          </span>
        </span>
      </button>
      <div className="mt-6 grid grid-cols-1 gap-4 sm:grid-cols-2">
        <div>
          <p className="mb-2 text-[11px] font-bold uppercase tracking-widest text-white/50">
            {t("nicheAnalyzerPanel.targetPlatformLabel")}
          </p>
          <select aria-label={t("nicheAnalyzerPanel.targetPlatformLabel")}
            value={platform}
            onChange={(e) => setPlatform(e.target.value as Platform)}
            className={`${inputClass} appearance-none`}
          >
            {PLATFORM_OPTS.map((o) => (
              <option key={o.id} value={o.id} className="bg-black">{t(o.labelKey)}</option>
            ))}
          </select>
        </div>
        <div>
          <p className="mb-2 text-[11px] font-bold uppercase tracking-widest text-white/50">
            {t("nicheAnalyzerPanel.experienceLevelLabel")}
          </p>
          <select aria-label={t("nicheAnalyzerPanel.experienceLevelLabel")}
            value={experience}
            onChange={(e) => setExperience(e.target.value as ExperienceLevel)}
            className={`${inputClass} appearance-none`}
          >
            {EXPERIENCE_OPTS.map((o) => (
              <option key={o.id} value={o.id} className="bg-black">{t(o.labelKey)}</option>
            ))}
          </select>
        </div>
      </div>

      <div className="mt-8 text-center">
        {user ? (
          <button
            onClick={analyze}
            disabled={loading}
            className="inline-flex items-center gap-2 rounded-2xl bg-gradient-to-br from-[#f5d67b] via-primary to-[#8a6d1f] px-8 py-4 text-lg font-black text-black shadow-[0_4px_28px_rgba(212,175,55,0.4)] transition hover:scale-[1.03] active:scale-95 disabled:opacity-50"
          >
            {loading ? (
              <Loader2 className="h-6 w-6 animate-spin" aria-hidden="true" />
            ) : (
              <Crosshair className="h-6 w-6" aria-hidden="true" />
            )}
            {loading ? t("nicheAnalyzerPanel.analyzingLabel") : t("nicheAnalyzerPanel.analyzeBtn")}
          </button>
        ) : (
          <Link
            href="/login"
            className="inline-flex items-center gap-2 rounded-2xl border border-primary/50 bg-primary/10 px-8 py-4 text-lg font-bold text-primary transition hover:bg-primary hover:text-black"
          >
            <Crosshair className="h-6 w-6" aria-hidden="true" />
            {t("nicheAnalyzerPanel.signInToAnalyze")}
            <ArrowRight className="h-5 w-5" aria-hidden="true" />
          </Link>
        )}
        <p className="mt-2.5 text-xs text-white/50">{t("nicheAnalyzerPanel.priceNote")}</p>
        {outOfCredits && <div className="mx-auto mt-4 max-w-md"><OutOfCredits /></div>}
        {error && !outOfCredits && (
          <p role="alert" className="mx-auto mt-4 max-w-md rounded-xl border border-red-500/30 bg-red-500/10 px-4 py-3 text-sm text-red-300">
            {error}
          </p>
        )}
      </div>

      {/* results */}
      {analysis && (
        <div id="niche-results" className="mt-10">
          <p className="text-center text-xl font-black text-white">
            {analysis.niche}
          </p>
          <p className="mx-auto mt-2 max-w-2xl text-center text-[15px] leading-relaxed text-white/70">
            {analysis.summary}
          </p>
          {groundedIn && (
            <p className="mx-auto mt-3 w-fit max-w-2xl rounded-full border border-primary/30 bg-primary/[0.08] px-4 py-1.5 text-center text-xs font-semibold text-primary">
              {t("nicheAnalyzerPanel.builtFromLead")} {groundedIn.songs === 1 ? t("nicheAnalyzerPanel.songCountOne", { count: groundedIn.songs }) : t("nicheAnalyzerPanel.songCountOther", { count: groundedIn.songs })} · {groundedIn.releases === 1 ? t("nicheAnalyzerPanel.releaseCountOne", { count: groundedIn.releases }) : t("nicheAnalyzerPanel.releaseCountOther", { count: groundedIn.releases })}{groundedIn.topGenres.length > 0 ? (groundedIn.topGenres.length > 1 ? t("nicheAnalyzerPanel.topGenreOther", { genres: groundedIn.topGenres.join(", ") }) : t("nicheAnalyzerPanel.topGenreOne", { genres: groundedIn.topGenres.join(", ") })) : ""}
            </p>
          )}

          {/* audience + competition */}
          <div className="mt-8 grid gap-3 md:grid-cols-2">
            <div className="rounded-2xl border border-white/10 bg-white/[0.03] p-5">
              <p className={`${sectionTitle} !mb-2`}>
                <Users className="h-3.5 w-3.5" aria-hidden="true" /> {t("nicheAnalyzerPanel.audienceProfileTitle")}
              </p>
              <p className="text-[15px] leading-relaxed text-white/85">{analysis.audienceProfile.demographics}</p>
              <div className="mt-3 flex flex-wrap gap-2">
                {analysis.audienceProfile.interests.map((interest, i) => (
                  <span
                    key={i}
                    className="rounded-full border border-primary/30 bg-primary/[0.08] px-3 py-1 text-xs font-semibold text-primary"
                  >
                    {interest}
                  </span>
                ))}
              </div>
            </div>
            <div className="rounded-2xl border border-white/10 bg-white/[0.03] p-5">
              <p className={`${sectionTitle} !mb-2`}>
                <Trophy className="h-3.5 w-3.5" aria-hidden="true" /> {t("nicheAnalyzerPanel.competitionTitle")}
              </p>
              <div className="mt-4 flex items-center gap-3">
                <div className="h-2.5 flex-1 overflow-hidden rounded-full bg-white/10">
                  <div
                    className={`h-full rounded-full bg-gradient-to-r ${competitionBar(analysis.competitionLevel.score)}`}
                    style={{ width: `${analysis.competitionLevel.score}%` }}
                  />
                </div>
                <p className={`font-display text-2xl font-black ${competitionColor(analysis.competitionLevel.score)}`}>
                  {analysis.competitionLevel.score}
                </p>
              </div>
              <p className="mt-2 text-sm font-bold text-white/70">
                {analysis.competitionLevel.label}
                <span className="ml-2 font-normal text-white/50">{t("nicheAnalyzerPanel.lowerRoomNote")}</span>
              </p>
            </div>
          </div>

          {/* content gaps */}
          <p className={`${sectionTitle} mt-8`}>
            <Flame className="h-3.5 w-3.5" aria-hidden="true" /> {t("nicheAnalyzerPanel.contentGapsTitle")}
          </p>
          <div className="grid gap-3">
            {analysis.contentGaps.map((gap, i) => (
              <div key={`gap-${i}`} className="rounded-2xl border border-white/10 bg-white/[0.03] p-5">
                <p className="text-[15px] font-black text-white">{gap.angle}</p>
                <p className="mt-1.5 text-sm leading-relaxed text-white/55">
                  <span className="font-semibold text-white/70">{t("nicheAnalyzerPanel.whyUnderservedLabel")}</span>
                  {gap.whyUnderserved}
                </p>
                <p className="mt-1.5 text-sm leading-relaxed text-white/55">
                  <span className="font-semibold text-primary/90">{t("nicheAnalyzerPanel.yourOpeningLabel")}</span>
                  {gap.opportunity}
                </p>
              </div>
            ))}
          </div>

          {/* monetization paths */}
          <p className={`${sectionTitle} mt-8`}>
            <Sparkles className="h-3.5 w-3.5" aria-hidden="true" /> {t("nicheAnalyzerPanel.monetizationTitle")}
          </p>
          <div className="grid gap-3">
            {analysis.monetizationPaths.map((path, i) => (
              <div key={`path-${i}`} className="flex items-start gap-3.5 rounded-2xl border border-primary/25 bg-primary/[0.06] p-4">
                <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-full bg-primary/15 text-sm font-black text-primary">
                  {i + 1}
                </span>
                <div className="flex-1">
                  <div className="flex items-center justify-between gap-3">
                    <p className="text-[15px] font-black text-white">{path.path}</p>
                    <span className={`font-display text-lg font-black ${competitionColor(100 - path.fitScore)}`}>
                      {path.fitScore}
                    </span>
                  </div>
                  <p className="mt-1 text-sm leading-relaxed text-white/55">{path.why}</p>
                  <p className="mt-1.5 text-sm leading-relaxed text-white/70">
                    <span className="font-semibold text-primary/90">{t("nicheAnalyzerPanel.firstStepLabel")}</span>
                    {path.firstStep}
                  </p>
                </div>
              </div>
            ))}
          </div>

          {/* content pillars */}
          <p className={`${sectionTitle} mt-8`}>
            <Layers className="h-3.5 w-3.5" aria-hidden="true" /> {t("nicheAnalyzerPanel.pillarsTitle")}
          </p>
          <div className="grid gap-3 md:grid-cols-2">
            {analysis.contentPillars.map((pillar, i) => (
              <div key={`pillar-${i}`} className="rounded-2xl border border-white/10 bg-white/[0.03] p-5">
                <p className="text-[15px] font-black text-white">
                  <span className="mr-2 text-primary">{i + 1}.</span>
                  {pillar.name}
                </p>
                <p className="mt-1.5 text-sm leading-relaxed text-white/55">{pillar.description}</p>
                {pillar.exampleIdeas.length > 0 && (
                  <ul className="mt-2 space-y-1">
                    {pillar.exampleIdeas.map((ideaItem, j) => (
                      <li key={j} className="flex items-start gap-1.5 text-[13px] text-white/65">
                        <Lightbulb className="mt-0.5 h-3 w-3 shrink-0 text-primary/70" aria-hidden="true" />
                        {ideaItem}
                      </li>
                    ))}
                  </ul>
                )}
              </div>
            ))}
          </div>

          {/* 30-day roadmap */}
          <p className={`${sectionTitle} mt-8`}>
            <CalendarRange className="h-3.5 w-3.5" aria-hidden="true" /> {t("nicheAnalyzerPanel.roadmapTitle")}
          </p>
          <div className="grid gap-3 md:grid-cols-2">
            {analysis.roadmap30Day.map((week) => (
              <div key={`week-${week.week}`} className="rounded-2xl border border-white/10 bg-white/[0.03] p-5">
                <p className="text-[11px] font-bold uppercase tracking-widest text-white/50">
                  {t("nicheAnalyzerPanel.weekLabel", { week: week.week })}
                </p>
                <p className="mt-1 text-[15px] font-black text-white">{week.focus}</p>
                <ul className="mt-2 space-y-1.5">
                  {week.angles.map((angle, j) => (
                    <li key={j} className="flex items-start gap-1.5 text-sm text-white/65">
                      <CheckCircle2 className="mt-0.5 h-3.5 w-3.5 shrink-0 text-primary/70" aria-hidden="true" />
                      {angle}
                    </li>
                  ))}
                </ul>
              </div>
            ))}
          </div>

          <div className="mt-5 text-center">
            <button
              onClick={saveRoadmap}
              disabled={savingRoadmap}
              className="inline-flex items-center gap-2 rounded-2xl border border-primary/40 bg-primary/10 px-6 py-3 text-sm font-black text-primary transition hover:bg-primary hover:text-black disabled:opacity-50"
            >
              {savingRoadmap ? (
                <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />
              ) : (
                <CheckCircle2 className="h-4 w-4" aria-hidden="true" />
              )}
              {t("nicheAnalyzerPanel.saveRoadmapBtn")}
            </button>
            {roadmapMsg && <p className="mt-2.5 text-xs font-semibold text-white/60">{roadmapMsg}</p>}
          </div>

          {/* handoffs — coach workflow only, no new pages */}
          <p className={`${sectionTitle} mt-10`}>
            <ArrowRight className="h-3.5 w-3.5" aria-hidden="true" /> {t("nicheAnalyzerPanel.nextMovesTitle")}
          </p>
          <div className="grid gap-3 md:grid-cols-2">
            {/* idea validator handoff */}
            <div className="rounded-2xl border border-primary/25 bg-primary/[0.06] p-5">
              <p className="flex items-center gap-1.5 text-[15px] font-black text-white">
                <Lightbulb className="h-4 w-4 text-primary" aria-hidden="true" />
                {t("nicheAnalyzerPanel.validateHeading")}
              </p>
              <p className="mt-1 text-xs text-white/50">
                {t("nicheAnalyzerPanel.validateSub", { niche: analysis.niche })}
              </p>
              <input aria-label={t("nicheAnalyzerPanel.ideaAria")}
                value={idea}
                onChange={(e) => setIdea(e.target.value)}
                maxLength={500}
                placeholder={t("nicheAnalyzerPanel.ideaAria")}
                className={`${inputClass} mt-3`}
              />
              <div className="mt-3 flex items-center gap-2">
                <select
                  value={ideaPlatform}
                  onChange={(e) => setIdeaPlatform(e.target.value as typeof ideaPlatform)}
                  className="rounded-xl border border-white/10 bg-black/60 px-3 py-2.5 text-sm text-white outline-none focus:border-primary/60"
                  aria-label={t("nicheAnalyzerPanel.ideaPlatformAria")}
                >
                  <option value="tiktok" className="bg-black">{t("nicheAnalyzerPanel.platformTiktok")}</option>
                  <option value="instagram" className="bg-black">{t("nicheAnalyzerPanel.platformInstagram")}</option>
                  <option value="youtube" className="bg-black">{t("nicheAnalyzerPanel.platformYoutube")}</option>
                  <option value="x" className="bg-black">{t("nicheAnalyzerPanel.platformX")}</option>
                </select>
                <button
                  onClick={validateIdea}
                  disabled={validating}
                  className="inline-flex flex-1 items-center justify-center gap-1.5 rounded-xl bg-primary px-4 py-2.5 text-sm font-black text-black transition hover:brightness-110 disabled:opacity-50"
                >
                  {validating ? (
                    <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />
                  ) : (
                    <CheckCircle2 className="h-4 w-4" aria-hidden="true" />
                  )}
                  {validating ? t("nicheAnalyzerPanel.validatingLabel") : t("nicheAnalyzerPanel.validateBtn")}
                </button>
              </div>
              {validateError && (
                <p className="mt-3 rounded-xl border border-red-500/30 bg-red-500/10 px-4 py-2.5 text-sm text-red-300">
                  {validateError}
                </p>
              )}
              {verdict && (
                <div className="mt-3 rounded-xl border border-white/10 bg-black/40 p-4">
                  <div className="flex items-center justify-between gap-3">
                    <span className={`rounded-full border px-3 py-1 text-[11px] font-black uppercase tracking-widest ${verdictBadge(verdict.verdict)}`}>
                      {verdict.verdict}
                    </span>
                    <span className="font-display text-xl font-black text-white">{verdict.overallScore}</span>
                  </div>
                  <p className="mt-2 text-sm leading-relaxed text-white/70">{verdict.summary}</p>
                </div>
              )}
            </div>

            {/* content calendar handoff */}
            <div className="flex flex-col rounded-2xl border border-primary/25 bg-primary/[0.06] p-5">
              <p className="flex items-center gap-1.5 text-[15px] font-black text-white">
                <CalendarDays className="h-4 w-4 text-primary" aria-hidden="true" />
                {t("nicheAnalyzerPanel.calendarHeading")}
              </p>
              <p className="mt-2 text-sm leading-relaxed text-white/55">
                {t("nicheAnalyzerPanel.calendarDesc")}
              </p>
              <div className="mt-auto pt-4">
                <Link
                  href={`/scheduler?tab=calendar&niche=${encodeURIComponent(analysis.niche)}`}
                  className="inline-flex items-center gap-1.5 rounded-xl bg-primary px-5 py-3 text-sm font-black text-black transition hover:brightness-110"
                >
                  {t("nicheAnalyzerPanel.buildCalendarBtn")}
                  <ArrowRight className="h-4 w-4" aria-hidden="true" />
                </Link>
              </div>
            </div>
          </div>

          <p className="mt-4 flex items-start justify-center gap-1.5 text-center text-xs italic text-white/50">
            <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0" aria-hidden="true" />
            {t("nicheAnalyzerPanel.disclaimer")}
          </p>
        </div>
      )}
    </div>
  );
}
