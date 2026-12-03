import { apiErrorMessage } from "../lib/api-error";
import { useIsLightTheme } from "@/hooks/use-is-light-theme";
import { CreationFinale } from "@/components/player/CreationFinale";
import { useState, useEffect, useCallback, useRef } from "react";
import { useTranslation } from "react-i18next";
import { useModalA11y } from "@/hooks/use-modal-a11y";
import { usePageTitle } from "@/hooks/use-page-title";
import { useConfirmedApi } from "@/hooks/use-confirmed-api";
import { useToast } from "@/hooks/use-toast";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { Label } from "@/components/ui/label";
import {
  BookOpen, Plus, Trash2, ChevronLeft, Sparkles, Loader2,
  FileText, PenLine, X, Check, Lightbulb, RefreshCw, Expand, ListOrdered, Type, Megaphone,
  Download, Image as ImageIcon, Printer, Package, Store, LayoutTemplate,
} from "lucide-react";
import { BOOK_TEMPLATES, bookTemplateById, bookTemplateSeed, type BookTemplate } from "../lib/book-templates";
import { useLocation } from "wouter";
import i18n from "@/lib/i18n";

/* ── Types ── */

interface Book {
  id: string;
  title: string;
  subtitle?: string | null;
  authorName?: string | null;
  genre?: string | null;
  description?: string | null;
  metadata?: Record<string, unknown>;
  coverUrl?: string | null;
  createdAt: string;
  updatedAt: string;
}

interface Chapter {
  id: string;
  title: string;
  content: string;
  position: number;
  aiNotes?: string | null;
  wordCount: number;
  updatedAt: string;
}

type AssistAction = "continue" | "rewrite" | "expand" | "outline" | "title-ideas" | "blurb";

const ASSIST_ACTIONS: Array<{ id: AssistAction; label: string; icon: typeof PenLine; chapterOnly: boolean }> = [
  { id: "continue", label: i18n.t("books.continueWriting"), icon: PenLine, chapterOnly: true },
  { id: "rewrite", label: i18n.t("books.rewritePassage"), icon: RefreshCw, chapterOnly: true },
  { id: "expand", label: i18n.t("books.expandScene"), icon: Expand, chapterOnly: true },
  { id: "outline", label: i18n.t("books.chapterOutline"), icon: ListOrdered, chapterOnly: false },
  { id: "title-ideas", label: i18n.t("books.titleIdeas"), icon: Type, chapterOnly: false },
  { id: "blurb", label: i18n.t("books.backCoverBlurb"), icon: Megaphone, chapterOnly: false },
];

/* ── Main page ── */

