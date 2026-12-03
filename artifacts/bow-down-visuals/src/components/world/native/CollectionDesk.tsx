/**
 * CollectionDesk — the My Studio board's native Fan
 * Collection desk (stack-50 census item 7: your own
 * collection and its visibility switch were 2D-only).
 *
 * The desk is the owner half of pages/fan-collection.tsx:
 * your shelf of real purchases (music, videos, merch) and
 * the switch for whether the collection is public — riding
 * the SAME owner rails through the SAME lib/profile-website
 * helpers the page rides (fetchMyCollection /
 * saveMyCollectionVisibility), so the two can never disagree
 * about what the shelf holds or what the switch says. The
 * flip is never optimistic: the button waits for the rail,
 * and the SAVED visibility is what lands back on the desk.
 * A failed load is an error state with a retry; an empty
 * shelf says so plainly. Free rails — no spend, no confirm,
 * exactly like the page.
 *
 * The share door (stack-20 item 15): the visibility card
 * also carries the page's copy-share-link action, native
 * to the desk — the owner's public collection address
 * (collectionDeskShareUrl over the page's own
 * collectionSharePath) copied in one tap, with the usual
 * copied confirmation and the page's honest private note.
 * A failed clipboard write shows no fake "copied", exactly
 * like the page. No page bounce: the link is copied from
 * inside the World, per the interaction law.
 *
 * Members only by construction: My Studio is a members-only
 * station, so a guest resolves to the guest pitch long
 * before this desk mounts.
 */
import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { Check, Clapperboard, Link2, Lock, Music2, Package, ShoppingBag } from "lucide-react";
import { NativeEmptyState, NativeErrorState, NativeLoadingState } from "./NativeStates";
import {
  collectionMoney,
  fetchMyCollection,
  saveMyCollectionVisibility,
  type FanCollection,
} from "@/lib/profile-website";
import {
  collectionDeskShareUrl,
  collectionDeskView,
  nextCollectionVisibility,
} from "@/lib/world/collection-desk";

const KIND_ICON = { track: Music2, video: Clapperboard, product: Package } as const;

