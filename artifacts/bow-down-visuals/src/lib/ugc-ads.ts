import { apiErrorMessage, plainErrorText } from "./api-error";
import type { FetchImpl } from "@/hooks/use-confirmed-api";
/* ─── UGC Product Ads seam (owner order Oct 19, 2026) ──────────────────
   Pure shaping + the thin API client for the Promote-docked UGC ads
   panel, kept out of the component so the honesty rules are
   unit-testable:
   - DTOs are normalized defensively: a row exists only when the server
     sent a complete record (id + product + status for an ad; id +
     product + details + status for a brief). Malformed rows are
     dropped, never dressed up as ads or briefs.
   - Statuses and prices come from the server's vocabulary. The two
     prices the panel shows (video 400 / persona 100) mirror the
     server anchors — clip-pricing's GEN45 flat rate and the
     artist-image sunburst rate — and are displayed BEFORE the member
     commits, never invented client-side.
   - Brief actions are derived from (brief, caller) in one place:
     who may claim / release / deliver / approve / close is the
     server's lifecycle; the panel only renders what this seam allows
     and the server re-checks every action anyway.
   - MONEY (C-25): a brief MAY carry a price. A priced brief rides
     the on-site escrow rail — the brand funds at claim, approval
     releases at the rail's 5% fee. The money fields exist only on
     priced briefs; a free brief's shape (and the payment note below,
     the same plain language the server puts on every free brief's
     DTO) is unchanged. */

export const UGC_VIDEO_CREDIT_COST = 400;
export const UGC_PERSONA_CREDIT_COST = 100;

/** The brief rail's platform fee when a brief DTO carries no feeBps
    of its own: mirrors UGC_BRIEF_PLATFORM_FEE_BPS in
    routes/ugc-briefs.ts (env-overridable, default 500 = 5%). The
    brief DTO's feeBps always wins where a brief exists; this is the
    one typed copy of the default, pinned against the rail by
    ugc-ads.test.ts (Stack-300 A6 — the fee percent in copy now
    interpolates from here / from the DTO, never a typed "5%"). */
export const UGC_BRIEF_DEFAULT_FEE_BPS = 500;

/** The brief fee as a display percent (500 bps → 5, 550 → 5.5),
    sourced from the brief DTO's feeBps, falling back to the rail
    default above. */
export function ugcFeePct(feeBps: number | null | undefined): number {
  return (feeBps ?? UGC_BRIEF_DEFAULT_FEE_BPS) / 100;
}

export const UGC_PAYMENT_NOTE =
  "Bow Down Visuals doesn't hold or move money for briefs — payment is arranged between the brand and the creator directly.";

/** The note a PRICED brief carries (mirrors the server string). */
export const UGC_ESCROW_NOTE =
  "Bow Down Visuals holds this brief's payment safely and releases it to the creator when the brand approves the delivery.";

/** The money note for ONE brief, chosen by its priced state — the
    same conditional the server's DTO applies (routes/ugc-briefs.ts:
    priceCents == null → the off-site note; priced → the escrow
    note). Per-brief surfaces render the server's paymentNote, which
    carries this same choice; this helper is the fallback when a
    brief arrives without one. The optional strings bundle is the
    locale seam (Stack-200 D6): a surface with catalog access passes
    the catalog-resolved notes (worldLivePromo.ugcEscrowNote and
    worldLivePromo.ugcPaymentNote — the English source verbatim in
    every catalog, money copy is never agent-translated); no bundle
    → the English constants above, byte-identical. */
export function ugcBriefMoneyNote(
  brief: { priceCents?: number | null },
  strings?: { escrowNote: string; paymentNote: string },
): string {
  if (strings) return brief.priceCents != null ? strings.escrowNote : strings.paymentNote;
  return brief.priceCents != null ? UGC_ESCROW_NOTE : UGC_PAYMENT_NOTE;
}

