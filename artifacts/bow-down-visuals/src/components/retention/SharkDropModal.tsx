import { apiErrorMessage, plainErrorText } from "../../lib/api-error";
import { useCallback, useEffect, useRef, useState } from "react";
import { X, Gift, Timer } from "lucide-react";
import { mediaUrl } from "@/lib/media-cdn";
import { useTranslation } from "react-i18next";
import { useAuth } from "@/contexts/AuthContext";
import { useIsLightTheme } from "@/hooks/use-is-light-theme";
import { useModalA11y } from "@/hooks/use-modal-a11y";

/* ─── SharkDropModal — surprise Visual Bucs ──────────────────────────────
   The King Shark (character-locked favicon GIF) drops VB in your vault.
   Fully dismissible: X, backdrop tap, Escape, or "Maybe later". No timers
   force a claim — the drop simply expires server-side after 48h. */

export interface SharkDrop {
  id: string;
  amount: number;
  droppedAt: string;
  expiresAt: string;
}

function formatVB(n: number) {
  return n.toLocaleString("en-US");
}

function expiryLabel(expiresAt: string, t: (k: string, o?: Record<string, string>) => string): string {
  const ms = new Date(expiresAt).getTime() - Date.now();
  if (ms <= 0) return t("retentionDelight.sharkDrop_expired");
  const mins = Math.floor(ms / 60000);
  if (mins < 60) return t("retentionDelight.sharkDrop_expires", { time: `${mins}m` });
  const hrs = Math.floor(mins / 60);
  return t("retentionDelight.sharkDrop_expires", { time: `${hrs}h ${mins % 60}m` });
}