export function CollectionDesk({ isLight }: { isLight: boolean }) {
  const { t } = useTranslation();
  const [collection, setCollection] = useState<FanCollection | null>(null);
  const [failed, setFailed] = useState(false);
  const [retryNonce, setRetryNonce] = useState(0);
  const [savingVisibility, setSavingVisibility] = useState(false);
  const [copiedLink, setCopiedLink] = useState(false);

  useEffect(() => {
    let cancelled = false;
    (async () => {
      setFailed(false);
      try {
        const mine = await fetchMyCollection();
        if (!cancelled) setCollection(mine);
      } catch {
        /* A failed load is an error state with a retry — never
           a quiet desk dressed as an empty shelf. */
        if (!cancelled) setFailed(true);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [retryNonce]);

  /* The share door, the page's own pattern: copy the public
     address, flash the confirmation, and never fake it when
     the clipboard refuses. */
  const copyShareLink = async () => {
    if (!collection) return;
    try {
      await navigator.clipboard.writeText(
        collectionDeskShareUrl(window.location.origin, collection.fan.slug),
      );
      setCopiedLink(true);
      setTimeout(() => setCopiedLink(false), 2000);
    } catch {
      /* Clipboard unavailable — no fake "copied". */
    }
  };

  const flipVisibility = async () => {
    if (!collection || savingVisibility) return;
    const next = nextCollectionVisibility(collection.visibility);
    setSavingVisibility(true);
    try {
      const saved = await saveMyCollectionVisibility(next);
      setCollection({ ...collection, visibility: saved });
    } catch {
      /* Honest, like the page: the switch just doesn't move;
         the label still shows the saved state. */
    } finally {
      setSavingVisibility(false);
    }
  };

  const muted = isLight ? "text-[#6B5B36]" : "text-white/50";
  const strong = isLight ? "text-[#2a1e07]" : "text-white";
  const cardCls = isLight ? "border-[#C9A84C]/40 bg-white/50" : "border-white/10 bg-white/5";

  const kindLabel = (kind: keyof typeof KIND_ICON): string =>
    kind === "track"
      ? t("worldCollection.kindTrack")
      : kind === "video"
        ? t("worldCollection.kindVideo")
        : t("worldCollection.kindProduct");

  return (
    <div className="space-y-4" data-testid="world-collection-desk">
      <div>
        <p className={`text-base font-black ${strong}`}>{t("worldCollection.title")}</p>
        <p className={`text-xs ${muted}`}>{t("worldCollection.subtitle")}</p>
      </div>

      {failed ? (
        <NativeErrorState
          isLight={isLight}
          message={t("worldCollection.loadError")}
          onRetry={() => setRetryNonce((n) => n + 1)}
        />
      ) : collection === null ? (
        <NativeLoadingState isLight={isLight} message={t("worldCollection.loading")} />
      ) : (
        <>
          <div
            className={`flex flex-wrap items-center gap-3 rounded-xl border px-4 py-3 ${cardCls}`}
            data-testid="world-collection-visibility"
          >
            <p className={`text-xs ${muted}`}>
              {collection.visibility === "public"
                ? t("worldCollection.visibilityPublic")
                : t("worldCollection.visibilityPrivate")}
            </p>
            <button
              type="button"
              disabled={savingVisibility}
              onClick={() => void flipVisibility()}
              className="bdv-touch-target ml-auto inline-flex items-center gap-2 rounded-full bg-[#d4af37] px-4 py-1.5 text-xs font-bold text-black transition hover:scale-105 disabled:opacity-50"
            >
              {collection.visibility === "public" ? (
                <Lock className="h-3.5 w-3.5" />
              ) : (
                <ShoppingBag className="h-3.5 w-3.5" />
              )}
              {collection.visibility === "public"
                ? t("worldCollection.makePrivate")
                : t("worldCollection.makePublic")}
            </button>
            <button
              type="button"
              onClick={() => void copyShareLink()}
              data-testid="world-collection-copy-share-link"
              className={`inline-flex items-center gap-2 rounded-full border px-4 py-1.5 text-xs font-bold transition hover:scale-105 ${
                isLight ? "border-[#C9A84C]/60 text-[#6B5B36]" : "border-[#d4af37]/60 text-[#d4af37]"
              }`}
            >
              {copiedLink ? <Check className="h-3.5 w-3.5" /> : <Link2 className="h-3.5 w-3.5" />}
              {copiedLink ? t("worldCollection.shareCopied") : t("worldCollection.shareLink")}
            </button>
            {collection.visibility === "private" && (
              <p className={`w-full text-[11px] ${muted}`}>{t("worldCollection.sharePrivateNote")}</p>
            )}
          </div>

          {collectionDeskView(collection) === "empty" ? (
            <NativeEmptyState
              isLight={isLight}
              message={t("worldCollection.empty")}
              detail={t("worldCollection.emptyDetail")}
            />
          ) : (
            <ul className="space-y-2" data-testid="world-collection-items">
              {collection.items.map((item) => {
                const Icon = KIND_ICON[item.kind];
                return (
                  <li
                    key={`${item.kind}-${item.itemId}-${item.purchasedAt}`}
                    className={`flex items-center gap-3 rounded-xl border p-3 ${cardCls}`}
                  >
                    {item.artworkUrl ? (
                      <img loading="lazy"
                        src={item.artworkUrl}
                        alt=""
                        className="h-12 w-12 shrink-0 rounded object-cover"
                        onError={(e) => {
                          e.currentTarget.style.display = "none";
                        }}
                      />
                    ) : (
                      <span className="flex h-12 w-12 shrink-0 items-center justify-center rounded bg-[#d4af37]/15 text-[#d4af37]">
                        <Icon className="h-5 w-5" />
                      </span>
                    )}
                    <span className="min-w-0 flex-1">
                      <span className={`block truncate text-sm font-bold ${strong}`}>
                        {item.title}
                      </span>
                      <span className={`block text-[11px] ${muted}`}>
                        {t("worldCollection.byCreator", { name: item.creatorName })} ·{" "}
                        {kindLabel(item.kind)} ·{" "}
                        {new Date(item.purchasedAt).toLocaleDateString()}
                      </span>
                    </span>
                    <span className="shrink-0 rounded-full bg-[#d4af37] px-2.5 py-1 text-[11px] font-black text-black">
                      {collectionMoney(item.amountCents)}
                    </span>
                  </li>
                );
              })}
            </ul>
          )}
        </>
      )}
    </div>
  );
}
