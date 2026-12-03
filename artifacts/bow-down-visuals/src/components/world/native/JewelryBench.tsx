import { apiErrorMessage, plainErrorText } from "../../../lib/api-error";
import { useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { Link } from "wouter";
import {
  Calculator, CheckCircle2, ChevronLeft, ChevronRight, CreditCard, Download,
  FileBox, Gem, Loader2, MessageCircle,
  Nfc, RefreshCw, ShieldCheck, Shirt, Sparkles, Upload, X,
} from "lucide-react";
import { useAuth } from "@/contexts/AuthContext";
import { useConfirmedApi } from "@/hooks/use-confirmed-api";
import { useHubProject } from "@/lib/hub-project";
import {
  JEWELRY_FINISHES,
  JEWELRY_PRODUCTS,
  formatJewelryPrice,
  jewelryProductByKey,
} from "@/lib/jewelry";
import { NativeCard } from "./NativeCard";
import { NativeLoadingState, NativeErrorState } from "./NativeStates";
import {
  JEWELRY_HANDOFF_KEY,
  JEWELRY_ORDER_PATH,
  JEWELRY_ORDERS_PATH,
  JEWELRY_SHOP_PATH,
  buildJewelryConsultPayload,
  buildJewelryEstimatePayload,
  buildJewelryOrderPayload,
  buildJewelryShopHandoff,
  guideSectionsFor,
  jewelryFormFields,
  jewelryOrderPlacedId,
  jewelryOrderStepReady,
  jewelryStudioNote,
  mintJewelryOrderKey,
  parseJewelryCatalog,
  parseJewelryConsultReply,
  parseJewelryDesignUrl,
  parseJewelryEstimate,
  parseJewelryGuide,
  parseJewelryOrders,
  parseJewelryStl,
  type ApparelOpts,
  type JewelryCatalog,
  type JewelryCategory,
  type JewelryEstimate,
  type JewelryGuideSection,
  type JewelryOpts,
  type JewelryOrderRow,
  type JewelryOrderStep,
  type JewelryStlInfo,
} from "@/lib/world/jewelry-bench";

/* ─── The Jewelry Bench (Stack-100 #74) ──────────────────────────────
   The Branding Atelier's missing desk: the Logo-to-Luxury Studio's
   bench, complete in-world on the studio's own rails — logo (upload
   or a logo already made, from the hub) → design picks from the
   rail's catalog → AI preview (200 VB) → manufacturing STL (400 VB,
   jewelry only) → free estimate → get-it-made guide → NFC setup →
   the consultant (100 VB a message). Every charge is confirmed first
   through useConfirmedApi, exactly the website's confirmation law;
   prices are read from GET /api/jewelry/status, never invented.
   Ordering a finished piece is native too (stack-50 census item
   9): step 5 runs the Jewelry Shop's reservation wizard on the
   shop's own order rail — reservation-only, so reserving charges
   nothing and there is no payment moment to hand off — and the
   bench still writes the page's own localStorage handoff beside
   it for anyone who wants the website door instead. */

function useAuthHeaders() {
  const { getAccessToken } = useAuth();
  return async (): Promise<Record<string, string>> => {
    const token = await getAccessToken();
    return token ? { Authorization: `Bearer ${token}` } : {};
  };
}

/* ─── The native order flow (stack-50 census item 9) ─────────────
   The Jewelry Shop's reservation wizard, native at the bench on
   the shop's own rail: piece → customize → shipping → review →
   reserved, with the member's reservations listed under it. The
   rail is reservation-only — reserving is free, nothing is
   charged today, payment is collected when production is
   confirmed (the page's own honesty contract, in its own words
   at the review step) — so the flow confirms no spend and hands
   nothing off: it all happens here. The studio design rides
   into the order notes automatically, the way the shop page's
   handoff carries it. */

const JEWELRY_ORDER_STEPS: JewelryOrderStep[] = ["piece", "customize", "shipping", "review"];
const JEWELRY_ORDER_PREV: Record<JewelryOrderStep, JewelryOrderStep> = {
  piece: "piece",
  customize: "piece",
  shipping: "customize",
  review: "shipping",
};
const JEWELRY_ORDER_NEXT: Record<JewelryOrderStep, JewelryOrderStep> = {
  piece: "customize",
  customize: "shipping",
  shipping: "review",
  review: "review",
};

function JewelryOrderFlow({
  isLight,
  studioNote,
  goldBtn,
  inputCls,
  optBtn,
}: {
  isLight: boolean;
  studioNote: string;
  goldBtn: string;
  inputCls: string;
  optBtn: (active: boolean) => string;
}) {
  const { t } = useTranslation();
  const { confirmedFetch } = useConfirmedApi();
  const muted = isLight ? "text-[#6B5B36]" : "text-white/50";
  const strong = isLight ? "text-[#2a1e07]" : "text-white";
  const labelCls = `mb-1.5 text-[11px] font-bold uppercase tracking-wider ${muted}`;

  const [step, setStep] = useState<JewelryOrderStep>("piece");
  const [productKey, setProductKey] = useState(JEWELRY_PRODUCTS[0]!.key);
  const [finish, setFinish] = useState(JEWELRY_FINISHES[0]!.key);
  const [sizeOption, setSizeOption] = useState(
    JEWELRY_PRODUCTS[0]!.sizes[1] ?? JEWELRY_PRODUCTS[0]!.sizes[0] ?? "",
  );
  const [engraving, setEngraving] = useState("");
  const [designNotes, setDesignNotes] = useState("");
  const [notesTouched, setNotesTouched] = useState(false);
  const [quantity, setQuantity] = useState(1);
  const [fullName, setFullName] = useState("");
  const [email, setEmail] = useState("");
  const [phone, setPhone] = useState("");
  const [street, setStreet] = useState("");
  const [city, setCity] = useState("");
  const [shipState, setShipState] = useState("");
  const [zip, setZip] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const [done, setDone] = useState(false);
  const [formError, setFormError] = useState("");

  const [orders, setOrders] = useState<JewelryOrderRow[]>([]);
  const [ordersState, setOrdersState] = useState<"loading" | "ready" | "failed">("loading");

  const product = jewelryProductByKey(productKey) ?? JEWELRY_PRODUCTS[0]!;
  const total = product.priceCents * quantity;
  const carried = !notesTouched && designNotes.length > 0 && designNotes === studioNote;
  const ready = jewelryOrderStepReady(step, {
    sizeOption,
    fullName,
    email,
    street,
    city,
    state: shipState,
    zip,
  });

  /* The studio design rides into the notes until the member
     writes their own — the page's carried-design prefill. */
  useEffect(() => {
    if (!notesTouched && studioNote) setDesignNotes(studioNote);
  }, [studioNote, notesTouched]);

  async function loadOrders() {
    setOrdersState("loading");
    try {
      const res = await confirmedFetch(JEWELRY_ORDERS_PATH, { skipConfirm: true });
      if (!res) throw new Error("orders");
      const parsed = parseJewelryOrders((await res.json().catch(() => null)) as unknown);
      if (!res.ok || !parsed) throw new Error("orders");
      setOrders(parsed);
      setOrdersState("ready");
    } catch {
      setOrdersState("failed");
    }
  }

  useEffect(() => {
    void loadOrders();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const pickProduct = (key: string) => {
    setProductKey(key);
    const p = jewelryProductByKey(key);
    if (p) setSizeOption(p.sizes[1] ?? p.sizes[0] ?? "");
  };

  const submit = async () => {
    if (submitting) return;
    setSubmitting(true);
    setFormError("");
    try {
      const idempotencyKey =
        typeof crypto !== "undefined" && "randomUUID" in crypto
          ? crypto.randomUUID()
          : mintJewelryOrderKey(Date.now(), Math.random());
      const res = await confirmedFetch(JEWELRY_ORDER_PATH, {
        method: "POST",
        skipConfirm: true,
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(
          buildJewelryOrderPayload({
            productKey,
            finish,
            sizeOption,
            engraving,
            designNotes,
            quantity,
            fullName,
            email,
            phone,
            street,
            city,
            state: shipState,
            zip,
            idempotencyKey,
          }),
        ),
      });
      if (!res) throw new Error("network");
      const json: unknown = await res.json().catch(() => null);
      if (!jewelryOrderPlacedId(json)) {
        throw new Error(apiErrorMessage(json, t("jewelryShop.reservationFailed")));
      }
      setDone(true);
      void loadOrders();
    } catch (e) {
      setFormError(plainErrorText(e, t("jewelryShop.reservationFailedRetry")));
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div data-testid="world-jewelry-order-flow">
      {done ? (
        <div className="py-2 text-center">
          <CheckCircle2 className="mx-auto h-10 w-10 text-emerald-400" />
          <p className={`mt-2 text-lg font-black ${strong}`}>{t("jewelryShop.reserved")}</p>
          <p className={`mx-auto mt-1 max-w-md text-sm ${muted}`}>{t("jewelryShop.reservedDesc")}</p>
          <button
            type="button"
            onClick={() => {
              setDone(false);
              setStep("piece");
            }}
            className={`${goldBtn} mt-3`}
          >
            {t("jewelryShop.reserveAnother")}
          </button>
        </div>
      ) : (
        <>
          <div className="mb-3 flex items-center gap-1" aria-hidden>
            {JEWELRY_ORDER_STEPS.map((s, i) => (
              <div key={s} className="flex items-center">
                <div
                  className={`flex h-6 w-6 items-center justify-center rounded-full text-[11px] font-bold ${
                    step === s
                      ? "bg-[#d4af37] text-black"
                      : JEWELRY_ORDER_STEPS.indexOf(step) > i
                        ? "bg-[#d4af37]/30 text-[#b8912f]"
                        : isLight
                          ? "bg-black/10 text-[#6B5B36]"
                          : "bg-white/10 text-white/50"
                  }`}
                >
                  {i + 1}
                </div>
                {i < 3 ? <div className={`h-px w-3 ${isLight ? "bg-black/15" : "bg-white/15"}`} /> : null}
              </div>
            ))}
            <span className={`ml-2 text-sm font-bold ${strong}`}>{t("jewelryShop.designTitle")}</span>
          </div>

          {step === "piece" ? (
            <div className="grid gap-2 sm:grid-cols-2">
              {JEWELRY_PRODUCTS.map((p) => (
                <button key={p.key} type="button" onClick={() => pickProduct(p.key)} className={optBtn(productKey === p.key)}>
                  <span className="mb-2 flex h-16 items-center justify-center rounded-lg border border-white/10" style={{ background: p.swatch }}>
                    <Gem className="h-7 w-7 text-black/60" />
                  </span>
                  <span className="flex items-center justify-between gap-2">
                    <span className={`text-sm font-bold ${strong}`}>{p.label}</span>
                    <span className="text-sm font-bold text-[#b8912f]">{formatJewelryPrice(p.priceCents)}</span>
                  </span>
                  <span className={`mt-1 block text-xs ${muted}`}>{p.blurb}</span>
                </button>
              ))}
            </div>
          ) : null}

          {step === "customize" ? (
            <div className="space-y-3">
              <div>
                <p className={labelCls}>{t("jewelryShop.finish")}</p>
                <div className="grid grid-cols-3 gap-2">
                  {JEWELRY_FINISHES.map((f) => (
                    <button key={f.key} type="button" onClick={() => setFinish(f.key)} className={`${optBtn(finish === f.key)} text-center`}>
                      <span className="mb-1.5 block h-8 rounded-md border border-white/10" style={{ background: f.swatch }} />
                      <span className="text-xs font-semibold">{f.label}</span>
                    </button>
                  ))}
                </div>
              </div>
              <div>
                <p className={labelCls}>{product.sizeLabel}</p>
                <div className="flex flex-wrap gap-1.5">
                  {product.sizes.map((s) => (
                    <button key={s} type="button" onClick={() => setSizeOption(s)} className={optBtn(sizeOption === s)}>
                      {s}
                    </button>
                  ))}
                </div>
              </div>
              <div>
                <p className={labelCls}>
                  {t("jewelryShop.engraving")} <span className="normal-case">{t("jewelryShop.engravingNote")}</span>
                </p>
                <input
                  aria-label={t("jewelryShop.engraving")}
                  className={inputCls}
                  placeholder={t("jewelryShop.engravingPh")}
                  value={engraving}
                  maxLength={60}
                  onChange={(e) => setEngraving(e.target.value)}
                />
              </div>
              <div>
                {carried ? (
                  <p className="mb-2 rounded-xl border border-[#d4af37]/40 bg-[#d4af37]/10 px-3 py-2 text-xs font-semibold text-[#b8912f]">
                    ✓ {t("jewelryShop.designCarried")}
                  </p>
                ) : null}
                <p className={labelCls}>
                  {t("jewelryShop.designNotes")} <span className="normal-case">{t("jewelryShop.designNotesNote")}</span>
                </p>
                <textarea
                  aria-label={t("jewelryShop.designNotes")}
                  className={inputCls}
                  rows={3}
                  placeholder={t("jewelryShop.designNotesPh")}
                  value={designNotes}
                  onChange={(e) => {
                    setDesignNotes(e.target.value);
                    setNotesTouched(true);
                  }}
                />
              </div>
              <div className="flex flex-wrap items-center gap-3">
                <span className={`text-sm ${muted}`}>{t("jewelryShop.quantity")}</span>
                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    aria-label={t("worldCommerceStands.jewelryOrderDecreaseQty")}
                    onClick={() => setQuantity(Math.max(1, quantity - 1))}
                    className={`${optBtn(false)} px-3 text-center`}
                  >
                    −
                  </button>
                  <span className={`w-8 text-center font-bold ${strong}`}>{quantity}</span>
                  <button
                    type="button"
                    aria-label={t("worldCommerceStands.jewelryOrderIncreaseQty")}
                    onClick={() => setQuantity(Math.min(20, quantity + 1))}
                    className={`${optBtn(false)} px-3 text-center`}
                  >
                    +
                  </button>
                </div>
                <span className={`ml-auto text-sm ${strong}`}>
                  {t("jewelryShop.total")} <span className="font-bold text-[#b8912f]">{formatJewelryPrice(total)}</span>
                </span>
              </div>
            </div>
          ) : null}

          {step === "shipping" ? (
            <div className="space-y-2">
              <div className="grid grid-cols-2 gap-2">
                <input aria-label={t("jewelryShop.fullNamePh")} className={inputCls} placeholder={t("jewelryShop.fullNamePh")} value={fullName} onChange={(e) => setFullName(e.target.value)} />
                <input aria-label={t("jewelryShop.phonePh")} className={inputCls} placeholder={t("jewelryShop.phonePh")} value={phone} onChange={(e) => setPhone(e.target.value)} />
              </div>
              <input aria-label={t("jewelryShop.emailPh")} type="email" className={inputCls} placeholder={t("jewelryShop.emailPh")} value={email} onChange={(e) => setEmail(e.target.value)} />
              <input aria-label={t("jewelryShop.streetPh")} className={inputCls} placeholder={t("jewelryShop.streetPh")} value={street} onChange={(e) => setStreet(e.target.value)} />
              <div className="grid grid-cols-3 gap-2">
                <input aria-label={t("jewelryShop.cityPh")} className={inputCls} placeholder={t("jewelryShop.cityPh")} value={city} onChange={(e) => setCity(e.target.value)} />
                <input aria-label={t("jewelryShop.statePh")} className={inputCls} placeholder={t("jewelryShop.statePh")} value={shipState} onChange={(e) => setShipState(e.target.value)} />
                <input aria-label={t("jewelryShop.zipPh")} className={inputCls} placeholder={t("jewelryShop.zipPh")} value={zip} onChange={(e) => setZip(e.target.value)} />
              </div>
              <p className={`flex items-center gap-2 text-xs ${muted}`}>
                <ShieldCheck className="h-4 w-4 shrink-0 text-emerald-400" />
                {t("jewelryShop.detailsNote")}
              </p>
            </div>
          ) : null}

          {step === "review" ? (
            <div className="space-y-3">
              <div className={`space-y-1.5 rounded-xl border px-3 py-2 text-sm ${isLight ? "border-[#C9A84C]/30" : "border-white/10"}`}>
                <div className="flex justify-between gap-3">
                  <span className={muted}>{t("jewelryShop.reviewPiece")}</span>
                  <span className={`font-semibold ${strong}`}>{product.label}</span>
                </div>
                <div className="flex justify-between gap-3">
                  <span className={muted}>{t("jewelryShop.reviewFinish")}</span>
                  <span className={`font-semibold ${strong}`}>{JEWELRY_FINISHES.find((f) => f.key === finish)?.label}</span>
                </div>
                <div className="flex justify-between gap-3">
                  <span className={muted}>{product.sizeLabel}</span>
                  <span className={`font-semibold ${strong}`}>{sizeOption}</span>
                </div>
                {engraving.trim() ? (
                  <div className="flex justify-between gap-3">
                    <span className={muted}>{t("jewelryShop.reviewEngraving")}</span>
                    <span className={`font-semibold ${strong}`}>“{engraving.trim()}”</span>
                  </div>
                ) : null}
                <div className="flex justify-between gap-3">
                  <span className={muted}>{t("jewelryShop.reviewQuantity")}</span>
                  <span className={`font-semibold ${strong}`}>{quantity}</span>
                </div>
                <div className="flex justify-between gap-3">
                  <span className={muted}>{t("jewelryShop.reviewShipTo")}</span>
                  <span className={`text-right font-semibold ${strong}`}>
                    {fullName}
                    <br />
                    {street}, {city}, {shipState} {zip}
                  </span>
                </div>
                <div className={`flex justify-between gap-3 border-t pt-1.5 ${isLight ? "border-[#C9A84C]/30" : "border-white/10"}`}>
                  <span className={muted}>{t("jewelryShop.reviewTotal")}</span>
                  <span className="text-base font-bold text-[#b8912f]">{formatJewelryPrice(total)}</span>
                </div>
              </div>
              <p className={`flex items-start gap-2 text-xs ${muted}`}>
                <CreditCard className="mt-0.5 h-4 w-4 shrink-0 text-[#b8912f]" />
                {t("jewelryShop.reserveNote")}
              </p>
              {formError ? <p role="alert" className="text-xs font-semibold text-red-400">{formError}</p> : null}
            </div>
          ) : null}

          <div className="mt-3 flex items-center justify-between">
            <button
              type="button"
              onClick={() => setStep(JEWELRY_ORDER_PREV[step])}
              disabled={step === "piece"}
              className={`inline-flex items-center gap-1 text-sm font-semibold disabled:opacity-50 bdv-touch-target ${muted}`}
            >
              <ChevronLeft className="h-4 w-4" /> {t("jewelryShop.back")}
            </button>
            {step !== "review" ? (
              <button type="button" onClick={() => setStep(JEWELRY_ORDER_NEXT[step])} disabled={!ready} className={goldBtn}>
                {t("jewelryShop.continue")} <ChevronRight className="h-4 w-4" />
              </button>
            ) : (
              <button
                type="button"
                data-testid="world-jewelry-order-reserve"
                onClick={() => void submit()}
                disabled={submitting}
                className={goldBtn}
              >
                {submitting ? <Loader2 className="h-4 w-4 animate-spin" /> : <Sparkles className="h-4 w-4" />}
                {submitting ? t("jewelryShop.reserving") : t("jewelryShop.reserveFree")}
              </button>
            )}
          </div>
        </>
      )}

      <div className={`mt-4 border-t pt-3 ${isLight ? "border-[#C9A84C]/30" : "border-white/10"}`}>
        <p className={`text-[11px] font-bold uppercase tracking-wider ${muted}`}>{t("jewelryShop.myReservations")}</p>
        {ordersState === "loading" ? (
          <NativeLoadingState isLight={isLight} message={t("worldCommerceStands.jewelryOrderLoading")} />
        ) : null}
        {ordersState === "failed" ? (
          <NativeErrorState
            isLight={isLight}
            message={t("worldCommerceStands.jewelryOrderLoadFailed")}
            onRetry={() => void loadOrders()}
          />
        ) : null}
        {ordersState === "ready" && orders.length === 0 ? (
          <p className={`mt-2 text-xs ${muted}`}>{t("worldCommerceStands.jewelryOrderEmpty")}</p>
        ) : null}
        {ordersState === "ready" && orders.length > 0 ? (
          <div className="mt-2 space-y-1.5">
            {orders.map((o) => (
              <div
                key={o.id}
                className={`flex flex-wrap items-center justify-between gap-2 rounded-xl border px-3 py-2 text-sm ${
                  isLight ? "border-[#C9A84C]/30" : "border-white/10"
                }`}
              >
                <span className={strong}>
                  {jewelryProductByKey(o.productKey)?.label ?? o.productKey} · {o.sizeOption} × {o.quantity}
                </span>
                <span className={muted}>{formatJewelryPrice(o.totalCents)}</span>
                <span className="rounded-full border border-[#d4af37]/40 bg-[#d4af37]/10 px-2 py-0.5 text-[11px] font-bold text-[#b8912f]">
                  {o.status.replace("_", " ")}
                </span>
              </div>
            ))}
          </div>
        ) : null}
      </div>
    </div>
  );
}

export function JewelryBench({ isLight, isGuest }: { isLight: boolean; isGuest: boolean }) {
  const { t, i18n } = useTranslation();
  const money = (n: number) => "$" + Math.round(n).toLocaleString(i18n.language);
  const authHeaders = useAuthHeaders();
  const { refreshProfile } = useAuth();
  const { confirmedFetch } = useConfirmedApi();
  const { project } = useHubProject();
  const hubLogos = (project.assets ?? []).filter((a) => a.kind === "image" && a.meta?.["logo"] === "true");

  const [catalog, setCatalog] = useState<JewelryCatalog | null>(null);
  const [catalogState, setCatalogState] = useState<"loading" | "failed" | "ready">("loading");
  const [catalogTick, setCatalogTick] = useState(0);
  const [guide, setGuide] = useState<JewelryGuideSection[]>([]);

  const [category, setCategory] = useState<JewelryCategory>("jewelry");
  const [logoFile, setLogoFile] = useState<File | null>(null);
  const [logoPreview, setLogoPreview] = useState<string | null>(null);
  const [jOpts, setJOpts] = useState<JewelryOpts>({
    piece: "diamond-pendant", metal: "yellow-14k", stone: "diamond",
    style: "iced-out", nfc: true, nfcUrl: "", notes: "",
  });
  const [aOpts, setAOpts] = useState<ApparelOpts>({ product: "t-shirt", deco: "print", color: "Black", notes: "" });
  const [qty, setQty] = useState(24);

  const [previewUrl, setPreviewUrl] = useState<string | null>(null);
  const [previewBusy, setPreviewBusy] = useState(false);
  const [stlInfo, setStlInfo] = useState<JewelryStlInfo | null>(null);
  const [stlBusy, setStlBusy] = useState(false);
  const [estimate, setEstimate] = useState<JewelryEstimate | null>(null);
  const [estimateBusy, setEstimateBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const [consultOpen, setConsultOpen] = useState(false);
  const [consultMsgs, setConsultMsgs] = useState<Array<{ role: "user" | "assistant"; content: string }>>([]);
  const [consultInput, setConsultInput] = useState("");
  const [consultBusy, setConsultBusy] = useState(false);

  const fileRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    let cancelled = false;
    (async () => {
      setCatalogState("loading");
      try {
        const res = await fetch("/api/jewelry/status");
        if (!res.ok) throw new Error("status");
        const parsed = parseJewelryCatalog((await res.json()) as unknown);
        if (cancelled) return;
        if (!parsed) throw new Error("catalog");
        setCatalog(parsed);
        if (parsed.defaults) {
          setJOpts(parsed.defaults.jewelry);
          setAOpts(parsed.defaults.apparel);
        }
        setCatalogState("ready");
      } catch {
        if (!cancelled) setCatalogState("failed");
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [catalogTick]);

  useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        const res = await fetch("/api/jewelry/guide");
        if (!res.ok) return;
        const sections = parseJewelryGuide((await res.json()) as unknown);
        if (!cancelled) setGuide(sections);
      } catch {
        /* guide is a bonus read — the bench works without it */
      }
    })();
    return () => {
      cancelled = true;
    };
  }, []);

  if (isGuest) {
    return (
      <NativeCard isLight={isLight}>
        <p className={`text-sm ${isLight ? "text-[#6B5B36]" : "text-white/55"}`}>
          {t("worldCommerceStands.jewelryGuestBefore")}{" "}
          <Link href="/login" className="font-bold text-[#d4af37] underline underline-offset-2">
            {t("worldCommerceStands.jewelrySignIn")}
          </Link>{" "}
          {t("worldCommerceStands.jewelryGuestAfter")}
        </p>
      </NativeCard>
    );
  }

  const muted = isLight ? "text-[#6B5B36]" : "text-white/50";
  const strong = isLight ? "text-[#2a1e07]" : "text-white";
  const goldBtn =
    "inline-flex items-center gap-2 rounded-full bg-[#d4af37] px-4 py-2 text-sm font-bold text-black transition hover:scale-105 disabled:opacity-50 bdv-touch-target";
  const inputCls = `w-full rounded-xl border px-3 py-2 text-sm outline-none transition focus:border-[#d4af37] bdv-touch-target ${
    isLight
      ? "border-[#C9A84C]/40 bg-white/60 text-[#2a1e07] placeholder:text-[#6B5B36]/60"
      : "border-white/10 bg-white/5 text-white placeholder:text-white/50"
  }`;
  const optBtn = (active: boolean) =>
    `rounded-xl border px-3 py-2 text-left text-sm font-semibold transition bdv-touch-target ${
      active
        ? "border-[#d4af37] bg-[#d4af37]/15 " + strong
        : isLight
          ? "border-[#C9A84C]/30 bg-white/50 text-[#6B5B36] hover:border-[#d4af37]"
          : "border-white/10 bg-white/5 text-white/60 hover:border-[#d4af37]/50"
    }`;

  const onLogoPicked = (f: File | undefined) => {
    if (!f) return;
    if (f.size > 10 * 1024 * 1024) {
      setError(t("worldCommerceStands.jewelryLogoTooBig"));
      return;
    }
    setLogoFile(f);
    setLogoPreview(URL.createObjectURL(f));
    setPreviewUrl(null);
    setStlInfo(null);
    setEstimate(null);
    setError(null);
  };

  const pickHubLogo = async (url: string) => {
    try {
      const res = await fetch(url);
      if (!res.ok) throw new Error("logo");
      const blob = await res.blob();
      onLogoPicked(new File([blob], "logo.png", { type: blob.type || "image/png" }));
    } catch {
      setError(t("worldCommerceStands.jewelryLogoFetchFailed"));
    }
  };

  const buildForm = (): FormData | null => {
    if (!logoFile) return null;
    const fd = new FormData();
    fd.append("logo", logoFile);
    const opts = category === "jewelry" ? jOpts : aOpts;
    for (const [k, v] of jewelryFormFields(category, opts)) fd.append(k, v);
    return fd;
  };

  const generatePreview = async () => {
    const fd = buildForm();
    if (!fd || previewBusy || !catalog) return;
    setPreviewBusy(true);
    setError(null);
    try {
      const res = await confirmedFetch("/api/jewelry/design", {
        method: "POST",
        headers: await authHeaders(),
        overrideCost: catalog.previewCreditCost,
        overrideFeature: "Jewelry Design",
        body: fd,
      });
      if (!res) return; /* declined the confirm — nothing charged */
      const data: unknown = await res.json().catch(() => ({}));
      if (res.status === 402) {
        setError(t("worldCommerceStands.jewelryOutOfBucs"));
        return;
      }
      if (!res.ok) {
        setError(apiErrorMessage(data, t("worldCommerceStands.jewelryPreviewFailed")));
        return;
      }
      const url = parseJewelryDesignUrl(data);
      if (!url) {
        setError(t("worldCommerceStands.jewelryPreviewNoAnswer"));
        return;
      }
      setPreviewUrl(url);
      refreshProfile();
    } catch {
      setError(t("worldCommerceStands.jewelryBenchNoAnswer"));
    } finally {
      setPreviewBusy(false);
    }
  };

  const exportStl = async () => {
    if (!logoFile || stlBusy || category !== "jewelry" || !catalog) return;
    const fd = new FormData();
    fd.append("logo", logoFile);
    for (const [k, v] of jewelryFormFields("jewelry", jOpts)) fd.append(k, v);
    setStlBusy(true);
    setError(null);
    try {
      const res = await confirmedFetch("/api/jewelry/export-stl", {
        method: "POST",
        headers: await authHeaders(),
        overrideCost: catalog.stlCreditCost,
        overrideFeature: "Export Jewelry STL",
        body: fd,
      });
      if (!res) return;
      const data: unknown = await res.json().catch(() => ({}));
      if (res.status === 402) {
        setError(t("worldCommerceStands.jewelryOutOfBucs"));
        return;
      }
      if (!res.ok) {
        setError(apiErrorMessage(data, t("worldCommerceStands.jewelryStlFailed")));
        return;
      }
      const info = parseJewelryStl(data);
      if (!info) {
        setError(t("worldCommerceStands.jewelryStlNoAnswer"));
        return;
      }
      setStlInfo(info);
      refreshProfile();
    } catch {
      setError(t("worldCommerceStands.jewelryBenchNoAnswer"));
    } finally {
      setStlBusy(false);
    }
  };

  const loadEstimate = async () => {
    if (estimateBusy) return;
    setEstimateBusy(true);
    setError(null);
    try {
      const res = await fetch("/api/jewelry/estimate", {
        method: "POST",
        headers: { "Content-Type": "application/json", ...(await authHeaders()) },
        body: JSON.stringify(
          buildJewelryEstimatePayload({
            category,
            opts: category === "jewelry" ? jOpts : aOpts,
            weightG: stlInfo?.weightG,
            qty,
          }),
        ),
      });
      const data: unknown = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error("estimate");
      const parsed = parseJewelryEstimate(data);
      if (!parsed) throw new Error("estimate");
      setEstimate(parsed);
    } catch {
      setError(t("worldCommerceStands.jewelryEstimateFailed"));
    } finally {
      setEstimateBusy(false);
    }
  };

  const sendConsult = async () => {
    const msg = consultInput.trim();
    if (!msg || consultBusy || !catalog) return;
    setConsultInput("");
    const history = consultMsgs;
    setConsultMsgs((m) => [...m, { role: "user", content: msg }]);
    setConsultBusy(true);
    try {
      const res = await confirmedFetch("/api/jewelry/consult", {
        method: "POST",
        headers: { "Content-Type": "application/json", ...(await authHeaders()) },
        overrideCost: catalog.consultCreditCost,
        overrideFeature: "Jewelry Consult",
        body: JSON.stringify(
          buildJewelryConsultPayload({ message: msg, history, category, jewelry: jOpts, apparel: aOpts }),
        ),
      });
      if (!res) {
        setConsultMsgs((m) => m.slice(0, -1));
        setConsultInput(msg);
        return;
      }
      const data: unknown = await res.json().catch(() => ({}));
      if (res.status === 402) {
        setConsultMsgs((m) => [...m, { role: "assistant", content: t("worldCommerceStands.jewelryConsultOutOfBucs") }]);
        return;
      }
      if (!res.ok) throw new Error("consult");
      const reply = parseJewelryConsultReply(data);
      setConsultMsgs((m) => [...m, { role: "assistant", content: reply ?? t("worldCommerceStands.jewelryConsultFallback") }]);
      refreshProfile();
    } catch {
      setConsultMsgs((m) => [...m, { role: "assistant", content: t("worldCommerceStands.jewelryConsultNoAnswer") }]);
    } finally {
      setConsultBusy(false);
    }
  };

  const handToShop = () => {
    try {
      localStorage.setItem(
        JEWELRY_HANDOFF_KEY,
        JSON.stringify(buildJewelryShopHandoff({ category, jewelry: jOpts, apparel: aOpts, estimate, at: Date.now() })),
      );
    } catch {
      /* storage unavailable — the shop still opens */
    }
  };

  return (
    <div className="space-y-3" data-testid="world-jewelry-bench">
      {catalogState === "loading" ? (
        <NativeCard isLight={isLight} title={t("worldCommerceStands.jewelryBenchTitle")}>
          <NativeLoadingState isLight={isLight} message={t("worldCommerceStands.jewelryLoading")} />
        </NativeCard>
      ) : catalogState === "failed" || !catalog ? (
        <NativeCard isLight={isLight} title={t("worldCommerceStands.jewelryBenchTitle")}>
          <NativeErrorState
            isLight={isLight}
            message={t("worldCommerceStands.jewelryFailed")}
            onRetry={() => setCatalogTick((n) => n + 1)}
          />
        </NativeCard>
      ) : (
        <>
          {error ? (
            <p role="alert" className="px-1 text-xs font-semibold text-red-400" data-testid="world-jewelry-error">{error}</p>
          ) : null}

          <NativeCard isLight={isLight} title={t("worldCommerceStands.jewelryStep1Title")}>
            <div className="space-y-3">
              <button
                type="button"
                onClick={() => fileRef.current?.click()}
                className="flex w-full flex-col items-center justify-center gap-2 rounded-2xl border-2 border-dashed border-[#d4af37]/40 bg-[#d4af37]/5 px-4 py-6 transition hover:border-[#d4af37]"
              >
                {logoPreview ? (
                  <img src={logoPreview} alt={t("worldCommerceStands.jewelryLogoAlt")} className="max-h-36 object-contain" />
                ) : (
                  <>
                    <Upload className="h-8 w-8 text-[#d4af37]" />
                    <span className={`text-sm ${strong}`}>{t("worldCommerceStands.jewelryUploadLogo")}</span>
                    <span className={`text-xs ${muted}`}>{t("worldCommerceStands.jewelryUploadFormats")}</span>
                  </>
                )}
              </button>
              <input
                ref={fileRef}
                type="file"
                accept="image/png,image/jpeg,image/webp"
                className="hidden"
                data-testid="world-jewelry-logo-upload"
                onChange={(e) => onLogoPicked(e.target.files?.[0])}
              />
              {hubLogos.length > 0 && !logoPreview ? (
                <div>
                  <p className={`mb-2 text-[11px] font-bold uppercase tracking-wider ${muted}`}>{t("worldCommerceStands.jewelryUseMadeLogo")}</p>
                  <div className="flex flex-wrap gap-2">
                    {hubLogos.slice(0, 6).map((l) => (
                      <button key={l.id} type="button" onClick={() => void pickHubLogo(l.url)} className="h-14 w-14 overflow-hidden rounded-xl border border-[#d4af37]/40 transition hover:border-[#d4af37]" title={l.label}>
                        <img loading="lazy" src={l.url} alt={l.label} className="h-full w-full object-cover" />
                      </button>
                    ))}
                  </div>
                </div>
              ) : null}
              <div className="grid grid-cols-2 gap-2">
                <button type="button" onClick={() => setCategory("jewelry")} className={`${optBtn(category === "jewelry")} text-center`} data-testid="world-jewelry-category-jewelry">
                  <Gem className="mx-auto mb-1 h-5 w-5 text-[#d4af37]" /> {t("worldCommerceStands.jewelryCategoryJewelry")}
                </button>
                <button type="button" onClick={() => setCategory("apparel")} className={`${optBtn(category === "apparel")} text-center`} data-testid="world-jewelry-category-apparel">
                  <Shirt className="mx-auto mb-1 h-5 w-5 text-[#d4af37]" /> {t("worldCommerceStands.jewelryCategoryApparel")}
                </button>
              </div>
            </div>
          </NativeCard>

          <NativeCard isLight={isLight} title={t("worldCommerceStands.jewelryStep2Title")}>
            {category === "jewelry" ? (
              <div className="space-y-3" data-testid="world-jewelry-design-jewelry">
                {([
                  ["pieces", t("worldCommerceStands.jewelryPiece"), jOpts.piece, (v: string) => setJOpts({ ...jOpts, piece: v })],
                  ["metals", t("worldCommerceStands.jewelryMetal"), jOpts.metal, (v: string) => setJOpts({ ...jOpts, metal: v })],
                  ["stones", t("worldCommerceStands.jewelryStones"), jOpts.stone, (v: string) => setJOpts({ ...jOpts, stone: v })],
                  ["styles", t("worldCommerceStands.jewelryStyle"), jOpts.style, (v: string) => setJOpts({ ...jOpts, style: v })],
                ] as const).map(([list, label, value, set]) => (
                  <div key={list}>
                    <p className={`mb-1.5 text-[11px] font-bold uppercase tracking-wider ${muted}`}>{label}</p>
                    <div className="flex flex-wrap gap-1.5">
                      {catalog[list].map((o) => (
                        <button key={o.key} type="button" onClick={() => set(o.key)} className={optBtn(value === o.key)}>{o.label}</button>
                      ))}
                    </div>
                  </div>
                ))}
                <label className="flex items-center justify-between gap-3 rounded-xl border border-[#d4af37]/25 px-3 py-2 bdv-touch-target">
                  <span className={`inline-flex items-center gap-2 text-sm font-semibold ${strong}`}>
                    <Nfc className="h-4 w-4 text-[#d4af37]" /> {t("worldCommerceStands.jewelryNfcPocket")}
                  </span>
                  <input type="checkbox" checked={jOpts.nfc} onChange={(e) => setJOpts({ ...jOpts, nfc: e.target.checked })} className="h-5 w-5 accent-[#d4af37]" />
                </label>
                {jOpts.nfc ? (
                  <input aria-label={t("worldCommerceStands.jewelryNfcLinkAria")} className={inputCls} value={jOpts.nfcUrl} onChange={(e) => setJOpts({ ...jOpts, nfcUrl: e.target.value })} placeholder={t("worldCommerceStands.jewelryNfcLinkPlaceholder")} />
                ) : null}
                <textarea aria-label={t("worldCommerceStands.jewelryNotesAria")} className={inputCls} rows={2} value={jOpts.notes} onChange={(e) => setJOpts({ ...jOpts, notes: e.target.value })} placeholder={t("worldCommerceStands.jewelryNotesPlaceholder")} />
              </div>
            ) : (
              <div className="space-y-3" data-testid="world-jewelry-design-apparel">
                {([
                  ["apparel", t("worldCommerceStands.jewelryGarment"), aOpts.product, (v: string) => setAOpts({ ...aOpts, product: v })],
                  ["decoMethods", t("worldCommerceStands.jewelryDecoration"), aOpts.deco, (v: string) => setAOpts({ ...aOpts, deco: v })],
                ] as const).map(([list, label, value, set]) => (
                  <div key={list}>
                    <p className={`mb-1.5 text-[11px] font-bold uppercase tracking-wider ${muted}`}>{label}</p>
                    <div className="flex flex-wrap gap-1.5">
                      {catalog[list].map((o) => (
                        <button key={o.key} type="button" onClick={() => set(o.key)} className={optBtn(value === o.key)}>{o.label}</button>
                      ))}
                    </div>
                  </div>
                ))}
                <div className="grid gap-2 sm:grid-cols-2">
                  <input aria-label={t("worldCommerceStands.jewelryColorAria")} className={inputCls} value={aOpts.color} onChange={(e) => setAOpts({ ...aOpts, color: e.target.value })} placeholder={t("worldCommerceStands.jewelryColorPlaceholder")} />
                  <label className="block">
                    <span className={`mb-1 block text-[11px] font-bold uppercase tracking-wider ${muted}`}>{t("worldCommerceStands.jewelryUnitsLabel")}</span>
                    <input aria-label={t("worldCommerceStands.jewelryUnitsAria")} type="number" min={1} max={1000} className={inputCls} value={qty} onChange={(e) => setQty(Math.max(1, Math.min(1000, Number(e.target.value) || 1)))} />
                  </label>
                </div>
                <textarea aria-label={t("worldCommerceStands.jewelryNotesAria")} className={inputCls} rows={2} value={aOpts.notes} onChange={(e) => setAOpts({ ...aOpts, notes: e.target.value })} placeholder={t("worldCommerceStands.jewelryNotesPlaceholder")} />
              </div>
            )}
          </NativeCard>

          <NativeCard isLight={isLight} title={t("worldCommerceStands.jewelryStep3Title")}>
            <div className="space-y-3">
              <div className="flex aspect-video w-full items-center justify-center overflow-hidden rounded-2xl border border-[#d4af37]/30 bg-black/60">
                {previewBusy ? (
                  <span className="inline-flex items-center gap-2 text-sm text-[#e8c86a]"><Loader2 className="h-5 w-5 animate-spin" /> {t("worldCommerceStands.jewelryCastingPreview")}</span>
                ) : previewUrl ? (
                  <img src={previewUrl} alt={t("worldCommerceStands.jewelryPreviewAlt")} className="h-full w-full object-cover" />
                ) : (
                  <p className={`px-6 text-center text-sm ${muted}`}>{t("worldCommerceStands.jewelryPreviewEmpty")}</p>
                )}
              </div>
              <div className="flex flex-wrap gap-2">
                <button type="button" data-testid="world-jewelry-preview" onClick={() => void generatePreview()} disabled={previewBusy || !logoFile} className={goldBtn}>
                  <Sparkles className="h-4 w-4" /> {previewBusy ? t("worldCommerceStands.jewelryCasting") : t("worldCommerceStands.jewelryPreviewCost", { action: previewUrl ? t("worldCommerceStands.jewelryRegenerate") : t("worldCommerceStands.jewelryGenerate"), cost: catalog.previewCreditCost })}
                </button>
                {category === "jewelry" ? (
                  <button type="button" data-testid="world-jewelry-stl" onClick={() => void exportStl()} disabled={stlBusy || !logoFile} className={goldBtn}>
                    <FileBox className="h-4 w-4" /> {stlBusy ? t("worldCommerceStands.jewelryBuilding") : t("worldCommerceStands.jewelryStlCost", { cost: catalog.stlCreditCost })}
                  </button>
                ) : null}
              </div>
              {!logoFile ? <p className={`text-xs ${muted}`}>{t("worldCommerceStands.jewelryNeedLogo")}</p> : null}
              {category === "apparel" && previewUrl ? (
                <a href={previewUrl} download="logo-apparel-preview.png" className={goldBtn}>
                  <Download className="h-4 w-4" /> {t("worldCommerceStands.jewelryDownloadPrint")}
                </a>
              ) : null}
              {stlInfo ? (
                <div className="rounded-xl border border-[#d4af37]/30 bg-[#d4af37]/5 p-3" data-testid="world-jewelry-stl-info">
                  <p className={`inline-flex items-center gap-2 text-sm font-bold ${strong}`}><CheckCircle2 className="h-4 w-4 text-emerald-400" /> {t("worldCommerceStands.jewelryStlReady")}</p>
                  <p className={`mt-1 text-xs ${muted}`}>
                    {t("worldCommerceStands.jewelryStlInfoLine", { facets: stlInfo.facetCount.toLocaleString(i18n.language), width: stlInfo.widthMm, height: stlInfo.heightMm, weight: stlInfo.weightG, metal: stlInfo.metal.split(" ")[0], pocket: stlInfo.nfcPocket ? t("worldCommerceStands.jewelryPocketCarved") : t("worldCommerceStands.jewelryPocketNotCarved") })}
                  </p>
                  {stlInfo.pieceNote ? <p className={`mt-1 text-xs ${muted}`}>{stlInfo.pieceNote}</p> : null}
                  <a href={stlInfo.url} download="logo-pendant.stl" className={`${goldBtn} mt-2`}>
                    <Download className="h-4 w-4" /> {t("worldCommerceStands.jewelryDownloadStl")}
                  </a>
                </div>
              ) : null}
            </div>
          </NativeCard>

          <NativeCard isLight={isLight} title={t("worldCommerceStands.jewelryStep4Title")}>
            <div className="space-y-3">
              <button type="button" data-testid="world-jewelry-estimate" onClick={() => void loadEstimate()} disabled={estimateBusy} className={goldBtn}>
                <Calculator className="h-4 w-4" /> {estimateBusy ? t("worldCommerceStands.jewelryCrunching") : t("worldCommerceStands.jewelryEstimateFree")}
              </button>
              {estimate ? (
                <div data-testid="world-jewelry-estimate-result">
                  <div className="rounded-xl border border-[#d4af37]/30 bg-[#d4af37]/10 p-4 text-center">
                    <p className={`text-[11px] font-bold uppercase tracking-wider ${muted}`}>{t("worldCommerceStands.jewelryEstimatedTotal")}</p>
                    <p className="mt-1 text-2xl font-black text-[#d4af37]">{money(estimate.totalLowUSD)} – {money(estimate.totalHighUSD)}</p>
                    <p className={`mt-1 text-xs ${muted}`}>
                      {t("worldCommerceStands.jewelryTurnaround", { low: estimate.turnaroundWeeks[0], high: estimate.turnaroundWeeks[1], unitsPart: category === "apparel" ? t("worldCommerceStands.jewelryEstimateUnits", { qty }) : "" })}
                    </p>
                  </div>
                  <div className="mt-2 space-y-1.5">
                    {estimate.lines.map((l) => (
                      <div key={l.label} className={`rounded-xl border px-3 py-2 ${isLight ? "border-[#C9A84C]/30" : "border-white/10"}`}>
                        <p className={`flex items-center justify-between text-sm ${strong}`}><span className="font-semibold">{l.label}</span><span className="font-bold text-[#d4af37]">{money(l.lowUSD)} – {money(l.highUSD)}</span></p>
                        {l.note ? <p className={`mt-0.5 text-xs ${muted}`}>{l.note}</p> : null}
                      </div>
                    ))}
                  </div>
                  {estimate.disclaimer ? <p className="mt-2 rounded-lg border border-amber-500/30 bg-amber-500/10 p-3 text-xs text-amber-200">{estimate.disclaimer}</p> : null}
                  <button type="button" onClick={() => void loadEstimate()} className={`mt-2 inline-flex items-center gap-1.5 text-xs font-bold bdv-touch-target ${strong}`}>
                    <RefreshCw className="h-3.5 w-3.5 text-[#d4af37]" /> {t("worldCommerceStands.jewelryRecalculate")}
                  </button>
                </div>
              ) : null}
            </div>
          </NativeCard>

          <NativeCard isLight={isLight} title={t("worldCommerceStands.jewelryStep5Title")}>
            <div className="space-y-2">
              <p className={`text-sm ${muted}`}>
                {t("worldCommerceStands.jewelryOrderIntro")}
              </p>
              <JewelryOrderFlow
                isLight={isLight}
                studioNote={jewelryStudioNote({ category, jewelry: jOpts, apparel: aOpts, estimate })}
                goldBtn={goldBtn}
                inputCls={inputCls}
                optBtn={optBtn}
              />
              {guideSectionsFor(guide, category).map((s) => (
                <details key={s.title} className={`rounded-xl border ${isLight ? "border-[#C9A84C]/30" : "border-white/10"}`}>
                  <summary className={`cursor-pointer px-3 py-2 text-sm font-semibold ${strong}`}>{s.title}</summary>
                  <p className={`whitespace-pre-line px-3 pb-3 text-sm leading-relaxed ${muted}`}>{s.body}</p>
                </details>
              ))}
              {category === "jewelry" ? (
                <div className="rounded-xl border border-[#d4af37]/25 px-3 py-2">
                  <p className={`inline-flex items-center gap-2 text-sm font-semibold ${strong}`}><Nfc className="h-4 w-4 text-[#d4af37]" /> {t("worldCommerceStands.jewelryNfcSetup")}</p>
                  <ol className={`mt-1 list-decimal space-y-1 pl-5 text-sm ${muted}`}>
                    <li>{t("worldCommerceStands.jewelryNfcStep1", { carvedPart: jOpts.nfc ? t("worldCommerceStands.jewelryNfcCarvedPart") : "" })}</li>
                    <li>{t("worldCommerceStands.jewelryNfcStep2Before")}{jOpts.nfcUrl ? <>{t("worldCommerceStands.jewelryNfcStep2Chosen")}<span className={strong}>{jOpts.nfcUrl}</span></> : t("worldCommerceStands.jewelryNfcStep2Fallback")}.</li>
                    <li>{t("worldCommerceStands.jewelryNfcStep3")}</li>
                    <li>{t("worldCommerceStands.jewelryNfcStep4")}</li>
                  </ol>
                </div>
              ) : null}
              <div className={`border-t pt-3 ${isLight ? "border-[#C9A84C]/30" : "border-white/10"}`}>
                <p className={`text-sm ${muted}`}>
                  {t("worldCommerceStands.jewelryShopIntro")}
                </p>
                <a href={JEWELRY_SHOP_PATH} target="_blank" rel="noreferrer" onClick={handToShop} data-testid="world-jewelry-shop-handoff" className={`${goldBtn} mt-2`}>
                  {t("worldCommerceStands.jewelryCarryToShop")}
                </a>
              </div>
            </div>
          </NativeCard>

          <NativeCard isLight={isLight} title={t("worldCommerceStands.jewelryConsultTitle")}>
            <div className="space-y-2">
              <p className={`text-sm ${muted}`}>
                {t("worldCommerceStands.jewelryConsultIntro", { cost: catalog.consultCreditCost })}
              </p>
              {!consultOpen ? (
                <button type="button" data-testid="world-jewelry-consult-open" onClick={() => setConsultOpen(true)} className={goldBtn}>
                  <MessageCircle className="h-4 w-4" /> {t("worldCommerceStands.jewelryTalkConsultant")}
                </button>
              ) : (
                <div data-testid="world-jewelry-consult">
                  <div className="max-h-64 space-y-2 overflow-y-auto pr-1">
                    {consultMsgs.length === 0 ? (
                      <p className={`text-sm ${muted}`}>{t("worldCommerceStands.jewelryConsultEmpty")}</p>
                    ) : (
                      consultMsgs.map((m, i) => (
                        <div key={i} className={`max-w-[85%] rounded-xl px-3 py-2 text-sm ${m.role === "user" ? "ml-auto bg-[#d4af37]/20 " + strong : isLight ? "bg-[#C9A84C]/10 text-[#2a1e07]" : "bg-white/5 text-white/80"}`}>
                          {m.content}
                        </div>
                      ))
                    )}
                    {consultBusy ? <p className={`inline-flex items-center gap-2 text-sm ${muted}`}><Loader2 className="h-4 w-4 animate-spin" /> {t("worldCommerceStands.jewelryThinking")}</p> : null}
                  </div>
                  <div className="flex gap-2">
                    <input
                      aria-label={t("worldCommerceStands.jewelryConsultAria")}
                      className={inputCls}
                      value={consultInput}
                      onChange={(e) => setConsultInput(e.target.value)}
                      onKeyDown={(e) => { if (e.key === "Enter") void sendConsult(); }}
                      placeholder={t("worldCommerceStands.jewelryConsultPlaceholder")}
                    />
                    <button type="button" data-testid="world-jewelry-consult-send" onClick={() => void sendConsult()} disabled={consultBusy || !consultInput.trim()} className={goldBtn}>
                      {t("worldCommerceStands.jewelryConsultSend", { cost: catalog.consultCreditCost })}
                    </button>
                    <button type="button" aria-label={t("worldCommerceStands.jewelryConsultCloseAria")} onClick={() => setConsultOpen(false)} className="shrink-0 rounded-full border border-white/15 p-2 text-white/50 transition hover:text-white bdv-touch-box">
                      <X className="h-4 w-4" />
                    </button>
                  </div>
                </div>
              )}
            </div>
          </NativeCard>
        </>
      )}
    </div>
  );
}