/** The money note for surfaces that speak about briefs IN GENERAL
    (the briefs board header, the /charts For Brands tab, the World
    outreach panel): BOTH branches of the conditional above, in
    words — the escrow truth for a priced brief, then the off-site
    note scoped to a brief with no price. Composed from the two
    branch constants verbatim so the words can never drift apart:
    the brand name is never lowercased to glue the sentences
    together, and the free-brief note never stands alone as a claim
    about all briefs. */
export const UGC_BRIEFS_MONEY_NOTE = `${UGC_ESCROW_NOTE} For a brief with no price, ${UGC_PAYMENT_NOTE}`;

export const UGC_STYLES = [
  { key: "unboxing", label: "Unboxing", blurb: "First reaction, product reveal" },
  { key: "honest-review", label: "Honest review", blurb: "Straight talk, real verdict" },
  { key: "problem-fix", label: "Problem → fix", blurb: "Frustration first, product solves it" },
  { key: "grwm", label: "Get ready with me", blurb: "Product inside the routine" },
] as const;

export type UgcStyleKey = (typeof UGC_STYLES)[number]["key"];

export interface UgcScript {
  hook: string;
  lines: string[];
  cta: string;
}

export interface UgcShopProduct {
  id: string;
  name: string;
  priceCents: number;
  imageUrl: string | null;
  /** The ad pinned to this product, if any (migration 0178). */
  pinnedAdId: string | null;
}

export interface UgcAd {
  id: string;
  briefId: string | null;
  productSource: string;
  shopProductId: string | null;
  /** The product this ad is pinned to, if any (migration 0178) —
      derived server-side from the product row on every read. */
  pinnedProductId: string | null;
  productName: string;
  productBlurb: string | null;
  productPriceCents: number | null;
  productImageUrl: string | null;
  style: string;
  faceImageUrl: string | null;
  faceKind: string;
  script: UgcScript | null;
  captions: string[];
  captionsBurned: boolean;
  brand: { brandName: string | null; logoUrl: string | null; primaryColor: string | null; vibe: string | null } | null;
  videoUrl: string | null;
  status: string;
  creditsCharged: number;
  lastError: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface UgcBrief {
  id: string;
  brandUserId: string;
  productName: string;
  productImageUrl: string | null;
  productUrl: string | null;
  details: string;
  style: string;
  deadline: string | null;
  status: string;
  claimedByUserId: string | null;
  deliveredAdId: string | null;
  paymentNote: string;
  /* Escrow rail (C-25) — present ONLY on a priced brief; every field
     is null on a free brief. */
  priceCents: number | null;
  escrowStatus: string | null;
  feeBps: number | null;
  platformFeeCents: number | null;
  creatorPayoutCents: number | null;
  releasedAmountCents: number | null;
  releasedAt: string | null;
  createdAt: string;
  updatedAt: string;
}

interface UgcBriefPage {
  briefs: UgcBrief[];
  limit: number | null;
  hasMore: boolean;
}

function isRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === "object" && v !== null && !Array.isArray(v);
}

function str(v: unknown): string {
  return typeof v === "string" ? v : "";
}

function strOrNull(v: unknown): string | null {
  return typeof v === "string" && v.length > 0 ? v : null;
}

function num(v: unknown): number {
  return typeof v === "number" && Number.isFinite(v) ? v : 0;
}

function numOrNull(v: unknown): number | null {
  return typeof v === "number" && Number.isFinite(v) ? v : null;
}

export function normalizeScript(raw: unknown): UgcScript | null {
  if (!isRecord(raw)) return null;
  const hook = str(raw.hook).trim();
  const cta = str(raw.cta).trim();
  const lines = Array.isArray(raw.lines)
    ? raw.lines.filter((l): l is string => typeof l === "string" && l.trim().length > 0).map((l) => l.trim())
    : [];
  if (!hook || !cta || lines.length === 0) return null;
  return { hook, lines, cta };
}

