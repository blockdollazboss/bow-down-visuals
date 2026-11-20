import { Router } from "express";
import type Stripe from "stripe";
import { z } from "zod";
import { sql } from "drizzle-orm";
import { randomUUID } from "crypto";
import multer from "multer";
import OpenAI from "openai";
import RunwayML from "@runwayml/sdk";
import { mirrorExternalMediaUrl } from "../../lib/mirrorMedia";
import { refreshSupabaseStorageUrlsDeep } from "../../lib/objectStorage";

/* Mirror-on-save (2026-10-13 law): order-item design images are re-hosted
   into permanent storage at order time (fulfillment resolves the stored
   refs back to signed URLs when it fetches/hands off the design). */
import { getOpenAI, getTextModel } from "../../lib/ai-clients";
import { publicApiLimiter } from "../../lib/rate-limit";
import { logger } from "../../lib/logger";
import { requireAuth } from "../../middlewares/require-auth";
import {
  chargeCredits,
  refundCredits,
  OutOfCreditsError,
  LedgerWriteError,
  buildChargeIdempotencyKey,
  voidChargeIdempotencyKey,
} from "../../lib/credits";
import {
  findStoredGenerationResult,
  storeGenerationResult,
} from "../../lib/generation-stored-results";

/* CA-1 replay note (CA-KEY wording pattern). */
const BRANDING_SHOP_REPLAY_NOTE =
  "This is the design set you already made for this request — change the brand name, style, or products for a fresh one.";
import { db } from "@workspace/db";
import { getSupabaseAdmin } from "../../lib/supabase-admin";
import { buildCheckoutSessionIdempotencyKey, createGuardedStripeClient, fingerprintStripeRequestParams } from "../../lib/stripe-client";
import { isEmbeddedCheckoutEnabled } from "../../lib/embedded-checkout";
import { r2Upload } from "../../lib/r2-client";
import {
  fulfillmentMode,
  toOrderStatus,
  type FulfillmentStatus,
} from "../../lib/printful";
import {
  fulfillBrandingOrder,
  refreshBrandingOrder,
  markBrandingOrderPaid,
  confirmBrandingFulfillment,
} from "../../lib/branding-fulfillment";
import { notifyUserEvent, type UserEventInput } from "../../lib/push-events";

/* ── Branding order fan-out (fan-out truth, stack1100 Y3) ──────────────
   Printful status flips (shipped / delivered / failed / canceled)
   updated branding_orders silently — the buyer who paid only learned
   by polling their orders page. The webhook now tells the buyer
   through the one event door (money category) when the status
   actually CHANGES: the flip is a claim (UPDATE … WHERE status <>
   new), so Printful's duplicate event deliveries stay silent. The
   buyer-initiated refresh endpoint is deliberately not wired — its
   response already shows the status to the person who asked.
   Failed/canceled copy never promises a refund: no refund fires on
   this rail, so the copy points at support instead. */
type BrandingEventNotifier = (input: UserEventInput) => Promise<unknown>;
let _brandingEventNotifier: BrandingEventNotifier = notifyUserEvent;
/** Test seam — never used outside tests. */
export function __setBrandingEventNotifier(fn: BrandingEventNotifier | null): void {
  _brandingEventNotifier = fn ?? notifyUserEvent;
}

export function buildBrandingOrderEvent(input: {
  userId: string;
  status: string;
  trackingNumber?: string | null;
}): UserEventInput | null {
  const base = { userId: input.userId, category: "money" as const, link: "/branding-kit?tab=shop" };
  switch (input.status) {
    case "shipped":
      return {
        ...base,
        kind: "branding_order_shipped",
        title: "Your branding order shipped",
        body: input.trackingNumber
          ? `Good news — your order is on its way. Tracking: ${input.trackingNumber}.`
          : "Good news — your order is on its way.",
      };
    case "delivered":
      return {
        ...base,
        kind: "branding_order_delivered",
        title: "Your branding order was delivered",
        body: "Your order arrived — enjoy it. Anything wrong with it, support can help from your orders page.",
      };
    case "failed":
      return {
        ...base,
        kind: "branding_order_failed",
        title: "Something went wrong with your branding order",
        body: "The print provider couldn't fulfill this order. Open your orders for the details — support can help from there.",
      };
    case "canceled":
      return {
        ...base,
        kind: "branding_order_canceled",
        title: "Your branding order was canceled",
        body: "This order was canceled at the print provider. Open your orders for the details — support can help from there.",
      };
    default:
      return null;
  }
}

