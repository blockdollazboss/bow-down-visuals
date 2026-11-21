/**
 * theme-packs-desk.ts — the pure logic behind the World's Theme
 * Packs desk (Stack 50 wave 3, item B-11): the Settings →
 * Appearance surface the 2D site runs as
 * components/theme-packs/ThemePacksDesk.tsx — packs that reskin
 * the whole site, premium packs at 1,000 VB one-time — which the
 * World had no form for. (The World's WallpapersDesk is a
 * different feature — wallpaper generation — and carries no
 * theme-pack code.) The desk docks in the My Studio account
 * stack, beside the Account desks (StationPanel).
 *
 * THE RAILS ARE THE 2D DESK'S OWN — no parallel API:
 *   GET  /api/theme-packs/state     owned pack ids + the live
 *                                   Creator Elite flag
 *   POST /api/theme-packs/purchase  { packId } — the 1,000 VB
 *                                   one-time charge, exactly-once
 * The pack registry, entitlement seam, owned-ids union/cache and
 * the apply switch are lib/theme-packs' own (THEME_PACKS,
 * isThemePackUnlocked, mergeOwnedPackIds, readCachedOwnedPackIds /
 * cacheOwnedPackIds, applyThemePack, themePackCopy) — imported,
 * never re-derived, so the two desks can never disagree about
 * what a pack is, who owns it, or what applying it does.
 *
 * THE PURCHASE CONFIRMATION: the purchase rides confirmedFetch
 * (useConfirmedApi) with the price as an explicit override —
 * THEME_PACK_PRICE_VB from lib/theme-packs, the same constant
 * the server rail charges (pinned equal on both sides by the
 * theme-packs suites) — so the walker's spend passes through
 * the same CreditConfirm dialog the 2D desk's purchase uses.
 * Cancelling the dialog cancels the purchase: confirmedFetch
 * answers null and NO request is sent. No price changes: the
 * pack stays 1,000 VB, and the figure reaches every line by
 * interpolation from that constant, never from copy.
 *
 * ENTITLEMENT HONESTY (the 2D desk's QC fix #12, carried over):
 * until the state feed resolves, ownership is UNKNOWN — not
 * "not owned" — and a premium card renders a checking state
 * instead of a buy button, so an already-bought pack never
 * offers itself for sale again. A failed feed retries briefly,
 * then falls back to ready-with-what-we-have (cache included);
 * the purchase rail itself refuses a second charge for an owned
 * pack (alreadyOwned), so the fallback can never double-charge.
 * Guests have no feed: premium packs show the sign-in price
 * line, exactly as on the 2D desk.
 *
 * WHAT APPLYING DOES, said plainly (the census's copy rule): a
 * pack reskins the 2D SITE's appearance; the 3D palace keeps its
 * own light/dark. Applying here calls the same applyThemePack
 * switch the 2D desk calls, so the site wears the pack the next
 * time the walker opens it — and the desk copy says so.
 *
 * Everything in this module is pure (no fetch, no React); the
 * component in components/world/native/ThemePacksWorldDesk.tsx
 * is a thin shell that fetches and renders.
 *
 * WAVE 4 (B4-01) — the two sections the wave-3 mirror dropped
 * join the desk on the 2D desk's own rails, below: the per-pack
 * DEVICE DOWNLOADS (the pack's ground artwork rendered per
 * device preset through POST /api/wallpapers/render and zipped
 * per device kind through POST /api/wallpapers/pack-download —
 * ThemePacksDesk's PackDeviceDownloads, verbatim rails) and the
 * THEME-KIT panel (bundle downloads through
 * POST /api/theme-packs/kit/:id/download, the customization mix
 * read/saved/reset through /api/theme-packs/customizations/:id,
 * the GET THIS LOOK share — ThemeKitPanel's rails, with its text
 * assets built by lib/theme-kit's own builders from the SAVED
 * mix). These are the pack-DELIVERY rails, not the wallpaper
 * GENERATION desk (WallpapersDesk — its ten-pack bundle and
 * screen-saver rails are a different feature, untouched here).
 *
 * WAVE 5 (B5-01) — the desk's third 2D section joins at the
 * bottom: CREATOR-MADE PACKS (ThemeKitPanel's
 * CreatorPacksSection) — create from a house base, save draft
 * or publish, buy other creators' packs — on the section's own
 * /api/theme-packs/creator-packs rails, its purchase riding
 * confirmedFetch with the pack's own price as the override,
 * exactly as the 2D section's purchase does.
 */
import { THEME_PACK_PRICE_VB, type ThemePack, type ThemePackMode } from "@/lib/theme-packs";
import { WALLPAPER_PRESETS, type WallpaperPreset } from "@/lib/wallpapers";
import {
  buildChromeThemeManifest,
  buildShareCardSvg,
  effectiveAccent,
  renderWidgetSvg,
  sanitizeCustomization,
  type PackCustomization,
} from "@/lib/theme-kit";

