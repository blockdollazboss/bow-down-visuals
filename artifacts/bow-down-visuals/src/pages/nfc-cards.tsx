import { apiErrorMessage, plainErrorText } from "../lib/api-error";
import { useIsLightTheme } from "@/hooks/use-is-light-theme";
import { useEffect, useRef, useState } from "react";
import { Link } from "wouter";
import {
  Nfc, QrCode, Zap, Pencil, Truck, CheckCircle2, Loader2,
  ChevronRight, ChevronLeft, Plus, Trash2, Download, BarChart3,
  ShieldCheck, Sparkles, CreditCard, AlertTriangle, RotateCcw,
} from "lucide-react";
import { useAuth } from "@/contexts/AuthContext";
import { useConfirmedApi } from "@/hooks/use-confirmed-api";
import {
  NFC_CARD_STYLES, nfcStyleByKey, formatMoney,
  type NfcLink, type NfcProfile,
} from "@/lib/nfc-cards";
import { useTranslation } from "react-i18next";
import { useModalA11y } from "@/hooks/use-modal-a11y";
import { useActiveArtist } from "@/contexts/ActiveArtistContext";
import { useHubProject } from "@/lib/hub-project";
import { usePageTitle } from "@/hooks/use-page-title";

/* ─── NFC Smart Business Cards ──────────────────────────────────────────
   Product page + order wizard + buyer card management.

   v1 HONESTY CONTRACT: orders are captured as reservations with status
   "received" — payment is collected when production is confirmed with the
   chosen supplier. No shipped/delivered fiction anywhere. */

type Step = "style" | "details" | "shipping" | "review";

interface MyOrder {
  id: string;
  card_style: string;
  quantity: number;
  status: string;
  total_cents: number;
  created_at: string;
  nfc_profiles: { slug: string } | null;
}

const FAQS = [
  { qk: "nfcCards.faq1q", ak: "nfcCards.faq1a" },
  { qk: "nfcCards.faq2q", ak: "nfcCards.faq2a" },
  { qk: "nfcCards.faq3q", ak: "nfcCards.faq3a" },
  { qk: "nfcCards.faq4q", ak: "nfcCards.faq4a" },
  { qk: "nfcCards.faq5q", ak: "nfcCards.faq5a" },
];

const HOW_IT_WORKS = [
  { icon: "pencil", tk: "nfcCards.how1t", dk: "nfcCards.how1d" },
  { icon: "zap", tk: "nfcCards.how2t", dk: "nfcCards.how2d" },
  { icon: "truck", tk: "nfcCards.how3t", dk: "nfcCards.how3d" },
] as const;

const HOW_ICONS = { pencil: Pencil, zap: Zap, truck: Truck } as const;