/** Fire the buyer tell for a landed status flip. Best-effort. */
export async function tellBrandingBuyer(input: {
  userId: string;
  status: string;
  trackingNumber?: string | null;
}): Promise<void> {
  const event = buildBrandingOrderEvent(input);
  if (!event) return;
  try {
    await _brandingEventNotifier(event);
  } catch (err) {
    logger.warn({ err, userId: input.userId, status: input.status }, "[branding-shop] order tell failed (status stands)");
  }
}

const router = Router();

/* ─── AI Branding Shop ────────────────────────────────────────────────────
   Dropship branding store: AI designs the brand kit (logo + product
   mockups via Runway gen4_image), the shop sells merch at retail in USD
   (Stripe checkout), and Printful manufactures + ships direct — Bow Down
   Visuals never touches inventory.

   MONEY RULES:
   - Catalog retail prices hold 40-60% margins over baseCostCents (internal;
     base costs never leave the server).
   - AI brand-kit design costs credits (2cr), charged BEFORE generation,
     refunded on ANY provider failure.
   - Browsing the catalog and viewing orders is FREE (pure UI).

   HONESTY (standing rule — never fabricate):
   - Fulfillment statuses come only from the provider. Without
     PRINTFUL_API_KEY the clearly-labeled mock sandbox simulates the flow;
     with the key, Printful's real API drives statuses. */

/* Product catalog — keep in sync with the frontend /branding-shop page.
   baseCostCents is server-only (margin internals). Margins:
   tee 60% · hoodie 56% · mug 59% · snapback 57% · poster 60% · case 57% · tote 58% · rug 52% */
const PRODUCTS = {
  tshirt:    { label: "Classic Tee",  priceCents: 2499, baseCostCents: 1000, sizes: ["S", "M", "L", "XL", "2XL"] },
  hoodie:    { label: "Luxury Hoodie", priceCents: 4999, baseCostCents: 2200, sizes: ["S", "M", "L", "XL", "2XL"] },
  mug:       { label: "Gold-Rim Mug", priceCents: 1699, baseCostCents: 700,  sizes: ["11oz"] },
  snapback:  { label: "Snapback Cap", priceCents: 2799, baseCostCents: 1200, sizes: ["One size"] },
  poster:    { label: "Art Poster",   priceCents: 1999, baseCostCents: 800,  sizes: ['12x18"', '18x24"'] },
  phonecase: { label: "Phone Case",   priceCents: 2299, baseCostCents: 1000, sizes: ["iPhone", "Samsung"] },
  tote:      { label: "Canvas Tote",  priceCents: 1899, baseCostCents: 800,  sizes: ["One size"] },
  /* The rug joined the storefront catalog in 72df1372 with its PrintKK
     fulfillment built and tested in lib/branding-fulfillment — but it was
     never added here, so the design/order zod enums (built from these
     keys) rejected every rug order with a 400. Label/price/sizes mirror
     the frontend catalog exactly. rug-premium stays OUT on purpose: it
     is a contact-for-quote display tier (64f1f810), not an orderable
     product — the page no longer offers it for cart or design mockups. */
  rug:       { label: "Custom Logo Rug", priceCents: 4999, baseCostCents: 2400, sizes: ["2x3 ft", "3x5 ft", "4x6 ft"] },
} as const;
type ProductKey = keyof typeof PRODUCTS;

const COLORS = ["black", "gold", "white"] as const;

const STYLES = ["luxury-gold", "streetwear", "minimal", "bold"] as const;
type BrandStyle = (typeof STYLES)[number];

const STYLE_DIRECTION: Record<BrandStyle, string> = {
  "luxury-gold": "opulent luxury — black and metallic gold, sharp serif letterforms, premium fashion-house energy",
  streetwear: "bold streetwear — heavy type, urban edge, high-contrast graphics",
  minimal: "clean minimal — lots of negative space, thin lines, one restrained mark",
  bold: "loud and maximal — vibrant color, big shapes, unmissable from across the room",
};

/* 200 Visual Bucs per AI brand-kit design set (logo + up to 3 product
   mockups). The set burns one GPT-6 text call plus up to 4 Runway
   gen4_image generations — 200 holds a healthy margin at that provider
   cost. Env-overridable without a deploy. */
const DESIGN_CREDIT_COST = Number(process.env["BRANDING_SHOP_DESIGN_COST"]) || 200;

/* Server-side poll budget for the parallel Runway design tasks. */
const DESIGN_TIMEOUT_MS = Number(process.env["BRANDING_SHOP_DESIGN_TIMEOUT_MS"]) || 180_000;
const DESIGN_POLL_MS = 3_000;

