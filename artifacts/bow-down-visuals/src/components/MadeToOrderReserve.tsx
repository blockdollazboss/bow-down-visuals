import { useState } from "react";
import { Link } from "wouter";
import { useTranslation } from "react-i18next";
import { useAuth } from "@/contexts/AuthContext";
import { useIsLightTheme } from "@/hooks/use-is-light-theme";
import { apiErrorMessage, plainErrorText } from "@/lib/api-error";

/* ─── Made-to-order reserve form (migration 0348) ─────────────────────
   Docked on the product surfaces themselves (shop detail + storefront
   product page) wherever a made-to-order pre-order shows its badge.
   Reserving charges NOTHING — the form says so, the API creates no
   payment session, and the buyer pays only at design-proof approval.
   The address fields are the house shape (jewelry / NFC order rails):
   street / city / state / zip / country. */

export default function MadeToOrderReserve({
  rail,
  productId,
}: {
  rail: "storefront" | "shop";
  productId: string;
}) {
  const { t } = useTranslation();
  const isLight = useIsLightTheme();
  const { user, getAccessToken } = useAuth();
  const [addr, setAddr] = useState({ street: "", city: "", state: "", zip: "", country: "USA" });
  const [busy, setBusy] = useState(false);
  const [done, setDone] = useState(false);
  const [error, setError] = useState<string | null>(null);

  if (!user) return null;
  if (done) {
    return (
      <div className={`mt-3 rounded-xl border p-3 ${isLight ? "border-[#C9A84C]/50 bg-[#F7ECD2] text-[#7A5A12]" : "border-amber-300/25 bg-amber-400/10 text-amber-100"}`} data-testid="made-to-order-reserved">
        <p className="text-xs font-semibold">
          {t("shop.reserveDone")}
        </p>
        {/* Success door (dead-end law): the proof is approved in
            Library → Purchases, where the buyer panel lives. */}
        <Link
          href="/library?tab=purchases"
          data-testid="made-to-order-library-door"
          className={`mt-2 inline-block text-xs font-bold underline underline-offset-2 ${isLight ? "text-[#7A5A12] hover:text-[#2A1E07]" : "text-amber-200 hover:text-amber-100"}`}
        >
          {t("shop.reserveLibraryLink")}
        </Link>
      </div>
    );
  }

  /* W2-27 richness pass: the form takes the same ivory/gold light branch
     as its sibling panels (border-[#C9A84C]/40 bg-[#FCF7EA], ink
     #2A1E07, muted #6B5B36). Dark strings are byte-identical to before. */
  const field = (key: keyof typeof addr, labelKey: string) => (
    <label className="block">
      <span className={`text-[11px] font-semibold ${isLight ? "text-[#6B5B36]" : "text-white/50"}`}>{t(labelKey)}</span>
      <input
        type="text"
        value={addr[key]}
        onChange={(e) => setAddr((a) => ({ ...a, [key]: e.target.value }))}
        className={`mt-1 w-full rounded-lg border px-3 py-2 text-xs ${isLight ? "border-[#C9A84C]/40 bg-white/60 text-[#2A1E07] placeholder:text-[#6B5B36]/50" : "border-white/15 bg-black/30 text-white placeholder:text-white/50"}`}
        data-testid={`reserve-address-${key}`}
      />
    </label>
  );

  async function submit() {
    if (busy) return;
    setBusy(true);
    setError(null);
    try {
      const token = await getAccessToken();
      const res = await fetch("/api/preorders/physical/reserve", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          ...(token ? { Authorization: `Bearer ${token}` } : {}),
        },
        body: JSON.stringify({ rail, productId, shippingAddress: addr }),
      });
      const data = (await res.json().catch(() => ({}))) as Record<string, unknown>;
      if (!res.ok) throw new Error(apiErrorMessage(data, t("shop.reserveFailed")));
      setDone(true);
    } catch (e) {
      setError(plainErrorText(e, t("shop.reserveFailed")));
    } finally {
      setBusy(false);
    }
  }

  const complete = addr.street && addr.city && addr.state && addr.zip && addr.country;

  return (
    <div className={`mt-3 rounded-xl border p-4 ${isLight ? "border-[#C9A84C]/40 bg-[#FCF7EA]" : "border-white/10 bg-white/[0.03]"}`} data-testid="made-to-order-reserve">
      <p className={`text-sm font-bold ${isLight ? "text-[#2A1E07]" : "text-white"}`}>{t("shop.reserveTitle")}</p>
      <p className={`mt-1 text-xs ${isLight ? "text-[#6B5B36]" : "text-white/55"}`}>{t("shop.preorderProofNote")}</p>
      <div className="mt-3 grid grid-cols-2 gap-2">
        <div className="col-span-2">{field("street", "shop.addressStreet")}</div>
        {field("city", "shop.addressCity")}
        {field("state", "shop.addressState")}
        {field("zip", "shop.addressZip")}
        {field("country", "shop.addressCountry")}
      </div>
      {error && <p role="alert" className="mt-2 text-xs text-red-300">{error}</p>}
      <button
        type="button"
        disabled={busy || !complete}
        onClick={() => void submit()}
        className="mt-3 rounded-lg bg-amber-400 px-4 py-2 text-xs font-bold text-black hover:bg-amber-300 disabled:opacity-50"
      >
        {t("shop.reserveSubmit")}
      </button>
    </div>
  );
}
