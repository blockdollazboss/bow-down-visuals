import { Router, type Request, type Response } from "express";
import { z } from "zod";
import { eq, and, desc } from "drizzle-orm";
import {
  db,
  liveShopProductsTable,
  liveShopStreamsTable,
  liveShopSalesTable,
  liveShopAlertsTable,
  platformFeeCents,
  LIVE_SHOPPING_FEE_BPS,
} from "@workspace/db";
import { requireAuth } from "../middlewares/require-auth";
import { getOpenAI, getTextModel, LOW_REASONING_PARAMS } from "../lib/ai-clients";
import {
  chargeCredits,
  refundCredits,
  buildChargeIdempotencyKey,
  voidChargeIdempotencyKey,
  OutOfCreditsError,
} from "../lib/credits";
import {
  findStoredGenerationResult,
  storeGenerationResult,
} from "../lib/generation-stored-results";
import { publicApiLimiter } from "../lib/rate-limit";
import { logger } from "../lib/logger";
import { mirrorExternalMediaUrl } from "../lib/mirrorMedia";
import { refreshSupabaseStorageUrl } from "../lib/objectStorage";
import {
  createPaymentCheckout,
  retrieveCheckoutSession,
  refundCheckoutSessionPayment,
  checkoutBaseUrl,
  isCheckoutTestMode,
  type PaymentCheckoutInput,
} from "../lib/stripe-checkout";
import { isEmbeddedCheckoutEnabled } from "../lib/embedded-checkout";

/* Mirror-on-save (2026-10-13 law): live-shop product images are re-hosted
   into permanent storage at save time; the serializer mints a fresh signed
   URL from the stored ref on every read. */

/* ── Live Shopping (v1) ──────────────────────────────────────────────────
   Creators sell products during live streams: product catalog, selling
   sessions with a pinned overlay product, recorded sales with a 5% platform
   fee, and a purchase-alert feed the overlay polls for popups.

   Pricing (standing rule: pure interface is free):
   - Catalog / streams / overlay / dashboard: FREE (no AI, no compute burn).
   - The business model is the 5% transaction fee on platform sales.
   - One paid AI endpoint: POST /live-shopping/ai-description — 1 credit for
     an AI-written product description, charged BEFORE the model call and
     refunded if the provider fails (same pattern as hook-studio).

   Checkout (0132, never fake a transaction):
   - The default buy path is ON-platform: POST /live-shopping/checkout
     starts a TEST-mode checkout at the product's listed price, and
     the sale (status 'paid') is recorded by settleLiveShopSession —
     reached from POST /live-shopping/verify on the buyer's return
     AND from the Stripe webhook when the buyer never returns
     (WEBHOOK-SETTLE, stack1200) — only for a paid session.
     Displayed = charged.
   - `external_url` stays as the creator's own off-platform link — a
     secondary option, never the default buy path.
   - Q150: a purchase tied to a stream is only possible while that
     stream's status is 'live'. Checkout refuses a non-live stream
     before any Stripe session exists (zero charge); verify refuses —
     and auto-refunds — a paid session whose stream is no longer live,
     so no paid sale is ever recorded against an ended stream. The
     manual sales + purchase-alert rails enforce the same refusal.
   - POST /live-shopping/sales and /streams/:id/alerts still record TEST
     sales/alerts for overlay demos; those rows keep status 'test' and
     the dashboard labels them separately from paid sales forever.
   - Ownership is enforced on every row: users can only touch their own.

   Endpoints (all authed):
   GET    /live-shopping/catalog             → { products, fee_bps } (free)
   POST   /live-shopping/products            → create product (free)
   PATCH  /live-shopping/products/:id        → update own product (free)
   DELETE /live-shopping/products/:id        → delete own product (free)
   GET    /live-shopping/streams             → own streams, newest first (free)
   POST   /live-shopping/streams             → start a selling session (free)
   PATCH  /live-shopping/streams/:id         → { status?, pinned_product_id? } (free)
   POST   /live-shopping/streams/:id/alerts  → record TEST purchase alert (free)
   GET    /live-shopping/streams/:id/alerts  → alert feed for the overlay (free)
   POST   /live-shopping/sales               → record TEST sale (free)
   POST   /live-shopping/checkout             → start on-platform checkout
   POST   /live-shopping/verify              → verify paid session → paid sale
   GET    /live-shopping/dashboard           → revenue per stream (free)
   POST   /live-shopping/ai-description      → AI product description (1 credit) */

const router = Router();

export const AI_DESCRIPTION_CREDIT_COST =
  Number(process.env["LIVE_SHOPPING_AI_DESC_CREDITS"]) || 100;

/* Q150 — a stream that is not live cannot sell. Only status 'live'
   accepts purchases; 'scheduled' (not started) and 'ended' (finished)
   streams refuse every purchase entry point at the server rail with
   409 STREAM_NOT_LIVE — the same refusal shape as live-tips /
   live-tickets / live-chat. Purchases with no stream_id are catalog
   purchases, not tied to a stream, and are unaffected. */
export function isLiveStreamStatus(status: unknown): boolean {
  return status === "live";
}

const STREAM_NOT_LIVE_ERROR =
  "This stream has ended — purchases are closed. Live shopping is only available while the stream is live.";

/* ── Shop-session expiry (parity with broadcasts) ──────────────────────
   A selling session used to stay 'live' forever: the only transition
   out was the seller pressing End Stream, so a closed tab left a
   session the seller surface — and the money rail's STREAM_NOT_LIVE
   check — trusted indefinitely (an October session was still "live"
   in November, with no broadcast anywhere behind it). Broadcasts
   solved the same zombie problem with a 12h cap reconciled lazily on
   read (routes/live-streams reconcileStale); shop sessions get the
   identical discipline and the identical cap: a 'live' session older
   than the cap is ended (status + ended_at persisted) wherever it is
   read, before the read answers. */