const BRANDING_BUCKET = "artist-references";

const designSchema = z.object({
  brandName: z.string().min(1, "Brand name is required.").max(80),
  niche: z.string().min(1, "Tell us your niche.").max(120),
  style: z.enum(STYLES),
  products: z
    .array(z.enum(Object.keys(PRODUCTS) as [ProductKey, ...ProductKey[]]))
    .min(1, "Pick at least one product.")
    .max(3, "Pick up to 3 products per design set."),
});

const orderItemSchema = z.object({
  product: z.enum(Object.keys(PRODUCTS) as [ProductKey, ...ProductKey[]]),
  color: z.enum(COLORS),
  size: z.string().min(1).max(20),
  qty: z.number().int().min(1).max(99),
  designUrl: z.string().url().max(2000).optional(),
});

const orderSchema = z.object({
  items: orderItemSchema.array().min(1, "Your cart is empty.").max(20),
  name: z.string().min(1, "Name is required.").max(120),
  email: z.string().email("Enter a valid email.").max(200),
  address: z.string().min(1, "Address is required.").max(300),
  city: z.string().min(1, "City is required.").max(120),
  state: z.string().min(1, "State is required.").max(120),
  zip: z.string().min(1, "ZIP is required.").max(30),
});

interface DesignBrief {
  logoPrompt: string;
  tagline: string;
  palette: string[];
  mockupPrompts: Record<string, string>;
}

