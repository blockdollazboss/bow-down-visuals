import { apiErrorMessage, plainErrorText } from "../../lib/api-error";
import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import {
  Mic, Lightbulb, Zap, Package, Loader2, ShoppingCart, Upload,
  CheckCircle2, ShieldCheck, Truck, FileCheck2, X, Plus, Minus, Sparkles, CreditCard,
} from "lucide-react";
import type { LucideIcon } from "lucide-react";
import { useAuth } from "@/contexts/AuthContext";
import { useIsLightTheme } from "@/hooks/use-is-light-theme";
import { EmbeddedSessionCheckout, hasStripePublishableKey } from "@/components/checkout/EmbeddedCheckout";
import {
  STUDIO_GEAR_PRODUCTS,
  STUDIO_GEAR_FULFILLMENT,
  STUDIO_SET_SAVING_CENTS,
  gearPriceCents,
  gearProofRequired,
  formatGearMoney,
  type GearProductId,
  type GearVariant,
} from "@/lib/studio-gear";
import i18n from "@/lib/i18n";

/* ─── Studio Gear — Branding Shop studio-gear department ────────────────
   Docked inside the Branding Shop (shop tab → "Studio Gear" department),
   never a standalone page. Prices + fulfillment are the owner's Oct 25
   ruling, carried in @/lib/studio-gear: made-to-order partners only, no
   inventory, partner ships direct; every creator-custom piece gets a
   design proof the creator approves BEFORE production; honest timelines
   on every card; replacement for defects/misprints and a 12-month,
   partner-backed electronics warranty on lights. PAYMENT: checkout
   rides the house embedded rail — when the server has a Stripe key
   configured it answers a clientSecret and the buyer pays right here
   (the order is marked paid only by verify/webhook truth); with no
   key configured the server's simulated test completion answers
   instead. Whether the surface is in test mode is the SERVER's word
   (the catalog's testMode), never a constant in this file. */

const ICONS: Record<GearProductId, LucideIcon> = {
  "mic-wrap": Mic,
  "neon-sign": Sparkles,
  "light-panel": Lightbulb,
  "light-bar": Zap,
  "studio-set": Package,
};

interface GearCartItem {
  product: GearProductId;
  variant: GearVariant;
  option: string;
  qty: number;
  customText?: string;
  specNotes?: string;
  artworkUrl?: string;
}

interface GearOrder {
  id: string;
  items: Array<GearCartItem & { unitPriceCents: number }>;
  totalCents: number;
  status: string;
  proofStatus: string;
  proofUrl: string | null;
  proofNote: string | null;
  paid: boolean;
  /** The server-reported mode stamped on this order row — "Paid
      (test)" is shown only when the server says this row is test. */
  testMode?: boolean;
  createdAt: string;
}

interface Selection {
  variant: GearVariant;
  option: string;
  qty: number;
  customText: string;
  specNotes: string;
  artworkUrl: string;
  artworkName: string;
}

const PROOF_LABELS: Record<string, string> = {
  not_required: i18n.t("studioGearShop.houseDesignNoProofNeeded"),
  pending: i18n.t("studioGearShop.proofBeingPrepared"),
  sent: i18n.t("studioGearShop.proofReadyYourCall"),
  approved: i18n.t("studioGearShop.proofApproved"),
  revision_requested: i18n.t("studioGearShop.revisionRequested"),
};

const STATUS_LABELS: Record<string, string> = {
  received: i18n.t("studioGearShop.received"),
  proof_pending: i18n.t("studioGearShop.waitingOnProof"),
  proof_sent: i18n.t("studioGearShop.proofSent"),
  in_production: i18n.t("studioGearShop.inProduction"),
  shipped: i18n.t("studioGearShop.shipped"),
  delivered: i18n.t("studioGearShop.delivered"),
  canceled: i18n.t("studioGearShop.canceled"),
};

