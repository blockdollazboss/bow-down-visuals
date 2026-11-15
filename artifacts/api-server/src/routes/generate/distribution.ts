import { Router, raw as expressRaw, type Request, type Response } from "express";
import { randomUUID, createHmac, timingSafeEqual, randomInt } from "crypto";
import { z } from "zod";
import OpenAI from "openai";
import { getOpenAI, getTextModel } from "../../lib/ai-clients";
import { publicApiLimiter } from "../../lib/rate-limit";
import { logger } from "../../lib/logger";
import { isUniqueViolation } from "../../lib/pg-errors";
import { requireAuth } from "../../middlewares/require-auth";
import {
  chargeCredits, refundCredits, OutOfCreditsError,
  buildChargeIdempotencyKey, voidChargeIdempotencyKey,
} from "../../lib/credits";
import {
  findStoredGenerationResult,
  storeGenerationResult,
} from "../../lib/generation-stored-results";
import { db } from "@workspace/db";
import { sql } from "drizzle-orm";
import { sendEmail, emailShellForRecipient, emailButton, escapeHtml, isEmailConfigured, baseUrlForEmail, EMAIL_THEME_COLORS } from "../../lib/email";
import { resolveEmailThemeForRecipient } from "../../lib/email-theme-rotation";
import { mirrorExternalMediaUrl } from "../../lib/mirrorMedia";
import { refreshSupabaseStorageUrlsDeep, refreshSupabaseStorageUrl } from "../../lib/objectStorage";

/* Mirror-on-save (2026-10-13 law): client-supplied release audio/artwork
   is re-hosted into permanent storage at save time (song-library audio is
   already permanent and passes through untouched); reads deep-refresh. */
import {
  getAggregator,
  type AggregatorReleasePayload,
  type PlatformDeliveryStatus,
} from "../../lib/distribution-aggregator";
import { parseSpotifyItem } from "../../lib/distribution-legacy";
import {
  cleanLanguageDestinations,
  cleanTerritoryDestinations,
  normalizeCountryCode,
  resolveSmartlinkDestination,
  sanitizeDestinationMap,
  type DestinationMap,
  type SmartlinkRoutedDestination,
} from "../../lib/smartlink-routing";
import { fanOutToFollowers } from "../../lib/notify-fanout";
import { drizzleSampleClearanceStore, preShipCheck } from "../../lib/sample-clearance";
import { isMissingSchemaError, schemaFallbackAllowed } from "../../lib/pg-errors";
import { APP_PUBLIC_URL, presaveUrl } from "../../lib/presave-url";
import { loadCanonicalCredits } from "../../lib/song-credits-db";
import { publicCreditsDto } from "../../lib/song-credits";

const router = Router();

/* ─── Pricing ──────────────────────────────────────────────────────────────
   AI metadata + AI strategy: 1 credit each (env-overridable). A GPT-6 call
   is a fraction of a cent in provider fees, so 1 credit holds a deep margin
   while staying an impulse buy — and honors the standing rule that every
   AI feature costs a fee. Browsing and release setup are free (pure UI/DB,
   no compute burned).
   Distribution fee: 10 credits per release (env-overridable via
   DISTRIBUTION_RELEASE_CREDITS). This is a service/packaging fee for
   preparing the release package — v1 does NOT submit to Spotify/Apple
   APIs, and the UI says so honestly. */
export const AI_CREDIT_COST = Number(process.env["DISTRIBUTION_AI_CREDIT_COST"]) || 100;
export const DISTRIBUTION_RELEASE_CREDITS =
  Number(process.env["DISTRIBUTION_RELEASE_CREDITS"]) || 1000;

/* ─── Tiered release pricing (v2) ───────────────────────────────────────────
   MARGIN LOGIC (documented assumptions — verify against real aggregator
   invoices; site credits ≈ $0.50 each at current pack pricing):
   - Single 10cr ≈ $5.00 revenue. Too Lost-style aggregators charge roughly
     $0–2 per single submission on volume plans → ~$3–5 gross margin.
   - EP 20cr ≈ $10.00 revenue vs ~$2–3 aggregator cost → ~$7–8 margin.
   - Album 30cr ≈ $15.00 revenue vs ~$3–5 aggregator cost → ~$10–12 margin.
   The fee also covers package validation, artwork QA, ISRC/UPC handling,
   delivery monitoring, and the pre-save/royalty tooling — not just the raw
   aggregator pass-through. Tiers are env-overridable without a redeploy of
   the pricing page (GET /api/distribution/pricing reads these live).
   Annual unlimited ("Distribute Unlimited") is the upsell — its price is
   RULED $399/yr in USD (see ANNUAL_UNLIMITED_PLAN below); it stays listed
   as coming-soon until subscription billing supports purchasing it. */
export const RELEASE_TIER_CREDITS = {
  single: Number(process.env["DISTRIBUTION_SINGLE_CREDITS"]) || DISTRIBUTION_RELEASE_CREDITS,
  ep: Number(process.env["DISTRIBUTION_EP_CREDITS"]) || 2000,
  album: Number(process.env["DISTRIBUTION_ALBUM_CREDITS"]) || 3000,
} as const;
export type ReleaseType = keyof typeof RELEASE_TIER_CREDITS;

/* ★ PRICE RULED BY OWNER (by delegation) 2026-10-27: Distribute Unlimited
   is $399/yr — USD dollars, NOT Visual Bucs. This constant previously
   carried the same number 399 as a VB-credit price (env
   DISTRIBUTION_ANNUAL_CREDITS); the ruling settles the unit: the plan is a
   dollar subscription. Display == rail: GET /api/distribution/pricing
   serves this object and every surface renders from it.
   comingSoon stays HONEST: the price is confirmed, but no purchase rail
   exists yet (subscription billing for this plan is not wired) — nothing
   may present it as buyable until a checkout actually charges $399/yr. */
export const DISTRIBUTE_UNLIMITED_PRICE_USD_PER_YEAR = 399;

export const ANNUAL_UNLIMITED_PLAN = {
  label: "Distribute Unlimited",
  priceUsdPerYear:
    Number(process.env["DISTRIBUTION_ANNUAL_USD_PER_YEAR"]) ||
    DISTRIBUTE_UNLIMITED_PRICE_USD_PER_YEAR,
  currency: "USD",
  blurb:
    "Unlimited singles, EPs, and albums for a year — keep 100% of royalties.",
  comingSoon: true,
};

/* ─── Platforms ────────────────────────────────────────────────────────────
   Keep in sync with the frontend /distribute page. These are the platforms
   a release package is prepared for in v1. Real API delivery is a future
   integration — the platform list here drives the checklist, not fake
   submission confirmations. */
export const DISTRIBUTION_PLATFORMS = [
  "spotify",
  "apple_music",
  "youtube_music",
  "tiktok",
  "instagram",
  "amazon_music",
  "deezer",
  "tidal",
  "correctional",
] as const;
type DistributionPlatform = (typeof DISTRIBUTION_PLATFORMS)[number];

export const PLATFORM_LABEL: Record<DistributionPlatform, string> = {
  spotify: "Spotify",
  apple_music: "Apple Music",
  youtube_music: "YouTube Music",
  tiktok: "TikTok",
  instagram: "Instagram",
  amazon_music: "Amazon Music",
  deezer: "Deezer",
  tidal: "Tidal",
  correctional: "Jails & Prisons",
};

export const RELEASE_STATUSES = ["draft", "packaged"] as const;

/* ─── Schemas ────────────────────────────────────────────────────────────── */

export const metadataSchema = z.object({
  vibe: z.string().min(1, "Describe the song's vibe.").max(500),
  lyrics: z.string().max(4000).optional().default(""),
  artistName: z.string().max(120).optional().default(""),
  workingTitle: z.string().max(200).optional().default(""),
});

export const strategySchema = z.object({
  title: z.string().min(1, "Release title is required.").max(200),
  artistName: z.string().min(1, "Artist name is required.").max(120),
  genreTags: z.array(z.string().max(40)).max(10).optional().default([]),
  releaseDate: z.string().max(20).optional().default(""),
  platforms: z.array(z.enum(DISTRIBUTION_PLATFORMS)).min(1).max(9).optional().default(["spotify"]),
});

export const RELEASE_TYPES = ["single", "ep", "album"] as const;

const trackSchema = z.object({
  title: z.string().min(1, "Track title is required.").max(200),
  isrc: z
    .string()
    .max(20)
    .optional()
    .transform((v) => (v ? v.toUpperCase().replace(/[-\s]/g, "") : v)),
});

/* ISRC: 12 chars — 2 country + 3 registrant + 7 designation (e.g. USABC2412345) */
export function isValidIsrc(v: string | undefined | null): boolean {
  if (!v) return true; // optional
  return /^[A-Z]{2}[A-Z0-9]{3}\d{7}$/.test(v.toUpperCase().replace(/[-\s]/g, ""));
}

/* ─── Release Metadata Manager: barcode helpers ────────────────────────────
   The "generate barcode" helper mints a valid-format UPC-A (12 digits with a
   correct GS1 check digit) that is explicitly labeled INTERNAL — a real,
   store-recognized UPC can only come from a distribution partner. The digits
   are random, never registered with GS1, and must never be presented to a
   store as an official UPC. */

/** GS1 check digit for the first 11 digits of a UPC-A. */
export function upcACheckDigit(first11: string): string {
  const digits = first11.split("").map((d) => Number(d));
  const oddSum = digits.filter((_, i) => i % 2 === 0).reduce((a, b) => a + b, 0);
  const evenSum = digits.filter((_, i) => i % 2 === 1).reduce((a, b) => a + b, 0);
  const total = oddSum * 3 + evenSum;
  return String((10 - (total % 10)) % 10);
}

/** GS1 check digit for the first 12 digits of an EAN-13. */
export function ean13CheckDigit(first12: string): string {
  const digits = first12.split("").map((d) => Number(d));
  const evenSum = digits.filter((_, i) => i % 2 === 1).reduce((a, b) => a + b, 0);
  const oddSum = digits.filter((_, i) => i % 2 === 0).reduce((a, b) => a + b, 0);
  const total = oddSum + evenSum * 3;
  return String((10 - (total % 10)) % 10);
}

/** Mint a valid-format UPC-A placeholder. Prefixed 09 (unassigned GS1 range)
    so it can never collide with a real registered barcode. */
export function generateInternalBarcode(): string {
  let body = "09";
  for (let i = 0; i < 9; i++) body += String(randomInt(0, 10));
  return body + upcACheckDigit(body);
}

/** Validate a manually-entered UPC-A or EAN-13 (digits + correct check digit). */
export function isValidUpc(v: string | undefined | null): boolean {
  if (!v) return true; // optional
  const digits = v.replace(/[-\s]/g, "");
  if (!/^\d+$/.test(digits)) return false;
  if (digits.length === 12) return upcACheckDigit(digits.slice(0, 11)) === digits[11];
  if (digits.length === 13) return ean13CheckDigit(digits.slice(0, 12)) === digits[12];
  return false;
}

const UPC_KINDS = ["internal", "official"] as const;
const TERRITORY_MODES = ["worldwide", "include", "exclude"] as const;

const territoryCodes = z
  .array(z.string().regex(/^[A-Z]{2}$/, "Territory codes must be ISO 3166-1 alpha-2 (e.g. US).").max(2))
  .max(300)
  .optional()
  .default([]);

export const createReleaseSchema = z.object({
  title: z.string().min(1, "Release title is required.").max(200),
  artistName: z.string().min(1, "Artist name is required.").max(120),
  releaseType: z.enum(RELEASE_TYPES).optional().default("single"),
  releaseDate: z.string().max(20).optional().default(""),
  platforms: z.array(z.enum(DISTRIBUTION_PLATFORMS)).max(9).optional().default([]),
  audioUrl: z.string().url("Audio URL must be a valid URL.").max(2000).optional().or(z.literal("")),
  artworkUrl: z.string().url("Artwork URL must be a valid URL.").max(2000).optional().or(z.literal("")),
  /* Optional link into the user's song library — server verifies ownership
     and prefills audioUrl from the song when none is given. */
  songId: z.string().uuid("Song id must be a valid UUID.").optional(),
  /* The song's lyrics (0142, DE-9): stored on the linked songs row and
     mirrored into the release metadata; the wizard no longer treats
     lyrics as release-only scratch. */
  lyrics: z.string().max(10000).optional(),
  /* Release-level track listing. single → exactly 1, EP → 2–6, album → 7–30. */
  tracks: z.array(trackSchema).max(30).optional().default([]),
  isrc: z.string().max(20).optional().transform((v) => (v ? v.toUpperCase().replace(/[-\s]/g, "") : v)),
  genre: z.string().max(80).optional().default(""),
  explicit: z.boolean().optional().default(false),
  /* The creator must actively declare clean vs explicit — never defaulted silently. */
  explicitDeclared: z.boolean().optional().default(false),
  upc: z.string().max(20).optional().default(""),
  /* 'internal' = placeholder minted by the barcode helper; 'official' = a
     real UPC assigned via a distribution partner. Honesty: the UI must say
     so, and generated barcodes are always stored as internal. */
  upcKind: z.enum(UPC_KINDS).optional().default("internal"),
  label: z.string().max(120).optional().default(""),
  /* Custom label name / imprint (DistroKid-style). */
  labelImprint: z.string().max(120).optional().default(""),
  copyrightLine: z.string().max(200).optional().default(""),
  /* © and ℗ lines, separately editable; UI auto-suggests from label + year. */
  copyrightCLine: z.string().max(200).optional().default(""),
  copyrightPLine: z.string().max(200).optional().default(""),
  /* Subgenre alongside the primary genre. */
  subgenre: z.string().max(80).optional().default(""),
  /* Original (first) release date and preorder on-sale date. */
  originalReleaseDate: z.string().max(20).optional().default(""),
  preorderDate: z.string().max(20).optional().default(""),
  territoriesMode: z.enum(TERRITORY_MODES).optional().default("worldwide"),
  territories: territoryCodes,
  metadata: z.record(z.string(), z.unknown()).optional(),
  strategy: z.record(z.string(), z.unknown()).optional(),
});

const updateReleaseSchema = createReleaseSchema.partial();

/* ─── Helpers ────────────────────────────────────────────────────────────── */

/* CA-2: chargeOr402 now threads the caller's idempotency key into the
   charge and returns its failure as an outcome value instead of
   writing the response itself — so both AI handlers can run it inside
   the in-flight twin map (below) and answer exactly once. Response
   bodies are byte-identical to the pre-CA-2 res writes. ONLY the two
   AI callers (metadata + strategy) use this helper; the release-submit
   charge further down is a separate, already-guarded path and is not
   touched. */
type ChargeOr402Result =
  | { ok: true; creditsRemaining: number }
  | { ok: false; status: number; body: Record<string, unknown> };

async function chargeOr402(
  req: Request,
  cost: number,
  action: string,
  actionLabel: string,
  idempotencyKey: string,
): Promise<ChargeOr402Result> {
  const balance = (req as Request & { userCredits?: number }).userCredits ?? 0;
  if (balance < cost) {
    return {
      ok: false,
      status: 402,
      body: {
        error: "out_of_credits",
        message: `You're out of Visual Bucs — top up to ${action}.`,
      },
    };
  }
  try {
    const creditsRemaining = await chargeCredits(
      (req as Request & { userId?: string }).userId!,
      cost,
      { action: actionLabel },
      { idempotencyKey },
    );
    return { ok: true, creditsRemaining };
  } catch (err) {
    if (err instanceof OutOfCreditsError) {
      return {
        ok: false,
        status: 402,
        body: {
          error: "out_of_credits",
          message: `You're out of Visual Bucs — top up to ${action}.`,
        },
      };
    }
    throw err;
  }
}

/* ─── CA-2 replay plumbing (AI metadata + AI strategy only) ───────────
   One helper serves TWO products at the same price, so each product
   gets its OWN scope/rail and its intent carries the product name plus
   that product's inputs. The durable stored result is checked per
   handler before any funding; an in-flight twin map closes the
   concurrent window (two identical simultaneous POSTs share ONE run —
   one charge, one provider call). */
interface DistributionOutcome {
  status: number;
  body: Record<string, unknown>;
}

const distributionInFlight = new Map<string, Promise<DistributionOutcome>>();