export const SHOP_SESSION_MAX_LIVE_MS = 12 * 60 * 60 * 1000;

type LiveShopStreamRow = typeof liveShopStreamsTable.$inferSelect;

function shopSessionStartMs(row: LiveShopStreamRow): number {
  /* started_at is stamped when a session goes live; a row without one
     falls back to its creation time. */
  const t = row.started_at ?? row.created_at;
  return t instanceof Date ? t.getTime() : Date.parse(String(t));
}

async function endShopSessionRow(row: LiveShopStreamRow): Promise<LiveShopStreamRow> {
  const now = new Date();
  const updated = await db
    .update(liveShopStreamsTable)
    .set({ status: "ended", ended_at: now, updated_at: now })
    .where(eq(liveShopStreamsTable.id, row.id))
    .returning();
  return updated[0] ?? { ...row, status: "ended", ended_at: now, updated_at: now };
}

/** A 'live' shop session past the 12h cap is a zombie (the seller
 *  closed the tab) — end it lazily wherever it's read, so no surface
 *  and no money check ever trusts it as live. Sessions inside the
 *  cap, and sessions that are not live, pass through untouched. */
export async function reconcileStaleShopSession(row: LiveShopStreamRow): Promise<LiveShopStreamRow> {
  if (row.status !== "live") return row;
  const started = shopSessionStartMs(row);
  if (!Number.isFinite(started) || Date.now() - started <= SHOP_SESSION_MAX_LIVE_MS) return row;
  return endShopSessionRow(row);
}

export async function reconcileStaleShopSessions(rows: LiveShopStreamRow[]): Promise<LiveShopStreamRow[]> {
  return Promise.all(rows.map((r) => reconcileStaleShopSession(r)));
}

export const productSchema = z.object({
  name: z.string().trim().min(1, "Product name is required").max(120),
  price_cents: z.number().int().min(0).max(10_000_000),
  image_url: z.string().url().max(2048).optional().or(z.literal("")),
  external_url: z.string().url().max(2048).optional().or(z.literal("")),
  description: z.string().max(2000).optional(),
  is_active: z.boolean().optional(),
});

export const productUpdateSchema = productSchema.partial();

export const streamSchema = z.object({
  title: z.string().trim().min(1, "Stream title is required").max(160),
});

export const streamUpdateSchema = z.object({
  status: z.enum(["scheduled", "live", "ended"]).optional(),
  pinned_product_id: z.string().uuid().nullable().optional(),
});

export const alertSchema = z.object({
  product_id: z.string().uuid(),
  buyer_name: z.string().trim().max(80).default("A viewer"),
  quantity: z.number().int().min(1).max(99).default(1),
});

export const saleSchema = z.object({
  product_id: z.string().uuid(),
  stream_id: z.string().uuid().optional(),
  quantity: z.number().int().min(1).max(99).default(1),
});

export const checkoutSchema = z.object({
  product_id: z.string().uuid(),
  stream_id: z.string().uuid().optional(),
  quantity: z.number().int().min(1).max(99).default(1),
  /* Embedded checkout (owner law 2026-10-26: never leave the site):
     "embedded" asks createPaymentCheckout for the session's
     clientSecret so the buy form mounts on the page; absent/"hosted"
     keeps the hosted-URL shape. Honored only while the
     EMBEDDED_CHECKOUT kill switch is on. */
  uiMode: z.enum(["embedded", "hosted"]).optional(),
});

export const checkoutVerifySchema = z.object({
  sessionId: z.string().min(1).max(200),
});

const aiDescriptionSchema = z.object({
  name: z.string().trim().min(1, "Product name is required").max(120),
  selling_points: z.string().trim().max(1000).optional(),
});

/** Format cents as a human price string, e.g. 2499 → "$24.99". */
export function formatPrice(cents: number): string {
  return `$${(cents / 100).toFixed(2)}`;
}

/* Exported for the viewer-side shop read on the broadcast rail
   (routes/live-streams.ts GET /live-streams/:id/shop) — one serializer,
   so the prices a viewer sees are the seller rail's own, verbatim. */
export async function serializeProduct(row: typeof liveShopProductsTable.$inferSelect) {
  return {
    id: row.id,
    name: row.name,
    price_cents: row.price_cents,
    price: formatPrice(row.price_cents),
    image_url: row.image_url ? await refreshSupabaseStorageUrl(row.image_url) : row.image_url,
    external_url: row.external_url,
    description: row.description,
    is_active: row.is_active,
    created_at: row.created_at,
  };
}

/* ── Catalog ─────────────────────────────────────────────────────────── */

router.get("/live-shopping/catalog", requireAuth, async (req: Request, res: Response) => {
  const rows = await db
    .select()
    .from(liveShopProductsTable)
    .where(eq(liveShopProductsTable.user_id, req.userId!))
    .orderBy(desc(liveShopProductsTable.created_at));
  res.json({
    products: await Promise.all(rows.map(serializeProduct)),
    fee_bps: LIVE_SHOPPING_FEE_BPS,
    checkout_status: "live",
    testMode: isCheckoutTestMode(),
    note: "Platform checkout is live (test mode): buy buttons check out right here. Your external link stays available as a secondary option, and manually recorded sales are test sales.",
  });
});

