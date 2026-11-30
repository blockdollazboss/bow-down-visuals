import { useCallback, useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { ChevronLeft, Eye, GalleryHorizontalEnd, Heart, Music, Play } from "lucide-react";
import { NativeCard } from "@/components/world/native/NativeCard";
import { ShowcaseVideoTools } from "@/components/player-upgrades/ShowcaseVideoTools";
import { NativeEmptyState, NativeErrorState, NativeLoadingState } from "@/components/world/native/NativeStates";
import {
  SHOWCASE_TYPE_FILTERS,
  parseShowcaseItem,
  parseShowcaseList,
  showcaseItemPath,
  showcaseLikeCountOf,
  showcaseLikePath,
  showcaseListPath,
  type ShowcaseRow,
  type ShowcaseTypeFilter,
} from "@/lib/world/showcase-desk";

/* ─── Showcase, in-World (Stack 50 Wave 6, B6-07) ───────────
   The community gallery (/showcase) had only its publish
   half in-World: a walker could put a creation on the wall
   from the Studio board but could not browse the gallery,
   open an item, or like one without ejecting to the website.
   This desk stacks in the Community Hall beside ExploreDesk
   and DiscoveryBrowseDesk, on the pages' own public rails
   (lib/world/showcase-desk.ts is the seam): the filterable
   list, the item view drilled into IN the panel (media plays
   here — video and song on their own elements, the
   DiscoveryBrowseDesk pattern), and the like, the gallery's
   only verb, on its free rail.
   Honest states, the 2D page's own split: a failed list or
   item load is an error + retry, never an empty gallery; a
   genuine item 404 is "not found", never an error; an empty
   gallery says so plainly. The like folds the server's
   count — on failure nothing flips and the refusal is named
   inline. Guests browse and like too — the rails are
   public, exactly as the pages are. */

type ListState = { kind: "loading" } | { kind: "error" } | { kind: "ready"; rows: ShowcaseRow[] };
type ItemState =
  | { kind: "loading" }
  | { kind: "error" }
  | { kind: "notfound" }
  | { kind: "ready"; item: ShowcaseRow };

const FILTER_LABEL_KEYS: Record<ShowcaseTypeFilter, string> = {
  "": "worldShowcaseDesk.filterAll",
  image: "worldShowcaseDesk.filterImage",
  video: "worldShowcaseDesk.filterVideo",
  song: "worldShowcaseDesk.filterSong",
};

export function ShowcaseDesk({ isLight }: { isLight: boolean }) {
  const { t } = useTranslation();
  const muted = isLight ? "text-[#6B5B36]" : "text-white/50";
  const strong = isLight ? "text-[#2a1e07]" : "text-white";
  const cardCls = `overflow-hidden rounded-xl border text-left transition ${
    isLight ? "border-[#C9A84C]/40 bg-white/50 hover:bg-white/80" : "border-white/10 bg-white/5 hover:bg-white/10"
  }`;
  const chipCls = (active: boolean) =>
    `inline-flex items-center gap-1.5 rounded-full border px-3 py-1.5 text-xs font-bold transition bdv-touch-target ${
      active
        ? "border-[#d4af37] bg-[#d4af37]/15 text-[#d4af37]"
        : isLight
          ? "border-[#7A5A12]/30 text-[#6B5B36] hover:text-[#2a1e07]"
          : "border-white/15 text-white/75 hover:text-white"
    }`;

  const [typeFilter, setTypeFilter] = useState<ShowcaseTypeFilter>("");
  const [list, setList] = useState<ListState>({ kind: "loading" });
  const [openSlug, setOpenSlug] = useState<string | null>(null);
  const [item, setItem] = useState<ItemState | null>(null);
  const [liked, setLiked] = useState(false);
  const [likeBusy, setLikeBusy] = useState(false);
  const [likeFailed, setLikeFailed] = useState(false);

  const loadList = useCallback(async () => {
    setList({ kind: "loading" });
    try {
      const res = await fetch(showcaseListPath(typeFilter));
      if (!res.ok) throw new Error(`showcase ${res.status}`);
      const parsed = parseShowcaseList(await res.json().catch(() => null));
      if (!parsed) throw new Error("showcase shape");
      setList({ kind: "ready", rows: parsed });
    } catch {
      setList({ kind: "error" });
    }
  }, [typeFilter]);

  useEffect(() => { void loadList(); }, [loadList]);

  const openItem = useCallback(async (slug: string) => {
    setOpenSlug(slug);
    setItem({ kind: "loading" });
    setLiked(false);
    setLikeFailed(false);
    try {
      const res = await fetch(showcaseItemPath(slug));
      if (res.status === 404) {
        setItem({ kind: "notfound" });
        return;
      }
      if (!res.ok) throw new Error(`showcase item ${res.status}`);
      const parsed = parseShowcaseItem(await res.json().catch(() => null));
      if (!parsed) throw new Error("showcase item shape");
      setItem({ kind: "ready", item: parsed });
    } catch {
      setItem({ kind: "error" });
    }
  }, []);

  /* The like — the gallery's only verb, on its free rail.
     The server's count settles the heart (the ChartsBoard
     fold); on failure nothing flips and the refusal is named. */
  const likeItem = async () => {
    if (!openSlug || liked || likeBusy) return;
    setLikeBusy(true);
    setLikeFailed(false);
    try {
      const res = await fetch(showcaseLikePath(openSlug), { method: "POST" });
      if (!res.ok) throw new Error(`like ${res.status}`);
      const count = showcaseLikeCountOf(await res.json().catch(() => null));
      setLiked(true);
      setItem((prev) =>
        prev?.kind === "ready"
          ? { kind: "ready", item: { ...prev.item, likes: count ?? prev.item.likes + 1 } }
          : prev,
      );
    } catch {
      setLikeFailed(true);
    } finally {
      setLikeBusy(false);
    }
  };

  const thumb = (row: ShowcaseRow) => {
    if (row.mediaType === "video") {
      return (
        <span className="relative block aspect-video w-full overflow-hidden bg-black/60">
          {row.thumbnailUrl ? (
            <img src={row.thumbnailUrl} alt={row.title} className="h-full w-full object-cover" loading="lazy" />
          ) : (
            <video src={row.mediaUrl} className="h-full w-full object-cover" preload="metadata" muted playsInline />
          )}
          <span className="absolute inset-0 flex items-center justify-center">
            <span className="rounded-full border border-white/20 bg-black/60 p-2.5">
              <Play className="h-4 w-4 text-white" />
            </span>
          </span>
        </span>
      );
    }
    if (row.mediaType === "song") {
      return (
        <span className={`flex aspect-video w-full items-center justify-center ${isLight ? "bg-[#F3E9CF]" : "bg-white/10"}`}>
          <Music className="h-10 w-10 text-[#d4af37]/70" />
        </span>
      );
    }
    return (
      <span className="block aspect-video w-full overflow-hidden bg-black/60">
        <img src={row.mediaUrl} alt={row.title} className="h-full w-full object-cover" loading="lazy" />
      </span>
    );
  };

  return (
    <NativeCard isLight={isLight} title={t("worldShowcaseDesk.deskTitle")}>
      <div data-testid="world-showcase-desk" className="space-y-4">
        <p className={`flex items-start gap-2 text-xs ${muted}`}>
          <GalleryHorizontalEnd className="mt-0.5 h-3.5 w-3.5 shrink-0 text-[#d4af37]" />
          <span>{t("worldShowcaseDesk.tagline")}</span>
        </p>

        {openSlug ? (
          <div className="space-y-3">
            <button
              type="button"
              data-testid="world-showcase-desk-back"
              className={chipCls(false)}
              onClick={() => { setOpenSlug(null); setItem(null); }}
            >
              <ChevronLeft className="h-3.5 w-3.5" /> {t("worldShowcaseDesk.backToGallery")}
            </button>

            {item?.kind === "loading" ? (
              <NativeLoadingState isLight={isLight} message={t("worldShowcaseDesk.loading")} />
            ) : item?.kind === "error" ? (
              <div data-testid="world-showcase-desk-item-failed">
                <NativeErrorState
                  isLight={isLight}
                  title={t("worldShowcaseDesk.itemLoadFailedTitle")}
                  message={t("worldShowcaseDesk.itemLoadFailedMessage")}
                  onRetry={() => void openItem(openSlug)}
                />
              </div>
            ) : item?.kind === "notfound" ? (
              <div data-testid="world-showcase-desk-item-notfound">
                <NativeEmptyState
                  isLight={isLight}
                  message={t("worldShowcaseDesk.itemNotFound")}
                  detail={t("worldShowcaseDesk.itemNotFoundMessage")}
                />
              </div>
            ) : item?.kind === "ready" ? (
              <div className="space-y-3" data-testid="world-showcase-desk-item">
                <div className={`overflow-hidden rounded-xl border ${isLight ? "border-[#C9A84C]/40 bg-white/50" : "border-white/10 bg-white/5"}`}>
                  {item.item.mediaType === "video" ? (
                    <video
                      src={item.item.mediaUrl}
                      controls
                      poster={item.item.thumbnailUrl ?? undefined}
                      className="max-h-80 w-full bg-black"
                      playsInline
                    />
                  ) : item.item.mediaType === "song" ? (
                    <div className="space-y-3 p-5">
                      <Music className="h-8 w-8 text-[#d4af37]" />
                      <audio src={item.item.mediaUrl} controls className="w-full" />
                    </div>
                  ) : (
                    <img src={item.item.mediaUrl} alt={item.item.title} className="w-full" />
                  )}
                </div>
                <div>
                  <p className={`text-base font-black ${strong}`}>{item.item.title}</p>
                  {item.item.creatorName ? (
                    <p className={`text-xs ${muted}`}>{t("worldShowcaseDesk.byCreator", { name: item.item.creatorName })}</p>
                  ) : null}
                  {item.item.description ? (
                    <p className={`mt-1.5 text-sm ${muted}`}>{item.item.description}</p>
                  ) : null}
                </div>
                <div className="flex flex-wrap items-center gap-3">
                  <button
                    type="button"
                    data-testid="world-showcase-desk-like"
                    aria-label={t("worldShowcaseDesk.likeAria", { title: item.item.title })}
                    onClick={() => void likeItem()}
                    disabled={liked || likeBusy}
                    className={`inline-flex items-center gap-2 rounded-full px-4 py-2 text-sm font-bold transition bdv-touch-target ${
                      liked
                        ? "bg-[#d4af37] text-black"
                        : isLight
                          ? "border border-[#7A5A12]/30 text-[#6B5B36] hover:text-[#2a1e07] disabled:opacity-50"
                          : "border border-white/15 text-white/75 hover:text-white disabled:opacity-50"
                    }`}
                  >
                    <Heart className={`h-4 w-4 ${liked ? "fill-black" : ""}`} /> {item.item.likes}
                  </button>
                  <span className={`inline-flex items-center gap-1.5 text-xs ${muted}`}>
                    <Eye className="h-3.5 w-3.5" /> {t("worldShowcaseDesk.viewsLine", { count: item.item.views })}
                  </span>
                </div>
                {likeFailed ? (
                  <p className={`text-xs font-semibold ${isLight ? "text-[#92600a]" : "text-amber-300"}`} data-testid="world-showcase-desk-like-failed">
                    {t("worldShowcaseDesk.likeFailed")}
                  </p>
                ) : null}
                {/* W9-B23 — the item's video tools, mounted whole:
                    auto-chapters (150 VB generate, the panel's own
                    confirmedFetch) + the thumbnail duel ride inside
                    the component. It renders nothing for non-owners
                    (the chapters read 404s for them), so no gating
                    is needed here — the owner sees their tools. */}
                <div data-testid="world-showcase-desk-video-tools">
                  <ShowcaseVideoTools itemId={item.item.id} />
                </div>
              </div>
            ) : null}
          </div>
        ) : (
          <>
            <div className="flex flex-wrap gap-1.5" data-testid="world-showcase-desk-filters">
              {SHOWCASE_TYPE_FILTERS.map((f) => (
                <button
                  key={f.key || "all"}
                  type="button"
                  data-testid={`world-showcase-desk-filter-${f.key || "all"}`}
                  className={chipCls(typeFilter === f.key)}
                  aria-pressed={typeFilter === f.key}
                  onClick={() => setTypeFilter(f.key)}
                >
                  {t(FILTER_LABEL_KEYS[f.key])}
                </button>
              ))}
            </div>

            {list.kind === "loading" ? (
              <NativeLoadingState isLight={isLight} message={t("worldShowcaseDesk.loading")} />
            ) : list.kind === "error" ? (
              <div data-testid="world-showcase-desk-failed">
                <NativeErrorState
                  isLight={isLight}
                  title={t("worldShowcaseDesk.loadFailedTitle")}
                  message={t("worldShowcaseDesk.loadFailedMessage")}
                  onRetry={() => void loadList()}
                />
              </div>
            ) : list.rows.length === 0 ? (
              <NativeEmptyState
                isLight={isLight}
                message={t("worldShowcaseDesk.emptyMessage")}
                detail={t("worldShowcaseDesk.emptyDetail")}
              />
            ) : (
              <div className="grid gap-3 sm:grid-cols-2" data-testid="world-showcase-desk-grid">
                {list.rows.map((row) => (
                  <button
                    key={row.id}
                    type="button"
                    data-testid="world-showcase-desk-item-card"
                    aria-label={t("worldShowcaseDesk.openItemAria", { title: row.title })}
                    className={cardCls}
                    onClick={() => void openItem(row.slug)}
                  >
                    {thumb(row)}
                    <span className="block p-3">
                      <span className={`block truncate text-sm font-bold ${strong}`}>{row.title}</span>
                      {row.creatorName ? (
                        <span className={`block text-xs ${muted}`}>
                          {t("worldShowcaseDesk.byCreator", { name: row.creatorName })}
                        </span>
                      ) : null}
                      <span className={`mt-1.5 flex items-center gap-3 text-xs ${muted}`}>
                        <span className="inline-flex items-center gap-1">
                          <Heart className="h-3.5 w-3.5" /> {row.likes}
                        </span>
                        <span className="inline-flex items-center gap-1">
                          <Eye className="h-3.5 w-3.5" /> {row.views}
                        </span>
                      </span>
                    </span>
                  </button>
                ))}
              </div>
            )}
          </>
        )}
      </div>
    </NativeCard>
  );
}