async function runDistributionOnce(
  idempotencyKey: string,
  work: () => Promise<DistributionOutcome>,
): Promise<DistributionOutcome & { replayed: boolean }> {
  const pending = distributionInFlight.get(idempotencyKey);
  if (pending) {
    const twin = await pending.catch(() => null);
    if (twin && twin.status === 200) return { ...twin, replayed: true };
    /* The twin failed (refunded + key voided) — run this request fresh. */
  }
  const run = work();
  distributionInFlight.set(idempotencyKey, run);
  try {
    const outcome = await run;
    return { ...outcome, replayed: false };
  } finally {
    if (distributionInFlight.get(idempotencyKey) === run) {
      distributionInFlight.delete(idempotencyKey);
    }
  }
}

/** Answer an AI outcome: a fresh success is stored BEFORE it is sent;
    a replay serves the stored / twin body verbatim + replayed: true. */
async function answerDistribution(
  res: Response,
  rail: string,
  idempotencyKey: string,
  userId: string,
  outcome: DistributionOutcome & { replayed: boolean },
): Promise<void> {
  const { status, body, replayed } = outcome;
  if (status === 200) {
    if (replayed) {
      res.json({ ...body, replayed: true });
      return;
    }
    await storeGenerationResult(rail, idempotencyKey, userId, body);
    res.json(body);
    return;
  }
  res.status(status).json(body);
}

/** Refund a failed AI charge, then VOID its idempotency key — only
    when the refund actually landed (a failed refund is logged exactly
    as before and leaves the key standing for reconciliation). */
async function refundAiCharge(
  userId: string,
  cost: number,
  actionLabel: string,
  idempotencyKey: string,
  logLabel: string,
): Promise<void> {
  let refunded = true;
  try {
    await refundCredits(userId, cost, { action: `${actionLabel} — Refund (provider failed)` });
  } catch (refundErr) {
    refunded = false;
    logger.error({ err: refundErr }, `[distribution] ${logLabel} refund failed`);
  }
  if (refunded) {
    await voidChargeIdempotencyKey(idempotencyKey);
  }
}

/* DB rows come back from raw SQL (the pg-mem-safe pattern used by
   locations.ts — drizzle's query builder emits DEFAULT/rowMode constructs
   pg-mem can't execute). */
interface ReleaseRow {
  id: string;
  user_id: string;
  title: string;
  artist_name: string;
  release_date: string | null;
  platforms: string[] | null;
  audio_url: string | null;
  artwork_url: string | null;
  metadata: Record<string, unknown> | null;
  strategy: Record<string, unknown> | null;
  status: string;
  credits_charged: number;
  created_at: string;
  updated_at: string;
  release_type: string | null;
  isrc: string | null;
  genre: string | null;
  explicit: boolean | null;
  explicit_declared: boolean | null;
  upc: string | null;
  upc_kind: string | null;
  label: string | null;
  label_imprint: string | null;
  copyright_line: string | null;
  copyright_c_line: string | null;
  copyright_p_line: string | null;
  subgenre: string | null;
  original_release_date: string | null;
  preorder_date: string | null;
  territories_mode: string | null;
  territories: string[] | null;
  song_id: string | null;
  tracks: Array<{ title: string; isrc?: string }> | null;
  aggregator: string | null;
  aggregator_release_id: string | null;
  platform_statuses: Array<{ platform: string; status: string; detail?: string; updatedAt: string }> | null;
  presave_slug: string | null;
  presave_headline?: string | null;
  presave_platform_links?: Record<string, string> | null;
  presave_bonus_url?: string | null;
  /* Retargeting pixels (migration 0187) */
  meta_pixel_id?: string | null;
  tiktok_pixel_id?: string | null;
  google_tag_id?: string | null;
  split_share_slug: string | null;
}

export interface ChecklistItem {
  key: string;
  label: string;
  ok: boolean;
  hint: string;
}

/* Canonical collaborator roles for a split agreement (DistroKid parity). */
export const SPLIT_ROLES = ["artist", "producer", "writer", "featured"] as const;

export interface RoyaltySplit {
  id?: string;
  name: string;
  role?: string;
  email?: string | null;
  inviteStatus?: string;
  share: number;
  agreementVersion?: number;
  effectiveFrom?: string;
}

const RELEASE_COLUMNS = sql`
  id, user_id, title, artist_name, release_date, platforms,
  audio_url, artwork_url, metadata, strategy, status,
  credits_charged, created_at, updated_at,
  release_type, isrc, genre, explicit, explicit_declared,
  upc, upc_kind, label, label_imprint, copyright_line, copyright_c_line, copyright_p_line,
  subgenre, original_release_date, preorder_date, territories_mode, territories,
  song_id, tracks,
  aggregator, aggregator_release_id, platform_statuses, presave_slug, split_share_slug
`;

function rowToRelease(row: ReleaseRow, splits: RoyaltySplit[] = []) {
  const releaseType = (["single", "ep", "album"] as const).includes(row.release_type as ReleaseType)
    ? (row.release_type as ReleaseType)
    : "single";
  return {
    id: row.id,
    title: row.title,
    artistName: row.artist_name,
    releaseType,
    releaseDate: row.release_date,
    platforms: row.platforms ?? [],
    audioUrl: row.audio_url,
    artworkUrl: row.artwork_url,
    metadata: row.metadata,
    strategy: row.strategy,
    status: row.status,
    creditsCharged: row.credits_charged,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    isrc: row.isrc,
    genre: row.genre,
    explicit: row.explicit ?? false,
    explicitDeclared: row.explicit_declared ?? false,
    upc: row.upc,
    upcKind: (["internal", "official"] as const).includes(row.upc_kind as "internal")
      ? (row.upc_kind as "internal" | "official")
      : "internal",
    label: row.label,
    labelImprint: row.label_imprint,
    copyrightLine: row.copyright_line,
    copyrightCLine: row.copyright_c_line,
    copyrightPLine: row.copyright_p_line,
    subgenre: row.subgenre,
    originalReleaseDate: row.original_release_date,
    preorderDate: row.preorder_date,
    territoriesMode: (["worldwide", "include", "exclude"] as const).includes(row.territories_mode as "worldwide")
      ? (row.territories_mode as "worldwide" | "include" | "exclude")
      : "worldwide",
    territories: row.territories ?? [],
    songId: row.song_id,
    tracks: row.tracks ?? [],
    aggregator: row.aggregator ?? "none",
    aggregatorReleaseId: row.aggregator_release_id,
    platformStatuses: row.platform_statuses ?? [],
    presaveSlug: row.presave_slug,
    splitShareSlug: row.split_share_slug,
    royaltySplits: splits,
    checklist: buildChecklist(row),
  };
}

/* ─── Release checklist (server-side, the same rules the submit endpoint
   enforces) ───────────────────────────────────────────────────────────── */
export function buildChecklist(row: ReleaseRow): ChecklistItem[] {
  const tracks = row.tracks ?? [];
  const releaseType = (["single", "ep", "album"] as const).includes(row.release_type as ReleaseType)
    ? (row.release_type as ReleaseType)
    : "single";
  const trackRange: Record<ReleaseType, [number, number]> = {
    single: [1, 1],
    ep: [2, 6],
    album: [7, 30],
  };
  const [tMin, tMax] = trackRange[releaseType];

  const dateOk = (() => {
    if (!row.release_date) return false;
    const d = new Date(`${row.release_date}T00:00:00Z`);
    if (Number.isNaN(d.getTime())) return false;
    const daysOut = (d.getTime() - Date.now()) / 86_400_000;
    return daysOut >= 7;
  })();
  const dateHint = (() => {
    if (!row.release_date) return "Pick a release date — platforms need at least 7 days lead time.";
    const d = new Date(`${row.release_date}T00:00:00Z`);
    if (Number.isNaN(d.getTime())) return "Use YYYY-MM-DD format.";
    const daysOut = (d.getTime() - Date.now()) / 86_400_000;
    if (daysOut < 7) return "Too soon — platforms need at least 7 days lead time.";
    if (daysOut < 21) return "OK, but 3+ weeks gives playlist pitching a real shot.";
    return "Healthy lead time for playlist pitching.";
  })();

  const badIsrcs = tracks.filter((t) => !isValidIsrc(t.isrc)).length + (isValidIsrc(row.isrc) ? 0 : 1);

  return [
    {
      key: "title",
      label: "Release title",
      ok: row.title.trim().length >= 3,
      hint: "At least 3 characters — this is what fans search for.",
    },
    {
      key: "artist",
      label: "Artist name",
      ok: row.artist_name.trim().length >= 2,
      hint: "Must match your artist profile exactly across releases.",
    },
    {
      key: "audio",
      label: "Master audio",
      ok: Boolean(row.audio_url),
      hint: "Upload or pick a song from your library — WAV/MP3, final master.",
    },
    {
      key: "artwork",
      label: "Cover art",
      ok: Boolean(row.artwork_url),
      hint: "3000×3000px JPG/PNG, no blurry screenshots.",
    },
    {
      key: "releaseDate",
      label: "Release date",
      ok: dateOk,
      hint: dateHint,
    },
    {
      key: "platforms",
      label: "Platforms",
      ok: (row.platforms ?? []).length >= 1,
      hint: "Pick at least one platform to deliver to.",
    },
    {
      key: "explicit",
      label: "Explicit declaration",
      ok: Boolean(row.explicit_declared),
      hint: "You must declare clean or explicit — platforms reject undeclared releases.",
    },
    {
      key: "genre",
      label: "Genre",
      ok: Boolean(row.genre && row.genre.trim()),
      hint: "Primary genre drives playlist and radio placement.",
    },
    {
      key: "tracks",
      label: `Track listing (${releaseType === "single" ? "1 track" : releaseType === "ep" ? "2–6 tracks" : "7–30 tracks"})`,
      ok: tracks.length >= tMin && tracks.length <= tMax && tracks.every((t) => t.title.trim().length > 0),
      hint:
        releaseType === "single"
          ? "A single needs exactly 1 track."
          : releaseType === "ep"
            ? "An EP needs 2–6 tracks."
            : "An album needs 7–30 tracks.",
    },
    {
      key: "isrc",
      label: "ISRC codes",
      ok: badIsrcs === 0,
      hint: "Optional, but recommended — 12 characters (e.g. USABC2412345). We assign one if you skip it.",
    },
  ];
}

export function checklistPasses(checklist: ChecklistItem[]): boolean {
  return checklist.every((c) => c.ok);
}

/* ─── AI: release metadata generator ───────────────────────────────────────
   POST /api/distribution/metadata { vibe, lyrics?, artistName?, workingTitle? }
   → 200 { titleOptions[], description, genreTags[], creditsUsed, creditsRemaining }
   Paid: 1 credit. Charged BEFORE the model call; refunded if the provider
   call fails (the creator got nothing, so they keep their credit). */
router.post("/distribution/metadata", requireAuth, publicApiLimiter, async (req, res) => {
  const parsed = metadataSchema.safeParse(req.body ?? {});
  if (!parsed.success) {
    res.status(400).json({
      error: "Invalid metadata request.",
      details: parsed.error.issues.map((i) => ({ field: i.path.join("."), message: i.message })),
    });
    return;
  }
  const { vibe, lyrics, artistName, workingTitle } = parsed.data;

  /* Idempotency (CA-2): server-derived key on EVERY call — the schema
     accepts no client key, so the intent hash IS the key. The intent
     names the PRODUCT (metadata) plus its inputs: the shared
     chargeOr402 helper also serves strategy, and their keys must
     never collide. */
  const idempotencyKey = buildChargeIdempotencyKey("distribution-ai-metadata", req.userId!, undefined, {
    product: "metadata",
    vibe,
    lyrics,
    artistName,
    workingTitle,
  });

  /* Stored-result pre-check BEFORE any funding. */
  const storedResult = await findStoredGenerationResult("distribution-ai-metadata", idempotencyKey, req.userId!);
  if (storedResult) {
    res.json({ ...storedResult, replayed: true });
    return;
  }

  const outcome = await runDistributionOnce(idempotencyKey, async (): Promise<DistributionOutcome> => {
    const charged = await chargeOr402(req, AI_CREDIT_COST, "generate release metadata", "Distribution AI Metadata", idempotencyKey);
    if (!charged.ok) return { status: charged.status, body: charged.body };
    const creditsRemaining = charged.creditsRemaining;

    try {
    const completion = await getOpenAI().chat.completions.create({
      model: getTextModel(),
      messages: [
        {
          role: "system",
          content:
            `You are a music-marketing copywriter for independent artists. ` +
            `Given a song's vibe (and optional lyrics / artist name / working title), ` +
            `you produce a streaming-ready metadata package as JSON. ` +
            `Title options: 5 distinct, memorable, streaming-friendly titles — no ` +
            `generic filler like "Untitled Track". Description: a 2-3 sentence ` +
            `artist-bio-style blurb for the release page, written in third person ` +
            `when an artist name is given. Genre tags: 3-6 specific tags ` +
            `(e.g. "alt-R&B", "phonk", "afrobeats" — never just "pop"). ` +
            `Keep everything clean and platform-safe (no slurs, no explicit ` +
            `content in titles). Return ONLY JSON: ` +
            `{"titleOptions": ["...", ...], "description": "...", "genreTags": ["...", ...]}`,
        },
        {
          role: "user",
          content:
            `Write my release metadata.\n` +
            `Vibe: ${vibe.trim()}\n` +
            (workingTitle.trim() ? `Working title: ${workingTitle.trim()}\n` : "") +
            (artistName.trim() ? `Artist: ${artistName.trim()}\n` : "") +
            (lyrics.trim() ? `Lyrics (excerpt):\n${lyrics.trim().slice(0, 4000)}` : `No lyrics provided.`),
        },
      ],
      response_format: { type: "json_object" },
      /* GPT-6 rejects max_tokens — max_completion_tokens is the correct param. */
      max_completion_tokens: 1200,
    });

    const raw = completion.choices[0]?.message?.content ?? "{}";
    let titleOptions: string[] = [];
    let description = "";
    let genreTags: string[] = [];
    try {
      const j = JSON.parse(raw) as Record<string, unknown>;
      if (Array.isArray(j["titleOptions"])) {
        titleOptions = j["titleOptions"]
          .filter((t): t is string => typeof t === "string" && t.trim().length > 0)
          .map((t) => t.trim())
          .slice(0, 5);
      }
      if (typeof j["description"] === "string") description = j["description"].trim();
      if (Array.isArray(j["genreTags"])) {
        genreTags = j["genreTags"]
          .filter((t): t is string => typeof t === "string" && t.trim().length > 0)
          .map((t) => t.trim())
          .slice(0, 6);
      }
    } catch {
      /* fall through to the empty check below */
    }
    if (titleOptions.length === 0 || !description || genreTags.length === 0) {
      throw new Error("Model returned no usable metadata");
    }

    return {
      status: 200,
      body: { titleOptions, description, genreTags, creditsUsed: AI_CREDIT_COST, creditsRemaining },
    };
    } catch (err) {
      /* Provider failed after the charge — refund so the creator pays only for
         metadata they actually received. Refund landed → key voided. */
      await refundAiCharge(req.userId!, AI_CREDIT_COST, "Distribution AI Metadata", idempotencyKey, "metadata");
      if (err instanceof OpenAI.APIError && (err.status === 429 || err.code === "insufficient_quota")) {
        logger.warn({ err }, "[distribution] OpenAI rate limit / quota");
        return { status: 503, body: { error: "The studio is catching its breath — try again in a moment." } };
      }
      logger.error({ err }, "[distribution] metadata generation failed");
      return { status: 502, body: { error: "Metadata generation hiccupped — your Visual Buc was refunded, try again." } };
    }
  });

  await answerDistribution(res, "distribution-ai-metadata", idempotencyKey, req.userId!, outcome);
});

/* ─── AI: pre-release strategy ─────────────────────────────────────────────
   POST /api/distribution/strategy { title, artistName, genreTags?, releaseDate?, platforms? }
   → 200 { timing, promoPlan[], checklist[], creditsUsed, creditsRemaining }
   Paid: 1 credit, same charge-then-refund-on-failure pattern. */
