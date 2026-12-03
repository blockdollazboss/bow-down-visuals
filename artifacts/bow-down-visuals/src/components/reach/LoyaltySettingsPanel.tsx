import { plainErrorText } from "../../lib/api-error";
import { useCallback, useEffect, useState } from "react";
import { Trophy } from "lucide-react";
import { useAuth } from "@/contexts/AuthContext";
import { reachApi, type LoyaltyState } from "@/lib/reach-api";
import { pendingRedemptionsFromPayload } from "@/lib/reach-watch";
import { apiFetch } from "@/lib/social-api";
import { useTranslation } from "react-i18next";

/* ── Loyalty settings + redemption queue (Stack 9 #6, creator side) ────
   Earn rules and perk costs come from fixed menus — the selects ARE
   the menu, so a creator can never type an arbitrary formula. The
   redemption queue is resolved by hand: fulfilled means the creator
   did the perk; declined refunds the fan's points automatically. */

const WATCH_MENU = [0, 5, 10, 20];
const CHAT_MENU = [0, 1, 2, 5];
const TIP_MENU = [0, 5, 10];
const CUSTOM_COST_MENU = [500, 1000, 2500, 5000];

export default function LoyaltySettingsPanel() {
  const { t } = useTranslation();
  const { getAccessToken } = useAuth();
  const [profileId, setProfileId] = useState<string | null>(null);
  const [state, setState] = useState<LoyaltyState | null>(null);
  const [queue, setQueue] = useState<Array<{ id: string; perkLabel: string; pointsCost: number; status: string }>>([]);
  const [queueFailed, setQueueFailed] = useState(false);
  const [note, setNote] = useState<string | null>(null);
  const [form, setForm] = useState({ enabled: true, watch: 10, chat: 2, tip: 5, customLabel: "", customCost: 1000 });
  /* Stack-28 #32 / A3-F11: the panel now carries loading + error
     states like its sibling DestinationKeysPanel. Until the saved
     rules actually load, the form is NOT rendered — the hard-coded
     defaults (enabled, 10/2/5, 1000) must never pose as the creator's
     saved earn rules, and never be saveable over unseen settings. */
  const [resolving, setResolving] = useState(true);
  const [noProfile, setNoProfile] = useState(false);
  const [loyaltyLoading, setLoyaltyLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [retryNonce, setRetryNonce] = useState(0);

  const load = useCallback(
    async (pid: string) => {
      setLoyaltyLoading(true);
      setLoadError(null);
      /* The queue settles on its own first: a loyalty failure must
         leave the redemption queue working (per-section law). A
         QUEUE failure marks its own section failed — it used to
         fall back to an empty list, so the render asserted
         "Nothing waiting" over redemptions it never loaded. */
      setQueueFailed(false);
      const q = await reachApi.redemptionQueue(getAccessToken, pid).catch((): { redemptions: Array<{ id: string; userId: string; perkLabel: string; pointsCost: number; status: string; createdAt: string | null }> } => { setQueueFailed(true); return { redemptions: [] }; });
      /* Guard (DTO batch #2): a success payload missing the list is the
         honest empty queue — the raw .filter used to throw inside load(). */
      setQueue(pendingRedemptionsFromPayload(q));
      try {
        const s = await reachApi.loyalty(getAccessToken, pid);
        setState(s);
        setForm({
          enabled: s.enabled,
          watch: s.watchPointsPer10Min,
          chat: s.chatPoints,
          tip: s.tipPointsPer100Vb,
          customLabel: s.customRewardLabel ?? "",
          customCost: s.customRewardCost ?? 1000,
        });
      } catch {
        setLoadError(t("loyaltySettingsPanel.your_saved_loyalty_rules_couldn_t_load"));
      } finally {
        setLoyaltyLoading(false);
      }
    },
    [getAccessToken],
  );

  useEffect(() => {
    (async () => {
      setResolving(true);
      setNoProfile(false);
      setLoadError(null);
      try {
        /* /me's contract — the same one fetchMyProfile rides: 200
           with the profile, or a deliberate 404 when the caller has
           no profile yet. The 404 is the no-profile ANSWER, not a
           failed lookup, so it lands on the honest create-a-profile
           state below. Every other non-200 and any network failure
           IS a load error and keeps the error state: a real failure
           must never pose as "no profile", and the hard-coded form
           defaults must never pose as saved rules (A3-F11). */
        const meRes = await apiFetch(getAccessToken, "/api/creator-profiles/me");
        if (meRes.status === 404) { setNoProfile(true); return; }
        if (!meRes.ok) throw new Error("me lookup failed");
        const me = (await meRes.json().catch(() => null)) as { id?: string } | null;
        const pid = me?.id ?? null;
        if (!pid) { setNoProfile(true); return; }
        setProfileId(pid);
        await load(pid);
      } catch {
        setLoadError(t("loyaltySettingsPanel.your_loyalty_settings_couldn_t_load_try"));
        setLoyaltyLoading(false);
      } finally {
        setResolving(false);
      }
    })();
  }, [getAccessToken, load, retryNonce]);

  if (resolving) {
    return (
      <section className="mx-auto w-full max-w-5xl px-4 pb-10">
        <div className="rounded-2xl border border-white/10 bg-[#0d0d0d] p-5 text-white" data-testid="loyalty-loading">
          <h2 className="flex items-center gap-2 text-lg font-black"><Trophy className="h-5 w-5 text-[#e8c86a]" /> {t("worldLivePromo.loyaltyTitle")}</h2>
          <p className="mt-2 text-sm text-white/50">{t("loyaltySettingsPanel.loading_your_loyalty_settings")}</p>
        </div>
      </section>
    );
  }

  if (loadError && !profileId) {
    return (
      <section className="mx-auto w-full max-w-5xl px-4 pb-10">
        <div className="rounded-2xl border border-white/10 bg-[#0d0d0d] p-5 text-white" data-testid="loyalty-load-error">
          <h2 className="flex items-center gap-2 text-lg font-black"><Trophy className="h-5 w-5 text-[#e8c86a]" /> {t("worldLivePromo.loyaltyTitle")}</h2>
          <p role="alert" className="mt-2 text-sm text-red-300">{loadError}</p>
          <button type="button" onClick={() => setRetryNonce((n) => n + 1)} className="mt-3 rounded-full bg-[#e8c86a] px-4 py-2 text-sm font-bold text-black transition hover:scale-[1.02]">{t("shop.retryLoad")}</button>
        </div>
      </section>
    );
  }

  if (noProfile || !profileId) {
    return (
      <section className="mx-auto w-full max-w-5xl px-4 pb-10">
        <div className="rounded-2xl border border-white/10 bg-[#0d0d0d] p-5 text-white" data-testid="loyalty-no-profile">
          <h2 className="flex items-center gap-2 text-lg font-black"><Trophy className="h-5 w-5 text-[#e8c86a]" /> {t("worldLivePromo.loyaltyTitle")}</h2>
          <p className="mt-1 text-sm text-white/50">{t("worldLivePromo.loyaltyNoProfile")}</p>
        </div>
      </section>
    );
  }

  const selectCls = "rounded-lg border border-white/15 bg-black px-2 py-1.5 text-sm focus:border-[#e8c86a] focus:outline-none";

  return (
    <section className="mx-auto w-full max-w-5xl px-4 pb-10" data-testid="loyalty-settings-panel">
      <div className="rounded-2xl border border-white/10 bg-[#0d0d0d] p-5 text-white">
        <h2 className="flex items-center gap-2 text-lg font-black"><Trophy className="h-5 w-5 text-[#e8c86a]" /> {t("worldLivePromo.loyaltyTitle")}</h2>
        <p className="mt-1 text-sm text-white/50">
          {t("loyaltySettingsPanel.fans_earn_your_channel_s_points_for")}
        </p>
        {loyaltyLoading ? (
          <p className="mt-4 text-sm text-white/50" data-testid="loyalty-rules-loading">{t("loyaltySettingsPanel.loading_your_saved_rules")}</p>
        ) : loadError ? (
          <div className="mt-4" data-testid="loyalty-rules-error">
            <p role="alert" className="text-sm text-red-300">{loadError}</p>
            <button type="button" onClick={() => { if (profileId) void load(profileId); }} className="mt-3 rounded-full bg-[#e8c86a] px-4 py-2 text-sm font-bold text-black transition hover:scale-[1.02]">{t("shop.retryLoad")}</button>
          </div>
        ) : (
        <form
          className="mt-4 grid gap-3 text-sm md:grid-cols-3"
          onSubmit={async (e) => {
            e.preventDefault();
            setNote(null);
            try {
              await reachApi.saveLoyaltySettings(getAccessToken, profileId, {
                enabled: form.enabled,
                watchPointsPer10Min: form.watch,
                chatPoints: form.chat,
                tipPointsPer100Vb: form.tip,
                customRewardLabel: form.customLabel.trim() || null,
                customRewardCost: form.customLabel.trim() ? form.customCost : null,
              });
              setNote(t("worldLivePromo.loyaltySavedNote"));
              await load(profileId);
            } catch (err) {
              setNote(plainErrorText(err, t("worldLivePromo.loyaltySaveFailed")));
            }
          }}
        >
          <label className="flex items-center justify-between gap-2 rounded-xl border border-white/10 px-3 py-2">
            {t("worldLivePromo.loyaltyProgramOn")}
            <input type="checkbox" checked={form.enabled} onChange={(e) => setForm({ ...form, enabled: e.target.checked })} className="h-4 w-4 accent-[#e8c86a]" />
          </label>
          <label className="flex items-center justify-between gap-2 rounded-xl border border-white/10 px-3 py-2">
            {t("worldLivePromo.loyaltyWatchLabel")}
            <select value={form.watch} onChange={(e) => setForm({ ...form, watch: Number(e.target.value) })} className={selectCls}>
              {WATCH_MENU.map((v) => <option key={v} value={v}>{v}</option>)}
            </select>
          </label>
          <label className="flex items-center justify-between gap-2 rounded-xl border border-white/10 px-3 py-2">
            {t("worldLivePromo.loyaltyChatLabel")}
            <select value={form.chat} onChange={(e) => setForm({ ...form, chat: Number(e.target.value) })} className={selectCls}>
              {CHAT_MENU.map((v) => <option key={v} value={v}>{v}</option>)}
            </select>
          </label>
          <label className="flex items-center justify-between gap-2 rounded-xl border border-white/10 px-3 py-2">
            {t("worldLivePromo.loyaltyTipLabel")}
            <select value={form.tip} onChange={(e) => setForm({ ...form, tip: Number(e.target.value) })} className={selectCls}>
              {TIP_MENU.map((v) => <option key={v} value={v}>{v}</option>)}
            </select>
          </label>
          <label className="flex items-center justify-between gap-2 rounded-xl border border-white/10 px-3 py-2 md:col-span-2">
            Custom reward (you fulfill it)
            <input value={form.customLabel} onChange={(e) => setForm({ ...form, customLabel: e.target.value })} placeholder={t("worldLivePromo.loyaltyCustomPlaceholder")} aria-label={t("worldLivePromo.loyaltyCustomPlaceholder")} className="min-w-0 flex-1 rounded-lg border border-white/15 bg-black px-2 py-1.5 text-sm focus:border-[#e8c86a] focus:outline-none" />
            <select value={form.customCost} onChange={(e) => setForm({ ...form, customCost: Number(e.target.value) })} className={selectCls}>
              {CUSTOM_COST_MENU.map((v) => <option key={v} value={v}>{v} {t("loyaltySettingsPanel.pts")}</option>)}
            </select>
          </label>
          <button type="submit" className="rounded-full bg-[#e8c86a] px-4 py-2 text-sm font-bold text-black transition hover:scale-[1.02]">{t("worldLivePromo.loyaltySave")}</button>
        </form>
        )}
        {note && <p className="mt-3 text-sm text-white/60">{note}</p>}
        {state && <p className="mt-2 text-xs text-white/50">{t("loyaltySettingsPanel.perks_on_your_menu")} {state.perks.map((p) => `${p.label} (${p.cost})`).join(" · ")}</p>}

        <h3 className="mt-6 text-sm font-black uppercase tracking-wider text-white/70">{t("worldLivePromo.loyaltyQueueTitle")}</h3>
        {queueFailed ? (
          <p className="mt-2 text-sm text-red-300">{t("loyaltySettingsPanel.the_redemption_queue_couldn_t_load")}</p>
        ) : queue.length === 0 ? (
          <p className="mt-2 text-sm text-white/50">{t("worldLivePromo.loyaltyQueueEmpty")}</p>
        ) : (
          <ul className="mt-2 space-y-2">
            {queue.map((r) => (
              <li key={r.id} className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-white/10 px-3 py-2 text-sm">
                <span>{r.perkLabel} <span className="text-white/50">({r.pointsCost} pts)</span></span>
                <span className="flex gap-2">
                  {(["fulfilled", "declined"] as const).map((d) => (
                    <button
                      key={d}
                      type="button"
                      onClick={async () => {
                        await reachApi.resolveRedemption(getAccessToken, r.id, d).catch(() => undefined);
                        await load(profileId);
                      }}
                      className={`rounded-full px-3 py-1 text-xs font-bold ${d === "fulfilled" ? "bg-[#e8c86a] text-black" : "border border-white/20 text-white/70"}`}
                    >
                      {d === "fulfilled" ? t("worldLivePromo.loyaltyFulfilled") : t("worldLivePromo.loyaltyDecline")}
                    </button>
                  ))}
                </span>
              </li>
            ))}
          </ul>
        )}
      </div>
    </section>
  );
}
