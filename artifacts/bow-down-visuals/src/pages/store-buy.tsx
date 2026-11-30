import { apiErrorMessage, plainErrorText } from "../lib/api-error";
import { useIsLightTheme } from "@/hooks/use-is-light-theme";
import { useEffect, useState } from "react";
import { Link, useParams, useLocation } from "wouter";
import { Loader2, ShieldCheck, Zap, BadgeDollarSign, ArrowLeft, Lock, Share2, KeyRound } from "lucide-react";
import { useAuth } from "@/contexts/AuthContext";
import { shareDrop } from "@/lib/share-drop";
import { usePageTitle } from "@/hooks/use-page-title";
import { EmbeddedSessionCheckout } from "@/components/checkout/EmbeddedCheckout";
import { useTranslation } from "react-i18next";
import i18n from "@/lib/i18n";

/* ─── /store/buy/:kind/:id — the drop page ─────────────────────────────────
   Sell ANY digital content: a track, a video course, a series pass, a sample
   pack, a preset bundle, an ebook. Instant checkout, instant delivery —
   selling should feel like an unfair advantage.

   Money copy rule: this is REAL MONEY via Stripe, never Visual Bucs. */

export const KIND_LABELS: Record<string, string> = {
  track: i18n.t("storeBuy.track"),
  video: i18n.t("storeBuy.videoCourse"),
  album: i18n.t("storeBuy.albumSeries"),
  pack: i18n.t("storeBuy.packBundle"),
  digital: i18n.t("storeBuy.digitalProduct"),
  series: i18n.t("storeBuy.seriesSeasonPass"),
  bundle: i18n.t("storeBuy.bundle"),
};

/** The live order-bump offer (feature #13): one add-on from the same
    creator, at the seller-set price or % off, resolved server-side. */
interface BumpOfferData {
  kind: string;
  id: string;
  title: string;
  listPrice: string;
  percentOff: number;
  priceCents: number;
  price: string;
  buyUrl: string;
}

interface ItemData {
  bump?: BumpOfferData | null;
  /* License keys (Wave 4 #35): present when this purchase carries a
     per-buyer key + download cap — stated up front, before paying. */
  license?: { keysIssued: boolean; maxDownloads: number | null } | null;
  item: {
    kind: string;
    id: string;
    title: string;
    artworkUrl: string | null;
    artistName: string;
    artistSlug: string;
    priceCents: number;
    price: string;
    pwyw?: { enabled: boolean; minCents: number; minPrice: string };
  };
  feeSplit: {
    price: string;
    platformFee: string;
    platformFeePct: number;
    creatorAmount: string;
  };
  /* Bundles itemize their contents up front (server-computed). */
  bundle?: {
    contents: {
      kind: string;
      id: string;
      title: string;
      listPriceCents: number;
      listPrice: string;
    }[];
    sumCents: number;
    sum: string;
    savingsCents: number;
    savings: string;
  } | null;
  note: string;
}