export const THEME_PACKS_STATE_ENDPOINT = "/api/theme-packs/state";
export const THEME_PACKS_PURCHASE_ENDPOINT = "/api/theme-packs/purchase";

/** The price every premium pack sells for — lib/theme-packs'
 *  THEME_PACK_PRICE_VB, re-exported so the desk and its tests
 *  name the one constant (1,000 VB, owner ruling Oct 24 2026;
 *  the server rail charges the same figure). */
export const THEME_PACK_WORLD_PRICE_VB = THEME_PACK_PRICE_VB;

/** POST /api/theme-packs/purchase — the rail's exact body. */
export function buildThemePackPurchasePayload(pack: Pick<ThemePack, "id">): { packId: string } {
  return { packId: pack.id };
}

/* ─── The entitlement feed (GET /api/theme-packs/state) ─────────── */

export interface ThemePacksState {
  owned: string[];
  elite: boolean;
}

/** The state payload, narrowed. Null when the payload isn't an
 *  object at all — the read failed in shape, and the desk keeps
 *  ownership UNKNOWN (the checking state + retry) instead of
 *  rendering an invented "not owned". A present-but-partial
 *  payload narrows tolerantly, as the 2D desk reads it: owned
 *  defaults to no ids, elite only on an explicit true. */
export function parseThemePacksState(payload: unknown): ThemePacksState | null {
  if (!payload || typeof payload !== "object" || Array.isArray(payload)) return null;
  const p = payload as { owned?: unknown; elite?: unknown };
  return {
    owned: Array.isArray(p.owned) ? p.owned.filter((id): id is string => typeof id === "string") : [],
    elite: p.elite === true,
  };
}

/* ─── The purchase answer (POST /api/theme-packs/purchase) ──────── */

export interface ThemePackPurchaseOutcome {
  owned: boolean;
  eliteIncluded: boolean;
  alreadyOwned: boolean;
}

/** The purchase payload, narrowed the same tolerant way: the
 *  desk acts only on explicit true flags, so a partial answer
 *  can never invent ownership. Null only for a non-object
 *  payload (a shape failure the desk surfaces as its buy error). */
export function parseThemePackPurchase(payload: unknown): ThemePackPurchaseOutcome | null {
  if (!payload || typeof payload !== "object" || Array.isArray(payload)) return null;
  const p = payload as { owned?: unknown; eliteIncluded?: unknown; alreadyOwned?: unknown };
  return {
    owned: p.owned === true,
    eliteIncluded: p.eliteIncluded === true,
    alreadyOwned: p.alreadyOwned === true,
  };
}

/** The server's own message off an error payload, when it sent
 *  one (the 402 insufficient-funds answer carries the plain
 *  "nothing was charged" line) — null when it sent none, so the
 *  desk falls back to its catalog line. */
export function themePackServerMessage(payload: unknown): string | null {
  if (!payload || typeof payload !== "object" || Array.isArray(payload)) return null;
  const message = (payload as { message?: unknown }).message;
  return typeof message === "string" && message ? message : null;
}

/* ─── Device downloads (B4-01) — the 2D desk's PackDeviceDownloads
 *     rails: render the pack's ground artwork per device preset,
 *     zip per device kind. Branded renders are free; the full
 *     logo lockup rides whole on every piece. ─────────────────── */

export const THEME_PACK_DEVICE_RENDER_ENDPOINT = "/api/wallpapers/render";
export const THEME_PACK_DEVICE_ZIP_ENDPOINT = "/api/wallpapers/pack-download";

/** The device kinds a pack delivers as sets — the 2D desk's own
 *  three (phone / tablet / desktop), in its order. */
export const THEME_PACK_DEVICE_KINDS: Array<WallpaperPreset["kind"]> = ["phone", "tablet", "desktop"];

/** Site-relative asset → absolute URL (the render rail validates
 *  http(s)) — the 2D desk's own derivation, with the origin the
 *  component reads off window.location. */
export function themePackAbsoluteUrl(origin: string, path: string): string {
  return `${origin}${path}`;
}

/** POST /api/wallpapers/render — the rail's exact body for one
 *  branded pack piece: the pack's ground for the chosen mode,
 *  the mode's logo lockup (dark art wears the light-on-dark
 *  lockup, light art the dark-on-light one), branded, no name. */
export function buildDeviceRenderPayload(
  pack: Pick<ThemePack, "deviceArt">,
  mode: ThemePackMode,
  presetKey: string,
  origin: string,
): { sourceUrl: string; presetKey: string; logoUrl: string; branded: true; brandName: null } {
  return {
    sourceUrl: themePackAbsoluteUrl(origin, pack.deviceArt[mode]),
    presetKey,
    logoUrl: themePackAbsoluteUrl(origin, mode === "dark" ? "/logo-static.webp" : "/logo-light.webp"),
    branded: true,
    brandName: null,
  };
}