router.post("/distribution/strategy", requireAuth, publicApiLimiter, async (req, res) => {
  const parsed = strategySchema.safeParse(req.body ?? {});
  if (!parsed.success) {
    res.status(400).json({
      error: "Invalid strategy request.",
      details: parsed.error.issues.map((i) => ({ field: i.path.join("."), message: i.message })),
    });
    return;
  }
  const { title, artistName, genreTags, releaseDate, platforms } = parsed.data;

  /* Idempotency (CA-2): same shape as /distribution/metadata above —
     own scope/rail, intent names the PRODUCT (strategy) + its inputs. */
  const idempotencyKey = buildChargeIdempotencyKey("distribution-ai-strategy", req.userId!, undefined, {
    product: "strategy",
    title,
    artistName,
    genreTags,
    releaseDate,
    platforms,
  });

  /* Stored-result pre-check BEFORE any funding. */
  const storedResult = await findStoredGenerationResult("distribution-ai-strategy", idempotencyKey, req.userId!);
  if (storedResult) {
    res.json({ ...storedResult, replayed: true });
    return;
  }

  const outcome = await runDistributionOnce(idempotencyKey, async (): Promise<DistributionOutcome> => {
    const charged = await chargeOr402(req, AI_CREDIT_COST, "generate a release strategy", "Distribution AI Strategy", idempotencyKey);
    if (!charged.ok) return { status: charged.status, body: charged.body };
    const creditsRemaining = charged.creditsRemaining;

    try {
    const completion = await getOpenAI().chat.completions.create({
      model: getTextModel(),
      messages: [
        {
          role: "system",
          content:
            `You are a release strategist for independent musicians. Given a ` +
            `release's title, artist, genres, target date, and platforms, you ` +
            `produce a practical pre-release plan as JSON. Timing: one paragraph ` +
            `on WHEN to release (day-of-week logic, lead time for pitching, ` +
            `how far out the date should be — be specific, not vague). ` +
            `Promo plan: 5 concrete actions for the 2 weeks before release, ` +
            `each one sentence, ordered by impact. Checklist: 6 must-do items ` +
            `before the release goes live (artwork specs, metadata, pre-saves, ` +
            `etc.), each one sentence. No hype, no guarantees of virality — ` +
            `honest, actionable advice. Return ONLY JSON: ` +
            `{"timing": "...", "promoPlan": ["...", ...], "checklist": ["...", ...]}`,
        },
        {
          role: "user",
          content:
            `Build my pre-release strategy.\n` +
            `Title: ${title.trim()}\n` +
            `Artist: ${artistName.trim()}\n` +
            (genreTags.length ? `Genres: ${genreTags.join(", ")}\n` : "") +
            (releaseDate.trim() ? `Target date: ${releaseDate.trim()}\n` : `No target date set yet.\n`) +
            `Platforms: ${platforms.map((p) => PLATFORM_LABEL[p]).join(", ")}`,
        },
      ],
      response_format: { type: "json_object" },
      max_completion_tokens: 1500,
    });

    const raw = completion.choices[0]?.message?.content ?? "{}";
    let timing = "";
    let promoPlan: string[] = [];
    let checklist: string[] = [];
    try {
      const j = JSON.parse(raw) as Record<string, unknown>;
      if (typeof j["timing"] === "string") timing = j["timing"].trim();
      const strArr = (v: unknown, n: number) =>
        Array.isArray(v)
          ? v.filter((s): s is string => typeof s === "string" && s.trim().length > 0).map((s) => s.trim()).slice(0, n)
          : [];
      promoPlan = strArr(j["promoPlan"], 5);
      checklist = strArr(j["checklist"], 6);
    } catch {
      /* fall through to the empty check below */
    }
    if (!timing || promoPlan.length === 0 || checklist.length === 0) {
      throw new Error("Model returned no usable strategy");
    }

    return {
      status: 200,
      body: { timing, promoPlan, checklist, creditsUsed: AI_CREDIT_COST, creditsRemaining },
    };
    } catch (err) {
      /* Refund landed → key voided (refundAiCharge). */
      await refundAiCharge(req.userId!, AI_CREDIT_COST, "Distribution AI Strategy", idempotencyKey, "strategy");
      if (err instanceof OpenAI.APIError && (err.status === 429 || err.code === "insufficient_quota")) {
        logger.warn({ err }, "[distribution] OpenAI rate limit / quota");
        return { status: 503, body: { error: "The studio is catching its breath — try again in a moment." } };
      }
      logger.error({ err }, "[distribution] strategy generation failed");
      return { status: 502, body: { error: "Strategy generation hiccupped — your Visual Buc was refunded, try again." } };
    }
  });

  await answerDistribution(res, "distribution-ai-strategy", idempotencyKey, req.userId!, outcome);
});

/* Load royalty splits for a release (newest table — may not exist in old test DDLs). */
/* Load the ACTIVE royalty splits for a release (the newest agreement
   version — older versions stay in the ledger as history). */
async function loadSplits(releaseId: string, userId: string): Promise<RoyaltySplit[]> {
  try {
    const result = await db.execute(sql`
      SELECT id, payee_name, role, payee_email, invite_status, share_pct,
             agreement_version, effective_from
      FROM distribution_royalty_splits
      WHERE release_id = ${releaseId} AND user_id = ${userId} AND superseded_at IS NULL
      ORDER BY share_pct DESC
    `);
    return (
      result.rows as Array<{
        id: string; payee_name: string; role: string | null; payee_email: string | null;
        invite_status: string | null; share_pct: string; agreement_version: number | null;
        effective_from: string | null;
      }>
    ).map((r) => ({
      id: r.id,
      name: r.payee_name,
      role: r.role ?? undefined,
      email: r.payee_email ?? null,
      inviteStatus: r.invite_status ?? "not_invited",
      share: Number(r.share_pct),
      agreementVersion: Number(r.agreement_version ?? 1),
      effectiveFrom: r.effective_from ?? undefined,
    }));
  } catch {
    /* Table missing (older installs) — splits are optional. */
    return [];
  }
}

/* ─── Releases (free — pure UI/DB, no compute) ──────────────────────────── */

/* POST /api/distribution/releases — create a release draft (free) */
router.post("/distribution/releases", requireAuth, async (req, res) => {
  const parsed = createReleaseSchema.safeParse(req.body ?? {});
  if (!parsed.success) {
    res.status(400).json({
      error: "Invalid release.",
      details: parsed.error.issues.map((i) => ({ field: i.path.join("."), message: i.message })),
    });
    return;
  }
  const d = parsed.data;
  if (d.isrc && !isValidIsrc(d.isrc)) {
    res.status(400).json({ error: "Release ISRC looks invalid — 12 characters, e.g. USABC2412345." });
    return;
  }
  for (const t of d.tracks) {
    if (t.isrc && !isValidIsrc(t.isrc)) {
      res.status(400).json({ error: `Track "${t.title}" has an invalid ISRC — 12 characters, e.g. USABC2412345.` });
      return;
    }
  }
  if (d.upc && !isValidUpc(d.upc)) {
    res.status(400).json({ error: "That UPC/EAN looks invalid — 12-digit UPC-A or 13-digit EAN with a valid check digit." });
    return;
  }
  try {
    /* Song-library link: verify ownership, prefill audio when not given. */
    let audioUrl = d.audioUrl?.trim() || null;
    let songId: string | null = null;
    let songMeta: { genre: string | null; isrc: string | null; lyrics: string | null; cover_art_url: string | null } | null = null;
    if (d.songId) {
      const songResult = await db.execute(sql`
        SELECT id, audio_url, genre, isrc, lyrics, cover_art_url FROM songs WHERE id = ${d.songId} AND user_id = ${req.userId!} LIMIT 1
      `);
      const song = songResult.rows[0] as unknown as {
        id: string; audio_url: string;
        genre: string | null; isrc: string | null; lyrics: string | null; cover_art_url: string | null;
      } | undefined;
      if (!song) {
        res.status(400).json({ error: "That song isn't in your library." });
        return;
      }
      songId = song.id;
      songMeta = { genre: song.genre, isrc: song.isrc, lyrics: song.lyrics, cover_art_url: song.cover_art_url };
      if (!audioUrl) audioUrl = song.audio_url;
    }
    if (audioUrl) {
      audioUrl = (await mirrorExternalMediaUrl(audioUrl, { kind: "audio", ownerKey: req.userId! })) ?? audioUrl;
    }
    /* Release metadata lives on the song (0142, DE-9): values the wizard
       supplied win; anything left blank is prefilled from the song. */
    const genre = d.genre?.trim() || songMeta?.genre || null;
    const isrc = d.isrc || songMeta?.isrc || null;
    const lyrics = d.lyrics?.trim() || songMeta?.lyrics || null;
    const artworkInput = d.artworkUrl?.trim() || songMeta?.cover_art_url || "";
    const artworkUrl = artworkInput
      ? ((await mirrorExternalMediaUrl(artworkInput, { kind: "image", ownerKey: req.userId! })) ?? artworkInput)
      : null;
    const metadata: Record<string, unknown> = {
      ...(d.metadata ?? {}),
      ...(lyrics ? { lyrics } : {}),
    };
    const id = randomUUID();
    const result = await db.execute(sql`
      INSERT INTO distribution_releases
        (id, user_id, title, artist_name, release_type, release_date, platforms,
         audio_url, artwork_url, song_id, tracks, isrc, genre, explicit,
         explicit_declared, upc, upc_kind, label, label_imprint, copyright_line,
         copyright_c_line, copyright_p_line, subgenre, original_release_date,
         preorder_date, territories_mode, territories,
         metadata, strategy, status, credits_charged)
      VALUES (
        ${id}, ${req.userId!}, ${d.title.trim()}, ${d.artistName.trim()}, ${d.releaseType},
        ${d.releaseDate?.trim() || null}, ${JSON.stringify(d.platforms ?? [])}::jsonb,
        ${audioUrl}, ${artworkUrl}, ${songId},
        ${JSON.stringify(d.tracks ?? [])}::jsonb,
        ${isrc}, ${genre}, ${d.explicit}, ${d.explicitDeclared},
        ${d.upc?.trim() || null}, ${d.upcKind ?? "internal"},
        ${d.label?.trim() || null}, ${d.labelImprint?.trim() || null},
        ${d.copyrightLine?.trim() || null}, ${d.copyrightCLine?.trim() || null},
        ${d.copyrightPLine?.trim() || null}, ${d.subgenre?.trim() || null},
        ${d.originalReleaseDate?.trim() || null}, ${d.preorderDate?.trim() || null},
        ${d.territoriesMode ?? "worldwide"}, ${JSON.stringify(d.territories ?? [])}::jsonb,
        ${Object.keys(metadata).length > 0 ? JSON.stringify(metadata) : null}::jsonb,
        ${d.strategy ? JSON.stringify(d.strategy) : null}::jsonb,
        'draft', 0
      )
      RETURNING ${RELEASE_COLUMNS}
    `);
    /* Write the final metadata back to the song so the NEXT release (and
       every other surface) reads it from the song, not from scratch. */
    if (songId) {
      await syncSongReleaseMetadata(req.userId!, songId, { genre, isrc, lyrics, coverArtUrl: artworkUrl });
    }
    res.status(201).json(await refreshSupabaseStorageUrlsDeep({ release: rowToRelease(result.rows[0] as unknown as ReleaseRow) }));
  } catch (err) {
    logger.error({ err }, "[distribution] create release failed");
    res.status(500).json({ error: "Couldn't save the release — try again." });
  }
});

/* GET /api/distribution/releases — list the creator's releases (free) */
router.get("/distribution/releases", requireAuth, async (req, res) => {
  try {
    const result = await db.execute(sql`
      SELECT ${RELEASE_COLUMNS}
      FROM distribution_releases
      WHERE user_id = ${req.userId!}
      ORDER BY created_at DESC
      LIMIT 200
    `);
    res.json(await refreshSupabaseStorageUrlsDeep({ releases: (result.rows as unknown as ReleaseRow[]).map((r) => rowToRelease(r)) }));
  } catch (err) {
    logger.error({ err }, "[distribution] list releases failed");
    res.status(500).json({ error: "Couldn't load releases — try again." });
  }
});

/* ── Song-library metadata sync (0142, DE-9) ──────────────────────────────
   The songs row is the ONE place release metadata lives (migration 0142
   added lyrics / genre / isrc / cover_art_url to songs). Creating or
   updating a release linked to a library song writes the metadata back
   to the song, and creating a release prefills from whatever the song
   already knows — the wizard stops re-collecting it per release.
   Non-empty values only: a blank release field never erases what the
   song knows. Best-effort: a sync failure never fails the release. */
interface SongReleaseMetadata {
  genre?: string | null;
  isrc?: string | null;
  lyrics?: string | null;
  coverArtUrl?: string | null;
}

async function syncSongReleaseMetadata(userId: string, songId: string, fields: SongReleaseMetadata): Promise<void> {
  const sets = [];
  if (fields.genre?.trim()) sets.push(sql`genre = ${fields.genre.trim()}`);
  if (fields.isrc?.trim()) sets.push(sql`isrc = ${fields.isrc.trim()}`);
  if (fields.lyrics?.trim()) sets.push(sql`lyrics = ${fields.lyrics.trim()}`);
  if (fields.coverArtUrl?.trim()) sets.push(sql`cover_art_url = ${fields.coverArtUrl.trim()}`);
  if (sets.length === 0) return;
  try {
    await db.execute(sql`
      UPDATE songs SET ${sql.join(sets, sql`, `)}
      WHERE id = ${songId} AND user_id = ${userId}
    `);
  } catch (err) {
    logger.warn({ err, songId }, "[distribution] song metadata sync failed (release unaffected)");
  }
}

function releaseId(req: Request): string {
  const id = req.params.id;
  return Array.isArray(id) ? id[0] ?? "" : id ?? "";
}

async function getOwnedRelease(id: string, userId: string): Promise<ReleaseRow | null> {
  const result = await db.execute(sql`
    SELECT ${RELEASE_COLUMNS}
    FROM distribution_releases
    WHERE id = ${id} AND user_id = ${userId}
    LIMIT 1
  `);
  return (result.rows[0] as unknown as ReleaseRow) ?? null;
}

/* GET /api/distribution/releases/:id — release detail (free, with splits) */
router.get("/distribution/releases/:id", requireAuth, async (req, res) => {
  try {
    const row = await getOwnedRelease(releaseId(req), req.userId!);
    if (!row) {
      res.status(404).json({ error: "Release not found." });
      return;
    }
    const splits = await loadSplits(row.id, req.userId!);
    res.json(await refreshSupabaseStorageUrlsDeep({ release: rowToRelease(row, splits) }));
  } catch (err) {
    logger.error({ err }, "[distribution] get release failed");
    res.status(500).json({ error: "Couldn't load the release — try again." });
  }
});

/* PATCH /api/distribution/releases/:id — update a draft (free).
   Packaged releases are locked — the package was already paid for. */