export function normalizeUgcAd(raw: unknown): UgcAd | null {
  if (!isRecord(raw)) return null;
  const id = str(raw.id);
  const productName = str(raw.productName);
  const status = str(raw.status);
  if (!id || !productName || !status) return null;
  const brand = isRecord(raw.brand)
    ? {
        brandName: strOrNull(raw.brand.brandName),
        logoUrl: strOrNull(raw.brand.logoUrl),
        primaryColor: strOrNull(raw.brand.primaryColor),
        vibe: strOrNull(raw.brand.vibe),
      }
    : null;
  return {
    id,
    briefId: strOrNull(raw.briefId),
    productSource: str(raw.productSource) || "upload",
    shopProductId: strOrNull(raw.shopProductId),
    pinnedProductId: strOrNull(raw.pinnedProductId),
    productName,
    productBlurb: strOrNull(raw.productBlurb),
    productPriceCents: typeof raw.productPriceCents === "number" ? raw.productPriceCents : null,
    productImageUrl: strOrNull(raw.productImageUrl),
    style: str(raw.style),
    faceImageUrl: strOrNull(raw.faceImageUrl),
    faceKind: str(raw.faceKind) || "none",
    script: normalizeScript(raw.script),
    captions: Array.isArray(raw.captions)
      ? raw.captions.filter((c): c is string => typeof c === "string")
      : [],
    captionsBurned: raw.captionsBurned === true,
    brand,
    videoUrl: strOrNull(raw.videoUrl),
    status,
    creditsCharged: num(raw.creditsCharged),
    lastError: strOrNull(raw.lastError),
    createdAt: str(raw.createdAt),
    updatedAt: str(raw.updatedAt),
  };
}

export function normalizeUgcAds(payload: unknown): UgcAd[] {
  if (!isRecord(payload) || !Array.isArray(payload.ads)) return [];
  return payload.ads.map(normalizeUgcAd).filter((a): a is UgcAd => a !== null);
}

export function normalizeUgcBrief(raw: unknown): UgcBrief | null {
  if (!isRecord(raw)) return null;
  const id = str(raw.id);
  const productName = str(raw.productName);
  const details = str(raw.details);
  const status = str(raw.status);
  if (!id || !productName || !details || !status) return null;
  return {
    id,
    brandUserId: str(raw.brandUserId),
    productName,
    productImageUrl: strOrNull(raw.productImageUrl),
    productUrl: strOrNull(raw.productUrl),
    details,
    style: str(raw.style),
    deadline: strOrNull(raw.deadline),
    status,
    claimedByUserId: strOrNull(raw.claimedByUserId),
    deliveredAdId: strOrNull(raw.deliveredAdId),
    /* The server's note wins; the fallback is the SAME conditional
       the server applies, never the blanket free-brief note on a
       priced brief. */
    paymentNote: str(raw.paymentNote) || ugcBriefMoneyNote({ priceCents: numOrNull(raw.priceCents) }),
    priceCents: numOrNull(raw.priceCents),
    escrowStatus: strOrNull(raw.escrowStatus),
    feeBps: numOrNull(raw.feeBps),
    platformFeeCents: numOrNull(raw.platformFeeCents),
    creatorPayoutCents: numOrNull(raw.creatorPayoutCents),
    releasedAmountCents: numOrNull(raw.releasedAmountCents),
    releasedAt: strOrNull(raw.releasedAt),
    createdAt: str(raw.createdAt),
    updatedAt: str(raw.updatedAt),
  };
}

export function normalizeUgcBriefs(payload: unknown): UgcBriefPage {
  if (!isRecord(payload) || !Array.isArray(payload.briefs)) {
    return { briefs: [], limit: null, hasMore: false };
  }
  return {
    briefs: payload.briefs.map(normalizeUgcBrief).filter((b): b is UgcBrief => b !== null),
    limit: typeof payload.limit === "number" ? payload.limit : null,
    hasMore: payload.hasMore === true,
  };
}

