import { plainErrorText } from "../../lib/api-error";
import { useIsLightTheme } from "@/hooks/use-is-light-theme";
import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { Droplets, Loader2, Plus, Check, Music2 } from "lucide-react";
import { useAuth } from "@/contexts/AuthContext";
import { useConfirmedApi } from "@/hooks/use-confirmed-api";
import { useToast } from "@/hooks/use-toast";

/* ── Vault Drip ───────────────────────────────────────────────────────────
   Plan hub (/scheduler) tab. Drip unreleased audio to fans over time.
   Pick songs from the vault, set a cadence — Vault Drip lays out the drop
   calendar and creates DRAFT posts in the scheduler (free, pure UI).
   Scheduling the drafts to auto-publish uses the normal scheduler flow.
   Snippet asset generation (if needed) uses normal rates elsewhere. */

interface SongRecord {
  id: string;
  title?: string;
  audioUrl?: string;
  url?: string;
}

interface DripItem {
  songId: string;
  title: string;
  audioUrl: string;
  dropDate: Date;
  caption: string;
}

const inputClass =
  "w-full rounded-xl border border-white/10 bg-white/[0.04] px-4 py-3 text-sm text-white placeholder:text-white/50 focus:border-primary/60 focus:outline-none";

const DRIP_CAPTIONS = [
  "vaultDrip.vault_drip_unreleased_snippet_full_drop_soon",
  "vaultDrip.from_the_vault_let_me_know_if_this_one_caption",
  "vaultDrip.snippet_szn_rate_this_1_10_in_the_comments",
  "vaultDrip.unreleased_heat_should_i_finish_this_one_caption",
];

