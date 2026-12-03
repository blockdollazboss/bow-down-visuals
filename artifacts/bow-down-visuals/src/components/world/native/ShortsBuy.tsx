import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { Loader2, ShoppingBag } from "lucide-react";
import { EmbeddedSessionCheckout } from "@/components/checkout/EmbeddedCheckout";
import { useDeskAuthHeaders } from "@/components/world/native/CreateDeskLeaf";
import { apiErrorLine } from "@/lib/world/money-desks-2";
import { plainErrorText } from "@/lib/api-error";
import {
  STORE_CHECKOUT_PATH,
  parseShortStoreItem,
  storeItemPath,
  type ShortStoreItem,
} from "@/lib/world/shorts-desk";

/* ─── ShortsBuy — buy this short's download, in the palace ──────
   The /shorts feed's Buy door lands on the store's drop page
   (/store/buy/video/:id); this is that page's checkout, verbatim
   on its rails, inside the Shorts desk: GET /api/store/item/
   video/:id states the item and the SERVER's price up front
   (the feed's download_price_cents only decides the door exists),
   and buying posts /api/store/checkout asking for the embedded
   session — the payment form mounts right here and the fan never
   leaves the palace. A gift-card-paid answer says so; an
   already-owned answer says that instead of selling twice.
   Guests see the price stand as shown; buying is members'
   business in the palace, like every money door here. */

export function ShortsBuy({ videoId, isLight, isGuest }: { videoId: string; isLight: boolean; isGuest: boolean }) {
  const { t } = useTranslation();
  const authHeaders = useDeskAuthHeaders();
  const [item, setItem] = useState<ShortStoreItem | null>(null);
  const [state, setState] = useState<"loading" | "ready" | "failed">("loading");
  const [buying, setBuying] = useState(false);
  const [embeddedSecret, setEmbeddedSecret] = useState<string | null>(null);
  const [paidNote, setPaidNote] = useState<string | null>(null);
  const [owned, setOwned] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    setState("loading");
    setItem(null);
    setEmbeddedSecret(null);
    setPaidNote(null);
    setOwned(false);
    setError(null);
    (async () => {
      try {
        const res = await fetch(storeItemPath("video", videoId));
        if (!res.ok) throw new Error("store item");
        const parsed = parseShortStoreItem(await res.json());
        if (cancelled) return;
        if (!parsed) { setState("failed"); return; }
        setItem(parsed);
        setState("ready");
      } catch {
        if (!cancelled) setState("failed");
      }
    })();
    return () => { cancelled = true; };
  }, [videoId]);

  const muted = isLight ? "text-[#6B5B36]" : "text-white/50";

  const buy = async () => {
    if (!item || buying) return;
    setBuying(true);
    setError(null);
    try {
      const res = await fetch(STORE_CHECKOUT_PATH, {
        method: "POST",
        headers: { "Content-Type": "application/json", ...(await authHeaders()) },
        body: JSON.stringify({ kind: "video", id: videoId, uiMode: "embedded" }),
      });
      const data = (await res.json().catch(() => ({}))) as Record<string, unknown>;
      /* Already owned: the rail refuses a second sale — say so,
         exactly as the drop page does. */
      if (data["error"] === "ALREADY_OWNED") {
        setOwned(true);
        return;
      }
      if (!res.ok) throw new Error(apiErrorLine(data, t("worldShorts.buyFailed")));
      if (data["paid"] === true) {
        setPaidNote(t("worldShorts.buyPaidNote"));
        return;
      }
      if (typeof data["clientSecret"] === "string" && data["clientSecret"]) {
        setEmbeddedSecret(data["clientSecret"]);
        return;
      }
      throw new Error(apiErrorLine(data, t("worldShorts.buyFailed")));
    } catch (e) {
      setError(plainErrorText(e, t("worldShorts.buyFailed")));
    } finally {
      setBuying(false);
    }
  };

  if (state === "loading") {
    return (
      <p className={`inline-flex items-center gap-2 text-xs ${muted}`} data-testid="world-shorts-buy">
        <Loader2 className="h-3.5 w-3.5 animate-spin text-[#d4af37]" /> {t("worldShorts.buyLoading")}
      </p>
    );
  }
  if (state === "failed" || !item) {
    return (
      <p className={`text-xs ${muted}`} data-testid="world-shorts-buy">
        {t("worldShorts.buyLoadFailed")}
      </p>
    );
  }

  return (
    <div data-testid="world-shorts-buy">
      <p className={`mb-1 flex items-center gap-1.5 text-[11px] font-black uppercase tracking-[0.14em] ${isLight ? "text-[#7A5A12]" : "text-[#e8c86a]"}`}>
        <ShoppingBag className="h-3.5 w-3.5" /> {t("worldShorts.buyTitle")}
      </p>
      <p className={`text-xs ${muted}`}>
        {t("worldShorts.buyLine", { title: item.title, name: item.artistName, price: item.price })}
      </p>
      {owned ? (
        <p className={`mt-2 text-xs font-semibold ${isLight ? "text-emerald-700" : "text-emerald-300"}`}>
          {t("worldShorts.buyOwnedNote")}
        </p>
      ) : paidNote ? (
        <p className={`mt-2 text-xs font-semibold ${isLight ? "text-emerald-700" : "text-emerald-300"}`}>
          {paidNote}
        </p>
      ) : isGuest ? (
        <p className={`mt-2 text-xs ${muted}`}>{t("worldShorts.buyGuestNote")}</p>
      ) : (
        <button type="button" data-testid="world-shorts-buy-button" onClick={() => void buy()} disabled={buying}
          className="mt-2 inline-flex items-center gap-1.5 rounded-full bg-[#d4af37] px-4 py-1.5 text-xs font-bold text-black transition hover:scale-105 disabled:opacity-50 bdv-touch-target focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#d4af37]">
          {buying ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <ShoppingBag className="h-3.5 w-3.5" />}
          {t("worldShorts.buyButton", { price: item.price })}
        </button>
      )}
      {error && <p role="alert" className="mt-2 text-xs font-semibold text-red-400">{error}</p>}
      {embeddedSecret && (
        <div className="mt-2 space-y-2 border-t border-[#d4af37]/25 pt-3" data-testid="world-shorts-buy-embedded-checkout">
          <EmbeddedSessionCheckout clientSecret={embeddedSecret} />
          <button type="button" onClick={() => setEmbeddedSecret(null)}
            className={`rounded-full border px-3 py-1.5 text-xs font-bold transition bdv-touch-target ${isLight ? "border-[#7A5A12]/30 text-[#6B5B36]" : "border-white/15 text-white/75"}`}>
            {t("worldShorts.buyEmbeddedClose")}
          </button>
        </div>
      )}
    </div>
  );
}