router.post(
  "/live-shopping/products",
  requireAuth,
  publicApiLimiter,
  async (req: Request, res: Response) => {
    const parsed = productSchema.safeParse(req.body ?? {});
    if (!parsed.success) {
      res.status(400).json({
        error: "Invalid product.",
        details: parsed.error.issues.map((i) => ({ field: i.path.join("."), message: i.message })),
      });
      return;
    }
    const [row] = await db
      .insert(liveShopProductsTable)
      .values({
        user_id: req.userId!,
        name: parsed.data.name,
        price_cents: parsed.data.price_cents,
        image_url: parsed.data.image_url
          ? ((await mirrorExternalMediaUrl(parsed.data.image_url, { kind: "image", ownerKey: req.userId! })) ?? parsed.data.image_url)
          : null,
        external_url: parsed.data.external_url || null,
        description: parsed.data.description ?? null,
        is_active: parsed.data.is_active ?? true,
      })
      .returning();
    res.status(201).json({ product: await serializeProduct(row!) });
  },
);

router.patch(
  "/live-shopping/products/:id",
  requireAuth,
  publicApiLimiter,
  async (req: Request, res: Response) => {
    const parsed = productUpdateSchema.safeParse(req.body ?? {});
    if (!parsed.success) {
      res.status(400).json({
        error: "Invalid product update.",
        details: parsed.error.issues.map((i) => ({ field: i.path.join("."), message: i.message })),
      });
      return;
    }
    const existing = await db
      .select()
      .from(liveShopProductsTable)
      .where(
        and(
          eq(liveShopProductsTable.id, (req.params.id as string)),
          eq(liveShopProductsTable.user_id, req.userId!),
        ),
      )
      .limit(1);
    if (existing.length === 0) {
      res.status(404).json({ error: "Product not found." });
      return;
    }
    const updates: {
      name?: string;
      price_cents?: number;
      image_url?: string | null;
      external_url?: string | null;
      description?: string | null;
      is_active?: boolean;
      updated_at: Date;
    } = { updated_at: new Date() };
    if (parsed.data.name !== undefined) updates.name = parsed.data.name;
    if (parsed.data.price_cents !== undefined) updates.price_cents = parsed.data.price_cents;
    if (parsed.data.image_url !== undefined) {
      updates.image_url = parsed.data.image_url
        ? ((await mirrorExternalMediaUrl(parsed.data.image_url, { kind: "image", ownerKey: req.userId! })) ?? parsed.data.image_url)
        : null;
    }
    if (parsed.data.external_url !== undefined) updates.external_url = parsed.data.external_url || null;
    if (parsed.data.description !== undefined) updates.description = parsed.data.description ?? null;
    if (parsed.data.is_active !== undefined) updates.is_active = parsed.data.is_active;
    const [row] = await db
      .update(liveShopProductsTable)
      .set(updates)
      .where(eq(liveShopProductsTable.id, (req.params.id as string)))
      .returning();
    res.json({ product: await serializeProduct(row!) });
  },
);

router.delete(
  "/live-shopping/products/:id",
  requireAuth,
  publicApiLimiter,
  async (req: Request, res: Response) => {
    const deleted = await db
      .delete(liveShopProductsTable)
      .where(
        and(
          eq(liveShopProductsTable.id, (req.params.id as string)),
          eq(liveShopProductsTable.user_id, req.userId!),
        ),
      )
      .returning({ id: liveShopProductsTable.id });
    if (deleted.length === 0) {
      res.status(404).json({ error: "Product not found." });
      return;
    }
    res.json({ deleted: true });
  },
);

/* ── Streams (selling sessions) ──────────────────────────────────────── */

router.get("/live-shopping/streams", requireAuth, async (req: Request, res: Response) => {
  const rows = await reconcileStaleShopSessions(
    await db
      .select()
      .from(liveShopStreamsTable)
      .where(eq(liveShopStreamsTable.user_id, req.userId!))
      .orderBy(desc(liveShopStreamsTable.created_at)),
  );
  res.json({ streams: rows });
});

router.post(
  "/live-shopping/streams",
  requireAuth,
  publicApiLimiter,
  async (req: Request, res: Response) => {
    const parsed = streamSchema.safeParse(req.body ?? {});
    if (!parsed.success) {
      res.status(400).json({
        error: "Invalid stream.",
        details: parsed.error.issues.map((i) => ({ field: i.path.join("."), message: i.message })),
      });
      return;
    }
    const [row] = await db
      .insert(liveShopStreamsTable)
      .values({
        user_id: req.userId!,
        title: parsed.data.title,
        status: "live",
        started_at: new Date(),
      })
      .returning();
    res.status(201).json({ stream: row });
  },
);

router.patch(
  "/live-shopping/streams/:id",
  requireAuth,
  publicApiLimiter,
  async (req: Request, res: Response) => {
    const parsed = streamUpdateSchema.safeParse(req.body ?? {});
    if (!parsed.success) {
      res.status(400).json({
        error: "Invalid stream update.",
        details: parsed.error.issues.map((i) => ({ field: i.path.join("."), message: i.message })),
      });
      return;
    }
    const existing = await db
      .select()
      .from(liveShopStreamsTable)
      .where(
        and(
          eq(liveShopStreamsTable.id, (req.params.id as string)),
          eq(liveShopStreamsTable.user_id, req.userId!),
        ),
      )
      .limit(1);
    if (existing.length === 0) {
      res.status(404).json({ error: "Stream not found." });
      return;
    }
    /* A pinned product must belong to the same user. */
    if (parsed.data.pinned_product_id) {
      const product = await db
        .select({ id: liveShopProductsTable.id })
        .from(liveShopProductsTable)
        .where(
          and(
            eq(liveShopProductsTable.id, parsed.data.pinned_product_id),
            eq(liveShopProductsTable.user_id, req.userId!),
          ),
        )
        .limit(1);
      if (product.length === 0) {
        res.status(400).json({ error: "Pinned product not found." });
        return;
      }
    }
    const updates: {
      status?: string;
      pinned_product_id?: string | null;
      ended_at?: Date;
      updated_at: Date;
    } = { updated_at: new Date() };
    if (parsed.data.status !== undefined) {
      updates.status = parsed.data.status;
      if (parsed.data.status === "ended") updates.ended_at = new Date();
    }
    if (parsed.data.pinned_product_id !== undefined) {
      updates.pinned_product_id = parsed.data.pinned_product_id;
    }
    const [row] = await db
      .update(liveShopStreamsTable)
      .set(updates)
      .where(eq(liveShopStreamsTable.id, (req.params.id as string)))
      .returning();
    res.json({ stream: row });
  },
);

