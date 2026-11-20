import { useCallback, useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { ArrowDown, ArrowUp, CheckCircle2, Crown, Loader2 } from "lucide-react";
import { useAuth } from "@/contexts/AuthContext";
import { useActiveArtist } from "@/contexts/ActiveArtistContext";
import type { ArtistVault } from "@/components/ArtistVaultSelector";
import { NativeCard } from "@/components/world/native/NativeCard";
import { NativeEmptyState, NativeErrorState, NativeLoadingState } from "@/components/world/native/NativeStates";
import { useDeskAuthHeaders } from "@/components/world/native/CreateDeskLeaf";
import {
  ARTIST_VAULTS_PATH,
  SPOTLIGHT_ORDER_PATH,
  buildSpotlightOrderBody,
  moveSpotlightVault,
  orderArtistVaults,
  parseArtistVaults,
  spotlightOrderChanged,
} from "@/lib/world/choose-artist-desk";

/* ─── Choose Artist, in-World (Stack 50 wave 4, B4-10) ────────
   The 2D studio picker (/choose-artist) — set the active
   artist, skip the pick, arrange the spotlight order — had no
   World surface, while World desks everywhere READ the active
   artist (Carousel, Promo Clip, Translator…). A walker was
   stuck with whichever persona was active when they entered.
   This compact switcher stacks at the My Studio board — the
   studio door that names the vault — on the page's own rails
   (lib/world/choose-artist-desk.ts is the seam):
   - the roster reads GET /api/artist-vaults;
   - the pick writes through the SAME ActiveArtistContext the
     page writes (setActiveArtist / skipArtistChoice), so every
     desk consuming useActiveArtist re-renders on the new
     persona in place — no rail, no ejection;
   - the spotlight order moves with up/down buttons (the
     page's drag, in compact form) and persists via
     PUT /api/artist-vaults/spotlight-order with the page's
     exact body; a failed save restores the server's order and
     says so, exactly as the page's moveToSlot does.
   Honest states: a failed roster read is an error + retry,
   never the no-profiles empty state. Members only — the board
   never reaches guests, and the desk self-gates on the
   signed-in user like its board siblings. */

type RosterState = { kind: "loading" } | { kind: "error" } | { kind: "ready"; rows: ArtistVault[] };

export function ChooseArtistDesk({ isLight }: { isLight: boolean }) {
  const { t } = useTranslation();
  const { user } = useAuth();
  const deskHeaders = useDeskAuthHeaders();
  const { activeArtist, setActiveArtist, skipArtistChoice, artistChoiceSkipped } = useActiveArtist();

  const [roster, setRoster] = useState<RosterState>({ kind: "loading" });
  const [note, setNote] = useState<string | null>(null);
  const [orderError, setOrderError] = useState(false);
  const [savingOrder, setSavingOrder] = useState(false);

  const muted = isLight ? "text-[#6B5B36]" : "text-white/50";
  const strong = isLight ? "text-[#2a1e07]" : "text-white";
  const goldBtn =
    "inline-flex items-center gap-1.5 rounded-full bg-[#d4af37] px-3.5 py-1.5 text-xs font-bold text-black transition hover:scale-105 disabled:opacity-50 disabled:hover:scale-100 bdv-touch-target";
  const chipBtn = `inline-flex items-center gap-1.5 rounded-full border px-3 py-1.5 text-xs font-bold transition bdv-touch-target disabled:opacity-50 ${
    isLight ? "border-[#7A5A12]/30 text-[#6B5B36] hover:text-[#2a1e07]" : "border-white/15 text-white/75 hover:text-white"
  }`;
  const iconBtn = `inline-flex h-8 w-8 items-center justify-center rounded-full border transition bdv-touch-target disabled:opacity-40 ${
    isLight ? "border-[#7A5A12]/30 text-[#6B5B36] hover:text-[#2a1e07]" : "border-white/15 text-white/75 hover:text-white"
  }`;

  const load = useCallback(async () => {
    setRoster({ kind: "loading" });
    try {
      const res = await fetch(ARTIST_VAULTS_PATH, { headers: await deskHeaders() });
      if (!res.ok) throw new Error(`artist-vaults ${res.status}`);
      const parsed = parseArtistVaults(await res.json().catch(() => null));
      if (!parsed) throw new Error("artist-vaults shape");
      setRoster({ kind: "ready", rows: parsed });
    } catch {
      setRoster({ kind: "error" });
    }
  }, [deskHeaders]);

  useEffect(() => {
    if (!user) return;
    void load();
  }, [user, load]);

  if (!user) return null;

  const rows = roster.kind === "ready" ? orderArtistVaults(roster.rows) : [];

  const pick = (vault: ArtistVault) => {
    setActiveArtist(vault);
    setNote(t("worldChooseArtist.activeNote", { name: vault.artist_name }));
  };

  const skip = () => {
    /* The page's own skip: no artist active, and the visit's
       "not now" recorded so gates respect it — synchronous,
       never hostage to the network. In-World there is no
       navigation to make: the walker simply stays in the room. */
    setActiveArtist(null);
    skipArtistChoice();
    setNote(t("worldChooseArtist.skippedNote"));
  };

  const move = async (vault: ArtistVault, direction: "up" | "down") => {
    if (roster.kind !== "ready" || savingOrder) return;
    const moved = moveSpotlightVault(roster.rows, vault.id, direction);
    if (!spotlightOrderChanged(rows, moved)) return;
    const prev = roster.rows;
    setRoster({ kind: "ready", rows: moved });
    setSavingOrder(true);
    setOrderError(false);
    setNote(null);
    try {
      const res = await fetch(SPOTLIGHT_ORDER_PATH, {
        method: "PUT",
        headers: { "Content-Type": "application/json", ...(await deskHeaders()) },
        body: JSON.stringify(buildSpotlightOrderBody(moved)),
      });
      if (!res.ok) throw new Error(`spotlight-order ${res.status}`);
      setNote(t("worldChooseArtist.orderSaved"));
    } catch {
      /* The server never took the new order — restore the order
         it holds and say so (the page's own discipline). */
      setRoster({ kind: "ready", rows: prev });
      setOrderError(true);
    } finally {
      setSavingOrder(false);
    }
  };

  return (
    <NativeCard isLight={isLight} title={t("worldChooseArtist.deskTitle")}>
      <div className="space-y-3" data-testid="world-choose-artist-desk">
        <p className={`flex items-start gap-2 text-xs ${muted}`}>
          <Crown className="mt-0.5 h-3.5 w-3.5 shrink-0 text-[#d4af37]" />
          <span>{t("worldChooseArtist.tagline")}</span>
        </p>

        {note ? (
          <p className={`text-xs font-semibold ${isLight ? "text-[#92600a]" : "text-amber-200"}`} role="status">
            {note}
          </p>
        ) : null}
        {orderError ? (
          <p className="text-xs font-semibold text-red-400" role="alert">
            {t("worldChooseArtist.orderFailed")}
          </p>
        ) : null}

        {roster.kind === "loading" ? (
          <NativeLoadingState isLight={isLight} message={t("worldChooseArtist.loading")} />
        ) : roster.kind === "error" ? (
          <div data-testid="world-choose-artist-failed">
            <NativeErrorState
              isLight={isLight}
              title={t("worldChooseArtist.loadFailedTitle")}
              message={t("worldChooseArtist.loadFailedMessage")}
              onRetry={() => void load()}
            />
          </div>
        ) : rows.length === 0 ? (
          <NativeEmptyState isLight={isLight} message={t("worldChooseArtist.emptyMessage")} />
        ) : (
          <>
            <p className={`text-xs font-black uppercase tracking-[0.12em] ${muted}`}>
              {t("worldChooseArtist.spotlightHeading")}
            </p>
            <ul className="space-y-1.5">
              {rows.map((vault, i) => {
                const isActive = activeArtist?.id === vault.id;
                return (
                  <li
                    key={vault.id}
                    data-testid="world-choose-artist-row"
                    className={`flex flex-wrap items-center gap-2 rounded-xl border px-3 py-2.5 ${
                      isLight ? "border-[#C9A84C]/40 bg-white/50" : "border-white/10 bg-white/5"
                    }`}
                  >
                    {vault.reference_image_url ? (
                      <img
                        src={vault.reference_image_url}
                        alt={vault.artist_name}
                        className="h-9 w-9 shrink-0 rounded-full object-cover"
                        loading="lazy"
                      />
                    ) : (
                      <span className={`flex h-9 w-9 shrink-0 items-center justify-center rounded-full ${isLight ? "bg-[#F3E9CF]" : "bg-white/10"}`}>
                        <Crown className="h-4 w-4 text-[#d4af37]" />
                      </span>
                    )}
                    <span className="min-w-0 flex-1">
                      <span className={`block truncate text-sm font-bold ${strong}`}>{vault.artist_name}</span>
                      {vault.genre ? <span className={`block text-xs ${muted}`}>{vault.genre}</span> : null}
                    </span>
                    {isActive ? (
                      <span
                        data-testid="world-choose-artist-active-badge"
                        className="inline-flex shrink-0 items-center gap-1 rounded-full bg-[#d4af37]/15 px-2.5 py-1 text-[11px] font-bold text-[#d4af37]"
                      >
                        <CheckCircle2 className="h-3.5 w-3.5" /> {t("worldChooseArtist.activeBadge")}
                      </span>
                    ) : (
                      <button
                        type="button"
                        data-testid="world-choose-artist-set-active"
                        className={goldBtn}
                        onClick={() => pick(vault)}
                      >
                        {t("worldChooseArtist.setActiveButton")}
                      </button>
                    )}
                    <span className="inline-flex shrink-0 items-center gap-1">
                      <button
                        type="button"
                        data-testid="world-choose-artist-move-up"
                        className={iconBtn}
                        disabled={savingOrder || i === 0}
                        aria-label={t("worldChooseArtist.moveUpLabel")}
                        onClick={() => void move(vault, "up")}
                      >
                        <ArrowUp className="h-3.5 w-3.5" />
                      </button>
                      <button
                        type="button"
                        data-testid="world-choose-artist-move-down"
                        className={iconBtn}
                        disabled={savingOrder || i === rows.length - 1}
                        aria-label={t("worldChooseArtist.moveDownLabel")}
                        onClick={() => void move(vault, "down")}
                      >
                        <ArrowDown className="h-3.5 w-3.5" />
                      </button>
                    </span>
                  </li>
                );
              })}
            </ul>
            {savingOrder ? (
              <p className={`inline-flex items-center gap-1.5 text-xs ${muted}`}>
                <Loader2 className="h-3.5 w-3.5 animate-spin" /> {t("worldChooseArtist.orderSaving")}
              </p>
            ) : null}
          </>
        )}

        <div className="flex flex-wrap items-center gap-2 border-t border-[#d4af37]/25 pt-3">
          <button type="button" data-testid="world-choose-artist-skip" className={chipBtn} onClick={skip}>
            {t("worldChooseArtist.skipButton")}
          </button>
          {artistChoiceSkipped && !activeArtist ? (
            <span className={`text-xs ${muted}`}>{t("worldChooseArtist.skippedNote")}</span>
          ) : null}
        </div>
      </div>
    </NativeCard>
  );
}