export default function NfcCards() {
  const isLight = useIsLightTheme();
  usePageTitle("NFC Cards", "NFC smart business cards for creators: one tap shares your profile, music, videos and links — premium cards carrying your brand.");
  const { t } = useTranslation();
  const { user } = useAuth();
  const { confirmedFetch } = useConfirmedApi();
  const { activeArtist } = useActiveArtist();
  const { project } = useHubProject();

  /* order wizard state */
  const [step, setStep] = useState<Step>("style");
  const [styleKey, setStyleKey] = useState(NFC_CARD_STYLES[0].key);
  const [quantity, setQuantity] = useState(1);
  const [displayName, setDisplayName] = useState("");
  const [title, setTitle] = useState("");
  const [bio, setBio] = useState("");
  const [links, setLinks] = useState<NfcLink[]>([{ label: "", url: "" }]);
  const [fullName, setFullName] = useState("");
  const [email, setEmail] = useState("");
  const [phone, setPhone] = useState("");
  const [street, setStreet] = useState("");
  const [city, setCity] = useState("");
  const [state_, setState_] = useState("");
  const [zip, setZip] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const [orderResult, setOrderResult] = useState<{ slug: string; url: string; deduped?: boolean } | null>(null);
  const [formError, setFormError] = useState("");

  /* The vault knows the artist — prefill identity fields so they're never retyped. */
  useEffect(() => {
    if (!activeArtist) return;
    if (!displayName && activeArtist.artist_name) setDisplayName(activeArtist.artist_name);
    if (!fullName && activeArtist.artist_name) setFullName(activeArtist.artist_name);
    if (!bio && activeArtist.description) setBio(activeArtist.description);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [activeArtist?.artist_name]);
  /* One idempotency key per wizard session — a failed-then-retried submit
     must reuse the same key so the server dedupes instead of double-booking.
     Regenerated after each successful order for the next one. */
  const genOrderKey = () =>
    typeof crypto !== "undefined" && "randomUUID" in crypto
      ? crypto.randomUUID()
      : `${Date.now()}-${Math.random().toString(36).slice(2)}`;
  const [orderKey, setOrderKey] = useState<string>(genOrderKey);

  /* my cards */
  const [profiles, setProfiles] = useState<NfcProfile[]>([]);
  const [orders, setOrders] = useState<MyOrder[]>([]);
  const [loadingMine, setLoadingMine] = useState(false);
  /* "My cards" load failures are NOT "no cards yet" — they get their
     own error states with retries, one per list (dashboard pattern):
     profiles and orders settle independently, so one failing list
     shows its own error while the other renders. loadError remains
     only for both lists failing before either ever loaded. The
     per-list loaded refs guard the gates: once a list has loaded
     successfully, a later failed reload (e.g. the refresh after
     placing an order) must NOT blank what is already on screen. */
  const [loadError, setLoadError] = useState(false);
  const [profilesError, setProfilesError] = useState(false);
  const [ordersError, setOrdersError] = useState(false);
  const profilesLoadedRef = useRef(false);
  const ordersLoadedRef = useRef(false);
  const [editing, setEditing] = useState<NfcProfile | null>(null);
  const editRef = useModalA11y<HTMLDivElement>(!!editing, () => setEditing(null));
  const [savingEdit, setSavingEdit] = useState(false);

  const style = nfcStyleByKey(styleKey)!;
  const total = style.priceCents * quantity;

  const loadProfilesList = async (): Promise<boolean> => {
    try {
      const pRes = await confirmedFetch("/api/nfc-cards/my-profiles", { skipConfirm: true });
      /* A fetch failing — rejected, non-OK, or an ok:false body — is
         a load failure, not an empty list. */
      if (!pRes) throw new Error("load failed");
      const pj = await pRes.json();
      if (!pRes.ok || !pj.ok) throw new Error("load failed");
      setProfiles(pj.profiles ?? []);
      profilesLoadedRef.current = true;
      setProfilesError(false);
      return true;
    } catch {
      if (!profilesLoadedRef.current) setProfilesError(true);
      return false;
    }
  };

  const loadOrdersList = async (): Promise<boolean> => {
    try {
      const oRes = await confirmedFetch("/api/nfc-cards/orders", { skipConfirm: true });
      if (!oRes) throw new Error("load failed");
      const oj = await oRes.json();
      if (!oRes.ok || !oj.ok) throw new Error("load failed");
      setOrders(oj.orders ?? []);
      ordersLoadedRef.current = true;
      setOrdersError(false);
      return true;
    } catch {
      if (!ordersLoadedRef.current) setOrdersError(true);
      return false;
    }
  };

  const loadMine = async () => {
    if (!user) return;
    setLoadingMine(true);
    setLoadError(false);
    const [pOk, oOk] = await Promise.all([loadProfilesList(), loadOrdersList()]);
    if (!pOk && !oOk && !profilesLoadedRef.current && !ordersLoadedRef.current) setLoadError(true);
    setLoadingMine(false);
  };

  useEffect(() => { loadMine(); /* eslint-disable-next-line react-hooks/exhaustive-deps */ }, [user]);

  const validLinks = links.filter((l) => l.label.trim() && l.url.trim());

  const canNext = (): boolean => {
    if (step === "style") return true;
    if (step === "details") return displayName.trim().length > 0;
    if (step === "shipping")
      return fullName.trim().length > 0 && /.+@.+\..+/.test(email) && street.trim().length > 0 &&
        city.trim().length > 0 && state_.trim().length > 0 && zip.trim().length > 0;
    return true;
  };

  const submitOrder = async () => {
    if (!user) return;
    setSubmitting(true);
    setFormError("");
    try {
      const res = await confirmedFetch("/api/nfc-cards/order", {
        method: "POST",
        skipConfirm: true,
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          cardStyle: styleKey,
          quantity,
          displayName: displayName.trim(),
          title: title.trim(),
          bio: bio.trim(),
          links: validLinks,
          fullName: fullName.trim(),
          email: email.trim(),
          phone: phone.trim(),
          shippingAddress: { street, city, state: state_, zip, country: "USA" },
          idempotencyKey: orderKey,
        }),
      });
      const json = await res!.json();
      if (!json.ok) throw new Error(apiErrorMessage(json, t("nfcCards.orderFailed")));
      if (json.profile) {
        setOrderResult({ slug: json.profile.slug, url: json.profile.url });
      } else {
        // Deduplicated retry: the order already exists, so no duplicate was
        // created — confirm without a card link (server omits profile here).
        setOrderResult({ slug: "", url: "", deduped: true });
      }
      setOrderKey(genOrderKey());
      loadMine();
    } catch (e) {
      setFormError(plainErrorText(e, "Order failed — try again."));
    } finally {
      setSubmitting(false);
    }
  };

  const saveEdit = async () => {
    if (!editing) return;
    setSavingEdit(true);
    try {
      const res = await confirmedFetch(`/api/nfc-cards/profile/${editing.slug}`, {
        method: "PUT",
        skipConfirm: true,
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          displayName: editing.display_name,
          title: editing.title ?? "",
          bio: editing.bio ?? "",
          links: editing.links,
        }),
      });
      const json = await res!.json();
      if (!json.ok) throw new Error(apiErrorMessage(json, t("nfcCards.saveFailed")));
      setProfiles((ps) => ps.map((p) => (p.slug === editing.slug ? { ...p, ...json.profile } : p)));
      setEditing(null);
    } finally {
      setSavingEdit(false);
    }
  };

  const inputCls =
    "w-full rounded-xl bg-zinc-900 border border-zinc-800 px-4 py-3 text-white placeholder-zinc-600 focus:border-amber-500/60 focus:outline-none";

  return (
    <div className={`min-h-screen ${isLight ? "text-[#2A1E07]" : "bg-black text-white"}`}>
      {/* ── Hero ── */}
      <div className="relative overflow-hidden">
        <div
          className="pointer-events-none absolute inset-0"
          style={{ background: "radial-gradient(800px 400px at 50% 0%, rgba(212,175,55,0.15), transparent 70%)" }}
        />
        <div className="relative max-w-5xl mx-auto px-5 pt-16 pb-10 text-center">
          <div className={`${isLight ? "inline-flex items-center gap-2 rounded-full border border-amber-500/40 bg-amber-400/10 px-4 py-1.5 text-[#7A5A12] text-sm mb-6" : "inline-flex items-center gap-2 rounded-full border border-amber-500/40 bg-amber-400/10 px-4 py-1.5 text-amber-300 text-sm mb-6"}`}>
            <Nfc className="w-4 h-4" /> {t("nfcCards.heroBadge")}
          </div>
          <h1 className="text-4xl md:text-6xl font-bold leading-tight">
            {t("nfcCards.heroTitle")}<br />
            <span className="text-transparent bg-clip-text bg-gradient-to-r from-amber-300 to-amber-600">
              {t("nfcCards.heroTitleAccent")}
            </span>
          </h1>
          <p className={`${isLight ? "mt-5 text-[#6B5B36] text-lg max-w-2xl mx-auto" : "mt-5 text-zinc-400 text-lg max-w-2xl mx-auto"}`}>
            {t("nfcCards.heroDescription")}
          </p>

          {/* how it works */}
          <div className="mt-10 grid grid-cols-1 md:grid-cols-3 gap-4 text-left">
            {HOW_IT_WORKS.map((s, i) => {
              const Icon = HOW_ICONS[s.icon];
              return (
                <div key={i} className={`${isLight ? "rounded-2xl border p-5 border-[#C9A84C]/30 bg-[#F7ECD2]/70" : "rounded-2xl border border-zinc-800 bg-zinc-900/60 p-5"}`}>
                  <Icon className="w-6 h-6 text-amber-400 mb-3" />
                  <h3 className="font-semibold">{t(s.tk)}</h3>
                  <p className={`${isLight ? "text-sm text-[#6B5B36] mt-1" : "text-sm text-zinc-400 mt-1"}`}>{t(s.dk)}</p>
                </div>
              );
            })}
          </div>
        </div>
      </div>

      <div className="max-w-5xl mx-auto px-5 pb-20">
        {/* ── Order wizard ── */}
        <div className={`rounded-3xl border border-amber-500/25 p-6 md:p-10 ${isLight ? "bg-gradient-to-b from-[#F7ECD2] to-[#FCF7EA]" : "bg-gradient-to-b from-zinc-900 to-black"}`}>
          {orderResult ? (
            <div className="text-center py-8">
              <CheckCircle2 className="w-14 h-14 text-emerald-400 mx-auto mb-4" />
              <h2 className="text-3xl font-bold">{t("nfcCards.reservedTitle")}</h2>
              <p className={`${isLight ? "text-[#6B5B36] mt-3 max-w-lg mx-auto" : "text-zinc-400 mt-3 max-w-lg mx-auto"}`}>
                {t("nfcCards.reservedDescription")}
              </p>
              {orderResult.url ? (
                <a
                  href={orderResult.url}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="inline-flex items-center gap-2 mt-6 rounded-xl bg-amber-400 text-black font-semibold px-6 py-3 hover:bg-amber-300"
                >
                  {t("nfcCards.viewDigitalCard")} <ChevronRight className="w-4 h-4" />
                </a>
              ) : (
                <p className={`${isLight ? "text-sm text-[#8A7A56] mt-6 max-w-md mx-auto" : "text-sm text-zinc-400 mt-6 max-w-md mx-auto"}`}>
                  {t("nfcCards.alreadyReserved")}
                </p>
              )}
              <div className="mt-4">
                <button
                  onClick={() => { setOrderResult(null); setStep("style"); }}
                  className={`${isLight ? "text-[#7A5A12] hover:text-[#C9A84C] text-sm" : "text-amber-400 hover:text-amber-300 text-sm"}`}
                >
                  {t("nfcCards.orderAnother")}
                </button>
              </div>
            </div>
          ) : (
            <>
              <div className="flex items-center justify-between mb-8">
                <h2 className="text-2xl font-bold">{t("nfcCards.buildYourCard")}</h2>
                <div className="flex gap-1 text-xs">
                  {(["style", "details", "shipping", "review"] as Step[]).map((s, i) => (
                    <div key={s} className="flex items-center">
                      <div className={`w-7 h-7 rounded-full flex items-center justify-center font-semibold ${
                        step === s ? "bg-amber-400 text-black" :
                        (["style", "details", "shipping", "review"].indexOf(step) > i ? isLight ? "bg-amber-400/30 text-[#7A5A12]" : "bg-amber-400/30 text-amber-300" : isLight ? "bg-[#C9A84C]/15 text-[#8A7A56]" : "bg-zinc-800 text-zinc-400")
                      }`}>{i + 1}</div>
                      {i < 3 && <div className={`${isLight ? "w-4 h-px bg-[#C9A84C]/40" : "w-4 h-px bg-zinc-800"}`} />}
                    </div>
                  ))}
                </div>
              </div>

              {step === "style" && (
                <div>
                  <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-4">
                    {NFC_CARD_STYLES.map((s) => (
                      <button
                        key={s.key}
                        onClick={() => setStyleKey(s.key)}
                        className={`rounded-2xl border p-5 text-left transition ${
                          styleKey === s.key ? "border-amber-400 bg-amber-400/5" : "border-zinc-800 bg-zinc-900/50 hover:border-zinc-700"
                        }`}
                      >
                        <div className="h-20 rounded-xl mb-4 border border-white/10" style={{ background: s.swatch }} />
                        <div className="flex items-center justify-between">
                          <h3 className="font-semibold">{s.label}</h3>
                          <span className={`${isLight ? "text-[#7A5A12] font-bold" : "text-amber-300 font-bold"}`}>{formatMoney(s.priceCents)}</span>
                        </div>
                        <p className={`${isLight ? "text-sm text-[#6B5B36] mt-1" : "text-sm text-zinc-400 mt-1"}`}>{s.blurb}</p>
                      </button>
                    ))}
                  </div>
                  <div className="mt-6 flex items-center gap-4">
                    <label className={`${isLight ? "text-sm text-[#6B5B36]" : "text-sm text-zinc-400"}`}>{t("nfcCards.quantity")}</label>
                    <div className="flex items-center gap-3">
                      <button aria-label="Decrease quantity" onClick={() => setQuantity(Math.max(1, quantity - 1))} className={`${isLight ? "w-9 h-9 rounded-lg bg-[#C9A84C]/20 hover:bg-[#C9A84C]/35 text-xl" : "w-9 h-9 rounded-lg bg-zinc-800 hover:bg-zinc-700 text-xl"}`}>−</button>
                      <span className="w-8 text-center font-bold">{quantity}</span>
                      <button aria-label="Increase quantity" onClick={() => setQuantity(Math.min(100, quantity + 1))} className={`${isLight ? "w-9 h-9 rounded-lg bg-[#C9A84C]/20 hover:bg-[#C9A84C]/35 text-xl" : "w-9 h-9 rounded-lg bg-zinc-800 hover:bg-zinc-700 text-xl"}`}>+</button>
                    </div>
                    <span className="ml-auto text-lg">{t("nfcCards.total")}: <span className={`${isLight ? "text-[#7A5A12] font-bold" : "text-amber-300 font-bold"}`}>{formatMoney(total)}</span></span>
                  </div>
                </div>
              )}

              {step === "details" && (
                <div className="space-y-4 max-w-xl">
                  <p className={`${isLight ? "text-[#6B5B36] text-sm" : "text-zinc-400 text-sm"}`}>{t("nfcCards.detailsHint")}</p>
                  <input aria-label={t("nfcCards.quantity")} className={inputCls} placeholder={t("nfcCards.displayNamePlaceholder")} value={displayName} onChange={(e) => setDisplayName(e.target.value)} />
                  <input aria-label={t("nfcCards.titlePlaceholder")} className={inputCls} placeholder={t("nfcCards.titlePlaceholder")} value={title} onChange={(e) => setTitle(e.target.value)} />
                  <textarea aria-label={t("nfcCards.bioPlaceholder")} className={inputCls} rows={3} placeholder={t("nfcCards.bioPlaceholder")} value={bio} onChange={(e) => setBio(e.target.value)} />
                  <div>
                    <label className={`${isLight ? "text-sm text-[#6B5B36] mb-2 block" : "text-sm text-zinc-400 mb-2 block"}`}>{t("nfcCards.linksLabel")}</label>
                    {links.map((l, i) => (
                      <div key={i} className="flex gap-2 mb-2">
                        <input aria-label={t("nfcCards.linksLabel")} className={inputCls} placeholder={t("nfcCards.linkLabelPlaceholder")} value={l.label} onChange={(e) => setLinks(links.map((x, j) => j === i ? { ...x, label: e.target.value } : x))} />
                        <input aria-label="https://…" className={inputCls} placeholder="https://…" value={l.url} onChange={(e) => setLinks(links.map((x, j) => j === i ? { ...x, url: e.target.value } : x))} />
                        <button aria-label="Remove link" onClick={() => setLinks(links.filter((_, j) => j !== i))} className={`${isLight ? "px-3 text-[#8A7A56] hover:text-red-500" : "px-3 text-zinc-400 hover:text-red-400"}`}><Trash2 className="w-4 h-4" /></button>
                      </div>
                    ))}
                    {links.length < 12 && (
                      <button onClick={() => setLinks([...links, { label: "", url: "" }])} className={`${isLight ? "text-[#7A5A12] text-sm flex items-center gap-1 hover:text-[#C9A84C]" : "text-amber-400 text-sm flex items-center gap-1 hover:text-amber-300"}`}>
                        <Plus className="w-4 h-4" /> {t("nfcCards.addLink")}
                      </button>
                    )}
                  </div>
                </div>
              )}

              {step === "shipping" && (
                <div className="space-y-4 max-w-xl">
                  <div className="grid grid-cols-2 gap-4">
                    <input aria-label={t("nfcCards.fullNamePlaceholder")} className={inputCls} placeholder={t("nfcCards.fullNamePlaceholder")} value={fullName} onChange={(e) => setFullName(e.target.value)} />
                    <input aria-label={t("nfcCards.phonePlaceholder")} className={inputCls} placeholder={t("nfcCards.phonePlaceholder")} value={phone} onChange={(e) => setPhone(e.target.value)} />
                  </div>
                  <input aria-label={t("nfcCards.emailPlaceholder")} className={inputCls} placeholder={t("nfcCards.emailPlaceholder")} type="email" value={email} onChange={(e) => setEmail(e.target.value)} />
                  <input aria-label={t("nfcCards.streetPlaceholder")} className={inputCls} placeholder={t("nfcCards.streetPlaceholder")} value={street} onChange={(e) => setStreet(e.target.value)} />
                  <div className="grid grid-cols-3 gap-4">
                    <input aria-label={t("nfcCards.cityPlaceholder")} className={inputCls} placeholder={t("nfcCards.cityPlaceholder")} value={city} onChange={(e) => setCity(e.target.value)} />
                    <input aria-label={t("nfcCards.statePlaceholder")} className={inputCls} placeholder={t("nfcCards.statePlaceholder")} value={state_} onChange={(e) => setState_(e.target.value)} />
                    <input aria-label={t("nfcCards.zipPlaceholder")} className={inputCls} placeholder={t("nfcCards.zipPlaceholder")} value={zip} onChange={(e) => setZip(e.target.value)} />
                  </div>
                  <p className={`${isLight ? "text-xs text-[#8A7A56] flex items-center gap-2" : "text-xs text-zinc-400 flex items-center gap-2"}`}>
                    <ShieldCheck className="w-4 h-4 text-emerald-400" />
                    {t("nfcCards.shippingPrivacy")}
                  </p>
                </div>
              )}

              {step === "review" && (
                <div className="max-w-xl space-y-4">
                  <div className={`${isLight ? "rounded-2xl border p-5 space-y-2 text-sm border-[#C9A84C]/30 bg-[#F7ECD2]/70" : "rounded-2xl border border-zinc-800 bg-zinc-900/60 p-5 space-y-2 text-sm"}`}>
                    <div className="flex justify-between"><span className={`${isLight ? "text-[#6B5B36]" : "text-zinc-400"}`}>{t("nfcCards.reviewStyle")}</span><span className="font-medium">{style.label}</span></div>
                    <div className="flex justify-between"><span className={`${isLight ? "text-[#6B5B36]" : "text-zinc-400"}`}>{t("nfcCards.reviewQuantity")}</span><span className="font-medium">{quantity}</span></div>
                    <div className="flex justify-between"><span className={`${isLight ? "text-[#6B5B36]" : "text-zinc-400"}`}>{t("nfcCards.reviewDigitalCardFor")}</span><span className="font-medium">{displayName}</span></div>
                    <div className="flex justify-between"><span className={`${isLight ? "text-[#6B5B36]" : "text-zinc-400"}`}>{t("nfcCards.reviewShipTo")}</span><span className="font-medium text-right">{fullName}<br />{street}, {city}, {state_} {zip}</span></div>
                    <div className="flex justify-between pt-2 border-t border-zinc-800">
                      <span className={`${isLight ? "text-[#6B5B36]" : "text-zinc-400"}`}>{t("nfcCards.reviewTotal")}</span>
                      <span className={`${isLight ? "text-[#7A5A12] font-bold text-lg" : "text-amber-300 font-bold text-lg"}`}>{formatMoney(total)}</span>
                    </div>
                  </div>
                  <p className={`${isLight ? "text-sm text-[#6B5B36] flex items-start gap-2" : "text-sm text-zinc-400 flex items-start gap-2"}`}>
                    <CreditCard className="w-4 h-4 mt-0.5 text-amber-400 shrink-0" />
                    {t("nfcCards.reserveFreeNote")}
                  </p>
                  {formError && <p role="alert" className="text-red-400 text-sm">{formError}</p>}
                </div>
              )}

              {/* nav */}
              <div className="mt-8 flex items-center justify-between">
                <button
                  onClick={() => setStep({ style: "style", details: "style", shipping: "details", review: "shipping" }[step] as Step)}
                  disabled={step === "style"}
                  className="flex items-center gap-1 text-zinc-400 hover:text-white disabled:opacity-50"
                >
                  <ChevronLeft className="w-4 h-4" /> {t("nfcCards.back")}
                </button>
                {step !== "review" ? (
                  <button
                    onClick={() => {
                      if (!user) { window.location.href = "/login"; return; }
                      setStep({ style: "details", details: "shipping", shipping: "review", review: "review" }[step] as Step);
                    }}
                    disabled={!canNext()}
                    className="flex items-center gap-1 rounded-xl bg-amber-400 text-black font-semibold px-6 py-3 hover:bg-amber-300 disabled:opacity-40"
                  >
                    {t("nfcCards.continue")} <ChevronRight className="w-4 h-4" />
                  </button>
                ) : (
                  <button
                    onClick={submitOrder}
                    disabled={submitting || !user}
                    className="flex items-center gap-2 rounded-xl bg-amber-400 text-black font-semibold px-8 py-3 hover:bg-amber-300 disabled:opacity-40"
                  >
                    {submitting ? <Loader2 className="w-4 h-4 animate-spin" /> : <Sparkles className="w-4 h-4" />}
                    {submitting ? t("nfcCards.reserving") : t("nfcCards.reserveFree")}
                  </button>
                )}
              </div>
              {!user && (
                <p className={`${isLight ? "mt-4 text-center text-sm text-[#8A7A56]" : "mt-4 text-center text-sm text-zinc-400"}`}>
                  {t("nfcCards.signInPromptPrefix")} <Link href="/login" className={`${isLight ? "text-[#7A5A12] hover:text-[#C9A84C]" : "text-amber-400 hover:text-amber-300"}`}>{t("nfcCards.signIn")}</Link> {t("nfcCards.signInPromptSuffix")}
                </p>
              )}
            </>
          )}
        </div>

        {/* ── My cards ── */}
        {user && (
          <div className="mt-10">
            <h2 className="text-2xl font-bold mb-4 flex items-center gap-2">
              <Nfc className="w-6 h-6 text-amber-400" /> {t("nfcCards.mySmartCards")}
            </h2>
            {loadingMine ? (
              <Loader2 className="w-6 h-6 text-amber-400 animate-spin" />
            ) : loadError ? (
              <div className={`rounded-2xl border p-10 text-center ${isLight ? "border-[#C9A84C]/50 bg-[#F7ECD2]" : "border-primary/25 bg-zinc-950"}`}>
                <AlertTriangle className="mx-auto h-10 w-10 text-primary" />
                <p className={`mt-3 font-bold ${isLight ? "text-[#2A1E07]" : "text-white"}`}>Couldn't load your cards.</p>
                <p className={`mt-1 text-sm ${isLight ? "text-[#6B5B36]" : "text-white/50"}`}>
                  Something went wrong on our end — your cards and orders are safe, this page just couldn't load them.
                </p>
                <button
                  type="button"
                  onClick={() => loadMine()}
                  className="mt-4 inline-flex items-center gap-2 rounded-full bg-primary px-6 py-2.5 font-bold text-black hover:brightness-110"
                >
                  <RotateCcw className="h-4 w-4" /> Try again
                </button>
              </div>
            ) : profilesError ? (
              <div className={`rounded-2xl border p-10 text-center ${isLight ? "border-[#C9A84C]/50 bg-[#F7ECD2]" : "border-primary/25 bg-zinc-950"}`}>
                <AlertTriangle className="mx-auto h-10 w-10 text-primary" />
                <p className={`mt-3 font-bold ${isLight ? "text-[#2A1E07]" : "text-white"}`}>Couldn't load your cards.</p>
                <p className={`mt-1 text-sm ${isLight ? "text-[#6B5B36]" : "text-white/50"}`}>
                  Something went wrong on our end — your cards are safe, this page just couldn't load them.
                </p>
                <button
                  type="button"
                  onClick={() => void loadProfilesList()}
                  className="mt-4 inline-flex items-center gap-2 rounded-full bg-primary px-6 py-2.5 font-bold text-black hover:brightness-110"
                >
                  <RotateCcw className="h-4 w-4" /> Try again
                </button>
              </div>
            ) : !ordersError && profiles.length === 0 && orders.length === 0 ? (
              <p className={`${isLight ? "text-[#8A7A56]" : "text-zinc-400"}`}>{t("nfcCards.noCardsYet")}</p>
            ) : (
              <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                {profiles.map((p) => (
                  <div key={p.slug} className={`${isLight ? "rounded-2xl border p-5 border-[#C9A84C]/30 bg-[#F7ECD2]/70" : "rounded-2xl border border-zinc-800 bg-zinc-900/60 p-5"}`}>
                    <div className="flex items-start justify-between">
                      <div>
                        <h3 className="font-semibold text-lg">{p.display_name}</h3>
                        <a href={p.url} target="_blank" rel="noopener noreferrer" className="text-amber-400/90 text-sm hover:text-amber-300">
                          bowdownvisuals.com/c/{p.slug}
                        </a>
                        <p className={`${isLight ? "text-xs text-[#8A7A56] mt-1 flex items-center gap-1" : "text-xs text-zinc-400 mt-1 flex items-center gap-1"}`}>
                          <BarChart3 className="w-3 h-3" /> {t("nfcCards.taps", { count: p.tap_count })}
                        </p>
                      </div>
                    </div>
                    <div className="mt-4 flex flex-wrap gap-2">
                      <button onClick={() => setEditing({ ...p, links: [...p.links] })}
                        className={`${isLight ? "text-xs rounded-lg border border-[#C9A84C]/40 px-3 py-2 hover:border-amber-500/50 flex items-center gap-1" : "text-xs rounded-lg border border-zinc-700 px-3 py-2 hover:border-amber-500/50 flex items-center gap-1"}`}>
                        <Pencil className="w-3 h-3" /> {t("nfcCards.editCard")}
                      </button>
                      <a href={`/api/nfc-cards/qr/${p.slug}.svg`} download={`${p.slug}-qr.svg`}
                        className={`${isLight ? "text-xs rounded-lg border border-[#C9A84C]/40 px-3 py-2 hover:border-amber-500/50 flex items-center gap-1" : "text-xs rounded-lg border border-zinc-700 px-3 py-2 hover:border-amber-500/50 flex items-center gap-1"}`}>
                        <Download className="w-3 h-3" /> {t("nfcCards.qrSvg")}
                      </a>
                      <a href={p.url} target="_blank" rel="noopener noreferrer"
                        className={`${isLight ? "text-xs rounded-lg border border-[#C9A84C]/40 px-3 py-2 hover:border-amber-500/50 flex items-center gap-1" : "text-xs rounded-lg border border-zinc-700 px-3 py-2 hover:border-amber-500/50 flex items-center gap-1"}`}>
                        <QrCode className="w-3 h-3" /> {t("nfcCards.preview")}
                      </a>
                    </div>
                  </div>
                ))}
              </div>
            )}
            {ordersError ? (
              <div className={`mt-6 rounded-2xl border p-10 text-center ${isLight ? "border-[#C9A84C]/50 bg-[#F7ECD2]" : "border-primary/25 bg-zinc-950"}`}>
                <AlertTriangle className="mx-auto h-10 w-10 text-primary" />
                <p className={`mt-3 font-bold ${isLight ? "text-[#2A1E07]" : "text-white"}`}>Couldn't load your orders.</p>
                <p className={`mt-1 text-sm ${isLight ? "text-[#6B5B36]" : "text-white/50"}`}>
                  Something went wrong on our end — your orders are safe, this page just couldn't load them.
                </p>
                <button
                  type="button"
                  onClick={() => void loadOrdersList()}
                  className="mt-4 inline-flex items-center gap-2 rounded-full bg-primary px-6 py-2.5 font-bold text-black hover:brightness-110"
                >
                  <RotateCcw className="h-4 w-4" /> Try again
                </button>
              </div>
            ) : orders.length > 0 && (
              <div className="mt-6">
                <h3 className={`${isLight ? "font-semibold mb-2 text-[#2A1E07]" : "font-semibold mb-2 text-zinc-300"}`}>{t("nfcCards.orderHistory")}</h3>
                <div className="space-y-2">
                  {orders.map((o) => (
                    <div key={o.id} className="flex items-center justify-between rounded-xl border border-zinc-800 bg-zinc-900/40 px-4 py-3 text-sm">
                      <span>{nfcStyleByKey(o.card_style)?.label ?? o.card_style} × {o.quantity}</span>
                      <span className={`${isLight ? "text-[#6B5B36]" : "text-zinc-400"}`}>{formatMoney(o.total_cents)}</span>
                      <span className={`text-xs px-2 py-1 rounded-full ${o.status === "received" ? isLight ? "bg-amber-400/10 text-[#7A5A12]" : "bg-amber-400/10 text-amber-300" : isLight ? "bg-[#C9A84C]/15 text-[#6B5B36]" : "bg-zinc-800 text-zinc-300"}`}>
                        {o.status.replace("_", " ")}
                      </span>
                    </div>
                  ))}
                </div>
              </div>
            )}
          </div>
        )}

        {/* ── FAQ ── */}
        <div className="mt-14">
          <h2 className="text-2xl font-bold mb-5">{t("nfcCards.questions")}</h2>
          <div className="space-y-3">
            {FAQS.map((f, i) => (
              <details key={i} className={`${isLight ? "rounded-2xl border px-5 py-4 group border-[#C9A84C]/30 bg-[#F7ECD2]/70" : "rounded-2xl border border-zinc-800 bg-zinc-900/50 px-5 py-4 group"}`}>
                <summary className="font-medium cursor-pointer list-none flex justify-between items-center">
                  {t(f.qk)}
                  <ChevronRight className={`${isLight ? "w-4 h-4 text-[#8A7A56] group-open:rotate-90 transition" : "w-4 h-4 text-zinc-400 group-open:rotate-90 transition"}`} />
                </summary>
                <p className={`${isLight ? "text-sm text-[#6B5B36] mt-2 leading-relaxed" : "text-sm text-zinc-400 mt-2 leading-relaxed"}`}>{t(f.ak)}</p>
              </details>
            ))}
          </div>
        </div>
      </div>

      {/* ── Edit drawer ── */}
      {editing && (
        <div ref={editRef} tabIndex={-1} role="dialog" aria-modal="true" className="fixed inset-0 z-50 flex items-end md:items-center justify-center bg-black/70 p-4" onClick={() => setEditing(null)}>
          <div className={`${isLight ? "w-full max-w-lg rounded-3xl border p-6 space-y-4 border-[#C9A84C]/30 bg-[#FCF7EA]" : "w-full max-w-lg rounded-3xl border border-zinc-800 bg-zinc-950 p-6 space-y-4"}`} onClick={(e) => e.stopPropagation()}>
            <h3 className="text-xl font-bold">{t("nfcCards.editDigitalCard")}</h3>
            <input aria-label={t("nfcCards.displayName")} className="w-full rounded-xl bg-zinc-900 border border-zinc-800 px-4 py-3" value={editing.display_name}
              onChange={(e) => setEditing({ ...editing, display_name: e.target.value })} placeholder={t("nfcCards.displayName")} />
            <input aria-label={t("nfcCards.title")} className="w-full rounded-xl bg-zinc-900 border border-zinc-800 px-4 py-3" value={editing.title ?? ""}
              onChange={(e) => setEditing({ ...editing, title: e.target.value })} placeholder={t("nfcCards.title")} />
            <textarea aria-label={t("nfcCards.bio")} className="w-full rounded-xl bg-zinc-900 border border-zinc-800 px-4 py-3" rows={2} value={editing.bio ?? ""}
              onChange={(e) => setEditing({ ...editing, bio: e.target.value })} placeholder={t("nfcCards.bio")} />
            {editing.links.map((l, i) => (
              <div key={i} className="flex gap-2">
                <input aria-label={t("nfcCards.linkLabelPlaceholder")} className="w-full rounded-xl bg-zinc-900 border border-zinc-800 px-4 py-2 text-sm" value={l.label}
                  onChange={(e) => setEditing({ ...editing, links: editing.links.map((x, j) => j === i ? { ...x, label: e.target.value } : x) })} placeholder={t("nfcCards.linkLabelPlaceholder")} />
                <input aria-label="https://…" className="w-full rounded-xl bg-zinc-900 border border-zinc-800 px-4 py-2 text-sm" value={l.url}
                  onChange={(e) => setEditing({ ...editing, links: editing.links.map((x, j) => j === i ? { ...x, url: e.target.value } : x) })} placeholder="https://…" />
                <button aria-label="Remove link" onClick={() => setEditing({ ...editing, links: editing.links.filter((_, j) => j !== i) })}
                  className={`${isLight ? "text-[#8A7A56] hover:text-red-500 px-2" : "text-zinc-400 hover:text-red-400 px-2"}`}><Trash2 className="w-4 h-4" /></button>
              </div>
            ))}
            {editing.links.length < 12 && (
              <button onClick={() => setEditing({ ...editing, links: [...editing.links, { label: "", url: "" }] })}
                className="text-amber-400 text-sm flex items-center gap-1"><Plus className="w-4 h-4" /> {t("nfcCards.addLink")}</button>
            )}
            <div className="flex justify-end gap-3 pt-2">
              <button onClick={() => setEditing(null)} className={`${isLight ? "px-5 py-2.5 rounded-xl border border-[#C9A84C]/40 text-[#2A1E07]" : "px-5 py-2.5 rounded-xl border border-zinc-700 text-zinc-300"}`}>{t("nfcCards.cancel")}</button>
              <button onClick={saveEdit} disabled={savingEdit}
                className="px-5 py-2.5 rounded-xl bg-amber-400 text-black font-semibold disabled:opacity-50 flex items-center gap-2">
                {savingEdit && <Loader2 className="w-4 h-4 animate-spin" />} {t("nfcCards.save")}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
