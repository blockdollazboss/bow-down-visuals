import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { CheckCircle2, Clock, Image as ImageIcon, Send } from "lucide-react";
import { plainErrorText } from "@/lib/api-error";
import { NativeErrorState, NativeLoadingState } from "@/components/world/native/NativeStates";
import { ReportButton } from "@/components/social/ReportButton";
import {
  FAN_ART_STATUS_KEYS,
  fanArtMineForSlug,
  fanArtWallViewState,
  fetchMyFanArtSubmissions,
  fetchPublicFanArtWall,
  submitFanArtPiece,
  type FanArtLoadStatus,
  type FanArtPieceDto,
} from "@/lib/world/fan-art-wall";

/* ─── Fan Art Wall, in-World (Stack 50 Wave 6, B6-03) ───────
   The Gallery-wall block of a visited creator's room (the
   creator-gallery station). The 2D section
   (artist/FanArtWallSection) couldn't mount here as-is —
   it renders in the artist page's --ap-* theme, links out
   to /artist/:slug, /artist-setup and /login (ejections,
   against P2), and returns null while loading — so the
   block is rebuilt in house style on the SAME rails and
   the SAME render decision (lib/world/fan-art-wall rides
   lib/profile-website's fetchers + fanArtWallViewState
   verbatim): the approved-pieces wall (the server only
   ever sends approved pieces to the wall rail), the fan's
   submit form (free; the piece is born PENDING and the
   form says so plainly), and the signed-in fan's own
   submissions with their live status. Reports reuse the
   shared member report rail (ReportButton, target
   "fan_art"), exactly as on 2D.
   Honest states (P3): a failed wall load is an error +
   retry, never a fake-empty wall; the mine strip's failure
   is named with its own retry while the wall stands. */

