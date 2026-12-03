import { apiErrorMessage, plainErrorText } from "../lib/api-error";
import { useEffect, useMemo, useState } from "react";
import { Link, useLocation } from "wouter";
import {
 GraduationCap, Sparkles, Loader2, ArrowRight, ArrowLeft, Clock,
 CheckCircle2, Circle, Play, MessageCircleQuestion, Send, Lightbulb,
 CalendarDays, Target, BookOpen, ChevronRight, Zap, Mic, TrendingUp,
 Coins, Palette, Workflow, type LucideIcon,
} from "lucide-react";
import { useAuth } from "@/contexts/AuthContext";
import { OutOfCredits } from "@/components/OutOfCredits";
import {
 ACADEMY_COURSES,
 getAcademyCourse,
 type AcademyCourse,
 type AcademyLevel,
} from "@/lib/academy-courses";
import { useConfirmedApi, type FetchImpl } from "@/hooks/use-confirmed-api";
import { useTranslation } from "react-i18next";
import { useIsLightTheme } from "@/hooks/use-is-light-theme";
import { usePageTitle } from "@/hooks/use-page-title";
import Guides from "@/components/courses/Guides";
import TutorialsPanel from "@/components/TutorialsPanel";
import MyCoursesPanel from "@/components/courses/MyCoursesPanel";
import { getCreditCost } from "@/lib/credit-costs";

type AcademyTab = "academy" | "tutorials" | "guides" | "courses";

/* ─── Creator Academy ─────────────────────────────────────────────────────
 The education hub for creators: a free-to-browse course catalog with
 AI-powered learning (every AI call costs 1 credit):
 - AI learning path generator (goals/niche/level → personalized path)
 - AI-generated lesson content on demand (1 credit/lesson)
 - "Ask the coach" Q&A per course (1 credit/answer)
 Progress is tracked in localStorage for v1. */

/* Price single-sourced from the FE credit registry (src/lib/credit-costs.ts):
   the literal is only the fallback for a missing registry row, and the
   x100-off-registry bug family dies here — pinned by
   price-registry-single-source.test.ts (Stack 400 A-07). */
const CREDIT_COST = getCreditCost("/api/academy/learning-path")?.cost ?? 100;
const PROGRESS_KEY = "academy-progress-v1";
const LESSON_CACHE_KEY = "academy-lessons-v1";

type ProgressMap = Record<string, Record<string, boolean>>;
type LessonCache = Record<string, GeneratedLesson>;

interface PathItem {
 courseId: string;
 title: string;
 why: string;
 order: number;
}

interface LearningPath {
 path: PathItem[];
 weeklyPlan: string[];
 firstStep: string;
 creditsRemaining?: number;
}

interface LessonSection {
 heading: string;
 body: string;
}

interface GeneratedLesson {
 courseId: string;
 courseTitle: string;
 lessonId: string;
 title: string;
 minutes: number;
 sections: LessonSection[];
 takeaways: string[];
 actionStep: string;
}

interface CoachMessage {
 role: "user" | "coach";
 text: string;
}

function loadJson<T>(key: string, fallback: T): T {
 try {
 const raw = localStorage.getItem(key);
 return raw ? (JSON.parse(raw) as T) : fallback;
 } catch {
 return fallback;
 }
}

function saveJson(key: string, value: unknown) {
 try {
 localStorage.setItem(key, JSON.stringify(value));
 } catch {
 /* storage full or unavailable — progress just won't persist */
 }
}

const LEVEL_META: Record<AcademyLevel, { labelKey: string; cls: string; clsLight: string }> = {
 beginner: { labelKey: "academy.levels.beginner", cls: "border-emerald-500/40 bg-emerald-500/10 text-emerald-300", clsLight: "border-emerald-600/40 bg-emerald-500/15 text-emerald-700" },
 intermediate: { labelKey: "academy.levels.intermediate", cls: "border-amber-500/40 bg-amber-500/10 text-amber-300", clsLight: "border-amber-600/40 bg-amber-500/15 text-amber-700" },
 advanced: { labelKey: "academy.levels.advanced", cls: "border-red-500/40 bg-red-500/10 text-red-300", clsLight: "border-red-600/40 bg-red-500/15 text-red-700" },
};

/* ─── Course catalog visuals: per-category gradient banner + watermark icon ──
   Mirrors the ProjectCard TYPE_GRADIENTS pattern from my-projects.tsx. */
const COURSE_VISUALS: Record<string, { gradient: string; iconColor: string; Icon: LucideIcon; labelKey: string }> = {
 "video-production": { gradient: "from-amber-500/30 via-amber-600/10 to-black/40",   iconColor: "text-amber-400",  Icon: Mic,        labelKey: "academy.catProduction" },
 "tiktok-growth":    { gradient: "from-green-500/30 via-emerald-600/10 to-black/40", iconColor: "text-green-400",  Icon: TrendingUp, labelKey: "academy.catGrowth" },
 "youtube-shorts":   { gradient: "from-green-500/30 via-emerald-600/10 to-black/40", iconColor: "text-green-400",  Icon: TrendingUp, labelKey: "academy.catGrowth" },
 "monetization":     { gradient: "from-yellow-500/30 via-primary/10 to-black/40",     iconColor: "text-primary",   Icon: Coins,      labelKey: "academy.catMonetization" },
 "branding":         { gradient: "from-purple-500/30 via-violet-600/10 to-black/40", iconColor: "text-purple-400", Icon: Palette,    labelKey: "academy.catBranding" },
 "content-systems":  { gradient: "from-amber-500/30 via-amber-600/10 to-black/40",   iconColor: "text-amber-400",  Icon: Workflow,   labelKey: "academy.catProduction" },
};