/* ── Purchase alerts (test alerts in v1) ─────────────────────────────── */

router.post(
  "/live-shopping/streams/:id/alerts",
  requireAuth,
  publicApiLimiter,
  async (req: Request, res: Response) => {
    const streamId = req.params.id as string;
    const stream = await db
      .select()
      .from(liveShopStreamsTable)
      .where(
        and(
          eq(liveShopStreamsTable.id, streamId),
          eq(liveShopStreamsTable.user_id, req.userId!),
        ),
      )
      .limit(1);
    if (stream.length === 0) {
      res.status(404).json({ error: "Stream not found." });
      return;
    }
    if (!isLiveStreamStatus((await reconcileStaleShopSession(stream[0]!)).status)) {
      res.status(409).json({ error: STREAM_NOT_LIVE_ERROR, code: "STREAM_NOT_LIVE" });
      return;
    }
    const parsed = alertSchema.safeParse(req.body ?? {});
    if (!parsed.success) {
      res.status(400).json({
        error: "Invalid alert.",
        details: parsed.error.issues.map((i) => ({ field: i.path.join("."), message: i.message })),
      });
      return;
    }
    const product = await db
      .select()
      .from(liveShopProductsTable)
      .where(
        and(
          eq(liveShopProductsTable.id, parsed.data.product_id),
          eq(liveShopProductsTable.user_id, req.userId!),
        ),
      )
      .limit(1);
    if (product.length === 0) {
      res.status(400).json({ error: "Product not found." });
      return;
    }
    const totalCents = product[0]!.price_cents * parsed.data.quantity;
    const [alert] = await db
      .insert(liveShopAlertsTable)
      .values({
        user_id: req.userId!,
        stream_id: streamId,
        product_id: parsed.data.product_id,
        buyer_name: parsed.data.buyer_name,
        quantity: parsed.data.quantity,
        total_cents: totalCents,
      })
      .returning();
    res.status(201).json({
      alert,
      product_name: product[0]!.name,
      total: formatPrice(totalCents),
      test: true,
      note: "Test alert — platform checkout is coming soon; this is not a real purchase.",
    });
  },
);

router.get(
  "/live-shopping/streams/:id/alerts",
  requireAuth,
  async (req: Request, res: Response) => {
    const stream = await db
      .select({ id: liveShopStreamsTable.id })
      .from(liveShopStreamsTable)
      .where(
        and(
          eq(liveShopStreamsTable.id, (req.params.id as string)),
          eq(liveShopStreamsTable.user_id, req.userId!),
        ),
      )
      .limit(1);
    if (stream.length === 0) {
      res.status(404).json({ error: "Stream not found." });
      return;
    }
    const after = typeof req.query.after === "string" ? req.query.after : null;
    const alerts = await db
      .select()
      .from(liveShopAlertsTable)
      .where(eq(liveShopAlertsTable.stream_id, (req.params.id as string)))
      .orderBy(desc(liveShopAlertsTable.created_at))
      .limit(50);
    res.json({
      alerts: (after ? alerts.filter((a) => a.created_at > new Date(after)) : alerts).map((a) => ({
        ...a,
        total: formatPrice(a.total_cents),
      })),
    });
  },
);

/* ── Sales (test sales in v1) + dashboard ────────────────────────────── */

router.post(
  "/live-shopping/sales",
  requireAuth,
  publicApiLimiter,
  async (req: Request, res: Response) => {
    const parsed = saleSchema.safeParse(req.body ?? {});
    if (!parsed.success) {
      res.status(400).json({
        error: "Invalid sale.",
        details: parsed.error.issues.map((i) => ({ field: i.path.join("."), message: i.message })),
      });
      return;
    }
    const product = await db
      .select()
      .from(liveShopProductsTable)
      .where(
        and(
          eq(liveShopProductsTable.id, parsed.data.product_id),
          eq(liveShopProductsTable.user_id, req.userId!),
        ),
      )
      .limit(1);
    if (product.length === 0) {
      res.status(400).json({ error: "Product not found." });
      return;
    }
    if (parsed.data.stream_id) {
      const stream = await db
        .select()
        .from(liveShopStreamsTable)
        .where(
          and(
            eq(liveShopStreamsTable.id, parsed.data.stream_id),
            eq(liveShopStreamsTable.user_id, req.userId!),
          ),
        )
        .limit(1);
      if (stream.length === 0) {
        res.status(400).json({ error: "Stream not found." });
        return;
      }
      if (!isLiveStreamStatus((await reconcileStaleShopSession(stream[0]!)).status)) {
        res.status(409).json({ error: STREAM_NOT_LIVE_ERROR, code: "STREAM_NOT_LIVE" });
        return;
      }
    }
    const totalCents = product[0]!.price_cents * parsed.data.quantity;
    const feeCents = platformFeeCents(totalCents);
    const [sale] = await db
      .insert(liveShopSalesTable)
      .values({
        user_id: req.userId!,
        stream_id: parsed.data.stream_id ?? null,
        product_id: parsed.data.product_id,
        quantity: parsed.data.quantity,
        price_cents: product[0]!.price_cents,
        platform_fee_cents: feeCents,
      })
      .returning();
    res.status(201).json({
      sale,
      product_name: product[0]!.name,
      total: formatPrice(totalCents),
      platform_fee: formatPrice(feeCents),
      creator_payout: formatPrice(totalCents - feeCents),
      test: true,
      note: "Test sale — platform checkout is coming soon; this is not a real payment.",
    });
  },
);

