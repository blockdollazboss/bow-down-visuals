import { apiErrorMessage, plainErrorText } from "../lib/api-error";
import { useIsLightTheme } from "@/hooks/use-is-light-theme";
import { usePageTitle } from "@/hooks/use-page-title";
import { useCallback, useEffect, useRef, useState } from "react";
import { Link } from "wouter";
import { useTranslation } from "react-i18next";
import {
  ShoppingBag, Loader2, Plus, Trash2, Pencil, Sparkles, Radio,
  Bell, Pin, PinOff, Play, Square, TrendingUp, AlertTriangle,
  CheckCircle2, ExternalLink, DollarSign, Users, Zap, X,
} from "lucide-react";
import { useAuth } from "@/contexts/AuthContext";
import { OutOfCredits } from "@/components/OutOfCredits";
import { EmbeddedSessionCheckout, hasStripePublishableKey } from "@/components/checkout/EmbeddedCheckout";
import { buildAlertText } from "@/lib/live-shopping";
import { useConfirmedApi } from "@/hooks/use-confirmed-api";
import { useModalA11y } from "@/hooks/use-modal-a11y";
import { SectionBoundary } from "@/components/SectionBoundary";
import { useStripeMode } from "@/hooks/use-stripe-mode";
import { shouldShowTestModeNote } from "@/lib/stripe-mode";

/* ─── Live Shopping ─────────────────────────────────────────────────────
   Sell products during live streams: a product catalog, a live overlay
   (pin products, fire purchase alerts), and a sales dashboard with
   revenue per stream.

   Pricing: setting everything up is FREE (pure interface — the standing
   pricing rule). The business model is a 5% platform fee on sales made
   through the platform. One AI feature costs credits: the AI product
   description writer (1 credit, charged before the call, refunded on
   provider failure).

   Checkout (0132, shown in the UI, never hidden):
   - The default buy path is on-platform secure checkout (test mode):
     the sale records only when the payment verifies on return.
   - The creator's own external link stays as a secondary option.
   - Sales and purchase alerts recorded manually here are TEST sales —
     the dashboard labels them separately from paid sales. */

interface Product {
  id: string;
  name: string;
  price_cents: number;
  price: string;
  image_url: string | null;
  external_url: string | null;
  description: string | null;
  is_active: boolean;
}

interface Stream {
  id: string;
  title: string;
  status: string;
  pinned_product_id: string | null;
  started_at: string | null;
}

interface ShopAlert {
  id: string;
  buyer_name: string;
  quantity: number;
  total: string;
  total_cents: number;
  created_at: string;
}

interface DashboardData {
  totals: {
    sales: number;
    paid_sales: number;
    test_sales: number;
    paid_revenue: string;
    paid_revenue_cents: number;
    revenue: string;
    revenue_cents: number;
    platform_fees: string;
    creator_payout: string;
    fee_bps: number;
  };
  test_data: boolean;
  per_stream: Array<{
    stream_id: string;
    title: string;
    sales: number;
    revenue: string;
    fees: string;
  }>;
}

const inputClass =
  "w-full rounded-xl border border-white/10 bg-black/60 px-4 py-3 text-sm text-white placeholder:text-white/50 outline-none transition focus:border-primary/60 focus:ring-1 focus:ring-primary/40";

const goldBtn =
  "inline-flex items-center justify-center gap-2 rounded-xl bg-gradient-to-b from-[#f5d76e] to-[#b8860b] px-5 py-3 text-sm font-bold text-black shadow-[0_0_24px_rgba(212,175,55,0.35)] transition hover:brightness-110 disabled:opacity-50 disabled:cursor-not-allowed";

const ghostBtn =
  "inline-flex items-center justify-center gap-2 rounded-xl border border-white/15 bg-white/[0.03] px-4 py-2.5 text-sm font-semibold text-white/80 transition hover:border-primary/50 hover:text-white";

type Tab = "products" | "overlay" | "dashboard";