const PLATFORM_OPTS = [
 { key: "youtube", label: "YouTube" },
 { key: "tiktok", label: "TikTok" },
 { key: "instagram", label: "Instagram" },
 { key: "twitch", label: "Twitch" },
 { key: "x", label: "X" },
];

const LEVEL_OPTS: { key: AcademyLevel; blurbKey: string }[] = [
 { key: "beginner", blurbKey: "academy.levelBlurbs.beginner" },
 { key: "intermediate", blurbKey: "academy.levelBlurbs.intermediate" },
 { key: "advanced", blurbKey: "academy.levelBlurbs.advanced" },
];

const inputClass =
 "w-full rounded-xl border border-white/10 bg-black/60 px-4 py-3 text-sm text-white placeholder:text-white/50 outline-none transition focus:border-primary/60 focus:ring-1 focus:ring-primary/40";

/* Every Academy AI rail costs 100 VB (registry-priced for all three
   endpoints), so the spend rides confirmedFetch — the CreditConfirm
   popup shows the price and a cancel sends nothing and charges
   nothing, exactly like the World Academy Desk (Stack 50 Wave 6
   A6-03). confirmedFetch attaches the auth token itself. A cancel
   resolves null; the callers below return quietly on it. */
async function postAcademy<T>(path: string, body: unknown, fetchImpl: FetchImpl): Promise<T | null> {
 const res = await fetchImpl(path, {
 method: "POST",
 headers: { "Content-Type": "application/json" },
 body: JSON.stringify(body),
 });
 if (res === null) return null; /* member cancelled the spend confirmation */
 const data = (await res.json().catch(() => ({}))) as T & { error?: string; message?: string };
 if (res.status === 402 || data.error === "out_of_credits") {
 throw new Error("__OUT_OF_CREDITS__");
 }
 if (!res.ok) {
 throw new Error(apiErrorMessage(data, "__REQUEST_FAILED__"));
 }
 return data;
}

