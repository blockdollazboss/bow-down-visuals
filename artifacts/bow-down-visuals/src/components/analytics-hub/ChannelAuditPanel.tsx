import { apiErrorMessage, plainErrorText } from "../../lib/api-error";
import { useIsLightTheme } from "@/hooks/use-is-light-theme";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { Link } from "wouter";
import {
  ClipboardCheck, Loader2, Sparkles, ArrowRight, Wrench, AlertTriangle,
  Trophy, Target, Megaphone, PenLine, Gauge,
} from "lucide-react";
import { useAuth } from "@/contexts/AuthContext";
import { OutOfCredits } from "@/components/OutOfCredits";
import { useConfirmedApi } from "@/hooks/use-confirmed-api";
import { getCreditCost } from "@/lib/credit-costs";

/* ─── Channel Audit (tab panel inside /analytics-hub) ───────────────────────
   AI channel audit: creator shares niche, handle, bio, cadence + recent
   posts → GPT-6 Sol grades 6 dimensions A–F with specific fixes, an overall
   grade, and a top-3 priority list. Quick actions link into the Hook Studio.
   POST /api/channel-audit at 3 credits, charge-before-generate with
   auto-refund on failure. Honest framing: best-practices scoring, never a
   growth guarantee. */

/* Price single-sourced from the FE credit registry (src/lib/credit-costs.ts):
   the literal is only the fallback for a missing registry row, and the
   x100-off-registry bug family dies here — pinned by
   price-registry-single-source.test.ts (Stack 400 A-07). */
const CREDIT_COST = getCreditCost("/api/channel-audit")?.cost ?? 300;

const PLATFORMS = [
  { key: "tiktok", labelKey: "audit.platformTikTok" },
  { key: "instagram", labelKey: "audit.platformInstagram" },
  { key: "youtube", labelKey: "audit.platformYouTube" },
  { key: "multi", labelKey: "audit.platformMultiple" },
] as const;
type PlatformKey = (typeof PLATFORMS)[number]["key"];

interface AuditDimension {
  key: string;
  label: string;
  grade: "A" | "B" | "C" | "D" | "F";
  score: number;
  finding: string;
  fix: string;
  gradeColor: string;
}

interface QuickAction {
  label: string;
  href: string;
  hint: string;
}

interface AuditResponse {
  overallGrade?: "A" | "B" | "C" | "D" | "F";
  overallScore?: number;
  verdict?: string;
  disclaimer?: string;
  dimensions?: AuditDimension[];
  topPriorities?: string[];
  quickActions?: QuickAction[];
  creditsUsed?: number;
  creditsRemaining?: number;
  error?: string;
  message?: string;
}

function overallGradeColor(grade: string): string {
  switch (grade) {
    case "A":
      return "text-emerald-400";
    case "B":
      return "text-lime-300";
    case "C":
      return "text-amber-400";
    case "D":
      return "text-orange-400";
    default:
      return "text-red-400";
  }
}

function overallGradeRing(grade: string): string {
  switch (grade) {
    case "A":
      return "border-emerald-400/40 bg-emerald-400/10";
    case "B":
      return "border-lime-300/40 bg-lime-300/10";
    case "C":
      return "border-amber-400/40 bg-amber-400/10";
    case "D":
      return "border-orange-400/40 bg-orange-400/10";
    default:
      return "border-red-400/40 bg-red-400/10";
  }
}

function scoreBar(score: number): string {
  if (score >= 75) return "from-emerald-500 to-emerald-300";
  if (score >= 50) return "from-amber-500 to-amber-300";
  return "from-red-500 to-red-300";
}

const inputClass =
  "w-full rounded-xl border border-white/10 bg-black/60 px-4 py-3 text-sm text-white placeholder:text-white/50 outline-none transition focus:border-primary/60 focus:ring-1 focus:ring-primary/40";

const labelClass =
  "mb-3 text-[11px] font-bold uppercase tracking-widest text-white/50";

