import { apiErrorMessage, plainErrorText } from "../lib/api-error";
import { useIsLightTheme } from "@/hooks/use-is-light-theme";
import { useCallback, useEffect, useState } from "react";
import { Link } from "wouter";
import { Loader2, Download, Music2, ReceiptText, RefreshCw, Share2, ExternalLink, Play, KeyRound, Copy, Check, Store } from "lucide-react";
import { useAuth } from "@/contexts/AuthContext";
import { KIND_LABELS } from "./store-buy";
import { shareDrop } from "@/lib/share-drop";
import { usePageTitle } from "@/hooks/use-page-title";
import { useTranslation } from "react-i18next";

/* ─── /my-music — the buyer's library ─────────────────────────────────────
   Every digital drop you've bought: re-download with a fresh secure link,
   view receipts. Real-money purchases (Stripe) — separate from Visual Bucs.

   Link graph: every row links back to the drop page and the creator's
   profile — no orphaned receipts. */

interface Purchase {
  id: string;
  itemKind: string;
  itemId: string;
  title: string;
  artistName: string;
  artistSlug: string;
  artworkUrl: string | null;
  amount: string;
  purchasedAt: string;
  receiptId: string;
  buyUrl: string;
  artistUrl: string | null;
  /** Series purchases unlock streaming instead of a download. */
  watchUrl?: string | null;
  /** License keys (Wave 4 #35): the main item's key + every key on
      the purchase (add-on / bundle components ride `licenses`). */
  license?: PurchaseLicense | null;
  licenses?: PurchaseLicense[];
}

interface PurchaseLicense {
  id: string;
  itemKind: string;
  itemId: string;
  itemTitle: string;
  key: string | null;
  status: "active" | "revoked";
  maxDownloads: number | null;
  downloadsUsed: number;
  downloadsLeft: number | null;
}

