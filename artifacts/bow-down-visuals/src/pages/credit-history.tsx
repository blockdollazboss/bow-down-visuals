import { useEffect, useState } from "react";
import { Link } from "wouter";
import { Zap, ShoppingCart, TrendingDown, ArrowLeft, Loader2, Coins, RotateCcw } from "lucide-react";
import { VisualBucsIcon } from "@/components/VisualBucsIcon";
import { BalanceBreakdown } from "@/components/BalanceBreakdown";
import { balanceComposition, type BalanceComposition } from "@/lib/balance";
import { useAuth } from "@/contexts/AuthContext";
import { Button } from "@/components/ui/button";
import { usePageTitle } from "@/hooks/use-page-title";
import { useTranslation } from "react-i18next";


interface Payment {
  id: string;
  createdAt: string;
  creditPack: string | null;
  creditsAmount: number;
  amountTotal: number | null;
  currency: string | null;
  status: string;
}

interface Usage {
  id: string;
  createdAt: string;
  action: string;
  creditsUsed: number;
  projectId: string | null;
  /** Set when the spend came out of a team pool: the row belongs to the
   *  member's history for visibility, but it never moved their personal
   *  balance (Stack400 Lane 4) — labelled in the row so the personal
   *  rows alone reconcile with the displayed balance. */
  teamId?: string | null;
}

interface CreditHistory {
  purchases: Payment[];
  usage: Usage[];
}

/**
 * Derive a human-readable transaction type + signed display amount from a
 * ledger row. Grants/refunds are stored with negative creditsUsed (a credit
 * back to the user); charges are positive. This fixes the "−−2" display bug
 * where a grant of -2 rendered as "−−2".
 */
function describeUsage(u: Usage): { type: string; amount: string; tone: "charge" | "credit" | "free" } {
  const n = u.creditsUsed;
  if (n < 0) {
    const label = /grant/i.test(u.action) ? "Grant" : /refund/i.test(u.action) ? "Refund" : "Visual Buc back";
    return { type: label, amount: `+${Math.abs(n).toLocaleString("en-US")}`, tone: "credit" };
  }
  if (n === 0) return { type: "Free", amount: "0", tone: "free" };
  return { type: "Charge", amount: `−${n.toLocaleString("en-US")}`, tone: "charge" };
}

/**
 * Purchase-row status label + badge tone. stripe_payments.status is the
 * stored value ("completed" | "refunded" | "partially_refunded" — the
 * reversal engine re-marks it on charge.refunded); the history table
 * shows the human label, never the raw code, and a refunded row must
 * not wear the green "completed" badge.
 */
function purchaseStatusDisplay(status: string): { label: string; badgeClass: string } {
  if (status === "refunded") {
    return { label: "refunded", badgeClass: "bg-red-500/10 text-red-400 border-red-500/20" };
  }
  if (status === "partially_refunded") {
    return { label: "partially refunded", badgeClass: "bg-amber-500/10 text-amber-400 border-amber-500/20" };
  }
  return { label: status, badgeClass: "bg-green-500/10 text-green-400 border-green-500/20" };
}

function fmt(dateStr: string) {
  return new Date(dateStr).toLocaleDateString("en-US", {
    month: "short",
    day: "numeric",
    year: "numeric",
  });
}

function fmtMoney(cents: number | null, currency: string | null) {
  if (cents == null) return "—";
  const dollars = cents / 100;
  const sym = currency?.toUpperCase() === "USD" ? "$" : (currency?.toUpperCase() ?? "$");
  return `${sym}${dollars.toFixed(2)}`;
}

