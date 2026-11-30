import { apiErrorMessage } from "../../lib/api-error";
import { plainErrorText } from "../../lib/api-error";
import { useEffect, useState } from "react";
import { Loader2, Target } from "lucide-react";
import { useAuth } from "@/contexts/AuthContext";
import { apiFetch } from "@/lib/social-api";
import { formatBucs } from "@/lib/visual-bucs";
import { setWidgetData, resetWidgetData, type WidgetData } from "@/lib/stream-kit/widget-data";
import { useTranslation } from "react-i18next";

/* ─── Stream widgets panel ────────────────────────────────────────────────
   The studio side of the overlay widgets: the real numbers behind
   the three scene sources (latest follower, tip ticker, tip goal),
   refreshed while live, plus the goal setter. Empty states are
   honest — "No tips yet" here, and on the Program feed those same
   widgets simply don't draw until there's something real to show.
   Add the widgets themselves from Scenes & sources → Stream Widget. */

type LoadState = "idle" | "loading" | "ready" | "error";

export default function StreamWidgetsPanel({ streamId }: { streamId: string | null }) {
  const { getAccessToken } = useAuth();
  const { t } = useTranslation();
  const [data, setData] = useState<WidgetData | null>(null);
  const [load, setLoad] = useState<LoadState>("idle");
  const [goalInput, setGoalInput] = useState("");
  const [savingGoal, setSavingGoal] = useState(false);
  const [note, setNote] = useState<string | null>(null);

  useEffect(() => {
    if (!streamId) {
      setData(null);
      setLoad("idle");
      resetWidgetData();
      return;
    }
    let cancelled = false;
    let timer: ReturnType<typeof setInterval> | null = null;
    const loadOnce = async () => {
      try {
        const res = await fetch(`/api/live/${streamId}/widgets`);
        if (!res.ok) throw new Error("widgets failed");
        const json = (await res.json()) as WidgetData;
        if (cancelled) return;
        setData(json);
        setWidgetData(json);
        setLoad("ready");
        setGoalInput(json.goal.goalVb ? String(json.goal.goalVb) : "");
      } catch {
        if (!cancelled) setLoad("error");
      }
    };
    setLoad("loading");
    void loadOnce();
    timer = setInterval(() => void loadOnce(), 5000);
    return () => {
      cancelled = true;
      if (timer) clearInterval(timer);
    };
  }, [streamId]);

  async function saveGoal() {
    if (!streamId || savingGoal) return;
    const parsed = goalInput.trim() === "" ? null : Number(goalInput);
    if (parsed !== null && (!Number.isInteger(parsed) || parsed < 0)) {
      setNote(t("wave9.streamWidgetsPanel.goalHint"));
      return;
    }
    setSavingGoal(true);
    setNote(null);
    try {
      const res = await apiFetch(getAccessToken, `/api/live/${streamId}/tip-goal`, {
        method: "POST",
        body: JSON.stringify({ goalVb: parsed }),
      });
      const json = await res.json().catch(() => null);
      if (res.status !== 200) throw new Error(apiErrorMessage(json, t("wave9.streamWidgetsPanel.goalFailed")));
      setNote(parsed ? t("wave9.streamWidgetsPanel.goalSet", { amount: formatBucs(parsed) }) : t("wave9.streamWidgetsPanel.goalCleared"));
      // Refresh so the bar + numbers reflect the saved goal at once.
      const w = await fetch(`/api/live/${streamId}/widgets`);
      if (w.ok) {
        const dto = (await w.json()) as WidgetData;
        setData(dto);
        setWidgetData(dto);
      }
    } catch (err) {
      setNote(plainErrorText(err, t("wave9.streamWidgetsPanel.goalSaveFailed")));
    }
    setSavingGoal(false);
  }

  return (
    <section
      className="rounded-2xl border border-[#C9A84C]/25 bg-[#0d0a04] p-4 text-white"
      data-testid="stream-widgets-panel"
    >
      <h3 className="flex items-center gap-2 text-sm font-black uppercase tracking-widest text-[#fbbf24]">
        <Target className="h-4 w-4" /> {t("wave9.streamWidgetsPanel.heading")}
      </h3>
      <p className="mt-1 text-xs text-white/50">
        {t("wave9.streamWidgetsPanel.widgetsBlurb")}
      </p>

      {!streamId && (
        <p className="mt-3 text-sm text-white/45" data-testid="widgets-idle">
          {t("wave9.streamWidgetsPanel.wakeUp")}
        </p>
      )}
      {streamId && load === "loading" && !data && (
        <p className="mt-3 flex items-center gap-2 text-sm text-white/50">
          <Loader2 className="h-4 w-4 animate-spin text-amber-400" /> {t("wave9.streamWidgetsPanel.loading")}
        </p>
      )}
      {streamId && load === "error" && (
        <p className="mt-3 text-sm font-bold text-amber-200" data-testid="widgets-error">
          {t("wave9.streamWidgetsPanel.loadError")}
        </p>
      )}
      {streamId && data && (
        <dl className="mt-3 space-y-2 text-sm">
          <div className="flex items-baseline justify-between gap-3">
            <dt className="text-white/50">{t("wave9.streamWidgetsPanel.latestFollower")}</dt>
            <dd className="font-bold" data-testid="widget-latest-follower">
              {data.latestFollower ? data.latestFollower.displayName : t("wave9.streamWidgetsPanel.noFollowers")}
            </dd>
          </div>
          <div className="flex items-baseline justify-between gap-3">
            <dt className="text-white/50">{t("wave9.streamWidgetsPanel.tipsThisStream")}</dt>
            <dd className="font-bold" data-testid="widget-tips-total">
              {data.goal.tipCount > 0 ? t("wave9.streamWidgetsPanel.tipsTotal", { total: formatBucs(data.goal.totalVb), count: data.goal.tipCount, tipWord: data.goal.tipCount === 1 ? t("wave9.streamWidgetsPanel.tipSingular") : t("wave9.streamWidgetsPanel.tipPlural") }) : t("wave9.streamWidgetsPanel.noTips")}
            </dd>
          </div>
          <div className="flex items-baseline justify-between gap-3">
            <dt className="text-white/50">{t("wave9.streamWidgetsPanel.tipGoal")}</dt>
            <dd className="font-bold" data-testid="widget-goal">
              {data.goal.goalVb ? `${formatBucs(data.goal.totalVb)} of ${formatBucs(data.goal.goalVb)}` : t("wave9.streamWidgetsPanel.noGoalSet")}
            </dd>
          </div>
        </dl>
      )}

      {streamId && (
        <div className="mt-3 flex items-center gap-2">
          <input
            value={goalInput}
            onChange={(e) => setGoalInput(e.target.value.replace(/[^0-9]/g, ""))}
            inputMode="numeric"
            placeholder={t("wave9.streamWidgetsPanel.goalPlaceholder")}
            aria-label={t("wave9.streamWidgetsPanel.tipGoalAriaLabel")}
            className="min-w-0 flex-1 rounded-full border border-white/15 bg-white/5 px-4 py-2 text-sm text-white placeholder:text-white/35 focus:border-[#C9A84C]/70 focus:outline-none"
            data-testid="widget-goal-input"
          />
          <button
            type="button"
            onClick={() => void saveGoal()}
            disabled={savingGoal}
            className="inline-flex shrink-0 items-center gap-1.5 rounded-full bg-amber-400 px-4 py-2 text-sm font-black text-black transition hover:scale-105 disabled:cursor-not-allowed disabled:opacity-40"
            data-testid="widget-goal-save"
          >
            {savingGoal ? <Loader2 className="h-4 w-4 animate-spin" /> : null} {t("wave9.streamWidgetsPanel.saveGoal")}
          </button>
        </div>
      )}
      {note && (
        <p className="mt-2 text-xs font-semibold text-amber-200/90" role="alert">
          {note}
        </p>
      )}
    </section>
  );
}
