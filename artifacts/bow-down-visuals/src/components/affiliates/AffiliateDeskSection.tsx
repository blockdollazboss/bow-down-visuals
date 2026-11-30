import { useCallback, useEffect, useState } from "react";
import { useAuth } from "@/contexts/AuthContext";
import { useTranslation } from "react-i18next";
import {
  normalizeAffiliateCodes,
  normalizeAffiliateDesk,
  normalizeAffiliateOffers,
  type AffiliateCode,
  type AffiliateDesk,
  type AffiliateOffer,
} from "@/lib/affiliate-desk-data";

/**
 * Affiliate program section of the money desk (/earnings) — #16.
 *
 * Two chairs, one ledger (GET /api/affiliates/desk):
 *  - As a CREATOR: who is reselling your products, how many attributed
 *    sales, and how much commission you owe / has been paid. You set the
 *    % per product in the product settings (store dashboard / my shop).
 *  - As an AFFILIATE (fan): the products you're reselling, your share
 *    links, and the commission owed / paid to you.
 *
 * Honesty rules: commission comes out of the SELLER's cut — the platform
 * fee stays 5% and buyers never pay extra. "Owed" is recorded at sale
 * time; "paid" appears only when the existing payout rails settle it.
 * This section loads and fails on its own — it never takes the rest of
 * the earnings page down with it.
 */