/* ── On-platform checkout (0132) ─────────────────────────────────────────
   Default buy path: a viewer buys without leaving the platform. The
   amount is the product's listed price × quantity — the same number the
   product card displays. A 'paid' sale exists only after verify. */

router.post(
  "/live-shopping/checkout",
  requireAuth,
  publicApiLimiter,
  async (req: Request, res: Response) => {
    const parsed = checkoutSchema.safeParse(req.body ?? {});
    if (!parsed.success) {
      res.status(400).json({
        error: "Invalid checkout.",
        details: parsed.error.issues.map((i) => ({ field: i.path.join("."), message: i.message })),
      });
      return;
    }
    const product = await db
      .select()
      .from(liveShopProductsTable)
      .where(eq(liveShopProductsTable.id, parsed.data.product_id))
      .limit(1);
    const row = product[0];
    if (!row || !row.is_active) {
      res.status(404).json({ error: "Product not found." });
      return;
    }
    if (row.user_id === req.userId) {
      res.status(400).json({ error: "You can't buy your own product." });
      return;
    }
    if (parsed.data.stream_id) {
      const stream = await db
        .select()
        .from(liveShopStreamsTable)
        .where(
          and(
            eq(liveShopStreamsTable.id, parsed.data.stream_id),
            eq(liveShopStreamsTable.user_id, row.user_id),
          ),
        )
        .limit(1);
      if (stream.length === 0) {
        res.status(400).json({ error: "Stream not found." });
        return;
      }
      /* Q150: refuse BEFORE any Stripe session exists — zero charge.
         The gate reads the reconciled row: a session past the 12h cap
         is ended here first, so a zombie session can never sell. */
      if (!isLiveStreamStatus((await reconcileStaleShopSession(stream[0]!)).status)) {
        res.status(409).json({ error: STREAM_NOT_LIVE_ERROR, code: "STREAM_NOT_LIVE" });
        return;
      }
    }
    const totalCents = row.price_cents * parsed.data.quantity;
    if (totalCents <= 0) {
      res.status(400).json({ error: "This product has no price set." });
      return;
    }
    try {
      /* Completed-sale sequence for this exact purchase: a retry
         before verify records the sale reuses the original session,
         while the next purchase after that sale lands advances the
         sequence and gets a fresh session. */
      const priorPaidSales = await db
        .select()
        .from(liveShopSalesTable)
        .where(
          and(
            eq(liveShopSalesTable.buyer_user_id, req.userId!),
            eq(liveShopSalesTable.product_id, row.id),
            eq(liveShopSalesTable.quantity, parsed.data.quantity),
            eq(liveShopSalesTable.status, "paid"),
          ),
        );
      const completedPurchaseCount = priorPaidSales.filter(
        (sale) => (sale.stream_id ?? null) === (parsed.data.stream_id ?? null),
      ).length;
      const baseUrl = checkoutBaseUrl(req);
      const embeddedRequested =
        parsed.data.uiMode === "embedded" && isEmbeddedCheckoutEnabled();
      /* Metadata and amounts are identical either way — only the
         presentation differs, and the helper's idempotency key
         fingerprints the exact parameters, so each presentation is
         its own request (mirrors beats). */
      const checkoutInput: PaymentCheckoutInput = {
        amountCents: totalCents,
        productName: row.name,
        description: "Live shopping purchase",
        successUrl: `${baseUrl}/live-shopping?session_id={CHECKOUT_SESSION_ID}`,
        cancelUrl: `${baseUrl}/live-shopping`,
        metadata: {
          purchase_kind: "live_shop",
          product_id: row.id,
          seller_user_id: row.user_id,
          buyer_user_id: req.userId!,
          quantity: String(parsed.data.quantity),
          stream_id: parsed.data.stream_id ?? "",
          /* Checkout-LOCKED pricing (Lane V3 F4): verify compares
             against these, never the product's current price. */
          unit_price_cents: String(row.price_cents),
          total_cents: String(totalCents),
        },
        idempotency: {
          memberId: req.userId!,
          rail: "live-shopping",
          purchaseIntent: {
            productId: row.id,
            sellerUserId: row.user_id,
            streamId: parsed.data.stream_id ?? null,
            quantity: parsed.data.quantity,
            totalCents,
            completedPurchaseCount,
          },
        },
      };
      const session = embeddedRequested
        ? await createPaymentCheckout({ ...checkoutInput, uiMode: "embedded" })
        : await createPaymentCheckout(checkoutInput);
      res.json({
        /* Embedded sessions have no hosted URL — the clientSecret is
           what the page mounts (null on the hosted shape). */
        url: "url" in session ? session.url : null,
        clientSecret: "clientSecret" in session ? session.clientSecret : null,
        uiMode: embeddedRequested ? "embedded" : "hosted",
        sessionId: session.sessionId,
        totalCents,
        total: formatPrice(totalCents),
        testMode: isCheckoutTestMode(),
      });
    } catch (err) {
      logger.error({ err, productId: row.id }, "[live-shopping] checkout failed");
      res.status(500).json({ error: "Could not start checkout. Try again in a moment." });
    }
  },
);

/* ─── Live-shop settle (WEBHOOK-SETTLE, stack1200) ────────────────────
   ONE settle path takes a paid live-shop session to a recorded
   sale. Both completion paths run through it: the buyer's
   return-verify (below) and the Stripe webhook (stripe-webhook.ts,
   keyed on purchase_kind "live_shop"). Before the webhook door
   existed, verify was the ONLY path — the webhook had no branch
   for these sessions, so a paid purchase fell through the dispatch
   to the credit-grant tail's "missing user_id" warning, and a
   viewer who closed the tab after paying was charged with no sale
   recorded: no delivery record, no overlay alert. Exactly-once is
   the stripe_session_id unique index + the read-back below; the
   Q150 stream-ended refusal keeps its exact scope (UNRECORDED
   sessions only — a sale recorded while the stream was live stays
   a duplicate no-op even if the stream has since ended). Amounts
   stay checkout-locked; the settle returns the very { status,
   body } verify always answered. */