router.patch("/distribution/releases/:id", requireAuth, async (req, res) => {
  const parsed = updateReleaseSchema.safeParse(req.body ?? {});
  if (!parsed.success) {
    res.status(400).json({
      error: "Invalid release update.",
      details: parsed.error.issues.map((i) => ({ field: i.path.join("."), message: i.message })),
    });
    return;
  }
  try {
    const existing = await getOwnedRelease(releaseId(req), req.userId!);
    if (!existing) {
      res.status(404).json({ error: "Release not found." });
      return;
    }
    if (existing.status !== "draft") {
      res.status(409).json({ error: "This release is already packaged — create a new release to change it." });
      return;
    }
    const d = parsed.data;
    if (d.isrc !== undefined && d.isrc && !isValidIsrc(d.isrc)) {
      res.status(400).json({ error: "Release ISRC looks invalid — 12 characters, e.g. USABC2412345." });
      return;
    }
    if (d.upc !== undefined && d.upc && !isValidUpc(d.upc)) {
      res.status(400).json({ error: "That UPC/EAN looks invalid — 12-digit UPC-A or 13-digit EAN with a valid check digit." });
      return;
    }
    if (d.audioUrl) {
      d.audioUrl = (await mirrorExternalMediaUrl(d.audioUrl.trim(), { kind: "audio", ownerKey: req.userId! })) ?? d.audioUrl;
    }
    if (d.artworkUrl) {
      d.artworkUrl = (await mirrorExternalMediaUrl(d.artworkUrl.trim(), { kind: "image", ownerKey: req.userId! })) ?? d.artworkUrl;
    }
    /* Merge over the existing row, then write every column explicitly —
       keeps one static query shape (pg-mem-safe) instead of dynamic SETs. */
    const merged = {
      title: d.title !== undefined ? d.title.trim() : existing.title,
      artist_name: d.artistName !== undefined ? d.artistName.trim() : existing.artist_name,
      release_type: d.releaseType !== undefined ? d.releaseType : (existing.release_type ?? "single"),
      release_date: d.releaseDate !== undefined ? d.releaseDate.trim() || null : existing.release_date,
      platforms: d.platforms !== undefined ? d.platforms : existing.platforms ?? [],
      audio_url: d.audioUrl !== undefined ? d.audioUrl.trim() || null : existing.audio_url,
      artwork_url: d.artworkUrl !== undefined ? d.artworkUrl.trim() || null : existing.artwork_url,
      tracks: d.tracks !== undefined ? d.tracks : (existing.tracks ?? []),
      isrc: d.isrc !== undefined ? d.isrc || null : existing.isrc,
      genre: d.genre !== undefined ? d.genre.trim() || null : existing.genre,
      explicit: d.explicit !== undefined ? d.explicit : (existing.explicit ?? false),
      explicit_declared:
        d.explicitDeclared !== undefined ? d.explicitDeclared : (existing.explicit_declared ?? false),
      upc: d.upc !== undefined ? d.upc.trim() || null : existing.upc,
      upc_kind: d.upcKind !== undefined ? d.upcKind : (existing.upc_kind ?? "internal"),
      label: d.label !== undefined ? d.label.trim() || null : existing.label,
      label_imprint: d.labelImprint !== undefined ? d.labelImprint.trim() || null : existing.label_imprint,
      copyright_line: d.copyrightLine !== undefined ? d.copyrightLine.trim() || null : existing.copyright_line,
      copyright_c_line:
        d.copyrightCLine !== undefined ? d.copyrightCLine.trim() || null : existing.copyright_c_line,
      copyright_p_line:
        d.copyrightPLine !== undefined ? d.copyrightPLine.trim() || null : existing.copyright_p_line,
      subgenre: d.subgenre !== undefined ? d.subgenre.trim() || null : existing.subgenre,
      original_release_date:
        d.originalReleaseDate !== undefined ? d.originalReleaseDate.trim() || null : existing.original_release_date,
      preorder_date: d.preorderDate !== undefined ? d.preorderDate.trim() || null : existing.preorder_date,
      territories_mode:
        d.territoriesMode !== undefined ? d.territoriesMode : (existing.territories_mode ?? "worldwide"),
      territories: d.territories !== undefined ? d.territories : (existing.territories ?? []),
      metadata: (() => {
        let m = d.metadata !== undefined ? d.metadata : existing.metadata;
        if (d.lyrics !== undefined && d.lyrics.trim()) {
          m = { ...(m ?? {}), lyrics: d.lyrics.trim() };
        }
        return m;
      })(),
      strategy: d.strategy !== undefined ? d.strategy : existing.strategy,
    };
    const result = await db.execute(sql`
      UPDATE distribution_releases
      SET title = ${merged.title},
          artist_name = ${merged.artist_name},
          release_type = ${merged.release_type},
          release_date = ${merged.release_date},
          platforms = ${JSON.stringify(merged.platforms)}::jsonb,
          audio_url = ${merged.audio_url},
          artwork_url = ${merged.artwork_url},
          tracks = ${JSON.stringify(merged.tracks)}::jsonb,
          isrc = ${merged.isrc},
          genre = ${merged.genre},
          explicit = ${merged.explicit},
          explicit_declared = ${merged.explicit_declared},
          upc = ${merged.upc},
          upc_kind = ${merged.upc_kind},
          label = ${merged.label},
          label_imprint = ${merged.label_imprint},
          copyright_line = ${merged.copyright_line},
          copyright_c_line = ${merged.copyright_c_line},
          copyright_p_line = ${merged.copyright_p_line},
          subgenre = ${merged.subgenre},
          original_release_date = ${merged.original_release_date},
          preorder_date = ${merged.preorder_date},
          territories_mode = ${merged.territories_mode},
          territories = ${JSON.stringify(merged.territories)}::jsonb,
          metadata = ${merged.metadata ? JSON.stringify(merged.metadata) : null}::jsonb,
          strategy = ${merged.strategy ? JSON.stringify(merged.strategy) : null}::jsonb,
          updated_at = now()
      WHERE id = ${releaseId(req)}
      RETURNING ${RELEASE_COLUMNS}
    `);
    const row = result.rows[0] as unknown as ReleaseRow;
    /* Keep the linked song's metadata in step (0142, DE-9). */
    if (existing.song_id) {
      const metaLyrics = (merged.metadata as Record<string, unknown> | null)?.["lyrics"];
      await syncSongReleaseMetadata(req.userId!, existing.song_id, {
        genre: merged.genre,
        isrc: merged.isrc,
        lyrics: typeof metaLyrics === "string" ? metaLyrics : null,
        coverArtUrl: merged.artwork_url,
      });
    }
    res.json(await refreshSupabaseStorageUrlsDeep({ release: rowToRelease(row) }));
  } catch (err) {
    logger.error({ err }, "[distribution] update release failed");
    res.status(500).json({ error: "Couldn't update the release — try again." });
  }
});

/* DELETE /api/distribution/releases/:id — delete a draft (free) */
router.delete("/distribution/releases/:id", requireAuth, async (req, res) => {
  try {
    const existing = await getOwnedRelease(releaseId(req), req.userId!);
    if (!existing) {
      res.status(404).json({ error: "Release not found." });
      return;
    }
    if (existing.status !== "draft") {
      res.status(409).json({ error: "Packaged releases can't be deleted — contact support if you need changes." });
      return;
    }
    await db.execute(sql`DELETE FROM distribution_releases WHERE id = ${releaseId(req)}`);
    res.json({ deleted: true });
  } catch (err) {
    logger.error({ err }, "[distribution] delete release failed");
    res.status(500).json({ error: "Couldn't delete the release — try again." });
  }
});

/* ─── Delivery poller ───────────────────────────────────────────────────────
   After a release is submitted, per-platform statuses are refreshed from the
   aggregator on a 15s tick until every platform is terminal (live/failed).
   In-memory (same tradeoff as the mix-master/audio-cleanup job stores):
   a restart re-registers in-flight deliveries from the DB via
   resumeActiveDeliveries(). Mock-mode jobs are re-submitted to rebuild the
   adapter's in-memory simulation clock. */

/* Lane F1 (QC-200 G2): this map only ever deleted on the happy path
 * (every platform terminal). A delivery whose fetches keep throwing,
 * keep coming back empty (the adapter lost the job — e.g. its own
 * TTL/cap evicted the payload), or never reach a terminal status was
 * polled every 15s for the LIFE OF THE PROCESS: the never-evicting
 * store in G2's "distribution jobs" line. Three bounds now apply,
 * none of which can corrupt an in-flight delivery — the durable
 * record is the distribution_releases row (it keeps its last known
 * statuses), and resumeActiveDeliveries() re-registers anything
 * still 'packaged' at the next boot:
 *  - AGE: a delivery registered >7 days ago leaves the poller. The
 *    mock timeline finishes in 4 minutes; a real aggregator that
 *    hasn't settled a release in a week is not settled by polling.
 *  - EMPTY: 8 consecutive empty fetches (2 minutes of ticks) mean
 *    the adapter has no such job; polling can never succeed again
 *    in this process. An empty fetch also no longer WRITES its []
 *    over the row's last known statuses (the old tick erased them).
 *  - COUNT: 5,000 registrations max (entries are ~120 B → ≲1 MB),
 *    least-recently-registered evicted first — 10× the resume
 *    query's own LIMIT 500. */
const MAX_ACTIVE_DELIVERIES = 5000;
const MAX_DELIVERY_AGE_MS = 7 * 24 * 60 * 60 * 1000;
const MAX_EMPTY_TICKS = 8;

interface ActiveDelivery {
  aggregatorReleaseId: string;
  registeredAt: number;
  emptyStreak: number;
}
const activeDeliveries = new Map<string, ActiveDelivery>();
let deliveryPollerStarted = false;

/** Register (or refresh) a delivery for polling, enforcing the
 *  count cap. Delete + set keeps Map order == registration order,
 *  so the cap evicts the least-recently-registered first. */
function registerActiveDelivery(releaseId: string, aggregatorReleaseId: string, now: number = Date.now()): void {
  activeDeliveries.delete(releaseId);
  activeDeliveries.set(releaseId, { aggregatorReleaseId, registeredAt: now, emptyStreak: 0 });
  while (activeDeliveries.size > MAX_ACTIVE_DELIVERIES) {
    const oldest = activeDeliveries.keys().next().value as string | undefined;
    if (oldest === undefined) break;
    activeDeliveries.delete(oldest);
    logger.warn({ releaseId: oldest }, "[distribution] delivery evicted from poller (registration cap)");
  }
}

/** Test seam (Lane F1): drive the real register/tick against the
 *  real map without booting the poller interval. */
export const __activeDeliveriesForTest = {
  map: activeDeliveries,
  register: registerActiveDelivery,
  tick: tickDeliveries,
  clear: (): void => activeDeliveries.clear(),
};

function ensureDeliveryPoller(): void {
  if (deliveryPollerStarted) return;
  deliveryPollerStarted = true;
  const timer = setInterval(() => void tickDeliveries(), 15_000);
  /* Don't hold the process open in tests / serverless. */
  (timer as unknown as { unref?: () => void }).unref?.();
}

async function tickDeliveries(now: number = Date.now()): Promise<void> {
  if (activeDeliveries.size === 0) return;
  const aggregator = getAggregator();
  for (const [releaseId, job] of [...activeDeliveries]) {
    if (now - job.registeredAt > MAX_DELIVERY_AGE_MS) {
      activeDeliveries.delete(releaseId);
      logger.warn({ releaseId }, "[distribution] delivery evicted from poller (age ceiling)");
      continue;
    }
    try {
      const statuses = await aggregator.fetchPlatformStatuses(job.aggregatorReleaseId);
      if (statuses.length === 0) {
        /* The adapter has no such job. Never write the empty set
         * over the row's last known statuses; count the miss and
         * evict once it is clearly permanent. */
        job.emptyStreak += 1;
        if (job.emptyStreak >= MAX_EMPTY_TICKS) {
          activeDeliveries.delete(releaseId);
          logger.warn({ releaseId }, "[distribution] delivery evicted from poller (adapter lost the job)");
        }
        continue;
      }
      job.emptyStreak = 0;
      await db.execute(sql`
        UPDATE distribution_releases
        SET platform_statuses = ${JSON.stringify(statuses)}::jsonb,
            updated_at = now()
        WHERE id = ${releaseId}
      `);
      const terminal = (s: string) => s === "live" || s === "failed";
      if (statuses.every((s) => terminal(s.status))) {
        activeDeliveries.delete(releaseId);
        logger.info({ releaseId }, "[distribution] delivery completed");
      }
    } catch (err) {
      logger.error({ err, releaseId }, "[distribution] delivery poll failed");
    }
  }
}

/** Re-register in-flight deliveries after a restart. Exported for server boot. */
export async function resumeActiveDeliveries(): Promise<void> {
  try {
    const result = await db.execute(sql`
      SELECT id, aggregator, aggregator_release_id, platform_statuses
      FROM distribution_releases
      WHERE status = 'packaged' AND aggregator IS NOT NULL AND aggregator != 'none'
      LIMIT 500
    `);
    const aggregator = getAggregator();
    for (const r of result.rows as Array<{
      id: string;
      aggregator: string;
      aggregator_release_id: string | null;
      platform_statuses: Array<{ status: string }> | null;
    }>) {
      const statuses = r.platform_statuses ?? [];
      const done = statuses.length > 0 && statuses.every((s) => s.status === "live" || s.status === "failed");
      if (done || !r.aggregator_release_id) continue;
      if (r.aggregator === "mock") {
        /* Mock jobs live in adapter memory — re-submit to restart the clock. */
        const row = await getOwnedReleaseUnsafe(r.id);
        if (row) {
          try {
            const sub = await aggregator.submitRelease(await buildAggregatorPayload(row));
            await db.execute(sql`
              UPDATE distribution_releases
              SET aggregator_release_id = ${sub.aggregatorReleaseId}, updated_at = now()
              WHERE id = ${r.id}
            `);
            registerActiveDelivery(r.id, sub.aggregatorReleaseId);
          } catch (err) {
            logger.error({ err, releaseId: r.id }, "[distribution] mock resume failed");
          }
        }
      } else {
        registerActiveDelivery(r.id, r.aggregator_release_id);
      }
    }
    if (activeDeliveries.size > 0) ensureDeliveryPoller();
  } catch (err) {
    logger.error({ err }, "[distribution] resumeActiveDeliveries failed");
  }
}

async function getOwnedReleaseUnsafe(id: string): Promise<ReleaseRow | null> {
  const result = await db.execute(sql`
    SELECT ${RELEASE_COLUMNS} FROM distribution_releases WHERE id = ${id} LIMIT 1
  `);
  return (result.rows[0] as unknown as ReleaseRow) ?? null;
}

async function buildAggregatorPayload(row: ReleaseRow): Promise<AggregatorReleasePayload> {
  /* The aggregator fetches these URLs server-side — resolve stored refs
     (mirror-on-save) to fresh signed URLs at submission time. */
  const audioUrl = row.audio_url ? await refreshSupabaseStorageUrl(row.audio_url) : "";
  const artworkUrl = row.artwork_url ? await refreshSupabaseStorageUrl(row.artwork_url) : "";
  const tracks = (row.tracks ?? []).map((t) => ({
    title: t.title,
    isrc: t.isrc,
    audioUrl,
    explicit: row.explicit ?? false,
  }));
  return {
    clientReleaseId: row.id,
    title: row.title,
    artistName: row.artist_name,
    releaseType: (["single", "ep", "album"] as const).includes(row.release_type as ReleaseType)
      ? (row.release_type as ReleaseType)
      : "single",
    releaseDate: row.release_date ?? "",
    genre: row.genre ?? undefined,
    explicit: row.explicit ?? false,
    label: row.label ?? undefined,
    copyrightLine: row.copyright_line ?? undefined,
    upc: row.upc ?? undefined,
    isrc: row.isrc ?? undefined,
    tracks: tracks.length > 0 ? tracks : [{ title: row.title, audioUrl, explicit: row.explicit ?? false }],
    artworkUrl,
    platforms: row.platforms ?? [],
  };
}

/* ─── Generate internal barcode (FREE) ─────────────────────────────────────
   POST /api/distribution/releases/:id/generate-barcode
   Mints a valid-format UPC-A placeholder for the release's internal catalog
   ID. Stored with upc_kind='internal' and the UI must label it
   "Internal catalog ID — official UPC assigned when distributed via
   partner." A real, store-recognized UPC only comes from a distribution
   partner. Refuses to overwrite an official UPC. Drafts only. */
router.post("/distribution/releases/:id/generate-barcode", requireAuth, async (req, res) => {
  try {
    const existing = await getOwnedRelease(releaseId(req), req.userId!);
    if (!existing) {
      res.status(404).json({ error: "Release not found." });
      return;
    }
    if (existing.status !== "draft") {
      res.status(409).json({ error: "This release is already packaged — create a new release to change it." });
      return;
    }
    if (existing.upc && existing.upc_kind === "official") {
      res.status(409).json({
        error: "This release already has an official UPC assigned via a partner — it can't be replaced by a placeholder.",
      });
      return;
    }
    const barcode = generateInternalBarcode();
    const result = await db.execute(sql`
      UPDATE distribution_releases
      SET upc = ${barcode}, upc_kind = 'internal', updated_at = now()
      WHERE id = ${releaseId(req)}
      RETURNING ${RELEASE_COLUMNS}
    `);
    res.json({
      release: rowToRelease(result.rows[0] as unknown as ReleaseRow),
      barcode,
      kind: "internal",
      notice:
        "Internal catalog ID minted — this is a placeholder, not a store-recognized UPC. " +
        "Your official UPC is assigned when the release is distributed via a partner.",
    });
  } catch (err) {
    logger.error({ err }, "[distribution] generate-barcode failed");
    res.status(500).json({ error: "Couldn't generate the barcode — try again." });
  }
});

/* ─── Release announcement (linkage) ─────────────────────────────────────
   A submitted release announces itself — before this, submit touched
   only distribution_releases: the release never appeared on the
   creator's profile and no follower ever heard about it, even though
   POST /notify's release fan-out existed for exactly this.

   On the draft → packaged transition (the ONLY way this runs — submit
   409s on a non-draft, so the announcement is exactly-once by
   construction):
   1. The released work appears on the creator's public profile as a
      published profile track — the profile catalog row the public
      page's top_tracks reads and /publish/track writes. It is
      projected FROM the release record, whose song_id already points
      at the one library song (release creation verifies the songs
      row and pre-fills audio from it): no parallel song record is
      invented. Keyed on (profile, audio_url) — a row that already
      carries this audio is refreshed + published, never duplicated.
      Release-level audio only: tracks[] carry titles, not audio, so
      an EP/album announces with its lead audio, like the release
      itself presents it.
   2. Every follower gets the release notification through the
      POST /notify fan-out contract (lib/notify-fanout), linking to
      the track's own page.

   Awaited but NON-FATAL: credits are charged and the release is
   packaged before this runs, so an announcement failure is logged —
   never a failed (or worse, rolled-back) submission. */