export function normalizeUgcProducts(payload: unknown): UgcShopProduct[] {
  if (!isRecord(payload) || !Array.isArray(payload.products)) return [];
  return payload.products
    .map((p): UgcShopProduct | null => {
      if (!isRecord(p)) return null;
      const id = str(p.id);
      const name = str(p.name);
      if (!id || !name) return null;
      return {
        id,
        name,
        priceCents: num(p.priceCents),
        imageUrl: strOrNull(p.imageUrl),
        pinnedAdId: strOrNull(p.pinnedAdId),
      };
    })
    .filter((p): p is UgcShopProduct => p !== null);
}

/* ── Labels + lifecycle ─────────────────────────────────────────────── */

/* Status labels take an optional catalog-resolved label bundle
   (Stack-200 D6 locale seam, the E-3 pattern): surfaces with catalog
   access pass worldLivePromo.ugcAdStatus* / ugcBriefStatus* values;
   no bundle → the English literals, byte-identical. Unknown statuses
   still pass through raw, bundle or not. */
export function ugcAdStatusLabel(status: string, labels?: Partial<Record<string, string>>): string {
  switch (status) {
    case "draft": return labels?.draft ?? "Draft";
    case "generating": return labels?.generating ?? "Generating…";
    case "ready": return labels?.ready ?? "Ready";
    case "failed": return labels?.failed ?? "Failed — refunded";
    default: return status;
  }
}

export function briefStatusLabel(status: string, labels?: Partial<Record<string, string>>): string {
  switch (status) {
    case "open": return labels?.open ?? "Open";
    case "claimed": return labels?.claimed ?? "Claimed";
    case "delivered": return labels?.delivered ?? "Delivered";
    case "approved": return labels?.approved ?? "Approved";
    case "closed": return labels?.closed ?? "Closed";
    default: return status;
  }
}

export type BriefAction = "claim" | "release" | "deliver" | "approve" | "close" | "fund";

/** The actions the board offers THIS caller on THIS brief — the same
    lifecycle the server enforces; the server re-checks regardless. */
export function briefActionsFor(brief: UgcBrief, userId: string | null): BriefAction[] {
  if (!userId) return [];
  const actions: BriefAction[] = [];
  const isBrand = brief.brandUserId === userId;
  const isClaimer = brief.claimedByUserId === userId;
  if (brief.status === "open" && !isBrand) actions.push("claim");
  /* Fund at claim: a priced brief whose creator is on it and whose
     escrow hasn't landed yet offers its brand the fund door — from
     'unfunded' (start) and from 'funding' (resume / start over). */
  if (
    isBrand &&
    brief.priceCents != null &&
    (brief.status === "claimed" || brief.status === "delivered") &&
    (brief.escrowStatus === "unfunded" || brief.escrowStatus === "funding")
  ) {
    actions.push("fund");
  }
  if (brief.status === "claimed" && isClaimer) actions.push("release", "deliver");
  if (brief.status === "delivered" && isBrand) actions.push("approve");
  if ((brief.status === "open" || brief.status === "claimed") && isBrand) actions.push("close");
  return actions;
}

/** The escrow state in plain words (hub panel copy; the World
    station carries the same words through its catalogs). The
    optional label bundle is the locale seam (Stack-200 D6): the hub
    panel passes worldLivePromo.ugcEscrow* resolutions; no bundle →
    the English literals, byte-identical. Money-adjacent copy — the
    catalog values are the English source verbatim in every locale. */
export function escrowStatusLabel(escrowStatus: string | null, labels?: Partial<Record<string, string>>): string {
  switch (escrowStatus) {
    case "unfunded": return labels?.unfunded ?? "Not funded";
    case "funding": return labels?.funding ?? "Funding started";
    case "funded": return labels?.funded ?? "Funded — held safely";
    case "released": return labels?.released ?? "Released to the creator";
    case "refunded": return labels?.refunded ?? "Refunded";
    default: return escrowStatus ?? "";
  }
}

