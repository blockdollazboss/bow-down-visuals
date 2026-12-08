import { useEffect, useState } from "react";
import { Link } from "wouter";
import { useTranslation } from "react-i18next";
import { ArrowRight, Gauge, Lock, Sparkles } from "lucide-react";
import { useIsLightTheme } from "@/hooks/use-is-light-theme";
import { useAuth } from "@/contexts/AuthContext";
import {
  SeoPageShell,
  SeoHero,
  SeoCtaBanner,
  toolJsonLd,
} from "@/components/seo/seo-shell";

/* ─── /free-tools — the public lead-magnet surface (Final Stack 12) ──
   Signed-out visitors get 3 free instant hook/title checks a day
   (one shared pool, counted on the server — POST /api/free-tools/*),
   then an honest sign-up door. This is an acquisition door docked
   in the /tools family, not a standalone toy: the result view hands
   off into sign-up with the member analyzers as the destination,
   and the tools index links here. The checks never touch credits;
   member pricing (75 VB hook analysis, 100 VB title studio) is
   unchanged and lives behind sign-in as before. */

const TITLE = "freeTools.free_hook_title_check_score_your_video";
const DESCRIPTION =
  "freeTools.score_your_video_s_opening_hook_or_title";

interface FreeState {
  used: number;
  cap: number;
  remaining: number;
}

interface CheckResult {
  kind: "hook" | "title";
  axes: { label: string; value: number }[];
  overallScore: number;
  verdict: string;
  weaknesses: string[];
  tips: string[];
  fullNote: string;
}

const HOOK_PLATFORMS = ["tiktok", "instagram", "youtube", "x"] as const;
const TITLE_PLATFORMS = ["youtube", "tiktok", "instagram"] as const;