export interface LiveShopSettleResult {
  httpStatus: number;
  body: Record<string, unknown>;
}

/** Settle a paid live-shop checkout session. The caller asserts the
    session is paid (verify asks Stripe; the webhook trusts the
    signature-verified event) and names the buyer (verify: the
    signed-in user; the webhook: the session metadata's buyer — the
    ownership check below then trivially holds). */
export async function settleLiveShopSession(
  session: Awaited<ReturnType<typeof retrieveCheckoutSession>>,
  opts: { buyerUserId: string },
): Promise<LiveShopSettleResult> {
  const sessionId = session.id;
    const meta = session.metadata ?? {};
    if (meta["purchase_kind"] !== "live_shop" || !meta["product_id"] || !meta["seller_user_id"]) {
      return { httpStatus: 400, body: { error: "This session isn't a live shopping purchase." } };
    }
    if (meta["buyer_user_id"] !== opts.buyerUserId) {
      return { httpStatus: 403, body: { error: "This purchase doesn't belong to you." } };
    }
    try {
      /* Idempotency: the unique session index + this read-back make a
         double verify a no-op. */
      const existing = await db
        .select()
        .from(liveShopSalesTable)
        .where(eq(liveShopSalesTable.stripe_session_id, sessionId))
        .limit(1);
      const product = await db
        .select()
        .from(liveShopProductsTable)
        .where(eq(liveShopProductsTable.id, meta["product_id"]))
        .limit(1);
      const row = product[0];
      if (!row) {
        /* Paid, but the product was deleted after payment — the sale
           can NEVER be recorded (Lane V3 F3). Refund automatically;
           the claim is made only when the refund landed. */
        const refunded = await refundCheckoutSessionPayment(session);
        logger.error({ sessionId, refunded }, "[live-shopping] verify: product deleted after payment");
        return {
          httpStatus: 400,
          body: {
            error: refunded
              ? "The product for this purchase no longer exists — your payment has been refunded in full."
              : "The product for this purchase no longer exists. Your payment couldn't be refunded automatically — contact support and we'll make it right.",
            refunded,
          },
        };
      }
      /* Q150: the stream may have ended (or been removed) between
         checkout and verify. A sale tied to a stream that is not live
         must never be recorded: refuse and refund the paid session in
         full (same auto-refund discipline as the deleted-product path
         above), so the buyer is charged nothing. A sale already
         recorded while the stream was live stays a duplicate no-op —
         this check only guards UNRECORDED sessions. */
      if (!existing[0] && meta["stream_id"]) {
        const streamRows = await db
          .select()
          .from(liveShopStreamsTable)
          .where(
            and(
              eq(liveShopStreamsTable.id, meta["stream_id"]),
              eq(liveShopStreamsTable.user_id, meta["seller_user_id"]!),
            ),
          )
          .limit(1);
        /* The gate reads the reconciled row: a session that crossed
           the 12h cap since checkout is ended here first, so the
           refusal + refund below fire exactly as if the seller had
           ended it by hand. */
        const streamRow = streamRows[0] ? await reconcileStaleShopSession(streamRows[0]) : undefined;
        if (!streamRow || !isLiveStreamStatus(streamRow.status)) {
          const refunded = await refundCheckoutSessionPayment(session);
          logger.error(
            { sessionId, streamId: meta["stream_id"], streamStatus: streamRow?.status ?? null, refunded },
            "[live-shopping] verify: stream not live at verify — sale refused",
          );
          return {
            httpStatus: 409,
            body: {
              error: !streamRow
                ? "The stream for this purchase no longer exists — your payment has been refunded in full."
                : STREAM_NOT_LIVE_ERROR,
              code: "STREAM_NOT_LIVE",
              refunded,
            },
          };
        }
      }
      const quantity = Math.max(1, Number(meta["quantity"] ?? "1") || 1);
      /* Verify + record against the CHECKOUT-LOCKED amounts (Lane V3
         F4) so a price change after purchase never rejects — or
         reprices — a correctly paid session. Sessions predating the
         lock fall back to the current price (the old behavior). */
      const lockedTotal = Number(meta["total_cents"]);
      const lockedUnit = Number(meta["unit_price_cents"]);
      const hasLock = Number.isFinite(lockedTotal) && lockedTotal > 0 && Number.isFinite(lockedUnit) && lockedUnit > 0;
      const totalCents = hasLock ? lockedTotal : row.price_cents * quantity;
      const unitPriceCents = hasLock ? lockedUnit : row.price_cents;
      if ((session.amount_total ?? 0) !== totalCents) {
        return { httpStatus: 400, body: { error: "The paid amount doesn't match the product price." } };
      }
      if (existing[0]) {
        return {
          httpStatus: 200,
          body: {
            success: true,
            duplicate: true,
            sale: {
              id: existing[0].id,
              productId: existing[0].product_id,
              quantity: existing[0].quantity,
              totalCents: existing[0].price_cents * existing[0].quantity,
              status: existing[0].status,
            },
          },
        };
      }
      const feeCents = platformFeeCents(totalCents);
      const [sale] = await db
        .insert(liveShopSalesTable)
        .values({
          user_id: meta["seller_user_id"],
          stream_id: meta["stream_id"] || null,
          product_id: row.id,
          quantity,
          price_cents: unitPriceCents,
          platform_fee_cents: feeCents,
          buyer_user_id: opts.buyerUserId,
          stripe_session_id: sessionId,
          status: "paid",
        })
        .returning();
      /* A real purchase during a stream fires the same overlay alert a
         test purchase does — but only a verified one reaches this line. */
      if (meta["stream_id"]) {
        await db.insert(liveShopAlertsTable).values({
          user_id: meta["seller_user_id"],
          stream_id: meta["stream_id"],
          product_id: row.id,
          buyer_name: "A viewer",
          quantity,
          total_cents: totalCents,
        });
      }
      logger.info({ sessionId, saleId: sale!.id, totalCents }, "[live-shopping] paid sale recorded");
      return {
        httpStatus: 200,
        body: {
          success: true,
          duplicate: false,
          sale: {
            id: sale!.id,
            productId: row.id,
            productName: row.name,
            quantity,
            totalCents,
            total: formatPrice(totalCents),
            platformFeeCents: feeCents,
            creatorPayoutCents: totalCents - feeCents,
            status: "paid",
          },
          testMode: isCheckoutTestMode(),
        },
      };
    } catch (err) {
      logger.error({ err, sessionId }, "[live-shopping] verify failed");
      return { httpStatus: 500, body: { error: "Payment confirmed but the sale couldn't be recorded. Contact support." } };
    }
}
router.post(
  "/live-shopping/verify",
  requireAuth,
  publicApiLimiter,
  async (req: Request, res: Response) => {
    const parsed = checkoutVerifySchema.safeParse(req.body ?? {});
    if (!parsed.success) {
      res.status(400).json({ error: "sessionId is required" });
      return;
    }
    const { sessionId } = parsed.data;
    let session: Awaited<ReturnType<typeof retrieveCheckoutSession>>;
    try {
      session = await retrieveCheckoutSession(sessionId);
    } catch {
      res.status(400).json({ error: "Could not retrieve this checkout session." });
      return;
    }
    if (session.payment_status !== "paid") {
      res.status(400).json({ error: "Payment has not been completed." });
      return;
    }
    const result = await settleLiveShopSession(session, { buyerUserId: req.userId! });
    res.status(result.httpStatus).json(result.body);
  },
);