async function announceRelease(row: ReleaseRow, ownerUserId: string): Promise<void> {
  try {
    const profileRes = await db.execute(sql`
      SELECT id, slug FROM creator_profiles WHERE user_id = ${ownerUserId} LIMIT 1
    `);
    const profile = profileRes.rows[0] as { id: string; slug: string } | undefined;
    if (!profile) return; // No creator profile yet — nowhere to announce.

    let trackId: string | null = null;
    if (row.audio_url) {
      const existingRes = await db.execute(sql`
        SELECT id FROM profile_tracks
        WHERE profile_id = ${profile.id} AND audio_url = ${row.audio_url}
        LIMIT 1
      `);
      const existingTrack = existingRes.rows[0] as { id: string } | undefined;
      if (existingTrack) {
        trackId = existingTrack.id;
        await db.execute(sql`
          UPDATE profile_tracks
          SET title = ${row.title},
              artwork_url = ${row.artwork_url},
              genre = ${row.genre},
              isrc = ${row.isrc},
              is_published = true
          WHERE id = ${trackId}
        `);
      } else {
        const inserted = await db.execute(sql`
          INSERT INTO profile_tracks
            (profile_id, title, audio_url, artwork_url, genre, isrc, is_published)
          VALUES (${profile.id}, ${row.title}, ${row.audio_url}, ${row.artwork_url},
                  ${row.genre}, ${row.isrc}, true)
          RETURNING id
        `);
        trackId = (inserted.rows[0] as { id: string } | undefined)?.id ?? null;
      }
    }

    await fanOutToFollowers({
      profileId: profile.id,
      ownerUserId,
      kind: "release",
      title: `${row.artist_name} — new release: ${row.title}`.slice(0, 140),
      body: `"${row.title}" is out now. Tap to listen on their page.`.slice(0, 500),
      link: trackId ? `/track/${trackId}` : `/artist/${profile.slug}`,
    });
  } catch (err) {
    logger.error(
      { err, releaseId: row.id },
      "[distribution] release announcement failed — release stays packaged",
    );
  }
}

/* ─── Submit for distribution (paid) ───────────────────────────────────────
   POST /api/distribution/releases/:id/submit
   1. Validates the server-side release checklist (400 + checklist when incomplete).
   2. Charges the tiered fee (single 10 / EP 20 / album 30 credits).
   3. Submits the package to the configured aggregator (Too Lost when keys
      are set, otherwise the mock sandbox) and registers the delivery poller.
   4. Marks the release "packaged".

   HONESTY CONTRACT: platform_statuses is the ONLY delivery truth and comes
   from the aggregator adapter. In mock mode the API notice + UI label it a
   sandbox simulation. Credits are refunded if the aggregator submission fails. */
router.post("/distribution/releases/:id/submit", requireAuth, async (req, res) => {
  try {
    const existing = await getOwnedRelease(releaseId(req), req.userId!);
    if (!existing) {
      res.status(404).json({ error: "Release not found." });
      return;
    }
    if (existing.status !== "draft") {
      res.status(409).json({ error: "This release is already packaged." });
      return;
    }

    const checklist = buildChecklist(existing);
    if (!checklistPasses(checklist)) {
      res.status(400).json({
        error: "The release isn't ready yet — complete the checklist first.",
        checklist,
      });
      return;
    }

    /* Sample Clearance Lane (Stack-200 N2): declared samples on the
       release's track carry plain-words risk flags. A flagged
       declaration the creator has NOT explicitly acknowledged stops
       the ship here — before any charge — with the flags stated.
       Acknowledging (one tap, recorded on the declaration) or fixing
       the declaration lets the same submit through; unflagged and
       acknowledged declarations never stop a ship. If the clearance
       table isn't live yet, the check degrades open — it never
       invents a block. */
    if (existing.song_id) {
      try {
        const clearance = await preShipCheck(drizzleSampleClearanceStore, [existing.song_id]);
        if (!clearance.ok) {
          res.status(409).json({
            error: "sample_clearance_ack_required",
            message:
              "This track has declared samples with open risk flags. Read the flags on the track's Samples panel and acknowledge them — or clear the samples — before this release ships.",
            flags: clearance.blocking.map((d) => ({
              declarationId: d.id,
              sourceDescription: d.sourceDescription,
              headline: d.flag.headline,
              reason: d.flag.reason,
            })),
          });
          return;
        }
      } catch (err) {
        if (!schemaFallbackAllowed(isMissingSchemaError(err), err, "distribution:pre-ship-check")) throw err;
        logger.warn("[distribution] sample-clearance pre-ship check unavailable (schema not live) — shipping without it");
      }
    }

    const releaseType = (["single", "ep", "album"] as const).includes(existing.release_type as ReleaseType)
      ? (existing.release_type as ReleaseType)
      : "single";
    const cost = RELEASE_TIER_CREDITS[releaseType];

    const balance = req.userCredits ?? 0;
    if (balance < cost) {
      res.status(402).json({
        error: "out_of_credits",
        message: `Distributing a ${releaseType} costs ${cost} credits — top up to continue.`,
      });
      return;
    }

    /* CA-R exactly-once (Stack 400 charge-audit follow-on): the draft →
     * submitting claim IS the one-winner guard. One guarded UPDATE
     * carries the pre-state predicate (id + status='draft'); a
     * concurrent twin's claim matches 0 rows and stops at the 409
     * BEFORE any charge lands, so two racing submits can never both
     * charge and never both hit the aggregator. On any failure after
     * the claim (charge error, aggregator rejection) the claim is
     * released back to 'draft' and any landed charge is refunded —
     * sequential responses are unchanged. A crash between claim and
     * completion leaves the release in 'submitting': it reads as
     * packaged to retries (the same 409) and never double-charges. */
    const claim = await db.execute(sql`
      UPDATE distribution_releases
      SET status = 'submitting', updated_at = now()
      WHERE id = ${releaseId(req)} AND status = 'draft'
      RETURNING id
    `);
    if (claim.rows.length === 0) {
      res.status(409).json({ error: "This release is already packaged." });
      return;
    }
    const releaseClaim = async (): Promise<void> => {
      await db
        .execute(sql`
          UPDATE distribution_releases
          SET status = 'draft', updated_at = now()
          WHERE id = ${releaseId(req)} AND status = 'submitting'
        `)
        .catch((rollbackErr: unknown) =>
          logger.error({ err: rollbackErr, releaseId: releaseId(req) }, "[distribution] submit claim release failed"),
        );
    };

    let creditsRemaining = balance;
    try {
      creditsRemaining = await chargeCredits(req.userId!, cost, {
        action: `Music Distribution — ${releaseType.toUpperCase()} release`,
      });
    } catch (err) {
      /* The charge never landed — release the claim and answer as before. */
      await releaseClaim();
      if (err instanceof OutOfCreditsError) {
        res.status(402).json({
          error: "out_of_credits",
          message: `Distributing a ${releaseType} costs ${cost} credits — top up to continue.`,
        });
        return;
      }
      throw err;
    }

    /* Submit to the aggregator BEFORE marking packaged — refund if it fails. */
    const aggregator = getAggregator();
    let aggregatorReleaseId: string;
    try {
      const sub = await aggregator.submitRelease(await buildAggregatorPayload(existing));
      aggregatorReleaseId = sub.aggregatorReleaseId;
    } catch (err) {
      await releaseClaim();
      try {
        await refundCredits(req.userId!, cost, {
          action: `Music Distribution — Refund (aggregator submission failed)`,
        });
      } catch (refundErr) {
        logger.error({ err: refundErr }, "[distribution] submit refund failed");
      }
      logger.error({ err }, "[distribution] aggregator submission failed");
      res.status(502).json({
        error: "The distributor rejected the package — your Visual Bucs were refunded. Check the checklist and try again.",
      });
      return;
    }

    const queuedStatuses = (existing.platforms ?? []).map((platform) => ({
      platform,
      status: "queued" as PlatformDeliveryStatus,
      detail: aggregator.live
        ? "Package queued at the distributor."
        : "Package queued at the distributor (sandbox simulation).",
      updatedAt: new Date().toISOString(),
    }));

    const result = await db.execute(sql`
      UPDATE distribution_releases
      SET status = 'packaged',
          credits_charged = ${cost},
          aggregator = ${aggregator.name},
          aggregator_release_id = ${aggregatorReleaseId},
          platform_statuses = ${JSON.stringify(queuedStatuses)}::jsonb,
          updated_at = now()
      WHERE id = ${releaseId(req)} AND status = 'submitting'
      RETURNING ${RELEASE_COLUMNS}
    `);
    const row = result.rows[0] as unknown as ReleaseRow;

    registerActiveDelivery(row.id, aggregatorReleaseId);
    ensureDeliveryPoller();

    /* Announce: profile presence + follower fan-out. Awaited so the
       announcement is real before we answer, non-fatal by design
       (announceRelease never throws — the release is already paid
       and packaged at this point). */
    await announceRelease(row, req.userId!);

    res.json({
      release: rowToRelease(row),
      creditsUsed: cost,
      creditsRemaining,
      /* The honesty contract, in the API response itself. */
      notice: aggregator.live
        ? "Your release is with the distributor — track per-platform delivery status below."
        : "Sandbox mode: your release is moving through a simulated delivery pipeline " +
          "(queued → pending → delivered → live). No real platform has received anything yet — " +
          "add Too Lost API keys to go live.",
    });
  } catch (err) {
    logger.error({ err }, "[distribution] submit release failed");
    res.status(500).json({ error: "Couldn't submit the release — try again." });
  }
});

/* ─── Pricing (free) ────────────────────────────────────────────────────────
   GET /api/distribution/pricing — live tier pricing so the UI never hardcodes
   credit costs. Env-overridable on the server without a frontend redeploy. */
router.get("/distribution/pricing", requireAuth, (_req, res) => {
  res.json({
    tiers: [
      {
        type: "single",
        credits: RELEASE_TIER_CREDITS.single,
        label: "Single",
        blurb: "1 track — the fastest way to get a song on every platform.",
      },
      {
        type: "ep",
        credits: RELEASE_TIER_CREDITS.ep,
        label: "EP",
        blurb: "2–6 tracks — a project with room to breathe.",
      },
      {
        type: "album",
        credits: RELEASE_TIER_CREDITS.album,
        label: "Album",
        blurb: "7–30 tracks — the full statement.",
      },
    ],
    annualPlan: ANNUAL_UNLIMITED_PLAN,
    aiMetadataCost: AI_CREDIT_COST,
    aiStrategyCost: AI_CREDIT_COST,
    aggregator: getAggregator().name,
    aggregatorLive: getAggregator().live,
  });
});

/* ─── Platform delivery status (free) ──────────────────────────────────────
   GET /api/distribution/releases/:id/platforms — poll while statuses are
   non-terminal. Statuses come from the aggregator adapter only. */
router.get("/distribution/releases/:id/platforms", requireAuth, async (req, res) => {
  try {
    const row = await getOwnedRelease(releaseId(req), req.userId!);
    if (!row) {
      res.status(404).json({ error: "Release not found." });
      return;
    }
    res.json({
      platformStatuses: row.platform_statuses ?? [],
      aggregator: row.aggregator ?? "none",
      aggregatorLive: getAggregator().live,
      aggregatorReleaseId: row.aggregator_release_id,
    });
  } catch (err) {
    logger.error({ err }, "[distribution] platforms poll failed");
    res.status(500).json({ error: "Couldn't load delivery status — try again." });
  }
});

/* ─── Royalty splits (free) ─────────────────────────────────────────────────
   PUT /api/distribution/releases/:id/splits { splits: [{ name, role?, email?, share }] }
   Shares must sum to exactly 100. Versioned ledger: saving supersedes the
   previous agreement version instead of deleting it, so edits apply to
   FUTURE earnings only (DistroKid behavior) — the version effective on a
   money entry's date is the one applied to that income.
   Splits are accounting-only: actual automatic store payouts require a
   distribution partnership we don't have, and the UI says so. */
const SPLIT_ROLE_VALUES = ["artist", "producer", "writer", "featured"] as const;
const splitRoleSchema = z
  .preprocess(
    (v) => (typeof v === "string" && v.trim() === "" ? undefined : v),
    z.string().trim().toLowerCase().pipe(z.enum(SPLIT_ROLE_VALUES)).optional(),
  )
  .optional();
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;
const splitsSchema = z.object({
  splits: z
    .array(
      z.object({
        name: z.string().trim().min(1, "Payee name is required.").max(120),
        role: splitRoleSchema,
        email: z
          .string()
          .trim()
          .max(254)
          .refine((s) => s === "" || EMAIL_RE.test(s), "That email doesn't look valid.")
          .optional()
          .default(""),
        share: z.number().positive("Share must be positive.").max(100),
      }),
    )
    .min(1, "Add at least one payee.")
    .max(20),
});

async function nextAgreementVersion(releaseId: string, userId: string): Promise<number> {
  const result = await db.execute(sql`
    SELECT COALESCE(MAX(agreement_version), 0) + 1 AS v
    FROM distribution_royalty_splits
    WHERE release_id = ${releaseId} AND user_id = ${userId}
  `);
  return Number((result.rows[0] as { v: string | number } | undefined)?.v ?? 1);
}

router.put("/distribution/releases/:id/splits", requireAuth, async (req, res) => {
  const parsed = splitsSchema.safeParse(req.body ?? {});
  if (!parsed.success) {
    res.status(400).json({
      error: "Invalid royalty splits.",
      details: parsed.error.issues.map((i) => ({ field: i.path.join("."), message: i.message })),
    });
    return;
  }
  const total = parsed.data.splits.reduce((sum, s) => sum + s.share, 0);
  if (Math.abs(total - 100) > 0.01) {
    res.status(400).json({
      error: `Royalty shares must total 100% — yours total ${total.toFixed(2)}%.`,
    });
    return;
  }
  try {
    const existing = await getOwnedRelease(releaseId(req), req.userId!);
    if (!existing) {
      res.status(404).json({ error: "Release not found." });
      return;
    }
    /* Versioned save: the old agreement becomes history, the new one takes
       effect now. Past earnings keep their old splits; future earnings use
       this version. */
    const version = await nextAgreementVersion(releaseId(req), req.userId!);
    await db.execute(sql`
      UPDATE distribution_royalty_splits
      SET superseded_at = now()
      WHERE release_id = ${releaseId(req)} AND user_id = ${req.userId!} AND superseded_at IS NULL
    `);
    for (const s of parsed.data.splits) {
      await db.execute(sql`
        INSERT INTO distribution_royalty_splits
          (id, release_id, user_id, payee_name, role, payee_email, invite_status,
           share_pct, agreement_version, effective_from)
        VALUES (${randomUUID()}, ${releaseId(req)}, ${req.userId!}, ${s.name.trim()},
          ${s.role ?? null}, ${s.email.trim() || null}, 'not_invited',
          ${s.share}, ${version}, now())
      `);
    }
    const splits = await loadSplits(releaseId(req), req.userId!);
    res.json({ splits, agreementVersion: version });
  } catch (err) {
    logger.error({ err }, "[distribution] save splits failed");
    res.status(500).json({ error: "Couldn't save royalty splits — try again." });
  }
});

/* ─── Split share slug — one mint for both doors ───────────────────────────
   The share-link endpoint and the split-invite email both send the
   collaborator to the public agreement page (/splits/:slug). The slug
   is minted idempotently on the release row; whichever door needs it
   first (the creator tapping "share", or the invite going out) mints
   it, and every later door reuses the same slug. Returns null when
   five mint attempts all collided. */
async function ensureSplitShareSlug(
  rid: string,
  userId: string,
  current: string | null,
): Promise<string | null> {
  if (current) return current;
  for (let attempt = 0; attempt < 5; attempt++) {
    const slug = randomInt(0, 0xffffffffff).toString(16).padStart(10, "0");
    try {
      await db.execute(sql`
        UPDATE distribution_releases
        SET split_share_slug = ${slug}, updated_at = now()
        WHERE id = ${rid} AND user_id = ${userId}
      `);
      return slug;
    } catch (err) {
      /* Slug collision — astronomically unlikely; retry. (drizzle
         wraps the pg error: the 23505 rides on .cause — see
         lib/pg-errors.) */
      if (!isUniqueViolation(err)) throw err;
    }
  }
  return null;
}

/* ─── Split agreement share link ───────────────────────────────────────────
   POST /api/distribution/releases/:id/splits/share-link — mint (idempotently)
   a public slug for the split agreement summary. The frontend appends
   ?ref=CODE to the shared URL so collaborators land on your referral link. */