function AcademyMain() {
 const isLight = useIsLightTheme();
 const { t } = useTranslation();
 usePageTitle(t("academy.pageTitle"), t("academy.pageDescription"));
 const { user, refreshProfile } = useAuth();
 const { confirmedFetch } = useConfirmedApi();

 /* navigation: catalog → course detail */
 const [selectedCourseId, setSelectedCourseId] = useState<string | null>(null);
 const selectedCourse = selectedCourseId ? getAcademyCourse(selectedCourseId) ?? null : null;

 /* progress + cached lessons */
 const [progress, setProgress] = useState<ProgressMap>(() => loadJson(PROGRESS_KEY, {}));
 const [lessonCache, setLessonCache] = useState<LessonCache>(() => loadJson(LESSON_CACHE_KEY, {}));

 useEffect(() => { saveJson(PROGRESS_KEY, progress); }, [progress]);
 useEffect(() => { saveJson(LESSON_CACHE_KEY, lessonCache); }, [lessonCache]);

 /* learning path generator */
 const [goals, setGoals] = useState("");
 const [niche, setNiche] = useState("Music");
 const [level, setLevel] = useState<AcademyLevel>("beginner");
 const [platforms, setPlatforms] = useState<string[]>(["tiktok", "youtube"]);
 const [hours, setHours] = useState("5");
 const [learningPath, setLearningPath] = useState<LearningPath | null>(null);
 const [pathLoading, setPathLoading] = useState(false);

 /* lesson generation */
 const [activeLessonKey, setActiveLessonKey] = useState<string | null>(null);
 const [lessonLoading, setLessonLoading] = useState(false);

 /* ask the coach */
 const [coachThreads, setCoachThreads] = useState<Record<string, CoachMessage[]>>({});
 const [coachInput, setCoachInput] = useState("");
 const [coachLoading, setCoachLoading] = useState(false);

 /* shared */
 const [error, setError] = useState<string | null>(null);
 const [outOfCredits, setOutOfCredits] = useState(false);

 function handleOutOfCredits() {
 setOutOfCredits(true);
 refreshProfile();
 }

 function handleError(err: unknown) {
 if (err instanceof Error && err.message === "__OUT_OF_CREDITS__") {
 handleOutOfCredits();
 } else if (err instanceof Error && err.message === "__REQUEST_FAILED__") {
 setError(t("academy.errorRequestFailed"));
 } else {
 setError(plainErrorText(err, t("academy.errorGeneric")));
 }
 }

 function togglePlatform(key: string) {
 setPlatforms((prev) => (prev.includes(key) ? prev.filter((p) => p !== key) : [...prev, key]));
 }

 /* ── AI learning path ─────────────────────────────────────────────── */
 async function buildLearningPath() {
 if (pathLoading || !user) return;
 if (goals.trim().length < 4) {
 setError(t("academy.errorGoalFirst"));
 return;
 }
 if (platforms.length === 0) {
 setError(t("academy.errorPickPlatform"));
 return;
 }
 setPathLoading(true);
 setError(null);
 setOutOfCredits(false);
 try {
 const data = await postAcademy<LearningPath>("/api/academy/learning-path", {
 goals: goals.trim().slice(0, 500),
 niche: niche.trim().slice(0, 120) || "General",
 level,
 platforms,
 hoursPerWeek: Math.max(1, Math.min(80, parseInt(hours, 10) || 5)),
 }, confirmedFetch);
 if (!data) return; /* member cancelled the spend confirmation */
 if (!data.path || data.path.length === 0 || !data.firstStep) {
 throw new Error(t("academy.errorPathEmpty"));
 }
 setLearningPath(data);
 refreshProfile();
 setTimeout(() => {
 document.getElementById("learning-path-results")?.scrollIntoView({ behavior: "smooth", block: "nearest" });
 }, 100);
 } catch (err) {
 handleError(err);
 } finally {
 setPathLoading(false);
 }
 }

 /* ── AI lesson content ────────────────────────────────────────────── */
 async function openLesson(course: AcademyCourse, lessonId: string) {
 const key = `${course.id}:${lessonId}`;
 setActiveLessonKey(key);
 setError(null);
 setOutOfCredits(false);
 if (lessonCache[key]) return; /* already generated — free re-read */
 if (!user) return;
 setLessonLoading(true);
 try {
 const data = await postAcademy<{ lesson: GeneratedLesson }>("/api/academy/lesson", {
 courseId: course.id,
 lessonId,
 }, confirmedFetch);
 if (!data) { setActiveLessonKey(null); return; } /* cancelled — close the empty lesson slot, as the World desk does */
 if (!data.lesson || !data.lesson.sections?.length) {
 throw new Error(t("academy.errorLessonEmpty"));
 }
 setLessonCache((prev) => ({ ...prev, [key]: data.lesson }));
 refreshProfile();
 } catch (err) {
 handleError(err);
 } finally {
 setLessonLoading(false);
 }
 }

 function markLessonDone(courseId: string, lessonId: string, done: boolean) {
 setProgress((prev) => ({
 ...prev,
 [courseId]: { ...(prev[courseId] ?? {}), [lessonId]: done },
 }));
 }

 /* ── Ask the coach ────────────────────────────────────────────────── */
 async function askCoach(course: AcademyCourse) {
 if (coachLoading || !user) return;
 const question = coachInput.trim();
 if (question.length < 4) {
 setError(t("academy.errorAskQuestion"));
 return;
 }
 setCoachLoading(true);
 setError(null);
 setOutOfCredits(false);
 const thread = coachThreads[course.id] ?? [];
 setCoachThreads((prev) => ({ ...prev, [course.id]: [...thread, { role: "user", text: question }] }));
 setCoachInput("");
 try {
 const data = await postAcademy<{ answer: string }>("/api/academy/ask", {
 courseId: course.id,
 question: question.slice(0, 1000),
 }, confirmedFetch);
 if (!data) return; /* member cancelled the spend confirmation */
 if (!data.answer) throw new Error(t("academy.errorCoachEmpty"));
 setCoachThreads((prev) => ({
 ...prev,
 [course.id]: [...(prev[course.id] ?? []), { role: "coach", text: data.answer }],
 }));
 refreshProfile();
 } catch (err) {
 handleError(err);
 } finally {
 setCoachLoading(false);
 }
 }

 const activeLesson: GeneratedLesson | null = activeLessonKey ? lessonCache[activeLessonKey] ?? null : null;

 const courseProgress = useMemo(() => {
 const out: Record<string, { done: number; total: number }> = {};
 for (const c of ACADEMY_COURSES) {
 const done = c.lessons.filter((l) => progress[c.id]?.[l.id]).length;
 out[c.id] = { done, total: c.lessons.length };
 }
 return out;
 }, [progress]);

 return (
 <div className="bg-black text-white">

 <main className="relative mx-auto max-w-5xl px-5 pb-24 pt-14 md:pt-20">
 {/* glow */}
 <div className="pointer-events-none absolute inset-x-0 top-0 flex justify-center" aria-hidden="true">
 <div className="h-[280px] w-[560px] rounded-full bg-yellow-600/10 blur-[110px]" />
 </div>

 {selectedCourse ? (
 <CourseDetail
 course={selectedCourse}
 progress={progress[selectedCourse.id] ?? {}}
 lessonCache={lessonCache}
 activeLesson={activeLesson}
 activeLessonKey={activeLessonKey}
 lessonLoading={lessonLoading}
 coachThreads={coachThreads[selectedCourse.id] ?? []}
 coachInput={coachInput}
 coachLoading={coachLoading}
 user={user}
 error={error}
 outOfCredits={outOfCredits}
 onBack={() => { setSelectedCourseId(null); setActiveLessonKey(null); setError(null); }}
 onOpenLesson={(lessonId) => openLesson(selectedCourse, lessonId)}
 onCloseLesson={() => setActiveLessonKey(null)}
 onToggleDone={(lessonId, done) => markLessonDone(selectedCourse.id, lessonId, done)}
 onCoachInput={setCoachInput}
 onAskCoach={() => askCoach(selectedCourse)}
 />
 ) : (
 <>
 {/* hero */}
 <div className="relative text-center">
 <p className="mb-3 inline-flex items-center gap-1.5 rounded-full border border-primary/40 bg-primary/10 px-3 py-1 text-[11px] font-black uppercase tracking-widest text-primary">
 <GraduationCap className="h-3 w-3" aria-hidden="true" /> {t("academy.heroEyebrow")}
 </p>
 <h1 className="font-display text-4xl font-black tracking-tight md:text-5xl">
 {t("academy.heroTitleStart")} <span className="text-primary">{t("academy.heroTitleAccent")}</span>
 </h1>
 <p className="mx-auto mt-4 max-w-xl text-[15px] leading-relaxed text-white/55">
 {t("academy.heroSubtitle")}
 </p>
 </div>

 {/* ── AI LEARNING PATH ─────────────────────────────────── */}
 <div className={`${isLight ? "relative mt-10 overflow-hidden rounded-3xl border border-primary/25 bg-gradient-to-b from-[#F7ECD2] to-[#FCF7EA] p-6 md:p-10" : "relative mt-10 overflow-hidden rounded-3xl border border-primary/25 bg-gradient-to-b from-[#14100a] to-[#0d0a04] p-6 md:p-10"}`}>
 <p className="flex items-center gap-1.5 text-[11px] font-bold uppercase tracking-widest text-primary/80">
 <Sparkles className="h-3.5 w-3.5" aria-hidden="true" /> {t("academy.pathBadge", { credits: CREDIT_COST })}
 </p>
 <h2 className="mt-2 font-display text-2xl font-black">{t("academy.pathTitle")}</h2>
 <p className="mt-1.5 text-sm text-white/50">
 {t("academy.pathDescription")}
 </p>

 <p className="mb-2 mt-6 text-[11px] font-bold uppercase tracking-widest text-white/50">{t("academy.goalLabel")}</p>
 <input aria-label={t("academy.goalPlaceholder")}
 value={goals}
 onChange={(e) => setGoals(e.target.value)}
 maxLength={500}
 placeholder={t("academy.goalPlaceholder")}
 className={inputClass}
 />

 <div className="mt-5 grid gap-5 sm:grid-cols-2">
 <div>
 <p className="mb-2 text-[11px] font-bold uppercase tracking-widest text-white/50">{t("academy.nicheLabel")}</p>
 <input aria-label={t("academy.nichePlaceholder")}
 value={niche}
 onChange={(e) => setNiche(e.target.value)}
 maxLength={120}
 placeholder={t("academy.nichePlaceholder")}
 className={inputClass}
 />
 </div>
 <div data-min-stars="3">
 <p className="mb-2 text-[11px] font-bold uppercase tracking-widest text-white/50">{t("academy.hoursLabel")}</p>
 <input aria-label={t("academy.hoursPlaceholder")}
 value={hours}
 onChange={(e) => setHours(e.target.value.replace(/[^0-9]/g, "").slice(0, 2))}
 inputMode="numeric"
 placeholder={t("academy.hoursPlaceholder")}
 className={inputClass}
 />
 </div>
 </div>

 <p data-min-stars="2" className="mb-2 mt-5 text-[11px] font-bold uppercase tracking-widest text-white/50">{t("academy.levelLabel")}</p>
 <div data-min-stars="2" className="grid gap-2.5 sm:grid-cols-3">
 {LEVEL_OPTS.map((l) => {
 const selected = level === l.key;
 return (
 <button
 key={l.key}
 onClick={() => setLevel(l.key)}
 className={`rounded-2xl border p-3.5 text-left transition ${
 selected
 ? "border-primary bg-primary/10 shadow-[0_0_16px_rgba(212,175,55,0.2)]"
 : "border-white/10 bg-white/[0.03] hover:border-primary/40"
 }`}
 >
 <span className={`block text-sm font-bold ${selected ? "text-white" : "text-white/70"}`}>{t(LEVEL_META[l.key].labelKey)}</span>
 <span className="block text-[11px] text-white/50">{t(l.blurbKey)}</span>
 </button>
 );
 })}
 </div>

 <p className="mb-2 mt-5 text-[11px] font-bold uppercase tracking-widest text-white/50">{t("academy.platformsLabel")}</p>
 <div className="flex flex-wrap gap-2">
 {PLATFORM_OPTS.map((p) => {
 const selected = platforms.includes(p.key);
 return (
 <button
 key={p.key}
 onClick={() => togglePlatform(p.key)}
 className={`rounded-full px-4 py-2 text-sm font-semibold transition ${
 selected
 ? "bg-primary text-black shadow-[0_0_16px_rgba(212,175,55,0.3)]"
 : "border border-white/10 bg-white/[0.03] text-white/60 hover:border-primary/40 hover:text-white"
 }`}
 >
 {p.label}
 </button>
 );
 })}
 </div>

 <div className="mt-7 text-center">
 {user ? (
 <button
 onClick={buildLearningPath}
 disabled={pathLoading}
 className="inline-flex items-center gap-2 rounded-2xl bg-gradient-to-br from-[#f5d67b] via-primary to-[#8a6d1f] px-8 py-4 text-lg font-black text-black shadow-[0_4px_28px_rgba(212,175,55,0.4)] transition hover:scale-[1.03] active:scale-95 disabled:opacity-50"
 >
 {pathLoading ? (
 <Loader2 className="h-6 w-6 animate-spin" aria-hidden="true" />
 ) : (
 <Sparkles className="h-6 w-6" aria-hidden="true" />
 )}
 {pathLoading ? t("academy.buildingPath") : t("academy.buildPath")}
 </button>
 ) : (
 <Link
 href="/login"
 className="inline-flex items-center gap-2 rounded-2xl border border-primary/50 bg-primary/10 px-8 py-4 text-lg font-bold text-primary transition hover:bg-primary hover:text-black"
 >
 <Sparkles className="h-6 w-6" aria-hidden="true" />
 {t("academy.signInToBuild")}
 <ArrowRight className="h-5 w-5" aria-hidden="true" />
 </Link>
 )}
 <p className="mt-2.5 text-xs text-white/50">{t("academy.pathCostNote", { credits: CREDIT_COST })}</p>
 </div>

 {outOfCredits && <div className="mx-auto mt-4 max-w-md"><OutOfCredits /></div>}
 {error && !outOfCredits && (
 <p role="alert" className="mx-auto mt-4 max-w-md rounded-xl border border-red-500/30 bg-red-500/10 px-4 py-3 text-sm text-red-300">
 {error}
 </p>
 )}

 {/* path results */}
 {learningPath && (
 <div id="learning-path-results" className="mt-8 border-t border-white/10 pt-8">
 <p className="mb-4 flex items-center gap-1.5 text-[11px] font-bold uppercase tracking-widest text-primary/80">
 <Target className="h-3.5 w-3.5" aria-hidden="true" /> {t("academy.yourPath")}
 </p>
 <div className="grid gap-3">
 {learningPath.path.map((item) => (
 <button
 key={item.courseId}
 onClick={() => setSelectedCourseId(item.courseId)}
 className="flex items-center gap-4 rounded-2xl border border-primary/25 bg-primary/[0.06] p-4 text-left transition hover:border-primary/60"
 >
 <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-full bg-primary/15 text-sm font-black text-primary">
 {item.order}
 </span>
 <span className="min-w-0 flex-1">
 <span className="block truncate text-[15px] font-bold text-white">{item.title}</span>
 <span className="block truncate text-sm text-white/50">{item.why}</span>
 </span>
 <ChevronRight className="h-5 w-5 shrink-0 text-primary/60" aria-hidden="true" />
 </button>
 ))}
 </div>

 {learningPath.weeklyPlan.length > 0 && (
 <>
 <p className="mb-3 mt-7 flex items-center gap-1.5 text-[11px] font-bold uppercase tracking-widest text-primary/80">
 <CalendarDays className="h-3.5 w-3.5" aria-hidden="true" /> {t("academy.next4Weeks")}
 </p>
 <div className="grid gap-2.5 sm:grid-cols-2">
 {learningPath.weeklyPlan.map((w, i) => (
 <div key={i} className="rounded-2xl border border-white/10 bg-white/[0.03] p-4">
 <p className="text-[11px] font-bold uppercase tracking-widest text-white/50">{t("academy.week", { n: i + 1 })}</p>
 <p className="mt-1 text-sm leading-relaxed text-white/85">{w}</p>
 </div>
 ))}
 </div>
 </>
 )}

 <div className="mt-6 rounded-2xl border border-primary/40 bg-primary/[0.08] p-5">
 <p className="flex items-center gap-1.5 text-[11px] font-bold uppercase tracking-widest text-primary">
 <Zap className="h-3.5 w-3.5" aria-hidden="true" /> {t("academy.firstStep")}
 </p>
 <p className="mt-2 text-[15px] font-semibold leading-relaxed text-white">{learningPath.firstStep}</p>
 </div>
 </div>
 )}
 </div>

 {/* ── COURSE CATALOG ───────────────────────────────────── */}
 <div className="relative mt-12">
 <p className="mb-1 flex items-center gap-1.5 text-[11px] font-bold uppercase tracking-widest text-primary/80">
 <BookOpen className="h-3.5 w-3.5" aria-hidden="true" /> {t("academy.catalogBadge")}
 </p>
 <h2 className="font-display text-2xl font-black">{t("academy.catalogTitle")}</h2>
 <div className="mt-5 grid gap-4 sm:grid-cols-2">
 {ACADEMY_COURSES.map((course) => {
 const prog = courseProgress[course.id] ?? { done: 0, total: course.lessons.length };
 const pct = prog.total > 0 ? Math.round((prog.done / prog.total) * 100) : 0;
 const badge = LEVEL_META[course.level];
 const visuals = COURSE_VISUALS[course.id] ?? COURSE_VISUALS["video-production"];
 const { Icon: CatIcon } = visuals;
 return (
 <button
 key={course.id}
 onClick={() => { setSelectedCourseId(course.id); setActiveLessonKey(null); setError(null); window.scrollTo({ top: 0 }); }}
 className={`group overflow-hidden rounded-3xl border text-left transition hover:-translate-y-1 ${isLight ? "border-[#C9A84C]/40 bg-gradient-to-b from-[#FCF7EA] to-[#F4E7C3] shadow-[0_10px_30px_rgba(122,90,18,0.12)] hover:border-[#C9A84C]/70 hover:shadow-[0_16px_48px_rgba(122,90,18,0.25)]" : "border-primary/25 bg-gradient-to-b from-[#14100a] to-[#0d0a04] hover:border-primary/50 hover:shadow-[0_16px_48px_rgba(0,0,0,0.6)]"}`}
 >
 {/* ── Visual header: per-category gradient banner + watermark icon ── */}
 <div className={`relative h-24 overflow-hidden bg-gradient-to-br md:h-28 ${visuals.gradient}`}>
 <div className="absolute -bottom-7 -right-4 text-white/[0.08] [&>svg]:h-24 [&>svg]:w-24 md:[&>svg]:h-28 md:[&>svg]:w-28">
 <CatIcon aria-hidden="true" />
 </div>
 <div className="pointer-events-none absolute inset-0 bg-gradient-to-t from-black/60 via-transparent to-transparent" />
 <span className={`absolute bottom-3 left-4 inline-flex items-center gap-1.5 text-[10px] font-black uppercase tracking-widest ${visuals.iconColor}`}>
 <CatIcon className="h-3.5 w-3.5" aria-hidden="true" />
 {t(visuals.labelKey)}
 </span>
 <span className={`absolute right-4 top-3 rounded-full border px-3 py-1 text-[11px] font-bold backdrop-blur-sm ${isLight ? badge.clsLight : badge.cls}`}>
 {t(badge.labelKey)}
 </span>
 </div>
 <div className="p-6">
 <div className="flex items-start justify-between gap-3">
 <span className="flex items-center gap-1 text-[11px] text-white/50">
 <Clock className="h-3 w-3" aria-hidden="true" /> {course.duration}
 </span>
 </div>
 <h3 className="mt-1 font-display text-xl font-black text-white group-hover:text-primary">
 {course.title}
 </h3>
 <p className="mt-1 text-sm font-semibold text-primary/70">{course.tagline}</p>
 <p className="mt-2 text-sm leading-relaxed text-white/50">{course.description}</p>
 {prog.done > 0 && (
 <div className="mt-4">
 <div className={`h-1.5 overflow-hidden rounded-full ${isLight ? "bg-[#C9A84C]/25" : "bg-white/10"}`}>
 <div
 className="h-full rounded-full bg-gradient-to-r from-primary to-[#f5d67b]"
 style={{ width: `${pct}%` }}
 />
 </div>
 <p className="mt-1.5 text-[11px] text-white/50">
 {t("academy.lessonsComplete", { done: prog.done, total: prog.total })}
 </p>
 </div>
 )}
 <p className="mt-4 inline-flex items-center gap-1 text-sm font-bold text-primary">
 {prog.done > 0 ? t("academy.continueCourse") : t("academy.startCourse")}
 <ArrowRight className="h-4 w-4 transition group-hover:translate-x-1" aria-hidden="true" />
 </p>
 </div>
 </button>
 );
 })}
 </div>
 </div>
 </>
 )}
 </main>


 </div>
 );
}

