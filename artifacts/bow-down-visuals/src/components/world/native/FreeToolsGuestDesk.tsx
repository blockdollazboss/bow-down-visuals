import { useEffect, useState } from "react";
import { Link } from "wouter";
import { useTranslation } from "react-i18next";
import { ArrowRight, Gauge, Lock, Sparkles } from "lucide-react";
import {
  FREE_TOOLS_DOORS_FALLBACK,
  buildFreeCheckPayload,
  freeToolsCheckPath,
  freeToolsPlatforms,
  parseFreeCheckOutcome,
  parseFreeToolsDoors,
  parseFreeToolsState,
  FREE_TOOLS_USAGE_PATH,
  type FreeCheckAnalysis,
  type FreeToolsDoors,
  type FreeToolsMode,
  type FreeToolsState,
} from "@/lib/world/free-tools-guest";

/* ─── FreeToolsGuestDesk — the Hook Desk's guest tier (S50 W2-16) ───
   The bounded public tier of the hook/title analyzers, in-world:
   the SAME rail the 2D /free-tools page rides
   (GET /api/free-tools/usage, POST /api/free-tools/hook-check and
   /title-check — artifacts/api-server/src/routes/lead-magnet.ts),
   so the durable daily cap (3 free checks per visitor per day, one
   shared pool) is the server's own count, shared with the website —
   a check spent here is a check spent there. At the cap the rail's
   429 hands back the same sign-up door paths the page shows, and
   this desk shows that door. Copy rides the page's own freeTools.*
   catalog keys, so the two surfaces can never drift apart. The
   member Hook Desk (75/100 Buc analyzers behind sign-in) is a
   different surface and is untouched. */

interface GuestCheckResult {
  axes: { label: string; value: number }[];
  overallScore: number;
  verdict: string;
  weaknesses: string[];
  tips: string[];
  fullNote: string;
}