router.post("/distribution/releases/:id/splits/share-link", requireAuth, async (req, res) => {
  try {
    const existing = await getOwnedRelease(releaseId(req), req.userId!);
    if (!existing) {
      res.status(404).json({ error: "Release not found." });
      return;
    }
    const slug = await ensureSplitShareSlug(releaseId(req), req.userId!, existing.split_share_slug);
    if (!slug) {
      res.status(500).json({ error: "Couldn't mint a share link — try again." });
      return;
    }
    res.json({ slug, url: `${APP_PUBLIC_URL}/splits/${slug}` });
  } catch (err) {
    logger.error({ err }, "[distribution] split share-link failed");
    res.status(500).json({ error: "Couldn't mint a share link — try again." });
  }
});

/* GET /api/distribution/splits/:slug — PUBLIC split agreement summary.
   No auth: this page is meant to be shared with collaborators. Shows only
   the agreement (names, roles, shares) — never emails, invite tokens, or
   the creator's account info. */
router.get("/distribution/splits/:slug", async (req, res, next) => {
  const slug = (req.params.slug ?? "").trim();
  if (!/^[a-f0-9]{10}$/.test(slug)) {
    /* Not a split-share slug — fall through instead of 404ing: a
       literal sibling route mounted after this router owns that path
       (GET /distribution/splits/statements in distribution-legacy).
       Only a well-formed slug that matches no release earns the
       "not found" below. */
    next();
    return;
  }
  try {
    const releaseResult = await db.execute(sql`
      SELECT id, title, artist_name
      FROM distribution_releases
      WHERE split_share_slug = ${slug}
      LIMIT 1
    `);
    const release = releaseResult.rows[0] as
      | { id: string; title: string; artist_name: string }
      | undefined;
    if (!release) {
      res.status(404).json({ error: "Split agreement not found." });
      return;
    }
    const splitsResult = await db.execute(sql`
      SELECT payee_name, role, share_pct, agreement_version, effective_from
      FROM distribution_royalty_splits
      WHERE release_id = ${release.id} AND superseded_at IS NULL
      ORDER BY share_pct DESC
    `);
    const splits = (splitsResult.rows as Array<{
      payee_name: string; role: string | null; share_pct: string;
      agreement_version: number | null; effective_from: string | null;
    }>).map((r) => ({
      name: r.payee_name,
      role: r.role,
      share: Number(r.share_pct),
    }));
    res.json({
      title: release.title,
      artistName: release.artist_name,
      splits,
      agreementVersion: splitsResult.rows.length
        ? Number((splitsResult.rows[0] as { agreement_version: number | null }).agreement_version ?? 1)
        : 0,
      effectiveFrom: splitsResult.rows.length
        ? (splitsResult.rows[0] as { effective_from: string | null }).effective_from
        : null,
      disclaimer:
        "Split accounting for this release's logged income. Automatic payouts " +
        "directly from stores need a distribution partner — these shares are " +
        "the agreed accounting for earnings the creator logs.",
    });
  } catch (err) {
    logger.error({ err }, "[distribution] split summary failed");
    res.status(500).json({ error: "Couldn't load the split agreement — try again." });
  }
});

/* ─── Split invites ─────────────────────────────────────────────────────────
   POST /api/distribution/releases/:id/splits/invite { splitId } —
   records the invite on the split row and emails the collaborator when an
   email provider is configured. Without one, the invite is still recorded
   and the UI falls back to sharing the agreement link. */

router.post("/distribution/releases/:id/splits/invite", requireAuth, async (req, res) => {
  const parsed = z.object({ splitId: z.string().uuid() }).safeParse(req.body ?? {});
  if (!parsed.success) {
    res.status(400).json({ error: "splitId is required." });
    return;
  }
  try {
    const existing = await getOwnedRelease(releaseId(req), req.userId!);
    if (!existing) {
      res.status(404).json({ error: "Release not found." });
      return;
    }
    const check = await db.execute(sql`
      SELECT id, payee_name, payee_email
      FROM distribution_royalty_splits
      WHERE id = ${parsed.data.splitId}
        AND release_id = ${releaseId(req)}
        AND user_id = ${req.userId!}
        AND superseded_at IS NULL
      LIMIT 1
    `);
    const split = check.rows[0] as
      | { id: string; payee_name: string; payee_email: string | null }
      | undefined;
    if (!split) {
      res.status(404).json({ error: "Collaborator not found." });
      return;
    }
    if (!split.payee_email) {
      res.status(400).json({ error: "Add an email for this collaborator before inviting them." });
      return;
    }
    const inviteToken = randomUUID();
    await db.execute(sql`
      UPDATE distribution_royalty_splits
      SET invite_status = 'invited', invite_token = ${inviteToken}
      WHERE id = ${split.id}
    `);

    /* ── Invite email — best-effort, fail-open. The invite is recorded
       regardless; without a provider the UI shares the agreement link. ── */
    /* The invite's destination is the public split agreement page —
       the same link the UI shares when no email goes out. Ensure its
       slug exists (idempotent mint) BEFORE the email is composed, so
       the button lands on the agreement itself. Fail-soft: if the
       slug can't be ensured, the email falls back to the Distribute
       hub rather than a dead door. (Route-truth lane J4: the old
       button pointed at /distribution?splitInvite=… — no such route
       exists, and nothing anywhere consumed the token, so every
       invite email landed on the 404.) */
    let agreementUrl = `${baseUrlForEmail()}/distribute`;
    try {
      const slug = await ensureSplitShareSlug(releaseId(req), req.userId!, existing.split_share_slug);
      if (slug) agreementUrl = `${baseUrlForEmail()}/splits/${slug}`;
    } catch (err) {
      logger.warn({ err }, "[distribution] split invite: share slug ensure failed (email falls back to the hub)");
    }
    let emailSent = false;
    if (isEmailConfigured() && split.payee_email) {
      const releaseTitle = (existing as { title?: string } | null)?.title ?? "a release";
      /* Customer send: the collaborator's rotation theme + themed
         signature; the on-panel name accent rides the shell's
         themed gold (AA in both sends). Peek only — the flip
         records on the verified send. */
      const theme = await resolveEmailThemeForRecipient(split.payee_email);
      const { html } = await emailShellForRecipient(
        split.payee_email,
        "You've got a revenue split",
        `<p style="margin:0 0 12px;"><strong style="color:${EMAIL_THEME_COLORS[theme].goldText};">${escapeHtml(split.payee_name)}</strong> — you've been added as a collaborator on <strong>"${escapeHtml(releaseTitle)}"</strong> with a revenue split on Bow Down Visuals.</p>
<p style="margin:0 0 16px;font-size:14px;">Review and accept your split agreement so royalties flow to you automatically when the release earns.</p>
${emailButton(agreementUrl, "Review my split")}`,
        { theme },
      );
      const result = await sendEmail({
        to: split.payee_email,
        subject: `Revenue split invite — "${releaseTitle}"`,
        html,
        theme,
        themeRecipient: split.payee_email,
      });
      emailSent = result.sent;
    }

    if (!emailSent) {
      res.json({
        recorded: true,
        emailSent: false,
        inviteToken,
        note: "No email provider is configured — share your split agreement link instead.",
      });
      return;
    }
    res.json({ recorded: true, emailSent: true, inviteToken });
  } catch (err) {
    logger.error({ err }, "[distribution] split invite failed");
    res.status(500).json({ error: "Couldn't record the invite — try again." });
  }
});

/* ─── Pre-save links (free) ─────────────────────────────────────────────────
   POST /api/distribution/releases/:id/presave — mint a shareable pre-save
   slug. GET /api/distribution/presave/:slug is PUBLIC (no auth) so fans can
   open the landing page without an account. */
/* APP_PUBLIC_URL + presaveUrl come from lib/presave-url — the one
   canonical formation, shared with every surface that composes the
   link from a stored slug. */
router.post("/distribution/releases/:id/presave", requireAuth, async (req, res) => {
  try {
    const existing = await getOwnedRelease(releaseId(req), req.userId!);
    if (!existing) {
      res.status(404).json({ error: "Release not found." });
      return;
    }
    if (existing.presave_slug) {
      res.json({ slug: existing.presave_slug, url: presaveUrl(existing.presave_slug) });
      return;
    }
    /* Retry on the astronomically-unlikely slug collision (UNIQUE constraint). */
    for (let attempt = 0; attempt < 5; attempt++) {
      const slug = randomUUID().replace(/-/g, "").slice(0, 10);
      try {
        await db.execute(sql`
          UPDATE distribution_releases SET presave_slug = ${slug}, updated_at = now()
          WHERE id = ${releaseId(req)}
        `);
        res.json({ slug, url: presaveUrl(slug) });
        return;
      } catch (err) {
        logger.warn({ err, attempt }, "[distribution] presave slug collision, retrying");
      }
    }
    res.status(500).json({ error: "Couldn't mint the pre-save link — try again." });
  } catch (err) {
    logger.error({ err }, "[distribution] presave mint failed");
    res.status(500).json({ error: "Couldn't mint the pre-save link — try again." });
  }
});

/* ─── Presave tracklist preview (wave 3 #15) ─────────────────────────────
   The landing page may preview the release's tracklist: ONLY metadata
   the release owner made part of the release — titles, in the owner's
   order, plus a duration when the stored track record carries one
   (the release editor writes { title, isrc? } today, so durations are
   normally absent — never invented). Everything else on a stored track
   record (ISRC, any audio reference, editor internals) is stripped
   here: unreleased audio is never exposed early, in any field. */
export interface PresaveTracklistEntry {
  position: number;
  title: string;
  durationSeconds: number | null;
}

export function buildPresaveTracklist(
  tracks: ReadonlyArray<Record<string, unknown>> | null | undefined,
): PresaveTracklistEntry[] {
  const out: PresaveTracklistEntry[] = [];
  for (const raw of tracks ?? []) {
    if (!raw || typeof raw !== "object") continue;
    const title = typeof raw["title"] === "string" ? raw["title"].trim() : "";
    if (!title) continue;
    let durationSeconds: number | null = null;
    for (const key of ["durationSeconds", "duration_seconds", "duration"] as const) {
      const v = raw[key];
      if (typeof v === "number" && Number.isFinite(v) && v > 0) {
        durationSeconds = Math.round(v);
        break;
      }
    }
    out.push({ position: out.length + 1, title, durationSeconds });
  }
  return out;
}

router.get("/distribution/presave/:slug", async (req, res) => {
  try {
    const slug = Array.isArray(req.params.slug) ? req.params.slug[0] : req.params.slug;
    const result = await db.execute(sql`
      SELECT ${RELEASE_COLUMNS},
             presave_headline, presave_platform_links, presave_bonus_url,
             meta_pixel_id, tiktok_pixel_id, google_tag_id
      FROM distribution_releases
      WHERE presave_slug = ${slug ?? ""}
      LIMIT 1
    `);
    const row = result.rows[0] as unknown as ReleaseRow | undefined;
    if (!row) {
      res.status(404).json({ error: "Pre-save link not found." });
      return;
    }
    /* Fan counts in a separate query — pg-mem (unit tests) can't run the
       correlated-subquery form, and this is trivially correct on Postgres. */
    let followerCount = 0;
    let shareCount = 0;
    try {
      const counts = await db.execute(sql`
        SELECT (SELECT COUNT(*) FROM presave_follows WHERE release_id = ${row.id}) AS follower_count,
               (SELECT COUNT(*) FROM presave_shares WHERE release_id = ${row.id}) AS share_count
      `);
      const c = counts.rows[0] as unknown as { follower_count?: unknown; share_count?: unknown } | undefined;
      followerCount = Number(c?.follower_count ?? 0);
      shareCount = Number(c?.share_count ?? 0);
    } catch {
      /* counts are best-effort — the page still renders */
    }
    /* Refresh the hero artwork at this response boundary — a stored
       r2:// / supabase:// ref is not a renderable URL on the public page
       (buildAggregatorPayload refreshes singularly; the other release
       payloads are Deep-wrapped; this handler bypassed both). */
    const artworkUrl = row.artwork_url
      ? await refreshSupabaseStorageUrl(row.artwork_url)
      : row.artwork_url;
    /* ── Stack 11 #1: the landing PERSISTS after release day as the
       release's all-content smartlink. Landing extras (video / store /
       socials) ride in their own table; a missing table on an older
       install degrades to the presave-only page, never an error. ── */
    let landing = { videoUrl: null as string | null, storeUrl: null as string | null, socialLinks: {} as Record<string, string> };
    try {
      const lr = await db.execute(sql`
        SELECT video_url, store_url, social_links FROM release_landing_content WHERE release_id = ${row.id} LIMIT 1
      `);
      const lrow = lr.rows[0] as unknown as { video_url: string | null; store_url: string | null; social_links: Record<string, string> | null } | undefined;
      if (lrow) landing = { videoUrl: lrow.video_url, storeUrl: lrow.store_url, socialLinks: lrow.social_links ?? {} };
    } catch { /* landing extras are additive */ }
    /* ── Smartlink territory / language routing (Stack-100 #3 W3) ──
       The creator may carry per-country destination overrides and
       per-language destinations for this smartlink. Resolve HERE, from
       the same signals the analytics rail already trusts (the CDN geo
       header via requestCountry + the fan's Accept-Language), in the
       order territory → language → default (no routed destination —
       the page renders its flat links exactly as before). Pre-migration
       installs (routing columns absent) resolve to null. */
    const routingConfig = await loadSmartlinkRouting(row.id);
    const routedDestination = resolveSmartlinkDestination({
      territoryDestinations: routingConfig.territoryDestinations,
      languageDestinations: routingConfig.languageDestinations,
      country: requestCountry(req),
      acceptLanguage: req.get("accept-language"),
    });
    const releaseTargetMs = row.release_date
      ? (/^\d{4}-\d{2}-\d{2}$/.test(row.release_date.trim())
          ? new Date(`${row.release_date.trim()}T00:00:00Z`).getTime()
          : new Date(row.release_date).getTime())
      : NaN;
    const released = Number.isFinite(releaseTargetMs) && Date.now() >= releaseTargetMs;
    /* ── Stack 11 #2: account pre-save is offered only where the platform
       API can really save — a parseable Spotify track/album link. ── */
    const spotifyItem = parseSpotifyItem(((row.presave_platform_links ?? {}) as Record<string, string>)["spotify"]);
    /* How many fans completed a REAL account save (confirmed by the
       platform API) — reported separately from follows, never blended. */
    let accountSaveCount = 0;
    try {
      const ac = await db.execute(sql`SELECT COUNT(*) AS c FROM presave_account_actions WHERE release_id = ${row.id} AND status = 'saved'`);
      accountSaveCount = Number((ac.rows[0] as { c: string | number }).c ?? 0);
    } catch { /* additive */ }
    /* ── Credits that follow the song (Stack-200 N1): this page is the
       release's public share surface, so it renders the song's
       CANONICAL credits (lib/song-credits) — the same list the library,
       profiles and exports read, including credits inherited from the
       library song this release was built from. Additive + guarded:
       any failure degrades to an honest empty credits list. */
    let songCredits: ReturnType<typeof publicCreditsDto> | null = null;
    try {
      const canonical = await loadCanonicalCredits("release", row.id);
      if (canonical) songCredits = publicCreditsDto(canonical);
    } catch { /* credits are additive — the page still renders */ }
    res.json({
      presave: {
        title: row.title,
        artistName: row.artist_name,
        artworkUrl,
        releaseDate: row.release_date,
        releaseType: row.release_type ?? "single",
        genre: row.genre,
        platforms: row.platforms ?? [],
        aggregatorLive: getAggregator().live,
        /* ── HyperFollow upgrades (migration 0082) ── */
        headline: row.presave_headline ?? null,
        platformLinks: (row.presave_platform_links ?? {}) as Record<string, string>,
        bonusUrl: row.presave_bonus_url ?? null,
        /* ── Wave 3 #15: tracklist preview — titles/order/durations
           only, no audio, no ISRC (buildPresaveTracklist strips). ── */
        tracklist: buildPresaveTracklist(
          (row.tracks ?? []) as unknown as Array<Record<string, unknown>>,
        ),
        /* ── Stack-200 N1: canonical song credits (null only if the
           credits read itself failed — the FE renders the honest
           empty state from has_credits=false, never invents names). */
        credits: songCredits,
        followerCount,
        shareCount,
        /* ── Stack 11: persistent smartlink + account pre-save ── */
        released,
        persistsAfterRelease: true,
        landing,
        /* ── Territory / language routing: the destination resolved
           for THIS fan (null = no override matched — the flat platform
           links below are the default destination set, unchanged). ── */
        routing: { routedDestination },
        /* ── Retargeting pixels (migration 0187): the creator's own
           ad-platform IDs for this release. The landing fires exactly
           these on view; all null = nothing extra fires. ── */
        pixels: {
          metaPixelId: row.meta_pixel_id ?? null,
          tiktokPixelId: row.tiktok_pixel_id ?? null,
          googleTagId: row.google_tag_id ?? null,
        },
        accountPresave: spotifyItem
          ? { platform: "spotify", supported: true, itemKind: spotifyItem.kind, actionLabel: "Save on Spotify", accountSaveCount }
          : { platform: "spotify", supported: false, reason: "No Spotify track or album link on this release yet — email pre-save is the action.", actionLabel: null, accountSaveCount },
      },
    });
  } catch (err) {
    logger.error({ err }, "[distribution] presave lookup failed");
    res.status(500).json({ error: "Couldn't load the pre-save page — try again." });
  }
});