function parseBrief(raw: string, products: ProductKey[]): DesignBrief | null {
  try {
    const j = JSON.parse(raw) as {
      logoPrompt?: unknown;
      tagline?: unknown;
      palette?: unknown;
      mockupPrompts?: unknown;
    };
    if (typeof j.logoPrompt !== "string" || !j.logoPrompt.trim()) return null;
    const mockupPrompts: Record<string, string> = {};
    const mp = j.mockupPrompts as Record<string, unknown> | undefined;
    for (const p of products) {
      const v = mp?.[p];
      if (typeof v === "string" && v.trim()) mockupPrompts[p] = v.trim().slice(0, 1000);
    }
    if (Object.keys(mockupPrompts).length === 0) return null;
    return {
      logoPrompt: j.logoPrompt.trim().slice(0, 1000),
      tagline: typeof j.tagline === "string" ? j.tagline.trim().slice(0, 200) : "",
      palette: Array.isArray(j.palette)
        ? j.palette.filter((c): c is string => typeof c === "string").slice(0, 3)
        : [],
      mockupPrompts,
    };
  } catch {
    return null;
  }
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/* Submit one Runway gen4_image task, poll server-side until it completes,
   download the result, and re-host it in our Supabase bucket. Throws on
   failure or timeout — the caller refunds credits. */
async function runwayGenerateAndUpload(
  userId: string,
  prompt: string
): Promise<string> {
  const apiKey = process.env["RUNWAYML_API_SECRET"];
  if (!apiKey) throw new Error("RUNWAYML_API_SECRET is not configured on the server");
  const client = new RunwayML({ apiKey });

  const task = await client.textToImage.create({
    model: "gen4_image",
    promptText: prompt.slice(0, 1000),
    ratio: "1080:1080",
    contentModeration: { publicFigureThreshold: "low" },
  });

  const deadline = Date.now() + DESIGN_TIMEOUT_MS;
  let runwayUrl: string | null = null;
  for (;;) {
    await sleep(DESIGN_POLL_MS);
    const status = await client.tasks.retrieve(task.id);
    if (status.status === "SUCCEEDED") {
      runwayUrl = (status.output as string[] | undefined)?.[0] ?? null;
      break;
    }
    if (status.status === "FAILED" || status.status === "CANCELLED") {
      const failure = (status as { failure?: string }).failure ?? "image generation failed";
      throw new Error(`Runway task ${status.status.toLowerCase()}: ${failure}`);
    }
    if (Date.now() > deadline) {
      throw new Error("Design generation timed out — please try again");
    }
  }
  if (!runwayUrl) throw new Error("Image generation returned no image data");

  const dl = await fetch(runwayUrl, { signal: AbortSignal.timeout(120_000) });
  if (!dl.ok) throw new Error(`Design download failed (${dl.status})`);
  const buf = Buffer.from(await dl.arrayBuffer());

  const filePath = `${userId}/branding/${randomUUID()}.png`;
  const publicUrl = await r2Upload(filePath, buf, "image/png");
  return publicUrl;
}

/* ── POST /api/branding-shop/design — AI brand kit (PAID: 200 credits) ──────
   One GPT-6 text call produces the brand brief (logo prompt + per-product
   mockup prompts); then the logo + up to 3 mockups are generated with
   Runway gen4_image in PARALLEL (server-side polling). Credits are charged
   BEFORE generation and refunded on ANY provider failure — the user never
   pays for a kit they didn't get. */
router.post("/branding-shop/design", requireAuth, publicApiLimiter, async (req, res) => {
  const parsed = designSchema.safeParse(req.body ?? {});
  if (!parsed.success) {
    res.status(400).json({
      error: "Invalid brand kit request.",
      details: parsed.error.issues.map((i) => ({ field: i.path.join("."), message: i.message })),
    });
    return;
  }
  const { brandName, niche, style, products } = parsed.data;

  if (!process.env["RUNWAYML_API_SECRET"]) {
    res.status(500).json({ error: "Design generation is not configured on the server right now." });
    return;
  }

  /* CA-1: server-derived key + stored-result pre-check BEFORE funding. */
  const idempotencyKey = buildChargeIdempotencyKey(
    "branding-shop-design", req.userId!, undefined, parsed.data,
  );
  const stored = await findStoredGenerationResult("branding-shop-design", idempotencyKey, req.userId!);
  if (stored) {
    res.json({ ...stored, replayed: true, replayNote: BRANDING_SHOP_REPLAY_NOTE });
    return;
  }

  const balance = req.userCredits ?? 0;
  if (balance < DESIGN_CREDIT_COST) {
    res.status(402).json({
      error: "out_of_credits",
      message: "You're out of Visual Bucs — top up to design your brand kit.",
    });
    return;
  }
  let creditsRemaining = balance;
  try {
    creditsRemaining = await chargeCredits(req.userId!, DESIGN_CREDIT_COST, {
      action: "Branding Shop — AI Brand Kit",
    }, { idempotencyKey });
  } catch (err) {
    if (err instanceof OutOfCreditsError) {
      res.status(402).json({
        error: "out_of_credits",
        message: "You're out of Visual Bucs — top up to design your brand kit.",
      });
      return;
    }
    throw err;
  }

  try {
    const productList = products.map((p) => PRODUCTS[p].label).join(", ");
    const completion = await getOpenAI().chat.completions.create({
      model: getTextModel(),
      messages: [
        {
          role: "system",
          content:
            `You are a brand identity designer for independent creators. ` +
            `Design a merch-ready brand kit. Style direction: ${STYLE_DIRECTION[style]}. ` +
            `Write: (1) logoPrompt — a detailed text-to-image prompt for the brand logo ` +
            `(flat vector-style logo, centered, clean background, no photo, no mockup, ` +
            `no text artifacts beyond the brand name); (2) tagline — one short punchy ` +
            `tagline; (3) palette — exactly 3 hex colors; (4) mockupPrompts — one ` +
            `text-to-image prompt PER product below, each describing a premium product ` +
            `photography mockup with the brand logo applied to the product, studio ` +
            `lighting, e-commerce style. Return ONLY JSON: {"logoPrompt": "...", ` +
            `"tagline": "...", "palette": ["#...", "#...", "#..."], ` +
            `"mockupPrompts": {"${products[0]}": "..."${products
              .slice(1)
              .map((p) => `, "${p}": "..."`)
              .join("")}}}.`,
        },
        {
          role: "user",
          content:
            `Brand name: "${brandName}". Niche: "${niche}". ` +
            `Products to mock up: ${productList}.`,
        },
      ],
      response_format: { type: "json_object" },
      max_completion_tokens: 1200,
    });

    const brief = parseBrief(completion.choices[0]?.message?.content ?? "{}", products);
    if (!brief) throw new Error("Model returned no usable brand brief");

    /* Parallel: 1 logo + N mockups via Runway gen4_image. */
    const logoPromise = runwayGenerateAndUpload(
      req.userId!,
      `${brief.logoPrompt} Brand name: "${brandName}".`
    );
    const mockupPromises = products.map(async (p) => ({
      product: p,
      url: await runwayGenerateAndUpload(
        req.userId!,
        `${brief.mockupPrompts[p]} The applied logo reads "${brandName}".`
      ),
    }));
    const [logoUrl, mockups] = await Promise.all([logoPromise, Promise.all(mockupPromises)]);

    const resultBody = {
      logo: { url: logoUrl },
      mockups,
      brief: { tagline: brief.tagline, palette: brief.palette },
      creditsUsed: DESIGN_CREDIT_COST,
      creditsRemaining,
    };
    await storeGenerationResult("branding-shop-design", idempotencyKey, req.userId!, resultBody);
    res.json(resultBody);
  } catch (err) {
    /* Provider failure AFTER charge → refund, always. CA-1: a landed
       refund VOIDS the key so the retry charges fresh. */
    let refunded = true;
    try {
      await refundCredits(req.userId!, DESIGN_CREDIT_COST, {
        action: "Branding Shop — AI Brand Kit (refund: generation failed)",
      });
    } catch (refundErr) {
      refunded = false;
      logger.error(
        { err: refundErr, userId: req.userId },
        "[branding-shop] design failed AND refund failed — manual reconciliation required"
      );
    }
    if (refunded) {
      await voidChargeIdempotencyKey(idempotencyKey);
    }
    if (err instanceof OpenAI.APIError && (err.status === 429 || err.code === "insufficient_quota")) {
      logger.warn({ err }, "[branding-shop] OpenAI rate limit / quota");
      res.status(503).json({ error: "The design studio is catching its breath — try again in a moment.", refunded: true });
      return;
    }
    if (err instanceof LedgerWriteError) throw err;
    logger.error({ err }, "[branding-shop] brand kit generation failed — Visual Bucs refunded");
    res.status(502).json({ error: "The design studio hiccupped — your Visual Bucs were refunded.", refunded: true });
  }
});

/* ── POST /api/branding-shop/orders — place an order (FREE intake) ─────────
   Order intake only. Totals are recomputed server-side from the catalog —
   the client total is never trusted. The order is immediately submitted to
   fulfillment (Printful live, or the clearly-labeled mock sandbox) and the
   response carries the provider + honest fulfillment messaging. Payment is
   a separate step (POST /checkout) — nothing is charged here. */
router.post("/branding-shop/orders", requireAuth, publicApiLimiter, async (req, res) => {
  const parsed = orderSchema.safeParse(req.body ?? {});
  if (!parsed.success) {
    res.status(400).json({
      error: "Invalid order.",
      details: parsed.error.issues.map((i) => ({ field: i.path.join("."), message: i.message })),
    });
    return;
  }
  const { items, name, email, address, city, state, zip } = parsed.data;

  /* Validate sizes against the catalog and recompute the total. */
  let totalCents = 0;
  for (const item of items) {
    const product = PRODUCTS[item.product];
    if (!(product.sizes as readonly string[]).includes(item.size)) {
      res.status(400).json({ error: `Invalid size "${item.size}" for ${product.label}.` });
      return;
    }
    totalCents += product.priceCents * item.qty;
  }

  const id = randomUUID();
  const itemsJson = JSON.stringify(
    await Promise.all(items.map(async (i) => ({
      ...i,
      designUrl: i.designUrl
        ? ((await mirrorExternalMediaUrl(i.designUrl, { kind: "image", ownerKey: req.userId! })) ?? i.designUrl)
        : i.designUrl,
      unitPriceCents: PRODUCTS[i.product].priceCents,
    })))
  );
  const result = await db.execute(sql`
    INSERT INTO branding_orders (id, user_id, items, total_cents, name, email, address, city, state, zip, status)
    VALUES (${id}, ${req.userId!}, ${itemsJson}::jsonb, ${totalCents}, ${name.trim()}, ${email.trim()}, ${address.trim()}, ${city.trim()}, ${state.trim()}, ${zip.trim()}, 'received')
    RETURNING id, status, total_cents, created_at
  `);
  const row = result.rows[0] as unknown as { id: string; status: string; total_cents: number; created_at: string };

  /* Submit to fulfillment (Printful live or mock sandbox). A fulfillment
     failure must not lose the order — it stays 'received' and can be
     retried via the refresh endpoint. */
  let fulfillment: { provider: string; providerOrderId: string; status: string } | null = null;
  try {
    fulfillment = await fulfillBrandingOrder(id);
  } catch (err) {
    logger.error({ err, orderId: id }, "[branding-shop] fulfillment submission failed — order kept as received");
  }

  const mode = fulfillmentMode();
  res.status(201).json({
    order: {
      id: row.id,
      status: fulfillment?.status ?? row.status,
      totalCents: row.total_cents,
      createdAt: row.created_at,
      provider: fulfillment?.provider ?? mode,
      providerOrderId: fulfillment?.providerOrderId ?? null,
      demo: mode === "mock",
    },
    message:
      mode === "mock"
        ? "Order received! Demo fulfillment is simulating the dropship flow. No payment has been taken."
        : "Order received and sent to our print partner! Pay at checkout and production begins. No payment has been taken yet.",
  });
});

/**
 * Deterministic Stripe idempotency key for a branding-order checkout.
 * The intent is the durable order row: repeat checkout calls for the
 * same unpaid order (double-click, lost response) reuse the original
 * session instead of minting a second payable one; once the order is
 * paid the checkout endpoint refuses, and a new order is a new row
 * with a fresh key.
 */
export function buildBrandingOrderCheckoutKey(args: {
  userId: string;
  orderId: string;
  totalCents: number;
  /** The exact session parameters this key guards (line items and
   *  presentation mode included), folded in as a fingerprint: the
   *  key identifies the request, not just the order — a parameter
   *  change under a reused key is what Stripe refuses. */
  requestParams?: unknown;
}): string {
  return buildCheckoutSessionIdempotencyKey({
    memberId: args.userId,
    rail: "branding-order",
    purchaseIntent: { orderId: args.orderId, totalCents: args.totalCents },
    requestFingerprint:
      args.requestParams === undefined ? undefined : fingerprintStripeRequestParams(args.requestParams),
  });
}

function getBaseUrl(req: import("express").Request): string {
  const domain = process.env["REPLIT_DOMAINS"]?.split(",")[0];
  if (domain) return `https://${domain}`;
  const devDomain = process.env["REPLIT_DEV_DOMAIN"];
  if (devDomain) return `https://${devDomain}`;
  const proto = req.headers["x-forwarded-proto"] ?? "https";
  const host = req.headers["host"];
  if (host) return `${proto}://${host}`;
  return "http://localhost";
}

/* ── POST /api/branding-shop/checkout — pay for an order (Stripe USD) ─────
   Creates a Stripe Checkout Session with retail-price line items (USD).
   Server recomputes the total from the catalog — the client total is never
   trusted. On success the Stripe webhook marks the order paid and confirms
   fulfillment. Without STRIPE_SECRET_KEY a clearly-labeled mock checkout
   completes the order instantly (demo mode). */
router.post("/branding-shop/checkout", requireAuth, publicApiLimiter, async (req, res) => {
  const { orderId, uiMode } = (req.body ?? {}) as { orderId?: string; uiMode?: string };
  if (!orderId || typeof orderId !== "string") {
    res.status(400).json({ error: "orderId is required." });
    return;
  }

  const result = await db.execute(sql`
    SELECT id, user_id, items, total_cents, name, email, paid
    FROM branding_orders
    WHERE id = ${orderId} AND user_id = ${req.userId!}
    LIMIT 1
  `);
  const order = result.rows[0] as unknown as
    | {
        id: string;
        user_id: string;
        items: Array<{ product: ProductKey; size: string; color: string; qty: number; unitPriceCents: number }>;
        total_cents: number;
        name: string;
        email: string;
        paid: boolean;
      }
    | undefined;
  if (!order) {
    res.status(404).json({ error: "Order not found." });
    return;
  }
  if (order.paid) {
    res.status(400).json({ error: "This order is already paid." });
    return;
  }

  /* Recompute the total server-side and verify it matches the stored total. */
  let totalCents = 0;
  for (const item of order.items) {
    const product = PRODUCTS[item.product];
    if (!product) {
      res.status(400).json({ error: `Unknown product in order: ${item.product}.` });
      return;
    }
    totalCents += product.priceCents * item.qty;
  }
  if (totalCents !== order.total_cents || totalCents <= 0) {
    res.status(400).json({ error: "Order total mismatch — please place the order again." });
    return;
  }

  const stripeKey = process.env["STRIPE_SECRET_KEY"];
  if (!stripeKey) {
    /* Demo mode: no Stripe configured — complete instantly, clearly labeled. */
    await markBrandingOrderPaid(order.id, `mock_${randomUUID()}`);
    let fulfillment: { provider: string; providerOrderId: string; status: string } | null = null;
    try {
      fulfillment = await fulfillBrandingOrder(order.id);
      await confirmBrandingFulfillment(order.id);
    } catch (err) {
      logger.error({ err, orderId: order.id }, "[branding-shop] mock fulfillment failed");
    }
    res.json({
      mock: true,
      demo: true,
      orderId: order.id,
      status: fulfillment?.status ?? "received",
      message: "Demo checkout complete — no real payment was taken.",
    });
    return;
  }

  const stripe = createGuardedStripeClient(stripeKey);
  const baseUrl = getBaseUrl(req);
  /* Embedded presentation is asked for per-request and honored only
     while the EMBEDDED_CHECKOUT kill switch is on — the metadata and
     the server-recomputed total are identical either way; the
     presentation makes it a different Stripe request, so the
     idempotency key fingerprints the exact parameters below. (The
     demo path above never reaches Stripe and is unchanged.) */
  const embeddedRequested = uiMode === "embedded" && isEmbeddedCheckoutEnabled();
  const sessionParams: Stripe.Checkout.SessionCreateParams = {
    mode: "payment",
    customer_email: order.email,
    line_items: order.items.map((item) => {
      const product = PRODUCTS[item.product];
      return {
        price_data: {
          currency: "usd",
          unit_amount: product.priceCents,
          product_data: {
            name: `Bow Down Visuals — ${product.label}`,
            description: `${item.color} · ${item.size}`,
          },
        },
        quantity: item.qty,
      };
    }),
    metadata: {
      branding_order_id: order.id,
      user_id: req.userId!,
      kind: "branding_order",
    },
    /* Embedded ui_mode: the session takes a return_url (the same
       branding-shop landing the hosted success_url names) instead of
       success/cancel URLs. */
    ...(embeddedRequested
      ? {
          ui_mode: "embedded_page" as const,
          return_url: `${baseUrl}/branding-shop?order=${order.id}&paid=1`,
        }
      : {
          success_url: `${baseUrl}/branding-shop?order=${order.id}&paid=1`,
          cancel_url: `${baseUrl}/branding-shop?order=${order.id}`,
        }),
  };
  const idempotencyKey = buildBrandingOrderCheckoutKey({
    userId: req.userId!,
    orderId: order.id,
    totalCents: order.total_cents,
    requestParams: sessionParams,
  });
  const session = await stripe.checkout.sessions.create(sessionParams, { idempotencyKey });

  /* An embedded session without a client secret cannot be mounted
     anywhere — refuse before binding the session to the order, so
     the order stays cleanly unpaid and a retry can start over. */
  if (embeddedRequested && !session.client_secret) {
    res.status(502).json({ error: "Could not start checkout. Try again." });
    return;
  }

  await db.execute(sql`
    UPDATE branding_orders SET stripe_session_id = ${session.id} WHERE id = ${order.id}
  `);

  res.json({
    /* Embedded sessions have no hosted URL — the clientSecret is
       what the in-World stand mounts (null on the hosted shape,
       mirroring routes/storefront.ts). */
    checkoutUrl: embeddedRequested ? null : session.url,
    clientSecret: embeddedRequested ? (session.client_secret ?? null) : null,
    uiMode: embeddedRequested ? "embedded" : "hosted",
    orderId: order.id,
  });
});

/* ── GET /api/branding-shop/orders — my orders (FREE) ───────────────────── */
const upload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 10 * 1024 * 1024 }, // 10MB
  fileFilter: (_req, file, cb) => {
    if (file.mimetype.startsWith("image/")) cb(null, true);
    else cb(new Error("Only image files allowed"));
  },
});