/** The render answer's URL — null when the answer doesn't
 *  honestly carry one (the caller reports the render failure
 *  instead of zipping a guess). */
export function parseDeviceRenderUrl(payload: unknown): string | null {
  if (!payload || typeof payload !== "object" || Array.isArray(payload)) return null;
  const url = (payload as { url?: unknown }).url;
  return typeof url === "string" && url ? url : null;
}

/** The presets one device kind's set renders — the 2D desk's own
 *  filter over the one preset registry. */
export function devicePresetsForKind(kind: WallpaperPreset["kind"]): WallpaperPreset[] {
  return WALLPAPER_PRESETS.filter((p) => p.kind === kind);
}

/** The zip's name for one device set — the 2D desk's own shape. */
export function deviceSetName(packId: string, mode: ThemePackMode, kind: WallpaperPreset["kind"]): string {
  return `${packId}-${mode}-${kind}`;
}

/** POST /api/wallpapers/pack-download — the rail's exact body. */
export function buildDeviceZipPayload(urls: string[], name: string): { urls: string[]; name: string } {
  return { urls, name };
}

/* ─── The theme-kit panel (B4-01) — ThemeKitPanel's rails ──────── */

/** POST /api/theme-packs/kit/:id/download — one bundle build. */
export function themeKitDownloadEndpoint(packId: string): string {
  return `/api/theme-packs/kit/${packId}/download`;
}

/** GET/PUT /api/theme-packs/customizations/:id — the saved mix. */
export function themeKitCustomizationsEndpoint(packId: string): string {
  return `/api/theme-packs/customizations/${packId}`;
}

/** The bundle kinds the kit ships — the 2D panel's own seven,
 *  in its order (Windows is a real .themepack, the rest zips). */
export const THEME_KIT_BUNDLE_KINDS = ["windows", "mac", "android", "ios", "chrome", "sounds", "full"] as const;
export type ThemeKitBundleKind = (typeof THEME_KIT_BUNDLE_KINDS)[number];

/** The download filename for one bundle — the 2D panel's own
 *  shape (Windows keeps its .themepack name). */
export function themeKitBundleFilename(packId: string, mode: ThemePackMode, kind: string): string {
  return kind === "windows" ? `${packId}-${mode}.themepack` : `${packId}-${mode}-${kind}.zip`;
}

/** The kit download's text assets, built by lib/theme-kit's own
 *  builders from the mix the bundle is built FROM (the saved
 *  mix — the server loads the same one from storage itself).
 *  Art is never sent by the client: the server ships the pack's
 *  approved designed art from the library. */
export function buildKitDownloadAssets(
  pack: ThemePack,
  mode: ThemePackMode,
  mix: PackCustomization,
): { widgetSvg: string; chromeManifest: string; shareCardSvg: string } {
  return {
    widgetSvg: renderWidgetSvg(pack, mode, effectiveAccent(pack, mode, mix, "widget-art")),
    chromeManifest: JSON.stringify(buildChromeThemeManifest(pack, mode, effectiveAccent(pack, mode, mix, "browser-theme")), null, 2),
    shareCardSvg: buildShareCardSvg(pack, mode, effectiveAccent(pack, mode, mix, "accent-color")),
  };
}

/** POST /api/theme-packs/kit/:id/download — the rail's exact body. */
export function buildKitDownloadPayload(
  pack: ThemePack,
  mode: ThemePackMode,
  kind: string,
  mix: PackCustomization,
): { kind: string; mode: ThemePackMode; assets: { widgetSvg: string; chromeManifest: string; shareCardSvg: string } } {
  return { kind, mode, assets: buildKitDownloadAssets(pack, mode, mix) };
}

/** The saved-mix read (GET customizations), narrowed: the mix
 *  object the rail stored, or null when the payload doesn't
 *  honestly carry one — a FAILED read, which the panel names
 *  out loud (the 2D panel's C-30 honesty) instead of silently
 *  shipping the default mix as the member's own. A present mix
 *  of {} is a real answer: storage holds no mix. */
export function parseSavedMix(payload: unknown): PackCustomization | null {
  if (!payload || typeof payload !== "object" || Array.isArray(payload)) return null;
  const mix = (payload as { mix?: unknown }).mix;
  if (mix === undefined) return {};
  if (!mix || typeof mix !== "object" || Array.isArray(mix)) return null;
  return mix as PackCustomization;
}

/** PUT customizations — the save body, gated by lib/theme-kit's
 *  ONE validator (the same sanitizeCustomization the 2D panel
 *  and the server rail both enforce): a bent mix is refused in
 *  the panel, with the validator's own reason. */
