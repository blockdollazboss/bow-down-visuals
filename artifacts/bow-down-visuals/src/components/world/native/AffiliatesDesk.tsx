import { useCallback, useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { Check, Copy, Handshake } from "lucide-react";
import { NativeCard } from "@/components/world/native/NativeCard";
import {
  NativeErrorState,
  NativeLoadingState,
} from "@/components/world/native/NativeStates";
import { useDeskAuthHeaders } from "@/components/world/native/CreateDeskLeaf";
import {
  AFFILIATES_CLAIM_PATH,
  AFFILIATES_CODES_PATH,
  AFFILIATES_DESK_PATH,
  AFFILIATES_OFFERS_PATH,
  affiliateEarnedTotalCents,
  affiliateShareUrl,
  affiliateUsd,
  buildAffiliateClaimBody,
  normalizeAffiliateCodes,
  normalizeAffiliateDesk,
  normalizeAffiliateOffers,
  type AffiliateCode,
  type AffiliateDesk,
  type AffiliateOffer,
} from "@/lib/world/affiliates-desk";

/* ─── The Affiliate desk, in-World (Stack 50 Wave 5, B5-08) ────────
   The earnings page's AffiliateDeskSection, whole, at the Get
   Paid room: it renders inside the EarningsBoard beside the
   PayoutDesk (the board already pitches guests, so the desk is
   members-only by construction), on the section's own rails via
   the seam (lib/world/affiliates-desk) and its own payload
   guards (lib/affiliate-desk-data).
   Two chairs, one ledger:
    - As a CREATOR: who is reselling your products, attributed
      sales, commission owed / already paid.
    - As an AFFILIATE: offers to claim, your codes/share links,
      commission owed / paid to you.
   The load fails on its own — an honest error + retry that never
   takes the rest of the board down, exactly as the section
   promises on the page. Claiming is a free rail (no charge, no
   CreditConfirm); a failed claim names itself inline and the
   ledger stays standing. The codes/offers sub-loads fail on
   their own too (Wave 6, B6-06): a failed strip shows its own
   error + retry while the ledger stands — never a false
   "no codes / no offers". */

const chipBtn = (isLight: boolean) =>
  `inline-flex items-center gap-1.5 rounded-full border px-3 py-1.5 text-xs font-bold transition bdv-touch-target disabled:opacity-50 ${
    isLight
      ? "border-[#7A5A12]/30 text-[#6B5B36] hover:text-[#2a1e07]"
      : "border-white/15 text-white/75 hover:text-white"
  }`;

export function AffiliatesDesk({ isLight }: { isLight: boolean }) {
  const { t } = useTranslation();
  const authHeaders = useDeskAuthHeaders();
  const muted = isLight ? "text-[#6B5B36]" : "text-white/50";
  const strong = isLight ? "text-[#2a1e07]" : "text-white";

  const [desk, setDesk] = useState<AffiliateDesk | null>(null);
  const [codes, setCodes] = useState<AffiliateCode[] | null>(null);
  const [offers, setOffers] = useState<AffiliateOffer[] | null>(null);
  const [failed, setFailed] = useState(false);
  /* Per-rail sub-load failures (Wave 6, B6-06): a failed codes or
     offers rail is tracked on its own, so its strip can say so —
     the null it leaves behind must never dress up as "no codes /
     no offers" while the ledger stands. */
  const [codesFailed, setCodesFailed] = useState(false);
  const [offersFailed, setOffersFailed] = useState(false);
  const [claiming, setClaiming] = useState<string | null>(null);
  const [claimFailed, setClaimFailed] = useState(false);
  const [copied, setCopied] = useState<string | null>(null);
  const [tick, setTick] = useState(0);

  const load = useCallback(async () => {
    const headers = await authHeaders();
    const [d, c, o] = await Promise.all([
      fetch(AFFILIATES_DESK_PATH, { headers }),
      fetch(AFFILIATES_CODES_PATH, { headers }),
      fetch(AFFILIATES_OFFERS_PATH, { headers }),
    ]);
    if (!d.ok) throw new Error("desk failed");
    const parsed = normalizeAffiliateDesk(await d.json());
    if (!parsed) throw new Error("desk payload malformed");
    setDesk(parsed);
    if (c.ok) setCodes(normalizeAffiliateCodes(await c.json()));
    else setCodesFailed(true);
    if (o.ok) setOffers(normalizeAffiliateOffers(await o.json()));
    else setOffersFailed(true);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    let cancelled = false;
    setFailed(false);
    setCodesFailed(false);
    setOffersFailed(false);
    load().catch(() => { if (!cancelled) setFailed(true); });
    return () => { cancelled = true; };
  }, [load, tick]);

  async function claim(offer: AffiliateOffer) {
    setClaiming(offer.productId);
    setClaimFailed(false);
    try {
      const res = await fetch(AFFILIATES_CLAIM_PATH, {
        method: "POST",
        headers: { "Content-Type": "application/json", ...(await authHeaders()) },
        body: JSON.stringify(buildAffiliateClaimBody(offer)),
      });
      if (!res.ok) throw new Error("claim failed");
      setTick((n) => n + 1);
    } catch {
      setClaimFailed(true);
    } finally {
      setClaiming(null);
    }
  }

  function copyLink(code: AffiliateCode) {
    void navigator.clipboard
      ?.writeText(affiliateShareUrl(window.location.origin, code.shareLink))
      .catch(() => {});
    setCopied(code.id);
    setTimeout(() => setCopied((c) => (c === code.id ? null : c)), 2000);
  }

  const chairCls = `rounded-xl border p-3 ${
    isLight ? "border-[#C9A84C]/40 bg-white/50" : "border-white/10 bg-white/5"
  }`;

  return (
    <NativeCard isLight={isLight} title={t("worldAffiliatesDesk.title")}>
      <div data-testid="world-affiliates-desk" className="space-y-3">
        <p className={`-mt-1 inline-flex items-center gap-1.5 text-xs ${muted}`}>
          <Handshake className="h-3.5 w-3.5 text-[#d4af37]" />
          {t("worldAffiliatesDesk.subtitle")}
        </p>

        {failed ? (
          <NativeErrorState
            isLight={isLight}
            title={t("worldAffiliatesDesk.title")}
            message={t("worldAffiliatesDesk.loadError")}
            onRetry={() => setTick((n) => n + 1)}
          />
        ) : !desk ? (
          <NativeLoadingState isLight={isLight} message={t("worldAffiliatesDesk.loading")} />
        ) : (
          <>
            <div className="grid gap-3 sm:grid-cols-2">
              <div className={chairCls}>
                <div className={`text-sm font-semibold ${strong}`}>{t("worldAffiliatesDesk.oweTitle")}</div>
                <div className={`mt-1 text-2xl font-bold ${strong}`}>{affiliateUsd(desk.asSeller.totals.owedCents)}</div>
                <div className={`mt-1 text-xs ${muted}`}>
                  {desk.asSeller.totals.salesCount === 1
                    ? t("worldAffiliatesDesk.sellerLineOne", { paid: affiliateUsd(desk.asSeller.totals.paidCents) })
                    : t("worldAffiliatesDesk.sellerLineMany", {
                        count: desk.asSeller.totals.salesCount,
                        paid: affiliateUsd(desk.asSeller.totals.paidCents),
                      })}
                </div>
                {desk.asSeller.affiliates.length === 0 ? (
                  <p className={`mt-3 text-xs ${muted}`}>{t("worldAffiliatesDesk.sellerEmpty")}</p>
                ) : (
                  <ul className="mt-3 space-y-2">
                    {desk.asSeller.affiliates.map((a) => (
                      <li key={a.code} className="flex items-center justify-between gap-2 text-sm">
                        <span className="min-w-0">
                          <span className={`block truncate font-medium ${strong}`}>{a.code}</span>
                          <span className={`block text-xs ${muted}`}>
                            {a.salesCount === 1
                              ? t("worldAffiliatesDesk.codeSalesLineOne", { gross: affiliateUsd(a.grossCents) })
                              : t("worldAffiliatesDesk.codeSalesLineMany", {
                                  count: a.salesCount,
                                  gross: affiliateUsd(a.grossCents),
                                })}
                          </span>
                        </span>
                        <span className="shrink-0 text-right">
                          <span className={`block font-semibold ${strong}`}>
                            {t("worldAffiliatesDesk.rowOwed", { amount: affiliateUsd(a.owedCents) })}
                          </span>
                          <span className={`block text-xs ${muted}`}>
                            {t("worldAffiliatesDesk.rowPaid", { amount: affiliateUsd(a.paidCents) })}
                          </span>
                        </span>
                      </li>
                    ))}
                  </ul>
                )}
              </div>

              <div className={chairCls}>
                <div className={`text-sm font-semibold ${strong}`}>{t("worldAffiliatesDesk.earnedTitle")}</div>
                <div className={`mt-1 text-2xl font-bold ${strong}`}>{affiliateUsd(affiliateEarnedTotalCents(desk))}</div>
                <div className={`mt-1 text-xs ${muted}`}>
                  {t("worldAffiliatesDesk.earnedLine", {
                    owed: affiliateUsd(desk.asAffiliate.totals.owedCents),
                    paid: affiliateUsd(desk.asAffiliate.totals.paidCents),
                    count: desk.asAffiliate.totals.salesCount,
                  })}
                </div>
                {codesFailed ? (
                  <div className="mt-3" data-testid="world-affiliates-codes-error">
                    <p className={`text-xs font-semibold ${isLight ? "text-[#92600a]" : "text-amber-300"}`}>
                      {t("worldAffiliatesDesk.codesLoadError")}
                    </p>
                    <button
                      type="button"
                      className={`${chipBtn(isLight)} mt-2`}
                      onClick={() => setTick((n) => n + 1)}
                      data-testid="world-affiliates-codes-retry"
                    >
                      {t("worldAffiliatesDesk.subLoadRetry")}
                    </button>
                  </div>
                ) : codes && codes.length > 0 ? (
                  <ul className="mt-3 space-y-2">
                    {codes.map((c) => (
                      <li key={c.id} className="flex items-center justify-between gap-2 text-sm">
                        <span className="min-w-0">
                          <span className={`block truncate font-medium ${strong}`}>{c.productTitle || c.code}</span>
                          <span className={`block truncate text-xs ${muted}`}>
                            {t("worldAffiliatesDesk.codeLine", {
                              link: c.shareLink,
                              count: c.salesCount,
                              owed: affiliateUsd(c.owedCents),
                            })}
                          </span>
                        </span>
                        <button type="button" className={chipBtn(isLight)} onClick={() => copyLink(c)}>
                          {copied === c.id ? <Check className="h-3.5 w-3.5" /> : <Copy className="h-3.5 w-3.5" />}
                          {copied === c.id ? t("worldAffiliatesDesk.copied") : t("worldAffiliatesDesk.copyLink")}
                        </button>
                      </li>
                    ))}
                  </ul>
                ) : (
                  <p className={`mt-3 text-xs ${muted}`}>{t("worldAffiliatesDesk.codesEmpty")}</p>
                )}
              </div>
            </div>

            {offersFailed && (
              <div data-testid="world-affiliates-offers-error">
                <div className={`text-sm font-semibold ${strong}`}>{t("worldAffiliatesDesk.offersTitle")}</div>
                <p className={`mt-2 text-xs font-semibold ${isLight ? "text-[#92600a]" : "text-amber-300"}`}>
                  {t("worldAffiliatesDesk.offersLoadError")}
                </p>
                <button
                  type="button"
                  className={`${chipBtn(isLight)} mt-2`}
                  onClick={() => setTick((n) => n + 1)}
                  data-testid="world-affiliates-offers-retry"
                >
                  {t("worldAffiliatesDesk.subLoadRetry")}
                </button>
              </div>
            )}

            {offers && offers.length > 0 && (
              <div>
                <div className={`text-sm font-semibold ${strong}`}>{t("worldAffiliatesDesk.offersTitle")}</div>
                <ul className={`mt-2 divide-y ${isLight ? "divide-[#7A5A12]/15" : "divide-white/10"}`}>
                  {offers.map((o) => (
                    <li key={`${o.surface}:${o.productId}`} className="flex items-center justify-between gap-3 py-2 text-sm">
                      <span className="min-w-0">
                        <span className={`block truncate font-medium ${strong}`}>{o.title}</span>
                        <span className={`block text-xs ${muted}`}>
                          {t("worldAffiliatesDesk.offerLine", {
                            seller: o.sellerName,
                            price: o.price,
                            pct: o.commissionPct,
                          })}
                        </span>
                      </span>
                      <button
                        type="button"
                        disabled={claiming === o.productId}
                        onClick={() => void claim(o)}
                        className="inline-flex shrink-0 items-center gap-1.5 rounded-full bg-[#d4af37] px-3.5 py-1.5 text-xs font-bold text-black transition hover:scale-105 disabled:opacity-50 bdv-touch-target"
                      >
                        {claiming === o.productId
                          ? t("worldAffiliatesDesk.claimingButton")
                          : t("worldAffiliatesDesk.claimButton")}
                      </button>
                    </li>
                  ))}
                </ul>
                {claimFailed && (
                  <p
                    className={`mt-2 text-xs font-semibold ${isLight ? "text-[#92600a]" : "text-amber-300"}`}
                    data-testid="world-affiliates-claim-error"
                  >
                    {t("worldAffiliatesDesk.claimError")}
                  </p>
                )}
              </div>
            )}

            {desk.note && <p className={`text-xs ${muted}`}>{desk.note}</p>}
          </>
        )}
      </div>
    </NativeCard>
  );
}