export default function StoreBuy() {
  const { t } = useTranslation();
  const isLight = useIsLightTheme();
  usePageTitle(t("storeBuy.checkout"), t("storeBuy.completeYourPurchaseSecurelyOn"));
  const params = useParams<{ kind: string; id: string }>();
  const [, navigate] = useLocation();
  const { user, getAccessToken } = useAuth();
  const [data, setData] = useState<ItemData | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [buying, setBuying] = useState(false);
  const [notWired, setNotWired] = useState(false);
  const [shared, setShared] = useState(false);
  /* Name-your-price: the fan's amount in dollars (PWYW items only). */
  const [pwywDollars, setPwywDollars] = useState("");
  const [pwywError, setPwywError] = useState<string | null>(null);
  /* Order bump (feature #13): the buyer ticks the add-on; the server
     re-resolves and re-prices it at checkout — the tick alone buys
     nothing. */
  const [includeBump, setIncludeBump] = useState(false);
  /* Embedded store checkout: the session client secret mounts the
     Stripe form below the buy button, on this page. */
  const [embeddedSecret, setEmbeddedSecret] = useState<string | null>(null);
  const [paidNote, setPaidNote] = useState<string | null>(null);

  async function onShare() {
    if (!data) return;
    const outcome = await shareDrop({
      title: data.item.title,
      text: i18n.t("storeBuy.titleByArtistNameCopIt", { title: data.item.title, artistName: data.item.artistName }),
      url: `/store/buy/${data.item.kind}/${data.item.id}`,
    });
    if (outcome === "copied") {
      setShared(true);
      setTimeout(() => setShared(false), 2500);
    }
  }

  useEffect(() => {
    let alive = true;
    (async () => {
      try {
        const res = await fetch(`/api/store/item/${params.kind}/${params.id}`);
        const body = (await res.json().catch(() => ({}))) as ItemData & { error?: string; message?: string };
        if (!alive) return;
        if (!res.ok) {
          if (body.error === "SELLING_NOT_AVAILABLE") setNotWired(true);
          setError(apiErrorMessage(body, t("storeBuy.couldnTLoadThisDrop")));
          return;
        }
        setData(body);
        if (body.item.pwyw?.enabled) {
          const startCents = Math.max(body.item.priceCents, body.item.pwyw.minCents);
          setPwywDollars((startCents / 100).toFixed(2));
        }
      } catch {
        if (alive) setError(t("storeBuy.couldnTLoadThisDrop2"));
      }
    })();
    return () => {
      alive = false;
    };
  }, [params.kind, params.id]);

  async function buyNow() {
    if (!user) {
      navigate("/login");
      return;
    }
    /* Name-your-price: the amount the fan typed is the amount charged —
       validated here for speed and again on the server (the server's
       minimum check is the one that counts). */
    let amountCents: number | undefined;
    if (data?.item.pwyw?.enabled) {
      const cents = Math.round(Number.parseFloat(pwywDollars || "0") * 100);
      if (!Number.isFinite(cents) || cents < data.item.pwyw.minCents) {
        setPwywError(i18n.t("storeBuy.nameYourPriceAtLeast", { minPrice: data.item.pwyw.minPrice }));
        return;
      }
      setPwywError(null);
      amountCents = cents;
    }
    setBuying(true);
    try {
      const token = await getAccessToken();
      const res = await fetch("/api/store/checkout", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          ...(token ? { Authorization: `Bearer ${token}` } : {}),
        },
        body: JSON.stringify({
          kind: params.kind,
          id: params.id,
          /* Embedded checkout (2026-10-26): the store form mounts on
             THIS page — no redirect to a Stripe-hosted page. */
          uiMode: "embedded",
          ...(amountCents !== undefined ? { amountCents } : {}),
          ...(includeBump && data?.bump ? { includeBump: true } : {}),
        }),
      });
      const body = (await res.json().catch(() => ({}))) as { url?: string; clientSecret?: string; paid?: boolean; error?: string; message?: string; watchUrl?: string };
      /* A series unlock can't be bought twice — the rail refuses the
         second checkout; send the fan straight to their series. For a
         bundle, explain instead: the message names the series they
         already own, and the rest of the bundle sells individually. */
      if (body.error === "ALREADY_OWNED" && body.watchUrl) {
        if (params.kind === "bundle") {
          setError(apiErrorMessage(body, i18n.t("storeBuy.youAlreadyOwnPartOf")));
          setBuying(false);
          return;
        }
        navigate(body.watchUrl);
        return;
      }
      if (!res.ok) throw new Error(apiErrorMessage(body, i18n.t("storeBuy.checkoutFailed")));
      if (body.paid) {
        // Paid in full by gift card — the server already recorded the
        // sale and delivered; there is no card form to mount.
        setPaidNote(i18n.t("storeBuy.paidInFullWithYour"));
        setBuying(false);
        return;
      }
      if (body.clientSecret) {
        setEmbeddedSecret(body.clientSecret);
        setBuying(false);
        return;
      }
      throw new Error(apiErrorMessage(body, i18n.t("storeBuy.checkoutFailed")));
    } catch (err) {
      setError(plainErrorText(err, i18n.t("storeBuy.checkoutFailed")));
      setBuying(false);
    }
  }

  return (
    <div className="min-h-screen bg-black text-white">
      <div className="mx-auto max-w-2xl px-4 py-10">
        <div className="flex items-center justify-between">
          <Link href="/" className="inline-flex items-center gap-2 text-sm text-amber-200/60 hover:text-amber-200">
            <ArrowLeft className="h-4 w-4" /> {t("storeBuy.back")} </Link>
          {data && (
            <button
              onClick={onShare}
              className="inline-flex items-center gap-1.5 rounded-full border border-amber-500/30 px-4 py-2 text-sm text-amber-200 hover:bg-amber-500/10"
            >
              <Share2 className="h-4 w-4" /> {shared ? t("storeBuy.linkCopied") : t("storeBuy.share")}
            </button>
          )}
        </div>

        {error ? (
          <div className={`mt-8 rounded-2xl border border-amber-500/30 p-10 text-center ${isLight ? "bg-gradient-to-b from-[#F7ECD2] to-[#FCF7EA]" : "bg-gradient-to-b from-[#171204] to-[#0d0a04]"}`}>
            <div className="text-4xl">{notWired ? "🛠️" : "🔒"}</div>
            <h1 className="mt-4 text-2xl font-bold text-amber-300">{t("storeBuy.notAvailableRightNow")}</h1>
            <p className="mt-2 text-amber-100/70">{error}</p>
          </div>
        ) : !data ? (
          <div className="mt-16 flex justify-center">
            <Loader2 className="h-8 w-8 animate-spin text-amber-400" />
          </div>
        ) : (
          <div className={`mt-8 overflow-hidden rounded-2xl border border-amber-500/30 shadow-[0_0_60px_rgba(201,162,39,0.15)] ${isLight ? "bg-gradient-to-b from-[#F7ECD2] to-[#FCF7EA]" : "bg-gradient-to-b from-[#171204] to-[#0d0a04]"}`}>
            {data.item.artworkUrl ? (
              <img src={data.item.artworkUrl} alt={data.item.title} className="h-64 w-full object-cover" />
            ) : (
              <div className="flex h-48 w-full items-center justify-center bg-gradient-to-br from-amber-900/40 to-black text-6xl">
                👑
              </div>
            )}
            <div className="p-8">
              <div className="text-xs uppercase tracking-[0.25em] text-amber-400/80">
                {KIND_LABELS[data.item.kind] ?? data.item.kind} · {data.item.kind === "series" ? t("storeBuy.seriesUnlock") : data.item.kind === "bundle" ? t("storeBuy.downloadsUnlocksDeliveredTogether") : t("storeBuy.digitalDownload")}
              </div>
              <h1 className="mt-2 text-3xl font-bold text-amber-200">{data.item.title}</h1>
              <p className="mt-1 text-amber-100/70"> {t("storeBuy.by")}{" "}
                <Link href={`/artist/${data.item.artistSlug}`} className="text-amber-300 underline-offset-2 hover:underline">
                  {data.item.artistName}
                </Link>
              </p>

              <div className="mt-6 rounded-xl border border-amber-500/20 bg-black/40 p-5">
                {data.item.pwyw?.enabled ? (
                  <div>
                    <div className="flex items-baseline justify-between">
                      <span className="text-sm text-amber-100/60">{t("storeBuy.nameYourPrice")}</span>
                      <span className="text-xs text-amber-100/50">{t("storeBuy.minimum")} {data.item.pwyw.minPrice}</span>
                    </div>
                    <div className="relative mt-2">
                      <span className="absolute left-3 top-1/2 -translate-y-1/2 text-amber-200/60">$</span>
                      <input
                        value={pwywDollars}
                        onChange={(e) => setPwywDollars(e.target.value)}
                        inputMode="decimal"
                        aria-label={t("storeBuy.yourPriceInDollars")}
                        className="w-full rounded-lg border border-amber-500/30 bg-black/60 py-2.5 pl-7 pr-3 text-xl font-bold text-amber-200 outline-none focus:border-amber-400 focus-visible:ring-2 focus-visible:ring-amber-400/60"
                      />
                    </div>
                    {pwywError && <p className="mt-2 text-xs font-bold text-red-300">{pwywError}</p>}
                    <p className="mt-2 text-xs text-amber-100/50">{t("storeBuy.payWhatItSWorth")}</p>
                  </div>
                ) : (
                  <div className="flex items-baseline justify-between">
                    <span className="text-sm text-amber-100/60">{t("storeBuy.yourPrice")}</span>
                    <span className="text-3xl font-bold text-amber-300">{data.item.price}</span>
                  </div>
                )}
                <div className="mt-3 space-y-1.5 border-t border-amber-500/10 pt-3 text-sm">
                  <div className="flex justify-between text-amber-100/70">
                    <span className="inline-flex items-center gap-1.5">
                      <BadgeDollarSign className="h-4 w-4 text-amber-400" /> {t("storeBuy.goesTo")} {data.item.artistName}
                    </span>
                    <span className="font-semibold text-amber-200">{data.feeSplit.creatorAmount}</span>
                  </div>
                  <div className="flex justify-between text-amber-100/50">
                    <span>{t("storeBuy.platformFee")}{data.feeSplit.platformFeePct}%)</span>
                    <span>{data.feeSplit.platformFee}</span>
                  </div>
                </div>
                <p className="mt-3 flex items-start gap-1.5 text-xs text-amber-100/50">
                  <Lock className="mt-0.5 h-3.5 w-3.5 shrink-0" /> {t("storeBuy.realMoneyPurchasePaidThrough")} </p>
                {data.license?.keysIssued && (
                  <p className="mt-2 flex items-start gap-1.5 text-xs text-amber-100/50">
                    <KeyRound className="mt-0.5 h-3.5 w-3.5 shrink-0" /> {t("storeBuy.includesYourOwnLicenseKey")}{" "}
                    {data.license.maxDownloads === null
                      ? t("storeBuy.unlimitedDownloads")
                      : t("storeBuy.maxdownloadsDownloadSIncluded", { maxDownloads: data.license.maxDownloads, s: data.license.maxDownloads === 1 ? "" : "s" })} {t("storeBuy.deliveredWithYourReceiptAnd")} </p>
                )}
              </div>

              {data.bundle && (
                <div className="mt-6 rounded-xl border border-amber-500/20 bg-black/40 p-5">
                  <div className="text-sm font-semibold text-amber-200"> {t("storeBuy.everythingInThisBundle")}{data.bundle.contents.length} {t("storeBuy.items")} </div>
                  <ul className="mt-3 space-y-2">
                    {data.bundle.contents.map((c) => (
                      <li key={`${c.kind}:${c.id}`} className="flex items-baseline justify-between gap-3 text-sm">
                        <span className="text-amber-100/80">
                          {c.title}
                          <span className="ml-2 text-xs uppercase tracking-wider text-amber-100/40">
                            {c.kind === "series" ? t("storeBuy.seriesUnlock") : KIND_LABELS[c.kind] ?? c.kind}
                          </span>
                        </span>
                        <span className="text-amber-100/60">{c.listPrice}</span>
                      </li>
                    ))}
                  </ul>
                  <div className="mt-3 space-y-1.5 border-t border-amber-500/10 pt-3 text-sm">
                    <div className="flex justify-between text-amber-100/60">
                      <span>{t("storeBuy.boughtSeparately")}</span>
                      <span>{data.bundle.sum}</span>
                    </div>
                    {data.bundle.savingsCents > 0 && (
                      <div className="flex justify-between font-semibold text-amber-300">
                        <span>{t("storeBuy.bundleSaving")}</span>
                        <span>{t("storeBuy.youSave")} {data.bundle.savings}</span>
                      </div>
                    )}
                  </div>
                </div>
              )}
              {data.bump && (
                <label className="mt-6 flex cursor-pointer items-start gap-3 rounded-xl border border-amber-500/30 bg-amber-500/5 p-4 text-left transition hover:bg-amber-500/10">
                  <input
                    type="checkbox"
                    checked={includeBump}
                    onChange={(e) => setIncludeBump(e.target.checked)}
                    aria-label={t("storeBuy.addTitleToThisOrder", { title: data.bump.title })}
                    className="mt-1 h-5 w-5 shrink-0 accent-amber-500"
                  />
                  <span className="flex-1">
                    <span className="flex flex-wrap items-baseline justify-between gap-2">
                      <span className="text-xs font-bold uppercase tracking-[0.2em] text-amber-400"> {t("storeBuy.addOnOneMoreFrom")} {data.item.artistName}
                      </span>
                      <span className="flex items-baseline gap-2">
                        {data.bump.percentOff > 0 && (
                          <span className="text-sm text-amber-100/40 line-through">{data.bump.listPrice}</span>
                        )}
                        <span className="text-xl font-bold text-amber-200">{data.bump.price}</span>
                      </span>
                    </span>
                    <span className="mt-1 block font-semibold text-amber-100">{data.bump.title}</span>
                    <span className="mt-0.5 block text-xs text-amber-100/60">
                      {data.bump.percentOff > 0
                        ? t("storeBuy.percentoffOffAsAddOn", { percentOff: data.bump.percentOff })
                        : ""} {t("storeBuy.tickBoxAndItS")} </span>
                    {includeBump && (
                      <span className="mt-2 block border-t border-amber-500/15 pt-2 text-sm text-amber-100/80"> {t("storeBuy.totalWithAddOn")}{" "}
                        <span className="font-bold text-amber-200">
                          ${(((data.item.pwyw?.enabled
                            ? Math.round(Number.parseFloat(pwywDollars || "0") * 100) || 0
                            : data.item.priceCents) + data.bump.priceCents) / 100).toFixed(2)}
                        </span>
                      </span>
                    )}
                  </span>
                </label>
              )}

              {paidNote ? (
                <div className="mt-6 rounded-xl border border-emerald-400/40 bg-emerald-400/10 p-4 text-center text-sm font-bold text-emerald-200">
                  {paidNote}
                </div>
              ) : embeddedSecret ? (
                <div className="mt-6">
                  <EmbeddedSessionCheckout clientSecret={embeddedSecret} />
                  <button
                    onClick={() => setEmbeddedSecret(null)}
                    className="mt-2 w-full text-center text-xs text-amber-100/40 hover:text-amber-100/70"
                  > {t("storeBuy.cancelNoCharge")} </button>
                </div>
              ) : (
                <button
                  onClick={buyNow}
                  disabled={buying}
                  className="mt-6 flex w-full items-center justify-center gap-2 rounded-full bg-gradient-to-b from-amber-300 to-amber-600 px-6 py-4 text-lg font-bold text-black transition hover:brightness-110 disabled:opacity-60"
                >
                  {buying ? <Loader2 className="h-5 w-5 animate-spin" /> : <Zap className="h-5 w-5" />}
                  {buying ? t("storeBuy.preparingSecureCheckout") : user
                    ? data.item.kind === "series" ? t("storeBuy.unlockItNowWatchInstantly") : data.item.kind === "bundle" ? t("storeBuy.getBundleEverythingAtOnce") : t("storeBuy.buyItNowInstantDelivery")
                    : t("storeBuy.signInToBuy")}
                </button>
              )}

              <div className="mt-5 flex items-center justify-center gap-2 text-xs text-amber-100/50">
                <ShieldCheck className="h-4 w-4 text-amber-400" />
                {data.item.kind === "series"
                  ? t("storeBuy.unlocksOnYourAccountSecond")
                  : data.item.kind === "bundle"
                    ? t("storeBuy.everyItemLandsInYour")
                    : t("storeBuy.instantDownloadLinkAfterPayment")}
              </div>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
