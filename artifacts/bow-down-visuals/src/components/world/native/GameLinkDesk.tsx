import { useCallback, useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { CheckCircle2, Gamepad2, Loader2, Receipt } from "lucide-react";
import { useAuth } from "@/contexts/AuthContext";
import { NativeBoard } from "./NativeBoard";
import { NativeCard } from "./NativeCard";
import { NativeEmptyState, NativeErrorState, NativeLoadingState } from "./NativeStates";
import { apiFetch } from "@/lib/social-api";
import {
  GAME_BUCS_LEDGER_TAG,
  GAME_LINK_REDEEM_ENDPOINT,
  GAME_LINKS_ENDPOINT,
  GAME_POOL_ENDPOINT,
  GAME_RECEIPTS_ENDPOINT,
  WEEKLY_QUEST_POOL_VB,
  gameLinkRevokeEndpoint,
  linkRedeemErrorKey,
  normalizeLinkCode,
  parseGameLinks,
  parseGamePool,
  parseGameReceipts,
  questWeekEarnedVb,
  type GameLinkSummary,
  type GamePoolView,
  type GameReceiptShelf,
} from "@/lib/world/game-link-desk";

/* ─── GameLinkDesk — Crownfall Run install linking, in-World ─────
   Stack 50 wave 2, item W2-15, at the Arcade Cabinets station.
   The 2D link-game surface (pages/link-game.tsx redeem +
   components/GameLinksSettings.tsx installs card) had no World
   form — GamesPanels embedded only the web game. This section is
   its native mirror, riding the same /api/game… rails:
   - LINK: type the short code the downloadable game is showing;
     POST /api/game/link-redeem creates the install's credentials
     server-side and the game collects them by polling — no
     password is ever typed here, and nothing about the install's
     token ever renders. Refusals answer in place with the honest
     reason the server returned (unknown / expired / used),
     exactly the 2D page's mapping.
   - INSTALLS: GET /api/game/my-links, the member's own installs
     with the site-side unlink (POST …/my-links/:id/revoke) —
     unlinking revokes the install's credential on the server.
   - RECEIPT SHELF + QUEST-POOL CREDIT: the member's Crownfall
     Run rows out of GET /api/credits/history — settled run
     receipts credit Visual Bucs through the house ledger tagged
     "Crownfall Run", shelf buys debit under the same tag — and
     the member's own receipt credits inside the current quest
     week, against the shared 300 VB weekly pool cap.
   - THE POOL REMAINDER: GET /api/game/my-pool (Stack 50 wave 3,
     B-01) — the member-session rail for the server-computed
     pool view the install-token /api/game/balance door already
     served the game. The desk renders the true remainder from
     that response and frames the member's own week credit
     inside the response's own weekStart (the server's New York
     week) — never a locally re-anchored week. A failed pool
     read shows the pool's error state with a retry and no
     remainder at all, never an invented one.
   Honest states throughout, the 2D card's rule: loading reads
   as loading, a failed load reads as a failure with a retry
   (never dressed up as "no installs" / "no receipts"), and an
   empty account reads as the plain empty state. Members only:
   signed-out walkers never see the section (every rail here is
   requireAuth, as on the 2D page's ProtectedRoute). */

function useAuthToken() {
  const { getAccessToken } = useAuth();
  return getAccessToken;
}

function goldBtn(disabled = false) {
  return `inline-flex items-center justify-center gap-2 rounded-full bg-[#d4af37] px-4 py-2 text-sm font-bold text-black transition hover:scale-105 bdv-touch-target ${disabled ? "opacity-50 hover:scale-100" : ""}`;
}
function chipBtn(isLight: boolean) {
  return `inline-flex items-center gap-1.5 rounded-full border px-3 py-1.5 text-xs font-bold transition bdv-touch-target ${
    isLight ? "border-[#7A5A12]/30 text-[#6B5B36] hover:text-[#2a1e07]" : "border-white/15 text-white/75 hover:text-white"
  }`;
}
function inputCls(isLight: boolean) {
  return `w-full rounded-xl border px-3 py-2 text-sm outline-none bdv-touch-target ${
    isLight
      ? "border-[#C9A84C]/50 bg-white/70 text-[#2a1e07] placeholder:text-[#6B5B36]/60 focus:border-[#7A5A12]"
      : "border-white/15 bg-black/50 text-white placeholder:text-white/50 focus:border-[#d4af37]/60"
  }`;
}
function muted(isLight: boolean) {
  return isLight ? "text-[#6B5B36]" : "text-white/50";
}
function rowCls(isLight: boolean) {
  return `rounded-xl border px-3 py-2 ${isLight ? "border-[#C9A84C]/40 bg-white/50" : "border-white/10 bg-white/5"}`;
}
function sectionTitle(isLight: boolean) {
  return `text-xs font-black uppercase tracking-[0.14em] ${isLight ? "text-[#7A5A12]" : "text-[#e8c86a]"}`;
}

type LinksState =
  | { kind: "loading" }
  | { kind: "error" }
  | { kind: "ready"; links: GameLinkSummary[] };

type ShelfState =
  | { kind: "loading" }
  | { kind: "error" }
  | { kind: "ready"; shelf: GameReceiptShelf };

type PoolState =
  | { kind: "loading" }
  | { kind: "error" }
  | { kind: "ready"; pool: GamePoolView };

export function GameLinkDesk({ isLight }: { isLight: boolean }) {
  const { t, i18n } = useTranslation();
  const { user } = useAuth();
  const getAccessToken = useAuthToken();

  const [code, setCode] = useState("");
  const [linking, setLinking] = useState(false);
  const [linked, setLinked] = useState(false);
  const [linkError, setLinkError] = useState<string | null>(null);

  const [linksState, setLinksState] = useState<LinksState>({ kind: "loading" });
  const [revokingId, setRevokingId] = useState<string | null>(null);
  const [revokeError, setRevokeError] = useState<string | null>(null);

  const [shelfState, setShelfState] = useState<ShelfState>({ kind: "loading" });
  const [poolState, setPoolState] = useState<PoolState>({ kind: "loading" });

  const loadLinks = useCallback(async () => {
    setLinksState({ kind: "loading" });
    try {
      const res = await apiFetch(getAccessToken, GAME_LINKS_ENDPOINT);
      if (!res.ok) throw new Error("my-links read failed");
      const parsed = parseGameLinks(await res.json().catch(() => null));
      if (!parsed) throw new Error("my-links shape failed");
      setLinksState({ kind: "ready", links: parsed });
    } catch {
      setLinksState({ kind: "error" });
    }
  }, [getAccessToken]);

  const loadShelf = useCallback(async () => {
    setShelfState({ kind: "loading" });
    try {
      const res = await apiFetch(getAccessToken, GAME_RECEIPTS_ENDPOINT);
      if (!res.ok) throw new Error("receipts read failed");
      const parsed = parseGameReceipts(await res.json().catch(() => null));
      if (!parsed) throw new Error("receipts shape failed");
      setShelfState({ kind: "ready", shelf: parsed });
    } catch {
      setShelfState({ kind: "error" });
    }
  }, [getAccessToken]);

  const loadPool = useCallback(async () => {
    setPoolState({ kind: "loading" });
    try {
      const res = await apiFetch(getAccessToken, GAME_POOL_ENDPOINT);
      if (!res.ok) throw new Error("pool read failed");
      const parsed = parseGamePool(await res.json().catch(() => null));
      if (!parsed) throw new Error("pool shape failed");
      setPoolState({ kind: "ready", pool: parsed });
    } catch {
      setPoolState({ kind: "error" });
    }
  }, [getAccessToken]);

  useEffect(() => {
    if (!user) return;
    void loadLinks();
    void loadShelf();
    void loadPool();
  }, [user, loadLinks, loadShelf, loadPool]);

  /* Every rail here is members-only — signed-out walkers keep
     the cabinets alone, exactly as the 2D page's gate keeps them
     out of /link-game. */
  if (!user) return null;

  const onLink = async (e: React.FormEvent) => {
    e.preventDefault();
    const entered = normalizeLinkCode(code);
    if (!entered) {
      setLinkError(t("gameLink.errorEmpty"));
      return;
    }
    setLinking(true);
    setLinkError(null);
    try {
      const res = await apiFetch(getAccessToken, GAME_LINK_REDEEM_ENDPOINT, {
        method: "POST",
        body: JSON.stringify({ code: entered }),
      });
      if (res.ok) {
        setLinked(true);
        setCode("");
        void loadLinks();
        return;
      }
      const data = (await res.json().catch(() => null)) as { code?: string } | null;
      setLinkError(t(linkRedeemErrorKey(data?.code)));
    } catch {
      setLinkError(t("gameLink.errorGeneric"));
    } finally {
      setLinking(false);
    }
  };

  const onRevoke = async (id: string) => {
    setRevokingId(id);
    setRevokeError(null);
    try {
      const res = await apiFetch(getAccessToken, gameLinkRevokeEndpoint(id), { method: "POST" });
      if (!res.ok) throw new Error("revoke failed");
      await loadLinks();
    } catch {
      setRevokeError(t("gameLink.unlinkError"));
    } finally {
      setRevokingId(null);
    }
  };

  const formatDate = (iso: string) => new Date(iso).toLocaleDateString(i18n.language);

  return (
    <NativeBoard isLight={isLight} title={t("gameLink.worldBoardTitle")}>
      <NativeCard isLight={isLight}>
        <div className="space-y-4" data-testid="world-game-link">
          {/* ── Link an install — the /link-game redeem, in-World ── */}
          <div data-testid="world-game-link-redeem">
            <p className={`flex items-center gap-2 text-sm font-black ${isLight ? "text-[#2a1e07]" : "text-white"}`}>
              <Gamepad2 className="h-4 w-4 text-[#d4af37]" /> {t("gameLink.title")}
            </p>
            <p className={`mt-1 text-xs ${muted(isLight)}`}>{t("gameLink.subtitle")}</p>
            {linked ? (
              <div className="mt-3" data-testid="world-game-link-success">
                <p className="flex items-center gap-1.5 text-sm font-bold text-emerald-400">
                  <CheckCircle2 className="h-4 w-4" /> {t("gameLink.successTitle")}
                </p>
                <p className={`mt-1 text-sm ${muted(isLight)}`}>{t("gameLink.successBody")}</p>
                <button
                  type="button"
                  onClick={() => setLinked(false)}
                  className={`${chipBtn(isLight)} mt-3`}
                >
                  {t("gameLink.linkAnother")}
                </button>
              </div>
            ) : (
              <form onSubmit={(e) => void onLink(e)} className="mt-3">
                <label htmlFor="world-game-link-code" className={`text-xs font-semibold uppercase tracking-wider ${muted(isLight)}`}>
                  {t("gameLink.codeLabel")}
                </label>
                <input
                  id="world-game-link-code"
                  data-testid="world-game-link-code-input"
                  value={code}
                  onChange={(e) => setCode(e.target.value.toUpperCase())}
                  placeholder={t("gameLink.codePlaceholder")}
                  autoComplete="off"
                  autoCapitalize="characters"
                  spellCheck={false}
                  maxLength={16}
                  className={`${inputCls(isLight)} mt-2 text-center text-2xl font-black uppercase tracking-[0.3em]`}
                />
                {linkError ? (
                  <p data-testid="world-game-link-error" className="mt-2 text-xs font-semibold text-red-400">
                    {linkError}
                  </p>
                ) : null}
                <button
                  type="submit"
                  disabled={linking}
                  data-testid="world-game-link-submit"
                  className={`${goldBtn(linking)} mt-3 w-full`}
                >
                  {linking ? (
                    <>
                      <Loader2 className="h-4 w-4 animate-spin" />
                      {t("gameLink.linkingButton")}
                    </>
                  ) : (
                    t("gameLink.linkButton")
                  )}
                </button>
              </form>
            )}
          </div>

          {/* ── Linked installs — the Settings card's list + unlink ── */}
          <div className="border-t border-[#d4af37]/25 pt-3" data-testid="world-game-link-installs">
            <p className={sectionTitle(isLight)}>{t("gameLink.settingsTitle")}</p>
            <p className={`mt-1 text-xs ${muted(isLight)}`}>{t("gameLink.settingsDescription")}</p>
            <div className="mt-2">
              {linksState.kind === "loading" ? (
                <NativeLoadingState isLight={isLight} message={t("gameLink.loadingText")} />
              ) : linksState.kind === "error" ? (
                <div data-testid="world-game-link-installs-error">
                  <NativeErrorState
                    isLight={isLight}
                    title={t("gameLink.loadError")}
                    message={t("gameLink.loadError")}
                    onRetry={() => void loadLinks()}
                  />
                </div>
              ) : linksState.links.length === 0 ? (
                <NativeEmptyState isLight={isLight} message={t("gameLink.emptyText")} />
              ) : (
                <ul className="space-y-1.5">
                  {linksState.links.map((link) => (
                    <li key={link.id} data-testid="world-game-link-row" className={rowCls(isLight)}>
                      <div className="flex flex-wrap items-center gap-2">
                        <div className="min-w-0 flex-1">
                          <p className={`truncate text-sm font-bold ${isLight ? "text-[#2a1e07]" : "text-white"}`}>
                            {t("gameLink.installFallbackName")} · {link.installId}
                          </p>
                          <p className={`mt-0.5 text-xs ${muted(isLight)}`}>
                            {t("gameLink.linkedLabel", { date: formatDate(link.createdAt) })}
                            {" · "}
                            {link.lastUsedAt
                              ? t("gameLink.lastUsedLabel", { date: formatDate(link.lastUsedAt) })
                              : t("gameLink.neverUsed")}
                          </p>
                        </div>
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
                            data-testid="world-game-link-unlink"
                            className="inline-flex items-center gap-1.5 rounded-full border border-red-500/40 bg-red-500/10 px-3 py-1.5 text-xs font-bold text-red-400 transition hover:bg-red-500/20 disabled:opacity-60 bdv-touch-target"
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
              {revokeError ? (
                <p data-testid="world-game-link-unlink-error" className="mt-2 text-xs font-semibold text-red-400">
                  {revokeError}
                </p>
              ) : null}
            </div>
          </div>

          {/* ── The receipt shelf + this week's quest-pool credit ── */}
          <div className="border-t border-[#d4af37]/25 pt-3" data-testid="world-game-link-receipts">
            <p className={`flex items-center gap-2 ${sectionTitle(isLight)}`}>
              <Receipt className="h-3.5 w-3.5" /> {t("gameLink.receiptsTitle")}
            </p>
            <p className={`mt-1 text-xs ${muted(isLight)}`}>{t("gameLink.receiptsIntro")}</p>
            {/* The pool remainder — the server-computed view on
                its own member rail. A failed read is an error
                state with a retry and NO remainder line: the desk
                never invents what is left in the pool. */}
            <div className="mt-2">
              {poolState.kind === "loading" ? (
                <NativeLoadingState isLight={isLight} message={t("gameLink.loadingText")} />
              ) : poolState.kind === "error" ? (
                <div data-testid="world-game-link-pool-error">
                  <NativeErrorState
                    isLight={isLight}
                    title={t("gameLink.poolLoadError")}
                    message={t("gameLink.poolLoadError")}
                    onRetry={() => void loadPool()}
                  />
                </div>
              ) : (
                <p
                  data-testid="world-game-link-pool-remaining-line"
                  className={`rounded-xl border px-3 py-2 text-xs font-semibold ${isLight ? "border-[#C9A84C]/40 bg-white/50 text-[#6B5B36]" : "border-white/10 bg-white/5 text-white/70"}`}
                >
                  {t("gameLink.poolRemainingLine", {
                    remaining: poolState.pool.remainingVb.toLocaleString(i18n.language),
                    spent: poolState.pool.spentVb.toLocaleString(i18n.language),
                    cap: poolState.pool.capVb.toLocaleString(i18n.language),
                  })}
                </p>
              )}
            </div>
            <div className="mt-2">
              {shelfState.kind === "loading" ? (
                <NativeLoadingState isLight={isLight} message={t("gameLink.loadingText")} />
              ) : shelfState.kind === "error" ? (
                <div data-testid="world-game-link-receipts-error">
                  <NativeErrorState
                    isLight={isLight}
                    title={t("gameLink.receiptsLoadError")}
                    message={t("gameLink.receiptsLoadError")}
                    onRetry={() => void loadShelf()}
                  />
                </div>
              ) : (
                <>
                  {/* The member's own week credit, framed inside
                      the SERVER's week (the pool response's
                      weekStart): until the pool view lands there
                      is no honest week to frame it in, so the
                      line waits for the pool rather than naming
                      a locally anchored week. */}
                  {poolState.kind === "ready" ? (
                    <p
                      data-testid="world-game-link-pool-line"
                      className={`rounded-xl border px-3 py-2 text-xs font-semibold ${isLight ? "border-[#C9A84C]/40 bg-white/50 text-[#6B5B36]" : "border-white/10 bg-white/5 text-white/70"}`}
                    >
                      {t("gameLink.poolLine", {
                        amount: questWeekEarnedVb(
                          shelfState.shelf.receipts,
                          poolState.pool.weekStart,
                        ).toLocaleString(i18n.language),
                        cap: WEEKLY_QUEST_POOL_VB.toLocaleString(i18n.language),
                      })}
                    </p>
                  ) : null}
                  {shelfState.shelf.receipts.length === 0 ? (
                    <NativeEmptyState isLight={isLight} message={t("gameLink.receiptsEmpty")} />
                  ) : (
                    <ul className="mt-2 space-y-1.5">
                      {shelfState.shelf.receipts.slice(0, 20).map((r) => (
                        <li key={r.id} data-testid="world-game-link-receipt-row" className={rowCls(isLight)}>
                          <div className="flex flex-wrap items-center gap-2">
                            <span className={`min-w-0 flex-1 text-sm font-bold ${isLight ? "text-[#2a1e07]" : "text-white"}`}>
                              {r.kind === "earned" ? t("gameLink.receiptEarned") : t("gameLink.receiptSpent")}
                            </span>
                            {r.dateIso ? (
                              <span className={`text-xs ${muted(isLight)}`}>{formatDate(r.dateIso)}</span>
                            ) : null}
                            <span className={`text-sm font-black ${r.kind === "earned" ? "text-emerald-400" : "text-[#d4af37]"}`}>
                              {r.kind === "earned" ? "+" : "−"}{r.amountVb.toLocaleString(i18n.language)} VB
                            </span>
                          </div>
                        </li>
                      ))}
                    </ul>
                  )}
                  <p className={`mt-2 text-[11px] ${muted(isLight)}`}>
                    {GAME_BUCS_LEDGER_TAG} · {t("gameLink.settingsNote")}
                  </p>
                </>
              )}
            </div>
          </div>
        </div>
      </NativeCard>
    </NativeBoard>
  );
}