/* ─── Pre-save upgrades (HyperFollow parity, migration 0082) ────────────
   POST /api/distribution/presave/:slug/follow (public) — fan pre-saves /
   joins the notify list: stored on the release AND subscribed to the
   artist's email list (auto-provisioned from the artist name when needed).
   POST /api/distribution/presave/:slug/share (public) — records a share
   action; returns the bonus content URL when the artist set one (share to
   unlock).
   PATCH /api/distribution/releases/:id/presave-settings (auth) — artist
   sets headline, platform URLs, bonus URL. Free.
   GET /api/distribution/releases/:id/presave-stats (auth) — follower/share
   counts + recent follows for the artist dashboard. Free. */

const followBodySchema = z.object({
  email: z.string().email("Enter a valid email address.").max(254),
  name: z.string().max(120).optional().default(""),
  platform: z.string().max(60).optional().default(""),
});

const shareBodySchema = z.object({
  channel: z.string().max(40).optional().default(""),
});

/* Slug → release id + artist (public, minimal fields). */
async function getPublicReleaseBySlug(
  slug: string,
): Promise<{ id: string; userId: string; artistName: string; bonusUrl: string | null } | null> {
  const result = await db.execute(sql`
    SELECT id, user_id, artist_name, presave_bonus_url
    FROM distribution_releases
    WHERE presave_slug = ${slug}
    LIMIT 1
  `);
  const row = result.rows[0] as
    | { id: string; user_id: string; artist_name: string; presave_bonus_url: string | null }
    | undefined;
  if (!row) return null;
  return { id: row.id, userId: row.user_id, artistName: row.artist_name, bonusUrl: row.presave_bonus_url };
}

function slugifyHandle(base: string): string {
  const clean = base
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 34);
  return clean || "fans";
}

/* Ensure the artist has an email list — reuse their oldest list, or create
   one named after the artist on first fan signup. */
async function ensureArtistList(userId: string, artistName: string): Promise<{ id: string; handle: string }> {
  const existing = await db.execute(sql`
    SELECT id, handle FROM email_lists
    WHERE user_id = ${userId}
    ORDER BY created_at ASC
    LIMIT 1
  `);
  const row = existing.rows[0] as { id: string; handle: string } | undefined;
  if (row) return { id: row.id, handle: row.handle };

  const base = `${slugifyHandle(artistName)}-fans`;
  for (let attempt = 0; attempt < 5; attempt++) {
    const handle = attempt === 0 ? base : `${base}-${attempt + 1}`;
    const taken = await db.execute(sql`SELECT id FROM email_lists WHERE handle = ${handle} LIMIT 1`);
    if (taken.rows.length > 0) continue;
    const created = await db.execute(sql`
      INSERT INTO email_lists (user_id, name, handle, description)
      VALUES (${userId}, ${`${artistName} fans`}, ${handle}, ${"Fans from pre-save pages."})
      RETURNING id, handle
    `);
    const createdRow = created.rows[0] as { id: string; handle: string };
    return { id: createdRow.id, handle: createdRow.handle };
  }
  throw new Error("handle_unavailable");
}

async function subscribeEmailListFan(listId: string, email: string, name: string): Promise<void> {
  const existing = await db.execute(sql`
    SELECT id, unsubscribed_at FROM email_subscribers
    WHERE list_id = ${listId} AND email = ${email}
    LIMIT 1
  `);
  const row = existing.rows[0] as { id: string; unsubscribed_at: string | null } | undefined;
  if (!row) {
    await db.execute(sql`
      INSERT INTO email_subscribers (list_id, email, name, source, confirmed)
      VALUES (${listId}, ${email}, ${name || null}, ${"presave"}, ${true})
    `);
    return;
  }
  await db.execute(sql`
    UPDATE email_subscribers
    SET unsubscribed_at = NULL, name = COALESCE(NULLIF(${name}, ''), name), source = ${"presave"}
    WHERE id = ${row.id}
  `);
}

router.post("/distribution/presave/:slug/follow", publicApiLimiter, async (req, res) => {
  try {
    const parsed = followBodySchema.safeParse(req.body ?? {});
    if (!parsed.success) {
      res.status(400).json({ error: "Enter a valid email address.", code: "invalid_email" });
      return;
    }
    const slug = Array.isArray(req.params.slug) ? req.params.slug[0] : req.params.slug;
    const release = await getPublicReleaseBySlug(slug ?? "");
    if (!release) {
      res.status(404).json({ error: "Pre-save link not found." });
      return;
    }
    const email = parsed.data.email.trim().toLowerCase();
    const name = parsed.data.name.trim();
    const platform = parsed.data.platform.trim().toLowerCase();

    /* Idempotent follow: re-following updates the name/platform. */
    const followed = await db.execute(sql`
      INSERT INTO presave_follows (release_id, email, name, platform, source)
      VALUES (${release.id}, ${email}, ${name || null}, ${platform || null}, ${"presave"})
      ON CONFLICT (release_id, email) DO UPDATE SET
        name = COALESCE(NULLIF(EXCLUDED.name, ''), presave_follows.name),
        platform = COALESCE(NULLIF(EXCLUDED.platform, ''), presave_follows.platform)
      RETURNING (xmax = 0) AS inserted
    `);
    const followedRow = followed.rows[0] as { inserted: boolean } | undefined;

    /* Also join the artist's email list — this is the fan-list handoff. */
    try {
      const list = await ensureArtistList(release.userId, release.artistName);
      await subscribeEmailListFan(list.id, email, name);
    } catch (err) {
      logger.warn({ err }, "[distribution] presave email-list subscribe failed (non-fatal)");
    }

    const count = await db.execute(sql`
      SELECT COUNT(*) AS c FROM presave_follows WHERE release_id = ${release.id}
    `);
    res.json({
      ok: true,
      alreadyFollowing: followedRow ? !followedRow.inserted : false,
      followerCount: Number((count.rows[0] as { c: string | number }).c ?? 0),
    });
  } catch (err) {
    logger.error({ err }, "[distribution] presave follow failed");
    res.status(500).json({ error: "Couldn't save your pre-save — try again." });
  }
});

router.post("/distribution/presave/:slug/share", publicApiLimiter, async (req, res) => {
  try {
    const parsed = shareBodySchema.safeParse(req.body ?? {});
    const slug = Array.isArray(req.params.slug) ? req.params.slug[0] : req.params.slug;
    const release = await getPublicReleaseBySlug(slug ?? "");
    if (!release) {
      res.status(404).json({ error: "Pre-save link not found." });
      return;
    }
    await db.execute(sql`
      INSERT INTO presave_shares (release_id, channel)
      VALUES (${release.id}, ${parsed.success ? parsed.data.channel.trim().toLowerCase() || null : null})
    `);
    const count = await db.execute(sql`
      SELECT COUNT(*) AS c FROM presave_shares WHERE release_id = ${release.id}
    `);
    res.json({
      ok: true,
      shareCount: Number((count.rows[0] as { c: string | number }).c ?? 0),
      /* Share-to-unlock: bonus content revealed after the fan shares. */
      bonusUrl: release.bonusUrl,
    });
  } catch (err) {
    logger.error({ err }, "[distribution] presave share failed");
    res.status(500).json({ error: "Couldn't record your share — try again." });
  }
});

/* ─── Release smartlink analytics + retargeting pixels (migration 0187) ──
   Competitor gap G2 — Linkfire / Feature.fm's core paid value: the
   release smartlink recorded follows and shares but never a landing
   view or an outbound click, and creators couldn't attach their own
   ad pixels. Events land in release_link_clicks with the bio_link_clicks
   field discipline (link key + title snapshot, referrer, created_at),
   plus kind ('view' | 'click'), the arrival channel label, and a coarse
   CDN geo country. No IPs, no fingerprints.
   POST /api/distribution/presave/:slug/view  (public) — a landing view.
   POST /api/distribution/presave/:slug/click (public) — an outbound tap.
   The click client names the link by kind + key only; the server
   resolves it against the release's real links, so a key that isn't on
   the page is refused and records nothing. */

export const PIXEL_ID_PATTERNS = {
  meta: /^\d{6,20}$/,
  tiktok: /^[A-Za-z0-9]{10,32}$/,
  google: /^(?:G|AW|GT|UA)-[A-Za-z0-9-]{4,24}$/,
} as const;
export type PixelKind = keyof typeof PIXEL_ID_PATTERNS;
const PIXEL_LABELS: Record<PixelKind, string> = {
  meta: "Meta Pixel",
  tiktok: "TikTok Pixel",
  google: "Google tag",
};

/* undefined = leave as-is · "" = clear · anything else must match the
   platform's published ID shape or the save is refused honestly — a
   bad ID stored silently would fire nothing and lie by omission. */
export function cleanPixelId(
  kind: PixelKind,
  raw: string | undefined,
  current: string | null,
): { ok: true; value: string | null } | { ok: false; error: string } {
  if (raw === undefined) return { ok: true, value: current };
  const v = raw.trim();
  if (!v) return { ok: true, value: null };
  if (!PIXEL_ID_PATTERNS[kind].test(v)) {
    return { ok: false, error: `That ${PIXEL_LABELS[kind]} ID doesn't look right — double-check it and try again.` };
  }
  return { ok: true, value: v };
}

function cleanChannel(raw: unknown): string | null {
  if (typeof raw !== "string") return null;
  const v = raw.trim().toLowerCase().replace(/[^a-z0-9_-]/g, "").slice(0, 40);
  return v || null;
}

/* Coarse geography only: the CDN's country header (cf-ipcountry, with
   the x-vercel-ip-country fallback the stack also provides), validated
   by the smartlink-routing normalizer — one source of truth for what
   counts as a territory code ('XX'/unknown is dropped), shared with
   the creator-entered routing keys so a stored key can only ever match
   a real signal. The fan's IP is never read or stored. */
function requestCountry(req: Request): string | null {
  return normalizeCountryCode(req.get("cf-ipcountry") ?? req.get("x-vercel-ip-country"));
}

/* ─── Smartlink territory / language routing (Stack-100 #3 W3) ────────
   Creator-entered routed destinations live in two jsonb columns on
   distribution_releases (migration HELD — .lane/MIGRATION-NEEDED.md).
   Every read goes through this guarded probe, the release_landing_
   content discipline: a missing column on an older install degrades
   to "no routing configured" (ready: false), never an error. Stored
   maps are re-sanitized on read so a row written any other way can
   never route a fan to a bent URL. */
interface SmartlinkRoutingConfig {
  ready: boolean;
  territoryDestinations: DestinationMap;
  languageDestinations: DestinationMap;
}

async function loadSmartlinkRouting(releaseId: string): Promise<SmartlinkRoutingConfig> {
  try {
    const r = await db.execute(sql`
      SELECT smartlink_territory_destinations, smartlink_language_destinations
      FROM distribution_releases WHERE id = ${releaseId} LIMIT 1
    `);
    const row = r.rows[0] as {
      smartlink_territory_destinations?: unknown;
      smartlink_language_destinations?: unknown;
    } | undefined;
    if (!row) return { ready: true, territoryDestinations: {}, languageDestinations: {} };
    return {
      ready: true,
      territoryDestinations: sanitizeDestinationMap(row.smartlink_territory_destinations, "territory"),
      languageDestinations: sanitizeDestinationMap(row.smartlink_language_destinations, "language"),
    };
  } catch {
    return { ready: false, territoryDestinations: {}, languageDestinations: {} };
  }
}

/** Resolve the routed destination for THIS request (public landing +
    routed-click recording share it, so a recorded rule always matches
    the destination the fan was actually shown). */
async function routedDestinationForRequest(
  req: Request,
  releaseId: string,
): Promise<SmartlinkRoutedDestination | null> {
  const config = await loadSmartlinkRouting(releaseId);
  return resolveSmartlinkDestination({
    territoryDestinations: config.territoryDestinations,
    languageDestinations: config.languageDestinations,
    country: requestCountry(req),
    acceptLanguage: req.get("accept-language"),
  });
}

interface SmartlinkTarget { linkKey: string; linkTitle: string }
async function resolveSmartlinkTarget(
  release: { id: string; platformLinks: Record<string, string>; bonusUrl: string | null },
  kind: string,
  key: string,
  routed: SmartlinkRoutedDestination | null = null,
): Promise<SmartlinkTarget | null> {
  if (kind === "routed") {
    /* The routed destination is resolved server-side from the fan's
       own signals — the client names no URL and no rule, so a tap can
       only ever record the route this request actually resolves to.
       link_key/link_title carry which rule fired into the existing
       per-link analytics (no schema change needed). */
    if (!routed) return null;
    return routed.rule === "territory"
      ? { linkKey: "routed:territory", linkTitle: `Territory route (${routed.country})` }
      : { linkKey: "routed:language", linkTitle: `Language route (${routed.language})` };
  }
  if (kind === "platform") {
    if (!PRESAVE_LINK_PLATFORMS.has(key) || !release.platformLinks[key]) return null;
    return { linkKey: key, linkTitle: (PLATFORM_LABEL as Record<string, string>)[key] ?? key };
  }
  if (kind === "bonus") {
    return release.bonusUrl ? { linkKey: "bonus", linkTitle: "Bonus content" } : null;
  }
  /* video / store / social ride the landing-content extras table. */
  let landing: { video_url: string | null; store_url: string | null; social_links: Record<string, string> | null } | null = null;
  try {
    const lr = await db.execute(sql`
      SELECT video_url, store_url, social_links FROM release_landing_content WHERE release_id = ${release.id} LIMIT 1
    `);
    landing = (lr.rows[0] as { video_url: string | null; store_url: string | null; social_links: Record<string, string> | null } | undefined) ?? null;
  } catch { /* extras table absent on older installs — target stays unresolved */ }
  if (!landing) return null;
  if (kind === "video") return landing.video_url ? { linkKey: "video", linkTitle: "Video" } : null;
  if (kind === "store") return landing.store_url ? { linkKey: "store", linkTitle: "Store" } : null;
  if (kind === "social") {
    const socials = landing.social_links ?? {};
    if (!key || !socials[key]) return null;
    return { linkKey: `social:${key}`, linkTitle: key === "x" ? "X" : key.charAt(0).toUpperCase() + key.slice(1) };
  }
  return null;
}

const linkEventSchema = z.object({
  channel: z.string().max(120).optional().default(""),
});

const linkClickSchema = z.object({
  kind: z.enum(["platform", "video", "store", "social", "bonus", "routed"]).optional().default("platform"),
  key: z.string().max(60).optional().default(""),
  channel: z.string().max(120).optional().default(""),
});

async function recordLinkEvent(
  req: Request,
  releaseId: string,
  ownerId: string,
  kind: "view" | "click",
  target: SmartlinkTarget | null,
  channelRaw: string,
): Promise<void> {
  await db.execute(sql`
    INSERT INTO release_link_clicks (id, release_id, user_id, kind, link_key, link_title, channel, referrer, country)
    VALUES (${randomUUID()}, ${releaseId}, ${ownerId}, ${kind}, ${target?.linkKey ?? ""}, ${target?.linkTitle ?? ""},
            ${cleanChannel(channelRaw)}, ${req.get("referer") ?? req.get("referrer") ?? null}, ${requestCountry(req)})
  `);
}

