import { useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { Check, Clock, Copy, Download, Loader2, Lock, Moon, Palette, RotateCcw, Share2, SlidersHorizontal, Sparkles, Store, Sun } from "lucide-react";
import { useAuth } from "@/contexts/AuthContext";
import { useConfirmedApi } from "@/hooks/use-confirmed-api";
import { NativeCard } from "./NativeCard";
import { apiErrorMessage, plainErrorText } from "@/lib/api-error";
import { CURSOR_OPTIONS } from "@/lib/cursor-settings";
import { WALLPAPER_PRESETS, type WallpaperPreset } from "@/lib/wallpapers";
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
  hslToHex,
  isThemePackUnlocked,
  mergeOwnedPackIds,
  packModes,
  readCachedOwnedPackIds,
  resolvePackMode,
  themePackCopy,
  type ThemePack,
  type ThemePackMode,
} from "@/lib/theme-packs";
import {
  APPROVED_ART_SOURCES,
  DESIGNED_ICON_NAMES,
  KIT_COMPONENTS,
  KIT_DEVICES,
  buildShareCardSvg,
  designedAppIconPath,
  designedIconPath,
  effectiveAccent,
  encodeLook,
  hasDesignedIconSet,
  kitManifest,
  stampPackSoundsForApply,
  type KitDevice,
  type PackCustomization,
} from "@/lib/theme-kit";
import {
  CREATOR_PACKS_ENDPOINT,
  CREATOR_PACK_BASE_IDS,
  THEME_KIT_BUNDLE_KINDS,
  THEME_PACKS_PURCHASE_ENDPOINT,
  THEME_PACKS_STATE_ENDPOINT,
  THEME_PACK_DEVICE_KINDS,
  THEME_PACK_DEVICE_RENDER_ENDPOINT,
  THEME_PACK_DEVICE_ZIP_ENDPOINT,
  buildCreatorPackPayload,
  buildDeviceRenderPayload,
  buildDeviceZipPayload,
  buildKitDownloadPayload,
  buildKitResetPayload,
  buildKitSavePayload,
  buildThemePackPurchasePayload,
  creatorPackPublishEndpoint,
  creatorPackPurchaseEndpoint,
  devicePresetsForKind,
  deviceSetName,
  parseCreatedCreatorPackId,
  parseCreatorPacks,
  parseDeviceRenderUrl,
  parseSavedMix,
  parseThemePackPurchase,
  parseThemePacksState,
  themeKitBundleFilename,
  themeKitCustomizationsEndpoint,
  themeKitDownloadEndpoint,
  themePackServerMessage,
  type CreatorPack,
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
   WAVE 4 (B4-01): the two sections the wave-3 mirror dropped
   now ride in-World too, on the same rails — the per-pack
   DEVICE DOWNLOADS (PackDeviceDownloads' render + zip rails)
   and the THEME-KIT panel (kit bundle downloads, the saved
   customization mix, the GET THIS LOOK share), so a walker who
   buys a pack here can actually receive it here. (WallpapersDesk
   nearby is a different feature — wallpaper generation — and
   is untouched.)
   WAVE 5 (B5-01): the desk's third 2D section — CREATOR-MADE
   PACKS — closes the desk at the bottom: create from a house
   base, save draft or publish to your store, buy other
   creators' packs, on the creator-packs rails with the
   purchase on confirmedFetch at the pack's own price. */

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
function fieldCls(isLight: boolean) {
  return `rounded-lg border px-2 py-1.5 text-[11px] ${isLight ? "border-[#7A5A12]/30 bg-white/60 text-[#2a1e07]" : "border-white/15 bg-white/5 text-white"}`;
}

/* ─── Device downloads (B4-01) — the 2D desk's PackDeviceDownloads,
   in-World: render the pack's ground for the card's chosen mode
   through the wallpaper rails and hand back downloads — a zip per
   device kind, or a single size on its own. Branded renders are
   free; the full logo lockup rides whole on every piece. ──────── */
function PackDeviceDownloadsWorld({
  pack,
  mode,
  unlocked,
  isLight,
}: {
  pack: ThemePack;
  mode: ThemePackMode;
  unlocked: boolean;
  isLight: boolean;
}) {
  const { t } = useTranslation();
  const { getAccessToken } = useAuth();
  const [busy, setBusy] = useState<string | null>(null);
  const [done, setDone] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [sizeKey, setSizeKey] = useState<string>(WALLPAPER_PRESETS[0]!.key);

  const fail = (err: unknown) => {
    setError(
      err instanceof Error && err.message === "signin"
        ? t("worldThemePacksDesk.deviceSignin")
        : plainErrorText(err, t("worldThemePacksDesk.deviceError")),
    );
  };

  /* One branded render through the wallpaper rail (free; the rail
     composites the full logo lockup whole, bottom-center). */
  const renderPiece = async (presetKey: string, token: string): Promise<string> => {
    const res = await fetch(THEME_PACK_DEVICE_RENDER_ENDPOINT, {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` },
      body: JSON.stringify(buildDeviceRenderPayload(pack, mode, presetKey, window.location.origin)),
    });
    if (!res.ok) {
      const json = (await res.json().catch(() => null)) as unknown;
      throw new Error(apiErrorMessage(json, t("worldThemePacksDesk.deviceRenderError")));
    }
    const url = parseDeviceRenderUrl(await res.json().catch(() => null));
    if (!url) throw new Error("render returned no url");
    return url;
  };

  const downloadSet = async (kind: WallpaperPreset["kind"]) => {
    setBusy(kind);
    setError(null);
    setDone(null);
    try {
      const token = await getAccessToken();
      if (!token) throw new Error("signin");
      const urls: string[] = [];
      for (const preset of devicePresetsForKind(kind)) {
        urls.push(await renderPiece(preset.key, token));
      }
      const name = deviceSetName(pack.id, mode, kind);
      const zipRes = await fetch(THEME_PACK_DEVICE_ZIP_ENDPOINT, {
        method: "POST",
        headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` },
        body: JSON.stringify(buildDeviceZipPayload(urls, name)),
      });
      if (!zipRes.ok) {
        const json = (await zipRes.json().catch(() => null)) as unknown;
        throw new Error(apiErrorMessage(json, t("worldThemePacksDesk.devicePackError")));
      }
      const blob = await zipRes.blob();
      const href = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = href;
      a.download = `${name}.zip`;
      document.body.appendChild(a);
      a.click();
      a.remove();
      URL.revokeObjectURL(href);
      setDone(kind);
    } catch (err) {
      fail(err);
    } finally {
      setBusy(null);
    }
  };

  const downloadOne = async () => {
    setBusy("one");
    setError(null);
    setDone(null);
    try {
      const token = await getAccessToken();
      if (!token) throw new Error("signin");
      const url = await renderPiece(sizeKey, token);
      window.open(url, "_blank", "noopener");
      setDone("one");
    } catch (err) {
      fail(err);
    } finally {
      setBusy(null);
    }
  };

  const kindLabel = (kind: WallpaperPreset["kind"]) =>
    kind === "phone"
      ? t("worldThemePacksDesk.devicePhoneSet")
      : kind === "tablet"
        ? t("worldThemePacksDesk.deviceTabletSet")
        : t("worldThemePacksDesk.deviceDesktopSet");

  return (
    <div className={`mt-3 border-t pt-3 ${isLight ? "border-[#7A5A12]/20" : "border-white/10"}`} data-testid={`world-theme-pack-devices-${pack.id}`}>
      <p className={`text-[11px] font-semibold ${isLight ? "text-[#2a1e07]" : "text-white"}`}>
        {t("worldThemePacksDesk.deviceTitle", { mode: mode === "light" ? t("worldThemePacksDesk.light") : t("worldThemePacksDesk.dark") })}
      </p>
      <p className={`mt-0.5 text-[11px] leading-relaxed ${muted(isLight)}`}>{t("worldThemePacksDesk.deviceLine")}</p>
      {unlocked ? (
        <>
          <div className="mt-2 flex flex-wrap gap-1.5">
            {THEME_PACK_DEVICE_KINDS.map((kind) => (
              <button
                key={kind}
                type="button"
                data-testid={`world-theme-pack-device-${kind}-${pack.id}`}
                disabled={busy !== null}
                onClick={() => void downloadSet(kind)}
                className={chipBtn(isLight)}
              >
                {busy === kind ? <Loader2 className="h-3 w-3 animate-spin" /> : done === kind ? <Check className="h-3 w-3" /> : <Download className="h-3 w-3" />}
                {kindLabel(kind)}
              </button>
            ))}
          </div>
          <div className="mt-2 flex gap-1.5">
            <select
              data-testid={`world-theme-pack-device-size-${pack.id}`}
              aria-label={t("worldThemePacksDesk.deviceSizeAria")}
              value={sizeKey}
              onChange={(e) => setSizeKey(e.target.value)}
              className={`${fieldCls(isLight)} min-w-0 flex-1`}
            >
              {WALLPAPER_PRESETS.map((p) => (
                <option key={p.key} value={p.key}>
                  {t("worldThemePacksDesk.deviceSizeOption", { label: p.label, width: p.width, height: p.height })}
                </option>
              ))}
            </select>
            <button
              type="button"
              data-testid={`world-theme-pack-device-one-${pack.id}`}
              disabled={busy !== null}
              onClick={() => void downloadOne()}
              className={`${chipBtn(isLight)} shrink-0`}
            >
              {busy === "one" ? <Loader2 className="h-3 w-3 animate-spin" /> : <Download className="h-3 w-3" />}
              {t("worldThemePacksDesk.deviceGetSize")}
            </button>
          </div>
        </>
      ) : (
        <p className={`mt-2 flex items-center gap-1 text-[11px] ${muted(isLight)}`}>
          <Lock className="h-3 w-3" />
          {t("worldThemePacksDesk.deviceLocked")}
        </p>
      )}
      {error ? (
        <p role="alert" className="mt-2 text-[11px] font-semibold text-red-400">{error}</p>
      ) : null}
    </div>
  );
}