export default function FreeTools() {
  const { t } = useTranslation();
  const isLight = useIsLightTheme();
  const { user, getAccessToken } = useAuth();
  const [mode, setMode] = useState<"hook" | "title">("hook");
  const [text, setText] = useState("");
  const [platform, setPlatform] = useState<string>("tiktok");
  const [free, setFree] = useState<FreeState | null>(null);
  const [result, setResult] = useState<CheckResult | null>(null);
  const [capped, setCapped] = useState(false);
  /* Stack 3 (Dec 6 list item 2): a signed-in member at the cap gets
     the member door (the full analyzers), never the guest sign-up
     door. Set from the API's member-shaped 429 or from local auth. */
  const [memberCapped, setMemberCapped] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const tt = (key: string, fallback: string, opts?: Record<string, unknown>) =>
    t(`freeTools.${key}`, { defaultValue: fallback, ...(opts ?? {}) });

  useEffect(() => {
    let live = true;
    fetch("/api/free-tools/usage")
      .then((r) => (r.ok ? r.json() : null))
      .then((data) => {
        if (!live || !data?.free) return;
        setFree(data.free as FreeState);
        if ((data.free as FreeState).remaining <= 0) setCapped(true);
      })
      .catch(() => {
        /* The counter chip just stays hidden; a check attempt will
           surface the real state from the server. */
      });
    return () => {
      live = false;
    };
  }, []);

  const platforms = mode === "hook" ? HOOK_PLATFORMS : TITLE_PLATFORMS;

  function switchMode(next: "hook" | "title") {
    setMode(next);
    setResult(null);
    setError(null);
    setPlatform(next === "hook" ? "tiktok" : "youtube");
  }

  async function runCheck() {
    setBusy(true);
    setError(null);
    try {
      /* Signed-in members identify themselves so the API counts
         their own pool and answers the member cap shape. */
      const jwt = user ? await getAccessToken().catch(() => null) : null;
      const res = await fetch(`/api/free-tools/${mode}-check`, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          ...(jwt ? { Authorization: `Bearer ${jwt}` } : {}),
        },
        body: JSON.stringify(
          mode === "hook" ? { transcript: text, platform } : { title: text, platform },
        ),
      });
      const data = await res.json().catch(() => null);
      if (res.status === 429 && data?.error === "free_cap_reached") {
        if (data.free) setFree(data.free as FreeState);
        if (data.member || user) setMemberCapped(true);
        setCapped(true);
        setResult(null);
        return;
      }
      if (res.status === 400) {
        setError(tt("errorInvalid", "Give it a little more to work with — a full opening line or a complete title."));
        return;
      }
      if (!res.ok || !data?.analysis) {
        setError(tt("errorGeneric", "That check could not run. Try again in a moment."));
        return;
      }
      if (data.free) setFree(data.free as FreeState);
      const a = data.analysis as Record<string, unknown>;
      const num = (v: unknown) => (typeof v === "number" ? v : 0);
      const arr = (v: unknown) => (Array.isArray(v) ? v.filter((s) => typeof s === "string") : []);
      setResult({
        kind: mode,
        axes:
          mode === "hook"
            ? [
                { label: tt("curiosityGapLabel", "Curiosity gap"), value: num(a.curiosityGap) },
                { label: tt("patternInterruptLabel", "Pattern interrupt"), value: num(a.patternInterrupt) },
                { label: tt("clarityLabel", "Clarity"), value: num(a.clarity) },
              ]
            : [
                { label: tt("curiosityLabel", "Curiosity"), value: num(a.curiosity) },
                { label: tt("clarityLabel", "Clarity"), value: num(a.clarity) },
                { label: tt("specificityLabel", "Specificity"), value: num(a.specificity) },
              ],
        overallScore: num(a.overallScore),
        verdict: String(a.verdict ?? ""),
        weaknesses: arr(a.weaknesses),
        tips: arr(a.tips),
        fullNote:
          mode === "hook"
            ? tt("fullHookNote", "The members' full AI analysis also rewrites your hook and gives you two alternatives.")
            : tt("fullTitleNote", "The members' full title studio writes ten ranked title options for every video."),
      });
    } catch {
      setError(tt("errorGeneric", "That check could not run. Try again in a moment."));
    } finally {
      setBusy(false);
    }
  }

  const cardCls = isLight
    ? "border-[#C9A84C]/40 bg-gradient-to-b from-[#FCF7EA] to-[#F4E7C3]"
    : "border-primary/25 bg-gradient-to-b from-[#14100a] to-[#0d0a04]";
  const inputCls = isLight
    ? "border-[#C9A84C]/40 bg-white/80 text-zinc-900 placeholder:text-zinc-400"
    : "border-primary/25 bg-black/40 text-white placeholder:text-white/50";

  return (
    <SeoPageShell
      title={t(TITLE)}
      metaDescription={t(DESCRIPTION)}
      breadcrumb={[{ label: t("nav.home"), href: "/" }, { label: t("seoToolsIndex.ai_tools"), href: "/tools" }, { label: t("features.registry.free-tools.name") }]}
      canonicalPath="/free-tools"
      jsonLdBlocks={[toolJsonLd(t(TITLE), t(DESCRIPTION), "/free-tools", "MultimediaApplication")]}
    >
      <SeoHero
        kicker={tt("kicker", "Free tools")}
        h1Lead={tt("titleLead", "Free Hook & Title")}
        h1Gold={tt("titleGold", "Check")}
        intro={[tt("intro", "Paste the opening of your next video — or a title you are about to post — and get an instant score. No account, no credits: your first 3 checks every day are on us.")]}
        primaryCta={{ label: tt("signupButton", "Create a free account"), href: "/signup?next=/analytics-hub" }}
        secondaryCta={{ label: tt("loginButton", "Sign in"), href: "/login?next=/analytics-hub" }}
      />

      <section className={`mx-auto mb-14 max-w-3xl rounded-3xl border p-6 sm:p-8 ${cardCls}`}>
        <div className="mb-6 flex flex-wrap items-center justify-between gap-3">
          <div className="flex gap-2" role="tablist" aria-label={tt("kicker", "Free tools")}>
            {(["hook", "title"] as const).map((m) => (
              <button
                key={m}
                role="tab"
                aria-selected={mode === m}
                onClick={() => switchMode(m)}
                className={`rounded-full px-5 py-2 text-sm font-semibold transition ${
                  mode === m
                    ? "bg-[#e8c86a] text-black"
                    : isLight
                      ? "border border-[#C9A84C]/50 text-zinc-700"
                      : "border border-primary/30 text-white/70"
                }`}
              >
                {m === "hook" ? tt("hookTab", "Hook check") : tt("titleTab", "Title check")}
              </button>
            ))}
          </div>
          {free ? (
            <span
              data-testid="free-tools-remaining"
              className={`inline-flex items-center gap-1.5 text-sm font-medium ${isLight ? "text-zinc-600" : "text-white/55"}`}
            >
              <Gauge className="h-4 w-4 text-[#e8c86a]" />
              {free.remaining > 0
                ? tt("remainingLabel", "{{count}} of {{cap}} free checks left today", {
                    count: free.remaining,
                    cap: free.cap,
                  })
                : tt("noneLeftLabel", "Today's free checks are used up — they reset tomorrow.")}
            </span>
          ) : null}
        </div>

        {capped && (memberCapped || user) ? (
          <div data-testid="free-tools-member-door" className="text-center">
            <Sparkles className="mx-auto mb-3 h-8 w-8 text-[#e8c86a]" />
            <h2 className="mb-2 text-xl font-bold">{tt("memberCapTitle", "You're signed in — the full tools are yours")}</h2>
            <p className={`mx-auto mb-6 max-w-md text-sm ${isLight ? "text-zinc-600" : "text-white/55"}`}>
              {tt("memberCapBody", "Today's free checks are used up, but members don't need them: the full AI hook and title analysis — rewrites included — is in your member tools.")}
            </p>
            <div className="flex flex-wrap justify-center gap-3">
              <Link
                href="/analytics-hub"
                className="inline-flex items-center gap-2 rounded-full bg-[#e8c86a] px-6 py-3 font-semibold text-black transition hover:bg-[#f5d67f]"
              >
                {tt("memberToolsButton", "Open the member tools")} <ArrowRight className="h-4 w-4" />
              </Link>
            </div>
          </div>
        ) : capped ? (
          <div data-testid="free-tools-cap-door" className="text-center">
            <Lock className="mx-auto mb-3 h-8 w-8 text-[#e8c86a]" />
            <h2 className="mb-2 text-xl font-bold">{tt("capTitle", "That's today's free checks")}</h2>
            <p className={`mx-auto mb-6 max-w-md text-sm ${isLight ? "text-zinc-600" : "text-white/55"}`}>
              {tt("capBody", "Create a free account to keep going: members get the full AI hook and title analysis, rewrites included — and this free counter resets tomorrow either way.")}
            </p>
            <div className="flex flex-wrap justify-center gap-3">
              <Link
                href="/signup?next=/analytics-hub"
                className="inline-flex items-center gap-2 rounded-full bg-[#e8c86a] px-6 py-3 font-semibold text-black transition hover:bg-[#f5d67f]"
              >
                {tt("signupButton", "Create a free account")} <ArrowRight className="h-4 w-4" />
              </Link>
              <Link
                href="/login?next=/analytics-hub"
                className={`inline-flex items-center rounded-full border px-6 py-3 font-semibold ${isLight ? "border-[#C9A84C]/60 text-zinc-800" : "border-primary/40 text-white"}`}
              >
                {tt("loginButton", "Sign in")}
              </Link>
            </div>
          </div>
        ) : (
          <>
            <label className="mb-2 block text-sm font-semibold" htmlFor="free-tools-input">
              {mode === "hook"
                ? tt("hookLabel", "Your video's opening (the first ~30 seconds, as spoken)")
                : tt("titleLabel", "Your video title")}
            </label>
            {mode === "hook" ? (
              <textarea
                id="free-tools-input"
                data-testid="free-tools-input"
                value={text}
                onChange={(e) => setText(e.target.value)}
                rows={4}
                maxLength={3000}
                placeholder={tt("hookPlaceholder", "Type or paste what you say at the very start of the video…")}
                className={`mb-4 w-full rounded-xl border p-3 text-sm ${inputCls}`}
              />
            ) : (
              <input
                id="free-tools-input"
                data-testid="free-tools-input"
                value={text}
                onChange={(e) => setText(e.target.value)}
                maxLength={200}
                placeholder={tt("titlePlaceholder", "Type the title you are about to post…")}
                className={`mb-4 w-full rounded-xl border p-3 text-sm ${inputCls}`}
              />
            )}
            <div className="mb-5 flex flex-wrap items-center gap-3">
              <label className="text-sm font-semibold" htmlFor="free-tools-platform">
                {tt("platformLabel", "Platform")}
              </label>
              <select
                id="free-tools-platform"
                value={platform}
                onChange={(e) => setPlatform(e.target.value)}
                className={`rounded-lg border px-3 py-2 text-sm capitalize ${inputCls}`}
              >
                {platforms.map((p) => (
                  <option key={p} value={p}>
                    {p === "x" ? "X" : p.charAt(0).toUpperCase() + p.slice(1)}
                  </option>
                ))}
              </select>
              <button
                data-testid="free-tools-run"
                onClick={runCheck}
                disabled={busy || text.trim().length === 0}
                className="ml-auto inline-flex items-center gap-2 rounded-full bg-[#e8c86a] px-6 py-2.5 font-semibold text-black transition hover:bg-[#f5d67f] disabled:opacity-50"
              >
                <Sparkles className="h-4 w-4" />
                {busy ? tt("analyzingButton", "Checking…") : tt("analyzeButton", "Check it free")}
              </button>
            </div>
            {error ? (
              <p role="alert" className="mb-4 text-sm text-red-500">
                {error}
              </p>
            ) : null}
            <p className={`text-xs ${isLight ? "text-zinc-500" : "text-white/50"}`}>
              {tt("freeNote", "Instant checks are free at this daily limit — they never touch credits.")}
            </p>
          </>
        )}

        {result ? (
          <div data-testid="free-tools-result" className="mt-8 border-t border-[#e8c86a]/20 pt-6">
            <div className="mb-4 flex items-baseline justify-between gap-3">
              <h2 className="text-lg font-bold">{tt("resultTitle", "Your instant score")}</h2>
              <span className="text-2xl font-black text-[#e8c86a]">
                {result.overallScore}/10{" "}
                <span className={`text-sm font-semibold ${isLight ? "text-zinc-500" : "text-white/50"}`}>
                  {tt("overallLabel", "Overall")}
                </span>
              </span>
            </div>
            <p className={`mb-5 text-sm ${isLight ? "text-zinc-600" : "text-white/60"}`}>{result.verdict}</p>
            <div className="mb-6 space-y-3">
              {result.axes.map((axis) => (
                <div key={axis.label} className="flex items-center gap-3">
                  <span className="w-36 shrink-0 text-sm font-medium">{axis.label}</span>
                  <div className={`h-2.5 flex-1 overflow-hidden rounded-full ${isLight ? "bg-[#C9A84C]/20" : "bg-white/10"}`}>
                    <div className="h-full rounded-full bg-[#e8c86a]" style={{ width: `${axis.value * 10}%` }} />
                  </div>
                  <span className="w-8 text-right text-sm font-bold">{axis.value}</span>
                </div>
              ))}
            </div>
            {result.weaknesses.length > 0 ? (
              <div className="mb-5">
                <h3 className="mb-2 text-sm font-bold uppercase tracking-wide text-[#e8c86a]">
                  {tt("weaknessesTitle", "What's leaking views")}
                </h3>
                <ul className={`list-disc space-y-1 pl-5 text-sm ${isLight ? "text-zinc-600" : "text-white/60"}`}>
                  {result.weaknesses.map((w) => (
                    <li key={w}>{w}</li>
                  ))}
                </ul>
              </div>
            ) : null}
            {result.tips.length > 0 ? (
              <div className="mb-6">
                <h3 className="mb-2 text-sm font-bold uppercase tracking-wide text-[#e8c86a]">
                  {tt("tipsTitle", "Try this")}
                </h3>
                <ul className={`list-disc space-y-1 pl-5 text-sm ${isLight ? "text-zinc-600" : "text-white/60"}`}>
                  {result.tips.map((tip) => (
                    <li key={tip}>{tip}</li>
                  ))}
                </ul>
              </div>
            ) : null}
            <div className={`rounded-2xl border p-5 text-center ${isLight ? "border-[#C9A84C]/40 bg-white/50" : "border-primary/25 bg-black/30"}`}>
              <p className={`mx-auto mb-4 max-w-md text-sm ${isLight ? "text-zinc-600" : "text-white/60"}`}>
                {result.fullNote}
              </p>
              <Link
                href="/signup?next=/analytics-hub"
                className="inline-flex items-center gap-2 rounded-full bg-[#e8c86a] px-6 py-2.5 font-semibold text-black transition hover:bg-[#f5d67f]"
              >
                {tt("signupButton", "Create a free account")} <ArrowRight className="h-4 w-4" />
              </Link>
            </div>
          </div>
        ) : null}
      </section>

      <SeoCtaBanner
        heading={t("freeTools.the_full_toolkit_is_one_account_away")}
        blurb={t("freeTools.hooks_titles_thumbnails_clips_songs_and")}
        cta={{ label: tt("signupButton", "Create a free account"), href: "/signup?next=/analytics-hub" }}
      />
    </SeoPageShell>
  );
}
