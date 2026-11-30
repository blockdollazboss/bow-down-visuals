import { plainErrorText } from "../../lib/api-error";
import { useCallback, useEffect, useState } from "react";
import { Link } from "wouter";
import {
  GraduationCap, Loader2, Plus, Trash2, ArrowUp, ArrowDown, Eye, EyeOff,
  AlertCircle, CheckCircle2,
} from "lucide-react";
import { useAuth } from "@/contexts/AuthContext";
import { useIsLightTheme } from "@/hooks/use-is-light-theme";
import { useTranslation } from "react-i18next";
import {
  fetchCreatedCourses,
  createCourse,
  updateCourse,
  fetchCreatedCurriculum,
  replaceCurriculum,
  usd,
  type CourseProduct,
  type CurriculumSectionInput,
} from "@/lib/courses";

/* ─── Course Builder — docked in the seller Store Dashboard ────────────
   Sell lessons, not just videos: a course is a store product with a
   curriculum. The creator sets the price (typed here — nothing ever
   suggests or defaults it), builds sections of ordered lessons
   (video lessons point at their own published videos by ID; text
   lessons carry the lesson text; either can carry one attachment and
   a drip day), and publishes/unpublishes on the store rail. Buyers
   check out exactly like any other product in this dashboard. */

interface DraftLesson {
  title: string;
  kind: "video" | "text";
  videoId: string;
  body: string;
  attachmentTitle: string;
  attachmentUrl: string;
  dripDayOffset: number;
  isPreview: boolean;
}
interface DraftSection { title: string; lessons: DraftLesson[] }

const emptyLesson = (): DraftLesson => ({
  title: "", kind: "video", videoId: "", body: "",
  attachmentTitle: "", attachmentUrl: "", dripDayOffset: 0, isPreview: false,
});