export default function MyMusic() {
  const { t } = useTranslation();
  const isLight = useIsLightTheme();
  usePageTitle(t("nav.myMusic"), t("myMusic.my_music_every_song_you_ve_made_or_saved_on"));
  const { getAccessToken } = useAuth();
  const [purchases, setPurchases] = useState<Purchase[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [minting, setMinting] = useState<string | null>(null);
  const [sharedId, setSharedId] = useState<string | null>(null);
  const [copiedKeyId, setCopiedKeyId] = useState<string | null>(null);

  async function onCopyKey(lic: PurchaseLicense) {
    if (!lic.key) return;
    try {
      await navigator.clipboard.writeText(lic.key);
      setCopiedKeyId(lic.id);
      setTimeout(() => setCopiedKeyId((cur) => (cur === lic.id ? null : cur)), 2000);
    } catch {
      /* Clipboard unavailable — the key stays visible to copy by hand. */
    }
  }

  async function onShare(p: Purchase) {
    const outcome = await shareDrop({
      title: p.title,
      text: `I copped “${p.title}” by ${p.artistName} on Bow Down Visuals 👑`,
      url: p.buyUrl,
    });
    setSharedId(outcome === "copied" ? p.id : null);
    if (outcome === "copied") setTimeout(() => setSharedId((cur) => (cur === p.id ? null : cur)), 2500);
  }

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const token = await getAccessToken();
      const res = await fetch("/api/store/purchases", {
        headers: token ? { Authorization: `Bearer ${token}` } : {},
      });
      const body = (await res.json().catch(() => ({}))) as { purchases?: Purchase[]; error?: string };
      if (!res.ok) throw new Error(apiErrorMessage(body, t("myMusic.couldn_t_load_your_library")));
      setPurchases(body.purchases ?? []);
    } catch (err) {
      setError(plainErrorText(err, t("myMusic.couldn_t_load_your_library")));
    } finally {
      setLoading(false);
    }
  }, [getAccessToken]);

  useEffect(() => {
    load();
  }, [load]);

  async function freshDownload(p: Purchase) {
    setMinting(p.id);
    try {
      const token = await getAccessToken();
      const res = await fetch("/api/store/token", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          ...(token ? { Authorization: `Bearer ${token}` } : {}),
        },
        body: JSON.stringify({ saleId: p.id }),
      });
      const body = (await res.json().catch(() => ({}))) as { url?: string; error?: string; message?: string };
      /* License blocks (revoked key / spent cap) answer with a plain
         `message` — surface it word for word. */
      if (!res.ok || !body.url) throw new Error(apiErrorMessage(body, t("myMusic.couldn_t_make_a_download_link")));
      window.location.href = body.url;
    } catch (err) {
      setError(plainErrorText(err, t("myMusic.couldn_t_make_a_download_link")));
    } finally {
      setMinting(null);
    }
  }

  return (
    <div className="min-h-screen bg-black text-white">
      <div className="mx-auto max-w-3xl px-4 py-10">
        <div className="flex items-center justify-between">
          <div>
            <h1 className="text-3xl font-bold text-amber-200">{t("nav.myMusic")}</h1>
            <p className="mt-1 text-sm text-amber-100/60">
              {t("myMusic.every_drop_you_own_re_download_anytime_with")}
            </p>
          </div>
          <button
            onClick={load}
            className="inline-flex items-center gap-1.5 rounded-full border border-amber-500/30 px-4 py-2 text-sm text-amber-200 hover:bg-amber-500/10"
          >
            <RefreshCw className="h-4 w-4" /> {t("lipSyncSection.refreshBtn")}
          </button>
        </div>

        {loading ? (
          <div className="mt-16 flex justify-center">
            <Loader2 className="h-8 w-8 animate-spin text-amber-400" />
          </div>
        ) : error ? (
          <div role="alert" className="mt-8 rounded-xl border border-red-500/30 bg-red-950/30 p-6 text-center text-red-200">
            {error}
          </div>
        ) : purchases.length === 0 ? (
          <div className={`${isLight ? "mt-8 rounded-2xl border border-amber-500/30 bg-gradient-to-b from-[#F7ECD2] to-[#FCF7EA] p-12 text-center" : "mt-8 rounded-2xl border border-amber-500/30 bg-gradient-to-b from-[#171204] to-[#0d0a04] p-12 text-center"}`}>
            <Music2 className="mx-auto h-12 w-12 text-amber-400/60" />
            <h2 className="mt-4 text-xl font-bold text-amber-200">{t("myMusic.nothing_here_yet")}</h2>
            <p className="mt-2 text-amber-100/60">
              {t("myMusic.when_you_buy_a_track_course_pack_or_any")}
            </p>
            {/* The door to the thing that fills this page — an empty
                library that names buying but offers no way to browse
                is a dead end (NOTHING DIFFICULT law). */}
            <Link
              href="/storefronts"
              data-testid="my-music-browse-drops"
              className="mt-6 inline-flex items-center gap-2 rounded-full bg-gradient-to-b from-amber-300 to-amber-600 px-6 py-3 font-bold text-black hover:brightness-110"
            >
              <Store className="h-5 w-5" /> {t("myMusic.browse_the_drops")}
            </Link>
          </div>
        ) : (
          <div className="mt-6 space-y-4">
            {purchases.map((p) => (
              <div
                key={p.id}
                className={`${isLight ? "flex flex-col gap-3 rounded-2xl border border-amber-500/20 bg-gradient-to-b from-[#F7ECD2] to-[#FCF7EA] p-4" : "flex flex-col gap-3 rounded-2xl border border-amber-500/20 bg-gradient-to-b from-[#141004] to-[#0d0a04] p-4"}`}
              >
               <div className="flex items-center gap-4">
                {p.artworkUrl ? (
                  <img loading="lazy" src={p.artworkUrl} alt={p.title} className="h-16 w-16 rounded-xl object-cover" />
                ) : (
                  <div className="flex h-16 w-16 items-center justify-center rounded-xl bg-amber-900/30 text-2xl">
                    👑
                  </div>
                )}
                <div className="min-w-0 flex-1">
                  <div className="text-xs uppercase tracking-widest text-amber-400/70">
                    {KIND_LABELS[p.itemKind] ?? p.itemKind}
                  </div>
                  <Link href={p.buyUrl} className="truncate font-bold text-amber-100 hover:text-amber-300 hover:underline">
                    {p.title}
                  </Link>
                  <div className="text-sm text-amber-100/50">
                    {p.artistUrl ? (
                      <Link href={p.artistUrl} className="text-amber-200/80 hover:underline">
                        {p.artistName}
                      </Link>
                    ) : (
                      p.artistName
                    )}{" "}
                    · {p.amount} · {new Date(p.purchasedAt).toLocaleDateString()}
                  </div>
                  <div className="mt-1 flex items-center gap-3 text-xs text-amber-100/50">
                    <span className="inline-flex items-center gap-1">
                      <ReceiptText className="h-3.5 w-3.5" /> {t("myMusic.receipt")} {p.receiptId.slice(0, 18)}…
                    </span>
                    <Link href={p.buyUrl} className="inline-flex items-center gap-1 hover:text-amber-300">
                      <ExternalLink className="h-3.5 w-3.5" /> {t("myMusic.drop_page")}
                    </Link>
                    <button
                      onClick={() => onShare(p)}
                      className="inline-flex items-center gap-1 hover:text-amber-300"
                    >
                      <Share2 className="h-3.5 w-3.5" /> {sharedId === p.id ? "Link copied!" : "Share"}
                    </button>
                  </div>
                </div>
                {p.itemKind === "series" && p.watchUrl ? (
                  <Link
                    href={p.watchUrl}
                    className="inline-flex shrink-0 items-center gap-1.5 rounded-full bg-gradient-to-b from-amber-300 to-amber-600 px-4 py-2.5 text-sm font-bold text-black hover:brightness-110"
                  >
                    <Play className="h-4 w-4" /> {t("contentIdMonitor.watch")}
                  </Link>
                ) : (
                  <button
                    onClick={() => freshDownload(p)}
                    disabled={minting === p.id}
                    className="inline-flex shrink-0 items-center gap-1.5 rounded-full bg-gradient-to-b from-amber-300 to-amber-600 px-4 py-2.5 text-sm font-bold text-black hover:brightness-110 disabled:opacity-60"
                  >
                    {minting === p.id ? <Loader2 className="h-4 w-4 animate-spin" /> : <Download className="h-4 w-4" />}
                    {t("common.download")}
                  </button>
                )}
               </div>
                {(p.licenses ?? []).map((lic) => (
                  <div
                    key={lic.id}
                    className={`flex flex-wrap items-center gap-x-3 gap-y-1 rounded-xl border px-3 py-2 ${isLight ? "border-amber-600/25 bg-white/50" : "border-amber-500/15 bg-black/40"}`}
                  >
                    <span className="inline-flex items-center gap-1.5 text-[11px] font-bold uppercase tracking-widest text-amber-400/80">
                      <KeyRound className="h-3.5 w-3.5" /> {t("myMusic.license_key")}
                      {(p.licenses?.length ?? 0) > 1 ? ` · ${lic.itemTitle}` : ""}
                    </span>
                    <span className="font-mono text-sm tracking-wider text-amber-100">
                      {lic.key ?? t("myMusic.key_unavailable_contact_the_creator")}
                    </span>
                    {lic.key && (
                      <button
                        onClick={() => onCopyKey(lic)}
                        className="inline-flex items-center gap-1 text-xs text-amber-200/80 hover:text-amber-200"
                      >
                        {copiedKeyId === lic.id ? <Check className="h-3.5 w-3.5" /> : <Copy className="h-3.5 w-3.5" />}
                        {copiedKeyId === lic.id ? t("home.copied") : t("common.copy")}
                      </button>
                    )}
                    <span className={`text-xs ${lic.status === "revoked" ? "font-bold text-red-300" : "text-amber-100/50"}`}>
                      {lic.status === "revoked"
                        ? t("myMusic.revoked_downloads_stopped")
                        : lic.maxDownloads === null
                          ? `Unlimited downloads · ${lic.downloadsUsed} used`
                          : `${lic.downloadsLeft} of ${lic.maxDownloads} downloads left`}
                    </span>
                  </div>
                ))}
              </div>
            ))}
          </div>
        )}

        <p className="mt-8 text-center text-xs text-amber-100/50">
          Real-money purchases are separate from Visual Bucs (AI credits).
        </p>
      </div>
    </div>
  );
}