export function buildKitSavePayload(
  mix: PackCustomization,
): { ok: true; payload: { mix: PackCustomization } } | { ok: false; error: string } {
  const clean = sanitizeCustomization(mix);
  if (!clean.ok) return { ok: false, error: clean.error };
  return { ok: true, payload: { mix: clean.value } };
}

/** PUT customizations with an empty mix — the reset: the server
 *  treats an empty-mix PUT as clearing the saved rows, so the
 *  pack returns to its pure, as-designed state everywhere (the
 *  2D panel's QC-200 Q140 reset). */
export function buildKitResetPayload(): { mix: PackCustomization } {
  return { mix: {} };
}

/* ─── Creator-made packs (B5-01) — the 2D desk's third section
 *     (ThemeKitPanel's CreatorPacksSection), on its own rails:
 *     design a pack from a house base, save it as a draft or
 *     publish it to your store, and buy other creators' packs.
 *     Sales ride the store rails — the flat 5% platform fee
 *     comes off the top, the creator keeps 95% in Visual Bucs
 *     (the 2D section's own copy). The purchase is the section's
 *     one charge and rides confirmedFetch with the pack's own
 *     price as the override — variable price, confirmed, the
 *     P4-correct shape the 2D section itself uses. ─────────────── */

export const CREATOR_PACKS_ENDPOINT = "/api/theme-packs/creator-packs";

/** POST /api/theme-packs/creator-packs/:id/publish — the rail's
 *  exact path for taking one of your drafts live. */
export function creatorPackPublishEndpoint(id: string): string {
  return `/api/theme-packs/creator-packs/${encodeURIComponent(id)}/publish`;
}

/** POST /api/theme-packs/creator-packs/:id/purchase — the rail's
 *  exact path for buying one published creator pack. */
export function creatorPackPurchaseEndpoint(id: string): string {
  return `/api/theme-packs/creator-packs/${encodeURIComponent(id)}/purchase`;
}

/** The house bases a creator pack is designed from — the 2D
 *  section's own eight, in its order; every id is a house pack
 *  in lib/theme-packs' registry, so the desk labels them with
 *  themePackCopy's names, never a second list of names. */
export const CREATOR_PACK_BASE_IDS = [
  "golden-marble",
  "shark-tank",
  "golden-hour",
  "kings-set",
  "arcade-gold",
  "crimson-marble",
  "sapphire-marble",
  "emerald-marble",
] as const;

export interface CreatorPack {
  id: string;
  name: string;
  priceVb: number;
  published: boolean;
  creatorUserId: string;
}

/** GET /api/theme-packs/creator-packs → the store list, narrowed
 *  the section's own tolerant way: a row without an id or a name
 *  is not a pack and drops out; price defaults to free, publish
 *  state only on an explicit true. Null when the payload isn't
 *  the rail's shape at all — a FAILED read, which the desk names
 *  with a retry instead of rendering an invented empty store. */
export function parseCreatorPacks(payload: unknown): CreatorPack[] | null {
  if (!payload || typeof payload !== "object" || Array.isArray(payload)) return null;
  const rows = (payload as { packs?: unknown }).packs;
  if (!Array.isArray(rows)) return null;
  const out: CreatorPack[] = [];
  for (const row of rows) {
    if (!row || typeof row !== "object" || Array.isArray(row)) continue;
    const r = row as { id?: unknown; name?: unknown; priceVb?: unknown; published?: unknown; creatorUserId?: unknown };
    if (typeof r.id !== "string" || !r.id || typeof r.name !== "string" || !r.name) continue;
    out.push({
      id: r.id,
      name: r.name,
      priceVb: typeof r.priceVb === "number" && Number.isFinite(r.priceVb) ? r.priceVb : 0,
      published: r.published === true,
      creatorUserId: typeof r.creatorUserId === "string" ? r.creatorUserId : "",
    });
  }
  return out;
}

/** POST /api/theme-packs/creator-packs — the rail's exact body:
 *  the design starts from the house base with an empty mix (the
 *  customization layer is worked in the kit panel above). */
export function buildCreatorPackPayload(
  name: string,
  basePackId: string,
  priceVb: number,
): { name: string; basePackId: string; priceVb: number; mix: Record<string, never> } {
  return { name, basePackId, priceVb, mix: {} };
}

/** The create answer's new pack id — null when the answer
 *  doesn't honestly carry one (the section reports the snag
 *  instead of announcing a pack that may not exist). */
export function parseCreatedCreatorPackId(payload: unknown): string | null {
  if (!payload || typeof payload !== "object" || Array.isArray(payload)) return null;
  const id = (payload as { id?: unknown }).id;
  return typeof id === "string" && id ? id : null;
}
