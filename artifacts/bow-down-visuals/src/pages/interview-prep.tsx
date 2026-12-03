import { apiErrorMessage, plainErrorText } from "../lib/api-error";
import { useIsLightTheme } from "@/hooks/use-is-light-theme";
import { useState } from "react";
import {
  Mic2, Newspaper, Star, Radio, Loader2, Sparkles, Copy, Check,
  MessageSquareQuote, ListChecks, Target, ChevronRight, Trophy, AlertTriangle,
} from "lucide-react";
import type { LucideIcon } from "lucide-react";
import { useTranslation } from "react-i18next";
import { Link } from "wouter";
import { useAuth } from "@/contexts/AuthContext";
import { useConfirmedApi } from "@/hooks/use-confirmed-api";
import { OutOfCredits } from "@/components/OutOfCredits";
import { usePageTitle } from "@/hooks/use-page-title";
import { getCreditCost } from "@/lib/credit-costs";

/* ─── AI Interview Prep ───────────────────────────────────────────────────
   Media training with AI. Pick an interview type, describe the artist, and
   get a prep session: likely questions (with handling tips) + talking
   points. Practice mode scores your answers with AI feedback.
   POST /api/interview-prep/session → 200 credits.
   POST /api/interview-prep/feedback → 100 credits per answer. */

/* Price single-sourced from the FE credit registry (src/lib/credit-costs.ts):
   the literal is only the fallback for a missing registry row, and the
   x100-off-registry bug family dies here — pinned by
   price-registry-single-source.test.ts (Stack 400 A-07). */
const SESSION_COST = getCreditCost("/api/interview-prep/session")?.cost ?? 200;
const FEEDBACK_COST = getCreditCost("/api/interview-prep/feedback")?.cost ?? 100;

type InterviewType = "podcast" | "press" | "red-carpet" | "live-stream";
type QuestionCategory = "warmup" | "craft" | "story" | "tough" | "rapid-fire";

const TYPE_OPTIONS: { value: InterviewType; labelKey: string; blurbKey: string; icon: LucideIcon }[] = [
  { value: "podcast", labelKey: "interviewPrep.typePodcast", blurbKey: "interviewPrep.typePodcastBlurb", icon: Mic2 },
  { value: "press", labelKey: "interviewPrep.typePress", blurbKey: "interviewPrep.typePressBlurb", icon: Newspaper },
  { value: "red-carpet", labelKey: "interviewPrep.typeRedCarpet", blurbKey: "interviewPrep.typeRedCarpetBlurb", icon: Star },
  { value: "live-stream", labelKey: "interviewPrep.typeLiveStream", blurbKey: "interviewPrep.typeLiveStreamBlurb", icon: Radio },
];

const CATEGORY_META: Record<QuestionCategory, { labelKey: string; className: string }> = {
  warmup: { labelKey: "interviewPrep.catWarmup", className: "border-sky-400/30 bg-sky-400/10 text-sky-300" },
  craft: { labelKey: "interviewPrep.catCraft", className: "border-violet-400/30 bg-violet-400/10 text-violet-300" },
  story: { labelKey: "interviewPrep.catStory", className: "border-amber-400/30 bg-amber-400/10 text-amber-300" },
  tough: { labelKey: "interviewPrep.catTough", className: "border-red-400/30 bg-red-400/10 text-red-300" },
  "rapid-fire": { labelKey: "interviewPrep.catRapidFire", className: "border-emerald-400/30 bg-emerald-400/10 text-emerald-300" },
};

interface InterviewQuestion {
  question: string;
  category: QuestionCategory;
  tip: string;
}

interface PrepSession {
  interviewType: InterviewType;
  questions: InterviewQuestion[];
  talkingPoints: string[];
  disclaimer: string;
}

interface AnswerFeedback {
  score: number;
  strengths: string[];
  improvements: string[];
  modelAnswer: string;
  disclaimer: string;
}

