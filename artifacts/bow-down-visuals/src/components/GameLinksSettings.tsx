import { useCallback, useEffect, useState } from "react";
import { Link } from "wouter";
import { useTranslation } from "react-i18next";
import { Gamepad2, Loader2 } from "lucide-react";
import { useAuth } from "@/contexts/AuthContext";
import { useIsLightTheme } from "@/hooks/use-is-light-theme";
import { apiFetch } from "@/lib/social-api";

/* ─── Crownfall Run installs (Stack D, Nov 16) ─────────────────────────
   The site side of the game link: every install of the downloadable
   Crownfall Run game that is linked to this account, with the
   unlink door. Unlinking revokes the install's credential on the
   server (its token authenticates nothing from that moment); the
   install can link again fresh from the game. The list reads
   GET /api/game/my-links and revokes through
   POST /api/game/my-links/:id/revoke — both members-only, and the
   server only ever answers with the caller's own installs.
   Honest states throughout: loading reads as loading, a failed
   load reads as a failure with a retry (never dressed up as "no
   installs"), and an empty account reads as the plain empty state
   that names the door (/link-game) where linking happens. */
interface GameLinkSummary {
  id: string;
  installId: string;
  createdAt: string;
  lastUsedAt: string | null;
  revokedAt: string | null;
  active: boolean;
}

type LoadState =
  | { kind: "loading" }
  | { kind: "error" }
  | { kind: "ready"; links: GameLinkSummary[] };