export default function Books() {
  const isLight = useIsLightTheme();
  const { t } = useTranslation();
  const { toast } = useToast();
  const { confirmedFetch } = useConfirmedApi();
  usePageTitle(t("books.thyBooksAIBookStudio"), t("books.writeDesignAndPublishBooks"));

  const [books, setBooks] = useState<Book[]>([]);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState(false);
  const [selectedBook, setSelectedBook] = useState<Book | null>(null);
  const [chapters, setChapters] = useState<Chapter[]>([]);
  const [showNewBook, setShowNewBook] = useState(false);
  /* Two-tap delete arm (house pattern: ActionTrackerPanel) — the
     first tap on the trash icon arms Remove/Keep inline; the
     browser's grey window.confirm never appears. */
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null);

  const loadBooks = useCallback(async () => {
    setLoading(true);
    try {
      const res = await confirmedFetch("/api/books", { skipConfirm: true });
      if (!res || !res.ok) throw new Error();
      const data = await res.json();
      setBooks(data.books ?? []);
      setLoadError(false);
    } catch {
      /* A failed load is NOT an empty library — the error block below
         renders instead of "No books yet." (The toast alone faded while
         the settled page kept claiming the library was empty.) */
      setLoadError(true);
    } finally {
      setLoading(false);
    }
  }, [confirmedFetch]);

  useEffect(() => { loadBooks(); }, [loadBooks]);

  const loadBook = useCallback(async (book: Book) => {
    try {
      const res = await confirmedFetch(`/api/books/${book.id}`, { skipConfirm: true });
      if (!res) return;
      const data = await res.json();
      setSelectedBook(data.book);
      setChapters(data.chapters ?? []);
    } catch {
      toast({ title: t("books.failedToOpenBook"), variant: "destructive" });
    }
  }, [confirmedFetch, toast]);

  const handleDeleteBook = async (id: string) => {
    const res = await confirmedFetch(`/api/books/${id}`, { method: "DELETE", skipConfirm: true });
    if (!res) return;
    setConfirmDeleteId(null);
    setBooks((bs) => bs.filter((b) => b.id !== id));
    if (selectedBook?.id === id) {
      setSelectedBook(null);
      setChapters([]);
    }
    toast({ title: i18n.t("books.bookDeleted") });
  };

  if (selectedBook) {
    return (
      <BookEditor
        book={selectedBook}
        chapters={chapters}
        setChapters={setChapters}
        onBack={() => { setSelectedBook(null); setChapters([]); loadBooks(); }}
        onBookUpdate={(b) => {
          setSelectedBook(b);
          setBooks((bs) => bs.map((x) => (x.id === b.id ? b : x)));
        }}
      />
    );
  }

  return (
    <div className="min-h-screen bg-black text-white p-6 md:p-10">
      <div className="max-w-6xl mx-auto">
        <div className="flex items-center justify-between mb-8">
          <div>
            <h1 className="text-3xl md:text-4xl font-black text-transparent bg-clip-text bg-gradient-to-b from-[#f5e6b8] via-[#d4af37] to-[#8a6d1f]" style={{ fontFamily: "Georgia, serif" }}> {t("books.thyBooks")} </h1>
            <p className="text-white/50 mt-1">{t("books.writeDesignAndPublishBooks")}</p>
          </div>
          <Button onClick={() => setShowNewBook(true)} className="bg-[#C9A84C] text-black font-bold hover:bg-[#e8c86a]">
            <Plus className="h-4 w-4 mr-2" /> {t("books.newBook")} </Button>
        </div>

        {loading ? (
          <div className="flex items-center justify-center py-20">
            <Loader2 className="h-8 w-8 animate-spin text-[#C9A84C]" />
          </div>
        ) : loadError ? (
          <div className={`text-center py-20 border border-dashed rounded-2xl ${isLight ? "border-[#C9A84C]/50 bg-[#F7ECD2]/60" : "border-white/10 bg-gradient-to-b from-[#14100a] to-[#0d0a04]"}`}>
            <BookOpen className="h-12 w-12 mx-auto text-[#C9A84C]/50 mb-4" />
            <p className="text-white/60 text-lg font-semibold">{t("books.weCouldnTLoadYour")}</p>
            <p className="text-white/50 text-sm mt-1 mb-6">{t("books.yourBooksAreSafeThis")}</p>
            <Button onClick={() => void loadBooks()} className="bg-[#C9A84C] text-black font-bold hover:bg-[#e8c86a]" data-testid="btn-retry-books"> {t("books.tryAgain")} </Button>
          </div>
        ) : books.length === 0 ? (
          <div className={`text-center py-20 border border-dashed rounded-2xl ${isLight ? "border-[#C9A84C]/50 bg-[#F7ECD2]/60" : "border-white/10 bg-gradient-to-b from-[#14100a] to-[#0d0a04]"}`}>
            <BookOpen className="h-12 w-12 mx-auto text-[#C9A84C]/50 mb-4" />
            <p className="text-white/60 text-lg font-semibold">{t("books.noBooksYet")}</p>
            <p className="text-white/50 text-sm mt-1 mb-6">{t("books.startYourFirstBookAI")}</p>
            <Button onClick={() => setShowNewBook(true)} className="bg-[#C9A84C] text-black font-bold hover:bg-[#e8c86a]">
              <Plus className="h-4 w-4 mr-2" /> {t("books.createYourFirstBook")} </Button>
          </div>
        ) : (
          <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4">
            {books.map((book) => (
              <div
                key={book.id}
                className={`rounded-2xl p-5 hover:border-[#C9A84C]/40 transition-colors cursor-pointer group border ${isLight ? "border-[#C9A84C]/40 bg-gradient-to-b from-[#FCF7EA] to-[#F4E7C3]" : "border-primary/25 bg-gradient-to-b from-[#14100a] to-[#0d0a04]"}`}
                onClick={() => loadBook(book)}
                role="button"
                tabIndex={0}
                aria-label={book.title}
                onKeyDown={(e) => { if (e.target !== e.currentTarget) return; if (e.key === "Enter" || e.key === " ") { e.preventDefault(); loadBook(book); } }}
              >
                <div className="flex items-start justify-between">
                  <BookOpen className="h-8 w-8 text-[#C9A84C]" />
                  {confirmDeleteId === book.id ? (
                    <span className="flex shrink-0 items-center gap-1.5" onClick={(e) => e.stopPropagation()}>
                      <button
                        onClick={() => handleDeleteBook(book.id)}
                        aria-label={t("books.deleteBook")}
                        title={i18n.t("books.deleteThisBookAndAll")}
                        className="rounded-lg bg-red-500 px-2.5 py-1.5 text-xs font-bold text-black transition hover:brightness-110"
                      >
                        {t("coachTracker.confirmDelete", { defaultValue: "Remove" })}
                      </button>
                      <button
                        onClick={() => setConfirmDeleteId(null)}
                        className="rounded-lg border border-white/15 px-2.5 py-1.5 text-xs font-bold text-white/60 transition hover:text-white"
                      >
                        {t("coachTracker.cancelDelete", { defaultValue: "Keep" })}
                      </button>
                    </span>
                  ) : (
                    <button aria-label={t("books.deleteBook")}
                      onClick={(e) => { e.stopPropagation(); setConfirmDeleteId(book.id); }}
                      className="opacity-0 group-hover:opacity-100 text-white/50 hover:text-red-400 transition-all"
                      title={t("books.deleteBook")}
                    >
                      <Trash2 className="h-4 w-4" />
                    </button>
                  )}
                </div>
                <h3 className="font-bold text-lg mt-3 truncate">{book.title}</h3>
                {book.genre && <p className="text-[#C9A84C]/80 text-xs font-semibold uppercase tracking-wider mt-1">{book.genre}</p>}
                {book.description && <p className="text-white/50 text-sm mt-2 line-clamp-2">{book.description}</p>}
                <p className="text-white/50 text-xs mt-3"> {t("books.updated")} {new Date(book.updatedAt).toLocaleDateString()}
                </p>
              </div>
            ))}
          </div>
        )}
      </div>

      {showNewBook && (
        <NewBookModal
          onClose={() => setShowNewBook(false)}
          onCreated={(book) => {
            setShowNewBook(false);
            setBooks((bs) => [book, ...bs]);
            loadBook(book);
          }}
        />
      )}

      {/* Rank 6a: every creation ends in the Get Paid finale. */}
      <div className="mx-auto w-full max-w-5xl px-4 pb-12">
        <CreationFinale surfaceId="books" />
      </div>
    </div>
  );
}

/* ── New book modal ── */

