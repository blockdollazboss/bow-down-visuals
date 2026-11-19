import { useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { Check, Loader2, Lock, Moon, Palette, RotateCcw, Sun } from "lucide-react";
import { useAuth } from "@/contexts/AuthContext";
import { useConfirmedApi } from "@/hooks/use-confirmed-api";
import { NativeCard } from "./NativeCard";
import { CURSOR_OPTIONS } from "@/lib/cursor-settings";
import {
  HOUSE_PACK_FOR_MODE,
  THEME_PACKS,
  THEME_PACK_EVENT,
  THEME_PACK_PRICE_VB,
  applyThemePack,
  cacheOwnedPackIds,
  getActiveThemePack,
  getThemeMode,
  hslCss,
  isThemePackUnlocked,
  mergeOwnedPackIds,
  packModes,
  readCachedOwnedPackIds,
  resolvePackMode,
  themePackCopy,
  type ThemePack,
  type ThemePackMode,
} from "@/lib/theme-packs";
import { stampPackSoundsForApply } from "@/lib/theme-kit";
import {
  THEME_PACKS_PURCHASE_ENDPOINT,
  THEME_PACKS_STATE_ENDPOINT,
  buildThemePackPurchasePayload,
  parseThemePackPurchase,
  parseThemePacksState,
  themePackServerMessage,
} from "@/lib/world/theme-packs-desk";

/* ─── ThemePacksWorldDesk — Settings' Theme Packs, in-World ─────
   Stack 50 wave 3, item B-11, stacked in the My Studio account
   stack beside the Account desks. The 2D surface is
   components/theme-packs/ThemePacksDesk.tsx (Settings →
   Appearance): one tap on a pack reskins the whole site, premium
   packs sell for 1,000 VB one-time, owned forever, Creator Elite
   includes every pack while subscribed. This desk rides the 2D
   desk's exact rails and seams (lib/world/theme-packs-desk.ts):
   GET /api/theme-packs/state for owned ids + the Elite flag,
   POST /api/theme-packs/purchase for the charge, and
   lib/theme-packs' own registry / entitlement / apply switch —
   imported, never re-derived.
   THE PURCHASE rides confirmedFetch with the price as an
   explicit override (THEME_PACK_PRICE_VB — the figure the server
   rail charges, no price change), so the spend passes through
   the same CreditConfirm dialog the 2D desk's purchase uses;
   cancelling the dialog sends no request at all.
   APPLYING A PACK RESKINS THE 2D SITE — the desk copy says so
   plainly, because the 3D palace keeps its own light/dark: the
   apply switch is the site's own (applyThemePack + the pack's
   paired cursor + its signature sounds, exactly the 2D desk's
   apply), so the site wears the pack the next time the walker
   opens it.
   Entitlement honesty is the 2D desk's own (QC fix #12): until
   the state feed resolves, ownership is UNKNOWN and a premium
   card shows a checking state instead of a buy button; owned
   ids only ever merge (union + per-user cache), never shrink.
   Device downloads and the theme-kit panel stay on the 2D desk
   — this mirror carries the packs themselves: preview, apply,
   buy. (WallpapersDesk nearby is a different feature —
   wallpaper generation — and is untouched.) */

function chipBtn(isLight: boolean) {
  return `inline-flex items-center gap-1.5 rounded-full border px-3 py-1.5 text-xs font-bold transition bdv-touch-target disabled:opacity-50 ${
    isLight ? "border-[#7A5A12]/30 text-[#6B5B36] hover:text-[#2a1e07]" : "border-white/15 text-white/75 hover:text-white"
  }`;
}
function goldBtn(disabled = false) {
  return `inline-flex items-center justify-center gap-2 rounded-full bg-[#d4af37] px-4 py-2 text-xs font-bold text-black transition hover:scale-105 bdv-touch-target ${disabled ? "opacity-50 hover:scale-100" : ""}`;
}
function muted(isLight: boolean) {
  return isLight ? "text-[#6B5B36]" : "text-white/50";
}
function rowCls(isLight: boolean, active: boolean) {
  return `rounded-xl border px-3 py-3 ${active ? "border-[#d4af37] ring-1 ring-[#d4af37]/50" : isLight ? "border-[#C9A84C]/40 bg-white/50" : "border-white/10 bg-white/5"}`;
}

export function ThemePacksWorldDesk({ isLight }: { isLight: boolean }) {
  const { t, i18n } = useTranslation();
  const { user, getAccessToken } = useAuth();
  const { confirmedFetch } = useConfirmedApi();

  const [activeId, setActiveId] = useState<string>(() => getActiveThemePack().id);
  const [siteMode, setSiteMode] = useState<ThemePackMode>(() => getThemeMode());
  const [viewModes, setViewModes] = useState<Record<string, ThemePackMode>>({});
  const [ownedIds, setOwnedIds] = useState<readonly string[]>([]);
  const [elite, setElite] = useState(false);
  const [entitlementsReady, setEntitlementsReady] = useState(false);
  const ownedIdsRef = useRef<readonly string[]>([]);
  const [buyingId, setBuyingId] = useState<string | null>(null);
  const [buyErrors, setBuyErrors] = useState<Record<string, string>>({});

  /* Union-apply one owned-ids reading — the 2D desk's own rule:
     owned is forever, so readings only ever ADD ids. */
  const applyOwnedIds = (incoming: readonly string[]) => {
    const merged = mergeOwnedPackIds(ownedIdsRef.current, incoming);
    ownedIdsRef.current = merged;
    setOwnedIds(merged);
    cacheOwnedPackIds(user?.id, merged);
  };

  const refreshEntitlements = async (attempt = 0): Promise<void> => {
    try {
      const token = await getAccessToken();
      if (!token) return;
      const res = await fetch(THEME_PACKS_STATE_ENDPOINT, {
        headers: { Authorization: `Bearer ${token}` },
      });
      if (!res.ok) throw new Error(`state failed (${res.status})`);
      const parsed = parseThemePacksState(await res.json().catch(() => null));
      if (!parsed) throw new Error("state shape failed");
      applyOwnedIds(parsed.owned);
      setElite(parsed.elite);
      setEntitlementsReady(true);
    } catch {
      /* A failed read proves nothing about ownership: stay in the
         checking state and retry briefly, then fall back to
         ready-with-what-we-have (cache included) — the purchase
         rail refuses a second charge for an owned pack, so the
         fallback can never double-charge (the 2D desk's rule). */
      if (attempt < 2) {
        window.setTimeout(() => void refreshEntitlements(attempt + 1), attempt === 0 ? 1500 : 4000);
      } else {
        setEntitlementsReady(true);
      }
    }
  };

  useEffect(() => {
    if (!user?.id) {
      /* Guests have no feed — nothing is pending for them. */
      setEntitlementsReady(true);
      return;
    }
    ownedIdsRef.current = [];
    setOwnedIds([]);
    setElite(false);
    setEntitlementsReady(false);
    applyOwnedIds(readCachedOwnedPackIds(user.id));
    void refreshEntitlements();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [user?.id]);

  useEffect(() => {
    const sync = () => {
      setActiveId(getActiveThemePack().id);
      setSiteMode(getThemeMode());
    };
    sync();
    window.addEventListener(THEME_PACK_EVENT, sync);
    window.addEventListener("storage", sync);
    return () => {
      window.removeEventListener(THEME_PACK_EVENT, sync);
      window.removeEventListener("storage", sync);
    };
  }, []);

  const buyPack = async (pack: ThemePack) => {
    setBuyingId(pack.id);
    setBuyErrors((prev) => {
      const next = { ...prev };
      delete next[pack.id];
      return next;
    });
    try {
      /* The same CreditConfirm the 2D desk's purchase routes
         through: confirmedFetch names the price as an explicit
         override — THEME_PACK_PRICE_VB, the figure the server
         rail charges — and a cancelled dialog answers null, so
         no request is ever sent for an unconfirmed spend. */
      const res = await confirmedFetch(THEME_PACKS_PURCHASE_ENDPOINT, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(buildThemePackPurchasePayload(pack)),
        overrideCost: THEME_PACK_PRICE_VB,
        overrideFeature: t("worldThemePacksDesk.buyFeature"),
      });
      if (res === null) return;
      const json = (await res.json().catch(() => null)) as unknown;
      if (res.status === 402) {
        setBuyErrors((prev) => ({
          ...prev,
          [pack.id]: themePackServerMessage(json) ?? t("worldThemePacksDesk.insufficient"),
        }));
        return;
      }
      if (!res.ok) throw new Error(`purchase failed (${res.status})`);
      const outcome = parseThemePackPurchase(json);
      if (outcome?.eliteIncluded) setElite(true);
      if (outcome?.owned || outcome?.alreadyOwned) applyOwnedIds([pack.id]);
      void refreshEntitlements();
    } catch {
      setBuyErrors((prev) => ({
        ...prev,
        [pack.id]: t("worldThemePacksDesk.buyError"),
      }));
    } finally {
      setBuyingId(null);
    }
  };

  const applyPack = (pack: ThemePack, mode: ThemePackMode) => {
    applyThemePack(pack.id, { mode });
    /* Sound sync, exactly the 2D desk's apply: the pack's sounds
       are its signature set by role; the stamper re-checks the
       entitlement itself. */
    void stampPackSoundsForApply(pack.id, { unlocked: true, getAccessToken });
  };

  const activePack = THEME_PACKS.find((p) => p.id === activeId) ?? getActiveThemePack();
  const priceLabel = THEME_PACK_PRICE_VB.toLocaleString(i18n.language);

  return (
    <NativeCard isLight={isLight} title={t("worldThemePacksDesk.title")}>
      <div className="space-y-3" data-testid="world-theme-packs">
        <div>
          <p className={`flex items-center gap-2 text-sm font-black ${isLight ? "text-[#2a1e07]" : "text-white"}`}>
            <Palette className="h-4 w-4 text-[#d4af37]" /> {t("worldThemePacksDesk.title")}
          </p>
          <p className={`mt-1 text-xs ${muted(isLight)}`}>{t("worldThemePacksDesk.intro")}</p>
          <p className={`mt-1 text-xs font-semibold ${isLight ? "text-[#92600a]" : "text-amber-200/90"}`}>
            {t("worldThemePacksDesk.siteNote")}
          </p>
        </div>

        {THEME_PACKS.map((pack) => {
          const copy = themePackCopy(pack, t);
          const owned = ownedIds.includes(pack.id);
          const unlocked = isThemePackUnlocked(pack, ownedIds, elite);
          const modes = packModes(pack);
          const viewMode = viewModes[pack.id] ?? resolvePackMode(pack, siteMode);
          const variant = pack.variants[viewMode];
          const active = pack.id === activePack.id;
          const appliedHere = active && siteMode === viewMode;
          const entitlementsPending = Boolean(user) && !entitlementsReady;
          const cursorName = CURSOR_OPTIONS.find((c) => c.id === pack.cursor)?.name ?? pack.cursor;
          return (
            <article key={pack.id} data-testid={`world-theme-pack-${pack.id}`} className={rowCls(isLight, active)}>
              <div className="flex items-start justify-between gap-3">
                <div className="min-w-0">
                  <p className={`text-sm font-bold ${isLight ? "text-[#2a1e07]" : "text-white"}`}>{copy.name}</p>
                  <p className={`text-xs ${muted(isLight)}`}>{copy.tagline}</p>
                </div>
                <span className="inline-flex shrink-0 items-center gap-1 rounded-full border border-[#d4af37]/40 bg-[#d4af37]/10 px-2 py-0.5 text-[10px] font-black uppercase tracking-widest text-[#d4af37]">
                  {pack.tier === "premium" && owned ? (
                    <>
                      <Check className="h-3 w-3" /> {t("worldThemePacksDesk.owned")}
                    </>
                  ) : pack.tier === "premium" && elite ? (
                    <>
                      <Check className="h-3 w-3" /> {t("worldThemePacksDesk.eliteIncluded")}
                    </>
                  ) : pack.tier === "premium" ? (
                    <>
                      <Lock className="h-3 w-3" /> {t("worldThemePacksDesk.premium")}
                    </>
                  ) : pack.house ? (
                    t("worldThemePacksDesk.house")
                  ) : (
                    t("worldThemePacksDesk.included")
                  )}
                </span>
              </div>

              <div className="mt-2 flex flex-wrap items-center gap-2">
                <span className="inline-flex overflow-hidden rounded-full border border-white/15" role="group" aria-label={copy.name}>
                  {(["light", "dark"] as ThemePackMode[]).map((m) => (
                    <button
                      key={m}
                      type="button"
                      data-testid={`world-theme-pack-mode-${pack.id}-${m}`}
                      aria-pressed={viewMode === m}
                      onClick={() => setViewModes((v) => ({ ...v, [pack.id]: m }))}
                      className={`inline-flex items-center gap-1 px-2.5 py-1 text-[11px] font-semibold transition bdv-touch-target ${
                        viewMode === m ? "bg-[#d4af37] text-black" : muted(isLight)
                      }`}
                    >
                      {m === "light" ? <Sun className="h-3 w-3" /> : <Moon className="h-3 w-3" />}
                      {m === "light" ? t("worldThemePacksDesk.light") : t("worldThemePacksDesk.dark")}
                    </button>
                  ))}
                </span>
                <span className={`text-[10px] font-semibold uppercase tracking-widest ${muted(isLight)}`}>
                  {modes.length === 2
                    ? t("worldThemePacksDesk.bothModes")
                    : modes[0] === "light"
                      ? t("worldThemePacksDesk.lightWorld")
                      : t("worldThemePacksDesk.darkWorld")}
                </span>
                {variant ? (
                  <span className="ml-auto flex items-center gap-1" aria-hidden="true">
                    <span className="block h-4 w-8 rounded-full border border-black/20" style={{ backgroundColor: hslCss(variant.tokens.background) }} />
                    <span className="block h-4 w-4 rounded-full border border-black/20" style={{ backgroundColor: hslCss(variant.tokens.primary) }} />
                    <span className="block h-4 w-4 rounded-full border border-black/20" style={{ backgroundColor: hslCss(variant.tokens.foreground) }} />
                  </span>
                ) : null}
              </div>

              <p className={`mt-2 text-xs leading-relaxed ${muted(isLight)}`}>{copy.description}</p>
              <p className={`mt-1 text-[11px] ${muted(isLight)}`}>
                {t("worldThemePacksDesk.pairsWith", { cursor: cursorName })}
              </p>

              <div className="mt-3">
                {appliedHere ? (
                  <button type="button" disabled data-testid={`world-theme-pack-applied-${pack.id}`} className={`${goldBtn(true)} w-full`}>
                    <Check className="h-4 w-4" /> {t("worldThemePacksDesk.applied")}
                  </button>
                ) : unlocked ? (
                  <button
                    type="button"
                    onClick={() => applyPack(pack, viewMode)}
                    data-testid={`world-theme-pack-apply-${pack.id}`}
                    className={`${chipBtn(isLight)} w-full justify-center`}
                  >
                    {t("worldThemePacksDesk.applyIn", {
                      mode: viewMode === "light" ? t("worldThemePacksDesk.light") : t("worldThemePacksDesk.dark"),
                    })}
                  </button>
                ) : entitlementsPending ? (
                  <button type="button" disabled aria-disabled="true" data-testid={`world-theme-pack-checking-${pack.id}`} className={`${chipBtn(isLight)} w-full justify-center`}>
                    <Loader2 className="h-4 w-4 animate-spin" /> {t("worldThemePacksDesk.checking")}
                  </button>
                ) : user ? (
                  <div className="space-y-2">
                    <button
                      type="button"
                      disabled={buyingId === pack.id}
                      onClick={() => void buyPack(pack)}
                      data-testid={`world-theme-pack-buy-${pack.id}`}
                      className={`${chipBtn(isLight)} w-full justify-center`}
                    >
                      {buyingId === pack.id ? <Loader2 className="h-4 w-4 animate-spin" /> : <Lock className="h-4 w-4" />}
                      {t("worldThemePacksDesk.buy", { price: priceLabel })}
                    </button>
                    {buyErrors[pack.id] ? (
                      <p role="alert" className="text-[11px] font-semibold text-red-400">{buyErrors[pack.id]}</p>
                    ) : null}
                  </div>
                ) : (
                  <button type="button" disabled aria-disabled="true" data-testid={`world-theme-pack-locked-${pack.id}`} className={`${chipBtn(isLight)} w-full justify-center`}>
                    <Lock className="h-4 w-4" /> {t("worldThemePacksDesk.signInToBuy", { price: priceLabel })}
                  </button>
                )}
              </div>
            </article>
          );
        })}

        {!activePack.house ? (
          <div className={`flex flex-wrap items-center justify-between gap-3 rounded-xl border px-3 py-2 ${isLight ? "border-[#C9A84C]/40 bg-white/50" : "border-white/10 bg-white/5"}`}>
            <p className={`text-xs ${muted(isLight)}`}>{t("worldThemePacksDesk.usingPack", { pack: themePackCopy(activePack, t).name })}</p>
            <button
              type="button"
              onClick={() => applyThemePack(HOUSE_PACK_FOR_MODE[siteMode])}
              data-testid="world-theme-pack-back-to-house"
              className={chipBtn(isLight)}
            >
              <RotateCcw className="h-3.5 w-3.5" /> {t("worldThemePacksDesk.backToHouse")}
            </button>
          </div>
        ) : null}
      </div>
    </NativeCard>
  );
}