router.post("/distribution/presave/:slug/view", publicApiLimiter, async (req, res) => {
  const slug = Array.isArray(req.params.slug) ? req.params.slug[0] : req.params.slug;
  const release = await getPublicReleaseBySlug(slug ?? "");
  if (!release) {
    res.status(404).json({ error: "Pre-save link not found." });
    return;
  }
  const parsed = linkEventSchema.safeParse(req.body ?? {});
  try {
    await recordLinkEvent(req, release.id, release.userId, "view", null, parsed.success ? parsed.data.channel : "");
  } catch (err) {
    /* Analytics must never break the fan's page — the bio-click rule. */
    logger.error({ err }, "[distribution] smartlink view track failed");
  }
  res.json({ ok: true });
});

router.post("/distribution/presave/:slug/click", publicApiLimiter, async (req, res) => {
  const slug = Array.isArray(req.params.slug) ? req.params.slug[0] : req.params.slug;
  const release = await getPublicReleaseBySlug(slug ?? "");
  if (!release) {
    res.status(404).json({ error: "Pre-save link not found." });
    return;
  }
  const parsed = linkClickSchema.safeParse(req.body ?? {});
  if (!parsed.success) {
    res.status(400).json({ error: "Invalid click data." });
    return;
  }
  try {
    const full = await db.execute(sql`
      SELECT presave_platform_links FROM distribution_releases WHERE id = ${release.id} LIMIT 1
    `);
    const row = (full.rows[0] ?? {}) as { presave_platform_links?: Record<string, string> | null };
    const routed = parsed.data.kind === "routed"
      ? await routedDestinationForRequest(req, release.id)
      : null;
    const target = await resolveSmartlinkTarget(
      { id: release.id, platformLinks: row.presave_platform_links ?? {}, bonusUrl: release.bonusUrl },
      parsed.data.kind,
      parsed.data.key.trim().toLowerCase(),
      routed,
    );
    if (!target) {
      res.status(400).json({ error: "That link isn't on this release page." });
      return;
    }
    await recordLinkEvent(req, release.id, release.userId, "click", target, parsed.data.channel);
    res.json({ ok: true });
  } catch (err) {
    logger.error({ err }, "[distribution] smartlink click track failed");
    res.json({ ok: true });
  }
});

const presaveSettingsSchema = z.object({
  headline: z.string().max(140).optional(),
  platformLinks: z.record(z.string(), z.string().max(500)).optional(),
  bonusUrl: z.string().max(500).optional(),
  /* Retargeting pixels (migration 0187) — the creator's own IDs. */
  metaPixelId: z.string().max(64).optional(),
  tiktokPixelId: z.string().max(64).optional(),
  googleTagId: z.string().max(64).optional(),
  /* Smartlink territory / language routing (Stack-100 #3 W3):
     country code → destination URL, language code → destination URL.
     Shape-checked loosely here; cleanTerritoryDestinations /
     cleanLanguageDestinations produce the specific refusal messages. */
  territoryDestinations: z.record(z.string().max(40), z.string().max(2000)).optional(),
  languageDestinations: z.record(z.string().max(40), z.string().max(2000)).optional(),
});

const PRESAVE_LINK_PLATFORMS = new Set([
  "spotify", "apple_music", "youtube_music", "tiktok",
  "amazon_music", "deezer", "tidal",
]);

function cleanUrl(value: string): string | null {
  const v = value.trim();
  if (!v) return null;
  if (!/^https?:\/\//i.test(v)) return null;
  return v;
}

router.patch("/distribution/releases/:id/presave-settings", requireAuth, async (req, res) => {
  try {
    const release = await getOwnedRelease(releaseId(req), req.userId!);
    if (!release) {
      res.status(404).json({ error: "Release not found." });
      return;
    }
    const parsed = presaveSettingsSchema.safeParse(req.body ?? {});
    if (!parsed.success) {
      res.status(400).json({ error: "Invalid pre-save settings." });
      return;
    }
    const { headline, platformLinks, bonusUrl, metaPixelId, tiktokPixelId, googleTagId, territoryDestinations, languageDestinations } = parsed.data;

    /* Territory / language routing: probed + validated BEFORE any
       mutation, so a refused routing save changes nothing at all.
       Pre-migration installs (routing columns absent) answer an
       honest 503 for a routing save — the rest of the settings rail
       keeps working there (see loadSmartlinkRouting). */
    const routingTouched = territoryDestinations !== undefined || languageDestinations !== undefined;
    let routingConfig: SmartlinkRoutingConfig | null = null;
    let nextTerritory: DestinationMap | null = null;
    let nextLanguage: DestinationMap | null = null;
    if (routingTouched) {
      routingConfig = await loadSmartlinkRouting(release.id);
      if (!routingConfig.ready) {
        res.status(503).json({
          error: "smartlink_routing_not_ready",
          message: "Territory routing isn't switched on for this install yet — nothing was saved.",
        });
        return;
      }
      const terr = cleanTerritoryDestinations(territoryDestinations, routingConfig.territoryDestinations);
      if (!terr.ok) { res.status(400).json({ error: terr.error }); return; }
      const lang = cleanLanguageDestinations(languageDestinations, routingConfig.languageDestinations);
      if (!lang.ok) { res.status(400).json({ error: lang.error }); return; }
      nextTerritory = terr.value;
      nextLanguage = lang.value;
    }

    /* Keep only known platform keys with real http(s) URLs. */
    const links: Record<string, string> = {};
    if (platformLinks) {
      for (const [key, value] of Object.entries(platformLinks)) {
        const clean = cleanUrl(value);
        if (clean && PRESAVE_LINK_PLATFORMS.has(key)) links[key] = clean;
      }
    }

    const current = await db.execute(sql`
      SELECT presave_headline, presave_platform_links, presave_bonus_url,
             meta_pixel_id, tiktok_pixel_id, google_tag_id
      FROM distribution_releases WHERE id = ${release.id}
    `);
    const cur = (current.rows[0] ?? {}) as {
      presave_headline?: string | null; presave_platform_links?: Record<string, string> | null; presave_bonus_url?: string | null;
      meta_pixel_id?: string | null; tiktok_pixel_id?: string | null; google_tag_id?: string | null;
    };
    const currentLinks = (cur.presave_platform_links ?? {}) as Record<string, string>;
    const merged = platformLinks ? links : currentLinks;
    const nextHeadline = headline !== undefined ? headline.trim() || null : (cur.presave_headline ?? null);
    const nextBonus = bonusUrl !== undefined ? cleanUrl(bonusUrl) : (cur.presave_bonus_url ?? null);

    /* Retargeting pixels: invalid IDs are refused, never stored bent. */
    const metaPx = cleanPixelId("meta", metaPixelId, cur.meta_pixel_id ?? null);
    if (!metaPx.ok) { res.status(400).json({ error: metaPx.error }); return; }
    const tiktokPx = cleanPixelId("tiktok", tiktokPixelId, cur.tiktok_pixel_id ?? null);
    if (!tiktokPx.ok) { res.status(400).json({ error: tiktokPx.error }); return; }
    const googlePx = cleanPixelId("google", googleTagId, cur.google_tag_id ?? null);
    if (!googlePx.ok) { res.status(400).json({ error: googlePx.error }); return; }

    await db.execute(sql`
      UPDATE distribution_releases
      SET presave_headline = ${nextHeadline},
          presave_platform_links = ${JSON.stringify(merged)}::jsonb,
          presave_bonus_url = ${nextBonus},
          meta_pixel_id = ${metaPx.value},
          tiktok_pixel_id = ${tiktokPx.value},
          google_tag_id = ${googlePx.value},
          updated_at = now()
      WHERE id = ${release.id}
    `);
    if (routingTouched && nextTerritory && nextLanguage) {
      await db.execute(sql`
        UPDATE distribution_releases
        SET smartlink_territory_destinations = ${JSON.stringify(nextTerritory)}::jsonb,
            smartlink_language_destinations = ${JSON.stringify(nextLanguage)}::jsonb,
            updated_at = now()
        WHERE id = ${release.id}
      `);
      routingConfig = { ready: true, territoryDestinations: nextTerritory, languageDestinations: nextLanguage };
    }
    if (!routingConfig) routingConfig = await loadSmartlinkRouting(release.id);
    res.json({
      ok: true,
      settings: {
        headline: nextHeadline,
        platformLinks: merged,
        bonusUrl: nextBonus,
        pixels: { metaPixelId: metaPx.value, tiktokPixelId: tiktokPx.value, googleTagId: googlePx.value },
        territoryDestinations: routingConfig.territoryDestinations,
        languageDestinations: routingConfig.languageDestinations,
        routingReady: routingConfig.ready,
      },
    });
  } catch (err) {
    logger.error({ err }, "[distribution] presave settings save failed");
    res.status(500).json({ error: "Couldn't save pre-save settings — try again." });
  }
});

router.get("/distribution/releases/:id/presave-stats", requireAuth, async (req, res) => {
  try {
    const release = await getOwnedRelease(releaseId(req), req.userId!);
    if (!release) {
      res.status(404).json({ error: "Release not found." });
      return;
    }
    const [followCount, shareCount, recent, settingsRow] = await Promise.all([
      db.execute(sql`SELECT COUNT(*) AS c FROM presave_follows WHERE release_id = ${release.id}`),
      db.execute(sql`SELECT COUNT(*) AS c FROM presave_shares WHERE release_id = ${release.id}`),
      db.execute(sql`
        SELECT email, name, platform, created_at
        FROM presave_follows
        WHERE release_id = ${release.id}
        ORDER BY created_at DESC
        LIMIT 50
      `),
      db.execute(sql`
        SELECT presave_headline, presave_platform_links, presave_bonus_url,
               meta_pixel_id, tiktok_pixel_id, google_tag_id
        FROM distribution_releases
        WHERE id = ${release.id}
        LIMIT 1
      `),
    ]);
    const s = (settingsRow.rows[0] ?? {}) as {
      presave_headline?: string | null; presave_platform_links?: Record<string, string> | null; presave_bonus_url?: string | null;
      meta_pixel_id?: string | null; tiktok_pixel_id?: string | null; google_tag_id?: string | null;
    };
    /* Smartlink analytics (migration 0187): views + outbound clicks with
       per-link / per-channel / per-country splits, bio-dashboard style.
       A pre-0187 install has no events table — answer null (not
       collected) rather than dressing an absence up as zeros. */
    let linkAnalytics: {
      views: number; clicks: number; clicksLast7d: number;
      perLink: Array<{ linkKey: string; linkTitle: string; clicks: number }>;
      perChannel: Array<{ channel: string; clicks: number }>;
      perCountry: Array<{ country: string; clicks: number }>;
    } | null = null;
    try {
      const [totals, perLinkRows, perChannelRows, perCountryRows, recentRows] = await Promise.all([
        db.execute(sql`SELECT kind, COUNT(*) AS c FROM release_link_clicks WHERE release_id = ${release.id} GROUP BY kind`),
        db.execute(sql`
          SELECT link_key, link_title, COUNT(*) AS c FROM release_link_clicks
          WHERE release_id = ${release.id} AND kind = 'click'
          GROUP BY link_key, link_title ORDER BY c DESC LIMIT 50`),
        db.execute(sql`
          SELECT channel, COUNT(*) AS c FROM release_link_clicks
          WHERE release_id = ${release.id} AND kind = 'click' AND channel IS NOT NULL
          GROUP BY channel ORDER BY c DESC LIMIT 20`),
        db.execute(sql`
          SELECT country, COUNT(*) AS c FROM release_link_clicks
          WHERE release_id = ${release.id} AND kind = 'click' AND country IS NOT NULL
          GROUP BY country ORDER BY c DESC LIMIT 50`),
        db.execute(sql`
          SELECT COUNT(*) AS c FROM release_link_clicks
          WHERE release_id = ${release.id} AND kind = 'click' AND created_at > NOW() - INTERVAL '7 days'`),
      ]);
      const totalsMap = new Map((totals.rows as Array<{ kind: string; c: string | number }>).map((r) => [r.kind, Number(r.c ?? 0)]));
      linkAnalytics = {
        views: totalsMap.get("view") ?? 0,
        clicks: totalsMap.get("click") ?? 0,
        clicksLast7d: Number((recentRows.rows[0] as { c?: string | number } | undefined)?.c ?? 0),
        perLink: (perLinkRows.rows as Array<{ link_key: string; link_title: string; c: string | number }>)
          .map((r) => ({ linkKey: r.link_key, linkTitle: r.link_title, clicks: Number(r.c ?? 0) })),
        perChannel: (perChannelRows.rows as Array<{ channel: string; c: string | number }>)
          .map((r) => ({ channel: r.channel, clicks: Number(r.c ?? 0) })),
        perCountry: (perCountryRows.rows as Array<{ country: string; c: string | number }>)
          .map((r) => ({ country: r.country, clicks: Number(r.c ?? 0) })),
      };
    } catch { linkAnalytics = null; }
    const routingConfig = await loadSmartlinkRouting(release.id);
    res.json({
      settings: {
        headline: s.presave_headline ?? null,
        platformLinks: s.presave_platform_links ?? {},
        bonusUrl: s.presave_bonus_url ?? null,
        pixels: {
          metaPixelId: s.meta_pixel_id ?? null,
          tiktokPixelId: s.tiktok_pixel_id ?? null,
          googleTagId: s.google_tag_id ?? null,
        },
        territoryDestinations: routingConfig.territoryDestinations,
        languageDestinations: routingConfig.languageDestinations,
        routingReady: routingConfig.ready,
      },
      linkAnalytics,
      followers: Number((followCount.rows[0] as { c: string | number }).c ?? 0),
      shares: Number((shareCount.rows[0] as { c: string | number }).c ?? 0),
      recentFollows: recent.rows as Array<{
        email: string; name: string | null; platform: string | null; created_at: string;
      }>,
    });
  } catch (err) {
    logger.error({ err }, "[distribution] presave stats failed");
    res.status(500).json({ error: "Couldn't load pre-save stats — try again." });
  }
});

/* ─── Too Lost delivery webhook ─────────────────────────────────────────────
   POST /api/distribution/webhooks/toolost — real-time delivery status.
   TO-CONFIRM: exact signature scheme in the Too Lost developer docs. This
   implementation expects an HMAC-SHA256 hex digest of the raw body in the
   `x-toolost-signature` header, keyed by TOOLOST_WEBHOOK_SECRET. Update to
   match the docs before going live. */
router.post(
  "/distribution/webhooks/toolost",
  expressRawBody(),
  async (req: Request, res: Response) => {
    const secret = process.env["TOOLOST_WEBHOOK_SECRET"];
    if (!secret) {
      res.status(503).json({ error: "Delivery webhooks are not configured." });
      return;
    }
    const signature = req.header("x-toolost-signature") ?? "";
    const raw = (req as Request & { rawBody?: Buffer }).rawBody ?? Buffer.from("");
    const expected = createHmac("sha256", secret).update(raw).digest("hex");
    const a = Buffer.from(signature);
    const b = Buffer.from(expected);
    if (a.length !== b.length || !timingSafeEqual(a, b)) {
      res.status(401).json({ error: "Bad webhook signature." });
      return;
    }
    try {
      const body = JSON.parse(raw.toString("utf8")) as {
        external_id?: string;
        deliveries?: Array<{ store?: string; platform?: string; status?: string; detail?: string }>;
      };
      if (!body.external_id || !Array.isArray(body.deliveries)) {
        res.status(400).json({ error: "Malformed webhook payload." });
        return;
      }
      const releaseId = body.external_id;
      const existing = await getOwnedReleaseUnsafe(releaseId);
      if (!existing) {
        res.status(404).json({ error: "Unknown release." });
        return;
      }
      const now = new Date().toISOString();
      const statuses = body.deliveries.map((d) => {
        const native = String(d.status ?? "").toLowerCase();
        let status: PlatformDeliveryStatus = "pending";
        if (/live|published|available/.test(native)) status = "live";
        else if (/deliver/.test(native)) status = "delivered";
        else if (/fail|reject|error/.test(native)) status = "failed";
        else if (/queue/.test(native)) status = "queued";
        return {
          platform: d.store ?? d.platform ?? "unknown",
          status,
          detail: d.detail,
          updatedAt: now,
        };
      });
      await db.execute(sql`
        UPDATE distribution_releases
        SET platform_statuses = ${JSON.stringify(statuses)}::jsonb, updated_at = now()
        WHERE id = ${releaseId}
      `);
      const done = statuses.every((s) => s.status === "live" || s.status === "failed");
      if (done) activeDeliveries.delete(releaseId);
      res.json({ ok: true });
    } catch (err) {
      logger.error({ err }, "[distribution] webhook failed");
      res.status(500).json({ error: "Webhook processing failed." });
    }
  },
);

/** express.raw() for the webhook route only — must not disturb the JSON body
    parser used by every other route. */
function expressRawBody() {
  return expressRaw({ type: "application/json" });
}

export default router;