const inputClass =
  "w-full rounded-xl border border-white/10 bg-black/60 px-4 py-3 text-sm text-white placeholder:text-white/50 outline-none transition focus:border-primary/60 focus:ring-1 focus:ring-primary/40";

const labelClass = "mb-1.5 block text-xs font-semibold uppercase tracking-wider text-white/50";

function CopyButton({ text }: { text: string }) {
  const { t } = useTranslation();
  const [copied, setCopied] = useState(false);
  return (
    <button
      onClick={() => {
        void navigator.clipboard.writeText(text).catch(() => undefined);
        setCopied(true);
        setTimeout(() => setCopied(false), 1500);
      }}
      className="inline-flex items-center gap-1.5 rounded-lg border border-white/10 bg-white/[0.04] px-3 py-1.5 text-xs font-semibold text-white/60 transition hover:border-primary/40 hover:text-white"
    >
      {copied ? <Check className="h-3.5 w-3.5 text-emerald-400" /> : <Copy className="h-3.5 w-3.5" />}
      {copied ? t("interviewPrep.copied") : t("interviewPrep.copy")}
    </button>
  );
}

function scoreColor(score: number): string {
  if (score >= 80) return "text-emerald-400";
  if (score >= 60) return "text-amber-400";
  return "text-red-400";
}

function scoreBarColor(score: number): string {
  if (score >= 80) return "bg-emerald-400";
  if (score >= 60) return "bg-amber-400";
  return "bg-red-400";
}

