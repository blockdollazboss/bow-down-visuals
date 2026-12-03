import { plainErrorText } from "../lib/api-error";
import { useConfirmedApi } from "@/hooks/use-confirmed-api";
import { useCallback, useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { Zap, Save } from "lucide-react";
import { goldButton, ghostButton } from "@/lib/community-ui";
import {
  canBuyPriority, priorityPurchaseStatement, priorityRowLabel,
  newPriorityIntentKey, PRIORITY_DM_GATE_OFF_COPY,
  type PriorityStatusResponse, type PriorityDmRowDto,
} from "@/lib/priority-dms";

/* ─── Priority DMs (Wave-4 #44) — docked INSIDE Messages ─────────────
   Three pieces, all in the existing Messages surface (no new page):
     1. PriorityDmSettingsCard — the creator's own controls in the
        sidebar: opt in/out and MY stated reply window. The price is
        the platform's ruled 100 VB (owner ruling 2026-10-27, final-
        ruled 2026-11-02), shown read-only — creators don't set it.
     2. PriorityDmLane — the creator's priority inbox lane: held /
        replied / refunded rows, labelled honestly.
     3. PriorityDmComposer — the fan's buy action in the thread: the
        full statement (price + window + auto-refund) before paying.
   GATE: platform_enabled=false (kill switch) renders the honest
   switched-off copy and NO price, ever (lib/priority-dms). */

type Api = {
  get: (p: string) => Promise<unknown>;
  post: (p: string, body?: unknown) => Promise<unknown>;
  put: (p: string, body?: unknown) => Promise<unknown>;
};

interface MySettings {
  platform_enabled: boolean;
  opted_in: boolean;
  min_price_vb: number | null;
  /* The platform's ruled per-message price (owner ruling 2026-10-27). */
  price_vb?: number;
  reply_window_hours: number;
  not_ready?: boolean;
}

export function PriorityDmSettingsCard({ api, onNotice }: { api: Api; onNotice: (msg: string) => void }) {
  const { t } = useTranslation();
  const [settings, setSettings] = useState<MySettings | null>(null);
  const [loadError, setLoadError] = useState(false);
  const [windowHours, setWindowHours] = useState(48);
  const [saving, setSaving] = useState(false);

  const load = useCallback(() => {
    setLoadError(false);
    api.get("/api/priority-dms/my-settings").then(
      (d) => {
        const s = d as MySettings;
        setSettings(s);
        setWindowHours(s.reply_window_hours || 48);
      },
      /* Empty-lie fix (the fabricated variant): a failed load must
         NEVER invent a settings object. The old handler seeded a
         fabricated all-off / opted-out settings object — telling the
         creator priority DMs were off platform-wide and they were
         opted out, with a live save form sitting on the invented
         state. Now failure shows an error and no form at all. */
      () => setLoadError(true),
    );
  }, [api]);

  useEffect(() => { load(); }, [load]);

  async function save(optedIn: boolean) {
    setSaving(true);
    try {
      const d = (await api.put("/api/priority-dms/my-settings", {
        opted_in: optedIn,
        reply_window_hours: windowHours,
      })) as MySettings;
      setSettings(d);
      onNotice(optedIn
        ? "Priority DMs on — fans see the 100 VB price and your reply window before they pay."
        : "Priority DMs off — your normal inbox is untouched.");
    } catch (e) {
      onNotice(plainErrorText(e, "Couldn't save your priority DM settings."));
    } finally { setSaving(false); }
  }

  const priceVb = settings?.price_vb ?? 100;

  if (loadError) {
    return (
      <div className="rounded-xl border border-red-500/30 bg-red-500/[0.04] p-3" data-testid="priority-dm-settings-error">
        <p className="flex items-center gap-1.5 text-xs font-bold uppercase tracking-[0.15em] text-[#e8c86a]">
          <Zap className="h-3.5 w-3.5" /> Priority DMs
        </p>
        <p className="mt-2 text-xs leading-relaxed text-red-300">{t("priorityDm.settingsLoadError")}</p>
        <button type="button" onClick={load} className={`${ghostButton} mt-3`} data-testid="priority-dm-settings-retry">
          {t("priorityDm.retry")}
        </button>
      </div>
    );
  }

  if (!settings) {
    return (
      <div className="rounded-xl border border-white/10 bg-black/40 p-3" data-testid="priority-dm-settings-loading">
        <p className="flex items-center gap-1.5 text-xs font-bold uppercase tracking-[0.15em] text-[#e8c86a]">
          <Zap className="h-3.5 w-3.5" /> Priority DMs
        </p>
        <p className="mt-2 text-xs leading-relaxed text-white/50">{t("priorityDm.settingsLoading")}</p>
      </div>
    );
  }
  return (
    <div className="rounded-xl border border-white/10 bg-black/40 p-3" data-testid="priority-dm-settings">
      <p className="flex items-center gap-1.5 text-xs font-bold uppercase tracking-[0.15em] text-[#e8c86a]">
        <Zap className="h-3.5 w-3.5" /> Priority DMs
      </p>
      {!settings.platform_enabled ? (
        <p className="mt-2 text-xs leading-relaxed text-white/50" data-testid="priority-dm-gate-off">
          {PRIORITY_DM_GATE_OFF_COPY} You can still set your reply window now — it applies when priority DMs are back on.
        </p>
      ) : (
        <p className="mt-2 text-xs leading-relaxed text-white/50">
          Fans pay the platform price to land in your priority lane. Reply inside your window and it is yours — no reply = they are refunded in full, automatically.
        </p>
      )}
      <div className="mt-3 text-[11px] font-semibold text-white/60">
        Platform price
        <p className="mt-1 text-sm font-normal text-white/80" data-testid="priority-dm-price">
          {priceVb} Visual Bucs per priority message — set by the platform, the same for every creator.
        </p>
      </div>
      <label className="mt-2 block text-[11px] font-semibold text-white/60">
        I reply within
        <select value={windowHours} onChange={(e) => setWindowHours(Number(e.target.value))}
          data-testid="priority-dm-window"
          className="mt-1 w-full rounded-lg border border-white/15 bg-black/60 px-3 py-2 text-sm text-white focus:border-[#e8c86a]/60 focus:outline-none">
          <option value={12}>12 hours</option>
          <option value={24}>24 hours</option>
          <option value={48}>2 days</option>
          <option value={72}>3 days</option>
          <option value={168}>7 days</option>
        </select>
      </label>
      <div className="mt-3 flex gap-2">
        {settings.opted_in ? (
          <button type="button" disabled={saving} onClick={() => save(false)} className={ghostButton}
            data-testid="priority-dm-opt-out">Turn off</button>
        ) : (
          <button type="button" disabled={saving} onClick={() => save(true)} className={goldButton}
            data-testid="priority-dm-opt-in">
            <span className="inline-flex items-center gap-1.5"><Save className="h-3.5 w-3.5" /> Turn on</span>
          </button>
        )}
        {settings.opted_in && (
          <button type="button" disabled={saving} onClick={() => save(true)} className={ghostButton}
            data-testid="priority-dm-save">Save</button>
        )}
      </div>
      <p className="mt-2 text-[11px] text-white/50">
        {settings.opted_in ? `On — fans see the ${priceVb} VB price and your reply window before they pay.` : "Off — nobody can buy a priority DM from you."}
      </p>
    </div>
  );
}

export function PriorityDmLane({ api, onOpenConversation }: {
  api: Api;
  onOpenConversation: (conversationId: string) => void;
}) {
  const { t } = useTranslation();
  const [rows, setRows] = useState<PriorityDmRowDto[]>([]);
  /* enabled starts UNKNOWN (null): the gate-off copy may render
     only when a settled load actually reports enabled=false. */
  const [enabled, setEnabled] = useState<boolean | null>(null);
  const [loadFailed, setLoadFailed] = useState(false);
  const load = useCallback(() => {
    setLoadFailed(false);
    api.get("/api/priority-dms/inbox").then(
      (d) => {
        const data = d as { platform_enabled: boolean; priority: PriorityDmRowDto[] };
        setEnabled(data.platform_enabled);
        setRows(data.priority);
      },
      /* Empty-lie fix (Wave 6, B6-01): a failed inbox load is NOT
         "priority DMs are switched off" — the old handler swallowed
         the failure into an empty list while enabled stayed false,
         so the render fell into the platform kill-switch copy (and
         that same copy flashed on every mount while the read was
         still in flight). Now failure shows an error + retry, the
         in-flight read shows a loading line, and the gate-off copy
         renders only on a settled enabled=false — the same honest
         states this file's SettingsCard and Composer already keep. */
      () => { setLoadFailed(true); },
    );
  }, [api]);
  useEffect(() => { load(); }, [load]);

  if (loadFailed) {
    return (
      <div className="py-8 text-center" data-testid="priority-lane-load-error">
        <p className="text-sm text-red-300">{t("priorityDm.laneLoadError")}</p>
        <button type="button" onClick={load} className={`${ghostButton} mt-3`} data-testid="priority-lane-retry">
          {t("priorityDm.retry")}
        </button>
      </div>
    );
  }
  if (enabled === null) {
    return <p className="py-8 text-center text-sm text-white/50" data-testid="priority-lane-loading">{t("priorityDm.laneLoading")}</p>;
  }
  if (!enabled) {
    return <p className="py-8 text-center text-sm text-white/50" data-testid="priority-lane-gate-off">{PRIORITY_DM_GATE_OFF_COPY}</p>;
  }
  if (rows.length === 0) {
    return <p className="py-8 text-center text-sm text-white/50">No priority DMs yet. When a fan pays for one, it lands here — ahead of everything else.</p>;
  }
  return (
    <div className="space-y-2" data-testid="priority-lane">
      {rows.map((r) => (
        <button key={r.id} type="button" disabled={!r.conversation_id}
          onClick={() => r.conversation_id && onOpenConversation(r.conversation_id)}
          className="w-full rounded-xl border border-[#e8c86a]/30 bg-[#e8c86a]/5 p-3 text-left transition hover:border-[#e8c86a]/60">
          <p className="flex items-center justify-between gap-2 text-sm font-semibold">
            <span className="inline-flex items-center gap-1.5"><Zap className="h-3.5 w-3.5 text-[#e8c86a]" /> Priority · {r.amount_vb} VB</span>
            <span className={`rounded-full px-2 py-0.5 text-[10px] font-bold ${r.status === "held" ? "bg-[#e8c86a] text-black" : "bg-white/10 text-white/60"}`}>
              {r.status === "held" ? "WAITING" : r.status.toUpperCase().replace("_", " ")}
            </span>
          </p>
          <p className="mt-1 text-xs text-white/50">{priorityRowLabel(r)}</p>
        </button>
      ))}
    </div>
  );
}

export function PriorityDmComposer({ api, creatorUserId, body, onSent, onNotice }: {
  api: Api;
  creatorUserId: string;
  body: string;
  onSent: () => void;
  onNotice: (msg: string) => void;
}) {
  const { t } = useTranslation();
  const { confirmedFetch } = useConfirmedApi();
  const [status, setStatus] = useState<PriorityStatusResponse | null>(null);
  const [statusFailed, setStatusFailed] = useState(false);
  const [sending, setSending] = useState(false);
  const intentRef = useRef<string>(newPriorityIntentKey());

  const loadStatus = useCallback(() => {
    if (!creatorUserId) return;
    api.get(`/api/priority-dms/status?creator=${encodeURIComponent(creatorUserId)}`).then(
      (d) => {
        setStatus(d as PriorityStatusResponse);
        setStatusFailed(false);
      },
      () => {
        /* Empty-lie fix: a failed status load is NOT "this creator has
           no priority option" — keep status null and raise the honest
           failed state below so the fan can retry. */
        setStatusFailed(true);
      },
    );
  }, [api, creatorUserId]);

  useEffect(() => {
    intentRef.current = newPriorityIntentKey();
    setStatus(null);
    setStatusFailed(false);
    loadStatus();
  }, [loadStatus]);

  if (!status) {
    if (statusFailed) {
      return (
        <p className="flex flex-wrap items-center gap-2 rounded-lg border border-red-500/30 bg-red-500/[0.04] px-3 py-2 text-xs text-red-300" data-testid="priority-dm-status-load-error">
          {t("priorityDmBuy.loadError")}
          <button type="button" onClick={() => loadStatus()}
            className="inline-flex items-center gap-1.5 rounded-full border border-amber-500/30 px-3 py-1 text-xs font-semibold text-amber-200/80 transition hover:bg-amber-500/10">
            {t("priorityDmBuy.retry")}
          </button>
        </p>
      );
    }
    return null;
  }
  if (!status.platform_enabled) return null; // gate off: no surface, no price — settings card carries the honest copy
  if (!canBuyPriority(status)) return null;

  const statement = priorityPurchaseStatement(status);
  async function sendPriority() {
    if (!body.trim()) { onNotice("Write your priority message first — the words above are what gets delivered."); return; }
    setSending(true);
    try {
      /* Paid send (the ruled 100 VB) — rides the standard credit
         confirmation (Stack-50 Wave 3, A-20: /api/priority-dms/send
         is in the credit-costs registry now). The inline purchase
         statement above stays as the pre-send copy. A cancelled
         confirmation sends nothing and charges nothing; the error
         contract below mirrors the injected api.post exactly
         (err.data carries the payload, err.message its error). */
      const res = await confirmedFetch("/api/priority-dms/send", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          creator_user_id: creatorUserId,
          body: body.trim(),
          idempotency_key: intentRef.current,
        }),
      });
      if (!res) return; // user cancelled the credit confirmation (finally resets state)
      const data = (await res.json().catch(() => ({}))) as { error?: string; message?: string };
      if (!res.ok) {
        const err = new Error(data.error ?? "Something glitched — try again.") as Error & { data?: { message?: string } };
        err.data = data;
        throw err;
      }
      intentRef.current = newPriorityIntentKey();
      onNotice("Priority DM sent — it sits at the top of their priority lane. No reply in the stated window refunds you in full.");
      onSent();
    } catch (e) {
      const data = (e as Error & { data?: { message?: string } }).data;
      onNotice(data?.message ?? (plainErrorText(e, "Couldn't send your priority DM.")));
    } finally { setSending(false); }
  }

  return (
    <div className="flex flex-wrap items-center gap-2 rounded-lg border border-[#e8c86a]/30 bg-[#e8c86a]/5 px-3 py-2"
      data-testid="priority-dm-composer">
      <p className="min-w-0 flex-1 text-xs text-white/70">{statement}</p>
      <button type="button" disabled={sending} onClick={sendPriority} className={goldButton}
        data-testid="priority-dm-send">
        <span className="inline-flex items-center gap-1.5"><Zap className="h-3.5 w-3.5" /> Send priority</span>
      </button>
    </div>
  );
}