export default function CreditHistory() {
  const { t } = useTranslation();
  usePageTitle(t("credit-history.metaTitle"), t("credit-history.metaDescription"));
  const { profile, getAccessToken } = useAuth();
  const [payments, setPayments] = useState<Payment[] | null>(null);
  const [usage, setUsage] = useState<Usage[] | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [retryNonce, setRetryNonce] = useState(0);
  /* Per-source states (dashboard pattern): the payments ledger and the
     usage ledger settle independently — one failing shows its own
     section error while the other renders. The full-page error is
     reserved for both ledgers failing together. */
  const [paymentsError, setPaymentsError] = useState(false);
  const [usageError, setUsageError] = useState(false);
  /* Lane V-bucs: the composition the history endpoint carries alongside
     the ledgers (GET /credits/history → balance). Null until it lands —
     the header then derives the same split from the auth profile. */
  const [serverBalance, setServerBalance] = useState<BalanceComposition | null>(null);

  async function authHeaders(): Promise<Record<string, string>> {
    const token = await getAccessToken();
    const headers: Record<string, string> = {};
    if (token) headers["Authorization"] = `Bearer ${token}`;
    return headers;
  }

  async function loadPayments(): Promise<boolean> {
    try {
      const res = await fetch("/api/payments/history", { headers: await authHeaders() });
      if (!res.ok) throw new Error("Failed to load purchase history");
      const payData = (await res.json()) as { payments?: Payment[] };
      setPayments(payData.payments ?? []);
      setPaymentsError(false);
      return true;
    } catch {
      setPaymentsError(true);
      return false;
    }
  }

  async function loadUsage(): Promise<boolean> {
    try {
      const res = await fetch("/api/credits/history", { headers: await authHeaders() });
      if (!res.ok) throw new Error("Failed to load Visual Buc history");
      const histData = (await res.json()) as { usage?: Usage[]; balance?: BalanceComposition | null };
      setUsage(histData.usage ?? []);
      if (histData.balance) setServerBalance(histData.balance);
      setUsageError(false);
      return true;
    } catch {
      setUsageError(true);
      return false;
    }
  }

  useEffect(() => {
    let cancelled = false;
    async function load() {
      setLoading(true);
      setError(null);
      const [payOk, histOk] = await Promise.all([loadPayments(), loadUsage()]);
      if (!cancelled) {
        if (!payOk && !histOk) setError(t("credit-history.could_not_load_visual_buc_histor"));
        setLoading(false);
      }
    }
    load();
    return () => { cancelled = true; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [getAccessToken, retryNonce]);

  /* One ledger's failure card, rendered in that ledger's place. */
  const sectionError = (retry: () => void) => (
    <div className="rounded-xl border border-red-500/20 bg-red-500/5 p-4 text-red-400 text-sm">
      {t("credit-history.could_not_load_visual_buc_histor")}
      <div>
        <button
          onClick={retry}
          className="mt-3 inline-flex items-center gap-2 rounded-full bg-primary px-6 py-2.5 font-bold text-black hover:brightness-110"
        >
          <RotateCcw className="h-4 w-4" /> Try again
        </button>
      </div>
    </div>
  );

  return (
    <div className="min-h-screen bg-black text-white">
      <div className="max-w-4xl mx-auto px-5 md:px-8 py-10 space-y-10">

        {/* Back + title */}
        <div className="flex items-center gap-3">
          <Link href="/dashboard" className="flex items-center gap-1.5 text-white/50 hover:text-white text-sm transition-colors">
            <ArrowLeft className="h-4 w-4" />{t("credit-history.dashboard")}</Link>
        </div>

        <div>
          <div className="mb-3 inline-flex items-center gap-1.5 rounded-full border border-[#d4a017]/40 bg-[#d4a017]/10 px-3 py-1 text-xs font-black uppercase tracking-widest text-[#fbbf24]">
            <Coins className="h-3.5 w-3.5" />{t("credit-history.current_balance")}
          </div>
          <h1 className="text-4xl md:text-5xl font-black tracking-tight">{t("credit-history.visual_buc_history")}</h1>
          <p className="text-white/55 mt-2 text-sm max-w-xl">{t("credit-history.track_your_purchases_and_visual")}</p>
        </div>

        {/* Section 1: Current Balance — the total, then its split
            (Lane V-bucs): permanent and temporary on their own lines,
            the temporary part naming when it expires. One composition
            source per render: the history endpoint's fresh read when it
            landed, else the split AuthContext composed on the profile. */}
        {(() => {
          const composition =
            serverBalance ??
            profile?.balance_composition ??
            (profile ? balanceComposition(profile) : null);
          return (
            <section className="rounded-xl bg-[#0a0a0a] border border-[#d4a017]/30 p-6 space-y-4 hover:border-[#d4a017]/50 transition-colors">
              <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-4">
                <div className="flex items-center gap-4">
                  <VisualBucsIcon className="h-14 w-14" />
                  <div>
                    <p className="text-xs font-black uppercase tracking-widest text-white/60">{t("credit-history.current_balance")}</p>
                    <p className="text-4xl font-black text-[#fbbf24] leading-tight">
                      {composition?.total?.toLocaleString("en-US") ?? profile?.credits?.toLocaleString("en-US") ?? "—"}
                    </p>
                    <p className="text-xs text-white/50 mt-0.5">{t("credit-history.visual_bucs_available")}</p>
                  </div>
                </div>
                <Button asChild className="bg-gradient-to-r from-[#fbbf24] to-[#d4a017] hover:brightness-110 transition text-black font-bold shadow-[0_0_16px_rgba(251,191,36,0.35)]">
                  <Link href="/pricing#credit-packs">{t("credit-history.buy_more_visual_bucs")}</Link>
                </Button>
              </div>
              {composition && (
                <BalanceBreakdown
                  composition={composition}
                  className="border-t border-white/10 pt-4"
                />
              )}
            </section>
          );
        })()}

        {loading && (
          <div className="flex items-center justify-center py-16">
            <Loader2 className="h-8 w-8 animate-spin text-[#fbbf24]/60" />
          </div>
        )}

        {error && (
          <div role="alert" className="rounded-xl border border-red-500/20 bg-red-500/5 p-4 text-red-400 text-sm">
            {error}
            <div>
              <button
                onClick={() => setRetryNonce((n) => n + 1)}
                className="mt-3 inline-flex items-center gap-2 rounded-full bg-primary px-6 py-2.5 font-bold text-black hover:brightness-110"
              >
                <RotateCcw className="h-4 w-4" /> Try again
              </button>
            </div>
          </div>
        )}

        {!loading && !payments && paymentsError && sectionError(() => { setError(null); void loadPayments(); })}

        {!loading && payments && (
          <>
            {/* Section 2: Purchase History */}
            <section className="space-y-4">
              <div className="flex items-center gap-2">
                <ShoppingCart className="h-5 w-5 text-[#fbbf24]" />
                <h2 className="text-xl font-black tracking-tight">{t("credit-history.purchase_history")}</h2>
                {payments.length > 0 && (
                  <span className="ml-auto text-xs text-white/50">{payments.length} purchase{payments.length !== 1 ? "s" : ""}</span>
                )}
              </div>

              {payments.length === 0 ? (
                <div className="rounded-xl border border-[#d4a017]/25 bg-[#d4a017]/[0.04] p-8 text-center space-y-3">
                  <div className="mx-auto h-14 w-14 rounded-2xl bg-[#d4a017]/10 border border-[#d4a017]/40 flex items-center justify-center">
                    <Coins className="h-7 w-7 text-[#fbbf24]" aria-hidden />
                  </div>
                  <p className="text-white font-black text-lg">Thy vault awaits its first treasure.</p>
                  <p className="text-white/50 text-sm max-w-xs mx-auto leading-relaxed">
                    No Visual Bucs purchases yet — every empire starts with a single coin.
                  </p>
                  <Link
                    href="/pricing#credit-packs"
                    className="inline-flex items-center justify-center px-5 py-2.5 rounded-xl text-sm font-bold bg-gradient-to-r from-[#fbbf24] to-[#d4a017] text-black hover:brightness-110 transition"
                  >
                    {t("credit-history.buy_visual_bucs")}
                  </Link>
                </div>
              ) : (
                <div className="rounded-xl bg-[#0a0a0a] border border-white/10 overflow-x-auto">
                  <table className="w-full text-sm">
                    <thead>
                      <tr className="border-b border-white/10 bg-white/[0.03]">
                        <th className="text-left px-4 py-3 text-white/50 font-medium">{t("credit-history.date")}</th>
                        <th className="text-left px-4 py-3 text-white/50 font-medium">{t("credit-history.pack")}</th>
                        <th className="text-left px-4 py-3 text-white/50 font-medium">{t("credit-history.visual_bucs_added")}</th>
                        <th className="text-left px-4 py-3 text-white/50 font-medium">{t("credit-history.amount_paid")}</th>
                        <th className="text-left px-4 py-3 text-white/50 font-medium">{t("credit-history.status")}</th>
                      </tr>
                    </thead>
                    <tbody>
                      {[...payments].reverse().map((p) => (
                        <tr key={p.id} className="border-b border-white/[0.04] last:border-0 hover:bg-white/[0.02] transition-colors">
                          <td className="px-4 py-3 text-white/50">{fmt(p.createdAt)}</td>
                          <td className="px-4 py-3 text-white/70">{p.creditPack ?? "—"}</td>
                          <td className="px-4 py-3">
                            <span className="flex items-center gap-1 text-[#fbbf24] font-semibold">
                              <Zap className="h-3.5 w-3.5" />+{p.creditsAmount.toLocaleString("en-US")}
                            </span>
                          </td>
                          <td className="px-4 py-3 text-white/50">{fmtMoney(p.amountTotal, p.currency)}</td>
                          <td className="px-4 py-3">
                            <span className={`inline-flex items-center px-2 py-0.5 rounded-full text-xs font-medium border ${purchaseStatusDisplay(p.status).badgeClass}`}>
                              {purchaseStatusDisplay(p.status).label}
                            </span>
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            </section>

          </>
        )}

        {!loading && !usage && usageError && sectionError(() => { setError(null); void loadUsage(); })}

        {!loading && usage && (
          <>
            {/* Section 3: Credit Activity (charges, refunds, grants) */}
            <section className="space-y-4">
              <div className="flex items-center gap-2">
                <TrendingDown className="h-5 w-5 text-white/50" />
                <h2 className="text-xl font-black tracking-tight">{t("credit-history.visual_buc_activity")}</h2>
                {usage.length > 0 && (
                  <span className="ml-auto text-xs text-white/50">{usage.length} transaction{usage.length !== 1 ? "s" : ""}</span>
                )}
              </div>

              {usage.length === 0 ? (
                <div className="rounded-xl bg-[#0a0a0a] border border-white/10 p-8 text-center space-y-3">
                  <div className="mx-auto h-14 w-14 rounded-2xl bg-white/[0.04] border border-white/10 flex items-center justify-center">
                    <TrendingDown className="h-7 w-7 text-white/50" aria-hidden />
                  </div>
                  <p className="text-white font-black text-lg">{t("credit-history.no_visual_buc_activity_yet_start")}</p>
                  <p className="text-white/50 text-sm max-w-xs mx-auto leading-relaxed">
                    {t("credit-history.track_your_purchases_and_visual")}
                  </p>
                  <Link
                    href="/pricing#credit-packs"
                    className="inline-flex items-center justify-center px-5 py-2.5 rounded-xl text-sm font-bold bg-gradient-to-r from-[#fbbf24] to-[#d4a017] text-black hover:brightness-110 transition"
                  >
                    {t("credit-history.buy_visual_bucs")}
                  </Link>
                </div>
              ) : (
                <div className="rounded-xl bg-[#0a0a0a] border border-white/10 overflow-x-auto">
                  <table className="w-full text-sm">
                    <thead>
                      <tr className="border-b border-white/10 bg-white/[0.03]">
                        <th className="text-left px-4 py-3 text-white/50 font-medium">{t("credit-history.date")}</th>
                        <th className="text-left px-4 py-3 text-white/50 font-medium">{t("credit-history.action")}</th>
                        <th className="text-left px-4 py-3 text-white/50 font-medium">{t("credit-history.type")}</th>
                        <th className="text-left px-4 py-3 text-white/50 font-medium">{t("credit-history.amount")}</th>
                      </tr>
                    </thead>
                    <tbody>
                      {[...usage].reverse().map((u) => {
                        const d = describeUsage(u);
                        return (
                          <tr key={u.id} className="border-b border-white/[0.04] last:border-0 hover:bg-white/[0.02] transition-colors">
                            <td className="px-4 py-3 text-white/50">{fmt(u.createdAt)}</td>
                            <td className="px-4 py-3 text-white/80">
                              {u.action}
                              {u.teamId && (
                                <span className="ml-2 inline-flex items-center px-2 py-0.5 rounded-full text-[10px] font-medium border bg-sky-500/10 text-sky-300 border-sky-500/20">
                                  Team pool
                                </span>
                              )}
                            </td>
                            <td className="px-4 py-3">
                              <span
                                className={`inline-flex items-center px-2 py-0.5 rounded-full text-xs font-medium border ${
                                  d.tone === "credit"
                                    ? "bg-green-500/10 text-green-400 border-green-500/20"
                                    : d.tone === "free"
                                      ? "bg-white/[0.04] text-white/50 border-white/10"
                                      : "bg-white/[0.04] text-white/60 border-white/10"
                                }`}
                              >
                                {d.type}
                              </span>
                            </td>
                            <td className="px-4 py-3">
                              <span
                                className={`flex items-center gap-1 font-semibold ${
                                  d.tone === "credit" ? "text-green-400" : "text-white/50"
                                }`}
                              >
                                <Zap className="h-3.5 w-3.5" />{d.amount}
                              </span>
                            </td>
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                </div>
              )}
            </section>
          </>
        )}

      </div>
    </div>
  );
}