export default function InterviewPrep() {
  const isLight = useIsLightTheme();
  usePageTitle("Interview Prep", "Prep for interviews and press with AI-coached answers.");
  const { t } = useTranslation();
  const { user, refreshProfile } = useAuth();
  const { confirmedFetch } = useConfirmedApi();

  /* setup */
  const [interviewType, setInterviewType] = useState<InterviewType>("podcast");
  const activeType = TYPE_OPTIONS.find((o) => o.value === interviewType) ?? TYPE_OPTIONS[0];
  const [artistName, setArtistName] = useState("");
  const [genre, setGenre] = useState("");
  const [latestProject, setLatestProject] = useState("");
  const [currentStory, setCurrentStory] = useState("");
  const [audienceSize, setAudienceSize] = useState("");

  /* session */
  const [session, setSession] = useState<PrepSession | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [outOfCredits, setOutOfCredits] = useState(false);

  /* practice mode */
  const [practiceIdx, setPracticeIdx] = useState<number | null>(null);
  const [answer, setAnswer] = useState("");
  const [feedback, setFeedback] = useState<AnswerFeedback | null>(null);
  const [feedbackLoading, setFeedbackLoading] = useState(false);
  const [feedbackError, setFeedbackError] = useState<string | null>(null);

  /* Both calls below are priced (session 200 VB, feedback 100 VB,
     registry-priced): they route through confirmedFetch, which shows
     the spend confirmation at the registry price and attaches the
     auth token. A cancel returns null: no request, no charge. */
  async function generateSession() {
    if (loading || !user) return;
    if (!artistName.trim()) {
      setError(t("interviewPrep.nameRequired"));
      return;
    }
    setLoading(true);
    setError(null);
    setOutOfCredits(false);
    setFeedback(null);
    setPracticeIdx(null);
    try {
      const res = await confirmedFetch("/api/interview-prep/session", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          interviewType,
          artistName: artistName.trim(),
          genre: genre.trim(),
          latestProject: latestProject.trim(),
          currentStory: currentStory.trim(),
          audienceSize: audienceSize.trim(),
        }),
      });
      if (!res) return; // user cancelled the credit confirmation
      const data = (await res.json().catch(() => ({}))) as {
        session?: PrepSession; error?: string; message?: string;
      };
      if (res.status === 402 || data.error === "out_of_credits") {
        setOutOfCredits(true);
        refreshProfile();
        return;
      }
      if (!res.ok || !data.session) {
        throw new Error(apiErrorMessage(data, t("interviewPrep.sessionFailed")));
      }
      setSession(data.session);
      refreshProfile();
      setTimeout(() => {
        document.getElementById("interview-results")?.scrollIntoView({ behavior: "smooth", block: "start" });
      }, 100);
    } catch (err) {
      setError(plainErrorText(err, t("interviewPrep.sessionFailed")));
    } finally {
      setLoading(false);
    }
  }

  function startPractice(idx: number) {
    setPracticeIdx(idx);
    setAnswer("");
    setFeedback(null);
    setFeedbackError(null);
    setTimeout(() => {
      document.getElementById("practice-mode")?.scrollIntoView({ behavior: "smooth", block: "start" });
    }, 100);
  }

  async function submitAnswer() {
    if (feedbackLoading || !user || practiceIdx === null || !session) return;
    const q = session.questions[practiceIdx];
    if (!q) return;
    if (answer.trim().length < 10) {
      setFeedbackError(t("interviewPrep.answerTooShort"));
      return;
    }
    setFeedbackLoading(true);
    setFeedbackError(null);
    try {
      const res = await confirmedFetch("/api/interview-prep/feedback", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          interviewType: session.interviewType,
          artistName: artistName.trim(),
          question: q.question,
          answer: answer.trim(),
        }),
      });
      if (!res) return; // user cancelled the credit confirmation
      const data = (await res.json().catch(() => ({}))) as {
        feedback?: AnswerFeedback; error?: string; message?: string;
      };
      if (res.status === 402 || data.error === "out_of_credits") {
        setOutOfCredits(true);
        refreshProfile();
        return;
      }
      if (!res.ok || !data.feedback) {
        throw new Error(apiErrorMessage(data, t("interviewPrep.feedbackFailed")));
      }
      setFeedback(data.feedback);
      refreshProfile();
    } catch (err) {
      setFeedbackError(plainErrorText(err, t("interviewPrep.feedbackFailed")));
    } finally {
      setFeedbackLoading(false);
    }
  }

  const activeQuestion = practiceIdx !== null && session ? session.questions[practiceIdx] ?? null : null;

  return (
    <div className={`min-h-screen ${isLight ? "text-[#2A1E07]" : "bg-black text-white"}`}>

      <main className="relative mx-auto max-w-4xl px-5 pb-24 pt-14 md:pt-20">
        {/* glow */}
        <div className="pointer-events-none absolute inset-x-0 top-0 flex justify-center" aria-hidden="true">
          <div className="h-[280px] w-[560px] rounded-full bg-yellow-600/10 blur-[110px]" />
        </div>

        {/* hero */}
        <div className="relative text-center">
          <p className="mb-3 inline-flex items-center gap-1.5 rounded-full border border-primary/40 bg-primary/10 px-3 py-1 text-[11px] font-semibold uppercase tracking-widest text-primary">
            <Mic2 className="h-3 w-3" aria-hidden="true" /> {t("interviewPrep.heroBadge")}
          </p>
          <h1 className="font-display text-4xl font-black tracking-tight md:text-5xl">
            {t("interviewPrep.heroTitle")} <span className="text-primary">{t("interviewPrep.heroTitleAccent")}</span>
          </h1>
          <p className="mx-auto mt-4 max-w-xl text-[15px] leading-relaxed text-white/55">
            {t("interviewPrep.heroDesc")}
          </p>
        </div>

        {/* interview type picker */}
        <div data-min-stars="2" className="relative mt-10">
          <h2 className={labelClass + " text-center"}>{t("interviewPrep.pickInterview")}</h2>
          <div className="grid grid-cols-2 gap-3 md:grid-cols-4">
            {TYPE_OPTIONS.map((opt) => {
              const Icon = opt.icon;
              const active = interviewType === opt.value;
              return (
                <button
                  key={opt.value}
                  type="button"
                  onClick={() => setInterviewType(opt.value)}
                  className={`relative rounded-2xl border p-4 text-left transition ${
                    active
                      ? (isLight ? "border-[#C9A84C] bg-[#F7ECD2] shadow-[0_0_0_1px_#C9A84C,0_10px_28px_rgba(201,168,76,0.22)]" : "border-primary bg-primary/[0.14] shadow-[0_0_0_1px_rgba(212,175,55,0.6),0_0_24px_rgba(212,175,55,0.20)]")
                      : "border-white/10 bg-white/[0.03] hover:border-primary/30"
                  }`}
                >
                  {active && (<span className="absolute -top-2 -right-2 z-10 flex h-5 w-5 items-center justify-center rounded-full bg-[#C9A84C] text-black shadow-md"><Check className="h-3 w-3" strokeWidth={3.5} /></span>)}
                  <Icon className={`h-5 w-5 ${active ? "text-primary" : "text-white/50"}`} />
                  <p className="mt-2 text-sm font-bold text-white">{t(opt.labelKey)}</p>
                  <p className="mt-1 text-xs leading-relaxed text-white/50">{t(opt.blurbKey)}</p>
                </button>
              );
            })}
          </div>
        </div>

        <p aria-live="polite" className={`mt-3 text-center text-sm ${isLight ? "text-[#6B5B36]" : "text-white/55"}`}>
          <span className={`font-bold ${isLight ? "text-[#7A5A12]" : "text-primary"}`}>{t(activeType.labelKey)}</span>
          {" \u2014 "}{t(activeType.blurbKey)}
        </p>

        {/* artist profile */}
        <div className={`relative mt-8 rounded-2xl border p-6 ${isLight ? "border-[#C9A84C]/40 bg-gradient-to-b from-[#FCF7EA] to-[#F4E7C3]" : "border-primary/25 bg-gradient-to-b from-[#14100a] to-[#0d0a04]"}`}>
          <h2 className="flex items-center gap-2 text-sm font-bold uppercase tracking-wider text-primary">
            <Sparkles className="h-4 w-4" /> {t("interviewPrep.artistProfile")}
          </h2>
          <div className="mt-4 grid gap-4 md:grid-cols-2">
            <div>
              <label className={labelClass} htmlFor="ip-name">{t("interviewPrep.artistName")}</label>
              <input id="ip-name" className={inputClass} value={artistName} onChange={(e) => setArtistName(e.target.value)} placeholder={t("interviewPrep.artistNamePh")} maxLength={100} />
            </div>
            <div data-min-stars="3">
              <label className={labelClass} htmlFor="ip-genre">{t("interviewPrep.genre")}</label>
              <input id="ip-genre" className={inputClass} value={genre} onChange={(e) => setGenre(e.target.value)} placeholder={t("interviewPrep.genrePh")} maxLength={100} />
            </div>
            <div data-min-stars="3">
              <label className={labelClass} htmlFor="ip-project">{t("interviewPrep.latestProject")}</label>
              <input id="ip-project" className={inputClass} value={latestProject} onChange={(e) => setLatestProject(e.target.value)} placeholder={t("interviewPrep.latestProjectPh")} maxLength={300} />
            </div>
            <div data-min-stars="3">
              <label className={labelClass} htmlFor="ip-audience">{t("interviewPrep.audienceSize")}</label>
              <input id="ip-audience" className={inputClass} value={audienceSize} onChange={(e) => setAudienceSize(e.target.value)} placeholder={t("interviewPrep.audienceSizePh")} maxLength={50} />
            </div>
            <div data-min-stars="3" className="md:col-span-2">
              <label className={labelClass} htmlFor="ip-story">{t("interviewPrep.storyLabel")} <span className="text-white/50 normal-case">{t("interviewPrep.storyLabelNote")}</span></label>
              <textarea id="ip-story" className={inputClass} rows={2} value={currentStory} onChange={(e) => setCurrentStory(e.target.value)} placeholder={t("interviewPrep.storyPh")} maxLength={500} />
            </div>
          </div>
        </div>

        {/* CTA */}
        <div className="relative mt-8 text-center">
          <button
            onClick={generateSession}
            disabled={loading || !user}
            className={`inline-flex items-center gap-2 rounded-full px-8 py-3.5 text-sm font-bold transition disabled:cursor-not-allowed ${!user && !loading ? (isLight ? "border border-[#C9A84C]/60 bg-[#EFE3C2] text-[#7A5A12] shadow-none" : "border border-primary/30 bg-primary/20 text-primary/70 shadow-none") : "bg-primary text-black shadow-[0_0_24px_rgba(212,175,55,0.35)] hover:brightness-110"}`}
          >
            {loading ? <Loader2 className="h-4 w-4 animate-spin" /> : <Sparkles className="h-4 w-4" />}
            {loading ? t("interviewPrep.buildingSession") : t("interviewPrep.generateSession", { cost: SESSION_COST })}
          </button>
          {!user && <p className="mt-3 text-xs text-white/50">{t("interviewPrep.signInPrompt")}</p>}
          {error && <p role="alert" className="mx-auto mt-4 max-w-md text-sm text-red-400">{error}</p>}
          {outOfCredits && (
            <div className="mx-auto mt-4 max-w-md">
              <OutOfCredits />
            </div>
          )}
        </div>

        {/* results */}
        {session && (
          <div id="interview-results" className="relative mt-12 space-y-8">
            {/* talking points */}
            <section className={`rounded-2xl border p-6 ${isLight ? "border-[#C9A84C]/40 bg-gradient-to-b from-[#FCF7EA] to-[#F4E7C3]" : "border-primary/25 bg-gradient-to-b from-[#14100a] to-[#0d0a04]"}`}>
              <div className="flex items-center justify-between">
                <h2 className="flex items-center gap-2 text-sm font-bold uppercase tracking-wider text-primary">
                  <Target className="h-4 w-4" /> {t("interviewPrep.talkingPoints")}
                </h2>
                <CopyButton text={session.talkingPoints.map((tp, i) => `${i + 1}. ${tp}`).join("\n")} />
              </div>
              <p className="mt-2 text-xs text-white/50">{t("interviewPrep.talkingPointsHint")}</p>
              <ul className="mt-4 space-y-2.5">
                {session.talkingPoints.map((tp, i) => (
                  <li key={i} className="flex gap-3 text-sm leading-relaxed text-white/75">
                    <span className="mt-0.5 flex h-5 w-5 shrink-0 items-center justify-center rounded-full bg-primary/15 text-[11px] font-bold text-primary">
                      {i + 1}
                    </span>
                    {tp}
                  </li>
                ))}
              </ul>
            </section>

            {/* questions */}
            <section>
              <h2 className="flex items-center gap-2 text-sm font-bold uppercase tracking-wider text-primary">
                <ListChecks className="h-4 w-4" /> {t("interviewPrep.likelyQuestions")}
              </h2>
              <p className="mt-2 text-xs text-white/50">{t("interviewPrep.practiceHintPrefix")} <span className="text-white/70 font-semibold">{t("interviewPrep.practice")}</span> {t("interviewPrep.practiceHint", { cost: FEEDBACK_COST })}</p>
              <div className="mt-4 space-y-3">
                {session.questions.map((q, i) => {
                  const meta = CATEGORY_META[q.category];
                  return (
                    <div key={i} className={`rounded-2xl border p-5 ${isLight ? "border-[#C9A84C]/40 bg-gradient-to-b from-[#FCF7EA] to-[#F4E7C3]" : "border-primary/25 bg-gradient-to-b from-[#14100a] to-[#0d0a04]"}`}>
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <span className={`rounded-full border px-2.5 py-0.5 text-[11px] font-bold uppercase tracking-wider ${meta.className}`}>
                          {t(meta.labelKey)}
                        </span>
                        <button
                          onClick={() => startPractice(i)}
                          className="inline-flex items-center gap-1 rounded-full border border-primary/40 bg-primary/10 px-3 py-1.5 text-xs font-bold text-primary transition hover:bg-primary/20"
                        >
                          <MessageSquareQuote className="h-3.5 w-3.5" /> {t("interviewPrep.practice")}
                        </button>
                      </div>
                      <p className="mt-3 text-[15px] font-semibold leading-relaxed text-white">"{q.question}"</p>
                      <p className="mt-2 flex gap-1.5 text-xs leading-relaxed text-white/50">
                        <ChevronRight className="h-3.5 w-3.5 shrink-0 text-primary/70" />
                        <span><span className="font-semibold text-white/60">{t("interviewPrep.coachTip")}</span>{q.tip}</span>
                      </p>
                    </div>
                  );
                })}
              </div>
            </section>

            {/* practice mode */}
            {activeQuestion && (
              <section id="practice-mode" className="rounded-2xl border border-primary/30 bg-primary/[0.04] p-6">
                <h2 className="flex items-center gap-2 text-sm font-bold uppercase tracking-wider text-primary">
                  <Mic2 className="h-4 w-4" /> {t("interviewPrep.practiceMode")}
                </h2>
                <p className="mt-3 text-[15px] font-semibold leading-relaxed text-white">"{activeQuestion.question}"</p>
                <label className={labelClass + " mt-4"} htmlFor="ip-answer">{t("interviewPrep.answerLabel")}</label>
                <textarea
                  id="ip-answer"
                  className={inputClass}
                  rows={4}
                  value={answer}
                  onChange={(e) => setAnswer(e.target.value)}
                  placeholder={t("interviewPrep.answerPh")}
                  maxLength={3000}
                />
                <div className="mt-4 flex items-center gap-3">
                  <button
                    onClick={submitAnswer}
                    disabled={feedbackLoading || !user}
                    className={`inline-flex items-center gap-2 rounded-full px-6 py-2.5 text-sm font-bold transition disabled:cursor-not-allowed ${!user && !feedbackLoading ? (isLight ? "border border-[#C9A84C]/60 bg-[#EFE3C2] text-[#7A5A12] shadow-none" : "border border-primary/30 bg-primary/20 text-primary/70 shadow-none") : "bg-primary text-black hover:brightness-110"}`}
                  >
                    {feedbackLoading ? <Loader2 className="h-4 w-4 animate-spin" /> : <Trophy className="h-4 w-4" />}
                    {feedbackLoading ? t("interviewPrep.scoring") : t("interviewPrep.getCoached", { cost: FEEDBACK_COST })}
                  </button>
                  <button
                    onClick={() => { setPracticeIdx(null); setFeedback(null); setAnswer(""); setFeedbackError(null); }}
                    className="text-xs font-semibold text-white/50 transition hover:text-white"
                  >
                    {t("interviewPrep.backToQuestions")}
                  </button>
                </div>
                {feedbackError && <p className="mt-3 text-sm text-red-400">{feedbackError}</p>}

                {feedback && (
                  <div className="mt-6 space-y-4">
                    {/* score */}
                    <div className={`rounded-xl border p-4 ${isLight ? "border-[#C9A84C]/30 bg-[#F7ECD2]/70" : "border-white/10 bg-black/40"}`}>
                      <div className="flex items-center justify-between">
                        <p className="text-xs font-bold uppercase tracking-wider text-white/50">{t("interviewPrep.coachScore")}</p>
                        <p className={`text-2xl font-black ${scoreColor(feedback.score)}`}>{feedback.score}<span className="text-sm text-white/50">{t("interviewPrep.of100")}</span></p>
                      </div>
                      <div className="mt-2 h-2 overflow-hidden rounded-full bg-white/10">
                        <div className={`h-full rounded-full ${scoreBarColor(feedback.score)}`} style={{ width: `${feedback.score}%` }} />
                      </div>
                    </div>
                    {/* strengths */}
                    <div className="rounded-xl border border-emerald-400/20 bg-emerald-400/[0.05] p-4">
                      <p className="text-xs font-bold uppercase tracking-wider text-emerald-300">{t("interviewPrep.whatLanded")}</p>
                      <ul className="mt-2 space-y-1.5">
                        {feedback.strengths.map((s, i) => (
                          <li key={i} className="text-sm leading-relaxed text-white/75">✓ {s}</li>
                        ))}
                      </ul>
                    </div>
                    {/* improvements */}
                    <div className="rounded-xl border border-amber-400/20 bg-amber-400/[0.05] p-4">
                      <p className="flex items-center gap-1.5 text-xs font-bold uppercase tracking-wider text-amber-300">
                        <AlertTriangle className="h-3.5 w-3.5" /> {t("interviewPrep.tightenUp")}
                      </p>
                      <ul className="mt-2 space-y-1.5">
                        {feedback.improvements.map((s, i) => (
                          <li key={i} className="text-sm leading-relaxed text-white/75">→ {s}</li>
                        ))}
                      </ul>
                    </div>
                    {/* model answer */}
                    <div className={`rounded-xl border p-4 ${isLight ? "border-[#C9A84C]/30 bg-[#F7ECD2]/70" : "border-white/10 bg-black/40"}`}>
                      <div className="flex items-center justify-between">
                        <p className="text-xs font-bold uppercase tracking-wider text-white/50">{t("interviewPrep.sharperVersion")}</p>
                        <CopyButton text={feedback.modelAnswer} />
                      </div>
                      <p className="mt-2 whitespace-pre-line text-sm leading-relaxed text-white/75">"{feedback.modelAnswer}"</p>
                    </div>
                  </div>
                )}
              </section>
            )}

            <p className="rounded-xl border border-amber-500/20 bg-amber-500/[0.06] p-4 text-xs leading-relaxed text-amber-200/80">
              {session.disclaimer}
            </p>
          </div>
        )}

        {/* Hand-off — prep is one step of PROMOTE; the page ends by
            handing on to its family, the dead-end-handoffs pattern
            its siblings (Tour / Setlist) already carry. */}
        <section
          data-testid="interview-prep-next-steps"
          className={`relative mt-12 overflow-hidden rounded-3xl border p-6 md:p-8 ${isLight ? "border-[#C9A84C]/40 bg-gradient-to-b from-[#FCF7EA] to-[#F4E7C3]" : "border-primary/25 bg-gradient-to-b from-[#14100a] to-[#0d0a04]"}`}
        >
          <h2 className="text-lg font-bold">{t("interviewPrep.nextStepsTitle")}</h2>
          <p className="mt-1 text-sm text-white/50">{t("interviewPrep.nextStepsBlurb")}</p>
          <div className="mt-5 flex flex-wrap gap-2">
            <Link
              href="/press-kit"
              data-testid="interview-prep-handoff-press-kit"
              className="inline-flex items-center gap-1.5 rounded-full bg-primary px-5 py-2.5 text-sm font-bold text-black transition hover:brightness-110"
            >
              {t("interviewPrep.handoffPressKit")}
            </Link>
            <Link
              href="/label-pitch"
              data-testid="interview-prep-handoff-label-pitch"
              className="inline-flex items-center gap-1.5 rounded-full border border-white/15 px-5 py-2.5 text-sm font-bold text-white/80 transition hover:border-white/30 hover:text-white"
            >
              {t("interviewPrep.handoffLabelPitch")}
            </Link>
            <Link
              href="/promote"
              data-testid="interview-prep-handoff-promote"
              className="inline-flex items-center gap-1.5 rounded-full border border-white/15 px-5 py-2.5 text-sm font-bold text-white/80 transition hover:border-white/30 hover:text-white"
            >
              {t("interviewPrep.handoffPromote")}
            </Link>
          </div>
        </section>
      </main>


    </div>
  );
}
