import { apiErrorMessage, plainErrorText } from "../../lib/api-error";
import { useIsLightTheme } from "@/hooks/use-is-light-theme";
import { useEffect, useState } from "react";
import { Link, useLocation } from "wouter";
import { Megaphone, Loader2, ArrowLeft, BadgeDollarSign } from "lucide-react";
import { useAuth } from "@/contexts/AuthContext";
import { OutOfCredits } from "@/components/OutOfCredits";
import { useConfirmedApi } from "@/hooks/use-confirmed-api";
import { getCreditCost } from "@/lib/credit-costs";
import { useTranslation } from "react-i18next";

/* ─── Post a Deal — the marketplace posting form, folded into Brand Deals ──
   (C-21 one-door consolidation, owner ruling Nov 5 2026: Brand Deals is the
   only sponsors front door; this panel is its "Post a Deal" tab. The old
   /sponsors/post route redirects here. The form is the former page,
   unchanged: money rule — posting a deal is 500 credits (a business listing
   that can close real money). Charged BEFORE the save, auto-refunded on
   failure. On success the poster lands on the new deal's own page,
   /sponsors/:id, exactly as before. */

/* Stack-300 A6: the quoted posting cost reads the shared credit-cost
   registry — the same CREDIT_COSTS entry the confirmation dialog
   itself prices from (getCreditCost inside useConfirmedApi) — instead
   of a second typed copy that could drift from the rail's
   SPONSOR_POST_CREDIT_COST under its env knob. The registry entry is
   pinned against the rail by credit-costs-rail-truth. */
const POST_COST = getCreditCost("/api/sponsors/deals")?.cost ?? 500;

const inputClass =
  "w-full rounded-xl border border-white/10 bg-black/60 px-4 py-3 text-sm text-white placeholder:text-white/50 outline-none transition focus:border-primary/60 focus:ring-1 focus:ring-primary/40";

const sectionLabel =
  "mb-3 text-[11px] font-bold uppercase tracking-widest text-white/50";