router.get("/live-shopping/dashboard", requireAuth, async (req: Request, res: Response) => {
  const streams = await reconcileStaleShopSessions(
    await db
      .select()
      .from(liveShopStreamsTable)
      .where(eq(liveShopStreamsTable.user_id, req.userId!))
      .orderBy(desc(liveShopStreamsTable.created_at)),
  );
  const sales = await db
    .select()
    .from(liveShopSalesTable)
    .where(eq(liveShopSalesTable.user_id, req.userId!))
    .orderBy(desc(liveShopSalesTable.created_at));
  const byStream = new Map<string, { stream_id: string; title: string; sales: number; revenue_cents: number; fees_cents: number }>();
  for (const s of streams) {
    byStream.set(s.id, { stream_id: s.id, title: s.title, sales: 0, revenue_cents: 0, fees_cents: 0 });
  }
  let totalRevenue = 0;
  let totalFees = 0;
  for (const sale of sales) {
    const total = sale.price_cents * sale.quantity;
    totalRevenue += total;
    totalFees += sale.platform_fee_cents;
    if (sale.stream_id && byStream.has(sale.stream_id)) {
      const row = byStream.get(sale.stream_id)!;
      row.sales += 1;
      row.revenue_cents += total;
      row.fees_cents += sale.platform_fee_cents;
    }
  }
  const paidSales = sales.filter((s) => s.status === "paid");
  const testSales = sales.filter((s) => s.status !== "paid");
  const paidRevenue = paidSales.reduce((sum, s) => sum + s.price_cents * s.quantity, 0);
  res.json({
    totals: {
      sales: sales.length,
      paid_sales: paidSales.length,
      test_sales: testSales.length,
      paid_revenue: formatPrice(paidRevenue),
      paid_revenue_cents: paidRevenue,
      revenue: formatPrice(totalRevenue),
      revenue_cents: totalRevenue,
      platform_fees: formatPrice(totalFees),
      platform_fees_cents: totalFees,
      creator_payout: formatPrice(totalRevenue - totalFees),
      fee_bps: LIVE_SHOPPING_FEE_BPS,
    },
    per_stream: [...byStream.values()].map((r) => ({
      ...r,
      revenue: formatPrice(r.revenue_cents),
      fees: formatPrice(r.fees_cents),
    })),
    /* Honest labeling: test_data is true only when test rows are in the
       mix; paid checkout sales are real (test-mode) transactions. */
    test_data: testSales.length > 0,
    note:
      testSales.length > 0
        ? "Paid sales came through platform checkout (test mode). Rows marked test were recorded manually — no money moved on those."
        : "All sales here came through platform checkout (test mode).",
  });
});

/* ── AI product description (1 credit, charged before the model call,
     refunded on provider failure — the standing rule for AI features) ── */

/* Replay safety (CA-7): the description charge keys on a server-derived
   idempotency key over the parsed request intent, so a re-ask of the
   same request (double-tap, retry, timeout resend) is answered from
   the stored result instead of charging again. The refund path VOIDS
   the key (after the refund attempt, exactly as the refund runs today),
   so a refunded request always runs fresh on retry. Fresh responses
   are byte-identical to before; stored lookups fail open. */
const AI_DESCRIPTION_SCOPE = "live-shopping-ai-description";
const AI_DESCRIPTION_REPLAY_NOTE =
  "This is the description you already wrote for this product — tweak the name or selling points for a fresh one.";
const REPLAY_STORE_MAX = 500;
const storedAiDescriptions = new Map<string, Record<string, unknown>>();
const inFlightAiDescriptions = new Map<string, Promise<Record<string, unknown>>>();

