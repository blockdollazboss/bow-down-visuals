import { createContext, useCallback, useContext, useRef, useState, type ReactNode } from "react";
import { X, AlertTriangle, Loader2, RefreshCw } from "lucide-react";
import { useModalA11y } from "@/hooks/use-modal-a11y";
import { VisualBucsIcon } from "@/components/VisualBucsIcon";
import { Button } from "@/components/ui/button";
import { useAuth } from "@/contexts/AuthContext";
import { balanceComposition } from "@/lib/balance";
import { balanceReadFromAuth } from "@/lib/credits-gate";
import { TemporaryBucsNote } from "@/components/BalanceBreakdown";
import { useTranslation } from "react-i18next";

interface ConfirmRequest {
  cost: number;
  feature: string;
  details?: string;
}

interface CreditConfirmContextValue {
  /** Show a confirmation popup. Resolves true if the user confirms, false if cancelled. */
  confirmSpend: (req: ConfirmRequest) => Promise<boolean>;
}

const CreditConfirmContext = createContext<CreditConfirmContextValue | null>(null);

export function CreditConfirmProvider({ children }: { children: ReactNode }) {
  const { t } = useTranslation();
  const { profile, loading, user, refreshProfile } = useAuth();
  const [request, setRequest] = useState<ConfirmRequest | null>(null);
  const resolverRef = useRef<((v: boolean) => void) | null>(null);

  const confirmSpend = useCallback((req: ConfirmRequest): Promise<boolean> => {
    // If a dialog is already open, reject the new request
    if (resolverRef.current) return Promise.resolve(false);
    return new Promise<boolean>((resolve) => {
      resolverRef.current = resolve;
      setRequest(req);
    });
  }, []);

  const close = (confirmed: boolean) => {
    setRequest(null);
    resolverRef.current?.(confirmed);
    resolverRef.current = null;
  };

  const dialogRef = useModalA11y<HTMLDivElement>(!!request, () => close(false));

  /* Proven-balance gate (QC fix #2): the balance is a READ, not a
     number-with-a-zero-fallback. Until the profile lands, the balance
     is unknown — the dialog must say "checking" and must never print
     0, a negative "After", or "Not enough Visual Bucs" on an unproven
     balance. A signed-in profile that never arrives is a failed read
     with a retry, not a proven 0. */
  const balanceRead = balanceReadFromAuth({
    loading,
    hasUser: !!user,
    profileCredits:
      profile && typeof profile.credits === "number" ? profile.credits : null,
  });
  const provenBalance = balanceRead.status === "ready" ? balanceRead.balance : null;
  const affordable = request
    ? provenBalance !== null && provenBalance >= request.cost
    : true;
  /* Lane V-bucs: while part of the balance is temporary, the dialog says
     so under the balance line — bonus Bucs are spent first, so the
     spender sees expiring money being used before it is gone. */
  const composition = profile
    ? (profile.balance_composition ?? balanceComposition(profile))
    : null;

  return (
    <CreditConfirmContext.Provider value={{ confirmSpend }}>
      {children}
      {request && (
        <div
          ref={dialogRef}
          tabIndex={-1}
          className="fixed inset-0 z-[100] flex items-center justify-center bg-black/70 backdrop-blur-sm p-4"
          onClick={() => close(false)}
          role="dialog"
          aria-modal="true"
          aria-label={t("creditConfirm.confirm_visual_buc_spend")}
        >
          <div
            className="w-full max-w-sm rounded-2xl border border-primary/30 bg-[#0d0d0f] p-6 shadow-2xl shadow-primary/10"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-start justify-between mb-4">
              <div className="flex items-center gap-3">
                <div className="flex h-11 w-11 items-center justify-center rounded-xl bg-primary/15 border border-primary/30">
                  <VisualBucsIcon className="h-6 w-6" />
                </div>
                <div>
                  <h3 className="font-black text-white text-lg leading-tight">{t("creditConfirm.spend_visual_bucs")}</h3>
                  <p className="text-xs text-white/50">{request.feature}</p>
                </div>
              </div>
              <button
                onClick={() => close(false)}
                className="text-white/40 hover:text-white transition-colors"
                aria-label={t("common.cancel")}
              >
                <X className="h-5 w-5" />
              </button>
            </div>

            {request.details && (
              <p className="text-sm text-white/60 mb-4">{request.details}</p>
            )}

            <div className="rounded-xl bg-white/[0.04] border border-white/10 p-4 mb-4 space-y-2">
              <div className="flex justify-between text-sm">
                <span className="text-white/50">{t("creditConfirm.cost")}</span>
                <span className="font-black text-primary">{request.cost.toLocaleString("en-US")} {t("common.visualBucs")}</span>
              </div>
              <div className="flex justify-between text-sm">
                <span className="text-white/50">{t("creditConfirm.your_balance")}</span>
                <span className="font-bold text-white">
                  {provenBalance !== null
                    ? `${provenBalance.toLocaleString("en-US")} Visual Bucs`
                    : balanceRead.status === "failed"
                      ? t("creditConfirm.couldn_t_check")
                      : "Checking…"}
                </span>
              </div>
              {composition && composition.temporaryCredits > 0 && (
                <p className="text-[11px] leading-snug text-amber-300/90">
                  <TemporaryBucsNote composition={composition} mode="includes" />
                </p>
              )}
              <div className="flex justify-between text-sm border-t border-white/10 pt-2">
                <span className="text-white/50">{t("lufs.after")}</span>
                <span className={`font-bold ${affordable ? "text-white" : "text-red-400"}`}>
                  {provenBalance !== null
                    ? `${(provenBalance - request.cost).toLocaleString("en-US")} Visual Bucs`
                    : "—"}
                </span>
              </div>
            </div>

            {balanceRead.status === "loading" && (
              <div className="flex items-center gap-2 rounded-lg bg-white/[0.04] border border-white/10 p-3 mb-4" role="status">
                <Loader2 className="h-4 w-4 text-white/50 shrink-0 animate-spin" />
                <p className="text-xs text-white/60">
                  {t("creditConfirm.checking_your_balance_you_can_confirm_as")}
                </p>
              </div>
            )}

            {balanceRead.status === "failed" && (
              <div className="flex items-center gap-2 rounded-lg bg-red-500/10 border border-red-500/30 p-3 mb-4" role="alert">
                <AlertTriangle className="h-4 w-4 text-red-400 shrink-0" />
                <p className="text-xs text-red-300">
                  {t("creditConfirm.we_couldn_t_check_your_balance_so_we_can_t")}{" "}
                  <button
                    type="button"
                    className="underline font-bold inline-flex items-center gap-1"
                    onClick={() => void refreshProfile()}
                  >
                    <RefreshCw className="h-3 w-3" /> {t("shop.retryLoad")}
                  </button>
                </p>
              </div>
            )}

            {provenBalance !== null && !affordable && (
              <div className="flex items-center gap-2 rounded-lg bg-red-500/10 border border-red-500/30 p-3 mb-4">
                <AlertTriangle className="h-4 w-4 text-red-400 shrink-0" />
                <p className="text-xs text-red-300">
                  {t("creditConfirm.not_enough_visual_bucs")}{" "}
                  <a href="/pricing" className="underline font-bold" onClick={() => close(false)}>
                    {t("creditConfirm.get_more_visual_bucs")}
                  </a>
                </p>
              </div>
            )}

            <div className="flex gap-3">
              <Button
                variant="outline"
                className="flex-1"
                onClick={() => close(false)}
              >
                {t("common.cancel")}
              </Button>
              <Button
                className="flex-1 bg-primary text-black font-black hover:bg-primary/90"
                onClick={() => close(true)}
                disabled={provenBalance === null || !affordable}
              >
                {t("creditConfirm.confirm")} {request.cost} {t("common.visualBucs")}
              </Button>
            </div>
          </div>
        </div>
      )}
    </CreditConfirmContext.Provider>
  );
}

export function useCreditConfirm(): CreditConfirmContextValue {
  const ctx = useContext(CreditConfirmContext);
  if (!ctx) throw new Error("useCreditConfirm must be used within a CreditConfirmProvider");
  return ctx;
}