function NewBookModal({ onClose, onCreated }: { onClose: () => void; onCreated: (b: Book) => void }) {
  const { confirmedFetch } = useConfirmedApi();
  const { toast } = useToast();
  const { t } = useTranslation();
  const dialogRef = useModalA11y<HTMLDivElement>(true, onClose);
  const [title, setTitle] = useState("");
  const [genre, setGenre] = useState("");
  const [description, setDescription] = useState("");
  const [authorName, setAuthorName] = useState("");
  const [saving, setSaving] = useState(false);
  /* Starter template (structure only — free, no AI rail): picking one
     pre-fills the genre and, on create, seeds the book with the
     template's outline as chapters, guidance riding as ai_notes. */
  const [templateId, setTemplateId] = useState<string | null>(null);
  const [seeding, setSeeding] = useState(false);
  const selectedTemplate = templateId ? bookTemplateById(templateId) : undefined;

  const pickTemplate = (tp: BookTemplate) => {
    if (templateId === tp.id) {
      setTemplateId(null);
      return;
    }
    setTemplateId(tp.id);
    setGenre(tp.genre);
  };

  const create = async () => {
    if (!title.trim()) {
      toast({ title: i18n.t("books.giveYourBookTitle"), variant: "destructive" });
      return;
    }
    setSaving(true);
    try {
      const res = await confirmedFetch("/api/books", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          title: title.trim(),
          genre: genre.trim(),
          description: description.trim(),
          author_name: authorName.trim(),
          ...(selectedTemplate ? { metadata: { starter_template: selectedTemplate.id } } : {}),
        }),
        skipConfirm: true,
      });
      if (!res) return;
      const data = await res.json();
      const book: Book = data.book;

      /* Seed the template's outline: one chapter per entry on the
         ordinary chapter rail, then its guidance as the chapter's
         ai_notes. A missed section never blocks the book — it is
         counted and reported honestly below. */
      if (selectedTemplate) {
        setSeeding(true);
        const seed = bookTemplateSeed(selectedTemplate);
        let missed = 0;
        for (const chSeed of seed.chapters) {
          try {
            const cres = await confirmedFetch(`/api/books/${book.id}/chapters`, {
              method: "POST",
              headers: { "Content-Type": "application/json" },
              body: JSON.stringify({ title: chSeed.title, position: chSeed.position }),
              skipConfirm: true,
            });
            if (!cres || !cres.ok) { missed++; continue; }
            const cdata = await cres.json();
            const chapterId: string | undefined = cdata.chapter?.id;
            if (!chapterId) { missed++; continue; }
            if (chSeed.aiNotes) {
              await confirmedFetch(`/api/books/${book.id}/chapters/${chapterId}`, {
                method: "PUT",
                headers: { "Content-Type": "application/json" },
                body: JSON.stringify({ ai_notes: chSeed.aiNotes }),
                skipConfirm: true,
              });
            }
          } catch {
            missed++;
          }
        }
        setSeeding(false);
        if (missed > 0) {
          toast({
            title: i18n.t("books.bookCreated"),
            description: i18n.t("books.missedStarterSectionSCouldn", { missed: missed, s: missed === 1 ? "" : "s" }),
          });
          onCreated(book);
          return;
        }
      }
      onCreated(book);
      toast({ title: i18n.t("books.bookCreated") });
    } catch {
      toast({ title: i18n.t("books.failedToCreateBook"), variant: "destructive" });
    } finally {
      setSaving(false);
      setSeeding(false);
    }
  };

  return (
    <div ref={dialogRef} tabIndex={-1} role="dialog" aria-modal="true" className="fixed inset-0 z-50 bg-black/80 flex items-center justify-center p-4" onClick={onClose}>
      <div className="bg-[#111] border border-[#C9A84C]/30 rounded-2xl p-6 w-full max-w-lg max-h-[90vh] overflow-y-auto" onClick={(e) => e.stopPropagation()}>
        <div className="flex items-center justify-between mb-4">
          <h2 className="text-xl font-bold text-[#C9A84C]" style={{ fontFamily: "Georgia, serif" }}>{t("books.newBook")}</h2>
          <button aria-label={t("books.close")} onClick={onClose} className="text-white/50 hover:text-white"><X className="h-5 w-5" /></button>
        </div>
        <div className="space-y-4">
          {/* Starter-template shelf — rendered from the registry in
              lib/book-templates.ts; structure only, always free. */}
          <div>
            <Label className="flex items-center gap-1.5">
              <LayoutTemplate className="h-3.5 w-3.5 text-[#C9A84C]" />
              {t("books.templates.shelfTitle", { defaultValue: "Start from a template" })}
              <span className="text-white/50 font-normal normal-case">
                {t("books.templates.shelfNote", { defaultValue: "— optional, always free" })}
              </span>
            </Label>
            <div className="grid grid-cols-2 gap-2 mt-2" data-testid="book-template-shelf">
              {BOOK_TEMPLATES.map((tp) => {
                const selected = tp.id === templateId;
                return (
                  <button
                    key={tp.id}
                    type="button"
                    onClick={() => pickTemplate(tp)}
                    aria-pressed={selected}
                    data-testid={`book-template-${tp.id}`}
                    className={`text-left rounded-xl border p-3 transition-colors ${
                      selected
                        ? "border-[#C9A84C] bg-[#C9A84C]/10"
                        : "border-white/10 bg-white/[0.03] hover:border-[#C9A84C]/40"
                    }`}
                  >
                    <span className="flex items-start justify-between gap-2">
                      <span className="font-semibold text-sm text-white leading-snug">{tp.name}</span>
                      {selected && <Check className="h-4 w-4 shrink-0 text-[#C9A84C]" />}
                    </span>
                    <span className="block text-[10px] font-semibold uppercase tracking-wider text-[#C9A84C]/80 mt-1">
                      {tp.genre} · {tp.chapters.length} {t("books.sections")} </span>
                    <span className="block text-xs text-white/50 mt-1 leading-snug">{tp.blurb}</span>
                  </button>
                );
              })}
            </div>
            {selectedTemplate && (
              <div className="mt-2 rounded-xl border border-[#C9A84C]/25 bg-[#C9A84C]/[0.04] p-3" data-testid="book-template-preview">
                <p className="text-xs text-white/50">{selectedTemplate.audience}</p>
                <ul className="mt-2 space-y-1 max-h-44 overflow-y-auto pr-1">
                  {bookTemplateSeed(selectedTemplate).chapters.map((ch) => (
                    <li key={ch.position} className="flex items-baseline gap-2 text-xs">
                      <span className={`shrink-0 text-[9px] font-bold uppercase tracking-wider ${ch.kind === "chapter" ? "text-white/50" : "text-[#C9A84C]/70"}`}>
                        {ch.kind === "front" ? t("books.front") : ch.kind === "back" ? t("books.back") : t("books.chapter")}
                      </span>
                      <span className="text-white/70">{ch.title}</span>
                    </li>
                  ))}
                </ul>
              </div>
            )}
          </div>
          <div>
            <Label>{t("books.title")}</Label>
            <Input aria-label={t("books.myAmazingBook")} value={title} onChange={(e) => setTitle(e.target.value)} placeholder={t("books.myAmazingBook")} className="mt-1 bg-white/5 border-white/10" />
          </div>
          <div>
            <Label>{t("books.authorName")}</Label>
            <Input aria-label={t("books.penNameOrRealName")} value={authorName} onChange={(e) => setAuthorName(e.target.value)} placeholder={t("books.penNameOrRealName")} className="mt-1 bg-white/5 border-white/10" />
          </div>
          <div>
            <Label>{t("books.genre")}</Label>
            <Input aria-label={t("books.memoirBusinessFictionSelfHelp")} value={genre} onChange={(e) => setGenre(e.target.value)} placeholder={t("books.memoirBusinessFictionSelfHelp")} className="mt-1 bg-white/5 border-white/10" />
          </div>
          <div>
            <Label>{t("books.whatIsThisBookAbout")}</Label>
            <Textarea aria-label={t("books.sentenceOrTwoAIUses")} value={description} onChange={(e) => setDescription(e.target.value)} placeholder={t("books.sentenceOrTwoAIUses")} rows={3} className="mt-1 bg-white/5 border-white/10" />
          </div>
          <Button onClick={create} disabled={saving} className="w-full bg-[#C9A84C] text-black font-bold hover:bg-[#e8c86a]">
            {saving ? <Loader2 className="h-4 w-4 animate-spin mr-2" /> : <Plus className="h-4 w-4 mr-2" />}
            {seeding
              ? t("books.templates.seeding", { defaultValue: "Setting up your sections…" })
              : selectedTemplate
                ? t("books.templates.createWith", { count: selectedTemplate.chapters.length, defaultValue: `Create Book — ${selectedTemplate.chapters.length} sections included` })
                : t("books.createBook")}
          </Button>
        </div>
      </div>
    </div>
  );
}