/* ── POST /api/branding-shop/upload-logo — upload custom logo for rugs ────
   Returns a URL for the uploaded logo. Used for custom logo rug orders. */
router.post(
  "/branding-shop/upload-logo",
  requireAuth,
  publicApiLimiter,
  upload.single("file"),
  async (req, res) => {
    try {
      const file = (req as any).file as Express.Multer.File | undefined;
      if (!file) {
        res.status(400).json({ error: "No file uploaded" });
        return;
      }

      const key = `branding-logos/${req.userId!}/${randomUUID()}-${file.originalname}`;
      const url = await r2Upload(key, file.buffer, file.mimetype);

      res.json({ url });
    } catch (err) {
      logger.error({ err }, "Logo upload failed");
      res.status(500).json({ error: "Upload failed" });
    }
  }
);

router.get("/branding-shop/orders", requireAuth, async (req, res) => {
  const result = await db.execute(sql`
    SELECT id, items, total_cents, status, provider, provider_order_id,
           tracking_number, tracking_url, paid, created_at
    FROM branding_orders
    WHERE user_id = ${req.userId!}
    ORDER BY created_at DESC
    LIMIT 100
  `);
  res.json(await refreshSupabaseStorageUrlsDeep({
    demo: fulfillmentMode() === "mock",
    orders: (result.rows as unknown as Array<{
      id: string;
      items: unknown;
      total_cents: number;
      status: string;
      provider: string;
      provider_order_id: string | null;
      tracking_number: string | null;
      tracking_url: string | null;
      paid: boolean;
      created_at: string;
    }>).map((r) => ({
      id: r.id,
      items: r.items,
      totalCents: r.total_cents,
      status: r.status,
      provider: r.provider,
      providerOrderId: r.provider_order_id,
      trackingNumber: r.tracking_number,
      trackingUrl: r.tracking_url,
      paid: r.paid,
      createdAt: r.created_at,
    })),
  }));
});

