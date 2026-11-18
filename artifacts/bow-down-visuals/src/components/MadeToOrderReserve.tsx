import { useState } from "react";
import { Link } from "wouter";
import { useTranslation } from "react-i18next";
import { useAuth } from "@/contexts/AuthContext";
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
  const { user, getAccessToken } = useAuth();
  const [addr, setAddr] = useState({ street: "", city: "", state: "", zip: "", country: "USA" });
  const [busy, setBusy] = useState(false);
  const [done, setDone] = useState(false);
  const [error, setError] = useState<string | null>(null);

  if (!user) return null;
  if (done) {
    return (
      <div className="mt-3 rounded-xl border border-amber-300/25 bg-amber-400/10 p-3" data-testid="made-to-order-reserved">
        <p className="text-xs font-semibold text-amber-100">
          {t("shop.reserveDone")}
        </p>
        {/* The success note names the Library as where the proof is
            approved — the door rides inside the same state (dead-end
            law): the buyer panel lives in Library → Purchases. */}
        <Link
          href="/library?tab=purchases"
          data-testid="made-to-order-library-door"
          className="mt-2 inline-block text-xs font-bold text-amber-200 underline underline-offset-2 hover:text-amber-100"
        >
          {t("shop.reserveLibraryLink")}
        </Link>
      </div>
    );
  }

  const field = (key: keyof typeof addr, labelKey: string) => (
    <label className="block">
      <span className="text-[11px] font-semibold text-white/50">{t(labelKey)}</span>
      <input
        type="text"
        value={addr[key]}
        onChange={(e) => setAddr((a) => ({ ...a, [key]: e.target.value }))}
        className="mt-1 w-full rounded-lg border border-white/15 bg-black/30 px-3 py-2 text-xs text-white placeholder:text-white/30"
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
    <div className="mt-3 rounded-xl border border-white/10 bg-white/[0.03] p-4" data-testid="made-to-order-reserve">
      <p className="text-sm font-bold text-white">{t("shop.reserveTitle")}</p>
      <p className="mt-1 text-xs text-white/55">{t("shop.preorderProofNote")}</p>
      <div className="mt-3 grid grid-cols-2 gap-2">
        <div className="col-span-2">{field("street", "shop.addressStreet")}</div>
        {field("city", "shop.addressCity")}
        {field("state", "shop.addressState")}
        {field("zip", "shop.addressZip")}
        {field("country", "shop.addressCountry")}
      </div>
      {error && <p className="mt-2 text-xs text-red-300">{error}</p>}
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