export default function SharkDropModal({
  drop,
  onClaimed,
  onDismiss,
}: {
  drop: SharkDrop;
  onClaimed: () => void;
  onDismiss: () => void;
}) {
  const { t } = useTranslation();
  const { getAccessToken, refreshProfile } = useAuth();
  const isLight = useIsLightTheme();
  const dialogRef = useModalA11y<HTMLDivElement>(true, onDismiss);
  const [claiming, setClaiming] = useState(false);
  const [claimed, setClaimed] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [, forceTick] = useState(0);
  const claimTimer = useRef<ReturnType<typeof setTimeout> | null>(null);

  /* Refresh the expiry countdown every 30s. */
  useEffect(() => {
    const id = setInterval(() => forceTick((n) => n + 1), 30000);
    return () => clearInterval(id);
  }, []);

  /* Escape dismisses. */
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") onDismiss();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onDismiss]);

  useEffect(() => () => {
    if (claimTimer.current) clearTimeout(claimTimer.current);
  }, []);

  const claim = useCallback(async () => {
    if (claiming || claimed) return;
    setClaiming(true);
    setError(null);
    try {
      const token = await getAccessToken();
      const res = await fetch("/api/retention/shark-drop/claim", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          ...(token ? { Authorization: `Bearer ${token}` } : {}),
        },
        body: JSON.stringify({ dropId: drop.id }),
      });
      const data = (await res.json().catch(() => ({}))) as { claimed?: boolean; amount?: number; error?: string };
      if (!res.ok || !data.claimed) {
        throw new Error(apiErrorMessage(data, t("retentionDelight.sharkDrop_failed")));
      }
      setClaimed(true);
      refreshProfile();
      // Let the success moment land, then close on its own.
      claimTimer.current = setTimeout(onClaimed, 2400);
    } catch (e) {
      setError(plainErrorText(e, t("retentionDelight.sharkDrop_failed")));
    } finally {
      setClaiming(false);
    }
  }, [claiming, claimed, drop.id, getAccessToken, onClaimed, refreshProfile, t]);

  return (
    <div
      ref={dialogRef}
      tabIndex={-1}
      className="fixed inset-0 z-[10001] flex items-center justify-center bg-black/85 p-4"
      role="dialog"
      aria-modal="true"
      aria-label={t("retentionDelight.sharkDrop_title")}
      onClick={onDismiss}
    >
      <div
        className={`shark-drop-modal relative w-[min(94vw,420px)] rounded-3xl border-2 border-[#C9A84C] p-7 text-center shadow-[0_0_60px_rgba(201,168,76,0.35)] animate-[popIn_0.45s_cubic-bezier(0.34,1.56,0.64,1)_both] ${isLight ? "bg-gradient-to-b from-[#FFFDF8] to-[#F7F1E3]" : "bg-gradient-to-b from-[#1a1408] to-[#0d0a04]"}`}
        onClick={(e) => e.stopPropagation()}
      >
        <button
          type="button"
          onClick={onDismiss}
          aria-label="Dismiss"
          className={`absolute top-3 right-3 rounded-full p-1.5 transition-colors ${isLight ? "text-[#4A3B22]/50 hover:text-[#2A2118] hover:bg-black/5" : "text-white/50 hover:text-white hover:bg-white/10"}`}
        >
          <X className="h-5 w-5" />
        </button>

        {/* Mascot — the character-locked Shark King, ringed in gold */}
        <div className={`mx-auto -mt-16 mb-4 h-28 w-28 rounded-full border-[3px] border-[#e8c86a] shadow-[0_0_35px_rgba(232,200,106,0.55)] overflow-hidden ${isLight ? "bg-[#F7F1E3]" : "bg-black"}`}>
          <img src={isLight ? mediaUrl("images/shark-king-light-authority.webp") : "/favicon.gif"} alt="Thy Cheat Code, the Shark King" className="h-full w-full object-cover" draggable={false} />
        </div>

        <p className="text-[10px] font-black tracking-[0.22em] text-[#C9A84C]/80 uppercase flex items-center justify-center gap-1.5">
          <Gift className="h-3.5 w-3.5" />{t("retentionDelight.sharkDrop_title")}
        </p>
        <h2 className={`font-display mt-2 text-2xl font-black leading-tight ${isLight ? "text-[#2A2118]" : "text-white"}`}>
          {t("retentionDelight.sharkDrop_subtitle", { amount: formatVB(drop.amount) })}
        </h2>
        <p className={`mt-2 text-sm ${isLight ? "text-[#4A3B22]/70" : "text-white/60"}`}>{t("retentionDelight.sharkDrop_body")}</p>

        {claimed ? (
          <p className="mt-6 rounded-xl bg-[#e8c86a]/10 border border-[#e8c86a]/30 px-4 py-3 text-sm font-bold text-[#e8c86a]">
            {t("retentionDelight.sharkDrop_claimed", { amount: formatVB(drop.amount) })}
          </p>
        ) : (
          <>
            <button
              type="button"
              onClick={claim}
              disabled={claiming}
              className="mt-6 w-full rounded-xl bg-gradient-to-b from-[#f0d878] to-[#C9A84C] py-3.5 text-lg font-black text-black transition hover:brightness-110 active:brightness-95 disabled:opacity-60 disabled:cursor-wait"
            >
              {claiming
                ? t("retentionDelight.sharkDrop_claiming")
                : t("retentionDelight.sharkDrop_claim", { amount: formatVB(drop.amount) })}
            </button>
            {error && <p role="alert" className="mt-3 text-sm text-red-400">{error}</p>}
            <button
              type="button"
              onClick={onDismiss}
              className={`mt-3 text-sm font-semibold transition-colors ${isLight ? "text-[#4A3B22]/50 hover:text-[#2A2118]" : "text-white/50 hover:text-white/70"}`}
            >
              {t("retentionDelight.sharkDrop_dismiss")}
            </button>
          </>
        )}

        <p className={`mt-4 flex items-center justify-center gap-1.5 text-[11px] ${isLight ? "text-[#4A3B22]/60" : "text-white/50"}`}>
          <Timer className="h-3 w-3" />{expiryLabel(drop.expiresAt, t)}
        </p>
      </div>
    </div>
  );
}