export function FreeToolsGuestDesk({ isLight }: { isLight: boolean }) {
  const { t } = useTranslation();
  const [mode, setMode] = useState<FreeToolsMode>("hook");
  const [text, setText] = useState("");
  const [platform, setPlatform] = useState<string>("tiktok");
  const [free, setFree] = useState<FreeToolsState | null>(null);
  const [doors, setDoors] = useState<FreeToolsDoors>(FREE_TOOLS_DOORS_FALLBACK);
  const [result, setResult] = useState<GuestCheckResult | null>(null);
  const [capped, setCapped] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const tt = (key: string, fallback: string, opts?: Record<string, unknown>) =>
    t(`freeTools.${key}`, { defaultValue: fallback, ...(opts ?? {}) });

  useEffect(() => {
    let live = true;
    fetch(FREE_TOOLS_USAGE_PATH)
      .then((r) => (r.ok ? r.json() : null))
      .then((data) => {
        if (!live || !data) return;
        const state = parseFreeToolsState(data);
        if (state) {
          setFree(state);
          if (state.remaining <= 0) setCapped(true);
        }
        setDoors(parseFreeToolsDoors(data));
      })
      .catch(() => {
        /* The counter chip just stays hidden; a check attempt will
           surface the real state from the server (the page's rule). */
      });
    return () => {
      live = false;
    };
  }, []);

  const platforms = freeToolsPlatforms(mode);

  function switchMode(next: FreeToolsMode) {
    setMode(next);
    setResult(null);
    setError(null);
    setPlatform(next === "hook" ? "tiktok" : "youtube");
  }

  function toResult(analysis: FreeCheckAnalysis): GuestCheckResult {
    const s = analysis.scores;
    return {
      axes:
        mode === "hook"
          ? [
              { label: tt("curiosityGapLabel", "Curiosity gap"), value: s.curiosityGap ?? 0 },
              { label: tt("patternInterruptLabel", "Pattern interrupt"), value: s.patternInterrupt ?? 0 },
              { label: tt("clarityLabel", "Clarity"), value: s.clarity ?? 0 },
            ]
          : [
              { label: tt("curiosityLabel", "Curiosity"), value: s.curiosity ?? 0 },
              { label: tt("clarityLabel", "Clarity"), value: s.clarity ?? 0 },
              { label: tt("specificityLabel", "Specificity"), value: s.specificity ?? 0 },
            ],
      overallScore: analysis.overallScore,
      verdict: analysis.verdict,
      weaknesses: analysis.weaknesses,
      tips: analysis.tips,
      fullNote:
        mode === "hook"
          ? tt("fullHookNote", "The members' full AI analysis also rewrites your hook and gives you two alternatives.")
          : tt("fullTitleNote", "The members' full title studio writes ten ranked title options for every video."),
    };
  }

  async function runCheck() {
    setBusy(true);
    setError(null);
    try {
      const res = await fetch(freeToolsCheckPath(mode), {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(buildFreeCheckPayload(mode, text, platform)),
      });
      const data: unknown = await res.json().catch(() => null);
      const outcome = parseFreeCheckOutcome(res.status, data);
      if (outcome.kind === "capped") {
        if (outcome.free) setFree(outcome.free);
        setDoors(outcome.doors);
        setCapped(true);
        setResult(null);
        return;
      }
      if (outcome.kind === "invalid") {
        setError(tt("errorInvalid", "Give it a little more to work with — a full opening line or a complete title."));
        return;
      }
      if (outcome.kind === "failed") {
        setError(tt("errorGeneric", "That check could not run. Try again in a moment."));
        return;
      }
      if (outcome.free) setFree(outcome.free);
      setDoors(outcome.doors);
      setResult(toResult(outcome.analysis));
    } catch {
      setError(tt("errorGeneric", "That check could not run. Try again in a moment."));
    } finally {
      setBusy(false);
    }
  }

  const muted = isLight ? "text-[#6B5B36]" : "text-white/55";
  const inputCls = isLight
    ? "border-[#C9A84C]/40 bg-white/80 text-zinc-900 placeholder:text-zinc-400"
    : "border-[#d4af37]/25 bg-black/40 text-white placeholder:text-white/30";

  return (
    <div className="mx-auto max-w-2xl px-1 py-4" data-testid="world-free-tools-guest-desk">
      <p className={`mb-1 text-[11px] font-black uppercase tracking-widest text-[#d4af37]`}>
        {tt("kicker", "Free tools")}
      </p>
      <p className={`mb-5 text-sm ${muted}`}>
        {tt("intro", "Paste the opening of your next video — or a title you are about to post — and get an instant score. No account, no credits: your first 3 checks every day are on us.")}
      </p>

      <div className="mb-5 flex flex-wrap items-center justify-between gap-3">
        <div className="flex gap-2" role="tablist" aria-label={tt("kicker", "Free tools")}>
          {(["hook", "title"] as const).map((m) => (
            <button
              key={m}
              type="button"
              role="tab"
              aria-selected={mode === m}
              onClick={() => switchMode(m)}
              className={`rounded-full px-4 py-2 text-sm font-semibold transition bdv-touch-target ${
                mode === m
                  ? "bg-[#e8c86a] text-black"
                  : isLight
                    ? "border border-[#C9A84C]/50 text-zinc-700"
                    : "border border-[#d4af37]/30 text-white/70"
              }`}
            >
              {m === "hook" ? tt("hookTab", "Hook check") : tt("titleTab", "Title check")}
            </button>
          ))}
        </div>
        {free ? (
          <span
            data-testid="world-free-tools-remaining"
            className={`inline-flex items-center gap-1.5 text-sm font-medium ${muted}`}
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

      {capped ? (
        <div data-testid="world-free-tools-cap-door" className="py-2 text-center">
          <Lock className="mx-auto mb-3 h-8 w-8 text-[#e8c86a]" />
          <h3 className={`mb-2 text-lg font-bold ${isLight ? "text-[#2a1e07]" : "text-white"}`}>
            {tt("capTitle", "That's today's free checks")}
          </h3>
          <p className={`mx-auto mb-6 max-w-md text-sm ${muted}`}>
            {tt("capBody", "Create a free account to keep going: members get the full AI hook and title analysis, rewrites included — and this free counter resets tomorrow either way.")}
          </p>
          <div className="flex flex-wrap justify-center gap-3">
            <Link
              href={doors.signupPath}
              className="inline-flex items-center gap-2 rounded-full bg-[#e8c86a] px-6 py-3 font-semibold text-black transition hover:bg-[#f5d67f] bdv-touch-target"
            >
              {tt("signupButton", "Create a free account")} <ArrowRight className="h-4 w-4" />
            </Link>
            <Link
              href={doors.loginPath}
              className={`inline-flex items-center rounded-full border px-6 py-3 font-semibold bdv-touch-target ${isLight ? "border-[#C9A84C]/60 text-zinc-800" : "border-[#d4af37]/40 text-white"}`}
            >
              {tt("loginButton", "Sign in")}
            </Link>
          </div>
        </div>
      ) : (
        <>
          <label className={`mb-2 block text-sm font-semibold ${isLight ? "text-[#2a1e07]" : "text-white"}`} htmlFor="world-free-tools-input">
            {mode === "hook"
              ? tt("hookLabel", "Your video's opening (the first ~30 seconds, as spoken)")
              : tt("titleLabel", "Your video title")}
          </label>
          {mode === "hook" ? (
            <textarea
              id="world-free-tools-input"
              data-testid="world-free-tools-input"
              value={text}
              onChange={(e) => setText(e.target.value)}
              rows={4}
              maxLength={3000}
              placeholder={tt("hookPlaceholder", "Type or paste what you say at the very start of the video…")}
              className={`mb-4 w-full rounded-xl border p-3 text-sm ${inputCls}`}
            />
          ) : (
            <input
              id="world-free-tools-input"
              data-testid="world-free-tools-input"
              value={text}
              onChange={(e) => setText(e.target.value)}
              maxLength={200}
              placeholder={tt("titlePlaceholder", "Type the title you are about to post…")}
              className={`mb-4 w-full rounded-xl border p-3 text-sm ${inputCls}`}
            />
          )}
          <div className="mb-4 flex flex-wrap items-center gap-3">
            <label className={`text-sm font-semibold ${isLight ? "text-[#2a1e07]" : "text-white"}`} htmlFor="world-free-tools-platform">
              {tt("platformLabel", "Platform")}
            </label>
            <select
              id="world-free-tools-platform"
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
              type="button"
              data-testid="world-free-tools-run"
              onClick={() => void runCheck()}
              disabled={busy || text.trim().length === 0}
              className="ml-auto inline-flex items-center gap-2 rounded-full bg-[#e8c86a] px-6 py-2.5 font-semibold text-black transition hover:bg-[#f5d67f] disabled:opacity-50 bdv-touch-target"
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
          <p className={`text-xs ${muted}`}>{tt("freeNote", "Instant checks are free at this daily limit — they never touch credits.")}</p>
        </>
      )}

      {result ? (
        <div data-testid="world-free-tools-result" className="mt-7 border-t border-[#e8c86a]/20 pt-5">
          <div className="mb-3 flex items-baseline justify-between gap-3">
            <h3 className={`text-base font-bold ${isLight ? "text-[#2a1e07]" : "text-white"}`}>
              {tt("resultTitle", "Your instant score")}
            </h3>
            <span className="text-2xl font-black text-[#e8c86a]">
              {result.overallScore}/10{" "}
              <span className={`text-sm font-semibold ${muted}`}>{tt("overallLabel", "Overall")}</span>
            </span>
          </div>
          <p className={`mb-4 text-sm ${muted}`}>{result.verdict}</p>
          <div className="mb-5 space-y-2.5">
            {result.axes.map((axis) => (
              <div key={axis.label} className="flex items-center gap-3">
                <span className={`w-36 shrink-0 text-sm font-medium ${isLight ? "text-[#2a1e07]" : "text-white"}`}>{axis.label}</span>
                <div className={`h-2.5 flex-1 overflow-hidden rounded-full ${isLight ? "bg-[#C9A84C]/20" : "bg-white/10"}`}>
                  <div className="h-full rounded-full bg-[#e8c86a]" style={{ width: `${axis.value * 10}%` }} />
                </div>
                <span className={`w-8 text-right text-sm font-bold ${isLight ? "text-[#2a1e07]" : "text-white"}`}>{axis.value}</span>
              </div>
            ))}
          </div>
          {result.weaknesses.length > 0 ? (
            <div className="mb-4">
              <h4 className="mb-2 text-sm font-bold uppercase tracking-wide text-[#e8c86a]">
                {tt("weaknessesTitle", "What's leaking views")}
              </h4>
              <ul className={`list-disc space-y-1 pl-5 text-sm ${muted}`}>
                {result.weaknesses.map((w) => (
                  <li key={w}>{w}</li>
                ))}
              </ul>
            </div>
          ) : null}
          {result.tips.length > 0 ? (
            <div className="mb-5">
              <h4 className="mb-2 text-sm font-bold uppercase tracking-wide text-[#e8c86a]">
                {tt("tipsTitle", "Try this")}
              </h4>
              <ul className={`list-disc space-y-1 pl-5 text-sm ${muted}`}>
                {result.tips.map((tip) => (
                  <li key={tip}>{tip}</li>
                ))}
              </ul>
            </div>
          ) : null}
          <div className={`rounded-2xl border p-4 text-center ${isLight ? "border-[#C9A84C]/40 bg-white/50" : "border-[#d4af37]/25 bg-black/30"}`}>
            <p className={`mx-auto mb-4 max-w-md text-sm ${muted}`}>{result.fullNote}</p>
            <Link
              href={doors.signupPath}
              className="inline-flex items-center gap-2 rounded-full bg-[#e8c86a] px-6 py-2.5 font-semibold text-black transition hover:bg-[#f5d67f] bdv-touch-target"
            >
              {tt("signupButton", "Create a free account")} <ArrowRight className="h-4 w-4" />
            </Link>
          </div>
        </div>
      ) : null}
    </div>
  );
}