export default function StudioGearShop() {
  const isLight = useIsLightTheme();
  const { t } = useTranslation();
  const { user, getAccessToken } = useAuth();

  const [sel, setSel] = useState<Record<GearProductId, Selection>>(() =>
    Object.fromEntries(
      STUDIO_GEAR_PRODUCTS.map((p) => [
        p.id,
        {
          variant: "house" as GearVariant,
          option: p.options[0]!.key,
          qty: 1,
          customText: "",
          specNotes: "",
          artworkUrl: "",
          artworkName: "",
        },
      ]),
    ) as Record<GearProductId, Selection>,
  );
  const [cart, setCart] = useState<GearCartItem[]>([]);
  const [uploading, setUploading] = useState<GearProductId | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [success, setSuccess] = useState<string | null>(null);

  /* checkout form */
  const [name, setName] = useState("");
  const [email, setEmail] = useState("");
  const [address, setAddress] = useState("");
  const [city, setCity] = useState("");
  const [state_, setState_] = useState("");
  const [zip, setZip] = useState("");
  const [placing, setPlacing] = useState(false);

  /* payment mode — the SERVER's word, read from the catalog (and
     refreshed by every orders load). Null until the server reports:
     the desk claims nothing about the mode before then. */
  const [serverTestMode, setServerTestMode] = useState<boolean | null>(null);
  /* The ONE live embedded checkout mount: the clientSecret + the
     order it pays for. A fresh pay attempt clears it — a secret is
     bound to one order and never mounts twice. */
  const [paySecret, setPaySecret] = useState<string | null>(null);
  const [payOrderId, setPayOrderId] = useState<string | null>(null);
  const [paying, setPaying] = useState<string | null>(null);

  /* orders */
  const [orders, setOrders] = useState<GearOrder[] | null>(null);
  const [ordersFailed, setOrdersFailed] = useState(false);
  const [ordersLoading, setOrdersLoading] = useState(false);
  const [proofBusy, setProofBusy] = useState<string | null>(null);
  const [revisionNotes, setRevisionNotes] = useState<Record<string, string>>({});

  const cartTotal = cart.reduce(
    (n, i) => n + gearPriceCents(i.product, i.variant, i.option) * i.qty,
    0,
  );

  const cardCls = isLight
    ? "border-[#C9A84C]/40 bg-gradient-to-b from-[#FCF7EA] to-[#F4E7C3]"
    : "border-primary/25 bg-gradient-to-b from-[#14100a] to-[#0d0a04]";
  const inputCls =
    "w-full rounded-xl border border-white/10 bg-black/60 px-4 py-3 text-sm text-white placeholder:text-white/50 outline-none transition focus:border-primary/60 focus:ring-1 focus:ring-primary/40";
  const goldBtn =
    "inline-flex items-center justify-center gap-2 rounded-xl bg-gradient-to-r from-amber-500 to-yellow-400 px-6 py-3 text-sm font-bold text-black transition hover:brightness-110 disabled:opacity-50 disabled:cursor-not-allowed";

  async function authed(path: string, init?: RequestInit) {
    const token = await getAccessToken();
    return fetch(path, {
      ...init,
      headers: {
        "Content-Type": "application/json",
        ...(token ? { Authorization: `Bearer ${token}` } : {}),
        ...(init?.headers ?? {}),
      },
    });
  }

  function patchSel(id: GearProductId, patch: Partial<Selection>) {
    setSel((prev) => ({ ...prev, [id]: { ...prev[id]!, ...patch } }));
  }

  async function handleArtworkUpload(id: GearProductId, file: File) {
    if (!file.type.startsWith("image/")) {
      setError(i18n.t("studioGearShop.pleaseUploadImageFilePNG"));
      return;
    }
    if (file.size > 10 * 1024 * 1024) {
      setError(i18n.t("studioGearShop.artworkMustBeUnder10MB"));
      return;
    }
    setUploading(id);
    setError(null);
    try {
      const token = await getAccessToken();
      const formData = new FormData();
      formData.append("file", file);
      const res = await fetch("/api/branding-shop/upload-logo", {
        method: "POST",
        headers: { Authorization: `Bearer ${token}` },
        body: formData,
      });
      const data = (await res.json()) as { url?: string; error?: string };
      if (!res.ok || !data.url) throw new Error(apiErrorMessage(data, i18n.t("studioGearShop.uploadFailed")));
      patchSel(id, { artworkUrl: data.url, artworkName: file.name });
    } catch (err) {
      setError(plainErrorText(err, i18n.t("studioGearShop.uploadFailed")));
    } finally {
      setUploading(null);
    }
  }

  function addToCart(id: GearProductId) {
    const s = sel[id]!;
    if (
      s.variant === "custom" &&
      !s.customText.trim() &&
      !s.specNotes.trim() &&
      !s.artworkUrl
    ) {
      setError(
        i18n.t("studioGearShop.forYourCustomDesignAdd"),
      );
      return;
    }
    setError(null);
    setCart((prev) => [
      ...prev,
      {
        product: id,
        variant: s.variant,
        option: s.option,
        qty: s.qty,
        ...(s.variant === "custom"
          ? {
              customText: s.customText.trim() || undefined,
              specNotes: s.specNotes.trim() || undefined,
              artworkUrl: s.artworkUrl || undefined,
            }
          : {}),
      },
    ]);
    setSuccess(i18n.t("studioGearShop.addedToYourGearCart"));
  }

  /* The mode's ONE source is the server: the public catalog reports
     testMode from the Stripe key mode. Read it on mount; the orders
     load below refreshes it from the same server word. */
  async function loadMode() {
    try {
      const res = await fetch("/api/studio-gear/catalog");
      if (!res.ok) return;
      const data = (await res.json().catch(() => ({}))) as { testMode?: boolean };
      if (typeof data.testMode === "boolean") setServerTestMode(data.testMode);
    } catch {
      /* Mode unknown stays unknown — no badge is claimed. */
    }
  }

  async function loadOrders() {
    if (!user) return;
    setOrdersLoading(true);
    try {
      const res = await authed("/api/studio-gear/orders");
      if (!res.ok) throw new Error(i18n.t("studioGearShop.gearOrdersLoadFailed"));
      const data = (await res.json().catch(() => ({}))) as { orders?: GearOrder[]; testMode?: boolean };
      if (typeof data.testMode === "boolean") setServerTestMode(data.testMode);
      setOrders(Array.isArray(data.orders) ? data.orders : []);
      setOrdersFailed(false);
    } catch {
      /* Empty-lie fix: a failed load is NOT "no gear orders" — keep
         whatever is already on screen and raise the honest failed
         state below. Made-to-order orders (including pending proof
         approvals) must never silently vanish. */
      setOrdersFailed(true);
    } finally {
      setOrdersLoading(false);
    }
  }

  useEffect(() => {
    if (user) loadOrders();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [user]);

  useEffect(() => {
    void loadMode();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  /* Embedded-checkout return: Stripe sends the buyer back to this
     desk (…?subtab=gear&gear=return&session_id=…) after an embedded
     payment. Verify the session server-side — the URL alone never
     marks anything paid — then strip the session params so a refresh
     doesn't re-run it (verify is duplicate-safe regardless). */
  useEffect(() => {
    if (!user) return;
    const params = new URLSearchParams(window.location.search);
    const sessionId = params.get("session_id");
    if (params.get("gear") !== "return" || !sessionId) return;
    params.delete("gear");
    params.delete("session_id");
    const qs = params.toString();
    window.history.replaceState(null, "", `${window.location.pathname}${qs ? `?${qs}` : ""}`);
    void (async () => {
      try {
        const res = await authed("/api/studio-gear/verify", {
          method: "POST",
          body: JSON.stringify({ sessionId }),
        });
        const data = (await res.json().catch(() => ({}))) as { message?: string; error?: string };
        if (!res.ok) throw new Error(apiErrorMessage(data, t("studioGearShop.paymentCouldnTBeConfirmed")));
        setSuccess(apiErrorMessage(data, t("studioGearShop.paymentConfirmedYourGearOrder")));
        await loadOrders();
      } catch (err) {
        setError(plainErrorText(err, t("studioGearShop.paymentCouldnTBeConfirmed")));
      }
    })();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [user]);

  /* One checkout answer, two callers (fresh order + Pay on an unpaid
     order): a clientSecret mounts the embedded form in the payment
     panel; a mock answer is the server's simulated test completion;
     neither means nothing was charged and the order stays unpaid. */
  async function handleCheckoutAnswer(
    orderId: string,
    res: Response,
  ): Promise<"embedded" | "simulated"> {
    const data = (await res.json().catch(() => ({}))) as {
      clientSecret?: string | null;
      mock?: boolean;
      testMode?: boolean;
      message?: string;
      error?: string;
    };
    if (typeof data.testMode === "boolean") setServerTestMode(data.testMode);
    if (!res.ok) throw new Error(apiErrorMessage(data, i18n.t("studioGearShop.checkoutFailedYourOrderIs")));
    if (data.clientSecret) {
      setPaySecret(data.clientSecret);
      setPayOrderId(orderId);
      setSuccess(
        data.testMode
          ? i18n.t("studioGearShop.orderPlacedCompleteTestPayment")
          : i18n.t("studioGearShop.orderPlacedCompletePaymentBelow"),
      );
      return "embedded";
    }
    if (data.mock) {
      setSuccess(apiErrorMessage(data, i18n.t("studioGearShop.orderPlacedTestModeNo")));
      return "simulated";
    }
    throw new Error(apiErrorMessage(data, i18n.t("studioGearShop.checkoutFailedYourOrderIs")));
  }

  /** Pay for an existing unpaid order (from My gear orders) — this is
      also how a proof-approved custom order checks out. */
  async function payForOrder(orderId: string) {
    if (!user || paying) return;
    setPaying(orderId);
    setError(null);
    setPaySecret(null);
    setPayOrderId(null);
    try {
      const res = await authed("/api/studio-gear/checkout", {
        method: "POST",
        body: JSON.stringify({ orderId }),
      });
      const outcome = await handleCheckoutAnswer(orderId, res);
      if (outcome === "simulated") await loadOrders();
    } catch (err) {
      setError(plainErrorText(err, i18n.t("studioGearShop.checkoutFailedYourOrderIs")));
    } finally {
      setPaying(null);
    }
  }

  async function placeOrder() {
    if (placing || !user || cart.length === 0) return;
    if (!name.trim() || !email.trim() || !address.trim() || !city.trim() || !state_.trim() || !zip.trim()) {
      setError(i18n.t("studioGearShop.addYourShippingDetailsSo"));
      return;
    }
    setPlacing(true);
    setError(null);
    try {
      const res = await authed("/api/studio-gear/orders", {
        method: "POST",
        body: JSON.stringify({
          items: cart,
          name: name.trim(),
          email: email.trim(),
          address: address.trim(),
          city: city.trim(),
          state: state_.trim(),
          zip: zip.trim(),
        }),
      });
      const data = (await res.json().catch(() => ({}))) as {
        order?: { id: string; testMode?: boolean };
        error?: string;
        message?: string;
      };
      if (!res.ok || !data.order?.id) throw new Error(apiErrorMessage(data, i18n.t("studioGearShop.orderFailed")));
      if (typeof data.order.testMode === "boolean") setServerTestMode(data.order.testMode);
      const coRes = await authed("/api/studio-gear/checkout", {
        method: "POST",
        body: JSON.stringify({ orderId: data.order.id }),
      });
      /* A custom piece charges only after its design proof is approved:
         the 409 is not a failure — the order is placed and payment
         opens from My gear orders once the proof is approved. */
      if (coRes.status === 409) {
        const coData = (await coRes.json().catch(() => ({}))) as { code?: string };
        if (coData.code === "proof_not_approved") {
          setSuccess(i18n.t("studioGearShop.orderPlacedYourDesignProof"));
          setCart([]);
          await loadOrders();
          return;
        }
      }
      const outcome = await handleCheckoutAnswer(data.order.id, coRes);
      setCart([]);
      if (outcome === "simulated") await loadOrders();
    } catch (err) {
      setError(plainErrorText(err, i18n.t("studioGearShop.orderFailed")));
    } finally {
      setPlacing(false);
    }
  }

  async function proofAction(orderId: string, action: "approve" | "request-revision") {
    if (proofBusy) return;
    if (action === "request-revision" && !revisionNotes[orderId]?.trim()) {
      setError(i18n.t("studioGearShop.tellUsWhatToChange"));
      return;
    }
    setProofBusy(orderId);
    setError(null);
    try {
      const res = await authed(`/api/studio-gear/orders/${orderId}/proof/${action}`, {
        method: "POST",
        body: JSON.stringify(
          action === "request-revision" ? { note: revisionNotes[orderId]!.trim() } : {},
        ),
      });
      const data = (await res.json().catch(() => ({}))) as { message?: string; error?: string };
      if (!res.ok) throw new Error(apiErrorMessage(data, i18n.t("studioGearShop.proofUpdateFailed")));
      setSuccess(apiErrorMessage(data, i18n.t("studioGearShop.proofUpdated")));
      await loadOrders();
    } catch (err) {
      setError(plainErrorText(err, i18n.t("studioGearShop.proofUpdateFailed")));
    } finally {
      setProofBusy(null);
    }
  }

  return (
    <div>
      {/* Fulfillment model — stated up front on the gear department. */}
      <div className={`mb-6 rounded-2xl border p-5 ${cardCls}`}>
        <div className="flex flex-wrap items-center gap-2">
          <span className="inline-flex items-center gap-1.5 rounded-full border border-primary/30 bg-primary/10 px-3 py-1 text-xs font-semibold text-primary">
            <Truck className="h-3.5 w-3.5" /> {t("studioGearShop.studioGear")} </span>
          {serverTestMode === true && (
            <span className="inline-flex items-center gap-1.5 rounded-full border border-amber-400/30 bg-amber-400/10 px-3 py-1 text-xs font-semibold text-amber-300"> {t("studioGearShop.testModeNoRealCharges")} </span>
          )}
        </div>
        <p className="mt-3 text-sm text-white/60">{STUDIO_GEAR_FULFILLMENT.model}</p>
        <p className="mt-1.5 flex items-start gap-2 text-sm text-white/60">
          <FileCheck2 className="mt-0.5 h-4 w-4 shrink-0 text-primary" />
          {STUDIO_GEAR_FULFILLMENT.proofRule}
        </p>
        <p className="mt-1.5 flex items-start gap-2 text-sm text-white/60">
          <ShieldCheck className="mt-0.5 h-4 w-4 shrink-0 text-primary" />
          {STUDIO_GEAR_FULFILLMENT.returnsRule}
        </p>
      </div>

      {error && (
        <div role="alert" className="mb-6 rounded-xl border border-red-500/30 bg-red-500/10 px-4 py-3 text-sm text-red-300">
          {error}
        </div>
      )}
      {success && (
        <div className="mb-6 flex items-start gap-3 rounded-xl border border-emerald-500/30 bg-emerald-500/10 px-4 py-3">
          <CheckCircle2 className="mt-0.5 h-5 w-5 shrink-0 text-emerald-400" />
          <p role="status" className="flex-1 text-sm text-emerald-200">{success}</p>
          <button onClick={() => setSuccess(null)} className="p-0.5 text-white/50 hover:text-white" aria-label={t("studioGearShop.dismiss")}>
            <X className="h-4 w-4" />
          </button>
        </div>
      )}

      {/* Listings */}
      <div className="grid gap-5 sm:grid-cols-2 lg:grid-cols-3">
        {STUDIO_GEAR_PRODUCTS.map((p) => {
          const Icon = ICONS[p.id];
          const s = sel[p.id]!;
          const price = gearPriceCents(p.id, s.variant, s.option);
          return (
            <div key={p.id} className={`overflow-hidden rounded-2xl border transition hover:border-primary/30 ${cardCls}`}>
              <div className={`flex h-36 items-center justify-center ${isLight ? "bg-gradient-to-br from-[#F1E5C8] via-[#E9DCBC] to-[#DFCFA3]" : "bg-gradient-to-br from-neutral-900 via-black to-neutral-900"}`}>
                <div className="flex h-20 w-20 items-center justify-center rounded-2xl border border-primary/25 bg-primary/10">
                  <Icon className="h-9 w-9 text-primary" />
                </div>
              </div>
              <div className="p-5">
                <div className="flex items-start justify-between gap-2">
                  <div>
                    <h3 className="font-bold">{p.label}</h3>
                    <p className="mt-0.5 text-xs text-white/50">{p.blurb}</p>
                  </div>
                  <span className="text-lg font-black text-primary">{formatGearMoney(price)}</span>
                </div>
                {p.id === "studio-set" && (
                  <p className="mt-2 text-xs font-semibold text-emerald-300"> {t("studioGearShop.bundleSaves")} {formatGearMoney(STUDIO_SET_SAVING_CENTS)} {t("studioGearShop.vsBuyingPiecesSeparately")} </p>
                )}
                {p.includes && (
                  <ul className="mt-2 space-y-0.5 text-xs text-white/50">
                    {p.includes.map((inc) => (
                      <li key={inc}>• {inc}</li>
                    ))}
                  </ul>
                )}
                <p className="mt-3 flex items-center gap-1.5 text-xs text-white/50">
                  <Truck className="h-3.5 w-3.5" /> {p.timelineLabel}
                </p>
                {p.electronicsWarranty && (
                  <p className="mt-1 flex items-center gap-1.5 text-xs text-white/50">
                    <ShieldCheck className="h-3.5 w-3.5" /> {t("studioGearShop.n12MonthElectronicsWarrantyPartner")} </p>
                )}

                {/* Variant: house vs creator-custom */}
                <div className="mt-4 grid grid-cols-2 gap-2">
                  {(
                    [
                      { key: "house", label: t("studioGearShop.bowDownHouse") },
                      { key: "custom", label: t("studioGearShop.myDesign") },
                    ] as Array<{ key: GearVariant; label: string }>
                  ).map((v) => (
                    <button
                      key={v.key}
                      onClick={() => patchSel(p.id, { variant: v.key })}
                      className={`rounded-xl border px-3 py-2 text-xs font-bold transition ${
                        s.variant === v.key
                          ? isLight
                            ? "border-[#C9A84C] bg-[#F7ECD2] text-[#7A5A12] shadow-[0_0_0_1px_#C9A84C]"
                            : "border-primary bg-primary/20 text-primary shadow-[0_0_0_1px_rgba(212,175,55,0.5)]"
                          : "border-white/10 text-white/50 hover:border-white/25"
                      }`}
                    >
                      {v.label}
                      <span className="block text-[11px] font-semibold opacity-70">
                        {formatGearMoney(gearPriceCents(p.id, v.key, s.option))}
                      </span>
                    </button>
                  ))}
                </div>
                {gearProofRequired(s.variant) && (
                  <p className="mt-2 text-[11px] text-white/50"> {t("studioGearShop.customPiecesGetDesignProof")} </p>
                )}

                {/* Options */}
                <div className="mt-3 flex flex-wrap gap-1.5">
                  {p.options.map((o) => (
                    <button
                      key={o.key}
                      onClick={() => patchSel(p.id, { option: o.key })}
                      className={`rounded-lg border px-2.5 py-1 text-xs font-semibold transition ${
                        s.option === o.key
                          ? isLight
                            ? "border-[#C9A84C] bg-[#F7ECD2] text-[#7A5A12] shadow-[0_0_0_1px_#C9A84C]"
                            : "border-primary bg-primary/20 text-primary shadow-[0_0_0_1px_rgba(212,175,55,0.5)]"
                          : "border-white/10 text-white/50 hover:border-white/25"
                      }`}
                    >
                      {o.label}
                    </button>
                  ))}
                </div>

                {/* Custom spec fields */}
                {s.variant === "custom" && (
                  <div className="mt-4 space-y-2">
                    <input aria-label={t("studioGearShop.textForYourDesignName")}
                      value={s.customText}
                      onChange={(e) => patchSel(p.id, { customText: e.target.value })}
                      placeholder={t("studioGearShop.textForYourDesignName")}
                      maxLength={200}
                      className={inputCls}
                    />
                    <textarea aria-label={t("studioGearShop.designNotesColorsPlacementAnything")}
                      value={s.specNotes}
                      onChange={(e) => patchSel(p.id, { specNotes: e.target.value })}
                      placeholder={t("studioGearShop.designNotesColorsPlacementAnything")}
                      maxLength={1000}
                      rows={2}
                      className={inputCls}
                    />
                    {s.artworkUrl ? (
                      <div className="flex items-center gap-3 rounded-lg border border-primary/30 bg-primary/5 p-3">
                        <img loading="lazy" src={s.artworkUrl} alt={t("studioGearShop.yourArtwork")} className="h-10 w-10 rounded object-contain bg-white/10" />
                        <p className="min-w-0 flex-1 truncate text-xs font-bold text-primary">{s.artworkName}</p>
                        <button
                          onClick={() => patchSel(p.id, { artworkUrl: "", artworkName: "" })}
                          className="text-xs text-white/50 hover:text-white"
                        > {t("studioGearShop.change")} </button>
                      </div>
                    ) : (
                      <label className="flex cursor-pointer items-center justify-center gap-2 rounded-lg border-2 border-dashed border-primary/30 bg-primary/5 px-4 py-2.5 text-xs font-bold text-primary transition hover:border-primary/60 hover:bg-primary/10">
                        <Upload className="h-4 w-4" />
                        {uploading === p.id ? t("studioGearShop.uploading") : t("studioGearShop.uploadYourArtwork")}
                        <input
                          type="file"
                          accept="image/*"
                          className="hidden"
                          disabled={uploading === p.id}
                          onChange={(e) => {
                            const f = e.target.files?.[0];
                            if (f) handleArtworkUpload(p.id, f);
                          }}
                        />
                      </label>
                    )}
                  </div>
                )}

                <div className="mt-4 flex items-center justify-between gap-3">
                  <div className="flex items-center gap-2 rounded-xl border border-white/10 px-2 py-1">
                    <button
                      onClick={() => patchSel(p.id, { qty: Math.max(1, s.qty - 1) })}
                      className="p-1 text-white/60 hover:text-white"
                      aria-label={t("studioGearShop.decreaseQuantity")}
                    >
                      <Minus className="h-3.5 w-3.5" />
                    </button>
                    <span className="w-6 text-center text-sm font-bold">{s.qty}</span>
                    <button
                      onClick={() => patchSel(p.id, { qty: Math.min(99, s.qty + 1) })}
                      className="p-1 text-white/60 hover:text-white"
                      aria-label={t("studioGearShop.increaseQuantity")}
                    >
                      <Plus className="h-3.5 w-3.5" />
                    </button>
                  </div>
                  <button onClick={() => addToCart(p.id)} className={`${goldBtn} flex-1 !px-4 !py-2.5`}>
                    <ShoppingCart className="h-4 w-4" /> {t("studioGearShop.addToCart")} </button>
                </div>
              </div>
            </div>
          );
        })}
      </div>

      {/* Gear cart + test checkout */}
      {cart.length > 0 && (
        <div className={`mt-8 rounded-2xl border p-6 ${cardCls}`}>
          <h3 className="flex items-center gap-2 font-bold">
            <ShoppingCart className="h-5 w-5 text-primary" /> {t("studioGearShop.yourGearCart")} </h3>
          <div className="mt-4 space-y-2">
            {cart.map((item, i) => {
              const product = STUDIO_GEAR_PRODUCTS.find((x) => x.id === item.product)!;
              const option = product.options.find((o) => o.key === item.option)!;
              return (
                <div key={i} className="flex items-center justify-between gap-3 text-sm">
                  <span className="text-white/65">
                    {item.qty}× {product.label} · {option.label} ·{" "}
                    {item.variant === "custom" ? t("studioGearShop.myDesignProofFirst") : t("studioGearShop.bowDownHouse")}
                  </span>
                  <span className="flex items-center gap-3">
                    <span className="font-semibold">
                      {formatGearMoney(gearPriceCents(item.product, item.variant, item.option) * item.qty)}
                    </span>
                    <button
                      onClick={() => setCart((prev) => prev.filter((_, j) => j !== i))}
                      className="text-white/50 hover:text-white"
                      aria-label={t("studioGearShop.removeItem")}
                    >
                      <X className="h-4 w-4" />
                    </button>
                  </span>
                </div>
              );
            })}
          </div>
          <div className="mt-4 flex justify-between border-t border-white/10 pt-3 text-sm font-bold">
            <span>{t("studioGearShop.total")}</span>
            <span className="text-primary">{formatGearMoney(cartTotal)}</span>
          </div>
          {!user ? (
            <p className="mt-4 text-sm text-white/50">
              <a href="/login" className="text-primary underline">{t("studioGearShop.signIn")}</a> {t("studioGearShop.toPlaceYourGearOrder")} </p>
          ) : (
            <>
              <div className="mt-5 grid gap-3 sm:grid-cols-2">
                <input aria-label={t("studioGearShop.fullName")} value={name} onChange={(e) => setName(e.target.value)} placeholder={t("studioGearShop.fullName")} maxLength={120} className={inputCls} />
                <input aria-label={t("studioGearShop.email")} value={email} onChange={(e) => setEmail(e.target.value)} placeholder={t("studioGearShop.email")} maxLength={200} className={inputCls} />
                <input aria-label={t("studioGearShop.streetAddress")} value={address} onChange={(e) => setAddress(e.target.value)} placeholder={t("studioGearShop.streetAddress")} maxLength={300} className={`${inputCls} sm:col-span-2`} />
                <input aria-label={t("studioGearShop.city")} value={city} onChange={(e) => setCity(e.target.value)} placeholder={t("studioGearShop.city")} maxLength={120} className={inputCls} />
                <div className="grid grid-cols-2 gap-3">
                  <input aria-label={t("studioGearShop.state")} value={state_} onChange={(e) => setState_(e.target.value)} placeholder={t("studioGearShop.state")} maxLength={120} className={inputCls} />
                  <input aria-label="ZIP" value={zip} onChange={(e) => setZip(e.target.value)} placeholder="ZIP" maxLength={30} className={inputCls} />
                </div>
              </div>
              <button onClick={placeOrder} disabled={placing} className={`${goldBtn} mt-5 w-full`}>
                {placing ? (
                  <>
                    <Loader2 className="h-4 w-4 animate-spin" /> {t("studioGearShop.placingOrder")} </>
                ) : serverTestMode === false ? (
                  <>{t("studioGearShop.placeOrderCheckout")}{formatGearMoney(cartTotal)})</>
                ) : (
                  <>{t("studioGearShop.placeOrderTestCheckout")}{formatGearMoney(cartTotal)})</>
                )}
              </button>
              <p className="mt-2 text-center text-xs text-white/50">
                {serverTestMode === true ? `${STUDIO_GEAR_FULFILLMENT.testModeNote} ` : ""}{t("studioGearShop.customPiecesWaitForYour")} </p>
            </>
          )}
        </div>
      )}

      {/* Embedded payment — the house rail, on site. Mounts only with a
          live clientSecret from the server's checkout answer; paying
          here never marks anything paid by itself — the return-verify
          (and the webhook) settle the order server-side. */}
      {paySecret && payOrderId && (
        <div className={`mt-8 rounded-2xl border p-6 ${cardCls}`} data-testid="studio-gear-pay-panel">
          <h3 className="flex items-center gap-2 font-bold">
            <CreditCard className="h-5 w-5 text-primary" /> {t("studioGearShop.completeYourPayment")} </h3>
          <p className="mt-1 text-sm text-white/50">
            {serverTestMode === true
              ? t("studioGearShop.testModeUseTestCard")
              : t("studioGearShop.paySecurelyBelowYourOrder")}
          </p>
          <div className="mt-4">
            {hasStripePublishableKey() ? (
              <EmbeddedSessionCheckout clientSecret={paySecret} />
            ) : (
              <p className="text-sm text-amber-300"> {t("studioGearShop.securePaymentIsnTAvailable")} </p>
            )}
          </div>
          <button
            onClick={() => { setPaySecret(null); setPayOrderId(null); }}
            className="mt-4 text-xs text-white/50 hover:text-white"
          > {t("studioGearShop.payLaterMyOrderIs")} </button>
        </div>
      )}

      {/* My gear orders + proof gate */}
      {user && (
        <div className="mt-10">
          <h3 className="mb-4 flex items-center gap-2 text-lg font-bold">
            <Package className="h-5 w-5 text-primary" /> {t("studioGearShop.myGearOrders")} </h3>
          {ordersFailed && (!orders || orders.length === 0) ? (
            <div className="rounded-2xl border border-red-500/30 bg-red-500/[0.04] p-5" data-testid="studio-gear-orders-load-error">
              <p className="text-sm text-red-300">{t("studioGearOrders.loadError")}</p>
              <button type="button" onClick={() => void loadOrders()}
                className="mt-3 inline-flex items-center gap-1.5 rounded-full border border-amber-500/30 px-3.5 py-1.5 text-xs font-semibold text-amber-200/80 transition hover:bg-amber-500/10">
                {t("studioGearOrders.retry")}
              </button>
            </div>
          ) : !orders || ordersLoading ? (
            <div className="flex items-center gap-2 text-sm text-white/50">
              <Loader2 className="h-4 w-4 animate-spin" /> {t("studioGearShop.loadingYourGearOrders")} </div>
          ) : orders.length === 0 ? (
            <p className="text-sm text-white/50">{t("studioGearShop.noGearOrdersYetYour")}</p>
          ) : (
            <div className="space-y-4">
              {ordersFailed && (
                <p className="flex flex-wrap items-center gap-2 text-sm text-red-300" data-testid="studio-gear-orders-reload-error">
                  {t("studioGearOrders.loadError")}
                  <button type="button" onClick={() => void loadOrders()}
                    className="inline-flex items-center gap-1.5 rounded-full border border-amber-500/30 px-3 py-1 text-xs font-semibold text-amber-200/80 transition hover:bg-amber-500/10">
                    {t("studioGearOrders.retry")}
                  </button>
                </p>
              )}
              {orders.map((o) => (
                <div key={o.id} className={`rounded-2xl border p-5 ${cardCls}`}>
                  <div className="flex flex-wrap items-center justify-between gap-2 text-sm">
                    <span className="font-mono text-white/50">#{o.id.slice(0, 8)}</span>
                    <span className="flex items-center gap-2">
                      <span className="rounded-full border border-white/15 px-3 py-1 text-xs font-semibold text-white/70">
                        {STATUS_LABELS[o.status] ?? o.status}
                      </span>
                      <span className="rounded-full border border-primary/30 bg-primary/10 px-3 py-1 text-xs font-semibold text-primary">
                        {PROOF_LABELS[o.proofStatus] ?? o.proofStatus}
                      </span>
                      {o.paid && (
                        <span className="rounded-full border border-emerald-400/30 bg-emerald-400/10 px-3 py-1 text-xs font-semibold text-emerald-300">
                          {o.testMode ? t("studioGearShop.paidTest") : t("studioGearShop.paid")}
                        </span>
                      )}
                    </span>
                  </div>
                  <div className="mt-3 space-y-1.5">
                    {o.items.map((it, i) => {
                      const product = STUDIO_GEAR_PRODUCTS.find((x) => x.id === it.product);
                      const option = product?.options.find((x) => x.key === it.option);
                      return (
                        <div key={i} className="flex justify-between text-sm">
                          <span className="text-white/60">
                            {it.qty}× {product?.label ?? it.product} · {option?.label ?? it.option} ·{" "}
                            {it.variant === "custom" ? t("studioGearShop.myDesign") : t("studioGearShop.bowDownHouse")}
                          </span>
                          <span className="font-semibold">{formatGearMoney(it.unitPriceCents * it.qty)}</span>
                        </div>
                      );
                    })}
                  </div>
                  <div className="mt-3 flex justify-between border-t border-white/10 pt-3 text-sm font-bold">
                    <span>{t("studioGearShop.total")}</span>
                    <span className="text-primary">{formatGearMoney(o.totalCents)}</span>
                  </div>

                  {/* Proof review — the gate: approve or send it back. */}
                  {o.proofStatus === "sent" && o.status !== "canceled" && (
                    <div className="mt-4 rounded-xl border border-primary/25 bg-primary/[0.06] p-4">
                      <p className="text-sm font-bold">{t("studioGearShop.yourDesignProofIsReady")}</p>
                      <p className="mt-1 text-xs text-white/50"> {t("studioGearShop.productionStartsOnlyWhenYou")} </p>
                      {o.proofUrl && (
                        <img loading="lazy" src={o.proofUrl} alt={t("studioGearShop.designProof")} className="mt-3 max-h-64 w-full rounded-xl border border-white/10 object-contain" />
                      )}
                      {o.proofNote && <p className="mt-2 text-xs text-white/50">{o.proofNote}</p>}
                      <div className="mt-3 flex flex-wrap gap-2">
                        <button
                          onClick={() => proofAction(o.id, "approve")}
                          disabled={proofBusy === o.id}
                          className={`${goldBtn} !px-4 !py-2.5`}
                        >
                          {proofBusy === o.id ? <Loader2 className="h-4 w-4 animate-spin" /> : <CheckCircle2 className="h-4 w-4" />} {t("studioGearShop.approveProofStartProduction")} </button>
                      </div>
                      <div className="mt-3 flex gap-2">
                        <input aria-label={t("studioGearShop.whatShouldChangeOnProof")}
                          value={revisionNotes[o.id] ?? ""}
                          onChange={(e) => setRevisionNotes((prev) => ({ ...prev, [o.id]: e.target.value }))}
                          placeholder={t("studioGearShop.whatShouldChangeOnProof")}
                          maxLength={1000}
                          className={inputCls}
                        />
                        <button
                          onClick={() => proofAction(o.id, "request-revision")}
                          disabled={proofBusy === o.id}
                          className="shrink-0 rounded-xl border border-white/15 px-4 py-2.5 text-sm font-semibold text-white/70 transition hover:border-primary/40 hover:text-white disabled:opacity-50"
                        > {t("studioGearShop.requestChanges")} </button>
                      </div>
                    </div>
                  )}
                  {o.status === "canceled" && (
                    <p className="mt-3 text-xs text-white/50"> {t("studioGearShop.thisOrderWasCanceledIt")} </p>
                  )}
                  {o.status === "delivered" && (
                    <p className="mt-3 text-xs text-white/50"> {t("studioGearShop.deliveredEnjoyYourGearDefect")} </p>
                  )}
                  {/* Pay for an unpaid order whose proof gate is settled
                      (house pieces, or an approved custom proof). */}
                  {!o.paid && o.status !== "canceled" && o.status !== "delivered" &&
                    (o.proofStatus === "not_required" || o.proofStatus === "approved") && (
                    <div className="mt-4">
                      <button
                        onClick={() => void payForOrder(o.id)}
                        disabled={paying === o.id}
                        className={`${goldBtn} !px-4 !py-2.5`}
                      >
                        {paying === o.id ? <Loader2 className="h-4 w-4 animate-spin" /> : <CreditCard className="h-4 w-4" />}
                        {serverTestMode === false ? t("studioGearShop.payNow") : t("studioGearShop.payTestCheckout")} ({formatGearMoney(o.totalCents)})
                      </button>
                    </div>
                  )}
                  {o.proofStatus === "pending" && o.status !== "canceled" && (
                    <p className="mt-3 text-xs text-white/50"> {t("studioGearShop.yourProofIsBeingPrepared")} </p>
                  )}
                  {o.proofStatus === "revision_requested" && o.status !== "canceled" && (
                    <p className="mt-3 text-xs text-white/50"> {t("studioGearShop.revisionRequestedNewProofWill")} </p>
                  )}
                </div>
              ))}
            </div>
          )}
        </div>
      )}
    </div>
  );
}