export default function LiveShopping() {
  usePageTitle("Live Shopping", "Sell products during live streams — pin products, fire purchase alerts, and track revenue per stream.");
  const isLight = useIsLightTheme();
  const { t } = useTranslation();
  const { user, getAccessToken, refreshProfile } = useAuth();
  const { confirmedFetch } = useConfirmedApi();
  /* W3 A-01: the test-mode claims below (the hero checkout warning's
     liveShopping.comingSoon / testSales fragments and the
     liveShopping.testAlertsNote under Fire a test purchase alert)
     ride the server-reported mode (W2-34 pattern: useStripeMode →
     GET /api/payments/config). Only a server-reported LIVE mode
     hides them; test mode — and any unknown/unreachable answer —
     keeps the honest test-mode wording (fail-safe). */
  const showTestModeNote = shouldShowTestModeNote(useStripeMode());
  const [tab, setTab] = useState<Tab>("products");
  const [products, setProducts] = useState<Product[]>([]);
  const [streams, setStreams] = useState<Stream[]>([]);
  const [dashboard, setDashboard] = useState<DashboardData | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [outOfCredits, setOutOfCredits] = useState(false);
  /* The out-of-credits overlay is a true modal (fixed, backdrop,
     page-blocking) — it carries the house dialog contract via
     useModalA11y: focus in on open, trap while open, Escape closes,
     focus returns to the opener on close. */
  const outOfCreditsDialogRef = useModalA11y<HTMLDivElement>(outOfCredits, () => setOutOfCredits(false));

  /* product form */
  const [formOpen, setFormOpen] = useState(false);
  const [editing, setEditing] = useState<Product | null>(null);
  const [name, setName] = useState("");
  const [price, setPrice] = useState("");
  const [imageUrl, setImageUrl] = useState("");
  const [externalUrl, setExternalUrl] = useState("");
  const [description, setDescription] = useState("");
  const [saving, setSaving] = useState(false);
  const [aiDesc, setAiDesc] = useState(false);

  /* overlay */
  const [activeStream, setActiveStream] = useState<Stream | null>(null);
  const [streamTitle, setStreamTitle] = useState("");
  const [alerts, setAlerts] = useState<ShopAlert[]>([]);
  const [testBuyer, setTestBuyer] = useState("");
  const [overlayKey, setOverlayKey] = useState(0);
  const pollRef = useRef<number | null>(null);

  const authHeaders = useCallback(async () => {
    const token = await getAccessToken();
    return {
      "Content-Type": "application/json",
      Authorization: `Bearer ${token}`,
    };
  }, [getAccessToken]);

  /* Per-source load states (dashboard pattern): catalog, streams and
     dashboard settle independently — one failing source shows its own
     error in its own tab, the others render. The page-level error is
     reserved for a total failure (all three sources down). */
  const [catalogError, setCatalogError] = useState(false);
  const [streamsError, setStreamsError] = useState(false);
  const [dashboardError, setDashboardError] = useState(false);

  const loadCatalogSection = useCallback(async (): Promise<boolean> => {
    try {
      const headers = await authHeaders();
      const res = await fetch("/api/live-shopping/catalog", { headers });
      if (!res.ok) throw new Error("catalog load failed");
      const cat = await res.json();
      setProducts(cat.products ?? []);
      setCatalogError(false);
      return true;
    } catch {
      setCatalogError(true);
      return false;
    }
  }, [authHeaders]);

  const loadStreamsSection = useCallback(async (): Promise<boolean> => {
    try {
      const headers = await authHeaders();
      const res = await fetch("/api/live-shopping/streams", { headers });
      if (!res.ok) throw new Error("streams load failed");
      const s = await res.json();
      setStreams(s.streams ?? []);
      const live = (s.streams ?? []).find((x: Stream) => x.status === "live") ?? null;
      setActiveStream(live);
      setStreamsError(false);
      return true;
    } catch {
      setStreamsError(true);
      return false;
    }
  }, [authHeaders]);

  const loadDashboardSection = useCallback(async (): Promise<boolean> => {
    try {
      const headers = await authHeaders();
      const res = await fetch("/api/live-shopping/dashboard", { headers });
      if (!res.ok) throw new Error("dashboard load failed");
      const d = await res.json();
      setDashboard(d);
      setDashboardError(false);
      return true;
    } catch {
      setDashboardError(true);
      return false;
    }
  }, [authHeaders]);

  const loadAll = useCallback(async () => {
    if (!user) {
      setLoading(false);
      return;
    }
    setLoading(true);
    setError(null);
    const [catOk, streamOk, dashOk] = await Promise.all([
      loadCatalogSection(),
      loadStreamsSection(),
      loadDashboardSection(),
    ]);
    if (!catOk && !streamOk && !dashOk) setError(t("liveShopping.errLoad"));
    setLoading(false);
  }, [user, loadCatalogSection, loadStreamsSection, loadDashboardSection]);

  useEffect(() => {
    loadAll();
  }, [loadAll]);

  /* poll the alert feed for the active stream so the overlay pops in real time */
  useEffect(() => {
    if (pollRef.current) window.clearInterval(pollRef.current);
    if (!activeStream || !user) return;
    const poll = async () => {
      try {
        const headers = await authHeaders();
        const res = await fetch(`/api/live-shopping/streams/${activeStream.id}/alerts`, { headers });
        if (!res.ok) return;
        const data = await res.json();
        setAlerts(data.alerts ?? []);
      } catch {
        /* overlay polling is best-effort */
      }
    };
    poll();
    pollRef.current = window.setInterval(poll, 4000);
    return () => {
      if (pollRef.current) window.clearInterval(pollRef.current);
    };
  }, [activeStream, user, authHeaders, overlayKey]);

  const resetForm = () => {
    setEditing(null);
    setName("");
    setPrice("");
    setImageUrl("");
    setExternalUrl("");
    setDescription("");
    setFormOpen(false);
  };

  const openEdit = (p: Product) => {
    setEditing(p);
    setName(p.name);
    setPrice((p.price_cents / 100).toFixed(2));
    setImageUrl(p.image_url ?? "");
    setExternalUrl(p.external_url ?? "");
    setDescription(p.description ?? "");
    setFormOpen(true);
  };

  const saveProduct = async () => {
    const priceCents = Math.round(Number.parseFloat(price || "0") * 100);
    if (!name.trim() || !Number.isFinite(priceCents) || priceCents < 0) {
      setError(t("liveShopping.errNamePrice"));
      return;
    }
    setSaving(true);
    setError(null);
    try {
      const headers = await authHeaders();
      const body = {
        name: name.trim(),
        price_cents: priceCents,
        image_url: imageUrl.trim() || undefined,
        external_url: externalUrl.trim() || undefined,
        description: description.trim() || undefined,
      };
      const res = editing
        ? await fetch(`/api/live-shopping/products/${editing.id}`, { method: "PATCH", headers, body: JSON.stringify(body) })
        : await fetch("/api/live-shopping/products", { method: "POST", headers, body: JSON.stringify(body) });
      if (!res.ok) {
        const data = await res.json().catch(() => ({}));
        throw new Error(apiErrorMessage(data, t("liveShopping.errSaveProduct")));
      }
      resetForm();
      await loadAll();
    } catch (e) {
      setError(plainErrorText(e, t("liveShopping.errSaveProduct")));
    } finally {
      setSaving(false);
    }
  };

  const deleteProduct = async (id: string) => {
    if (!window.confirm(t("liveShopping.confirmDeleteProduct"))) return;
    try {
      const headers = await authHeaders();
      const res = await fetch(`/api/live-shopping/products/${id}`, { method: "DELETE", headers });
      if (!res.ok) throw new Error(t("liveShopping.errDeleteProduct"));
      await loadAll();
    } catch (e) {
      setError(plainErrorText(e, t("liveShopping.errDeleteProduct")));
    }
  };

  const generateAiDescription = async () => {
    if (!name.trim()) {
      setError(t("liveShopping.errNameFirst"));
      return;
    }
    setAiDesc(true);
    setError(null);
    try {
      const headers = await authHeaders();
      const res = await confirmedFetch("/api/live-shopping/ai-description", {
        method: "POST",
        headers,
        body: JSON.stringify({ name: name.trim(), selling_points: description.trim() || undefined }),
      });
      if (!res) return; // user cancelled the credit confirmation (finally resets state)
      if (res.status === 402) {
        setOutOfCredits(true);
        return;
      }
      if (!res.ok) {
        const data = await res.json().catch(() => ({}));
        throw new Error(apiErrorMessage(data, t("liveShopping.errAiDescription")));
      }
      const data = await res.json();
      setDescription(data.description ?? "");
      refreshProfile?.();
    } catch (e) {
      setError(plainErrorText(e, t("liveShopping.errAiDescription")));
    } finally {
      setAiDesc(false);
    }
  };

  const startStream = async () => {
    if (!streamTitle.trim()) {
      setError(t("liveShopping.errStreamTitle"));
      return;
    }
    try {
      const headers = await authHeaders();
      const res = await fetch("/api/live-shopping/streams", {
        method: "POST",
        headers,
        body: JSON.stringify({ title: streamTitle.trim() }),
      });
      if (!res.ok) throw new Error(t("liveShopping.errStartStream"));
      const data = await res.json();
      setActiveStream(data.stream);
      setStreamTitle("");
      setOverlayKey((k) => k + 1);
      await loadAll();
    } catch (e) {
      setError(plainErrorText(e, t("liveShopping.errStartStream")));
    }
  };

  const endStream = async () => {
    if (!activeStream) return;
    try {
      const headers = await authHeaders();
      await fetch(`/api/live-shopping/streams/${activeStream.id}`, {
        method: "PATCH",
        headers,
        body: JSON.stringify({ status: "ended", pinned_product_id: null }),
      });
      setActiveStream(null);
      setAlerts([]);
      await loadAll();
    } catch (e) {
      setError(plainErrorText(e, t("liveShopping.errEndStream")));
    }
  };

  const pinProduct = async (productId: string | null) => {
    if (!activeStream) return;
    try {
      const headers = await authHeaders();
      const res = await fetch(`/api/live-shopping/streams/${activeStream.id}`, {
        method: "PATCH",
        headers,
        body: JSON.stringify({ pinned_product_id: productId }),
      });
      if (!res.ok) throw new Error(t("liveShopping.errPin"));
      const data = await res.json();
      setActiveStream(data.stream);
    } catch (e) {
      setError(plainErrorText(e, t("liveShopping.errPin")));
    }
  };

  const fireTestAlert = async (product: Product) => {
    if (!activeStream) return;
    try {
      const headers = await authHeaders();
      const res = await fetch(`/api/live-shopping/streams/${activeStream.id}/alerts`, {
        method: "POST",
        headers,
        body: JSON.stringify({
          product_id: product.id,
          buyer_name: testBuyer.trim() || t("liveShopping.defaultBuyer"),
          quantity: 1,
        }),
      });
      if (!res.ok) throw new Error(t("liveShopping.errFireAlert"));
      /* also record a test sale so the dashboard reflects it */
      await fetch("/api/live-shopping/sales", {
        method: "POST",
        headers,
        body: JSON.stringify({ product_id: product.id, stream_id: activeStream.id, quantity: 1 }),
      });
      setOverlayKey((k) => k + 1);
    } catch (e) {
      setError(plainErrorText(e, t("liveShopping.errFireAlert")));
    }
  };

  const pinned = products.find((p) => p.id === activeStream?.pinned_product_id) ?? null;

  /* Native checkout (default buy path): start the on-platform checkout.
     Embedded first (owner law 2026-10-26: never leave the site): when
     this device can mount the payment form, the server answers a
     clientSecret and the form renders right here; the hosted page is
     only the fallback. Either way the sale only exists once the
     payment verifies on return (see the session_id effect below). */
  const [buying, setBuying] = useState(false);
  const [buyMsg, setBuyMsg] = useState<string | null>(null);
  const [buySecret, setBuySecret] = useState<string | null>(null);
  const buyPinned = async () => {
    if (!pinned) return;
    setBuying(true);
    setBuyMsg(null);
    setBuySecret(null);
    try {
      const headers = await authHeaders();
      const res = await fetch("/api/live-shopping/checkout", {
        method: "POST",
        headers,
        body: JSON.stringify({
          product_id: pinned.id,
          stream_id: activeStream?.id,
          quantity: 1,
          uiMode: hasStripePublishableKey() ? "embedded" : undefined,
        }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(apiErrorMessage(data, "Checkout failed."));
      if (typeof data.clientSecret === "string" && data.clientSecret) {
        setBuySecret(data.clientSecret);
        setBuyMsg("Finish paying right here — your purchase confirms the moment the payment lands.");
        setBuying(false);
        return;
      }
      if (!data.url) throw new Error(apiErrorMessage(data, "Checkout failed."));
      window.location.href = data.url as string;
    } catch (e) {
      setBuyMsg(plainErrorText(e, "Checkout failed."));
      setBuying(false);
    }
  };

  /* Returning from checkout: verify server-side before calling it a sale. */
  useEffect(() => {
    const sid = new URLSearchParams(window.location.search).get("session_id");
    if (!sid || !user) return;
    window.history.replaceState(null, "", "/live-shopping");
    (async () => {
      try {
        const headers = await authHeaders();
        const res = await fetch("/api/live-shopping/verify", {
          method: "POST",
          headers,
          body: JSON.stringify({ sessionId: sid }),
        });
        const data = await res.json().catch(() => ({}));
        setBuyMsg(
          res.ok && data.success
            ? "Payment confirmed — your purchase is complete."
            : apiErrorMessage(data, "We couldn't confirm that payment. If you were charged, contact support."),
        );
        if (res.ok) await loadAll();
      } catch {
        setBuyMsg("We couldn't confirm that payment. If you were charged, contact support.");
      }
    })();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [user]);

  /* One source's failure card, rendered inside that source's tab. */
  const sectionErrorCard = (retry: () => void) => (
    <div className="mx-auto mt-6 flex max-w-2xl items-start gap-2 rounded-xl border border-red-400/30 bg-red-400/[0.06] px-4 py-3">
      <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-red-300" aria-hidden="true" />
      <p className="text-xs text-red-100/80">{t("liveShopping.errLoad")}</p>
      <button onClick={retry} className="ml-auto shrink-0 text-xs font-bold text-red-100 hover:text-white">
        Try again
      </button>
    </div>
  );

  return (
    <div className="min-h-screen bg-black text-white">
      <main className="mx-auto max-w-6xl px-5 md:px-8 pb-24">
        {/* hero */}
        <SectionBoundary name="live-shopping-hero">
        <section className="pt-14 pb-8 text-center">
          <div className="inline-flex items-center gap-2 rounded-full border border-primary/40 bg-primary/10 px-4 py-1.5 text-xs font-semibold uppercase tracking-widest text-primary">
            <ShoppingBag className="h-3.5 w-3.5" aria-hidden="true" />
            {t("liveShopping.badge")}
          </div>
          <h1 className="mt-5 text-4xl md:text-6xl font-black tracking-tight">
            {t("liveShopping.heroTitleStart")}<span className="bg-gradient-to-b from-[#f5d76e] to-[#b8860b] bg-clip-text text-transparent">{t("liveShopping.heroTitleLive")}</span>{t("liveShopping.heroTitleEnd")}
          </h1>
          <p className="mx-auto mt-4 max-w-2xl text-white/60 text-sm md:text-base leading-relaxed">
            {t("liveShopping.heroSubtitle")}
          </p>
          {showTestModeNote && (
          <div className="mx-auto mt-4 flex max-w-2xl items-start gap-2 rounded-xl border border-amber-400/30 bg-amber-400/[0.06] px-4 py-3 text-left">
            <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-amber-300" aria-hidden="true" />
            <p className="text-xs leading-relaxed text-amber-100/80">
              {t("liveShopping.checkoutWarningStart")}<strong>{t("liveShopping.comingSoon")}</strong>{t("liveShopping.checkoutWarningMid")}<strong>{t("liveShopping.testSales")}</strong>{t("liveShopping.checkoutWarningEnd")}
            </p>
          </div>
          )}
        </section>
        </SectionBoundary>

        {!user ? (
          <div className={`mx-auto max-w-md rounded-2xl border p-8 text-center ${isLight ? "border-[#C9A84C]/40 bg-gradient-to-b from-[#FCF7EA] to-[#F4E7C3]" : "border-primary/25 bg-gradient-to-b from-[#14100a] to-[#0d0a04]"}`}>
            <Zap className="mx-auto h-8 w-8 text-primary" aria-hidden="true" />
            <h2 className="mt-3 text-xl font-bold">{t("liveShopping.signInTitle")}</h2>
            <p className="mt-2 text-sm text-white/55">{t("liveShopping.signInSubtitle")}</p>
            <Link href="/login" className={`${goldBtn} mt-5 w-full`}>{t("liveShopping.signInButton")}</Link>
          </div>
        ) : (
          <>
            {/* tabs */}
            <div className="flex justify-center gap-2 flex-wrap">
              {(
                [
                  { key: "products", label: t("liveShopping.tabProducts"), icon: ShoppingBag },
                  { key: "overlay", label: t("liveShopping.tabOverlay"), icon: Radio },
                  { key: "dashboard", label: t("liveShopping.tabDashboard"), icon: TrendingUp },
                ] as Array<{ key: Tab; label: string; icon: typeof ShoppingBag }>
              ).map((tb) => (
                <button
                  key={tb.key}
                  onClick={() => setTab(tb.key)}
                  className={`inline-flex items-center gap-2 rounded-xl px-4 py-2.5 text-sm font-semibold transition ${
                    tab === tb.key
                      ? "bg-primary/20 text-primary border border-primary/50"
                      : "text-white/55 border border-white/10 hover:text-white"
                  }`}
                >
                  <tb.icon className="h-4 w-4" aria-hidden="true" />
                  {tb.label}
                </button>
              ))}
            </div>

            {error && (
              <div className="mx-auto mt-6 flex max-w-2xl items-start gap-2 rounded-xl border border-red-400/30 bg-red-400/[0.06] px-4 py-3">
                <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-red-300" aria-hidden="true" />
                <p role="alert" className="text-xs text-red-100/80">{error}</p>
                <button onClick={() => setError(null)} className="ml-auto text-white/50 hover:text-white" aria-label={t("liveShopping.dismissAria")}>
                  <X className="h-4 w-4" />
                </button>
              </div>
            )}

            {buyMsg && (
              <div className="mx-auto mt-6 flex max-w-2xl items-start gap-2 rounded-xl border border-green-400/30 bg-green-400/[0.06] px-4 py-3">
                <CheckCircle2 className="mt-0.5 h-4 w-4 shrink-0 text-green-300" aria-hidden="true" />
                <p className="text-xs text-green-100/85">{buyMsg}</p>
                <button onClick={() => setBuyMsg(null)} className="ml-auto text-white/50 hover:text-white" aria-label={t("liveShopping.dismissAria")}>
                  <X className="h-4 w-4" />
                </button>
              </div>
            )}

            {loading ? (
              <div className="flex items-center justify-center gap-3 py-16 text-white/50">
                <Loader2 className="h-6 w-6 animate-spin text-primary" aria-hidden="true" />
                {t("liveShopping.loadingShop")}
              </div>
            ) : (
              <>
                {/* ── PRODUCTS ── */}
                {tab === "products" && (
                  <SectionBoundary key="products" name="live-shopping-tab-products">
                  <section className="mt-8">
                    <div className="flex items-center justify-between">
                      <h2 className="text-xl font-bold">{t("liveShopping.catalogTitle")}</h2>
                      <button onClick={() => { resetForm(); setFormOpen(true); }} className={ghostBtn}>
                        <Plus className="h-4 w-4" aria-hidden="true" /> {t("liveShopping.addProduct")}
                      </button>
                    </div>

                    {formOpen && (
                      <SectionBoundary name="live-shopping-product-form">
                      <div className={`mt-4 rounded-2xl border p-6 ${isLight ? "border-[#C9A84C]/40 bg-gradient-to-b from-[#FCF7EA] to-[#F4E7C3]" : "border-primary/25 bg-gradient-to-b from-[#14100a] to-[#0d0a04]"}`}>
                        <h3 className="font-bold">{editing ? t("liveShopping.editProduct") : t("liveShopping.newProduct")}</h3>
                        <div className="mt-4 grid gap-4 md:grid-cols-2">
                          <input aria-label={t("liveShopping.productNamePlaceholder")} value={name} onChange={(e) => setName(e.target.value)} placeholder={t("liveShopping.productNamePlaceholder")} className={inputClass} />
                          <input aria-label={t("liveShopping.pricePlaceholder")} value={price} onChange={(e) => setPrice(e.target.value)} placeholder={t("liveShopping.pricePlaceholder")} inputMode="decimal" className={inputClass} />
                          <input aria-label={t("liveShopping.imageUrlPlaceholder")} value={imageUrl} onChange={(e) => setImageUrl(e.target.value)} placeholder={t("liveShopping.imageUrlPlaceholder")} className={inputClass} />
                          <input aria-label={t("liveShopping.checkoutLinkPlaceholder")} value={externalUrl} onChange={(e) => setExternalUrl(e.target.value)} placeholder={t("liveShopping.checkoutLinkPlaceholder")} className={inputClass} />
                        </div>
                        <div className="mt-4">
                          <div className="flex items-center justify-between">
                            <label className="text-xs font-semibold uppercase tracking-wider text-white/50">{t("liveShopping.descriptionLabel")}</label>
                            <button onClick={generateAiDescription} disabled={aiDesc} className="inline-flex items-center gap-1.5 text-xs font-semibold text-primary hover:underline disabled:opacity-50">
                              {aiDesc ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Sparkles className="h-3.5 w-3.5" />}
                              {t("liveShopping.aiWriteButton")}
                            </button>
                          </div>
                          <textarea aria-label={t("liveShopping.descriptionLabel")} value={description} onChange={(e) => setDescription(e.target.value)} placeholder={t("liveShopping.descriptionPlaceholder")} rows={3} className={`${inputClass} mt-2`} />
                        </div>
                        <div className="mt-4 flex gap-3">
                          <button onClick={saveProduct} disabled={saving} className={goldBtn}>
                            {saving ? <Loader2 className="h-4 w-4 animate-spin" /> : <CheckCircle2 className="h-4 w-4" />}
                            {editing ? t("liveShopping.saveChanges") : t("liveShopping.addProduct")}
                          </button>
                          <button onClick={resetForm} className={ghostBtn}>{t("liveShopping.cancel")}</button>
                        </div>
                      </div>
                      </SectionBoundary>
                    )}

                    {catalogError ? sectionErrorCard(() => void loadCatalogSection()) : (<>
                    <div className="mt-6 grid gap-4 md:grid-cols-2 lg:grid-cols-3">
                      {products.map((p) => (
                        <SectionBoundary key={p.id} name="live-shopping-product-card" variant="compact">
                        <div className={`rounded-2xl border p-5 ${isLight ? "border-[#C9A84C]/40 bg-gradient-to-b from-[#FCF7EA] to-[#F4E7C3]" : "border-primary/25 bg-gradient-to-b from-[#14100a] to-[#0d0a04]"}`}>
                          {p.image_url ? (
                            <img src={p.image_url} alt={p.name} className="h-32 w-full rounded-xl object-cover" loading="lazy" />
                          ) : (
                            <div className="flex h-32 w-full items-center justify-center rounded-xl bg-white/[0.04]">
                              <ShoppingBag className="h-8 w-8 text-white/50" aria-hidden="true" />
                            </div>
                          )}
                          <div className="mt-3 flex items-start justify-between gap-2">
                            <h3 className="font-bold leading-tight">{p.name}</h3>
                            <span className="shrink-0 rounded-lg bg-primary/15 px-2.5 py-1 text-sm font-bold text-primary">{p.price}</span>
                          </div>
                          {p.description && <p className="mt-2 line-clamp-2 text-xs text-white/50">{p.description}</p>}
                          <div className="mt-4 flex gap-2">
                            <button onClick={() => openEdit(p)} className={`${ghostBtn} flex-1 !px-2 !py-2 text-xs`}>
                              <Pencil className="h-3.5 w-3.5" /> {t("liveShopping.edit")}
                            </button>
                            <button onClick={() => deleteProduct(p.id)} className="inline-flex flex-1 items-center justify-center gap-1.5 rounded-xl border border-red-400/25 bg-red-400/[0.05] px-2 py-2 text-xs font-semibold text-red-200/80 transition hover:border-red-400/50">
                              <Trash2 className="h-3.5 w-3.5" /> {t("liveShopping.delete")}
                            </button>
                          </div>
                        </div>
                        </SectionBoundary>
                      ))}
                    </div>
                    {products.length === 0 && !formOpen && (
                      <p className="mt-8 text-center text-sm text-white/50">{t("liveShopping.noProducts")}</p>
                    )}
                    </>)}
                  </section>
                  </SectionBoundary>
                )}

                {/* ── OVERLAY ── */}
                {tab === "overlay" && (
                  <SectionBoundary key="overlay" name="live-shopping-tab-overlay">
                  <section className="mt-8">
                    {streamsError ? sectionErrorCard(() => void loadStreamsSection()) : !activeStream ? (
                      <div className={`mx-auto max-w-md rounded-2xl border p-8 text-center ${isLight ? "border-[#C9A84C]/40 bg-gradient-to-b from-[#FCF7EA] to-[#F4E7C3]" : "border-primary/25 bg-gradient-to-b from-[#14100a] to-[#0d0a04]"}`}>
                        <Radio className="mx-auto h-8 w-8 text-primary" aria-hidden="true" />
                        <h2 className="mt-3 text-xl font-bold">{t("liveShopping.startStreamTitle")}</h2>
                        <p className="mt-2 text-sm text-white/55">{t("liveShopping.startStreamSubtitle")}</p>
                        <input aria-label={t("liveShopping.streamTitlePlaceholder")} value={streamTitle} onChange={(e) => setStreamTitle(e.target.value)} placeholder={t("liveShopping.streamTitlePlaceholder")} className={`${inputClass} mt-5`} />
                        <button onClick={startStream} className={`${goldBtn} mt-4 w-full`}>
                          <Play className="h-4 w-4" /> {t("liveShopping.goLive")}
                        </button>
                      </div>
                    ) : (
                      <div className="grid gap-6 lg:grid-cols-2">
                        {/* overlay preview */}
                        <SectionBoundary name="live-shopping-overlay-preview">
                        <div>
                          <div className="flex items-center justify-between">
                            <h2 className="text-xl font-bold">{t("liveShopping.overlayPreview")}</h2>
                            <button onClick={endStream} className="inline-flex items-center gap-1.5 rounded-xl border border-red-400/25 bg-red-400/[0.05] px-3 py-2 text-xs font-semibold text-red-200/80 hover:border-red-400/50">
                              <Square className="h-3.5 w-3.5" /> {t("liveShopping.endStream")}
                            </button>
                          </div>
                          <div className={`relative mt-4 aspect-video overflow-hidden rounded-2xl border ${isLight ? "border-[#C9A84C]/40 bg-gradient-to-b from-[#FCF7EA] to-[#F4E7C3]" : "border-primary/25 bg-gradient-to-b from-[#14100a] to-[#0d0a04]"}`}>
                            <div className="absolute left-3 top-3 flex items-center gap-1.5 rounded-full bg-red-600 px-3 py-1 text-xs font-bold">
                              <span className="h-2 w-2 animate-pulse rounded-full bg-white" /> {t("liveShopping.liveBadge")}
                            </div>
                            <div className="absolute left-1/2 top-1/2 -translate-x-1/2 -translate-y-1/2 text-center text-white/50">
                              <Radio className="mx-auto h-10 w-10" aria-hidden="true" />
                              <p className="mt-2 text-xs">{t("liveShopping.streamScenePlaceholder")}</p>
                            </div>
                            {/* pinned product card */}
                            {pinned && (
                              <div className="absolute bottom-3 left-3 right-3 flex items-center gap-3 rounded-xl border border-primary/50 bg-black/85 p-3 backdrop-blur">
                                {pinned.image_url && <img src={pinned.image_url} alt="" className="h-12 w-12 rounded-lg object-cover" />}
                                <div className="min-w-0 flex-1">
                                  <p className="truncate text-xs font-bold">{pinned.name}</p>
                                  <p className="text-sm font-black text-primary">{pinned.price}</p>
                                </div>
                                <div className="flex flex-col items-end gap-1">
                                  <button onClick={buyPinned} disabled={buying} className={`${goldBtn} !px-4 !py-2 text-xs`}>
                                    {buying ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : null}
                                    Buy {pinned.price}
                                  </button>
                                  {pinned.external_url && (
                                    <a href={pinned.external_url} target="_blank" rel="noreferrer" className="inline-flex items-center gap-1 text-[10px] text-white/50 hover:text-white/80">
                                      Creator's own shop <ExternalLink className="h-3 w-3" />
                                    </a>
                                  )}
                                </div>
                              </div>
                            )}
                            {/* purchase alerts */}
                            <div className="absolute right-3 top-12 flex w-56 flex-col gap-2">
                              {alerts.slice(0, 3).map((a) => (
                                <div key={a.id} className="animate-[pop_0.4s_ease-out] rounded-xl border border-primary/60 bg-black/90 p-3 shadow-[0_0_20px_rgba(212,175,55,0.4)]">
                                  <div className="flex items-center gap-1.5 text-primary">
                                    <Bell className="h-3.5 w-3.5" aria-hidden="true" />
                                    <span className="text-[10px] font-bold uppercase tracking-wider">{t("liveShopping.purchaseBadge")}</span>
                                  </div>
                                  <p className="mt-1 text-xs font-semibold">{buildAlertText(a.buyer_name, a.quantity, a.total_cents)}</p>
                                </div>
                              ))}
                            </div>
                          </div>
                          <p className="mt-3 text-xs text-white/50">
                            {t("liveShopping.obsHint")}
                          </p>
                          {buySecret && (
                            <div className="mt-3 space-y-2" data-testid="live-shopping-embedded-checkout">
                              <EmbeddedSessionCheckout clientSecret={buySecret} />
                              <button onClick={() => setBuySecret(null)} className="text-xs text-white/50 hover:text-white">
                                Close — nothing is charged until you finish paying
                              </button>
                            </div>
                          )}
                        </div>
                        </SectionBoundary>

                        {/* controls */}
                        <SectionBoundary name="live-shopping-overlay-controls">
                        <div>
                          <h2 className="text-xl font-bold">{t("liveShopping.streamControls")}</h2>
                          <p className="mt-1 text-xs text-white/50">{t("liveShopping.streamIsLive", { title: activeStream.title })}</p>

                          <h3 className="mt-5 text-sm font-bold text-white/70">{t("liveShopping.pinProductTitle")}</h3>
                          <div className="mt-2 grid gap-2">
                            {products.filter((p) => p.is_active).map((p) => (
                              <button
                                key={p.id}
                                onClick={() => pinProduct(activeStream.pinned_product_id === p.id ? null : p.id)}
                                className={`flex items-center justify-between rounded-xl border px-4 py-2.5 text-sm transition ${
                                  activeStream.pinned_product_id === p.id
                                    ? (isLight ? "border-[#C9A84C] bg-[#F7ECD2] shadow-[0_0_0_1px_#C9A84C,0_10px_28px_rgba(201,168,76,0.22)]" : "border-primary bg-primary/[0.16] shadow-[0_0_0_1px_rgba(212,175,55,0.55)]")
                                    : "border-primary/25 bg-gradient-to-b from-[#14100a] to-[#0d0a04] hover:border-primary/40"
                                }`}
                              >
                                <span className="flex items-center gap-2">
                                  {activeStream.pinned_product_id === p.id ? <PinOff className="h-4 w-4 text-primary" /> : <Pin className="h-4 w-4 text-white/50" />}
                                  <span className="font-semibold">{p.name}</span>
                                </span>
                                <span className="text-primary font-bold">{p.price}</span>
                              </button>
                            ))}
                            {products.length === 0 && <p className="text-xs text-white/50">{t("liveShopping.addProductsFirst")}</p>}
                          </div>

                          <h3 className="mt-5 text-sm font-bold text-white/70">{t("liveShopping.fireTestAlertTitle")}</h3>
                          {showTestModeNote && <p className="text-[11px] text-white/50">{t("liveShopping.testAlertsNote")}</p>}
                          <div className="mt-2 flex gap-2">
                            <input aria-label={t("liveShopping.buyerNamePlaceholder")} value={testBuyer} onChange={(e) => setTestBuyer(e.target.value)} placeholder={t("liveShopping.buyerNamePlaceholder")} className={`${inputClass} !py-2.5`} />
                          </div>
                          <div className="mt-2 grid gap-2">
                            {products.filter((p) => p.is_active).map((p) => (
                              <button key={p.id} onClick={() => fireTestAlert(p)} className={`${ghostBtn} justify-between !py-2.5`}>
                                <span className="flex items-center gap-2"><Bell className="h-4 w-4 text-primary" /> {p.name}</span>
                                <span className="text-xs text-white/50">{t("liveShopping.testAlertBadge")}</span>
                              </button>
                            ))}
                          </div>
                        </div>
                        </SectionBoundary>
                      </div>
                    )}
                  </section>
                  </SectionBoundary>
                )}

                {/* ── DASHBOARD ── */}
                {tab === "dashboard" && !dashboard && dashboardError && sectionErrorCard(() => void loadDashboardSection())}
                {tab === "dashboard" && dashboard && (
                  <SectionBoundary key="dashboard" name="live-shopping-tab-dashboard">
                  <section className="mt-8">
                    <div className="flex items-center gap-2">
                      <h2 className="text-xl font-bold">{t("liveShopping.dashboardTitle")}</h2>
                      {dashboard.test_data && (
                        <span className="rounded-full border border-amber-400/40 bg-amber-400/10 px-2.5 py-0.5 text-[10px] font-bold uppercase tracking-wider text-amber-200">{t("liveShopping.testDataBadge")}</span>
                      )}
                    </div>
                    <div className="mt-4 grid gap-4 sm:grid-cols-3">
                      <div className={`rounded-2xl border p-5 ${isLight ? "border-[#C9A84C]/40 bg-gradient-to-b from-[#FCF7EA] to-[#F4E7C3]" : "border-primary/25 bg-gradient-to-b from-[#14100a] to-[#0d0a04]"}`}>
                        <div className="flex items-center gap-2 text-white/50"><DollarSign className="h-4 w-4" /><span className="text-xs font-semibold uppercase tracking-wider">{t("liveShopping.revenueLabel")}</span></div>
                        <p className="mt-2 text-3xl font-black text-primary">{dashboard.totals.revenue}</p>
                        <p className="mt-1 text-xs text-white/50">
                          {dashboard.totals.paid_sales} paid · {t("liveShopping.testSalesCount", { count: dashboard.totals.test_sales })}
                        </p>
                      </div>
                      <div className={`rounded-2xl border p-5 ${isLight ? "border-[#C9A84C]/40 bg-gradient-to-b from-[#FCF7EA] to-[#F4E7C3]" : "border-primary/25 bg-gradient-to-b from-[#14100a] to-[#0d0a04]"}`}>
                        <div className="flex items-center gap-2 text-white/50"><Zap className="h-4 w-4" /><span className="text-xs font-semibold uppercase tracking-wider">{t("liveShopping.platformFeesLabel")}</span></div>
                        <p className="mt-2 text-3xl font-black">{dashboard.totals.platform_fees}</p>
                        <p className="mt-1 text-xs text-white/50">{t("liveShopping.yourPayout", { amount: dashboard.totals.creator_payout })}</p>
                      </div>
                      <div className={`rounded-2xl border p-5 ${isLight ? "border-[#C9A84C]/40 bg-gradient-to-b from-[#FCF7EA] to-[#F4E7C3]" : "border-primary/25 bg-gradient-to-b from-[#14100a] to-[#0d0a04]"}`}>
                        <div className="flex items-center gap-2 text-white/50"><Users className="h-4 w-4" /><span className="text-xs font-semibold uppercase tracking-wider">{t("liveShopping.streamsLabel")}</span></div>
                        <p className="mt-2 text-3xl font-black">{dashboard.per_stream.length}</p>
                        <p className="mt-1 text-xs text-white/50">{t("liveShopping.sellingSessions")}</p>
                      </div>
                    </div>
                    <h3 className="mt-8 text-sm font-bold text-white/70">{t("liveShopping.revenuePerStream")}</h3>
                    <div className={`mt-3 overflow-hidden rounded-2xl border ${isLight ? "border-[#C9A84C]/40 bg-gradient-to-b from-[#FCF7EA] to-[#F4E7C3]" : "border-primary/25 bg-gradient-to-b from-[#14100a] to-[#0d0a04]"}`}>
                      {dashboard.per_stream.length === 0 ? (
                        <p className="p-6 text-center text-sm text-white/50">{t("liveShopping.noStreams")}</p>
                      ) : (
                        /* Stack-28 #55: horizontal scroll escape at 390px (store-dashboard pattern) */
                        <div className="overflow-x-auto">
                        <table className="w-full min-w-[480px] text-sm">
                          <thead>
                            <tr className="border-b border-white/10 bg-white/[0.02] text-left text-xs uppercase tracking-wider text-white/50">
                              <th className="px-5 py-3">{t("liveShopping.thStream")}</th>
                              <th className="px-5 py-3">{t("liveShopping.thSales")}</th>
                              <th className="px-5 py-3">{t("liveShopping.thRevenue")}</th>
                              <th className="px-5 py-3">{t("liveShopping.thFees")}</th>
                            </tr>
                          </thead>
                          <tbody>
                            {dashboard.per_stream.map((r) => (
                              <tr key={r.stream_id} className="border-b border-white/5 last:border-0">
                                <td className="px-5 py-3 font-semibold">{r.title}</td>
                                <td className="px-5 py-3 text-white/60">{r.sales}</td>
                                <td className="px-5 py-3 font-bold text-primary">{r.revenue}</td>
                                <td className="px-5 py-3 text-white/60">{r.fees}</td>
                              </tr>
                            ))}
                          </tbody>
                        </table>
                        </div>
                      )}
                    </div>
                  </section>
                  </SectionBoundary>
                )}
              </>
            )}
          </>
        )}

        {/* cross-link */}
        <p className="mt-12 text-center text-sm text-white/50">
          {t("liveShopping.crossLinkStart")}{" "}
          <Link href="/stream-pack" className="font-semibold text-primary hover:underline">{t("liveShopping.crossLinkText")}</Link>{t("liveShopping.crossLinkEnd")}
        </p>
      </main>

      {outOfCredits && (
        <div ref={outOfCreditsDialogRef} role="dialog" aria-modal="true" aria-label={t("outOfCredits.title")} tabIndex={-1} className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 p-4" onClick={() => setOutOfCredits(false)}>
          <div onClick={(e) => e.stopPropagation()}>
            <OutOfCredits />
          </div>
        </div>
      )}
    </div>
  );
}