export function PostDealPanel({ onBack }: { onBack: () => void }) {
  const isLight = useIsLightTheme();
  const { t } = useTranslation();
  const { user, getAccessToken, refreshProfile } = useAuth();
  const { confirmedFetch } = useConfirmedApi();
  const [, navigate] = useLocation();

  const [brandName, setBrandName] = useState("");
  const [budgetMin, setBudgetMin] = useState("");
  const [budgetMax, setBudgetMax] = useState("");
  const [niche, setNiche] = useState("");
  const [deliverables, setDeliverables] = useState("");
  const [description, setDescription] = useState("");
  const [deadline, setDeadline] = useState("");
  const [posting, setPosting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [outOfCredits, setOutOfCredits] = useState(false);
  /* Set when the server says credit spending is paused for this account
     (403 CREDITS_DISABLED): the form then stops offering a Post action
     that cannot succeed until the page is reloaded. */
  const [spendingPaused, setSpendingPaused] = useState(false);

  /* Learn the paused state BEFORE the first attempt: the can-spend
     readout asks the same predicate the charge enforces, so a poster
     under the pre-launch credit lockdown sees the paused message on
     arrival instead of only after a failed post. Fail-open on purpose —
     if the readout can't be reached, the form stays usable and the
     submit-time 403 below still answers honestly. */
  useEffect(() => {
    if (!user) return;
    let cancelled = false;
    (async () => {
      try {
        const token = await getAccessToken();
        const res = await fetch("/api/sponsors/can-spend", {
          headers: { ...(token ? { Authorization: `Bearer ${token}` } : {}) },
        });
        if (!res.ok) return;
        const data = (await res.json().catch(() => ({}))) as { canSpend?: boolean };
        if (!cancelled && data.canSpend === false) {
          setSpendingPaused(true);
          setError(t("sponsorsPost.errorSpendingPaused"));
        }
      } catch {
        /* readout unreachable — the submit-time 403 still speaks */
      }
    })();
    return () => { cancelled = true; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [user]);

  async function postDeal() {
    const min = Number(budgetMin);
    const max = Number(budgetMax);
    if (!brandName.trim()) { setError(t("sponsorsPost.errorBrandName")); return; }
    if (!Number.isFinite(min) || min < 0) { setError(t("sponsorsPost.errorBudgetMin")); return; }
    if (!Number.isFinite(max) || max < min) { setError(t("sponsorsPost.errorBudgetMax")); return; }
    if (!niche.trim()) { setError(t("sponsorsPost.errorNiche")); return; }
    if (!deliverables.trim()) { setError(t("sponsorsPost.errorDeliverables")); return; }
    if (!description.trim()) { setError(t("sponsorsPost.errorDescription")); return; }
    if (!deadline) { setError(t("sponsorsPost.errorDeadline")); return; }

    setPosting(true);
    setError(null);
    try {
      const token = await getAccessToken();
      const res = await confirmedFetch("/api/sponsors/deals", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          ...(token ? { Authorization: `Bearer ${token}` } : {}),
        },
        body: JSON.stringify({
          brandName: brandName.trim(),
          budgetMin: Math.round(min),
          budgetMax: Math.round(max),
          niche: niche.trim(),
          deliverables: deliverables.trim(),
          description: description.trim(),
          deadline: new Date(deadline).toISOString(),
        }),
      });
      if (!res) return; /* user cancelled the credit confirmation */
      const data = (await res.json().catch(() => ({}))) as { deal?: { id: string }; error?: string; message?: string; code?: string };
      if (res.status === 402) {
        setOutOfCredits(true);
        refreshProfile();
        return;
      }
      if (res.status === 403 && data.code === "CREDITS_DISABLED") {
        /* Spending is paused for this account — say so plainly and stop
           offering a Post action that cannot succeed. Nothing was charged. */
        setSpendingPaused(true);
        setError(t("sponsorsPost.errorSpendingPaused"));
        refreshProfile();
        return;
      }
      if (!res.ok) {
        /* Prefer the server's plain-language message; a raw internal code
           is never shown to the user. The old guard named only
           "credits_disabled" — every other code still rendered raw. The
           shared translator covers the whole vocabulary (stack900 L1);
           the 402 and 403/CREDITS_DISABLED branches above keep their
           tailored handling. */
        throw new Error(apiErrorMessage(data, t("sponsorsPost.errorPostDeal")));
      }
      refreshProfile();
      navigate(data.deal?.id ? `/sponsors/${data.deal.id}` : "/brand-deals?tab=marketplace");
    } catch (err) {
      setError(plainErrorText(err, t("sponsorsPost.errorPostDeal")));
    } finally {
      setPosting(false);
    }
  }

  return (
    <div className="mx-auto max-w-3xl">
      <button onClick={onBack} className="inline-flex items-center gap-1.5 text-sm text-white/50 transition hover:text-white">
        <ArrowLeft className="h-4 w-4" aria-hidden="true" /> {t("sponsorsPost.backToDeals")}
      </button>

      <p className="mb-2 mt-6 flex items-center gap-1.5 text-[11px] font-bold uppercase tracking-widest text-primary/80">
        <Megaphone className="h-3.5 w-3.5" aria-hidden="true" /> {t("sponsorsPost.eyebrow")}
      </p>
      <h2 className="font-display text-2xl font-black tracking-tight md:text-3xl">{t("sponsorsPost.pageTitle")} <span className="text-primary">{t("sponsorsPost.pageTitleAccent")}</span></h2>
      <p className="mt-3 max-w-xl text-sm text-white/55">
        {t("sponsorsPost.pageSubtitle")}
      </p>

      {error && (
        <p role="alert" className="mt-6 rounded-xl border border-red-500/30 bg-red-500/10 px-4 py-3 text-sm text-red-300">{error}</p>
      )}

      {!user ? (
        <div className={`mt-8 rounded-3xl border p-10 text-center ${isLight ? "border-[#C9A84C]/40 bg-gradient-to-b from-[#FCF7EA] to-[#F4E7C3]" : "border-primary/25 bg-gradient-to-b from-[#14100a] to-[#0d0a04]"}`}>
          <p className="text-white/60">{t("sponsorsPost.signInPrompt")}</p>
          <Link href="/login"
            className="mt-4 inline-flex items-center gap-2 rounded-2xl border border-primary/50 bg-primary/10 px-6 py-3 font-bold text-primary transition hover:bg-primary hover:text-black">
            {t("sponsorsPost.signIn")}
          </Link>
        </div>
      ) : (
        <div className={`${isLight ? "mt-8 rounded-3xl border border-primary/25 bg-gradient-to-b from-[#F7ECD2] to-[#FCF7EA] p-6 md:p-8" : "mt-8 rounded-3xl border border-primary/25 bg-gradient-to-b from-[#14100a] to-[#0d0a04] p-6 md:p-8"}`}>
          <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
            <div>
              <p className={sectionLabel}>{t("sponsorsPost.brandNameLabel")}</p>
              <input aria-label={t("sponsorsPost.brandNamePlaceholder")} value={brandName} onChange={(e) => setBrandName(e.target.value)} maxLength={120}
                placeholder={t("sponsorsPost.brandNamePlaceholder")} className={inputClass} />
            </div>
            <div>
              <p className={sectionLabel}>{t("sponsorsPost.nicheLabel")}</p>
              <input aria-label={t("sponsorsPost.nichePlaceholder")} value={niche} onChange={(e) => setNiche(e.target.value)} maxLength={120}
                placeholder={t("sponsorsPost.nichePlaceholder")} className={inputClass} />
            </div>
            <div>
              <p className={sectionLabel}>{t("sponsorsPost.budgetMinLabel")}</p>
              <input aria-label={t("sponsorsPost.budgetMinPlaceholder")} value={budgetMin} onChange={(e) => setBudgetMin(e.target.value.replace(/[^0-9]/g, "").slice(0, 8))}
                inputMode="numeric" placeholder={t("sponsorsPost.budgetMinPlaceholder")} className={inputClass} />
            </div>
            <div>
              <p className={sectionLabel}>{t("sponsorsPost.budgetMaxLabel")}</p>
              <input aria-label={t("sponsorsPost.budgetMaxPlaceholder")} value={budgetMax} onChange={(e) => setBudgetMax(e.target.value.replace(/[^0-9]/g, "").slice(0, 8))}
                inputMode="numeric" placeholder={t("sponsorsPost.budgetMaxPlaceholder")} className={inputClass} />
            </div>
            <div>
              <p className={sectionLabel}>{t("sponsorsPost.deadlineLabel")}</p>
              <input aria-label={t("sponsorsPost.deadlineLabel")} type="date" value={deadline} onChange={(e) => setDeadline(e.target.value)}
                className={`${inputClass} [color-scheme:dark]`} />
            </div>
            <div>
              <p className={sectionLabel}>{t("sponsorsPost.deliverablesLabel")}</p>
              <input aria-label={t("sponsorsPost.deliverablesPlaceholder")} value={deliverables} onChange={(e) => setDeliverables(e.target.value)} maxLength={500}
                placeholder={t("sponsorsPost.deliverablesPlaceholder")} className={inputClass} />
            </div>
          </div>
          <p className={`${sectionLabel} mt-4`}>{t("sponsorsPost.descriptionLabel")}</p>
          <textarea aria-label={t("sponsorsPost.descriptionPlaceholder")} value={description} onChange={(e) => setDescription(e.target.value)} maxLength={2000} rows={4}
            placeholder={t("sponsorsPost.descriptionPlaceholder")} className={`${inputClass} resize-y`} />

          <div className="mt-6 flex flex-wrap items-center justify-between gap-4">
            <p className="inline-flex items-center gap-1.5 text-sm text-white/50">
              <BadgeDollarSign className="h-4 w-4 text-primary/70" aria-hidden="true" />
              {t("sponsorsPost.costNote", { cost: POST_COST })}
            </p>
            <button onClick={postDeal} disabled={posting || spendingPaused}
              className="inline-flex items-center gap-2 rounded-2xl bg-gradient-to-br from-[#f5d67b] via-primary to-[#8a6d1f] px-8 py-3.5 text-base font-black text-black shadow-[0_4px_28px_rgba(212,175,55,0.4)] transition hover:scale-[1.03] active:scale-95 disabled:opacity-50">
              {posting ? <Loader2 className="h-5 w-5 animate-spin" aria-hidden="true" /> : <Megaphone className="h-5 w-5" aria-hidden="true" />}
              {posting ? t("sponsorsPost.posting") : t("sponsorsPost.postDealButton", { cost: POST_COST })}
            </button>
          </div>
        </div>
      )}

      {outOfCredits && <OutOfCredits onClose={() => setOutOfCredits(false)} />}
    </div>
  );
}