export default function CourseBuilderPanel() {
  const isLight = useIsLightTheme();
  const { getAccessToken } = useAuth();
  const { t } = useTranslation();
  const [courses, setCourses] = useState<CourseProduct[] | null>(null);
  const [notLive, setNotLive] = useState(false);
  const [err, setErr] = useState("");
  const [notice, setNotice] = useState("");
  const [busy, setBusy] = useState<string | null>(null);

  /* create form */
  const [title, setTitle] = useState("");
  const [description, setDescription] = useState("");
  const [priceDollars, setPriceDollars] = useState("");

  /* curriculum editor */
  const [editingId, setEditingId] = useState<string | null>(null);
  const [draft, setDraft] = useState<DraftSection[]>([]);
  const [editPrice, setEditPrice] = useState<Record<string, string>>({});

  const head = isLight ? "text-[#2A1E07]" : "text-white";
  const sub = isLight ? "text-[#6B5B36]" : "text-white/50";
  const cardCls = isLight ? "border-[#C9A84C]/50 bg-[#F7ECD2]" : "border-white/10 bg-white/[0.03]";
  const inputCls = `w-full rounded-lg border px-3 py-2 text-sm outline-none ${isLight ? "border-[#C9A84C]/40 bg-white/70 text-zinc-900" : "border-white/10 bg-black/40 text-white"}`;

  const load = useCallback(async () => {
    try {
      setCourses(await fetchCreatedCourses(getAccessToken));
    } catch (e) {
      if ((e as { code?: string }).code === "COURSES_NOT_LIVE") setNotLive(true);
      else if ((e as { code?: string }).code === "NO_PROFILE" || /profile/i.test(plainErrorText(e, ""))) setCourses([]);
      else setErr(plainErrorText(e, t("wave9.courseBuilderPanel.loadFailed")));
    }
  }, [getAccessToken]);

  useEffect(() => { void load(); }, [load]);

  async function onCreate() {
    setErr(""); setNotice("");
    const cents = Math.round(Number(priceDollars) * 100);
    if (!title.trim()) { setErr(t("wave9.courseBuilderPanel.titleRequired")); return; }
    if (priceDollars.trim() === "" || !Number.isFinite(cents) || cents < 0) {
      setErr(t("wave9.courseBuilderPanel.priceHelp"));
      return;
    }
    setBusy("create");
    try {
      const product = await createCourse(getAccessToken, { title: title.trim(), description: description.trim(), priceCents: cents });
      setTitle(""); setDescription(""); setPriceDollars("");
      setNotice(t("wave9.courseBuilderPanel.createdDraft", { title: product.title, price: usd(product.priceCents) }));
      await load();
      await openEditor(product.id);
    } catch (e) {
      setErr(plainErrorText(e, t("wave9.courseBuilderPanel.createFailed")));
    } finally { setBusy(null); }
  }

  async function openEditor(productId: string) {
    setEditingId(productId);
    setDraft([]);
    try {
      const curr = await fetchCreatedCurriculum(getAccessToken, productId);
      setDraft(curr.sections.map((s) => ({
        title: s.title,
        lessons: s.lessons.map((l) => ({
          title: l.title,
          kind: l.kind,
          videoId: l.videoId ?? "",
          body: l.body,
          attachmentTitle: l.attachmentTitle ?? "",
          attachmentUrl: l.attachmentUrl ?? "",
          dripDayOffset: l.dripDayOffset,
          isPreview: l.isPreview,
        })),
      })));
    } catch (e) {
      setErr(plainErrorText(e, t("wave9.courseBuilderPanel.curriculumLoadFailed")));
    }
  }

  async function onSaveCurriculum() {
    if (!editingId) return;
    setErr(""); setNotice("");
    setBusy("curriculum");
    try {
      const sections: CurriculumSectionInput[] = draft.map((s) => ({
        title: s.title,
        lessons: s.lessons.map((l) => ({
          title: l.title,
          kind: l.kind,
          videoId: l.kind === "video" && l.videoId.trim() ? l.videoId.trim() : null,
          body: l.body,
          attachmentTitle: l.attachmentUrl.trim() ? l.attachmentTitle.trim() || null : null,
          attachmentUrl: l.attachmentUrl.trim() || null,
          dripDayOffset: Math.max(0, Math.floor(l.dripDayOffset) || 0),
          isPreview: l.isPreview,
        })),
      }));
      await replaceCurriculum(getAccessToken, editingId, sections);
      setNotice(t("wave9.courseBuilderPanel.curriculumSaved"));
      await openEditor(editingId);
    } catch (e) {
      setErr(plainErrorText(e, t("wave9.courseBuilderPanel.curriculumSaveFailed")));
    } finally { setBusy(null); }
  }

  async function onTogglePublish(c: CourseProduct) {
    setErr(""); setNotice("");
    setBusy(`publish-${c.id}`);
    try {
      const updated = await updateCourse(getAccessToken, c.id, { isActive: !c.isActive });
      setNotice(updated.isActive ? t("wave9.courseBuilderPanel.liveInStore", { title: updated.title }) : t("wave9.courseBuilderPanel.backToDraft", { title: updated.title }));
      await load();
    } catch (e) {
      setErr(plainErrorText(e, t("wave9.courseBuilderPanel.updateFailed")));
    } finally { setBusy(null); }
  }

  async function onSavePrice(c: CourseProduct) {
    const raw = editPrice[c.id];
    if (raw === undefined) return;
    const cents = Math.round(Number(raw) * 100);
    if (!Number.isFinite(cents) || cents < 0) { setErr(t("wave9.courseBuilderPanel.priceInvalid")); return; }
    setBusy(`price-${c.id}`);
    try {
      const updated = await updateCourse(getAccessToken, c.id, { priceCents: cents });
      setNotice(t("wave9.courseBuilderPanel.nowSellsAt", { title: updated.title, price: usd(updated.priceCents) }));
      await load();
    } catch (e) {
      setErr(plainErrorText(e, t("wave9.courseBuilderPanel.priceSaveFailed")));
    } finally { setBusy(null); }
  }

  const move = <T,>(arr: T[], i: number, dir: -1 | 1): T[] => {
    const j = i + dir;
    if (j < 0 || j >= arr.length) return arr;
    const next = [...arr];
    [next[i], next[j]] = [next[j]!, next[i]!];
    return next;
  };

  if (notLive) {
    return (
      <div className={`mt-5 rounded-2xl border p-5 ${cardCls}`}>
        <h3 className={`flex items-center gap-2 text-sm font-black uppercase tracking-wider ${head}`}>
          <GraduationCap className="h-4 w-4 text-primary" /> {t("wave9.courseBuilderPanel.coursesTitle")}
        </h3>
        <p className={`mt-1 text-xs leading-relaxed ${sub}`}>
          {t("wave9.courseBuilderPanel.notLiveBlurb")}
        </p>
      </div>
    );
  }

  return (
    <div className={`mt-5 rounded-2xl border p-5 ${cardCls}`}>
      <h3 className={`flex items-center gap-2 text-sm font-black uppercase tracking-wider ${head}`}>
        <GraduationCap className="h-4 w-4 text-primary" /> {t("wave9.courseBuilderPanel.sellCourse")}
      </h3>
      <p className={`mt-1 text-xs leading-relaxed ${sub}`}>
        {t("wave9.courseBuilderPanel.sellBlurb")}
      </p>

      {err && <p className="mt-3 flex items-start gap-1.5 text-xs font-bold text-red-500"><AlertCircle className="mt-0.5 h-3.5 w-3.5 shrink-0" /> {err}</p>}
      {notice && <p className="mt-3 flex items-start gap-1.5 text-xs font-bold text-emerald-500"><CheckCircle2 className="mt-0.5 h-3.5 w-3.5 shrink-0" /> {notice}</p>}

      {/* create */}
      <div className="mt-4 grid gap-3 md:grid-cols-[1fr_1fr_140px_auto]">
        <input aria-label={t("wave9.courseBuilderPanel.courseTitle")} value={title} onChange={(e) => setTitle(e.target.value)} placeholder={t("wave9.courseBuilderPanel.courseTitle")} className={inputCls} maxLength={160} />
        <input aria-label={t("wave9.courseBuilderPanel.learnLine")} value={description} onChange={(e) => setDescription(e.target.value)} placeholder={t("wave9.courseBuilderPanel.learnLine")} className={inputCls} maxLength={5000} />
        <input value={priceDollars} onChange={(e) => setPriceDollars(e.target.value.replace(/[^0-9.]/g, ""))} placeholder={t("wave9.courseBuilderPanel.pricePlaceholder")} inputMode="decimal" className={inputCls} aria-label={t("wave9.courseBuilderPanel.priceAria")} />
        <button type="button" onClick={() => void onCreate()} disabled={busy === "create"} className="inline-flex items-center justify-center gap-1.5 rounded-xl bg-primary px-4 py-2 text-sm font-bold text-black disabled:opacity-50">
          {busy === "create" ? <Loader2 className="h-4 w-4 animate-spin" /> : <Plus className="h-4 w-4" />} {t("wave9.courseBuilderPanel.createCourse")}
        </button>
      </div>
      <p className={`mt-1.5 text-[11px] ${sub}`}>{t("wave9.courseBuilderPanel.priceNote")}</p>

      {/* course list */}
      {!courses ? (
        <div className="mt-5 flex justify-center py-6"><Loader2 className="h-6 w-6 animate-spin text-primary" /></div>
      ) : courses.length === 0 ? (
        <p className={`mt-5 text-sm ${sub}`}>{t("wave9.courseBuilderPanel.noCourses")}</p>
      ) : (
        <div className="mt-5 space-y-3">
          {courses.map((c) => (
            <div key={c.id} className={`rounded-xl border p-4 ${isLight ? "border-[#C9A84C]/30" : "border-white/[0.08]"}`}>
              <div className="flex flex-wrap items-center gap-3">
                <div className="min-w-0 flex-1">
                  <p className={`truncate text-sm font-bold ${head}`}>{c.title}</p>
                  <p className={`text-xs ${sub}`}>
                    {c.isActive ? t("wave9.courseBuilderPanel.statusLive") : t("wave9.courseBuilderPanel.statusDraft")} ·{" "}
                    <Link href={c.productUrl} className="font-semibold text-primary hover:underline">{t("wave9.courseBuilderPanel.salesPage")}</Link>
                  </p>
                </div>
                <span className="inline-flex items-center gap-1.5">
                  <span className={`text-xs ${sub}`}>$</span>
                  <input
                    value={editPrice[c.id] ?? (c.priceCents / 100).toFixed(2)}
                    onChange={(e) => setEditPrice((m) => ({ ...m, [c.id]: e.target.value.replace(/[^0-9.]/g, "") }))}
                    className={`w-24 rounded-lg border px-2 py-1.5 text-sm ${isLight ? "border-[#C9A84C]/40 bg-white/70 text-zinc-900" : "border-white/10 bg-black/40 text-white"}`}
                    aria-label={t("wave9.courseBuilderPanel.priceFor", { title: c.title })}
                  />
                  <button type="button" onClick={() => void onSavePrice(c)} disabled={busy === `price-${c.id}`} className="rounded-lg border border-primary/50 px-3 py-1.5 text-xs font-bold text-primary hover:bg-primary hover:text-black disabled:opacity-50">{t("wave9.courseBuilderPanel.setPrice")}</button>
                </span>
                <button type="button" onClick={() => void onTogglePublish(c)} disabled={busy === `publish-${c.id}`} className="inline-flex items-center gap-1.5 rounded-lg border border-white/15 px-3 py-1.5 text-xs font-bold text-white/80 hover:border-primary/50 hover:text-primary disabled:opacity-50">
                  {c.isActive ? <EyeOff className="h-3.5 w-3.5" /> : <Eye className="h-3.5 w-3.5" />} {c.isActive ? t("wave9.courseBuilderPanel.unpublish") : t("wave9.courseBuilderPanel.publish")}
                </button>
                <button type="button" onClick={() => (editingId === c.id ? setEditingId(null) : void openEditor(c.id))} className="rounded-lg bg-primary px-3 py-1.5 text-xs font-bold text-black">
                  {editingId === c.id ? t("wave9.courseBuilderPanel.closeBuilder") : t("wave9.courseBuilderPanel.buildCurriculum")}
                </button>
              </div>

              {editingId === c.id && (
                <div className="mt-4 space-y-4">
                  {draft.map((section, si) => (
                    <div key={si} className={`rounded-xl border p-3 ${isLight ? "border-[#C9A84C]/30 bg-white/40" : "border-white/[0.07] bg-black/30"}`}>
                      <div className="flex items-center gap-2">
                        <input aria-label={t("wave9.courseBuilderPanel.sectionTitle", { n: si + 1 })} value={section.title} onChange={(e) => setDraft((d) => d.map((s, i) => (i === si ? { ...s, title: e.target.value } : s)))} placeholder={t("wave9.courseBuilderPanel.sectionTitle", { n: si + 1 })} className={inputCls} maxLength={200} />
                        <button type="button" aria-label={t("wave9.courseBuilderPanel.moveSectionUp")} onClick={() => setDraft((d) => move(d, si, -1))} className="shrink-0 text-white/50 hover:text-primary"><ArrowUp className="h-4 w-4" /></button>
                        <button type="button" aria-label={t("wave9.courseBuilderPanel.moveSectionDown")} onClick={() => setDraft((d) => move(d, si, 1))} className="shrink-0 text-white/50 hover:text-primary"><ArrowDown className="h-4 w-4" /></button>
                        <button type="button" aria-label={t("wave9.courseBuilderPanel.removeSection")} onClick={() => setDraft((d) => d.filter((_, i) => i !== si))} className="shrink-0 text-white/50 hover:text-red-400"><Trash2 className="h-4 w-4" /></button>
                      </div>
                      <div className="mt-3 space-y-3">
                        {section.lessons.map((lesson, li) => (
                          <div key={li} className={`rounded-lg border p-3 ${isLight ? "border-[#C9A84C]/20" : "border-white/[0.06]"}`}>
                            <div className="flex items-center gap-2">
                              <input aria-label={t("wave9.courseBuilderPanel.lessonTitle", { n: li + 1 })} value={lesson.title} onChange={(e) => setDraft((d) => d.map((s, i) => i === si ? { ...s, lessons: s.lessons.map((l, j) => (j === li ? { ...l, title: e.target.value } : l)) } : s))} placeholder={t("wave9.courseBuilderPanel.lessonTitle", { n: li + 1 })} className={inputCls} maxLength={200} />
                              <select value={lesson.kind} onChange={(e) => setDraft((d) => d.map((s, i) => i === si ? { ...s, lessons: s.lessons.map((l, j) => (j === li ? { ...l, kind: e.target.value as "video" | "text" } : l)) } : s))} className={`shrink-0 rounded-lg border px-2 py-2 text-sm ${isLight ? "border-[#C9A84C]/40 bg-white/70 text-zinc-900" : "border-white/10 bg-black/40 text-white"}`} aria-label={t("wave9.courseBuilderPanel.lessonKind")}>
                                <option value="video">{t("wave9.courseBuilderPanel.kindVideo")}</option>
                                <option value="text">{t("wave9.courseBuilderPanel.kindText")}</option>
                              </select>
                              <button type="button" aria-label={t("wave9.courseBuilderPanel.moveLessonUp")} onClick={() => setDraft((d) => d.map((s, i) => i === si ? { ...s, lessons: move(s.lessons, li, -1) } : s))} className="shrink-0 text-white/50 hover:text-primary"><ArrowUp className="h-4 w-4" /></button>
                              <button type="button" aria-label={t("wave9.courseBuilderPanel.moveLessonDown")} onClick={() => setDraft((d) => d.map((s, i) => i === si ? { ...s, lessons: move(s.lessons, li, 1) } : s))} className="shrink-0 text-white/50 hover:text-primary"><ArrowDown className="h-4 w-4" /></button>
                              <button type="button" aria-label={t("wave9.courseBuilderPanel.removeLesson")} onClick={() => setDraft((d) => d.map((s, i) => i === si ? { ...s, lessons: s.lessons.filter((_, j) => j !== li) } : s))} className="shrink-0 text-white/50 hover:text-red-400"><Trash2 className="h-4 w-4" /></button>
                            </div>
                            {lesson.kind === "video" && (
                              <input aria-label={t("wave9.courseBuilderPanel.videoIdLabel")} value={lesson.videoId} onChange={(e) => setDraft((d) => d.map((s, i) => i === si ? { ...s, lessons: s.lessons.map((l, j) => (j === li ? { ...l, videoId: e.target.value } : l)) } : s))} placeholder={t("wave9.courseBuilderPanel.videoIdLabel")} className={`${inputCls} mt-2`} />
                            )}
                            <textarea aria-label={lesson.kind === "text" ? t("wave9.courseBuilderPanel.lessonTextLabel") : t("wave9.courseBuilderPanel.lessonNotesLabel")} value={lesson.body} onChange={(e) => setDraft((d) => d.map((s, i) => i === si ? { ...s, lessons: s.lessons.map((l, j) => (j === li ? { ...l, body: e.target.value } : l)) } : s))} placeholder={lesson.kind === "text" ? t("wave9.courseBuilderPanel.lessonTextLabel") : t("wave9.courseBuilderPanel.lessonNotesLabel")} className={`${inputCls} mt-2 min-h-[64px]`} maxLength={50000} />
                            <div className="mt-2 grid gap-2 sm:grid-cols-2">
                              <input aria-label={t("wave9.courseBuilderPanel.attachTitle")} value={lesson.attachmentTitle} onChange={(e) => setDraft((d) => d.map((s, i) => i === si ? { ...s, lessons: s.lessons.map((l, j) => (j === li ? { ...l, attachmentTitle: e.target.value } : l)) } : s))} placeholder={t("wave9.courseBuilderPanel.attachTitle")} className={inputCls} maxLength={200} />
                              <input aria-label={t("wave9.courseBuilderPanel.attachLink")} value={lesson.attachmentUrl} onChange={(e) => setDraft((d) => d.map((s, i) => i === si ? { ...s, lessons: s.lessons.map((l, j) => (j === li ? { ...l, attachmentUrl: e.target.value } : l)) } : s))} placeholder={t("wave9.courseBuilderPanel.attachLink")} className={inputCls} maxLength={2048} />
                            </div>
                            <div className="mt-2 flex flex-wrap items-center gap-4 text-xs">
                              <label className={`inline-flex items-center gap-1.5 ${sub}`}>
                                {t("wave9.courseBuilderPanel.unlocksOnDay")}
                                <input type="number" min={0} max={3650} value={lesson.dripDayOffset} onChange={(e) => setDraft((d) => d.map((s, i) => i === si ? { ...s, lessons: s.lessons.map((l, j) => (j === li ? { ...l, dripDayOffset: Number(e.target.value) } : l)) } : s))} className={`w-20 rounded-lg border px-2 py-1.5 ${isLight ? "border-[#C9A84C]/40 bg-white/70 text-zinc-900" : "border-white/10 bg-black/40 text-white"}`} />
                                {t("wave9.courseBuilderPanel.afterPurchase")}
                              </label>
                              <label className={`inline-flex items-center gap-1.5 font-semibold ${sub}`}>
                                <input type="checkbox" checked={lesson.isPreview} onChange={(e) => setDraft((d) => d.map((s, i) => i === si ? { ...s, lessons: s.lessons.map((l, j) => (j === li ? { ...l, isPreview: e.target.checked } : l)) } : s))} />
                                {t("wave9.courseBuilderPanel.freePreview")}
                              </label>
                            </div>
                          </div>
                        ))}
                        <button type="button" onClick={() => setDraft((d) => d.map((s, i) => i === si ? { ...s, lessons: [...s.lessons, emptyLesson()] } : s))} className="inline-flex items-center gap-1.5 rounded-lg border border-primary/40 px-3 py-1.5 text-xs font-bold text-primary hover:bg-primary hover:text-black">
                          <Plus className="h-3.5 w-3.5" /> {t("wave9.courseBuilderPanel.addLesson")}
                        </button>
                      </div>
                    </div>
                  ))}
                  <div className="flex flex-wrap gap-2">
                    <button type="button" onClick={() => setDraft((d) => [...d, { title: "", lessons: [] }])} className="inline-flex items-center gap-1.5 rounded-lg border border-primary/40 px-3 py-2 text-xs font-bold text-primary hover:bg-primary hover:text-black">
                      <Plus className="h-3.5 w-3.5" /> {t("wave9.courseBuilderPanel.addSection")}
                    </button>
                    <button type="button" onClick={() => void onSaveCurriculum()} disabled={busy === "curriculum"} className="inline-flex items-center gap-1.5 rounded-lg bg-primary px-4 py-2 text-sm font-bold text-black disabled:opacity-50">
                      {busy === "curriculum" ? <Loader2 className="h-4 w-4 animate-spin" /> : <CheckCircle2 className="h-4 w-4" />} {t("wave9.courseBuilderPanel.saveCurriculum")}
                    </button>
                  </div>
                  <p className={`text-[11px] ${sub}`}>{t("wave9.courseBuilderPanel.savingReplaces")}</p>
                </div>
              )}
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