/* ── Book editor: chapters + AI assist ── */

function BookEditor({
  book, chapters, setChapters, onBack, onBookUpdate,
}: {
  book: Book;
  chapters: Chapter[];
  setChapters: (c: Chapter[] | ((cs: Chapter[]) => Chapter[])) => void;
  onBack: () => void;
  onBookUpdate: (b: Book) => void;
}) {
  const { confirmedFetch } = useConfirmedApi();
  const { toast } = useToast();
  const { t } = useTranslation();
  const [, setLocation] = useLocation();
  const [activeChapterId, setActiveChapterId] = useState<string | null>(chapters[0]?.id ?? null);
  const [content, setContent] = useState(chapters[0]?.content ?? "");
  const [saving, setSaving] = useState(false);
  const [newChapterTitle, setNewChapterTitle] = useState("");
  const [addingChapter, setAddingChapter] = useState(false);
  /* Two-tap chapter-delete arm — same in-page Remove/Keep pattern as
     book delete above (R2-E13): the first tap on the trash icon arms
     Remove/Keep inline; the browser's grey window.confirm never appears. */
  const [confirmDeleteChapterId, setConfirmDeleteChapterId] = useState<string | null>(null);
  const [exporting, setExporting] = useState<"epub" | "pdf" | null>(null);
  const [generatingCover, setGeneratingCover] = useState(false);
  const [showPrint, setShowPrint] = useState(false);
  const saveTimer = useRef<ReturnType<typeof setTimeout> | null>(null);

  const activeChapter = chapters.find((c) => c.id === activeChapterId) ?? null;
  const totalWords = chapters.reduce((a, c) => a + (c.id === activeChapterId ? countWords(content) : c.wordCount), 0);

  /* Switch chapter — load its content. */
  const selectChapter = (c: Chapter) => {
    setActiveChapterId(c.id);
    setContent(c.content);
  };

  /* Autosave with debounce. */
  const handleContentChange = (text: string) => {
    setContent(text);
    if (saveTimer.current) clearTimeout(saveTimer.current);
    saveTimer.current = setTimeout(() => saveChapter(text), 1500);
  };

  const saveChapter = useCallback(async (text?: string) => {
    const chapterId = activeChapterId;
    if (!chapterId) return;
    const body = text ?? content;
    setSaving(true);
    try {
      const res = await confirmedFetch(`/api/books/${book.id}/chapters/${chapterId}`, {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ content: body }),
        skipConfirm: true,
      });
      if (!res) return;
      const data = await res.json();
      setChapters((cs) => cs.map((c) => (c.id === chapterId ? { ...c, content: body, wordCount: data.wordCount ?? countWords(body) } : c)));
    } finally {
      setSaving(false);
    }
  }, [activeChapterId, book.id, confirmedFetch, content, setChapters]);

  const addChapter = async () => {
    const title = newChapterTitle.trim() || `Chapter ${chapters.length + 1}`;
    setAddingChapter(true);
    try {
      const res = await confirmedFetch(`/api/books/${book.id}/chapters`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ title }),
        skipConfirm: true,
      });
      if (!res) return;
      const data = await res.json();
      const ch: Chapter = {
        id: data.chapter.id,
        title: data.chapter.title,
        content: "",
        position: data.chapter.position,
        aiNotes: null,
        wordCount: 0,
        updatedAt: data.chapter.updated_at,
      };
      setChapters((cs) => [...cs, ch]);
      setNewChapterTitle("");
      selectChapter(ch);
      toast({ title: i18n.t("books.chapterAdded") });
    } catch {
      toast({ title: i18n.t("books.failedToAddChapter"), variant: "destructive" });
    } finally {
      setAddingChapter(false);
    }
  };

  const deleteChapter = async (id: string) => {
    const res = await confirmedFetch(`/api/books/${book.id}/chapters/${id}`, { method: "DELETE", skipConfirm: true });
    if (!res) return;
    setConfirmDeleteChapterId(null);
    setChapters((cs) => {
      const rest = cs.filter((c) => c.id !== id);
      if (activeChapterId === id) {
        const next = rest[0];
        setActiveChapterId(next?.id ?? null);
        setContent(next?.content ?? "");
      }
      return rest;
    });
    toast({ title: i18n.t("books.chapterDeleted") });
  };

  /* Export the book as EPUB or PDF — downloads directly. */
  const exportBook = async (format: "epub" | "pdf") => {
    setExporting(format);
    try {
      const res = await fetch(`/api/books/${book.id}/export/${format}`, { credentials: "include" });
      if (!res.ok) {
        const data = await res.json().catch(() => ({}));
        throw new Error(apiErrorMessage(data, i18n.t("books.exportFailed")));
      }
      const blob = await res.blob();
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url;
      a.download = `${book.title.toLowerCase().replace(/[^a-z0-9]+/g, "-")}.${format}`;
      document.body.appendChild(a);
      a.click();
      a.remove();
      URL.revokeObjectURL(url);
      toast({ title: `${format.toUpperCase()} exported` });
    } catch (err) {
      toast({ title: i18n.t("books.exportFailed"), description: err instanceof Error ? err.message : undefined, variant: "destructive" });
    } finally {
      setExporting(null);
    }
  };

  /* Generate an AI cover for the book. */
  const generateCover = async () => {
    setGeneratingCover(true);
    try {
      const res = await confirmedFetch(`/api/books/${book.id}/cover/generate`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({}),
      });
      if (!res) return; // user cancelled the confirmation
      const data = await res.json();
      if (!res.ok) throw new Error(apiErrorMessage(data, i18n.t("books.coverGenerationFailed")));
      onBookUpdate({ ...book, coverUrl: data.cover_url });
      toast({ title: i18n.t("books.coverGenerated") });
    } catch (err) {
      toast({ title: i18n.t("books.coverFailed"), description: err instanceof Error ? err.message : undefined, variant: "destructive" });
    } finally {
      setGeneratingCover(false);
    }
  };

  return (
    <div className="min-h-screen bg-black text-white flex flex-col">
      {/* Header */}
      <div className="border-b border-white/10 px-6 py-4 flex items-center justify-between shrink-0">
        <div className="flex items-center gap-4">
          <button aria-label={t("books.back")} onClick={onBack} className="text-white/50 hover:text-white"><ChevronLeft className="h-6 w-6" /></button>
          <div>
            <h2 className="text-xl font-bold text-[#C9A84C]" style={{ fontFamily: "Georgia, serif" }}>{book.title}</h2>
            <p className="text-white/50 text-xs">{chapters.length} {t("books.chapters")} {totalWords.toLocaleString()} {t("books.words")} {saving && t("books.saving")}</p>
          </div>
        </div>
        <div className="flex items-center gap-2">
          <Button
            onClick={generateCover}
            disabled={generatingCover}
            variant="outline"
            className="border-[#C9A84C]/40 text-[#C9A84C]"
            title={t("books.generateAICover200Visual")}
          >
            {generatingCover ? <Loader2 className="h-4 w-4 animate-spin mr-2" /> : <ImageIcon className="h-4 w-4 mr-2" />} {t("books.cover")} </Button>
          <Button
            onClick={() => exportBook("epub")}
            disabled={exporting !== null}
            variant="outline"
            className="border-white/20 text-white/70"
          >
            {exporting === "epub" ? <Loader2 className="h-4 w-4 animate-spin mr-2" /> : <Download className="h-4 w-4 mr-2" />} {t("books.epub")} </Button>
          <Button
            onClick={() => exportBook("pdf")}
            disabled={exporting !== null}
            variant="outline"
            className="border-white/20 text-white/70"
          >
            {exporting === "pdf" ? <Loader2 className="h-4 w-4 animate-spin mr-2" /> : <Download className="h-4 w-4 mr-2" />} {t("books.pdf")} </Button>
          <Button
            onClick={() => setShowPrint(true)}
            variant="outline"
            className="border-[#C9A84C]/40 text-[#C9A84C]"
            title={t("books.printPhysicalCopyViaOur")}
          >
            <Printer className="h-4 w-4 mr-2" /> {t("books.printBook")} </Button>
          <Button
            onClick={() => setLocation(`/storefronts?title=${encodeURIComponent(book.title)}`)}
            className="bg-[#C9A84C] text-black font-bold hover:brightness-110"
            title={t("books.publishSellTitle", { defaultValue: "Publish & sell your book" })}
          >
            <Store className="h-4 w-4 mr-2" />
            {t("books.publishSell", { defaultValue: "Publish & Sell" })}
          </Button>
          <Button onClick={() => saveChapter()} disabled={saving} variant="outline" className="border-[#C9A84C]/40 text-[#C9A84C]">
            {saving ? <Loader2 className="h-4 w-4 animate-spin mr-2" /> : <Check className="h-4 w-4 mr-2" />} {t("books.save")} </Button>
        </div>
      </div>

      <div className="flex flex-1 min-h-0">
        {/* Chapter list */}
        <div className="w-64 shrink-0 border-r border-white/10 p-4 overflow-y-auto">
          <p className="text-xs font-bold text-white/50 uppercase tracking-wider mb-3">{t("books.chapters2")}</p>
          <div className="space-y-1">
            {chapters.map((c, i) => (
              <div
                key={c.id}
                onClick={() => selectChapter(c)}
                role="button"
                tabIndex={0}
                aria-label={`${i + 1}. ${c.title}`}
                onKeyDown={(e) => { if (e.target !== e.currentTarget) return; if (e.key === "Enter" || e.key === " ") { e.preventDefault(); selectChapter(c); } }}
                className={`group flex items-center gap-2 px-3 py-2 rounded-lg cursor-pointer text-sm ${
                  c.id === activeChapterId ? "bg-[#C9A84C]/15 text-[#C9A84C] font-semibold" : "text-white/60 hover:bg-white/5"
                }`}
              >
                <FileText className="h-4 w-4 shrink-0" />
                <span className="truncate flex-1">{i + 1}. {c.title}</span>
                {confirmDeleteChapterId === c.id ? (
                  <span className="flex shrink-0 items-center gap-1" onClick={(e) => e.stopPropagation()}>
                    <button
                      onClick={() => deleteChapter(c.id)}
                      aria-label={t("books.deleteChapter")}
                      title={i18n.t("books.deleteThisChapter")}
                      className="rounded-md bg-red-500 px-2 py-1 text-[11px] font-bold text-black transition hover:brightness-110"
                    >
                      {t("coachTracker.confirmDelete", { defaultValue: "Remove" })}
                    </button>
                    <button
                      onClick={() => setConfirmDeleteChapterId(null)}
                      className="rounded-md border border-white/15 px-2 py-1 text-[11px] font-bold text-white/60 transition hover:text-white"
                    >
                      {t("coachTracker.cancelDelete", { defaultValue: "Keep" })}
                    </button>
                  </span>
                ) : (
                  <button
                    aria-label={t("books.deleteChapter")}
                    onClick={(e) => { e.stopPropagation(); setConfirmDeleteChapterId(c.id); }}
                    className="opacity-0 group-hover:opacity-100 text-white/50 hover:text-red-400"
                  >
                    <Trash2 className="h-3.5 w-3.5" />
                  </button>
                )}
              </div>
            ))}
          </div>
          <div className="mt-4 flex gap-2">
            <Input aria-label={t("books.newChapterTitle")}
              value={newChapterTitle}
              onChange={(e) => setNewChapterTitle(e.target.value)}
              placeholder={t("books.newChapterTitle")}
              className="bg-white/5 border-white/10 text-sm"
              onKeyDown={(e) => e.key === "Enter" && addChapter()}
            />
            <Button onClick={addChapter} disabled={addingChapter} size="icon" className="bg-[#C9A84C] text-black shrink-0">
              {addingChapter ? <Loader2 className="h-4 w-4 animate-spin" /> : <Plus className="h-4 w-4" />}
            </Button>
          </div>
        </div>

        {/* Editor */}
        <div className="flex-1 min-w-0 p-6 overflow-y-auto">
          {activeChapter ? (
            <>
              <Input aria-label={t("books.chapter")}
                value={activeChapter.title}
                onChange={(e) => {
                  const t = e.target.value;
                  setChapters((cs) => cs.map((c) => (c.id === activeChapter.id ? { ...c, title: t } : c)));
                }}
                onBlur={async () => {
                  await confirmedFetch(`/api/books/${book.id}/chapters/${activeChapter.id}`, {
                    method: "PUT",
                    headers: { "Content-Type": "application/json" },
                    body: JSON.stringify({ title: activeChapter.title }),
                    skipConfirm: true,
                  });
                }}
                className="text-2xl font-bold bg-transparent border-none px-0 mb-4 text-[#f5e6b8]"
                style={{ fontFamily: "Georgia, serif" }}
              />
              {/* Chapter plan — the chapter's ai_notes (seeded by a
                  starter template's guidance, or written by a rail).
                  A guide only: the author writes over the chapter
                  freely; the plan itself is never part of the book. */}
              {activeChapter.aiNotes && (
                <div className="mb-4 rounded-xl border border-[#C9A84C]/25 bg-[#C9A84C]/[0.05] p-3.5" data-testid="chapter-plan">
                  <p className="flex items-center gap-1.5 text-xs font-bold uppercase tracking-wider text-[#C9A84C]">
                    <ListOrdered className="h-3.5 w-3.5" />
                    {t("books.chapterPlan", { defaultValue: "Chapter plan" })}
                  </p>
                  <p className="text-white/55 text-sm leading-relaxed mt-1.5">{activeChapter.aiNotes}</p>
                </div>
              )}
              <Textarea aria-label={t("books.startWritingOrAskAI")}
                value={content}
                onChange={(e) => handleContentChange(e.target.value)}
                placeholder={t("books.startWritingOrAskAI")}
                className="min-h-[50vh] bg-white/[0.02] border-white/10 text-white/90 leading-relaxed text-base"
                style={{ fontFamily: "Georgia, serif", fontSize: "17px", lineHeight: "1.8" }}
              />
              <p className="text-white/50 text-xs mt-2">{countWords(content).toLocaleString()} {t("books.wordsInThisChapter")}</p>
            </>
          ) : (
            <div className="text-center py-20 text-white/50">
              <PenLine className="h-10 w-10 mx-auto mb-4 text-[#C9A84C]/40" />
              <p>{t("books.addChapterToStartWriting")}</p>
            </div>
          )}
        </div>

        {/* AI assist panel */}
        <AiAssistPanel
          book={book}
          chapter={activeChapter}
          chapterContent={content}
          onInsert={(text) => handleContentChange(content ? `${content}\n\n${text}` : text)}
        />
      </div>

      {/* Rank 6a: every creation ends in the Get Paid finale. */}
      <div className="mx-auto w-full max-w-5xl px-4 pb-12">
        <CreationFinale surfaceId="books" />
      </div>

      {showPrint && (
        <PrintBookModal book={book} onClose={() => setShowPrint(false)} />
      )}
    </div>
  );
}