/** The split a priced brief will release at its current price, with
    the server's rounding (fee = round(gross × bps / 10000)) — shown
    before anyone commits, never invented: feeBps rides the brief
    DTO from the server (500 = 5% unless the server says otherwise). */
export function ugcBriefNetPreview(brief: UgcBrief): { feeCents: number; netCents: number } | null {
  if (brief.priceCents == null) return null;
  const feeCents = Math.round((brief.priceCents * (brief.feeBps ?? UGC_BRIEF_DEFAULT_FEE_BPS)) / 10000);
  return { feeCents, netCents: brief.priceCents - feeCents };
}

/** The pin action this ad offers, if any (migration 0178): only a
    FINISHED ad made for one of the member's shop products can be
    pinned — to that product. The server re-checks every rule; this
    only decides what the panel renders. */
export function pinActionFor(ad: UgcAd): "pin" | "unpin" | null {
  if (ad.status !== "ready" || !ad.shopProductId) return null;
  return ad.pinnedProductId ? "unpin" : "pin";
}

export function ugcAdShareText(ad: UgcAd): string {
  const hook = ad.script?.hook ? `${ad.script.hook} ` : "";
  return `${hook}— my UGC ad for ${ad.productName}, made with Bow Down Visuals`;
}

/* ── Client failure words (Stack-300 item 113) ────────────────────────
   Every failure this client throws carries ONE of these keys as its
   message. English source lives in the catalogs (ugcAds.* keys,
   verbatim in every locale — UNREVIEWED); the server's own plain
   message, when one came back, still wins inside apiErrorMessage
   before the key is ever thrown. Surfaces render a caught lib error
   through `ugcErrorText` below — never the raw message — so the key
   itself never reaches a reader. */
export type UgcErrorKey =
  | "ugcAds.loadProductsFailed"
  | "ugcAds.loadAdsFailed"
  | "ugcAds.loadBriefsFailed"
  | "ugcAds.loadAdFailed"
  | "ugcAds.scriptGenFailed"
  | "ugcAds.personaGenFailed"
  | "ugcAds.createAdFailed"
  | "ugcAds.videoGenFailed"
  | "ugcAds.deleteAdFailed"
  | "ugcAds.pinAdFailed"
  | "ugcAds.unpinAdFailed"
  | "ugcAds.postBriefGenFailed"
  | "ugcAds.briefActionGenFailed"
  | "ugcAds.fundGenFailed"
  | "ugcAds.fundConfirmGenFailed"
  | "ugcAds.fundVerifyGenFailed";

const UGC_ERROR_KEYS: ReadonlySet<string> = new Set<UgcErrorKey>([
  "ugcAds.loadProductsFailed",
  "ugcAds.loadAdsFailed",
  "ugcAds.loadBriefsFailed",
  "ugcAds.loadAdFailed",
  "ugcAds.scriptGenFailed",
  "ugcAds.personaGenFailed",
  "ugcAds.createAdFailed",
  "ugcAds.videoGenFailed",
  "ugcAds.deleteAdFailed",
  "ugcAds.pinAdFailed",
  "ugcAds.unpinAdFailed",
  "ugcAds.postBriefGenFailed",
  "ugcAds.briefActionGenFailed",
  "ugcAds.fundGenFailed",
  "ugcAds.fundConfirmGenFailed",
  "ugcAds.fundVerifyGenFailed",
]);

/** The words a surface shows for a caught error from this client (or
    anything thrown alongside it). A lib failure key resolves through
    the caller's catalog (`resolve` — the surface's `t`); a server
    plain message the client already preferred passes through
    untouched; a raw server code collapses to `fallback` through
    plainErrorText, never rendering raw. */