export default function VaultDripSection() {
  const isLight = useIsLightTheme();
  const { t } = useTranslation();
  const { getAccessToken } = useAuth();
  const { confirmedFetch } = useConfirmedApi();
  const { toast } = useToast();

  const [songs, setSongs] = useState<SongRecord[]>([]);
  const [loadingSongs, setLoadingSongs] = useState(true);
  const [songsFailed, setSongsFailed] = useState(false);
  const [songsRetry, setSongsRetry] = useState(0);
  const [picked, setPicked] = useState<Set<string>>(new Set());
  const [cadenceDays, setCadenceDays] = useState("3");
  const [startDate, setStartDate] = useState(() => new Date().toISOString().slice(0, 10));
  const [plan, setPlan] = useState<DripItem[]>([]);
  const [creating, setCreating] = useState(false);
  const [done, setDone] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    (async () => {
      setSongsFailed(false);
      try {
        const token = await getAccessToken();
        const res = await fetch("/api/songs", {
          headers: token ? { Authorization: `Bearer ${token}` } : {},
        });
        if (!res.ok) throw new Error("songs load failed");
        const data = (await res.json().catch(() => ({}))) as { songs?: SongRecord[] };
        setSongs(data.songs ?? []);
      } catch {
        /* A failed load used to fall into the empty-vault state —
           "No songs in your vault yet" asserted as fact. It now
           lands on the failed branch: the songs are not claimed
           absent, and the retry re-runs the real load. */
        setSongsFailed(true);
      } finally {
        setLoadingSongs(false);
      }
    })();
  }, [getAccessToken, songsRetry]);

  function togglePick(id: string) {
    setPicked((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
    setDone(false);
  }

  function buildPlan() {
    const days = Math.max(1, Math.min(30, parseInt(cadenceDays, 10) || 3));
    const start = new Date(`${startDate}T12:00:00`);
    const chosen = songs.filter((s) => picked.has(s.id));
    const items: DripItem[] = chosen.map((s, i) => {
      const dropDate = new Date(start);
      dropDate.setDate(dropDate.getDate() + i * days);
      const audioUrl = s.audioUrl ?? s.url ?? "";
      return {
        songId: s.id,
        title: s.title ?? `Snippet ${i + 1}`,
        audioUrl,
        dropDate,
        caption: `${t(DRIP_CAPTIONS[i % DRIP_CAPTIONS.length])} 🗓️ Drop ${i + 1}/${chosen.length}`,
      };
    });
    setPlan(items);
    setDone(false);
  }

  async function createDrafts() {
    if (plan.length === 0 || creating) return;
    setCreating(true);
    setError(null);
    try {
      for (const item of plan) {
        /* These posts are DRAFTS (scheduledAt: null): the scheduler
           rail charges its 100 VB registry price only when a post is
           actually scheduled (wantsSchedule on the server), and a
           draft costs 0 — so this rides confirmedFetch with
           skipConfirm, the Hum-analyze house shape for the free leg
           of a priced endpoint. No dialog, no charge claim; the
           confirmed path still attaches the auth token. */
        const res = await confirmedFetch("/api/scheduler/posts", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          skipConfirm: true, // drafts are free — no credit prompt
          body: JSON.stringify({
            mediaUrl: item.audioUrl,
            mediaType: "audio",
            caption: item.caption,
            hashtags: ["vaultdrip", "unreleased", "snippet"],
            platforms: ["tiktok", "instagram"],
            accountIds: [],
            scheduledAt: null, // drafts are free; user schedules from the drafts tab
          }),
        });
        if (!res || !res.ok) throw new Error(`Draft failed for "${item.title}"`);
      }
      setDone(true);
      toast({
        title: t("vaultDrip.draftsCreated", { defaultValue: "Drip drafts created" }),
        description: t("vaultDrip.draftsCreatedDesc", { defaultValue: "Find them in the Drafts tab — schedule each to its drop date." }),
      });
    } catch (e) {
      setError(plainErrorText(e, t("vaultDrip.could_not_create_drafts")));
    } finally {
      setCreating(false);
    }
  }

  return (
    <div className="space-y-6">
      <div className={`${isLight ? "rounded-3xl border border-primary/25 bg-gradient-to-b from-[#F7ECD2] to-[#FCF7EA] p-6 md:p-8" : "rounded-3xl border border-primary/25 bg-gradient-to-b from-[#14100a] to-[#0d0a04] p-6 md:p-8"}`}>
        <div className="flex items-center gap-2 mb-1">
          <Droplets className="h-5 w-5 text-primary" />
          <h3 className="text-lg font-black text-white">{t("vaultDrip.title", { defaultValue: "Vault Drip" })}</h3>
          <span className="ml-auto rounded-full border border-primary/40 bg-primary/10 px-2.5 py-0.5 text-[11px] font-bold text-primary">
            {t("vaultDrip.cost", { defaultValue: "Free" })}
          </span>
        </div>
        <p className="text-sm text-white/50 mb-6">
          {t("vaultDrip.desc", { defaultValue: "Drip unreleased snippets to fans on a schedule. Pick tracks, set the cadence — Vault Drip builds the drop calendar and saves free drafts. Free, pure planning." })}
        </p>

        {loadingSongs ? (
          <div className="flex items-center gap-2 text-white/50 text-sm py-8">
            <Loader2 className="h-4 w-4 animate-spin" /> {t("vaultDrip.loading", { defaultValue: "Loading your vault…" })}
          </div>
        ) : songsFailed ? (
          <div className="py-8 text-center">
            <p className="text-sm text-red-300">
              {t("vaultDrip.loadFailed", { defaultValue: "Your vault couldn't load just now — your songs are safe, this page just couldn't reach them." })}
            </p>
            <button
              type="button"
              onClick={() => { setLoadingSongs(true); setSongsRetry((n) => n + 1); }}
              className="mt-3 rounded-full border border-white/15 px-4 py-1.5 text-xs font-semibold text-white/80 hover:border-white/35"
            >
              {t("vaultDrip.retry", { defaultValue: "Try again" })}
            </button>
          </div>
        ) : songs.length === 0 ? (
          <p className="text-sm text-white/50 py-8 text-center">
            {t("vaultDrip.empty", { defaultValue: "No songs in your vault yet — make one first, then drip it." })}
          </p>
        ) : (
          <>
            <p className="text-[11px] font-bold uppercase tracking-widest text-white/50 mb-2">
              {t("vaultDrip.pick", { defaultValue: "Pick snippets to drip" })}
            </p>
            <div className="grid gap-2 md:grid-cols-2 mb-5 max-h-64 overflow-y-auto pr-1">
              {songs.map((s) => {
                const active = picked.has(s.id);
                return (
                  <button
                    key={s.id}
                    type="button"
                    onClick={() => togglePick(s.id)}
                    className={`flex items-center gap-3 rounded-xl border px-4 py-3 text-left transition ${active ? "border-primary bg-primary/10" : "border-white/10 hover:border-white/30"}`}
                  >
                    <Music2 className={`h-4 w-4 shrink-0 ${active ? "text-primary" : "text-white/50"}`} />
                    <span className={`text-sm font-semibold truncate ${active ? "text-white" : "text-white/70"}`}>
                      {s.title ?? t("publish.untitled")}
                    </span>
                    {active && <Check className="ml-auto h-4 w-4 shrink-0 text-primary" />}
                  </button>
                );
              })}
            </div>

            <div className="grid gap-4 md:grid-cols-2 mb-2">
              <div>
                <label className="text-[11px] font-bold uppercase tracking-widest text-white/50">
                  {t("vaultDrip.cadence", { defaultValue: "Days between drops" })}
                </label>
                <input aria-label={t("vaultDrip.cadence", { defaultValue: "Days between drops" })} type="number" min={1} max={30} value={cadenceDays} onChange={(e) => setCadenceDays(e.target.value)} className={`${inputClass} mt-1.5`} />
              </div>
              <div>
                <label className="text-[11px] font-bold uppercase tracking-widest text-white/50">
                  {t("vaultDrip.start", { defaultValue: "First drop" })}
                </label>
                <input aria-label={t("vaultDrip.start", { defaultValue: "First drop" })} type="date" value={startDate} onChange={(e) => setStartDate(e.target.value)} className={`${inputClass} mt-1.5`} />
              </div>
            </div>

            <button
              type="button"
              onClick={buildPlan}
              disabled={picked.size === 0}
              className="mt-4 inline-flex items-center gap-2 rounded-xl border border-primary/50 bg-primary/10 px-6 py-3 text-sm font-black text-primary transition hover:bg-primary/20 disabled:opacity-40"
            >
              <Plus className="h-4 w-4" />
              {t("vaultDrip.buildPlan", { defaultValue: "Build Drip Plan" })}
            </button>
          </>
        )}
      </div>

      {plan.length > 0 && (
        <div className={`rounded-3xl border p-6 md:p-8 ${isLight ? "border-[#C9A84C]/40 bg-gradient-to-b from-[#FCF7EA] to-[#F4E7C3]" : "border-primary/25 bg-gradient-to-b from-[#14100a] to-[#0d0a04]"}`}>
          <h4 className="text-base font-black text-white mb-4">{t("vaultDrip.plan", { defaultValue: "Your drip calendar" })}</h4>
          <div className="space-y-2.5 mb-6">
            {plan.map((item, i) => (
              <div key={i} className="flex items-center gap-4 rounded-xl border border-white/10 bg-black/40 px-4 py-3">
                <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-primary/15 text-sm font-black text-primary">
                  {i + 1}
                </div>
                <div className="min-w-0">
                  <p className="text-sm font-bold text-white truncate">{item.title}</p>
                  <p className="text-xs text-white/50">
                    {item.dropDate.toLocaleDateString(undefined, { weekday: "short", month: "short", day: "numeric" })}
                  </p>
                </div>
              </div>
            ))}
          </div>
          {error && <p role="alert" className="mb-4 text-sm text-red-400">{error}</p>}
          <button
            type="button"
            onClick={createDrafts}
            disabled={creating || done}
            className="inline-flex items-center gap-2 rounded-xl bg-gradient-to-br from-[#f7dd7f] to-[#C9A84C] px-6 py-3 text-sm font-black text-black transition hover:brightness-110 disabled:opacity-40"
          >
            {creating ? <Loader2 className="h-4 w-4 animate-spin" /> : done ? <Check className="h-4 w-4" /> : <Plus className="h-4 w-4" />}
            {done
              ? t("vaultDrip.draftsDone", { defaultValue: "Drafts created" })
              : t("vaultDrip.createDrafts", { defaultValue: "Create Free Drafts" })}
          </button>
        </div>
      )}
    </div>
  );
}
