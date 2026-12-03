import { useEffect, useState } from "react";
import { useRoute, Link } from "wouter";
import { Loader2, AlertTriangle, RotateCcw, Lock, ShoppingBag, Music2, Clapperboard, Package, Link2, Check } from "lucide-react";
import { usePageTitle } from "@/hooks/use-page-title";
import {
  fetchPublicCollection,
  fetchMyCollection,
  saveMyCollectionVisibility,
  collectionSharePath,
  collectionViewState,
  collectionMoney,
  type FanCollection,
  type CollectionLoadStatus,
} from "@/lib/profile-website";
import { fetchMyProfile } from "@/lib/artist-profiles";
import { useTranslation } from "react-i18next";

/* ─── Fan collection — /collection/:slug (Stack 3, item 6) ──────────────
   The fan side of the loop: a public page showing what a fan has
   bought (music + store purchases) — social proof that real fans buy
   real work here. Privacy is part of the build: the fan's collection
   visibility setting (default public, like the house's other public
   surfaces) gates the page; a private collection shows an honest
   "this collection is private" state and nothing else. The owner
   viewing their own page always sees their collection, plus the
   visibility toggle. */

const KIND_ICON = { track: Music2, video: Clapperboard, product: Package } as const;

export default function FanCollectionPage() {
  const { t } = useTranslation();
  const [, params] = useRoute("/collection/:slug");
  const slug = params?.slug ?? "";
  const [collection, setCollection] = useState<FanCollection | null>(null);
  const [status, setStatus] = useState<CollectionLoadStatus>("loading");
  const [retryNonce, setRetryNonce] = useState(0);
  const [isOwner, setIsOwner] = useState(false);
  const [savingVisibility, setSavingVisibility] = useState(false);
  const [copiedLink, setCopiedLink] = useState(false);

  useEffect(() => {
    let cancelled = false;
    setStatus("loading");
    (async () => {
      try {
        const c = await fetchPublicCollection(slug);
        if (!cancelled) {
          setCollection(c);
          setStatus("ready");
        }
      } catch (err) {
        if (!cancelled) {
          setStatus((err as { status?: number })?.status === 404 ? "not-found" : "error");
        }
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [slug, retryNonce]);

  /* Owner view: if this is the signed-in fan's own collection, load the
     owner copy (visible even when private) so they see what they have
     and control the setting from the same page. */
  useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        const mine = await fetchMyProfile();
        if (!mine || mine.slug !== slug) {
          if (!cancelled) setIsOwner(false);
          return;
        }
        if (!cancelled) setIsOwner(true);
        const c = await fetchMyCollection();
        if (!cancelled) {
          setCollection(c);
          setStatus("ready");
        }
      } catch {
        /* public copy already loaded (or honestly failed) — keep it */
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [slug]);

  usePageTitle(
    collection ? `${collection.fan.displayName}'s collection` : t("fanCollection.fan_collection"),
    t("fanCollection.music_and_merch_a_fan_collected_on_bow_down"),
  );

  /* The owner always sees their own shelf — the private state is only
     for everyone else. */
  const view =
    isOwner && status === "ready" && collection
      ? collection.items.length > 0
        ? "items"
        : "empty"
      : collectionViewState({ status, collection });

  /* The share door: the owner's own public address for this page,
     copied in one tap. Before this, no surface anywhere built the
     /collection/<slug> link — the visibility toggle made a page
     public that its owner had no way to hand out. */
  const copyShareLink = async () => {
    try {
      await navigator.clipboard.writeText(`${window.location.origin}${collectionSharePath(slug)}`);
      setCopiedLink(true);
      setTimeout(() => setCopiedLink(false), 2000);
    } catch {
      /* Clipboard unavailable — no fake "copied"; the address bar
         already shows this page's link. */
    }
  };

  const flipVisibility = async () => {
    if (!collection) return;
    const next = collection.visibility === "public" ? "private" : "public";
    setSavingVisibility(true);
    try {
      const saved = await saveMyCollectionVisibility(next);
      setCollection({ ...collection, visibility: saved });
    } catch {
      /* honest: the toggle just doesn't move; the label still shows the
         saved state */
    } finally {
      setSavingVisibility(false);
    }
  };

  if (view === "loading") {
    return (
      <div className="flex min-h-[70vh] items-center justify-center bg-black">
        <Loader2 className="h-8 w-8 animate-spin text-amber-400" />
      </div>
    );
  }

  if (view === "error") {
    return (
      <div className="flex min-h-[70vh] flex-col items-center justify-center gap-3 bg-black px-4 text-center">
        <AlertTriangle className="h-10 w-10 text-amber-400" />
        <h2 className="text-xl font-bold text-white">{t("fanCollection.couldn_t_load_this_collection")}</h2>
        <p className="max-w-sm text-sm text-white/50">
          {t("fanCollection.something_went_wrong_on_our_end_the")}
        </p>
        <button
          type="button"
          onClick={() => setRetryNonce((n) => n + 1)}
          className="mt-2 inline-flex items-center gap-2 rounded-full bg-amber-400 px-6 py-2.5 text-sm font-bold text-black transition hover:scale-105"
        >
          <RotateCcw className="h-4 w-4" /> {t("shop.retryLoad")}
        </button>
      </div>
    );
  }

  if (view === "not-found" || !collection) {
    return (
      <div className="flex min-h-[70vh] flex-col items-center justify-center gap-3 bg-black px-4 text-center">
        <ShoppingBag className="h-10 w-10 text-white/50" />
        <h2 className="text-xl font-bold text-white">{t("fanCollection.no_collection_at_this_address")}</h2>
        <p className="max-w-sm text-sm text-white/50">
          {t("fanCollection.this_fan_doesn_t_have_a_public_profile_yet")}
        </p>
        <Link href="/browse" className="mt-2 rounded-full bg-amber-400 px-6 py-2.5 text-sm font-bold text-black transition hover:scale-105">
          {t("fanCollection.find_creators_to_support")}
        </Link>
      </div>
    );
  }

  return (
    <div className="min-h-screen bg-black text-white">
      <div className="mx-auto max-w-3xl px-4 py-10">
        <div className="mb-2 flex items-center gap-2 text-[#d4af37]">
          <ShoppingBag className="h-5 w-5" />
          <span className="text-[11px] font-bold uppercase tracking-[0.25em]">{t("fanCollection.the_collection")}</span>
        </div>
        <div className="flex flex-wrap items-center gap-3">
          {collection.fan.avatarUrl && (
            <img
              src={collection.fan.avatarUrl}
              alt=""
              className="h-12 w-12 rounded-full border-2 border-[#d4af37] object-cover"
              onError={(e) => { e.currentTarget.style.display = "none"; }}
            />
          )}
          <h1 className="text-2xl font-black tracking-tight sm:text-3xl">
            {collection.fan.displayName}{t("fanCollection.s_collection")}
          </h1>
        </div>
        <p className="mt-2 text-sm text-white/50">
          {t("fanCollection.real_purchases_from_real_creators_proof_the")}{" "}
          <Link href={collection.fan.profileUrl} className="font-semibold text-[#d4af37] underline">
            {t("fanCollection.visit_their_page")}
          </Link>
        </p>

        {isOwner && (
          <div className="mt-4 flex flex-wrap items-center gap-3 rounded-xl border border-[#d4af37]/40 bg-[#d4af37]/5 px-4 py-3">
            <p className="text-xs text-white/70">
              {t("fanCollection.your_collection_is")} <strong className="text-white">{collection.visibility}</strong>.
              {collection.visibility === "private"
                ? ` ${t("fanCollection.only_you_can_see_it")}`
                : ` ${t("fanCollection.anyone_with_the_link_can_see_what_you_ve")}`}
            </p>
            <button
              type="button"
              disabled={savingVisibility}
              onClick={() => void flipVisibility()}
              className="ml-auto inline-flex items-center gap-2 rounded-full bg-[#d4af37] px-4 py-1.5 text-xs font-bold text-black transition hover:scale-105 disabled:opacity-50"
            >
              {collection.visibility === "public" ? <Lock className="h-3.5 w-3.5" /> : <ShoppingBag className="h-3.5 w-3.5" />}
              Make it {collection.visibility === "public" ? "private" : "public"}
            </button>
            <button
              type="button"
              onClick={() => void copyShareLink()}
              data-testid="collection-copy-share-link"
              className="inline-flex items-center gap-2 rounded-full border border-[#d4af37]/60 px-4 py-1.5 text-xs font-bold text-[#d4af37] transition hover:scale-105"
            >
              {copiedLink ? <Check className="h-3.5 w-3.5" /> : <Link2 className="h-3.5 w-3.5" />}
              {copiedLink ? t("home.copied") : t("harmony.share")}
            </button>
            {collection.visibility === "private" && (
              <p className="w-full text-[11px] text-white/50">
                {t("worldCollection.sharePrivateNote")}
              </p>
            )}
          </div>
        )}

        {view === "private" && (
          <div className="mt-8 flex flex-col items-center gap-2 rounded-xl border border-white/15 bg-white/5 px-4 py-10 text-center" data-testid="collection-private">
            <Lock className="h-8 w-8 text-[#d4af37]" />
            <p className="text-base font-bold">{t("fanCollection.this_collection_is_private")}</p>
            <p className="max-w-sm text-sm text-white/50">
              {collection.fan.displayName} {t("fanCollection.keeps_their_collection_to_themselves_the")}
            </p>
          </div>
        )}

        {view === "empty" && (
          <div className="mt-8 flex flex-col items-center gap-2 rounded-xl border border-dashed border-[#d4af37]/40 bg-white/5 px-4 py-10 text-center" data-testid="collection-empty">
            <ShoppingBag className="h-8 w-8 text-[#d4af37]" />
            <p className="text-base font-bold">{t("worldCollection.empty")}</p>
            <p className="max-w-sm text-sm text-white/50">
              {t("fanCollection.when")} {collection.fan.displayName} {t("fanCollection.buys_music_videos_or_merch_here_it_lands_on")}
            </p>
          </div>
        )}

        {view === "items" && (
          <ul className="mt-6 space-y-3">
            {collection.items.map((item) => {
              const Icon = KIND_ICON[item.kind];
              return (
                <li
                  key={`${item.kind}-${item.itemId}-${item.purchasedAt}`}
                  className="flex items-center gap-4 rounded-xl border border-[#d4af37]/30 bg-gradient-to-b from-[#d4af37]/10 to-transparent p-[1px]"
                >
                  <span className="flex w-full items-center gap-4 rounded-[11px] bg-zinc-950 px-4 py-3">
                    {item.artworkUrl ? (
                      <img loading="lazy"
                        src={item.artworkUrl}
                        alt=""
                        className="h-14 w-14 shrink-0 rounded object-cover"
                        onError={(e) => { e.currentTarget.style.display = "none"; }}
                      />
                    ) : (
                      <span className="flex h-14 w-14 shrink-0 items-center justify-center rounded bg-[#d4af37]/15 text-[#d4af37]">
                        <Icon className="h-6 w-6" />
                      </span>
                    )}
                    <span className="min-w-0 flex-1">
                      <span className="block truncate text-sm font-bold">{item.title}</span>
                      <span className="block text-xs text-white/50">
                        by{" "}
                        {item.creatorUrl ? (
                          <Link href={item.creatorUrl} className="font-semibold text-[#d4af37] underline">
                            {item.creatorName}
                          </Link>
                        ) : (
                          item.creatorName
                        )}{" "}
                        · {new Date(item.purchasedAt).toLocaleDateString()}
                      </span>
                    </span>
                    <span className="shrink-0 rounded-full bg-[#d4af37] px-2.5 py-1 text-xs font-black text-black">
                      {collectionMoney(item.amountCents)}
                    </span>
                  </span>
                </li>
              );
            })}
          </ul>
        )}
      </div>
    </div>
  );
}