export function GameLinksSettings() {
  const { t } = useTranslation();
  const isLight = useIsLightTheme();
  const { user, getAccessToken } = useAuth();
  const [state, setState] = useState<LoadState>({ kind: "loading" });
  const [revokingId, setRevokingId] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);

  const load = useCallback(async () => {
    setState({ kind: "loading" });
    try {
      const res = await apiFetch(getAccessToken, "/api/game/my-links");
      if (!res.ok) throw new Error("my-links read failed");
      const data = (await res.json()) as { links: GameLinkSummary[] };
      setState({ kind: "ready", links: Array.isArray(data.links) ? data.links : [] });
    } catch {
      setState({ kind: "error" });
    }
  }, [getAccessToken]);

  useEffect(() => {
    void load();
  }, [load]);

  if (!user) return null;

  async function onRevoke(id: string) {
    setRevokingId(id);
    setActionError(null);
    try {
      const res = await apiFetch(getAccessToken, `/api/game/my-links/${id}/revoke`, { method: "POST" });
      if (!res.ok) throw new Error("revoke failed");
      await load();
    } catch {
      setActionError(t("gameLink.unlinkError"));
    } finally {
      setRevokingId(null);
    }
  }

  const formatDate = (iso: string) => new Date(iso).toLocaleDateString();

  return (
    <section
      className={`rounded-2xl border p-5 md:p-6 ${isLight ? "border-[#C9A84C]/40 bg-gradient-to-b from-[#FCF7EA] to-[#F4E7C3]" : "border-primary/25 bg-gradient-to-b from-[#14100a] to-[#0d0a04]"}`}
      data-testid="game-links-settings"
    >
      <div className="flex items-center gap-3">
        <span className="flex h-9 w-9 items-center justify-center rounded-xl border border-primary/30 bg-primary/10">
          <Gamepad2 className="h-4 w-4 text-primary" />
        </span>
        <div>
          <h2 className={`text-lg font-bold ${isLight ? "text-[#2A1E07]" : "text-white"}`}>
            {t("gameLink.settingsTitle")}
          </h2>
          <p className={`text-xs ${isLight ? "text-[#6B5B36]" : "text-white/50"}`}>
            {t("gameLink.settingsDescription")}
          </p>
        </div>
      </div>

      <div className="mt-5">
        {state.kind === "loading" ? (
          <p data-testid="game-links-loading" className={`flex items-center gap-2 text-sm ${isLight ? "text-[#6B5B36]" : "text-white/50"}`}>
            <Loader2 className="h-4 w-4 animate-spin" />
            {t("gameLink.loadingText")}
          </p>
        ) : state.kind === "error" ? (
          <div data-testid="game-links-error">
            <p className="text-sm font-semibold text-red-400">{t("gameLink.loadError")}</p>
            <button
              type="button"
              onClick={() => void load()}
              className="mt-3 inline-flex items-center rounded-full border border-[#d4a017]/40 bg-[#d4a017]/10 px-4 py-1.5 text-sm font-semibold text-[#fbbf24] transition hover:bg-[#d4a017]/20"
            >
              {t("gameLink.retryButton")}
            </button>
          </div>
        ) : state.links.length === 0 ? (
          <div data-testid="game-links-empty">
            <p className={`text-sm ${isLight ? "text-[#6B5B36]" : "text-white/55"}`}>
              {t("gameLink.emptyText")}
            </p>
            {/* The empty state names the /link-game flow — the door
                rides inside the same state (dead-end law), labelled
                with the link page's own real name. */}
            <Link
              href="/link-game"
              data-testid="game-links-link-door"
              className="mt-3 inline-flex items-center rounded-full border border-[#d4a017]/40 bg-[#d4a017]/10 px-4 py-1.5 text-sm font-semibold text-[#fbbf24] transition hover:bg-[#d4a017]/20"
            >
              {t("gameLink.pageTitle")}
            </Link>
          </div>
        ) : (
          <ul className="space-y-3">
            {state.links.map((link) => (
              <li
                key={link.id}
                data-testid="game-link-row"
                className={`flex flex-wrap items-center justify-between gap-3 rounded-xl border px-4 py-3 ${
                  isLight ? "border-[#C9A84C]/40 bg-white/50" : "border-white/10 bg-black/30"
                }`}
              >
                <div className="min-w-0">
                  <p className={`truncate text-sm font-bold ${isLight ? "text-[#2A1E07]" : "text-white"}`}>
                    {t("gameLink.installFallbackName")} · {link.installId}
                  </p>
                  <p className={`mt-0.5 text-xs ${isLight ? "text-[#6B5B36]" : "text-white/50"}`}>
                    {t("gameLink.linkedLabel", { date: formatDate(link.createdAt) })}
                    {" · "}
                    {link.lastUsedAt
                      ? t("gameLink.lastUsedLabel", { date: formatDate(link.lastUsedAt) })
                      : t("gameLink.neverUsed")}
                  </p>
                </div>
                <div className="flex items-center gap-3">
                  <span
                    className={`rounded-full px-2.5 py-1 text-[11px] font-black uppercase tracking-wider ${
                      link.active
                        ? "bg-emerald-500/15 text-emerald-400"
                        : isLight
                          ? "bg-black/5 text-[#6B5B36]"
                          : "bg-white/10 text-white/50"
                    }`}
                  >
                    {link.active ? t("gameLink.activeLabel") : t("gameLink.revokedLabel")}
                  </span>
                  {link.active ? (
                    <button
                      type="button"
                      disabled={revokingId === link.id}
                      onClick={() => void onRevoke(link.id)}
                      data-testid="game-link-unlink"
                      className="inline-flex items-center gap-1.5 rounded-full border border-red-500/40 bg-red-500/10 px-3 py-1.5 text-sm font-semibold text-red-400 transition hover:bg-red-500/20 disabled:opacity-60"
                    >
                      {revokingId === link.id ? (
                        <>
                          <Loader2 className="h-3.5 w-3.5 animate-spin" />
                          {t("gameLink.unlinkingButton")}
                        </>
                      ) : (
                        t("gameLink.unlinkButton")
                      )}
                    </button>
                  ) : null}
                </div>
              </li>
            ))}
          </ul>
        )}
        {actionError ? (
          <p role="alert" data-testid="game-links-action-error" className="mt-3 text-sm font-semibold text-red-400">
            {actionError}
          </p>
        ) : null}
      </div>
    </section>
  );
}