export function ugcErrorText(
  err: unknown,
  resolve: (key: UgcErrorKey) => string,
  fallback: string,
): string {
  if (err instanceof Error && UGC_ERROR_KEYS.has(err.message)) {
    return resolve(err.message as UgcErrorKey);
  }
  return plainErrorText(err, fallback);
}

/* ── API client (thin; token passed in like the other hub panels) ───── */

async function api<T>(
  token: string | null,
  method: string,
  path: string,
  body?: unknown,
): Promise<{ status: number; data: T }> {
  const res = await fetch(path, {
    method,
    headers: {
      "Content-Type": "application/json",
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
    },
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
  const data = (await res.json().catch(() => ({}))) as T;
  return { status: res.status, data };
}

export async function fetchMyShopProducts(token: string | null): Promise<UgcShopProduct[]> {
  const { status, data } = await api<unknown>(token, "GET", "/api/ugc-ads/products");
  if (status !== 200) throw new Error("ugcAds.loadProductsFailed");
  return normalizeUgcProducts(data);
}

export async function fetchMyUgcAds(token: string | null): Promise<UgcAd[]> {
  const { status, data } = await api<unknown>(token, "GET", "/api/ugc-ads");
  if (status !== 200) throw new Error("ugcAds.loadAdsFailed");
  return normalizeUgcAds(data);
}

export async function generateUgcScript(
  token: string | null,
  input: { productName: string; productBlurb?: string; style: string; keyPoints?: string },
): Promise<UgcScript> {
  const { status, data } = await api<any>(token, "POST", "/api/ugc-ads/script", input);
  const script = status === 200 ? normalizeScript((data as any)?.script) : null;
  if (!script) throw new Error(apiErrorMessage(data, "ugcAds.scriptGenFailed"));
  return script;
}

/* One charged call through the member's confirmed fetch — the World
   station's path (Stack 50 Wave 6 A6-04): the CreditConfirm popup
   shows the seam's price as an override (the station's own rule), the
   confirmed fetch attaches the auth token itself, and a cancel
   resolves null — no request sent, nothing charged. */
async function apiConfirmed<T>(
  path: string,
  body: unknown,
  fetchImpl: FetchImpl,
  confirm: { overrideCost: number; overrideFeature: string },
): Promise<{ status: number; data: T } | null> {
  const init: RequestInit & { overrideCost?: number; overrideFeature?: string } = {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
    ...confirm,
  };
  const res = await fetchImpl(path, init);
  if (res === null) return null; /* member cancelled the spend confirmation */
  const data = (await res.json().catch(() => ({}))) as T;
  return { status: res.status, data };
}

export async function generateUgcPersona(
  token: string | null,
  description: string,
  idempotencyKey: string,
  fetchImpl?: FetchImpl,
): Promise<{ personaUrl: string; creditsUsed: number } | null> {
  const result = fetchImpl
    ? await apiConfirmed<any>("/api/ugc-ads/persona", { description, idempotencyKey }, fetchImpl, {
        overrideCost: UGC_PERSONA_CREDIT_COST,
        overrideFeature: "UGC Creator Persona",
      })
    : await api<any>(token, "POST", "/api/ugc-ads/persona", { description, idempotencyKey });
  if (result === null) return null; /* confirmation declined — nothing charged */
  const { status, data } = result;
  if (status !== 200 || typeof (data as any)?.personaUrl !== "string") {
    throw new Error(apiErrorMessage(data, "ugcAds.personaGenFailed"));
  }
  return { personaUrl: (data as any).personaUrl, creditsUsed: num((data as any).creditsUsed) };
}

export interface CreateUgcAdInput {
  productSource: "shop" | "upload";
  shopProductId?: string;
  productName?: string;
  productBlurb?: string;
  productPriceCents?: number;
  productImageUrl?: string;
  style: string;
  faceImageUrl?: string | null;
  faceKind?: "persona" | "photo";
  script?: UgcScript | null;
  briefId?: string;
}

export async function createUgcAd(token: string | null, input: CreateUgcAdInput): Promise<UgcAd> {
  const { status, data } = await api<any>(token, "POST", "/api/ugc-ads", input);
  const ad = status === 201 ? normalizeUgcAd((data as any)?.ad) : null;
  if (!ad) throw new Error(apiErrorMessage(data, "ugcAds.createAdFailed"));
  return ad;
}

export async function generateUgcAdVideo(
  token: string | null,
  adId: string,
  fetchImpl?: FetchImpl,
): Promise<{ ad: UgcAd; creditsUsed: number; alreadyGenerated: boolean } | null> {
  const path = `/api/ugc-ads/${adId}/generate`;
  const result = fetchImpl
    ? await apiConfirmed<any>(path, {}, fetchImpl, {
        overrideCost: UGC_VIDEO_CREDIT_COST,
        overrideFeature: "UGC Ad Video",
      })
    : await api<any>(token, "POST", path, {});
  if (result === null) return null; /* confirmation declined — nothing charged */
  const { status, data } = result;
  const ad = normalizeUgcAd((data as any)?.ad);
  if (status !== 200 || !ad) {
    throw new Error(apiErrorMessage(data, "ugcAds.videoGenFailed"));
  }
  return { ad, creditsUsed: num((data as any).creditsUsed), alreadyGenerated: (data as any).alreadyGenerated === true };
}

export async function deleteUgcAd(token: string | null, adId: string): Promise<void> {
  const { status, data } = await api<any>(token, "DELETE", `/api/ugc-ads/${adId}`);
  if (status !== 200) throw new Error(apiErrorMessage(data, "ugcAds.deleteAdFailed"));
}

/** Pin a finished ad to the shop product it advertises (0178). The
    server derives the target from the ad record; the returned ad
    carries the confirmed pin state. */
export async function pinUgcAd(token: string | null, adId: string): Promise<UgcAd> {
  const { status, data } = await api<any>(token, "POST", `/api/ugc-ads/${adId}/pin`, {});
  const ad = status === 200 ? normalizeUgcAd((data as any)?.ad) : null;
  if (!ad) throw new Error(apiErrorMessage(data, "ugcAds.pinAdFailed"));
  return ad;
}

export async function unpinUgcAd(token: string | null, adId: string): Promise<UgcAd> {
  const { status, data } = await api<any>(token, "DELETE", `/api/ugc-ads/${adId}/pin`);
  const ad = status === 200 ? normalizeUgcAd((data as any)?.ad) : null;
  if (!ad) throw new Error(apiErrorMessage(data, "ugcAds.unpinAdFailed"));
  return ad;
}

export async function fetchUgcBriefs(
  token: string | null,
  scope: "open" | "posted" | "claimed",
): Promise<UgcBriefPage> {
  const { status, data } = await api<unknown>(token, "GET", `/api/ugc-briefs?scope=${scope}`);
  if (status !== 200) throw new Error("ugcAds.loadBriefsFailed");
  return normalizeUgcBriefs(data);
}

export async function postUgcBrief(
  token: string | null,
  input: { productName: string; details: string; style: string; deadline?: string; productUrl?: string; productImageUrl?: string; priceCents?: number },
): Promise<UgcBrief> {
  const { status, data } = await api<any>(token, "POST", "/api/ugc-briefs", input);
  const brief = status === 201 ? normalizeUgcBrief((data as any)?.brief) : null;
  if (!brief) throw new Error(apiErrorMessage(data, "ugcAds.postBriefGenFailed"));
  return brief;
}

export async function briefAction(
  token: string | null,
  briefId: string,
  action: Exclude<BriefAction, "fund">,
  body?: unknown,
): Promise<UgcBrief> {
  const { status, data } = await api<any>(token, "POST", `/api/ugc-briefs/${briefId}/${action}`, body ?? {});
  const brief = status === 200 ? normalizeUgcBrief((data as any)?.brief) : null;
  if (!brief) throw new Error(apiErrorMessage(data, "ugcAds.briefActionGenFailed"));
  return brief;
}

/* ── Escrow funding client (C-25) ───────────────────────────────────
   The fund call starts (or resumes) the brand's funding checkout.
   Three shapes come back: sandbox (confirm settles it), embedded
   (clientSecret mounts <EmbeddedSessionCheckout> on the board — the
   buyer never leaves the site), or a hosted checkoutUrl (the legacy
   fallback the sponsor rail keeps). */

export interface UgcBriefFundResult {
  sandbox: boolean;
  sessionId: string | null;
  amountCents: number | null;
  checkoutUrl: string | null;
  clientSecret: string | null;
  uiMode: string | null;
}

export function normalizeUgcBriefFundResult(raw: unknown): UgcBriefFundResult | null {
  if (!isRecord(raw)) return null;
  return {
    sandbox: raw.sandbox === true,
    sessionId: strOrNull(raw.sessionId),
    amountCents: numOrNull(raw.amountCents),
    checkoutUrl: strOrNull(raw.checkoutUrl),
    clientSecret: strOrNull(raw.clientSecret),
    uiMode: strOrNull(raw.uiMode),
  };
}

export async function fundUgcBrief(
  token: string | null,
  briefId: string,
  uiMode?: "embedded" | "hosted",
): Promise<UgcBriefFundResult> {
  const { status, data } = await api<any>(token, "POST", `/api/ugc-briefs/${briefId}/fund`, uiMode ? { uiMode } : {});
  const result = status === 200 ? normalizeUgcBriefFundResult(data) : null;
  if (!result) throw new Error(apiErrorMessage(data, "ugcAds.fundGenFailed"));
  return result;
}

/** Sandbox settle (no Stripe keys configured server-side). */
export async function confirmUgcBriefFunding(
  token: string | null,
  briefId: string,
  sessionId: string,
): Promise<UgcBrief> {
  const { status, data } = await api<any>(token, "POST", "/api/ugc-briefs/escrow/confirm", { briefId, sessionId });
  const brief = status === 200 ? normalizeUgcBrief((data as any)?.brief) : null;
  if (!brief) throw new Error(apiErrorMessage(data, "ugcAds.fundConfirmGenFailed"));
  return brief;
}

/** Settle from the payment record after an embedded/hosted return. */
export async function verifyUgcBriefFunding(
  token: string | null,
  briefId: string,
): Promise<{ brief: UgcBrief; duplicate: boolean }> {
  const { status, data } = await api<any>(token, "POST", `/api/ugc-briefs/${briefId}/verify`, {});
  const brief = status === 200 ? normalizeUgcBrief((data as any)?.brief) : null;
  if (!brief) throw new Error(apiErrorMessage(data, "ugcAds.fundVerifyGenFailed"));
  return { brief, duplicate: (data as any)?.duplicate === true };
}

export async function fetchUgcAd(token: string | null, adId: string): Promise<UgcAd> {
  const { status, data } = await api<any>(token, "GET", `/api/ugc-ads/${adId}`);
  const ad = status === 200 ? normalizeUgcAd((data as any)?.ad) : null;
  if (!ad) throw new Error("ugcAds.loadAdFailed");
  return ad;
}

/** Record a share on the shares rail — fired only after a share
    actually completes (the promo-cards pattern). */
export async function recordUgcAdShare(token: string | null, adId: string, channel: string): Promise<void> {
  try {
    await fetch("/api/shares", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        ...(token ? { Authorization: `Bearer ${token}` } : {}),
      },
      body: JSON.stringify({ content_type: "video", content_id: adId, channel }),
    });
  } catch {
    /* tracking never blocks sharing */
  }
}