/* ─── Course detail view ──────────────────────────────────────────────── */

interface CourseDetailProps {
 course: AcademyCourse;
 progress: Record<string, boolean>;
 lessonCache: LessonCache;
 activeLesson: GeneratedLesson | null;
 activeLessonKey: string | null;
 lessonLoading: boolean;
 coachThreads: CoachMessage[];
 coachInput: string;
 coachLoading: boolean;
 user: unknown;
 error: string | null;
 outOfCredits: boolean;
 onBack: () => void;
 onOpenLesson: (lessonId: string) => void;
 onCloseLesson: () => void;
 onToggleDone: (lessonId: string, done: boolean) => void;
 onCoachInput: (v: string) => void;
 onAskCoach: () => void;
}

function CourseDetail(props: CourseDetailProps) {
 const isLight = useIsLightTheme();
 const {
 course, progress, lessonCache, activeLesson, activeLessonKey, lessonLoading,
 coachThreads, coachInput, coachLoading, user, error, outOfCredits,
 onBack, onOpenLesson, onCloseLesson, onToggleDone, onCoachInput, onAskCoach,
 } = props;
 const { t } = useTranslation();
 const badge = LEVEL_META[course.level];
 const doneCount = course.lessons.filter((l) => progress[l.id]).length;

 return (
 <div className="relative">
 <button
 onClick={onBack}
 className="mb-6 inline-flex items-center gap-1.5 text-sm font-semibold text-white/50 transition hover:text-primary"
 >
 <ArrowLeft className="h-4 w-4" aria-hidden="true" /> {t("academy.allCourses")}
 </button>

 <div className="flex flex-wrap items-center gap-3">
 <span className={`rounded-full border px-3 py-1 text-[11px] font-bold ${isLight ? badge.clsLight : badge.cls}`}>{t(badge.labelKey)}</span>
 <span className="flex items-center gap-1 text-xs text-white/50">
 <Clock className="h-3 w-3" aria-hidden="true" /> {course.duration}
 </span>
 {doneCount > 0 && (
 <span className="text-xs font-semibold text-primary">
 {t("academy.courseComplete", { done: doneCount, total: course.lessons.length })}
 </span>
 )}
 </div>
 <h1 className="mt-3 font-display text-3xl font-black tracking-tight md:text-4xl">
 {course.title}
 </h1>
 <p className="mt-2 max-w-2xl text-[15px] leading-relaxed text-white/55">{course.description}</p>

 {outOfCredits && <div className="mx-auto mt-4 max-w-md"><OutOfCredits /></div>}
 {error && !outOfCredits && (
 <p role="alert" className={`mt-4 max-w-md rounded-xl border px-4 py-3 text-sm ${isLight ? "border-red-600/30 bg-red-500/10 text-red-700" : "border-red-500/30 bg-red-500/10 text-red-300"}`}>
 {error}
 </p>
 )}

 {/* lessons */}
 <p className="mb-4 mt-10 flex items-center gap-1.5 text-[11px] font-bold uppercase tracking-widest text-primary/80">
 <Play className="h-3.5 w-3.5" aria-hidden="true" /> {t("academy.lessonsHeader", { credits: CREDIT_COST })}
 </p>
 <div className="grid gap-3">
 {course.lessons.map((lesson, i) => {
 const key = `${course.id}:${lesson.id}`;
 const done = !!progress[lesson.id];
 const isActive = activeLessonKey === key;
 const cached = !!lessonCache[key];
 return (
 <div
 key={lesson.id}
 className={`overflow-hidden rounded-2xl border transition ${
 isActive ? (isLight ? "border-[#C9A84C] bg-[#F7ECD2] shadow-[0_0_0_1px_#C9A84C,0_10px_28px_rgba(201,168,76,0.22)]" : "border-primary bg-primary/[0.16] shadow-[0_0_0_1px_rgba(212,175,55,0.55)]") : "border-primary/25 bg-gradient-to-b from-[#14100a] to-[#0d0a04]"
 }`}
 >
 <div className="flex items-center gap-3.5 p-4">
 <button
 onClick={() => onToggleDone(lesson.id, !done)}
 aria-label={done ? t("academy.markIncomplete", { title: lesson.title }) : t("academy.markComplete", { title: lesson.title })}
 className="shrink-0"
 >
 {done
 ? <CheckCircle2 className="h-6 w-6 text-primary" aria-hidden="true" />
 : <Circle className="h-6 w-6 text-white/50 transition hover:text-primary/70" aria-hidden="true" />}
 </button>
 <button onClick={() => onOpenLesson(lesson.id)} className="min-w-0 flex-1 text-left">
 <p className="flex items-center gap-2 text-[15px] font-bold text-white">
 <span className="text-white/50">{String(i + 1).padStart(2, "0")}</span>
 {lesson.title}
 </p>
 <p className="mt-0.5 truncate text-sm text-white/50">{lesson.summary}</p>
 </button>
 <span className="hidden shrink-0 text-[11px] text-white/50 sm:block">{t("academy.lessonMinutes", { minutes: lesson.minutes })}</span>
 <button
 onClick={() => onOpenLesson(lesson.id)}
 className={`shrink-0 rounded-full px-4 py-2 text-xs font-bold transition ${
 cached
 ? "border border-primary/40 text-primary hover:bg-primary hover:text-black"
 : "bg-primary text-black hover:brightness-110"
 }`}
 >
 {cached ? t("academy.readLesson") : t("academy.learnLesson", { credits: CREDIT_COST })}
 </button>
 </div>

 {isActive && (
 <div className="border-t border-white/10 p-5 md:p-6">
 {lessonLoading && !activeLesson ? (
 <p className="flex items-center gap-2 text-sm text-white/50">
 <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />
 {t("academy.preparingLesson")}
 </p>
 ) : activeLesson ? (
 <div>
 {activeLesson.sections.map((s, si) => (
 <div key={si} className={si > 0 ? "mt-5" : ""}>
 <h4 className="font-display text-lg font-black text-primary">{s.heading}</h4>
 <p className="mt-1.5 text-[15px] leading-relaxed text-white/80">{s.body}</p>
 </div>
 ))}
 {activeLesson.takeaways.length > 0 && (
 <div className={`mt-6 rounded-2xl border p-4 ${isLight ? "border-[#C9A84C]/40 bg-gradient-to-b from-[#FCF7EA] to-[#F4E7C3]" : "border-primary/25 bg-gradient-to-b from-[#14100a] to-[#0d0a04]"}`}>
 <p className="flex items-center gap-1.5 text-[11px] font-bold uppercase tracking-widest text-white/50">
 <Lightbulb className="h-3.5 w-3.5" aria-hidden="true" /> {t("academy.keyTakeaways")}
 </p>
 <ul className="mt-2.5 space-y-1.5">
 {activeLesson.takeaways.map((t, ti) => (
 <li key={ti} className="flex items-start gap-2 text-sm text-white/75">
 <span className="mt-1.5 h-1.5 w-1.5 shrink-0 rounded-full bg-primary" aria-hidden="true" />
 {t}
 </li>
 ))}
 </ul>
 </div>
 )}
 <div className="mt-4 rounded-2xl border border-primary/40 bg-primary/[0.08] p-4">
 <p className="flex items-center gap-1.5 text-[11px] font-bold uppercase tracking-widest text-primary">
 <Zap className="h-3.5 w-3.5" aria-hidden="true" /> {t("academy.doItToday")}
 </p>
 <p className="mt-1.5 text-[15px] font-semibold leading-relaxed text-white">
 {activeLesson.actionStep}
 </p>
 </div>
 <div className="mt-5 flex items-center justify-between">
 <button
 onClick={onCloseLesson}
 className="text-sm font-semibold text-white/50 transition hover:text-white"
 >
 {t("academy.closeLesson")}
 </button>
 {!done && (
 <button
 onClick={() => onToggleDone(lesson.id, true)}
 className="inline-flex items-center gap-1.5 rounded-full bg-primary px-5 py-2.5 text-sm font-bold text-black transition hover:brightness-110"
 >
 <CheckCircle2 className="h-4 w-4" aria-hidden="true" />
 {t("academy.markCompleteBtn")}
 </button>
 )}
 </div>
 </div>
 ) : !user ? (
 <p className="text-sm text-white/50">
 <Link href="/login" className="font-semibold text-primary hover:underline">{t("academy.signIn")}</Link>
 {" "}{t("academy.signInToGenerate", { credits: CREDIT_COST })}.
 </p>
 ) : null}
 </div>
 )}
 </div>
 );
 })}
 </div>

 {/* ask the coach */}
 <div className={`${isLight ? "mt-12 overflow-hidden rounded-3xl border border-primary/25 bg-gradient-to-b from-[#F7ECD2] to-[#FCF7EA] p-6 md:p-8" : "mt-12 overflow-hidden rounded-3xl border border-primary/25 bg-gradient-to-b from-[#14100a] to-[#0d0a04] p-6 md:p-8"}`}>
 <p className="flex items-center gap-1.5 text-[11px] font-bold uppercase tracking-widest text-primary/80">
 <MessageCircleQuestion className="h-3.5 w-3.5" aria-hidden="true" /> {t("academy.coachHeader", { credits: CREDIT_COST })}
 </p>
 <h3 className="mt-2 font-display text-xl font-black">{t("academy.stuckOn", { title: course.title })}</h3>
 <p className="mt-1 text-sm text-white/50">
 {t("academy.coachDescription")}
 </p>

 <div className="mt-5 space-y-3">
 {coachThreads.map((m, i) => (
 <div
 key={i}
 className={`max-w-[85%] rounded-2xl px-4 py-3 text-sm leading-relaxed ${
 m.role === "user"
 ? "ml-auto bg-primary/15 text-white"
 : "border border-white/10 bg-white/[0.04] text-white/85"
 }`}
 >
 {m.role === "coach" && (
 <p className="mb-1 text-[11px] font-bold uppercase tracking-widest text-primary/70">{t("academy.coachRole")}</p>
 )}
 <p className="whitespace-pre-wrap">{m.text}</p>
 </div>
 ))}
 {coachLoading && (
 <p className="flex items-center gap-2 text-sm text-white/50">
 <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" /> {t("academy.coachThinking")}
 </p>
 )}
 </div>

 <div className="mt-4 flex gap-2">
 <input aria-label={t("academy.askPlaceholder", { title: course.title.toLowerCase() })}
 value={coachInput}
 onChange={(e) => onCoachInput(e.target.value)}
 onKeyDown={(e) => { if (e.key === "Enter") onAskCoach(); }}
 maxLength={1000}
 placeholder={t("academy.askPlaceholder", { title: course.title.toLowerCase() })}
 disabled={coachLoading}
 className={inputClass}
 />
 <button
 onClick={onAskCoach}
 disabled={coachLoading || !coachInput.trim()}
 aria-label={t("academy.askCoachAria")}
 className="flex shrink-0 items-center justify-center rounded-xl bg-primary px-5 text-black transition hover:brightness-110 disabled:opacity-40"
 >
 {coachLoading ? (
 <Loader2 className="h-5 w-5 animate-spin" aria-hidden="true" />
 ) : (
 <Send className="h-5 w-5" aria-hidden="true" />
 )}
 </button>
 </div>
 {!user && (
 <p className="mt-3 text-sm text-white/50">
 <Link href="/login" className="font-semibold text-primary hover:underline">{t("academy.signIn")}</Link>
 {" "}{t("academy.signInToAsk")}.
 </p>
 )}
 </div>
 </div>
 );
}