/* ── POST /api/branding-shop/orders/:id/refresh — refresh status (FREE) ────
   Pulls the latest fulfillment state from the provider and persists it. */
router.post("/branding-shop/orders/:id/refresh", requireAuth, async (req, res) => {
  try {
    const refreshed = await refreshBrandingOrder(req.params.id as string, req.userId!);
    res.json({ orderId: req.params.id, ...refreshed });
  } catch (err) {
    const msg = err instanceof Error ? err.message : "Refresh failed";
    if (msg === "Order not found") {
      res.status(404).json({ error: "Order not found" });
      return;
    }
    /* Provider detail stays in the server log — buyers get house copy. */
    logger.error({ err, orderId: req.params.id }, "[branding-shop] order refresh failed");
    res.status(502).json({ error: "Couldn't refresh that order — try again in a moment." });
  }
});

/* ── POST /api/branding-shop/webhooks/printful — provider webhook ──────────
   Printful posts order events here (type + data). The shared secret
   PRINTFUL_WEBHOOK_SECRET must match (?secret= or
   x-printful-webhook-secret header). Fail-closed like the Resend /
   Too Lost webhooks: when the secret is unset the endpoint answers
   503 webhook_not_configured and processes nothing — an unset secret
   must never mean an open door onto order states. */
router.post("/branding-shop/webhooks/printful", async (req, res) => {
  const expected = process.env["PRINTFUL_WEBHOOK_SECRET"];
  if (!expected) {
    res.status(503).json({ error: "webhook_not_configured" });
    return;
  }
  const got =
    (req.query["secret"] as string | undefined) ??
    (req.headers["x-printful-webhook-secret"] as string | undefined);
  if (got !== expected) {
    res.status(401).json({ error: "Invalid webhook secret." });
    return;
  }

  const { type, data } = (req.body ?? {}) as {
    type?: string;
    data?: { order?: { id?: number | string; status?: string }; shipment?: { tracking_number?: string; tracking_url?: string } };
  };
  const providerOrderId = data?.order?.id != null ? String(data.order.id) : null;
  if (!providerOrderId) {
    res.status(400).json({ error: "Missing order id in webhook payload." });
    return;
  }

  let status: FulfillmentStatus = "in_production";
  const t = (type ?? "").toLowerCase();
  if (t.includes("ship")) status = "shipped";
  else if (t.includes("deliver")) status = "delivered";
  else if (t.includes("fail")) status = "failed";
  else if (t.includes("cancel")) status = "canceled";
  else if (t.includes("draft") || t.includes("pending")) status = "pending";

  const newStatus = toOrderStatus(status);
  /* The status flip is a claim: it only lands when the status actually
     changes, and RETURNING names the buyer. Printful retries and
     duplicate event deliveries land zero rows and stay silent. */
  const claimed = await db.execute(sql`
    UPDATE branding_orders
    SET status = ${newStatus}
    WHERE provider_order_id = ${providerOrderId} AND status <> ${newStatus}
    RETURNING user_id
  `);
  await db.execute(sql`
    UPDATE branding_orders
    SET tracking_number = COALESCE(${data?.shipment?.tracking_number ?? null}, tracking_number),
        tracking_url = COALESCE(${data?.shipment?.tracking_url ?? null}, tracking_url)
    WHERE provider_order_id = ${providerOrderId}
  `);
  const buyerId = (claimed.rows[0] as { user_id?: string } | undefined)?.user_id;
  if (buyerId) {
    await tellBrandingBuyer({
      userId: buyerId,
      status: newStatus,
      trackingNumber: data?.shipment?.tracking_number ?? null,
    });
  }

  logger.info({ type, providerOrderId, status }, "[branding-shop] Printful webhook processed");
  res.json({ received: true });
});

export default router;

/* Re-exported for tests: catalog + pricing constants + schemas + statuses. */
const ORDER_STATUSES = [
  "received",
  "pending_fulfillment",
  "in_production",
  "shipped",
  "delivered",
  "canceled",
  "failed",
] as const;
export { PRODUCTS, DESIGN_CREDIT_COST, designSchema, orderSchema, ORDER_STATUSES };
export type { ProductKey };
