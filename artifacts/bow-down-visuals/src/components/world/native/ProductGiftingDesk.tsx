import { useCallback, useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { CheckCircle2, Clock, Gift, Loader2, Send } from "lucide-react";
import { useAuth } from "@/contexts/AuthContext";
import { useConfirmedApi } from "@/hooks/use-confirmed-api";
import { NativeCard } from "@/components/world/native/NativeCard";
import { NativeEmptyState, NativeErrorState, NativeLoadingState } from "@/components/world/native/NativeStates";
import { deskInputCls, useDeskAuthHeaders } from "@/components/world/native/CreateDeskLeaf";
import { apiErrorMessage, plainErrorText } from "@/lib/api-error";
import {
  PRODUCT_GIFTS_MINE_PATH,
  PRODUCT_GIFTS_PURCHASE_PATH,
  buildGiftPurchaseBody,
  giftRecipientReady,
  giftTotalVb,
  parseGiftNote,
  parseGiftableProducts,
  parseProductGiftsMine,
  productGiftClaimPath,
  productGiftResendPath,
  receivedGiftAction,
  sentGiftCanResend,
  storefrontProductsPath,
  type GiftableProduct,
  type ProductGift,
  type ProductGiftsMine,
} from "@/lib/world/product-gifts";

/* ─── Product gifting, in-World (Stack 50 wave 4, B4-11) ─────
   Two desks, one seam (lib/world/product-gifts.ts), mirroring
   the two 2D panels of Wave-4 #45 on their own rails:
   - ProductGiftSendDesk: the storefront product page's
     GiftThisProductPanel ("Send as a gift": recipient, message,
     delivery date; pays the product's real listed price in
     Visual Bucs) as a desk in the World's shop context, stacked
     under the Marketplace stand. The walker names a creator's
     store, picks one of its giftable products from the public
     storefront rail, and sends — through the World's confirmed
     spend seam (confirmedFetch with overrideCost at the exact
     total on the button), because a paid call in-World rides
     the confirmation. Gift cards and services are not offered:
     the panel hides what the server would refuse, and so does
     the picker.
   - ProductGiftsDesk: the Library's GiftsForYou — received
     gifts to claim and sent gifts to re-send — stacked in the
     Library/Purchases area at the My Studio board, directly
     under the Purchases desk it belongs beside.
   This is gifting a PRODUCT — clearly distinct from gift
   CARDS (GiftCardsDesk and its gift-card rails), which are
   stored value for one creator's store; the desks' copy says
   so and neither desk touches the other's rails.
   Honest states throughout: a failed store or gifts read is
   an error + retry, never an invented empty shelf (the World
   desks' standing law, stronger than GiftsForYou's silent
   no-render, governs here). */

const goldBtn =
  "inline-flex items-center gap-1.5 rounded-full bg-[#d4af37] px-3.5 py-1.5 text-xs font-bold text-black transition hover:scale-105 disabled:opacity-50 disabled:hover:scale-100 bdv-touch-target";
const chipBtn = (isLight: boolean) =>
  `inline-flex items-center gap-1.5 rounded-full border px-3 py-1.5 text-xs font-bold transition bdv-touch-target disabled:opacity-50 ${
    isLight ? "border-[#7A5A12]/30 text-[#6B5B36] hover:text-[#2a1e07]" : "border-white/15 text-white/75 hover:text-white"
  }`;

/* ═══ Send: a product as a gift, at the Marketplace ═══════════ */

type StoreState =
  | { kind: "idle" }
  | { kind: "loading" }
  | { kind: "error" }
  | { kind: "ready"; products: GiftableProduct[] };

export function ProductGiftSendDesk({ isLight, isGuest }: { isLight: boolean; isGuest: boolean }) {
  const { t } = useTranslation();
  const { confirmedFetch } = useConfirmedApi();
  const muted = isLight ? "text-[#6B5B36]" : "text-white/50";
  const strong = isLight ? "text-[#2a1e07]" : "text-white";

  const [slug, setSlug] = useState("");
  const [store, setStore] = useState<StoreState>({ kind: "idle" });
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [recipientEmail, setRecipientEmail] = useState("");
  const [giftMessage, setGiftMessage] = useState("");
  const [deliveryDate, setDeliveryDate] = useState("");
  const [quantity, setQuantity] = useState(1);
  const [sending, setSending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [sent, setSent] = useState<string | null>(null);
  const [intentKey, setIntentKey] = useState(
    () => `gift-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`,
  );

  const selected = store.kind === "ready" ? store.products.find((p) => p.id === selectedId) ?? null : null;
  const total = selected ? giftTotalVb(selected, quantity) : 0;

  const loadStore = async () => {
    const name = slug.trim();
    if (!name || store.kind === "loading") return;
    setStore({ kind: "loading" });
    setSelectedId(null);
    setSent(null);
    setError(null);
    try {
      const res = await fetch(storefrontProductsPath(name));
      if (!res.ok) throw new Error(`storefront products ${res.status}`);
      const parsed = parseGiftableProducts(await res.json().catch(() => null));
      if (!parsed) throw new Error("storefront products shape");
      setStore({ kind: "ready", products: parsed });
    } catch {
      setStore({ kind: "error" });
    }
  };

  const sendGift = async () => {
    if (!selected || sending) return;
    setSending(true);
    setError(null);
    try {
      const res = await confirmedFetch(PRODUCT_GIFTS_PURCHASE_PATH, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(
          buildGiftPurchaseBody({
            productId: selected.id,
            recipientEmail,
            giftMessage,
            deliveryDate,
            quantity,
            idempotencyKey: intentKey,
          }),
        ),
        overrideCost: total,
        overrideFeature: "Product Gift",
      });
      /* A cancelled confirmation returns null — the gift simply
         isn't sent, and nothing is an error. */
      if (res === null) return;
      const body = (await res.json().catch(() => ({}))) as Record<string, unknown>;
      if (!res.ok) throw new Error(apiErrorMessage(body, t("worldProductGifts.sendFailed")));
      setSent(parseGiftNote(body) ?? t("worldProductGifts.sentFallback"));
      setIntentKey(`gift-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`);
    } catch (err) {
      setError(plainErrorText(err, t("worldProductGifts.sendFailed")));
    } finally {
      setSending(false);
    }
  };

  return (
    <NativeCard isLight={isLight} title={t("worldProductGifts.sendTitle")}>
      <div className="space-y-3" data-testid="world-product-gift-send">
        <p className={`flex items-start gap-2 text-xs ${muted}`}>
          <Gift className="mt-0.5 h-3.5 w-3.5 shrink-0 text-[#d4af37]" />
          <span>{t("worldProductGifts.sendTagline")}</span>
        </p>

        {isGuest ? (
          <p className={`text-xs ${muted}`} data-testid="world-product-gift-send-signin">
            {t("worldProductGifts.signInNote")}
          </p>
        ) : (
          <>
            <div className="flex gap-2">
              <input
                className={deskInputCls(isLight)}
                value={slug}
                onChange={(e) => setSlug(e.target.value)}
                onKeyDown={(e) => { if (e.key === "Enter") void loadStore(); }}
                placeholder={t("worldProductGifts.slugLabel")}
                aria-label={t("worldProductGifts.slugLabel")}
              />
              <button
                type="button"
                className={goldBtn}
                onClick={() => void loadStore()}
                disabled={store.kind === "loading" || !slug.trim()}
              >
                {store.kind === "loading" ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : null}
                {t("worldProductGifts.loadStoreButton")}
              </button>
            </div>

            {store.kind === "loading" ? (
              <NativeLoadingState isLight={isLight} message={t("worldProductGifts.storeLoading")} />
            ) : store.kind === "error" ? (
              <div data-testid="world-product-gift-send-store-failed">
                <NativeErrorState
                  isLight={isLight}
                  title={t("worldProductGifts.storeFailedTitle")}
                  message={t("worldProductGifts.storeFailedMessage")}
                  onRetry={() => void loadStore()}
                />
              </div>
            ) : store.kind === "ready" ? (
              store.products.length === 0 ? (
                <NativeEmptyState isLight={isLight} message={t("worldProductGifts.storeEmpty")} />
              ) : sent ? (
                <p className={`flex items-start gap-2 text-sm ${strong}`} role="status" data-testid="world-product-gift-sent">
                  <CheckCircle2 className="mt-0.5 h-4 w-4 shrink-0 text-emerald-500" /> {sent}
                </p>
              ) : (
                <div className="space-y-3">
                  <p className={`text-xs font-black uppercase tracking-[0.12em] ${muted}`}>
                    {t("worldProductGifts.productsHeading")}
                  </p>
                  <div className="flex flex-wrap gap-1.5">
                    {store.products.map((p) => (
                      <button
                        key={p.id}
                        type="button"
                        data-testid="world-product-gift-product"
                        aria-pressed={selectedId === p.id}
                        className={chipBtn(isLight) + (selectedId === p.id ? " border-[#d4af37] bg-[#d4af37]/15" : "")}
                        onClick={() => { setSelectedId(p.id); setSent(null); setError(null); }}
                      >
                        {p.title} · ${(p.priceCents / 100).toFixed(2)}
                      </button>
                    ))}
                  </div>

                  {selected ? (
                    <div className="space-y-3" data-testid="world-product-gift-form">
                      <div>
                        <label className={`mb-1 block text-xs font-semibold uppercase tracking-wide ${muted}`} htmlFor="world-gift-recipient-email">
                          {t("worldProductGifts.recipientLabel")}
                        </label>
                        <input
                          id="world-gift-recipient-email"
                          type="email"
                          value={recipientEmail}
                          onChange={(e) => setRecipientEmail(e.target.value)}
                          placeholder={t("worldProductGifts.recipientPlaceholder")}
                          className={deskInputCls(isLight)}
                        />
                      </div>
                      <div>
                        <label className={`mb-1 block text-xs font-semibold uppercase tracking-wide ${muted}`} htmlFor="world-gift-message">
                          {t("worldProductGifts.messageLabel")}
                        </label>
                        <textarea
                          id="world-gift-message"
                          value={giftMessage}
                          onChange={(e) => setGiftMessage(e.target.value)}
                          maxLength={500}
                          rows={2}
                          placeholder={t("worldProductGifts.messagePlaceholder")}
                          className={deskInputCls(isLight)}
                        />
                      </div>
                      <div className="flex flex-wrap gap-3">
                        <div className="min-w-40 flex-1">
                          <label className={`mb-1 block text-xs font-semibold uppercase tracking-wide ${muted}`} htmlFor="world-gift-delivery-date">
                            {t("worldProductGifts.deliveryLabel")}
                          </label>
                          <input
                            id="world-gift-delivery-date"
                            type="date"
                            value={deliveryDate}
                            onChange={(e) => setDeliveryDate(e.target.value)}
                            className={deskInputCls(isLight)}
                          />
                        </div>
                        <div>
                          <label className={`mb-1 block text-xs font-semibold uppercase tracking-wide ${muted}`} htmlFor="world-gift-qty">
                            {t("worldProductGifts.qtyLabel")}
                          </label>
                          <input
                            id="world-gift-qty"
                            type="number"
                            min={1}
                            max={99}
                            value={quantity}
                            onChange={(e) => setQuantity(Math.max(1, Math.min(99, Number(e.target.value) || 1)))}
                            className={deskInputCls(isLight)}
                          />
                        </div>
                      </div>
                      <p className={`text-xs ${muted}`}>
                        {t("worldProductGifts.priceLine", {
                          total: total.toLocaleString(),
                          price: (selected.priceCents / 100).toFixed(2),
                        })}
                      </p>
                      {error ? <p role="alert" className="text-sm font-semibold text-red-400">{error}</p> : null}
                      <button
                        type="button"
                        data-testid="world-product-gift-send-button"
                        onClick={() => void sendGift()}
                        disabled={sending || !giftRecipientReady(recipientEmail)}
                        className={`${goldBtn} w-full justify-center`}
                      >
                        {sending ? <Loader2 className="h-4 w-4 animate-spin" /> : <Gift className="h-4 w-4" />}
                        {t("worldProductGifts.sendButton", { total: total.toLocaleString() })}
                      </button>
                    </div>
                  ) : null}
                </div>
              )
            ) : null}
          </>
        )}
      </div>
    </NativeCard>
  );
}

/* ═══ Claim: gifts for you, in the Library/Purchases area ═════ */

type MineState = { kind: "loading" } | { kind: "error" } | { kind: "ready"; mine: ProductGiftsMine };

export function ProductGiftsDesk({ isLight }: { isLight: boolean }) {
  const { t, i18n } = useTranslation();
  const { user } = useAuth();
  const deskHeaders = useDeskAuthHeaders();
  const [state, setState] = useState<MineState>({ kind: "loading" });
  const [busyId, setBusyId] = useState<string | null>(null);
  const [note, setNote] = useState<string | null>(null);

  const muted = isLight ? "text-[#6B5B36]" : "text-white/50";
  const strong = isLight ? "text-[#2a1e07]" : "text-white";

  const load = useCallback(async () => {
    setState({ kind: "loading" });
    try {
      const res = await fetch(PRODUCT_GIFTS_MINE_PATH, { headers: await deskHeaders() });
      if (!res.ok) throw new Error(`product-gifts mine ${res.status}`);
      const parsed = parseProductGiftsMine(await res.json().catch(() => null));
      if (!parsed) throw new Error("product-gifts shape");
      setState({ kind: "ready", mine: parsed });
    } catch {
      setState({ kind: "error" });
    }
  }, [deskHeaders]);

  useEffect(() => {
    if (!user) return;
    void load();
  }, [user, load]);

  if (!user) return null;

  const act = async (id: string, action: "claim" | "resend") => {
    if (busyId) return;
    setBusyId(id);
    setNote(null);
    try {
      const res = await fetch(action === "claim" ? productGiftClaimPath(id) : productGiftResendPath(id), {
        method: "POST",
        headers: { "Content-Type": "application/json", ...(await deskHeaders()) },
        body: "{}",
      });
      const body = (await res.json().catch(() => ({}))) as Record<string, unknown>;
      if (!res.ok) throw new Error(apiErrorMessage(body, t("worldProductGifts.actionFailed")));
      setNote(
        parseGiftNote(body) ??
          (action === "claim" ? t("worldProductGifts.claimedNote") : t("worldProductGifts.resentNote")),
      );
      await load();
    } catch (err) {
      setNote(plainErrorText(err, t("worldProductGifts.actionFailed")));
    } finally {
      setBusyId(null);
    }
  };

  const giftRow = (g: ProductGift, mode: "received" | "sent") => {
    const action = receivedGiftAction(g);
    return (
      <li
        key={g.id}
        data-testid={mode === "received" ? "world-product-gifts-received-row" : "world-product-gifts-sent-row"}
        className={`flex flex-wrap items-center gap-3 rounded-xl border px-3 py-2.5 ${
          isLight ? "border-[#C9A84C]/40 bg-white/50" : "border-white/10 bg-white/5"
        }`}
      >
        <Gift className="h-5 w-5 shrink-0 text-[#d4af37]" />
        <div className="min-w-0 flex-1">
          <p className={`truncate text-sm font-bold ${strong}`}>{g.productTitle}</p>
          <p className={`text-xs ${muted}`}>
            {g.storeName ? `${t("worldProductGifts.fromStore", { name: g.storeName })} · ` : ""}
            {t("worldProductGifts.worthLine", { amount: (g.amountCents / 100).toFixed(2) })}
            {g.status === "scheduled" && g.deliveryAt
              ? ` · ${t("worldProductGifts.landsLine", { date: new Date(g.deliveryAt).toLocaleDateString(i18n.language) })}`
              : ""}
            {g.status === "awaiting_claim" && g.claimableCents > 0
              ? ` · ${t("worldProductGifts.heldLine", { amount: (g.claimableCents / 100).toFixed(2) })}`
              : ""}
          </p>
          {g.giftMessage ? <p className={`mt-0.5 text-xs italic ${muted}`}>“{g.giftMessage}”</p> : null}
        </div>
        {mode === "received" && action === "claim" ? (
          <button
            type="button"
            data-testid="world-product-gifts-claim"
            onClick={() => void act(g.id, "claim")}
            disabled={busyId === g.id}
            className={goldBtn}
          >
            {busyId === g.id ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <CheckCircle2 className="h-3.5 w-3.5" />}
            {t("worldProductGifts.claimButton")}
          </button>
        ) : mode === "received" && action === "scheduled" ? (
          <span className={`inline-flex shrink-0 items-center gap-1 text-xs ${muted}`}>
            <Clock className="h-3.5 w-3.5" /> {t("worldProductGifts.scheduledBadge")}
          </span>
        ) : mode === "received" ? (
          <span className="inline-flex shrink-0 items-center gap-1 text-xs font-semibold text-emerald-500">
            <CheckCircle2 className="h-4 w-4" /> {t("worldProductGifts.claimedBadge")}
          </span>
        ) : sentGiftCanResend(g) ? (
          <button
            type="button"
            data-testid="world-product-gifts-resend"
            onClick={() => void act(g.id, "resend")}
            disabled={busyId === g.id}
            className={chipBtn(isLight)}
          >
            {busyId === g.id ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Send className="h-3.5 w-3.5" />}
            {g.resendCount > 0
              ? t("worldProductGifts.resendButtonWithCount", { count: g.resendCount })
              : t("worldProductGifts.resendButton")}
          </button>
        ) : (
          <span className="inline-flex shrink-0 items-center gap-1 text-xs font-semibold text-emerald-500">
            <CheckCircle2 className="h-4 w-4" /> {t("worldProductGifts.claimedBadge")}
          </span>
        )}
      </li>
    );
  };

  const mine = state.kind === "ready" ? state.mine : null;
  const isEmpty = mine !== null && mine.received.length === 0 && mine.sent.length === 0;

  return (
    <NativeCard isLight={isLight} title={t("worldProductGifts.deskTitle")}>
      <div className="space-y-3" data-testid="world-product-gifts">
        <p className={`flex items-start gap-2 text-xs ${muted}`}>
          <Gift className="mt-0.5 h-3.5 w-3.5 shrink-0 text-[#d4af37]" />
          <span>{t("worldProductGifts.tagline")}</span>
        </p>
        {note ? (
          <p className={`text-xs font-semibold ${isLight ? "text-[#92600a]" : "text-amber-200"}`} role="status">
            {note}
          </p>
        ) : null}

        {state.kind === "loading" ? (
          <NativeLoadingState isLight={isLight} message={t("worldProductGifts.loading")} />
        ) : state.kind === "error" ? (
          <div data-testid="world-product-gifts-failed">
            <NativeErrorState
              isLight={isLight}
              title={t("worldProductGifts.loadFailedTitle")}
              message={t("worldProductGifts.loadFailedMessage")}
              onRetry={() => void load()}
            />
          </div>
        ) : isEmpty ? (
          <NativeEmptyState isLight={isLight} message={t("worldProductGifts.emptyMessage")} />
        ) : mine ? (
          <div className="space-y-4">
            {mine.received.length > 0 ? (
              <div className="space-y-2">
                <p className={`text-xs font-black uppercase tracking-[0.12em] ${muted}`}>
                  {t("worldProductGifts.receivedHeading")}
                </p>
                <ul className="space-y-1.5">{mine.received.map((g) => giftRow(g, "received"))}</ul>
              </div>
            ) : null}
            {mine.sent.length > 0 ? (
              <div className="space-y-2">
                <p className={`text-xs font-black uppercase tracking-[0.12em] ${muted}`}>
                  {t("worldProductGifts.sentHeading")}
                </p>
                <ul className="space-y-1.5">{mine.sent.map((g) => giftRow(g, "sent"))}</ul>
              </div>
            ) : null}
          </div>
        ) : null}
      </div>
    </NativeCard>
  );
}