/* ─── Tabbed wrapper ─── */
/* Phase 2 bookmark shim: Copyright, LLC Guide and Community Manager
   are real routes now — old /academy?tab= bookmarks land there. */
const MOVED_ACADEMY_TABS: Record<string, string> = {
  copyright: "/copyright",
  llc: "/llc-guide",
  community: "/community",
};

export default function CreatorAcademy() {
  const { t } = useTranslation();
  const [, setLocation] = useLocation();
  useEffect(() => {
    try {
      const params = new URLSearchParams(window.location.search);
      const dest = MOVED_ACADEMY_TABS[params.get("tab") ?? ""];
      if (dest) {
        params.delete("tab");
        const qs = params.toString();
        setLocation(qs ? `${dest}?${qs}` : dest, { replace: true });
      }
    } catch { /* non-browser — ignore */ }
  }, [setLocation]);
  const [tab, setTab] = useState<AcademyTab>(() => {
    try {
      const q = new URLSearchParams(window.location.search).get("tab");
      if (q === "guides" || q === "tutorials" || q === "courses") return q;
    } catch { /* non-browser — ignore */ }
    return "academy";
  });

  const TABS: Array<{ key: AcademyTab; label: string }> = [
    { key: "academy", label: t("academy.tabAcademy", { defaultValue: "Academy" }) },
    { key: "tutorials", label: t("academy.tabTutorials", { defaultValue: "How-To Videos" }) },
    { key: "guides", label: t("academy.tabGuides", { defaultValue: "Guides" }) },
    { key: "courses", label: t("academy.tabCourses", { defaultValue: "My Courses" }) },
  ];

  return (
    <div className="bg-black text-white">
      <div className="mx-auto max-w-5xl px-4 pt-8">
        <div className="flex flex-wrap justify-center gap-2 border-b border-white/[0.08] pb-4">
          {TABS.map(({ key, label }) => (
            <button
              key={key}
              type="button"
              onClick={() => setTab(key)}
              className={`rounded-xl px-5 py-2.5 text-sm font-bold transition ${
                tab === key
                  ? "bg-gradient-to-br from-[#f7dd7f] to-[#C9A84C] text-black"
                  : "text-white/50 hover:text-white/80 border border-white/10 hover:border-white/25"
              }`}
            >
              {label}
            </button>
          ))}
        </div>
      </div>
      {tab === "academy" ? <AcademyMain /> : tab === "tutorials" ? <TutorialsPanel /> : tab === "courses" ? <MyCoursesPanel /> : <Guides />}
    </div>
  );
}