/* ─── The theme-kit panel (B4-01) — ThemeKitPanel, in-World: the
   whole-device kit on the 2D panel's rails — bundle downloads
   built from the SAVED mix, the per-component/per-device
   customization saved through the customizations rail, and the
   GET THIS LOOK share. A failed saved-mix read is named out
   loud (the 2D panel's C-30 honesty), never silently shipped
   as the member's own mix. ────────────────────────────────────── */
function ThemeKitWorldPanel({
  pack,
  mode,
  unlocked,
  isLight,
}: {
  pack: ThemePack;
  mode: ThemePackMode;
  unlocked: boolean;
  isLight: boolean;
}) {
  const { t } = useTranslation();
  const { getAccessToken } = useAuth();
  const copyName = themePackCopy(pack, t).name;
  const [busy, setBusy] = useState<string | null>(null);
  const [done, setDone] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [mix, setMix] = useState<PackCustomization>({});
  const [copied, setCopied] = useState(false);
  const manifest = kitManifest(pack);

  /* The SAVED customization for this pack, straight from storage —
     the same source the server builds the bundle from. Returns
     null when the read itself fails (callers fall back to panel
     state, and the failure is named below); an empty object
     means storage holds no mix. */
  const fetchSavedMix = async (): Promise<PackCustomization | null> => {
    try {
      const token = await getAccessToken();
      if (!token) return null;
      const res = await fetch(themeKitCustomizationsEndpoint(pack.id), {
        headers: { Authorization: `Bearer ${token}` },
      });
      if (!res.ok) return null;
      return parseSavedMix(await res.json().catch(() => null));
    } catch {
      return null;
    }
  };

  const [savedMixLoadFailed, setSavedMixLoadFailed] = useState(false);
  useEffect(() => {
    // Load the buyer's saved customization for this pack.
    let cancelled = false;
    (async () => {
      const saved = await fetchSavedMix();
      if (cancelled) return;
      if (saved === null) {
        setSavedMixLoadFailed(true);
        return;
      }
      setSavedMixLoadFailed(false);
      if (Object.keys(saved).length > 0) setMix(saved);
    })();
    return () => { cancelled = true; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [pack.id]);

  const download = async (kind: string) => {
    setBusy(kind); setError(null); setDone(null);
    try {
      const token = await getAccessToken();
      if (!token) throw new Error(t("worldThemePacksDesk.kitSignin"));
      /* The bundle is built FROM the saved mix: the server loads
         it from storage itself, and the text builders resolve
         through the same saved mix (the panel state only stands
         in when the storage read itself fails — and that failure
         is named by the notice below, never silent). */
      const saved = await fetchSavedMix();
      if (saved === null) setSavedMixLoadFailed(true);
      else setSavedMixLoadFailed(false);
      const savedMix = saved ?? mix;
      const res = await fetch(themeKitDownloadEndpoint(pack.id), {
        method: "POST",
        headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` },
        body: JSON.stringify(buildKitDownloadPayload(pack, mode, kind, savedMix)),
      });
      if (!res.ok) {
        const json = (await res.json().catch(() => null)) as unknown;
        throw new Error(apiErrorMessage(json, t("worldThemePacksDesk.kitDownloadError")));
      }
      const blob = await res.blob();
      const href = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = href;
      a.download = themeKitBundleFilename(pack.id, mode, kind);
      document.body.appendChild(a);
      a.click();
      a.remove();
      URL.revokeObjectURL(href);
      setDone(kind);
    } catch (err) {
      setError(plainErrorText(err, t("worldThemePacksDesk.kitError")));
    } finally {
      setBusy(null);
    }
  };

  const saveMix = async () => {
    setBusy("save"); setError(null);
    try {
      const built = buildKitSavePayload(mix);
      if (!built.ok) throw new Error(built.error);
      const token = await getAccessToken();
      if (!token) throw new Error(t("worldThemePacksDesk.kitSignin"));
      const res = await fetch(themeKitCustomizationsEndpoint(pack.id), {
        method: "PUT",
        headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` },
        body: JSON.stringify(built.payload),
      });
      if (!res.ok) throw new Error(`save failed (${res.status})`);
      setDone("save");
    } catch (err) {
      setError(plainErrorText(err, t("worldThemePacksDesk.kitSaveError")));
    } finally {
      setBusy(null);
    }
  };

  /* Reset-to-pure-pack: clears the local mix AND the saved rows —
     the server treats an empty-mix PUT as the reset. */
  const resetMix = async () => {
    setBusy("reset"); setError(null);
    try {
      const token = await getAccessToken();
      if (!token) throw new Error(t("worldThemePacksDesk.kitSignin"));
      const res = await fetch(themeKitCustomizationsEndpoint(pack.id), {
        method: "PUT",
        headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` },
        body: JSON.stringify(buildKitResetPayload()),
      });
      if (!res.ok) throw new Error(`reset failed (${res.status})`);
      setMix({});
      setDone("reset");
    } catch {
      setError(t("worldThemePacksDesk.kitResetError"));
    } finally {
      setBusy(null);
    }
  };

  const copyLook = async () => {
    const url = `${window.location.origin}/settings?look=${encodeLook({ packId: pack.id, mix })}#theme-packs`;
    try {
      await navigator.clipboard.writeText(url);
      setCopied(true);
    } catch {
      setError(t("worldThemePacksDesk.kitCopyError"));
    }
  };

  const downloadShareCard = () => {
    const svg = buildShareCardSvg(pack, mode, effectiveAccent(pack, mode, mix, "accent-color"));
    const href = URL.createObjectURL(new Blob([svg], { type: "image/svg+xml" }));
    const a = document.createElement("a");
    a.href = href;
    a.download = `${pack.id}-${mode}-share-card.svg`;
    document.body.appendChild(a);
    a.click();
    a.remove();
    URL.revokeObjectURL(href);
  };

  const setComp = (component: string, device: KitDevice, patch: Record<string, unknown>) => {
    setMix((prev) => ({
      ...prev,
      [component]: {
        ...(prev as Record<string, unknown>)[component] as object,
        [device]: {
          ...(((prev as Record<string, Record<string, unknown>>)[component]?.[device]) ?? {}),
          ...patch,
        },
      },
    }) as PackCustomization);
  };

  const bundleLabel = (kind: string) =>
    kind === "windows"
      ? t("worldThemePacksDesk.kitBundleWindows")
      : kind === "mac"
        ? t("worldThemePacksDesk.kitBundleMac")
        : kind === "android"
          ? t("worldThemePacksDesk.kitBundleAndroid")
          : kind === "ios"
            ? t("worldThemePacksDesk.kitBundleIos")
            : kind === "chrome"
              ? t("worldThemePacksDesk.kitBundleChrome")
              : kind === "sounds"
                ? t("worldThemePacksDesk.kitBundleSounds")
                : t("worldThemePacksDesk.kitBundleFull");

  return (
    <div className={`mt-3 border-t pt-3 ${isLight ? "border-[#7A5A12]/20" : "border-white/10"}`} data-testid={`world-theme-kit-${pack.id}`}>
      <p className={`text-[11px] font-semibold ${isLight ? "text-[#2a1e07]" : "text-white"}`}>
        {t("worldThemePacksDesk.kitTitle", { count: manifest.components.length })}
      </p>
      <ul className="mt-1.5 grid grid-cols-2 gap-x-3 gap-y-0.5" aria-label={copyName}>
        {manifest.components.map((c) => (
          <li key={c.component} className={`flex items-center gap-1 text-[11px] ${muted(isLight)} ${c.artPending ? "opacity-60" : ""}`}>
            {c.artPending ? <Clock className="h-3 w-3 shrink-0" aria-hidden /> : <Check className="h-3 w-3 shrink-0" />}{" "}
            {c.label}
            {c.artPending ? <span>{t("worldThemePacksDesk.kitArtPending")}</span> : null}
          </li>
        ))}
      </ul>
      <p className={`mt-1.5 text-[11px] leading-relaxed ${muted(isLight)}`}>{t("worldThemePacksDesk.kitSoundsNote")}</p>
      <div className="mt-2 flex flex-wrap items-center gap-1" aria-label={copyName}>
        <img
          src={designedAppIconPath(pack.id, mode)}
          alt=""
          className="h-9 w-9 rounded-[9px] border border-[#d4af37]/50 object-cover"
          loading="lazy"
        />
        {hasDesignedIconSet(pack.id) ? (
          <>
            {DESIGNED_ICON_NAMES.slice(0, 11).map((name) => (
              <img
                key={name}
                src={designedIconPath(pack.id, name, mode)}
                alt=""
                title={name}
                className={`h-9 w-9 rounded-[9px] border object-cover ${isLight ? "border-[#7A5A12]/25" : "border-white/10"}`}
                loading="lazy"
              />
            ))}
            <span className={`text-[10px] ${muted(isLight)}`}>
              {t("worldThemePacksDesk.kitIconsNote", { count: DESIGNED_ICON_NAMES.length })}
            </span>
          </>
        ) : (
          <span className={`text-[10px] ${muted(isLight)}`}>{t("worldThemePacksDesk.kitIconsMissing")}</span>
        )}
      </div>

      {unlocked ? (
        <>
          <div className="mt-2 flex flex-wrap gap-1.5">
            {THEME_KIT_BUNDLE_KINDS.map((kind) => (
              <button
                key={kind}
                type="button"
                data-testid={`world-theme-kit-download-${kind}-${pack.id}`}
                disabled={busy !== null}
                onClick={() => void download(kind)}
                className={chipBtn(isLight)}
              >
                {busy === kind ? <Loader2 className="h-3 w-3 animate-spin" /> : done === kind ? <Check className="h-3 w-3" /> : <Download className="h-3 w-3" />}
                {bundleLabel(kind)}
              </button>
            ))}
          </div>

          <details className="mt-3" data-testid={`world-theme-kit-customize-${pack.id}`}>
            <summary className={`inline-flex cursor-pointer items-center gap-1 text-[11px] font-semibold ${isLight ? "text-[#2a1e07]" : "text-white"}`}>
              <SlidersHorizontal className="h-3 w-3" /> {t("worldThemePacksDesk.kitCustomize")}
            </summary>
            <div className="mt-2 space-y-2">
              {KIT_COMPONENTS.map((c) => (
                <div key={c.id} className={`rounded-lg border p-2 ${isLight ? "border-[#7A5A12]/20" : "border-white/10"}`}>
                  <p className={`text-[11px] font-semibold ${isLight ? "text-[#2a1e07]" : "text-white"}`}>{c.label}</p>
                  <div className="mt-1 flex flex-wrap items-center gap-1.5">
                    <select
                      aria-label={t("worldThemePacksDesk.kitArtSourceAria", { label: c.label })}
                      className={fieldCls(isLight)}
                      value={(mix[c.id as keyof PackCustomization]?.all?.artSourceId as string) ?? "pack-ground"}
                      onChange={(e) => setComp(c.id, "all", { artSourceId: e.target.value })}
                    >
                      {APPROVED_ART_SOURCES.map((a) => (
                        <option key={a.id} value={a.id}>{a.label}</option>
                      ))}
                    </select>
                    <input
                      type="color"
                      aria-label={t("worldThemePacksDesk.kitAccentAria", { label: c.label })}
                      className={`h-6 w-9 rounded border ${isLight ? "border-[#7A5A12]/30 bg-white/60" : "border-white/15 bg-white/5"}`}
                      value={(mix[c.id as keyof PackCustomization]?.all?.accentHex as string) ?? hslToHex(pack.variants[mode]!.tokens.primary) ?? "#f9bc06"}
                      onChange={(e) => setComp(c.id, "all", { accentHex: e.target.value })}
                    />
                    <label className={`inline-flex items-center gap-1 text-[11px] ${muted(isLight)}`}>
                      <input
                        type="checkbox"
                        checked={(mix[c.id as keyof PackCustomization]?.all?.branded as boolean) ?? true}
                        onChange={(e) => setComp(c.id, "all", { branded: e.target.checked })}
                      />
                      {t("worldThemePacksDesk.kitBranded")}
                    </label>
                    <select
                      aria-label={t("worldThemePacksDesk.kitDeviceAria", { label: c.label })}
                      className={fieldCls(isLight)}
                      defaultValue="all"
                      onChange={(e) => {
                        const device = e.target.value as KitDevice;
                        const current = (mix[c.id as keyof PackCustomization]?.all) ?? {};
                        setComp(c.id, device, { ...current });
                      }}
                    >
                      {KIT_DEVICES.map((d) => (
                        <option key={d} value={d}>{d === "all" ? t("worldThemePacksDesk.kitAllDevices") : d}</option>
                      ))}
                    </select>
                  </div>
                </div>
              ))}
              <div className="flex flex-wrap gap-1.5">
                <button
                  type="button"
                  data-testid={`world-theme-kit-save-${pack.id}`}
                  disabled={busy !== null}
                  onClick={() => void saveMix()}
                  className={goldBtn(busy !== null)}
                >
                  {busy === "save" ? <Loader2 className="h-3 w-3 animate-spin" /> : done === "save" ? <Check className="h-3 w-3" /> : <Sparkles className="h-3 w-3" />}
                  {t("worldThemePacksDesk.kitSaveMix")}
                </button>
                <button
                  type="button"
                  data-testid={`world-theme-kit-reset-${pack.id}`}
                  disabled={busy !== null}
                  onClick={() => void resetMix()}
                  className={chipBtn(isLight)}
                >
                  {busy === "reset" ? <Loader2 className="h-3 w-3 animate-spin" /> : done === "reset" ? <Check className="h-3 w-3" /> : <RotateCcw className="h-3 w-3" />}
                  {t("worldThemePacksDesk.kitResetMix")}
                </button>
              </div>
            </div>
          </details>

          <div className="mt-3 flex flex-wrap gap-1.5">
            <button
              type="button"
              data-testid={`world-theme-kit-look-${pack.id}`}
              onClick={() => void copyLook()}
              className={chipBtn(isLight)}
            >
              {copied ? <Check className="h-3 w-3" /> : <Share2 className="h-3 w-3" />}
              {copied ? t("worldThemePacksDesk.kitLookCopied") : t("worldThemePacksDesk.kitShareLook")}
            </button>
            <button
              type="button"
              data-testid={`world-theme-kit-sharecard-${pack.id}`}
              onClick={downloadShareCard}
              className={chipBtn(isLight)}
            >
              <Copy className="h-3 w-3" /> {t("worldThemePacksDesk.kitShareCard")}
            </button>
          </div>
          <p className={`mt-1 text-[11px] ${muted(isLight)}`}>{t("worldThemePacksDesk.kitShareNote")}</p>
        </>
      ) : (
        <p className={`mt-2 flex items-center gap-1 text-[11px] ${muted(isLight)}`}>
          <Lock className="h-3 w-3" /> {t("worldThemePacksDesk.kitLocked")}
        </p>
      )}
      {error ? (
        <p role="alert" className="mt-2 text-[11px] font-semibold text-red-400">{error}</p>
      ) : null}
      {savedMixLoadFailed ? (
        <p role="alert" className="mt-2 text-[11px] font-semibold text-red-400">
          {t("worldThemePacksDesk.kitSavedMixFailed")}
        </p>
      ) : null}
    </div>
  );
}

/* ─── Creator-made packs (B5-01) — the 2D desk's third section
   (ThemeKitPanel's CreatorPacksSection), in-World: design a
   pack from a house base, save it as a draft or publish it to
   your store, and buy other creators' packs — on the section's
   own /api/theme-packs/creator-packs rails. The purchase rides
   confirmedFetch with the pack's own price as the override
   (variable price, confirmed — the P4 shape the 2D section
   itself uses); cancelling the dialog sends nothing. A failed
   store read is named with a retry, never an invented empty
   store (the World's honesty rule, one step past the 2D
   section's silent keep). ────────────────────────────────────── */
function CreatorPacksWorldSection({ isLight }: { isLight: boolean }) {
  const { t, i18n } = useTranslation();
  const { user, getAccessToken } = useAuth();
  const { confirmedFetch } = useConfirmedApi();
  const [name, setName] = useState("");
  const [basePackId, setBasePackId] = useState<string>(CREATOR_PACK_BASE_IDS[0]);
  const [priceVb, setPriceVb] = useState(0);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<string | null>(null);
  const [packs, setPacks] = useState<CreatorPack[]>([]);
  const [loadFailed, setLoadFailed] = useState(false);

  const load = async () => {
    try {
      const token = await getAccessToken();
      const res = await fetch(CREATOR_PACKS_ENDPOINT, {
        headers: token ? { Authorization: `Bearer ${token}` } : {},
      });
      if (!res.ok) throw new Error(`creator packs ${res.status}`);
      const parsed = parseCreatorPacks(await res.json().catch(() => null));
      if (!parsed) throw new Error("creator packs shape");
      setPacks(parsed);
      setLoadFailed(false);
    } catch {
      setLoadFailed(true);
    }
  };
  useEffect(() => {
    if (!user) return;
    void load();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [user?.id]);

  const create = async (publish: boolean) => {
    setBusy(true);
    setMessage(null);
    try {
      const token = await getAccessToken();
      if (!token) throw new Error(t("worldThemePacksDesk.creatorSigninCreate"));
      const res = await fetch(CREATOR_PACKS_ENDPOINT, {
        method: "POST",
        headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` },
        body: JSON.stringify(buildCreatorPackPayload(name, basePackId, priceVb)),
      });
      const json = (await res.json().catch(() => null)) as unknown;
      const createdId = parseCreatedCreatorPackId(json);
      if (!res.ok || !createdId) throw new Error(apiErrorMessage(json, t("worldThemePacksDesk.creatorCreateError")));
      if (publish) {
        const pub = await fetch(creatorPackPublishEndpoint(createdId), {
          method: "POST",
          headers: { Authorization: `Bearer ${token}` },
        });
        /* "Live in the store" is a claim the publish call has to
           earn (the 2D section's own rule): the draft exists
           either way — say which world landed. */
        if (!pub.ok) throw new Error(t("worldThemePacksDesk.creatorPublishSnag"));
      }
      setMessage(publish ? t("worldThemePacksDesk.creatorLive") : t("worldThemePacksDesk.creatorDraftSaved"));
      setName("");
      void load();
    } catch (err) {
      setMessage(plainErrorText(err, t("worldThemePacksDesk.creatorCreateError")));
    } finally {
      setBusy(false);
    }
  };

  const buy = async (pack: CreatorPack) => {
    setBusy(true);
    setMessage(null);
    try {
      const token = await getAccessToken();
      if (!token) throw new Error(t("worldThemePacksDesk.creatorSigninBuy"));
      const res = await confirmedFetch(creatorPackPurchaseEndpoint(pack.id), {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({}),
        overrideCost: pack.priceVb,
      });
      if (!res) return;
      const json = (await res.json().catch(() => null)) as unknown;
      if (!res.ok) throw new Error(apiErrorMessage(json, t("worldThemePacksDesk.creatorBuyError")));
      setMessage(t("worldThemePacksDesk.creatorOwned"));
    } catch (err) {
      setMessage(plainErrorText(err, t("worldThemePacksDesk.creatorBuyError")));
    } finally {
      setBusy(false);
    }
  };

  return (
    <section data-testid="world-creator-packs" className={`rounded-xl border px-3 py-3 ${isLight ? "border-[#C9A84C]/40 bg-white/50" : "border-white/10 bg-white/5"}`}>
      <p className={`flex items-center gap-2 text-sm font-bold ${isLight ? "text-[#2a1e07]" : "text-white"}`}>
        <Store className="h-4 w-4 text-[#d4af37]" /> {t("worldThemePacksDesk.creatorTitle")}
      </p>
      <p className={`mt-1 text-[11px] leading-relaxed ${muted(isLight)}`}>{t("worldThemePacksDesk.creatorLine")}</p>
      {user ? (
        <div className="mt-3 flex flex-wrap items-end gap-2">
          <label className={`flex flex-col gap-1 text-[11px] font-semibold ${muted(isLight)}`}>
            {t("worldThemePacksDesk.creatorNameLabel")}
            <input
              value={name}
              onChange={(e) => setName(e.target.value)}
              maxLength={80}
              className={fieldCls(isLight)}
              placeholder={t("worldThemePacksDesk.creatorNamePlaceholder")} aria-label={t("worldThemePacksDesk.creatorNamePlaceholder")}
            />
          </label>
          <label className={`flex flex-col gap-1 text-[11px] font-semibold ${muted(isLight)}`}>
            {t("worldThemePacksDesk.creatorBaseLabel")}
            <select value={basePackId} onChange={(e) => setBasePackId(e.target.value)} className={fieldCls(isLight)}>
              {CREATOR_PACK_BASE_IDS.map((id) => {
                const base = THEME_PACKS.find((p) => p.id === id);
                return (
                  <option key={id} value={id}>
                    {base ? themePackCopy(base, t).name : id}
                  </option>
                );
              })}
            </select>
          </label>
          <label className={`flex flex-col gap-1 text-[11px] font-semibold ${muted(isLight)}`}>
            {t("worldThemePacksDesk.creatorPriceLabel")}
            <input
              type="number"
              min={0}
              max={100000}
              value={priceVb}
              onChange={(e) => setPriceVb(Number(e.target.value))}
              className={`${fieldCls(isLight)} w-28`}
            />
          </label>
          <button
            type="button"
            disabled={busy || !name.trim()}
            onClick={() => void create(false)}
            data-testid="world-creator-pack-save-draft"
            className={chipBtn(isLight)}
          >
            {t("worldThemePacksDesk.creatorSaveDraft")}
          </button>
          <button
            type="button"
            disabled={busy || !name.trim()}
            onClick={() => void create(true)}
            data-testid="world-creator-pack-publish"
            className={chipBtn(isLight)}
          >
            {t("worldThemePacksDesk.creatorPublish")}
          </button>
        </div>
      ) : (
        <p className={`mt-2 text-[11px] ${muted(isLight)}`}>{t("worldThemePacksDesk.creatorSignin")}</p>
      )}
      {message ? (
        <p className={`mt-2 text-[11px] ${muted(isLight)}`} role="status">{message}</p>
      ) : null}
      {loadFailed && user ? (
        <p role="alert" className="mt-2 text-[11px] font-semibold text-red-400">
          {t("worldThemePacksDesk.creatorLoadFailed")}{" "}
          <button type="button" className="underline" onClick={() => void load()}>
            {t("worldThemePacksDesk.creatorRetry")}
          </button>
        </p>
      ) : null}
      {packs.length > 0 ? (
        <ul className="mt-3 grid gap-2 sm:grid-cols-2">
          {packs.map((p) => (
            <li
              key={p.id}
              data-testid={`world-creator-pack-${p.id}`}
              className={`flex items-center justify-between gap-2 rounded-xl border px-3 py-2 ${isLight ? "border-[#7A5A12]/20" : "border-white/10"}`}
            >
              <span className="text-[11px]">
                <span className={`font-semibold ${isLight ? "text-[#2a1e07]" : "text-white"}`}>{p.name}</span>
                <span className={muted(isLight)}>
                  {" "}— {p.priceVb === 0
                    ? t("worldThemePacksDesk.creatorFree")
                    : t("worldThemePacksDesk.creatorPriceLine", { price: p.priceVb.toLocaleString(i18n.language) })}
                  {p.published ? "" : t("worldThemePacksDesk.creatorDraftSuffix")}
                </span>
              </span>
              {p.published ? (
                <button
                  type="button"
                  disabled={busy}
                  onClick={() => void buy(p)}
                  data-testid={`world-creator-pack-buy-${p.id}`}
                  className={`${chipBtn(isLight)} shrink-0`}
                >
                  {p.priceVb === 0 ? t("worldThemePacksDesk.creatorGet") : t("worldThemePacksDesk.creatorBuy")}
                </button>
              ) : null}
            </li>
          ))}
        </ul>
      ) : null}
    </section>
  );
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

              {/* B4-01: what a buyer does with a pack after buying
                  it, in-World — the device downloads and the
                  whole-device kit, on the 2D desk's own rails. */}
              <PackDeviceDownloadsWorld pack={pack} mode={viewMode} unlocked={unlocked} isLight={isLight} />
              <ThemeKitWorldPanel pack={pack} mode={viewMode} unlocked={unlocked} isLight={isLight} />
            </article>
          );
        })}

        {/* B5-01: the desk's third 2D section — creator-made
            packs: design from a house base, publish to your
            store, buy other creators' packs, in-World. */}
        <CreatorPacksWorldSection isLight={isLight} />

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