/* ── AI writing assistance panel ── */

interface ShippingForm {
  name: string;
  street1: string;
  street2: string;
  city: string;
  state_code: string;
  country_code: string;
  postcode: string;
  phone_number: string;
  contactEmail: string;
}

interface QuoteResult {
  podPackageId: string;
  pageCount: number;
  quantity: number;
  printCostUsd: number;
  currency: string;
  shippingOptions: Array<{ id: string; label: string; costUsd: number; currency: string; deliveryEstimate: string | null }>;
  priceVb: number;
  markup: number;
}

function PrintBookModal({ book, onClose }: { book: Book; onClose: () => void }) {
  const { t } = useTranslation();
  const isLight = useIsLightTheme();
  const { confirmedFetch } = useConfirmedApi();
  const { toast } = useToast();
  const [step, setStep] = useState<"form" | "quote" | "done">("form");
  const dialogRef = useModalA11y<HTMLDivElement>(true, onClose);
  const [quoting, setQuoting] = useState(false);
  const [ordering, setOrdering] = useState(false);
  const [quote, setQuote] = useState<QuoteResult | null>(null);
  const [quantity, setQuantity] = useState(1);
  const [color, setColor] = useState<"bw" | "color">("bw");
  const [shippingLevel, setShippingLevel] = useState("MAIL");
  const [orderResult, setOrderResult] = useState<{ orderId: string; priceVb: number; totalUsd: number } | null>(null);
  const [form, setForm] = useState<ShippingForm>({
    name: "", street1: "", street2: "", city: "", state_code: "",
    country_code: "US", postcode: "", phone_number: "", contactEmail: "",
  });
  /* Per-attempt idempotency key for the print order (D-04): minted on
     the first Place Order click and reused by every retry of THIS
     submission, so a double-click or a retry after a timeout replays
     the one server order instead of charging again or printing twice.
     Cleared once an order lands — the next order is a new purchase
     and must charge full price. */
  const orderAttemptKey = useRef("");

  const set = (k: keyof ShippingForm) => (e: React.ChangeEvent<HTMLInputElement>) =>
    setForm((f) => ({ ...f, [k]: e.target.value }));

  const getQuote = async () => {
    if (!form.name || !form.street1 || !form.city || !form.postcode || !form.phone_number || !form.contactEmail) {
      toast({ title: i18n.t("books.fillInShippingDetailsFirst"), variant: "destructive" });
      return;
    }
    setQuoting(true);
    try {
      const res = await confirmedFetch(`/api/books/${book.id}/print/quote`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          countryCode: form.country_code || "US",
          stateCode: form.state_code || undefined,
          postcode: form.postcode,
          quantity,
          color,
        }),
      });
      if (!res) { setQuoting(false); return; } // user cancelled
      const data = await res.json();
      if (!res.ok) throw new Error(apiErrorMessage(data, i18n.t("books.quoteFailed")));
      setQuote(data);
      if (data.shippingOptions?.length > 0 && !data.shippingOptions.some((s: any) => s.id === shippingLevel)) {
        setShippingLevel(data.shippingOptions[0].id);
      }
      setStep("quote");
    } catch (err) {
      toast({ title: i18n.t("books.quoteFailed"), description: err instanceof Error ? err.message : undefined, variant: "destructive" });
    } finally {
      setQuoting(false);
    }
  };

  const placeOrder = async () => {
    setOrdering(true);
    if (!orderAttemptKey.current) {
      orderAttemptKey.current =
        typeof crypto !== "undefined" && "randomUUID" in crypto
          ? crypto.randomUUID()
          : `book-order-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
    }
    try {
      const res = await confirmedFetch(`/api/books/${book.id}/print/order`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          shippingAddress: {
            name: form.name,
            street1: form.street1,
            ...(form.street2 ? { street2: form.street2 } : {}),
            city: form.city,
            ...(form.state_code ? { state_code: form.state_code } : {}),
            country_code: form.country_code || "US",
            postcode: form.postcode,
            phone_number: form.phone_number,
          },
          shippingLevel,
          quantity,
          color,
          contactEmail: form.contactEmail,
          idempotencyKey: orderAttemptKey.current,
        }),
        /* A4-19: the print charge is variable (quote-derived) and has
           no registry row, so without this the confirmation dialog
           could never fire — pass the modal's quoted total as the
           overrideCost (the house variable-price mechanism). */
        overrideCost: totalVb,
      });
      if (!res) { setOrdering(false); return; } // user cancelled
      const data = await res.json();
      if (!res.ok) throw new Error(apiErrorMessage(data, i18n.t("books.orderFailed")));
      /* The order landed under this attempt key — the next order is a
         distinct purchase and gets a fresh key (and a full charge). */
      orderAttemptKey.current = "";
      setOrderResult(data);
      setStep("done");
      toast({ title: i18n.t("books.printOrderPlaced") });
    } catch (err) {
      toast({ title: i18n.t("books.orderFailed"), description: err instanceof Error ? err.message : undefined, variant: "destructive" });
    } finally {
      setOrdering(false);
    }
  };

  const chosenShipping = quote?.shippingOptions.find((s) => s.id === shippingLevel);
  const totalUsd = (quote?.printCostUsd ?? 0) + (chosenShipping?.costUsd ?? 0);
  const totalVb = Math.ceil(totalUsd * 100 * 2 * (quote?.markup ?? 1.5));

  return (
    <div ref={dialogRef} tabIndex={-1} role="dialog" aria-modal="true" className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 p-4" onClick={onClose}>
      <div
        className="w-full max-w-lg max-h-[90vh] overflow-y-auto rounded-xl border border-[#C9A84C]/30 bg-[#141414] p-6"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-center justify-between mb-4">
          <h2 className="text-lg font-bold text-[#C9A84C]" style={{ fontFamily: "Georgia, serif" }}>
            <Printer className="inline h-5 w-5 mr-2 -mt-1" /> {t("books.print")}{book.title}"
          </h2>
          <button aria-label={t("books.close")} onClick={onClose} className="text-white/50 hover:text-white"><X className="h-5 w-5" /></button>
        </div>

        {step === "form" && (
          <div className="space-y-3">
            <p className="text-white/60 text-sm">{t("books.n69PaperbackPrintedOn")}</p>
            <div className="grid grid-cols-2 gap-3">
              <div>
                <Label className="text-white/60 text-xs">{t("books.copies")}</Label>
                <Input aria-label={t("books.copies")} type="number" min={1} max={100} value={quantity} onChange={(e) => setQuantity(Math.max(1, Number(e.target.value) || 1))} className="bg-black/40 border-white/10" />
              </div>
              <div>
                <Label className="text-white/60 text-xs">{t("books.interior")}</Label>
                <div className="flex gap-2 mt-1">
                  {(["bw", "color"] as const).map((c) => (
                    <button
                      key={c}
                      onClick={() => setColor(c)}
                      className={`px-3 py-1.5 rounded-lg text-sm border ${color === c ? "border-[#C9A84C] text-[#C9A84C]" : "border-white/10 text-white/50"}`}
                    >
                      {c === "bw" ? t("books.bW") : t("books.color")}
                    </button>
                  ))}
                </div>
              </div>
            </div>
            <div className="grid grid-cols-2 gap-3">
              <div className="col-span-2"><Label className="text-white/60 text-xs">{t("books.fullName")}</Label><Input aria-label={t("books.fullName")} value={form.name} onChange={set("name")} className="bg-black/40 border-white/10" /></div>
              <div className="col-span-2"><Label className="text-white/60 text-xs">{t("books.streetAddress")}</Label><Input aria-label={t("books.streetAddress")} value={form.street1} onChange={set("street1")} className="bg-black/40 border-white/10" /></div>
              <div className="col-span-2"><Label className="text-white/60 text-xs">{t("books.aptSuiteOptional")}</Label><Input aria-label={t("books.aptSuiteOptional")} value={form.street2} onChange={set("street2")} className="bg-black/40 border-white/10" /></div>
              <div><Label className="text-white/60 text-xs">{t("books.city")}</Label><Input aria-label={t("books.city")} value={form.city} onChange={set("city")} className="bg-black/40 border-white/10" /></div>
              <div><Label className="text-white/60 text-xs">{t("books.state")}</Label><Input aria-label={t("books.state")} value={form.state_code} onChange={set("state_code")} className="bg-black/40 border-white/10" /></div>
              <div><Label className="text-white/60 text-xs">{t("books.postalCode")}</Label><Input aria-label={t("books.postalCode")} value={form.postcode} onChange={set("postcode")} className="bg-black/40 border-white/10" /></div>
              <div><Label className="text-white/60 text-xs">{t("books.country")}</Label><Input aria-label={t("books.country")} value={form.country_code} onChange={set("country_code")} maxLength={2} className="bg-black/40 border-white/10" /></div>
              <div className="col-span-2"><Label className="text-white/60 text-xs">{t("books.phone")}</Label><Input aria-label={t("books.phone")} value={form.phone_number} onChange={set("phone_number")} className="bg-black/40 border-white/10" /></div>
              <div className="col-span-2"><Label className="text-white/60 text-xs">{t("books.emailOrderUpdates")}</Label><Input aria-label={t("books.emailOrderUpdates")} type="email" value={form.contactEmail} onChange={set("contactEmail")} className="bg-black/40 border-white/10" /></div>
            </div>
            <Button onClick={getQuote} disabled={quoting} className="w-full bg-[#C9A84C] text-black hover:bg-[#b8963e] font-bold">
              {quoting ? <Loader2 className="h-4 w-4 animate-spin mr-2" /> : null} {t("books.getPrintQuote")} </Button>
          </div>
        )}

        {step === "quote" && quote && (
          <div className="space-y-4">
            <div className={`rounded-lg border p-4 space-y-2 text-sm ${isLight ? "border-[#C9A84C]/30 bg-[#F7ECD2]/70" : "border-white/10 bg-black/40"}`}>
              <div className="flex justify-between"><span className="text-white/60">{quote.quantity} {t("books.n69Paperback")}{quote.pageCount} {t("books.pages")}</span><span className="text-white font-bold">${quote.printCostUsd.toFixed(2)}</span></div>
              <div>
                <Label className="text-white/60 text-xs">{t("books.shipping")}</Label>
                <div className="space-y-1 mt-1">
                  {quote.shippingOptions.map((s) => (
                    <button
                      key={s.id}
                      onClick={() => setShippingLevel(s.id)}
                      className={`w-full flex justify-between px-3 py-2 rounded-lg text-sm border ${shippingLevel === s.id ? "border-[#C9A84C] text-white" : "border-white/10 text-white/60"}`}
                    >
                      <span>{s.label}{s.deliveryEstimate ? ` · ${s.deliveryEstimate}` : ""}</span>
                      <span className="font-bold">${s.costUsd.toFixed(2)}</span>
                    </button>
                  ))}
                </div>
              </div>
              <div className="flex justify-between pt-2 border-t border-white/10">
                <span className="text-white/60">{t("books.total")}</span>
                <span className="text-[#C9A84C] font-black text-lg">{totalVb.toLocaleString()} {t("books.vb")} <span className="text-white/50 text-xs font-normal">(${totalUsd.toFixed(2)})</span></span>
              </div>
            </div>
            <div className="flex gap-2">
              <Button onClick={() => setStep("form")} variant="outline" className="border-white/20 text-white/70">{t("books.back")}</Button>
              <Button onClick={placeOrder} disabled={ordering} className="flex-1 bg-[#C9A84C] text-black hover:bg-[#b8963e] font-bold">
                {ordering ? <Loader2 className="h-4 w-4 animate-spin mr-2" /> : <Package className="h-4 w-4 mr-2" />} {t("books.confirmOrder")} {totalVb.toLocaleString()} {t("books.vb")} </Button>
            </div>
            <p className="text-white/50 text-xs">{t("books.chargedInVisualBucsNow")}</p>
          </div>
        )}

        {step === "done" && orderResult && (
          <div className="text-center space-y-3 py-4">
            <Check className="h-12 w-12 mx-auto text-[#C9A84C]" />
            <h3 className="text-white font-bold text-lg">{t("books.orderPlaced")}</h3>
            <p className="text-white/60 text-sm">{t("books.yourBookIsHeadingTo")}</p>
            <Button onClick={onClose} className="bg-[#C9A84C] text-black hover:bg-[#b8963e] font-bold">{t("books.done")}</Button>
          </div>
        )}
      </div>
    </div>
  );
}

/* ── AI writing assistance panel ── */

function AiAssistPanel({
  book, chapter, chapterContent, onInsert,
}: {
  book: Book;
  chapter: Chapter | null;
  chapterContent: string;
  onInsert: (text: string) => void;
}) {
  const { t } = useTranslation();
  const { confirmedFetch } = useConfirmedApi();
  const { toast } = useToast();
  const [instruction, setInstruction] = useState("");
  const [running, setRunning] = useState<AssistAction | null>(null);
  const [result, setResult] = useState<{ action: AssistAction; text: string } | null>(null);

  const runAssist = async (action: AssistAction) => {
    const needsChapter = ASSIST_ACTIONS.find((a) => a.id === action)?.chapterOnly;
    if (needsChapter && !chapter) {
      toast({ title: i18n.t("books.selectChapterFirst"), variant: "destructive" });
      return;
    }
    setRunning(action);
    setResult(null);
    try {
      const res = await confirmedFetch("/api/books/ai/assist", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          bookId: book.id,
          chapterId: chapter?.id,
          action,
          text: needsChapter ? chapterContent : (book.description ?? ""),
          instruction,
        }),
        /* 100 VB per assist — show the standard confirm. */
        overrideCost: 100,
        overrideFeature: i18n.t("books.thyBooksAIWritingAssist"),
      });
      if (!res) return; /* user cancelled */
      const data = await res.json();
      if (!res.ok) {
        toast({ title: apiErrorMessage(data, i18n.t("books.aiAssistFailed")), variant: "destructive" });
        return;
      }
      setResult({ action, text: data.result });
    } catch {
      toast({ title: i18n.t("books.aiAssistFailed"), variant: "destructive" });
    } finally {
      setRunning(null);
    }
  };

  return (
    <div className="w-80 shrink-0 border-l border-white/10 p-4 overflow-y-auto bg-white/[0.01]">
      <div className="flex items-center gap-2 mb-1">
        <Sparkles className="h-4 w-4 text-[#C9A84C]" />
        <p className="text-sm font-bold text-[#C9A84C]">{t("books.aiGhostwriter")}</p>
      </div>
      <p className="text-white/50 text-xs mb-4">{t("books.n100VisualBucsPerAssist")}</p>

      <Textarea aria-label={t("books.optionalInstructionEGMake")}
        value={instruction}
        onChange={(e) => setInstruction(e.target.value)}
        placeholder={t("books.optionalInstructionEGMake")}
        rows={2}
        className="bg-white/5 border-white/10 text-sm mb-3"
      />

      <div className="grid grid-cols-2 gap-2 mb-4">
        {ASSIST_ACTIONS.map((a) => (
          <Button
            key={a.id}
            onClick={() => runAssist(a.id)}
            disabled={running !== null}
            variant="outline"
            size="sm"
            className="border-white/10 text-white/70 hover:border-[#C9A84C]/50 hover:text-[#C9A84C] text-xs justify-start"
          >
            {running === a.id ? <Loader2 className="h-3.5 w-3.5 mr-1.5 animate-spin" /> : <a.icon className="h-3.5 w-3.5 mr-1.5" />}
            {a.label}
          </Button>
        ))}
      </div>

      {result && (
        <div className="border border-[#C9A84C]/30 rounded-xl p-3 bg-[#C9A84C]/[0.04]">
          <div className="flex items-center gap-1.5 mb-2">
            <Lightbulb className="h-3.5 w-3.5 text-[#C9A84C]" />
            <p className="text-xs font-bold text-[#C9A84C] capitalize">{result.action.replace("-", " ")}</p>
          </div>
          <p className="text-white/80 text-sm whitespace-pre-wrap max-h-96 overflow-y-auto" style={{ fontFamily: "Georgia, serif" }}>
            {result.text}
          </p>
          <div className="flex gap-2 mt-3">
            <Button
              size="sm"
              onClick={() => { onInsert(result.text); toast({ title: t("books.insertedIntoChapter") }); }}
              className="bg-[#C9A84C] text-black text-xs font-bold flex-1"
              disabled={!chapter || ["outline", "title-ideas", "blurb"].includes(result.action)}
            > {t("books.insertIntoChapter")} </Button>
            <Button size="sm" variant="outline" onClick={() => setResult(null)} className="text-xs border-white/10"> {t("books.dismiss")} </Button>
          </div>
        </div>
      )}

      {!result && !running && (
        <p className="text-white/50 text-xs leading-relaxed"> {t("books.pickActionAboveContinueWriting")} </p>
      )}
    </div>
  );
}

function countWords(text: string): number {
  const words = text.trim().split(/\s+/).filter(Boolean);
  return text.trim() ? words.length : 0;
}