export function FanArtWallBlock({
  slug,
  creatorName,
  isLight,
  isGuest,
  isOwnRoom,
}: {
  slug: string;
  creatorName: string;
  isLight: boolean;
  isGuest: boolean;
  isOwnRoom: boolean;
}) {
  const { t } = useTranslation();
  const muted = isLight ? "text-[#6B5B36]" : "text-white/50";
  const strong = isLight ? "text-[#2a1e07]" : "text-white";
  const cardCls = isLight ? "border-[#C9A84C]/40 bg-white/50" : "border-white/10 bg-white/5";
  const goldBtn =
    "inline-flex items-center gap-2 rounded-full bg-[#d4af37] px-5 py-2 text-xs font-bold text-black transition hover:scale-105 disabled:opacity-60 bdv-touch-target";
  const inputCls = `w-full rounded-lg border px-3 py-2 text-sm outline-none ${
    isLight ? "border-[#C9A84C]/40 bg-white/70 text-[#2a1e07]" : "border-white/15 bg-white/5 text-white"
  }`;

  const [pieces, setPieces] = useState<FanArtPieceDto[]>([]);
  const [status, setStatus] = useState<FanArtLoadStatus>("loading");
  const [retryNonce, setRetryNonce] = useState(0);
  const [mine, setMine] = useState<FanArtPieceDto[]>([]);
  const [mineFailed, setMineFailed] = useState(false);
  const [mineNonce, setMineNonce] = useState(0);

  /* Submit form state */
  const [formOpen, setFormOpen] = useState(false);
  const [artTitle, setArtTitle] = useState("");
  const [imageUrl, setImageUrl] = useState("");
  const [note, setNote] = useState("");
  const [sending, setSending] = useState(false);
  const [formError, setFormError] = useState<string | null>(null);
  const [justSent, setJustSent] = useState(false);

  useEffect(() => {
    let cancelled = false;
    setStatus("loading");
    (async () => {
      try {
        const wall = await fetchPublicFanArtWall(slug);
        if (!cancelled) {
          setPieces(wall.pieces);
          setStatus("ready");
        }
      } catch {
        if (!cancelled) setStatus("error");
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [slug, retryNonce]);

  /* The signed-in fan's own pieces on this wall, with live
     status — members only, never the room's own host. */
  useEffect(() => {
    if (isGuest || isOwnRoom) return;
    let cancelled = false;
    (async () => {
      try {
        const all = await fetchMyFanArtSubmissions();
        if (!cancelled) {
          setMine(fanArtMineForSlug(all, slug));
          setMineFailed(false);
        }
      } catch {
        if (!cancelled) setMineFailed(true);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [isGuest, isOwnRoom, slug, justSent, mineNonce]);

  const view = fanArtWallViewState({ status, count: pieces.length, isOwner: isOwnRoom });
  /* A visitor-empty wall hides ONLY when there's no door to
     show: a signed-in fan still gets the submit invitation. */
  if (view === "hidden" && isGuest) return null;

  async function send() {
    setSending(true);
    setFormError(null);
    try {
      const piece = await submitFanArtPiece(slug, {
        title: artTitle,
        imageUrl,
        ...(note.trim() ? { note: note.trim() } : {}),
      });
      setMine((prev) => [piece, ...prev]);
      setArtTitle("");
      setImageUrl("");
      setNote("");
      setFormOpen(false);
      setJustSent(true);
    } catch (e) {
      setFormError(plainErrorText(e, t("worldFanArtWall.submitFailedFallback")));
    } finally {
      setSending(false);
    }
  }

  return (
    <section className="space-y-3" data-testid="world-fan-art-wall">
      <div className="flex items-center gap-2 px-1">
        <ImageIcon className="h-5 w-5 text-[#d4af37]" />
        <p className={`text-base font-black ${strong}`}>{t("worldFanArtWall.title")}</p>
        <span className={`text-xs font-semibold ${muted}`}>
          {t("worldFanArtWall.subtitle", { name: creatorName })}
        </span>
      </div>

      {view === "loading" ? (
        <NativeLoadingState isLight={isLight} message={t("worldFanArtWall.loading")} />
      ) : view === "error" ? (
        <div data-testid="world-fan-art-wall-failed">
          <NativeErrorState
            isLight={isLight}
            title={t("worldFanArtWall.loadFailedTitle")}
            message={t("worldFanArtWall.loadFailedMessage")}
            onRetry={() => setRetryNonce((n) => n + 1)}
          />
        </div>
      ) : view === "owner-empty" ? (
        <div className={`rounded-xl border border-dashed px-4 py-6 text-center ${cardCls}`} data-testid="world-fan-art-wall-owner-empty">
          <ImageIcon className="mx-auto h-6 w-6 text-[#d4af37]" />
          <p className={`mt-2 text-sm font-semibold ${strong}`}>{t("worldFanArtWall.ownerEmptyTitle")}</p>
          <p className={`mx-auto mt-1 max-w-sm text-xs ${muted}`}>{t("worldFanArtWall.ownerEmptyMessage")}</p>
        </div>
      ) : view === "wall" ? (
        <div className="grid grid-cols-2 gap-3 sm:grid-cols-3" data-testid="world-fan-art-wall-grid">
          {pieces.map((p) => (
            <figure key={p.id} className={`overflow-hidden rounded-xl border ${cardCls}`} data-testid="world-fan-art-wall-piece">
              <img
                src={p.imageUrl}
                alt={`${p.title} — fan art by ${p.artistName}`}
                className="aspect-square w-full object-cover"
                loading="lazy"
              />
              <figcaption className="px-3 py-2.5">
                <p className={`truncate text-sm font-semibold ${strong}`} title={p.title}>
                  {p.title}
                </p>
                <p className={`mt-0.5 flex items-center gap-1.5 text-xs ${muted}`}>
                  <span>{t("worldFanArtWall.byArtist", { name: p.artistName })}</span>
                  <span className="ml-auto">
                    <ReportButton targetType="fan_art" targetId={p.id} variant="icon" />
                  </span>
                </p>
                {p.note ? (
                  <p className={`mt-1 line-clamp-2 text-xs italic ${muted}`}>“{p.note}”</p>
                ) : null}
              </figcaption>
            </figure>
          ))}
        </div>
      ) : (
        /* view === "hidden": a signed-in fan looking at an
           empty wall — the submit invitation below is the
           whole surface. */
        <p className={`px-1 text-sm ${muted}`} data-testid="world-fan-art-wall-visitor-empty">
          {t("worldFanArtWall.visitorEmpty")}
        </p>
      )}

      {/* The fan's own submissions on this wall — status is
          always visible to the artist, credit attached. */}
      {!isGuest && !isOwnRoom && mine.length > 0 ? (
        <div className="space-y-1.5 px-1" data-testid="world-fan-art-wall-mine">
          <p className={`text-xs font-black uppercase tracking-[0.12em] ${muted}`}>
            {t("worldFanArtWall.mineHeading")}
          </p>
          {mine.map((p) => (
            <p key={p.id} className={`flex items-center gap-2 text-xs ${muted}`}>
              {p.status === "approved" ? (
                <CheckCircle2 className="h-3.5 w-3.5 shrink-0 text-emerald-500" />
              ) : (
                <Clock className="h-3.5 w-3.5 shrink-0" />
              )}
              <span className={`font-semibold ${strong}`}>“{p.title}”</span>
              <span>— {t(FAN_ART_STATUS_KEYS[p.status])}</span>
            </p>
          ))}
        </div>
      ) : null}

      {!isGuest && !isOwnRoom && mineFailed ? (
        <p className={`flex items-center gap-2 px-1 text-xs font-semibold ${isLight ? "text-[#92600a]" : "text-amber-300"}`} data-testid="world-fan-art-wall-mine-failed">
          {t("worldFanArtWall.mineLoadFailed")}
          <button
            type="button"
            className="underline"
            onClick={() => setMineNonce((n) => n + 1)}
          >
            {t("worldCreateMedia.tryAgain")}
          </button>
        </p>
      ) : null}

      {justSent ? (
        <p className="flex items-center gap-2 px-1 text-xs font-semibold text-emerald-500" role="status">
          <CheckCircle2 className="h-4 w-4" />
          {t("worldFanArtWall.sentLine", { name: creatorName })}
        </p>
      ) : null}

      {/* Submit door — signed-in fans only, never the owner
          (their own work belongs in their own sections). */}
      {!isGuest && !isOwnRoom && view !== "error" && view !== "loading" ? (
        <div className="px-1">
          {!formOpen ? (
            <button
              type="button"
              onClick={() => setFormOpen(true)}
              className={goldBtn}
              data-testid="world-fan-art-wall-submit-open"
            >
              <Send className="h-3.5 w-3.5" /> {t("worldFanArtWall.submitOpen", { name: creatorName })}
            </button>
          ) : (
            <form
              className={`space-y-2 rounded-xl border p-4 ${cardCls}`}
              onSubmit={(e) => {
                e.preventDefault();
                void send();
              }}
            >
              <p className={`text-xs ${muted}`}>{t("worldFanArtWall.submitIntro", { name: creatorName })}</p>
              <div>
                <label className={`mb-1 block text-xs font-semibold ${strong}`} htmlFor="world-fan-art-title">
                  {t("worldFanArtWall.fieldTitle")}
                </label>
                <input
                  id="world-fan-art-title"
                  value={artTitle}
                  onChange={(e) => setArtTitle(e.target.value)}
                  maxLength={120}
                  required
                  placeholder={t("worldFanArtWall.fieldTitlePlaceholder")}
                  className={inputCls}
                />
              </div>
              <div>
                <label className={`mb-1 block text-xs font-semibold ${strong}`} htmlFor="world-fan-art-url">
                  {t("worldFanArtWall.fieldUrl")}
                </label>
                <input
                  id="world-fan-art-url"
                  value={imageUrl}
                  onChange={(e) => setImageUrl(e.target.value)}
                  required
                  inputMode="url"
                  placeholder={t("worldFanArtWall.fieldUrlPlaceholder")}
                  className={inputCls}
                />
              </div>
              <div>
                <label className={`mb-1 block text-xs font-semibold ${strong}`} htmlFor="world-fan-art-note">
                  {t("worldFanArtWall.fieldNote", { name: creatorName })}
                </label>
                <textarea
                  id="world-fan-art-note"
                  value={note}
                  onChange={(e) => setNote(e.target.value)}
                  maxLength={500}
                  rows={2}
                  placeholder={t("worldFanArtWall.fieldNotePlaceholder")}
                  className={inputCls}
                />
              </div>
              {formError ? (
                <p className="text-xs font-semibold text-red-500" role="alert">
                  {formError}
                </p>
              ) : null}
              <div className="flex gap-2">
                <button type="submit" disabled={sending} className={goldBtn}>
                  <Send className="h-3.5 w-3.5" /> {sending ? t("worldFanArtWall.sending") : t("worldFanArtWall.send")}
                </button>
                <button
                  type="button"
                  onClick={() => setFormOpen(false)}
                  className={`rounded-full border px-4 py-2 text-xs font-semibold ${isLight ? "border-[#7A5A12]/30 text-[#6B5B36]" : "border-white/15 text-white/75"}`}
                >
                  {t("worldFanArtWall.cancel")}
                </button>
              </div>
            </form>
          )}
        </div>
      ) : null}

      {isGuest && view !== "error" && view !== "loading" ? (
        <p className={`px-1 text-xs ${muted}`}>{t("worldFanArtWall.guestLine", { name: creatorName })}</p>
      ) : null}
    </section>
  );
}