const usd = (cents: number) =>
  `$${(cents / 100).toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;

type Desk = AffiliateDesk;
type MyCode = AffiliateCode;
type Offer = AffiliateOffer;

export default function AffiliateDeskSection() {
  const { t } = useTranslation();
  const { getAccessToken } = useAuth();
  const [desk, setDesk] = useState<Desk | null>(null);
  const [codes, setCodes] = useState<MyCode[] | null>(null);
  const [offers, setOffers] = useState<Offer[] | null>(null);
  const [failed, setFailed] = useState(false);
  /* Per-rail sub-load failures (Wave 6, B6-06 — the same fix the
     World desk got, so the surfaces don't diverge): a failed codes
     or offers rail is tracked on its own, so its strip can say so
     instead of the null dressing up as "no codes / no offers"
     while the ledger stands. */
  const [codesFailed, setCodesFailed] = useState(false);
  const [offersFailed, setOffersFailed] = useState(false);
  const [claiming, setClaiming] = useState<string | null>(null);
  const [copied, setCopied] = useState<string | null>(null);
  const [reloadKey, setReloadKey] = useState(0);

  const load = useCallback(async () => {
    const token = await getAccessToken().catch(() => null);
    const headers = { ...(token ? { Authorization: `Bearer ${token}` } : {}) };
    const [d, c, o] = await Promise.all([
      fetch("/api/affiliates/desk", { headers }),
      fetch("/api/affiliates/codes/mine", { headers }),
      fetch("/api/affiliates/offers", { headers }),
    ]);
    if (!d.ok) throw new Error("desk failed");
    const desk = normalizeAffiliateDesk(await d.json());
    if (!desk) throw new Error("desk payload malformed");
    setDesk(desk);
    if (c.ok) setCodes(normalizeAffiliateCodes(await c.json()));
    else setCodesFailed(true);
    if (o.ok) setOffers(normalizeAffiliateOffers(await o.json()));
    else setOffersFailed(true);
  }, [getAccessToken]);

  useEffect(() => {
    let cancelled = false;
    setFailed(false);
    setCodesFailed(false);
    setOffersFailed(false);
    load().catch(() => { if (!cancelled) setFailed(true); });
    return () => { cancelled = true; };
  }, [load, reloadKey]);

  async function claim(offer: Offer) {
    setClaiming(offer.productId);
    try {
      const token = await getAccessToken().catch(() => null);
      const res = await fetch("/api/affiliates/codes", {
        method: "POST",
        headers: { "Content-Type": "application/json", ...(token ? { Authorization: `Bearer ${token}` } : {}) },
        body: JSON.stringify({ surface: offer.surface, productId: offer.productId }),
      });
      if (!res.ok) throw new Error("claim failed");
      setReloadKey((k) => k + 1);
    } catch {
      setFailed(true);
    } finally {
      setClaiming(null);
    }
  }

  function copyLink(code: MyCode) {
    const url = `${window.location.origin}${code.shareLink}`;
    void navigator.clipboard?.writeText(url).catch(() => {});
    setCopied(code.id);
    setTimeout(() => setCopied((c) => (c === code.id ? null : c)), 2000);
  }

  return (
    <div className="mt-4 rounded-xl border border-border bg-card p-5" data-testid="affiliate-desk">
      <div className="flex items-baseline justify-between gap-3">
        <h2 className="text-base font-bold">{t("wave9.affiliateDeskSection.title")}</h2>
        <span className="text-xs text-muted-foreground">{t("wave9.affiliateDeskSection.subtitle")}</span>
      </div>

      {failed ? (
        <div className="mt-3">
          <p className="text-sm text-destructive">{t("wave9.affiliateDeskSection.loadFailed")}</p>
          <button
            type="button"
            className="mt-2 rounded-lg border border-border bg-card px-3 py-1.5 text-sm font-medium"
            onClick={() => setReloadKey((k) => k + 1)}
          >
            {t("wave9.affiliateDeskSection.tryAgain")}
          </button>
        </div>
      ) : !desk ? (
        <p className="mt-3 text-sm text-muted-foreground">{t("wave9.affiliateDeskSection.loading")}</p>
      ) : (
        <>
          <div className="mt-4 grid gap-4 sm:grid-cols-2">
            <div className="rounded-lg border border-border/60 p-4">
              <div className="text-sm font-semibold">{t("wave9.affiliateDeskSection.oweTitle")}</div>
              <div className="mt-1 text-2xl font-bold">{usd(desk.asSeller.totals.owedCents)}</div>
              <div className="mt-1 text-xs text-muted-foreground">
                {t("wave9.affiliateDeskSection.attributedLine", { count: desk.asSeller.totals.salesCount, saleWord: desk.asSeller.totals.salesCount === 1 ? t("wave9.affiliateDeskSection.saleSingular") : t("wave9.affiliateDeskSection.salePlural"), paid: usd(desk.asSeller.totals.paidCents) })}
              </div>
              {desk.asSeller.affiliates.length === 0 ? (
                <p className="mt-3 text-xs text-muted-foreground">
                  {t("wave9.affiliateDeskSection.nobodyReselling")}
                </p>
              ) : (
                <ul className="mt-3 space-y-2">
                  {desk.asSeller.affiliates.map((a) => (
                    <li key={a.code} className="flex items-center justify-between gap-2 text-sm">
                      <span className="min-w-0">
                        <span className="block truncate font-medium">{a.code}</span>
                        <span className="block text-xs text-muted-foreground">{t("wave9.affiliateDeskSection.affiliateSalesLine", { count: a.salesCount, gross: usd(a.grossCents) })}</span>
                      </span>
                      <span className="shrink-0 text-right">
                        <span className="block font-semibold">{t("wave9.affiliateDeskSection.owedLine", { amount: usd(a.owedCents) })}</span>
                        <span className="block text-xs text-muted-foreground">{t("wave9.affiliateDeskSection.paidLine", { amount: usd(a.paidCents) })}</span>
                      </span>
                    </li>
                  ))}
                </ul>
              )}
            </div>

            <div className="rounded-lg border border-border/60 p-4">
              <div className="text-sm font-semibold">{t("wave9.affiliateDeskSection.earnedTitle")}</div>
              <div className="mt-1 text-2xl font-bold">{usd(desk.asAffiliate.totals.owedCents + desk.asAffiliate.totals.paidCents)}</div>
              <div className="mt-1 text-xs text-muted-foreground">
                {t("wave9.affiliateDeskSection.earnedLine", { owed: usd(desk.asAffiliate.totals.owedCents), paid: usd(desk.asAffiliate.totals.paidCents), count: desk.asAffiliate.totals.salesCount })}
              </div>
              {codesFailed ? (
                <div className="mt-3" data-testid="affiliate-codes-error">
                  <p className="text-xs font-semibold text-destructive">
                    {t("wave9.affiliateDeskSection.codesError")}
                  </p>
                  <button
                    type="button"
                    className="mt-2 rounded-lg border border-border px-3 py-1.5 text-xs font-semibold"
                    onClick={() => setReloadKey((k) => k + 1)}
                    data-testid="affiliate-codes-retry"
                  >
                    {t("wave9.affiliateDeskSection.tryAgain")}
                  </button>
                </div>
              ) : codes && codes.length > 0 ? (
                <ul className="mt-3 space-y-2">
                  {codes.map((c) => (
                    <li key={c.id} className="flex items-center justify-between gap-2 text-sm">
                      <span className="min-w-0">
                        <span className="block truncate font-medium">{c.productTitle || c.code}</span>
                        <span className="block truncate text-xs text-muted-foreground">{t("wave9.affiliateDeskSection.codeLine", { link: c.shareLink, count: c.salesCount, owed: usd(c.owedCents) })}</span>
                      </span>
                      <button
                        type="button"
                        className="shrink-0 rounded-lg border border-border px-3 py-1.5 text-xs font-semibold"
                        onClick={() => copyLink(c)}
                      >
                        {copied === c.id ? t("wave9.affiliateDeskSection.copied") : t("wave9.affiliateDeskSection.copyLink")}
                      </button>
                    </li>
                  ))}
                </ul>
              ) : (
                <p className="mt-3 text-xs text-muted-foreground">{t("wave9.affiliateDeskSection.noCodes")}</p>
              )}
            </div>
          </div>

          {offersFailed && (
            <div className="mt-4" data-testid="affiliate-offers-error">
              <div className="text-sm font-semibold">{t("wave9.affiliateDeskSection.openToAffiliates")}</div>
              <p className="mt-2 text-xs font-semibold text-destructive">
                {t("wave9.affiliateDeskSection.offersError")}
              </p>
              <button
                type="button"
                className="mt-2 rounded-lg border border-border px-3 py-1.5 text-xs font-semibold"
                onClick={() => setReloadKey((k) => k + 1)}
                data-testid="affiliate-offers-retry"
              >
                {t("wave9.affiliateDeskSection.tryAgain")}
              </button>
            </div>
          )}

          {offers && offers.length > 0 && (
            <div className="mt-4">
              <div className="text-sm font-semibold">{t("wave9.affiliateDeskSection.openToAffiliates")}</div>
              <ul className="mt-2 divide-y divide-border/60">
                {offers.map((o) => (
                    <li key={`${o.surface}:${o.productId}`} className="flex items-center justify-between gap-3 py-2 text-sm">
                      <span className="min-w-0">
                        <span className="block truncate font-medium">{o.title}</span>
                        <span className="block text-xs text-muted-foreground">{t("wave9.affiliateDeskSection.offerLine", { seller: o.sellerName, price: o.price, pct: o.commissionPct })}</span>
                      </span>
                      <button
                        type="button"
                        disabled={claiming === o.productId}
                        className="shrink-0 rounded-full bg-amber-400 px-4 py-1.5 text-xs font-bold text-black transition hover:scale-105 disabled:opacity-50"
                        onClick={() => claim(o)}
                      >
                        {claiming === o.productId ? t("wave9.affiliateDeskSection.gettingLink") : t("wave9.affiliateDeskSection.getMyLink")}
                      </button>
                    </li>
                ))}
              </ul>
            </div>
          )}

          <p className="mt-4 text-xs text-muted-foreground">{desk.note}</p>
        </>
      )}
    </div>
  );
}
