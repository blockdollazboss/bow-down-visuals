import { apiErrorMessage } from "../../lib/api-error";
import { useEffect, useState } from "react";
import { Loader2, Shield, ShieldPlus, X } from "lucide-react";
import { useAuth } from "@/contexts/AuthContext";
import { apiFetch } from "@/lib/social-api";
import { useTranslation } from "react-i18next";

/* ─── Channel moderators — appointment settings ───────────────────────────
   Lives with the creator's stream/chat settings in the studio. The
   creator appoints moderators from their community by creator
   profile name; appointed mods can delete messages and mute
   chatters in every stream on the channel (never the creator, never
   another mod — the server enforces the same rules). States are
   honest: loading, a real empty state, server errors surface
   instead of pretending — and the server's deliberate NO_PROFILE
   answer (the caller has no creator profile yet, so there is no
   channel for moderators to belong to) renders as its own
   create-a-profile state, never as a load error: retrying a
   missing profile can never succeed. */

interface ModeratorDto {
  userId: string;
  displayName: string;
  avatarUrl: string | null;
  slug: string | null;
  appointedAt: string;
}

type LoadState = "loading" | "ready" | "error" | "noprofile";

export default function ChannelModerators({ className = "" }: { className?: string }) {
  const { getAccessToken } = useAuth();
  const { t } = useTranslation();
  const [moderators, setModerators] = useState<ModeratorDto[]>([]);
  const [load, setLoad] = useState<LoadState>("loading");
  const [slug, setSlug] = useState("");
  const [working, setWorking] = useState(false);
  const [note, setNote] = useState<string | null>(null);

  async function call(path: string, init?: RequestInit): Promise<{ status: number; json: any }> {
    const res = await apiFetch(getAccessToken, path, init);
    return { status: res.status, json: await res.json().catch(() => null) };
  }

  async function refresh() {
    try {
      const { status, json } = await call("/api/live/moderators");
      /* The server's contract: a creator with no profile yet gets a
         deliberate 400 NO_PROFILE — a designed answer, not a failed
         load. It renders the honest create-a-profile state below. */
      if (status === 400 && json?.code === "NO_PROFILE") {
        setLoad("noprofile");
        return;
      }
      if (status !== 200) throw new Error("load failed");
      setModerators((json.moderators ?? []) as ModeratorDto[]);
      setLoad("ready");
    } catch {
      setLoad("error");
    }
  }

  useEffect(() => {
    void refresh();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  async function appoint() {
    const value = slug.trim();
    if (!value || working) return;
    setWorking(true);
    setNote(null);
    try {
      const { status, json } = await call("/api/live/moderators", {
        method: "POST",
        body: JSON.stringify({ profileSlug: value }),
      });
      if (status === 201) {
        setModerators((json.moderators ?? []) as ModeratorDto[]);
        setSlug("");
        setNote(t("wave9.channelModerators.appointSuccess"));
      } else {
        setNote(apiErrorMessage(json, t("wave9.channelModerators.appointFailed")));
      }
    } catch {
      setNote(t("wave9.channelModerators.appointFailedRetry"));
    }
    setWorking(false);
  }

  async function remove(userId: string) {
    setWorking(true);
    setNote(null);
    try {
      const { status, json } = await call(`/api/live/moderators/${userId}`, { method: "DELETE" });
      if (status === 200) setModerators((json.moderators ?? []) as ModeratorDto[]);
      else setNote(apiErrorMessage(json, t("wave9.channelModerators.removeFailed")));
    } catch {
      setNote(t("wave9.channelModerators.removeFailedRetry"));
    }
    setWorking(false);
  }

  return (
    <section
      className={`rounded-2xl border border-[#C9A84C]/25 bg-[#0d0a04] p-4 text-white ${className}`}
      data-testid="channel-moderators"
    >
      <h3 className="flex items-center gap-2 text-sm font-black uppercase tracking-widest text-[#fbbf24]">
        <Shield className="h-4 w-4" /> {t("wave9.channelModerators.heading")}
      </h3>
      <p className="mt-1 text-xs text-white/50">
        {t("wave9.channelModerators.blurb")}
      </p>

      {load === "loading" && (
        <p className="mt-3 flex items-center gap-2 text-sm text-white/50">
          <Loader2 className="h-4 w-4 animate-spin text-amber-400" /> {t("wave9.channelModerators.loading")}
        </p>
      )}
      {load === "error" && (
        <div className="mt-3" data-testid="moderators-error">
          <p className="text-sm font-bold">{t("wave9.channelModerators.loadError")}</p>
          <button
            type="button"
            onClick={() => void refresh()}
            className="mt-2 rounded-full bg-amber-400 px-4 py-1.5 text-xs font-bold text-black transition hover:scale-105"
          >
            {t("wave9.channelModerators.tryAgain")}
          </button>
        </div>
      )}
      {load === "noprofile" && (
        <p className="mt-3 text-sm text-white/50" data-testid="moderators-no-profile">
          {t("wave9.channelModerators.noProfile")}
        </p>
      )}
      {load === "ready" && (
        <>
          {moderators.length === 0 ? (
            <p className="mt-3 text-sm text-white/50" data-testid="moderators-empty">
              {t("wave9.channelModerators.noneYet")}
            </p>
          ) : (
            <ul className="mt-3 space-y-2">
              {moderators.map((m) => (
                <li key={m.userId} className="flex items-center gap-2.5" data-testid="moderator-row">
                  {m.avatarUrl ? (
                    <img loading="lazy" src={m.avatarUrl} alt="" className="h-8 w-8 rounded-full object-cover" />
                  ) : (
                    <span className="flex h-8 w-8 items-center justify-center rounded-full bg-sky-400/15 text-xs font-bold text-sky-200">
                      {m.displayName[0] ?? "?"}
                    </span>
                  )}
                  <span className="min-w-0 flex-1">
                    <span className="block truncate text-sm font-bold">{m.displayName}</span>
                    {m.slug && <span className="block text-xs text-white/50">@{m.slug}</span>}
                  </span>
                  <span className="rounded-full bg-sky-400/20 px-1.5 py-px text-[10px] font-black uppercase tracking-wide text-sky-200">
                    {t("wave9.channelModerators.modBadge")}
                  </span>
                  <button
                    type="button"
                    onClick={() => void remove(m.userId)}
                    disabled={working}
                    className="inline-flex items-center gap-1 rounded-full border border-white/15 px-2 py-0.5 text-[10px] font-bold text-white/60 hover:border-red-400/60 hover:text-red-200 disabled:opacity-40"
                    data-testid="moderator-remove"
                  >
                    <X className="h-3 w-3" /> {t("wave9.channelModerators.removeButton")}
                  </button>
                </li>
              ))}
            </ul>
          )}

          <div className="mt-3 flex items-center gap-2">
            <input
              value={slug}
              onChange={(e) => setSlug(e.target.value)}
              placeholder={t("wave9.channelModerators.profilePlaceholder")}
              aria-label={t("wave9.channelModerators.profileAriaLabel")}
              className="min-w-0 flex-1 rounded-full border border-white/15 bg-white/5 px-4 py-2 text-sm text-white placeholder:text-white/50 focus:border-[#C9A84C]/70 focus:outline-none"
              data-testid="moderator-slug"
            />
            <button
              type="button"
              onClick={() => void appoint()}
              disabled={working || !slug.trim()}
              className="inline-flex shrink-0 items-center gap-1.5 rounded-full bg-amber-400 px-4 py-2 text-sm font-black text-black transition hover:scale-105 disabled:cursor-not-allowed disabled:opacity-40"
              data-testid="moderator-appoint"
            >
              {working ? <Loader2 className="h-4 w-4 animate-spin" /> : <ShieldPlus className="h-4 w-4" />} {t("wave9.channelModerators.appointButton")}
            </button>
          </div>
          {note && (
            <p className="mt-2 text-xs font-semibold text-amber-200/90" role="alert" data-testid="moderator-note">
              {note}
            </p>
          )}
        </>
      )}
    </section>
  );
}