function storeAiDescriptionInProcess(key: string, body: Record<string, unknown>): void {
  if (storedAiDescriptions.size >= REPLAY_STORE_MAX) {
    const first = storedAiDescriptions.keys().next().value;
    if (first !== undefined) storedAiDescriptions.delete(first);
  }
  storedAiDescriptions.set(key, body);
}

export function __resetLiveShoppingDescriptionReplayCache(): void {
  storedAiDescriptions.clear();
  inFlightAiDescriptions.clear();
}

router.post(
  "/live-shopping/ai-description",
  requireAuth,
  publicApiLimiter,
  async (req: Request, res: Response) => {
    const parsed = aiDescriptionSchema.safeParse(req.body ?? {});
    if (!parsed.success) {
      res.status(400).json({
        error: "Invalid request.",
        details: parsed.error.issues.map((i) => ({ field: i.path.join("."), message: i.message })),
      });
      return;
    }
    const balance = req.userCredits ?? 0;
    if (balance < AI_DESCRIPTION_CREDIT_COST) {
      res.status(402).json({
        error: "out_of_credits",
        message: "You're out of Visual Bucs — top up to generate AI product descriptions.",
      });
      return;
    }

    const key = buildChargeIdempotencyKey(AI_DESCRIPTION_SCOPE, req.userId!, undefined, {
      name: parsed.data.name,
      selling_points: parsed.data.selling_points ?? null,
    });
    const durable = await findStoredGenerationResult(AI_DESCRIPTION_SCOPE, key, req.userId!);
    if (durable) {
      res.json({ ...durable, replayed: true, replayNote: AI_DESCRIPTION_REPLAY_NOTE });
      return;
    }
    const local = storedAiDescriptions.get(key);
    if (local) {
      res.json({ ...local, replayed: true, replayNote: AI_DESCRIPTION_REPLAY_NOTE });
      return;
    }
    const pending = inFlightAiDescriptions.get(key);
    if (pending) {
      try {
        const twinBody = await pending;
        const stored = storedAiDescriptions.get(key) ?? twinBody;
        res.json({ ...stored, replayed: true, replayNote: AI_DESCRIPTION_REPLAY_NOTE });
        return;
      } catch {
        /* The twin failed and refunded (voiding the key) — run fresh. */
      }
    }

    let creditsRemaining = balance;
    try {
      creditsRemaining = await chargeCredits(req.userId!, AI_DESCRIPTION_CREDIT_COST, {
        action: "Live Shopping — AI Product Description",
      }, { idempotencyKey: key });
    } catch (err) {
      if (err instanceof OutOfCreditsError) {
        res.status(402).json({
          error: "out_of_credits",
          message: "You're out of Visual Bucs — top up to generate AI product descriptions.",
        });
        return;
      }
      throw err;
    }

    let resolveFlight: (body: Record<string, unknown>) => void = () => {};
    let rejectFlight: (err: unknown) => void = () => {};
    const flight = new Promise<Record<string, unknown>>((resolve, reject) => {
      resolveFlight = resolve;
      rejectFlight = reject;
    });
    flight.catch(() => {});
    inFlightAiDescriptions.set(key, flight);

    const sellingPoints = parsed.data.selling_points?.trim();
    try {
      const completion = await getOpenAI().chat.completions.create({
        ...LOW_REASONING_PARAMS,
        model: getTextModel(),
        messages: [
          {
            role: "system",
            content:
              "You are a direct-response copywriter for creators selling merch and products " +
              "during live streams. Write a punchy, hype product description (2-4 short lines, " +
              "under 60 words) that creates urgency and sounds natural when read aloud on stream. " +
              "No corporate speak, no false claims, no emojis spam — one emoji max. " +
              "Return ONLY JSON: {\"description\": \"...\"}.",
          },
          {
            role: "user",
            content:
              `Product: "${parsed.data.name}".` +
              (sellingPoints ? ` Selling points: "${sellingPoints}".` : ""),
          },
        ],
        response_format: { type: "json_object" },
        max_completion_tokens: 300,
      });
      const raw = completion.choices[0]?.message?.content ?? "{}";
      let description = "";
      try {
        const parsedJson = JSON.parse(raw) as { description?: unknown };
        if (typeof parsedJson.description === "string" && parsedJson.description.trim()) {
          description = parsedJson.description.trim().slice(0, 600);
        }
      } catch {
        /* fall through to the empty check */
      }
      if (!description) {
        throw new Error("Model returned no usable description");
      }
      const body: Record<string, unknown> = { description, creditsUsed: AI_DESCRIPTION_CREDIT_COST, creditsRemaining };
      storeAiDescriptionInProcess(key, body);
      await storeGenerationResult(AI_DESCRIPTION_SCOPE, key, req.userId!, body);
      resolveFlight(body);
      if (inFlightAiDescriptions.get(key) === flight) inFlightAiDescriptions.delete(key);
      const storedBody = storedAiDescriptions.get(key);
      if (storedBody && storedBody !== body) {
        res.json({ ...storedBody, replayed: true, replayNote: AI_DESCRIPTION_REPLAY_NOTE });
        return;
      }
      res.json(body);
    } catch (err) {
      rejectFlight(err);
      if (inFlightAiDescriptions.get(key) === flight) inFlightAiDescriptions.delete(key);
      /* Provider failed — refund the charge so failures are free. */
      logger.error({ err, userId: req.userId }, "[live-shopping] AI description failed — refunding");
      await refundCredits(req.userId!, AI_DESCRIPTION_CREDIT_COST, {
        action: "Live Shopping — AI Product Description — Refund (provider failed)",
      });
      /* Void the charge key so a retry of this request charges fresh. */
      await voidChargeIdempotencyKey(key);
      res.status(500).json({ error: "AI description failed — your Visual Buc was refunded." });
    }
  },
);

export default router;