export default function ChannelAuditPanel() {
  const isLight = useIsLightTheme();
  const { t } = useTranslation();
  const { user, getAccessToken, refreshProfile } = useAuth();
  const { confirmedFetch } = useConfirmedApi();

  const [niche, setNiche] = useState("");
  const [handle, setHandle] = useState("");
  const [platform, setPlatform] = useState<PlatformKey>("multi");
  const [bio, setBio] = useState("");
  const [postsPerWeek, setPostsPerWeek] = useState("");
  const [recentPosts, setRecentPosts] = useState("");

  const [result, setResult] = useState<AuditResponse | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [outOfCredits, setOutOfCredits] = useState(false);

  const canSubmit = niche.trim().length >= 2 && !loading;

  async function runAudit() {
    if (!canSubmit || !user) return;
    setLoading(true);
    setError(null);
    setOutOfCredits(false);
    setResult(null);
    try {
      const token = await getAccessToken();
      const posts = recentPosts
        .split("\n")
        .map((p) => p.trim())
        .filter((p) => p.length > 0)
        .slice(0, 10);
      const res = await confirmedFetch("/api/channel-audit", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          ...(token ? { Authorization: `Bearer ${token}` } : {}),
        },
        overrideCost: CREDIT_COST, // matches backend CHANNEL_AUDIT_CREDITS (300)
        overrideFeature: t("audit.featureName"),
        body: JSON.stringify({
          niche: niche.trim(),
          handle: handle.trim(),
          platform,
          bio: bio.trim(),
          postsPerWeek: postsPerWeek.trim(),
          recentPosts: posts,
        }),
      });
      if (!res) return; // user cancelled the credit confirmation (finally resets state)
      const data = (await res.json()) as AuditResponse;
      if (res.status === 402 || data.error === "out_of_credits") {
        setOutOfCredits(true);
        refreshProfile();
        return;
      }
      if (!res.ok || data.error) {
        throw new Error(apiErrorMessage(data, t("audit.errorAuditFailed")));
      }
      setResult(data);
      refreshProfile();
      requestAnimationFrame(() => {
        document.getElementById("audit-results")?.scrollIntoView({ behavior: "smooth", block: "start" });
      });
    } catch (err) {
      setError(plainErrorText(err, t("audit.errorAuditFailed")));
    } finally {
      setLoading(false);
    }
  }

  return (
    <div>
      <div>
        {/* ── Section heading ── */}
        <div className="text-center">
          <span className="inline-flex items-center gap-2 rounded-full border border-primary/30 bg-primary/10 px-4 py-1.5 text-[11px] font-bold uppercase tracking-widest text-primary">
            <ClipboardCheck className="h-3.5 w-3.5" aria-hidden="true" />
            {t("audit.badge")}
          </span>
          <h2 className="mt-4 text-2xl font-black tracking-tight md:text-3xl">
            {t("audit.heroTitle")} <span className="text-primary">{t("audit.heroTitleAccent")}</span>
          </h2>
          <p className="mx-auto mt-2 max-w-2xl text-sm text-white/55">
            {t("audit.heroSubtitle")}
          </p>
        </div>

        {/* ── Input form ── */}
        <div className={`${isLight ? "mt-10 overflow-hidden rounded-3xl border border-primary/25 bg-gradient-to-b from-[#F7ECD2] to-[#FCF7EA] p-6 md:p-10" : "mt-10 overflow-hidden rounded-3xl border border-primary/25 bg-gradient-to-b from-[#14100a] to-[#0d0a04] p-6 md:p-10"}`}>
          <div className="grid grid-cols-1 gap-5 sm:grid-cols-2">
            <div>
              <p className={labelClass}>{t("audit.nicheLabel")}</p>
              <input aria-label={t("audit.nichePlaceholder")}
                value={niche}
                onChange={(e) => setNiche(e.target.value)}
                placeholder={t("audit.nichePlaceholder")}
                className={inputClass}
              />
            </div>
            <div>
              <p className={labelClass}>{t("audit.handleLabel")} <span className="normal-case font-normal text-white/50">{t("audit.optional")}</span></p>
              <input aria-label={t("audit.handlePlaceholder")}
                value={handle}
                onChange={(e) => setHandle(e.target.value)}
                placeholder={t("audit.handlePlaceholder")}
                className={inputClass}
              />
            </div>
          </div>

          <div className="mt-5">
            <p className={labelClass}>{t("audit.platformLabel")}</p>
            <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
              {PLATFORMS.map((p) => (
                <button
                  key={p.key}
                  onClick={() => setPlatform(p.key)}
                  className={`rounded-lg px-3 py-2.5 text-sm font-semibold transition ${
                    platform === p.key
                      ? "bg-primary text-black"
                      : "border border-white/10 bg-white/[0.04] text-white/60 hover:border-primary/40 hover:text-white"
                  }`}
                >
                  {t(p.labelKey)}
                </button>
              ))}
            </div>
          </div>

          <div className="mt-5">
            <p className={labelClass}>{t("audit.bioLabel")} <span className="normal-case font-normal text-white/50">{t("audit.bioOptional")}</span></p>
            <textarea aria-label={t("audit.bioPlaceholder")}
              value={bio}
              onChange={(e) => setBio(e.target.value)}
              placeholder={t("audit.bioPlaceholder")}
              rows={2}
              className={inputClass}
            />
          </div>

          <div className="mt-5">
            <p className={labelClass}>{t("audit.cadenceLabel")} <span className="normal-case font-normal text-white/50">{t("audit.optional")}</span></p>
            <input aria-label={t("audit.cadencePlaceholder")}
              value={postsPerWeek}
              onChange={(e) => setPostsPerWeek(e.target.value)}
              placeholder={t("audit.cadencePlaceholder")}
              className={inputClass}
            />
          </div>

          <div className="mt-5">
            <p className={labelClass}>
              {t("audit.recentPostsLabel")} <span className="normal-case font-normal text-white/50">{t("audit.recentPostsOptional")}</span>
            </p>
            <textarea aria-label={t("audit.recentPostsPlaceholder")}
              value={recentPosts}
              onChange={(e) => setRecentPosts(e.target.value)}
              placeholder={t("audit.recentPostsPlaceholder")}
              rows={4}
              className={inputClass}
            />
          </div>

          {!user && (
            <p className="mt-6 rounded-xl border border-amber-400/30 bg-amber-400/10 px-4 py-3 text-sm text-amber-200">
              <AlertTriangle className="mr-1.5 inline h-4 w-4" aria-hidden="true" />
              <Link href="/login" className="font-semibold underline">{t("audit.signInLink")}</Link>{" "}{t("audit.signInPrompt", { cost: CREDIT_COST })}
            </p>
          )}

          <button
            onClick={runAudit}
            disabled={!canSubmit || !user}
            className="mt-8 flex w-full items-center justify-center gap-2 rounded-xl bg-primary px-6 py-4 font-bold text-black transition hover:brightness-110 disabled:cursor-not-allowed disabled:opacity-50"
          >
            {loading ? (
              <><Loader2 className="h-5 w-5 animate-spin" /> {t("audit.auditingButton")}</>
            ) : (
              <><Sparkles className="h-5 w-5" /> {t("audit.runAuditButton", { cost: CREDIT_COST })}</>
            )}
          </button>

          {error && (
            <p role="alert" className="mt-4 rounded-xl border border-red-400/30 bg-red-400/10 px-4 py-3 text-sm text-red-200">
              {error}
            </p>
          )}
          {outOfCredits && (
            <div className="mt-4">
              <OutOfCredits />
            </div>
          )}
        </div>

        {/* ── Results ── */}
        {result && (
          <div id="audit-results" className="mt-10 space-y-8">
            {/* Overall grade */}
            <div className={`overflow-hidden rounded-3xl border p-6 md:p-10 ${overallGradeRing(result.overallGrade ?? "C")}`}>
              <div className="flex flex-col items-center gap-6 md:flex-row md:gap-10">
                <div className="flex h-32 w-32 shrink-0 items-center justify-center rounded-full border-4 border-current bg-black/50">
                  <span className={`text-6xl font-black ${overallGradeColor(result.overallGrade ?? "C")}`}>
                    {result.overallGrade}
                  </span>
                </div>
                <div className="text-center md:text-left">
                  <p className="text-[11px] font-bold uppercase tracking-widest text-white/50">
                    {t("audit.overallGrade", { score: result.overallScore })}
                  </p>
                  <p className="mt-2 text-lg font-semibold leading-relaxed text-white/90">
                    “{result.verdict}”
                  </p>
                  <p className="mt-3 text-xs italic text-white/50">{result.disclaimer}</p>
                </div>
              </div>
            </div>

            {/* Dimension scorecards */}
            <div>
              <h2 className="flex items-center gap-2 text-xl font-bold">
                <Gauge className="h-5 w-5 text-primary" aria-hidden="true" />
                {t("audit.reportCardTitle")}
              </h2>
              <div className="mt-4 grid grid-cols-1 gap-4 md:grid-cols-2">
                {result.dimensions?.map((d) => (
                  <div
                    key={d.key}
                    className={`rounded-2xl border p-5 transition hover:border-primary/40 ${isLight ? "border-[#C9A84C]/40 bg-gradient-to-b from-[#FCF7EA] to-[#F4E7C3]" : "border-primary/25 bg-gradient-to-b from-[#14100a] to-[#0d0a04]"}`}
                  >
                    <div className="flex items-center justify-between">
                      <p className="text-sm font-bold uppercase tracking-wider text-white/70">{d.label}</p>
                      <span className={`text-3xl font-black ${d.gradeColor}`}>{d.grade}</span>
                    </div>
                    <div className="mt-3 h-2 overflow-hidden rounded-full bg-white/10">
                      <div
                        className={`h-full rounded-full bg-gradient-to-r ${scoreBar(d.score)} transition-all`}
                        style={{ width: `${d.score}%` }}
                      />
                    </div>
                    <p className="mt-3 text-sm text-white/70">{d.finding}</p>
                    <p className="mt-2 flex items-start gap-1.5 text-sm text-white/90">
                      <Wrench className="mt-0.5 h-4 w-4 shrink-0 text-primary" aria-hidden="true" />
                      <span><span className="font-semibold text-primary">{t("audit.fixLabel")}</span>{d.fix}</span>
                    </p>
                  </div>
                ))}
              </div>
            </div>

            {/* Top priorities */}
            <div className={`${isLight ? "rounded-3xl border border-primary/25 bg-gradient-to-b from-[#F7ECD2] to-[#FCF7EA] p-6 md:p-10" : "rounded-3xl border border-primary/25 bg-gradient-to-b from-[#14100a] to-[#0d0a04] p-6 md:p-10"}`}>
              <h2 className="flex items-center gap-2 text-xl font-bold">
                <Target className="h-5 w-5 text-primary" aria-hidden="true" />
                {t("audit.topPrioritiesTitle")}
              </h2>
              <div className="mt-5 space-y-4">
                {result.topPriorities?.map((p, i) => (
                  <div
                    key={`priority-${i}`}
                    className={`flex items-start gap-4 rounded-2xl border p-4 ${isLight ? "border-[#C9A84C]/40 bg-gradient-to-b from-[#FCF7EA] to-[#F4E7C3]" : "border-primary/25 bg-gradient-to-b from-[#14100a] to-[#0d0a04]"}`}
                  >
                    <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-full bg-primary/15 text-base font-black text-primary">
                      {i + 1}
                    </span>
                    <p className="pt-1.5 text-[15px] leading-relaxed text-white/90">{p}</p>
                  </div>
                ))}
              </div>
            </div>

            {/* Quick actions */}
            <div className={`rounded-3xl border p-6 md:p-8 ${isLight ? "border-[#C9A84C]/40 bg-gradient-to-b from-[#FCF7EA] to-[#F4E7C3]" : "border-primary/25 bg-gradient-to-b from-[#14100a] to-[#0d0a04]"}`}>
              <h2 className="flex items-center gap-2 text-xl font-bold">
                <Trophy className="h-5 w-5 text-primary" aria-hidden="true" />
                {t("audit.fixItNowTitle")}
              </h2>
              <p className="mt-1 text-sm text-white/50">{t("audit.fixItNowSubtitle")}</p>
              <div className="mt-5 grid grid-cols-1 gap-3 sm:grid-cols-3">
                {result.quickActions?.map((a) => (
                  <Link
                    key={a.href}
                    href={a.href}
                    className={`group flex items-center justify-between gap-3 rounded-2xl border p-4 transition hover:border-primary/50 ${isLight ? "border-[#C9A84C]/40 bg-gradient-to-b from-[#FCF7EA] to-[#F4E7C3]" : "border-primary/25 bg-gradient-to-b from-[#14100a] to-[#0d0a04]"}`}
                  >
                    <div>
                      <p className="font-bold text-white group-hover:text-primary">{a.label}</p>
                      <p className="mt-0.5 text-xs text-white/50">{a.hint}</p>
                    </div>
                    <ArrowRight className="h-5 w-5 shrink-0 text-white/50 transition group-hover:translate-x-1 group-hover:text-primary" aria-hidden="true" />
                  </Link>
                ))}
              </div>
              <p className="mt-5 flex items-center justify-center gap-2 text-xs text-white/50">
                <Megaphone className="h-3.5 w-3.5" aria-hidden="true" />
                {t("audit.hookStudioNote")}
              </p>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
