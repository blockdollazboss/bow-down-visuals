import { Router, type Request, type Response } from "express";
import type Stripe from "stripe";
import { z } from "zod";
import OpenAI from "openai";
import { randomUUID } from "crypto";
import { sql, eq, desc, and } from "drizzle-orm";
import { db, wave8SponsorDealsTable, moneyEntriesTable } from "@workspace/db";
import { getOpenAI, getTextModel } from "../../lib/ai-clients";
import { publicApiLimiter } from "../../lib/rate-limit";
import { logger } from "../../lib/logger";
import { requireAuth } from "../../middlewares/require-auth";
import {
  chargeCredits,
  refundCredits,
  canUseCredits,
  OutOfCreditsError,
  CreditsDisabledError,
  buildChargeIdempotencyKey,
  voidChargeIdempotencyKey,
} from "../../lib/credits";
import {
  findStoredGenerationResult,
  storeGenerationResult,
} from "../../lib/generation-stored-results";
import { invokeRailHandler, type RailCoreDeps, type RailCoreResult } from "../../lib/rail-core";
import { buildCheckoutSessionIdempotencyKey, createGuardedStripeClient, fingerprintStripeRequestParams } from "../../lib/stripe-client";
import { checkoutBaseUrl } from "../../lib/stripe-checkout";
import { isEmbeddedCheckoutEnabled } from "../../lib/embedded-checkout";
import { escrowHeldCents } from "../../lib/escrow-held";
import { notifyUserEvent, type UserEventInput } from "../../lib/push-events";

/* ── Sponsor lifecycle fan-out (fan-out truth, stack1100 Y3) ───────────
   This 1,900-line escrow lifecycle ran with ZERO notifications: a brand
   never learned a creator applied, a creator never learned they were
   picked, that escrow funded, or that payment released — every party
   had to poll the dashboard to discover money-moving state changes.
   Each tell below fires through the one event door (money category —
   the settings copy names plan and credit-pack events there; these are
   the marketplace's money landings), gated on the transition actually
   LANDING (a RETURNING row / an insert that took), so replays and
   race-losers stay silent. Seam + pure builder, the house pattern. */
type SponsorEventNotifier = (input: UserEventInput) => Promise<unknown>;
let _sponsorEventNotifier: SponsorEventNotifier = notifyUserEvent;
/** Test seam — never used outside tests. */
export function __setSponsorEventNotifier(fn: SponsorEventNotifier | null): void {
  _sponsorEventNotifier = fn ?? notifyUserEvent;
}

export function buildSponsorEvent(input: {
  userId: string;
  dealId: string;
  kind: string;
  title: string;
  body: string;
}): UserEventInput {
  return {
    userId: input.userId,
    category: "money",
    kind: input.kind,
    title: input.title,
    body: input.body,
    link: `/sponsors/${input.dealId}`,
  };
}

/** Fire one sponsor tell. Best-effort: never throws into a money path. */
async function tellSponsorParty(input: {
  userId: string;
  dealId: string;
  kind: string;
  title: string;
  body: string;
}): Promise<void> {
  try {
    await _sponsorEventNotifier(buildSponsorEvent(input));
  } catch (err) {
    logger.warn({ err, userId: input.userId, kind: input.kind }, "[sponsors] lifecycle tell failed (transition stands)");
  }
}

/** The reversal engine un-funds a funded-but-unreleased deal (refund /
 *  chargeback). The creator working against that escrow is the harmed
 *  party and was never told — this is the tell, called by
 *  lib/payment-reversals only after its flip actually lands. */
export async function notifySponsorEscrowReversed(dealId: string): Promise<void> {
  try {
    const rows = await db.execute(sql`
      SELECT accepted_user_id FROM sponsor_deals WHERE id = ${dealId} LIMIT 1
    `);
    const row = rows.rows[0] as { accepted_user_id: string | null } | undefined;
    if (!row?.accepted_user_id) return;
    await tellSponsorParty({
      userId: row.accepted_user_id,
      dealId,
      kind: "sponsor_escrow_reversed",
      title: "Escrow funding reversed",
      body: "The funding for this sponsor deal was refunded or charged back, so the escrow is empty. Don't deliver against it until the brand funds it again.",
    });
  } catch (err) {
    logger.warn({ err, dealId }, "[sponsors] escrow-reversed tell failed (reversal stands)");
  }
}

/* Sponsor marketplace — brands post paid deals, creators apply with a pitch.
 * Money rules (standing pricing rule: AI/compute burns credits, pure UI is free):
 *  - posting a deal: 500 credits (brands pay for the listing)
 *  - applying to a deal: free (pure UI — just stores the pitch)
 *  - browsing deals: free (pure UI — just reads)
 *  - AI pitch writer / AI deal matcher: 100 credits each, charged BEFORE the
 *    model call, auto-refunded on provider failure.
 *
 * GPT-6 note: use `max_completion_tokens` — gpt-6.1-sol rejects `max_tokens`.
 *
 * Queries use raw SQL via db.execute(sql``) rather than the drizzle query
 * builder (same pattern as the locations route — pg-mem and the node-postgres
 * shim don't speak the query builder's rowMode). */

/* 500 credits per deal posting — a business listing that can close real money,
   so it prices above impulse AI tools. Env-overridable without a deploy. */
export const SPONSOR_POST_CREDIT_COST =
  Number(process.env["SPONSOR_POST_CREDIT_COST"]) || 500;
/* 100 credits per AI assist — the house AI-action price (Post Assist,
   Auto-Grade, bio generator, camera planner all charge 100). Owner ruling
   Oct 29, 2026: the deal matcher aligns to 100 like its siblings — the "1"
   that lingered in comments and the client display was a pre-×100 leftover;
   this rail has charged 100 by default all along. Env-overridable. */
export const SPONSOR_AI_CREDIT_COST =
  Number(process.env["SPONSOR_AI_CREDIT_COST"]) || 100;

const MAX_ACTIVE_DEALS_FOR_MATCH = 20;

/* CA-5 (EXPOSED-REPLAY): one replay note per sponsors rail. A replayed
   request returns the stored body verbatim beside these lines — the client
   sees it was NOT charged again and did NOT create a second deal/pitch. */
const REPLAY_NOTE_DEAL_POST =
  "This is the deal you already posted with these details — edit a detail to post a different one.";
const REPLAY_NOTE_PITCH =
  "This is the pitch you already had written for this deal — change your details for a fresh one.";
const REPLAY_NOTE_MATCH =
  "These are the matches you already got for this profile — the list of live deals may have changed since.";
const REPLAY_NOTE_FOLLOWUP =
  "This is the follow-up draft you already got for this deal — the draft you send is unchanged.";

export const dealSchema = z.object({
  brandName:    z.string().min(1, "Brand name is required.").max(120),
  budgetMin:    z.number().int().min(0).max(100000000),
  budgetMax:    z.number().int().min(0).max(100000000),
  niche:        z.string().min(1, "Niche is required.").max(120),
  deliverables: z.string().min(1, "Deliverables are required.").max(500),
  description:  z.string().min(1, "Description is required.").max(2000),
  deadline:     z.string().datetime({ message: "Deadline must be an ISO date." }),
}).refine((d) => d.budgetMax >= d.budgetMin, {
  message: "Max budget must be at least the min budget.",
  path: ["budgetMax"],
});

export const applySchema = z.object({
  pitch: z.string().min(1, "Write a pitch first.").max(2000, "Pitch is too long (max 2000 characters)."),
  portfolioUrl: z.string().url("Portfolio must be a valid URL.").max(500).optional().or(z.literal("")),
});

export const pitchWriterSchema = z.object({
  dealId: z.string().uuid("Pick a deal to pitch for."),
  creatorName: z.string().max(120).optional().default(""),
  niche: z.string().min(1, "Niche is required.").max(120),
  followers: z.number().int().min(0).max(1000000000).optional().default(0),
  platforms: z.array(z.string().max(40)).max(5).optional().default([]),
  achievements: z.string().max(500).optional().default(""),
  tone: z.enum(["professional", "bold", "friendly"]).optional().default("professional"),
});

export const matcherSchema = z.object({
  niche: z.string().min(1, "Niche is required.").max(120),
  followers: z.number().int().min(0).max(1000000000).optional().default(0),
  platforms: z.array(z.string().max(40)).max(5).optional().default([]),
});

/* Raw DB row (snake_case) → API DTO (camelCase). */
interface DealRow {
  id: string;
  brand_name: string;
  budget_min: number;
  budget_max: number;
  niche: string;
  deliverables: string;
  description: string;
  deadline: string;
  posted_by: string;
  status: string;
  created_at: string;
}

interface DealDto {
  id: string;
  brandName: string;
  budgetMin: number;
  budgetMax: number;
  niche: string;
  deliverables: string;
  description: string;
  deadline: string;
  status: string;
  createdAt: string;
}

export function toDealDto(r: DealRow): DealDto {
  return {
    id: r.id,
    brandName: r.brand_name,
    budgetMin: r.budget_min,
    budgetMax: r.budget_max,
    niche: r.niche,
    deliverables: r.deliverables,
    description: r.description,
    deadline: r.deadline,
    status: r.status,
    createdAt: r.created_at,
  };
}

const router = Router();

/* Credit-spending lockdown (CREDITS_ADMIN_ONLY env): chargeCredits throws
   CreditsDisabledError BEFORE any deduction when this account may not spend
   yet (not an admin, no admin grant). The routes answer it honestly in
   plain language — the raw internal code "credits_disabled" must never be
   the user-facing text (Gate Pass 5, Oct 28: the live form rendered that
   raw code in its error banner because this route let the error escape to
   the global handler, whose body leads with the code). Same shape the
   live-tips rail uses: `error` is the sentence, `code` is the machine key. */
export const SPONSOR_SPENDING_PAUSED_MESSAGE =
  "Credit spending is paused on this account right now — nothing was charged.";

function spendingPaused(res: { status: (c: number) => { json: (b: unknown) => void } }) {
  res.status(403).json({ error: SPONSOR_SPENDING_PAUSED_MESSAGE, code: "CREDITS_DISABLED" });
}

function invalidBody(res: { status: (c: number) => { json: (b: unknown) => void } }, parsed: { error: z.ZodError }) {
  res.status(400).json({
    error: "Invalid request.",
    details: parsed.error.issues.map((i) => ({ field: i.path.join("."), message: i.message })),
  });
}

/* GET /api/sponsors/can-spend — can this account spend Visual Bucs right
   now? Free (pure read of the same predicate chargeCredits enforces:
   lib/credits canUseCredits). Exists so a poster under the pre-launch
   credit lockdown learns they're paused BEFORE their first failed post,
   instead of only from the 403 on the attempt (stack600 follow-on). The
   paused answer carries the same plain-words message the 403 carries, so
   the surface can show it verbatim; the raw internal code never appears
   as the message. */
router.get("/sponsors/can-spend", requireAuth, publicApiLimiter, async (req, res) => {
  try {
    const canSpend = await canUseCredits(req.userId!);
    if (canSpend) {
      res.json({ canSpend: true });
      return;
    }
    res.json({ canSpend: false, code: "CREDITS_DISABLED", message: SPONSOR_SPENDING_PAUSED_MESSAGE });
  } catch (err) {
    logger.error({ err }, "[sponsors] can-spend readout failed");
    res.status(500).json({ error: "Could not check credit spending — try again." });
  }
});

/* GET /api/sponsors/deals — browse active brand deals. Free (pure UI read). */
router.get("/sponsors/deals", requireAuth, publicApiLimiter, async (_req, res) => {
  try {
    const result = await db.execute(sql`
      SELECT id, brand_name, budget_min, budget_max, niche, deliverables,
             description, deadline, posted_by, status, created_at
      FROM sponsor_deals
      WHERE status = 'active'
      ORDER BY created_at DESC
      LIMIT 100
    `);
    res.json({ deals: (result.rows as unknown as DealRow[]).map(toDealDto) });
  } catch (err) {
    logger.error({ err }, "[sponsors] failed to list deals");
    res.status(500).json({ error: "Could not load deals — try again." });
  }
});

/* POST /api/sponsors/deals — brands post a deal. Paid: 5 credits. */
router.post("/sponsors/deals", requireAuth, publicApiLimiter, async (req, res) => {
  const parsed = dealSchema.safeParse(req.body ?? {});
  if (!parsed.success) {
    invalidBody(res, parsed);
    return;
  }

  /* CA-5 Pattern C: the stored result carries the created deal's id, so a
     replay returns THE deal already posted — no second charge AND no
     second sponsor_deals row. Pre-check BEFORE funding. */
  const idempotencyKey = buildChargeIdempotencyKey("sponsors-deal-post", req.userId!, null, {
    ...parsed.data,
  });
  const durable = await findStoredGenerationResult("sponsors-deal-post", idempotencyKey, req.userId!);
  if (
    durable &&
    typeof durable["deal"] === "object" &&
    durable["deal"] !== null
  ) {
    res.json({ ...durable, replayed: true, replayNote: REPLAY_NOTE_DEAL_POST });
    return;
  }

  let creditsRemaining: number;
  try {
    creditsRemaining = await chargeCredits(req.userId!, SPONSOR_POST_CREDIT_COST, {
      action: "Sponsor Deal Posting",
    }, { idempotencyKey });
  } catch (err) {
    if (err instanceof OutOfCreditsError) {
      res.status(402).json({
        error: "out_of_credits",
        message: "You're out of Visual Bucs — top up to post your deal.",
      });
      return;
    }
    if (err instanceof CreditsDisabledError) {
      spendingPaused(res);
      return;
    }
    throw err;
  }

  const d = parsed.data;
  try {
    const id = randomUUID();
    const result = await db.execute(sql`
      INSERT INTO sponsor_deals
        (id, brand_name, budget_min, budget_max, niche, deliverables, description, deadline, posted_by, status)
      VALUES
        (${id}, ${d.brandName.trim()}, ${d.budgetMin}, ${d.budgetMax}, ${d.niche.trim()},
         ${d.deliverables.trim()}, ${d.description.trim()}, ${d.deadline}, ${req.userId!}, 'active')
      RETURNING id, brand_name, budget_min, budget_max, niche, deliverables,
                description, deadline, posted_by, status, created_at
    `);
    const deal = toDealDto(result.rows[0] as unknown as DealRow);
    const body = { deal, creditsUsed: SPONSOR_POST_CREDIT_COST, creditsRemaining };
    /* Persist BEFORE answering (fail-open inside the helper) — the stored
       body carries the deal row's identity, so a replay returns it
       verbatim instead of inserting a duplicate deal. */
    await storeGenerationResult("sponsors-deal-post", idempotencyKey, req.userId!, { ...body });
    res.json(body);
  } catch (err) {
    logger.error({ err }, "[sponsors] failed to store deal — refunding");
    /* CA-5: a landed refund also VOIDS the charge's idempotency key. */
    let refunded = true;
    try {
      await refundCredits(req.userId!, SPONSOR_POST_CREDIT_COST, {
        action: "Sponsor Deal Posting — Refund (save failed)",
      });
    } catch {
      refunded = false;
    }
    if (refunded) {
      await voidChargeIdempotencyKey(idempotencyKey).catch(() => false);
    }
    res.status(500).json({ error: "Could not post your deal — Visual Bucs refunded, try again." });
  }
});

async function findActiveDeal(dealId: string): Promise<DealRow | null> {
  const result = await db.execute(sql`
    SELECT id, brand_name, budget_min, budget_max, niche, deliverables,
           description, deadline, posted_by, status, created_at
    FROM sponsor_deals
    WHERE id = ${dealId} AND status = 'active'
    LIMIT 1
  `);
  return (result.rows[0] as unknown as DealRow) ?? null;
}

/* POST /api/sponsors/deals/:id/apply — creators apply with a pitch. Free. */
router.post("/sponsors/deals/:id/apply", requireAuth, publicApiLimiter, async (req, res) => {
  const parsed = applySchema.safeParse(req.body ?? {});
  if (!parsed.success) {
    invalidBody(res, parsed);
    return;
  }
  const rawId = req.params["id"];
  const dealId = Array.isArray(rawId) ? rawId[0] : rawId;
  if (!dealId || !z.string().uuid().safeParse(dealId).success) {
    res.status(400).json({ error: "Invalid deal id." });
    return;
  }

  try {
    const deal = await findActiveDeal(dealId);
    if (!deal) {
      res.status(404).json({ error: "That deal is no longer active." });
      return;
    }
    /* Fast-path duplicate check (works everywhere, including pg-mem's
       partial ON CONFLICT support). The ON CONFLICT below is the race guard
       for concurrent double-submits in production. */
    const existing = await db.execute(sql`
      SELECT id FROM sponsor_applications
      WHERE deal_id = ${dealId} AND user_id = ${req.userId!}
      LIMIT 1
    `);
    if (existing.rows.length > 0) {
      res.status(409).json({ error: "You've already applied to this deal." });
      return;
    }
    const result = await db.execute(sql`
      INSERT INTO sponsor_applications (id, deal_id, user_id, pitch, portfolio_url, status)
      VALUES (${randomUUID()}, ${dealId}, ${req.userId!}, ${parsed.data.pitch.trim()}, ${parsed.data.portfolioUrl?.trim() || null}, 'pending')
      ON CONFLICT (deal_id, user_id) DO NOTHING
      RETURNING id, deal_id, user_id, pitch, portfolio_url, status, created_at
    `);
    if (result.rows.length === 0) {
      res.status(409).json({ error: "You've already applied to this deal." });
      return;
    }
    /* The insert landed — the brand hears about the application
       (replays die at the conflict above, so this fires once). */
    await tellSponsorParty({
      userId: deal.posted_by,
      dealId,
      kind: "sponsor_application",
      title: `New application: ${deal.niche} deal`,
      body: "A creator just applied with a pitch. Open the deal to review it and pick your creator.",
    });
    res.json({ success: true, application: result.rows[0] });
  } catch (err) {
    logger.error({ err }, "[sponsors] failed to store application");
    res.status(500).json({ error: "Could not send your application — try again." });
  }
});

/* POST /api/sponsors/pitch — AI pitch writer. Paid: 100 credits, charged BEFORE
   the model call, auto-refunded on provider failure. */
const sponsorPitchHandler = async (req: Request, res: Response) => {
  const parsed = pitchWriterSchema.safeParse(req.body ?? {});
  if (!parsed.success) {
    invalidBody(res, parsed);
    return;
  }

  /* CA-5: durable replay pre-check BEFORE funding — an identical re-ask
     returns the pitch already written, free. */
  const pitchKey = buildChargeIdempotencyKey("sponsors-pitch", req.userId!, null, {
    ...parsed.data,
  });
  const pitchStored = await findStoredGenerationResult("sponsors-pitch", pitchKey, req.userId!);
  if (pitchStored && typeof pitchStored["pitch"] === "string" && pitchStored["pitch"] !== "") {
    res.json({ ...pitchStored, replayed: true, replayNote: REPLAY_NOTE_PITCH });
    return;
  }
  /* CA-5: every refund on this rail also VOIDS the charge's key. */
  const pitchRefund = async (action: string) => {
    let refunded = true;
    try {
      await refundCredits(req.userId!, SPONSOR_AI_CREDIT_COST, { action });
    } catch {
      refunded = false;
    }
    if (refunded) {
      await voidChargeIdempotencyKey(pitchKey).catch(() => false);
    }
  };

  let creditsRemaining: number;
  try {
    creditsRemaining = await chargeCredits(req.userId!, SPONSOR_AI_CREDIT_COST, {
      action: "Sponsor AI Pitch Writer",
    }, { idempotencyKey: pitchKey });
  } catch (err) {
    if (err instanceof OutOfCreditsError) {
      res.status(402).json({
        error: "out_of_credits",
        message: "You're out of Visual Bucs — top up to write your pitch.",
      });
      return;
    }
    if (err instanceof CreditsDisabledError) {
      spendingPaused(res);
      return;
    }
    throw err;
  }

  const p = parsed.data;
  try {
    const deal = await findActiveDeal(p.dealId);
    if (!deal) {
      await pitchRefund("Sponsor AI Pitch Writer — Refund (deal inactive)");
      res.status(404).json({ error: "That deal is no longer active — Visual Buc refunded." });
      return;
    }

    const toneLine =
      p.tone === "bold"
        ? "Confident and direct — sell the results hard."
        : p.tone === "friendly"
          ? "Warm and personable — like a DM from a friend who happens to be a pro."
          : "Polished and professional — agency-grade but not stiff.";

    const completion = await getOpenAI().chat.completions.create({
      model: getTextModel(),
      messages: [
        {
          role: "system",
          content:
            `You are a sponsorship deal-closer writing a creator's pitch to a brand. ` +
            `Write a short, sharp pitch (120-180 words) the creator can paste into their ` +
            `application. Structure: hook (why THIS brand), proof (stats + niche fit), ` +
            `the offer (what they'll deliver, mapped to the brand's deliverables), ` +
            `close (clear next step). ${toneLine} No fluff, no begging, no fake stats — ` +
            `only use the numbers given. Return ONLY JSON: ` +
            `{"pitch": "...", "subject": "..."}`,
        },
        {
          role: "user",
          content:
            `Write my pitch for this deal.\n` +
            `Brand: ${deal.brand_name}\n` +
            `Budget: $${deal.budget_min.toLocaleString()}–$${deal.budget_max.toLocaleString()}\n` +
            `Niche wanted: ${deal.niche}\n` +
            `Deliverables: ${deal.deliverables}\n` +
            `What they're about: ${deal.description}\n` +
            `Deadline: ${String(deal.deadline).slice(0, 10)}\n\n` +
            `About me:\n` +
            `Name: ${p.creatorName.trim() || "Creator"}\n` +
            `Niche: ${p.niche.trim()}\n` +
            `Followers: ${p.followers.toLocaleString()}` +
            `${p.platforms.length > 0 ? ` across ${p.platforms.join(", ")}` : ""}\n` +
            `${p.achievements.trim() ? `Wins: ${p.achievements.trim()}\n` : ""}`,
        },
      ],
      response_format: { type: "json_object" },
      max_completion_tokens: 800,
    });

    const raw = completion.choices[0]?.message?.content ?? "{}";
    let pitch = "";
    let subject = "";
    try {
      const j = JSON.parse(raw) as { pitch?: unknown; subject?: unknown };
      pitch = typeof j.pitch === "string" ? j.pitch.trim() : "";
      subject = typeof j.subject === "string" ? j.subject.trim() : "";
    } catch {
      /* fall through to the empty check */
    }
    if (!pitch) {
      throw new Error("Model returned no usable pitch");
    }

    const pitchBody = { pitch, subject, creditsUsed: SPONSOR_AI_CREDIT_COST, creditsRemaining };
    /* Persist BEFORE answering (fail-open inside the helper). */
    await storeGenerationResult("sponsors-pitch", pitchKey, req.userId!, { ...pitchBody });
    res.json(pitchBody);
  } catch (err) {
    logger.error({ err }, "[sponsors] pitch writer failed — refunding");
    await pitchRefund("Sponsor AI Pitch Writer — Refund (provider failed)");
    if (err instanceof OpenAI.APIError && (err.status === 429 || err.code === "insufficient_quota")) {
      res.status(503).json({ error: "The pitch writer is catching its breath — try again in a moment." });
      return;
    }
    res.status(502).json({ error: "The pitch writer hiccupped — Visual Buc refunded, try again." });
  }
};

router.post("/sponsors/pitch", requireAuth, publicApiLimiter, sponsorPitchHandler);

/* Operator core (Tier-3 Wave 1): the operator sponsors.pitch tool runs this exact handler in-process (lib/rail-core) - same SPONSOR_AI_CREDIT_COST charge and refund-on-failure the page gets. */
export async function runSponsorPitch(deps: RailCoreDeps, body: unknown): Promise<RailCoreResult> {
  return invokeRailHandler(sponsorPitchHandler as never, deps, { body });
}

/* POST /api/sponsors/match — AI deal matcher. Paid: 100 credits, charged BEFORE
   the model call, auto-refunded on provider failure. */
const sponsorMatchHandler = async (req: Request, res: Response) => {
  const parsed = matcherSchema.safeParse(req.body ?? {});
  if (!parsed.success) {
    invalidBody(res, parsed);
    return;
  }

  /* CA-5: durable replay pre-check BEFORE funding — an identical re-ask
     returns the matches already computed, free. */
  const matchKey = buildChargeIdempotencyKey("sponsors-match", req.userId!, null, {
    ...parsed.data,
  });
  const matchStored = await findStoredGenerationResult("sponsors-match", matchKey, req.userId!);
  if (matchStored && Array.isArray(matchStored["matches"])) {
    res.json({ ...matchStored, replayed: true, replayNote: REPLAY_NOTE_MATCH });
    return;
  }
  /* CA-5: every refund on this rail also VOIDS the charge's key. */
  const matchRefund = async (action: string) => {
    let refunded = true;
    try {
      await refundCredits(req.userId!, SPONSOR_AI_CREDIT_COST, { action });
    } catch {
      refunded = false;
    }
    if (refunded) {
      await voidChargeIdempotencyKey(matchKey).catch(() => false);
    }
  };

  let creditsRemaining: number;
  try {
    creditsRemaining = await chargeCredits(req.userId!, SPONSOR_AI_CREDIT_COST, {
      action: "Sponsor AI Deal Matcher",
    }, { idempotencyKey: matchKey });
  } catch (err) {
    if (err instanceof OutOfCreditsError) {
      res.status(402).json({
        error: "out_of_credits",
        message: "You're out of Visual Bucs — top up to find your matches.",
      });
      return;
    }
    if (err instanceof CreditsDisabledError) {
      spendingPaused(res);
      return;
    }
    throw err;
  }

  const m = parsed.data;
  try {
    const result = await db.execute(sql`
      SELECT id, brand_name, budget_min, budget_max, niche, deliverables,
             description, deadline, posted_by, status, created_at
      FROM sponsor_deals
      WHERE status = 'active'
      ORDER BY created_at DESC
      LIMIT ${MAX_ACTIVE_DEALS_FOR_MATCH}
    `);
    const deals = result.rows as unknown as DealRow[];

    if (deals.length === 0) {
      await matchRefund("Sponsor AI Deal Matcher — Refund (no deals)");
      res.json({
        matches: [],
        note: "No active deals right now — check back soon.",
        creditsUsed: 0,
        creditsRemaining: creditsRemaining + SPONSOR_AI_CREDIT_COST,
      });
      return;
    }

    const dealLines = deals
      .map(
        (d, i) =>
          `[${i}] id=${d.id} | ${d.brand_name} | $${d.budget_min.toLocaleString()}–$${d.budget_max.toLocaleString()} ` +
          `| niche: ${d.niche} | deliverables: ${d.deliverables} | deadline: ${String(d.deadline).slice(0, 10)}`,
      )
      .join("\n");

    const completion = await getOpenAI().chat.completions.create({
      model: getTextModel(),
      messages: [
        {
          role: "system",
          content:
            `You are a sponsorship matchmaker for creators. Given a creator's ` +
            `profile and a list of active brand deals, rank the best fits. ` +
            `Weigh niche alignment first, then budget realism for their audience ` +
            `size, then deadline urgency. Return ONLY JSON: ` +
            `{"matches": [{"dealIndex": <number from the list>, "score": <0-100>, ` +
            `"why": "...one sentence..."}], "note": "...one line of advice..."}. ` +
            `Include at most 5 matches, sorted by score desc. Never invent deals — ` +
            `only reference dealIndex values from the list.`,
        },
        {
          role: "user",
          content:
            `Find my best deals.\n` +
            `Niche: ${m.niche.trim()}\n` +
            `Followers: ${m.followers.toLocaleString()}` +
            `${m.platforms.length > 0 ? ` on ${m.platforms.join(", ")}` : ""}\n\n` +
            `Active deals:\n${dealLines}`,
        },
      ],
      response_format: { type: "json_object" },
      max_completion_tokens: 800,
    });

    const raw = completion.choices[0]?.message?.content ?? "{}";
    interface MatchJson { dealIndex?: unknown; score?: unknown; why?: unknown }
    const clamp = (n: number) => Math.max(0, Math.min(100, Math.round(n)));
    let matches: { dealId: string; brandName: string; score: number; why: string }[] = [];
    let note = "";
    try {
      const j = JSON.parse(raw) as { matches?: unknown; note?: unknown };
      if (Array.isArray(j.matches)) {
        matches = (j.matches as MatchJson[])
          .filter((x) => x && typeof x === "object")
          .map((x) => {
            const idx = typeof x.dealIndex === "number" ? Math.floor(x.dealIndex) : -1;
            const deal = idx >= 0 && idx < deals.length ? deals[idx] : undefined;
            if (!deal) return null;
            return {
              dealId: deal.id,
              brandName: deal.brand_name,
              score: typeof x.score === "number" ? clamp(x.score) : 0,
              why: typeof x.why === "string" ? x.why.trim().slice(0, 300) : "",
            };
          })
          .filter((x): x is { dealId: string; brandName: string; score: number; why: string } => x !== null)
          .slice(0, 5);
      }
      if (typeof j.note === "string" && j.note.trim()) note = j.note.trim().slice(0, 300);
    } catch {
      /* fall through to the empty check */
    }
    if (matches.length === 0) {
      throw new Error("Model returned no usable matches");
    }

    const matchBody = { matches, note, creditsUsed: SPONSOR_AI_CREDIT_COST, creditsRemaining };
    /* Persist BEFORE answering (fail-open inside the helper). */
    await storeGenerationResult("sponsors-match", matchKey, req.userId!, { ...matchBody });
    res.json(matchBody);
  } catch (err) {
    logger.error({ err }, "[sponsors] deal matcher failed — refunding");
    await matchRefund("Sponsor AI Deal Matcher — Refund (provider failed)");
    if (err instanceof OpenAI.APIError && (err.status === 429 || err.code === "insufficient_quota")) {
      res.status(503).json({ error: "The matcher is catching its breath — try again in a moment." });
      return;
    }
    res.status(502).json({ error: "The matcher hiccupped — Visual Buc refunded, try again." });
  }
};

router.post("/sponsors/match", requireAuth, publicApiLimiter, sponsorMatchHandler);

/* Operator core (Tier-3 Wave 1): the operator sponsors.match tool runs this exact handler in-process (lib/rail-core) - same SPONSOR_AI_CREDIT_COST charge and refund-on-failure the page gets. */
export async function runSponsorMatch(deps: RailCoreDeps, body: unknown): Promise<RailCoreResult> {
  return invokeRailHandler(sponsorMatchHandler as never, deps, { body });
}

/* ── v2: deal lifecycle + escrow ─────────────────────────────────────────
   Deal statuses: active → funded → in_progress → completed → paid
   (plus cancelled). Application statuses: pending → accepted | rejected.
   Platform fee: 15% of every released deal (env-overridable). */

/* Platform cut in basis points — 1500 = 15%. Env-overridable without a deploy. */
export const SPONSOR_PLATFORM_FEE_BPS =
  Number(process.env["SPONSOR_PLATFORM_FEE_BPS"]) || 1500;

export function sponsorFeeSplit(grossCents: number): { feeCents: number; netCents: number } {
  const feeCents = Math.round((grossCents * SPONSOR_PLATFORM_FEE_BPS) / 10000);
  return { feeCents, netCents: grossCents - feeCents };
}

export function isStripeConfigured(): boolean {
  return !!process.env["STRIPE_SECRET_KEY"];
}

function uuidParam(raw: unknown): string | null {
  const v = Array.isArray(raw) ? raw[0] : raw;
  return typeof v === "string" && z.string().uuid().safeParse(v).success ? v : null;
}

interface FullDealRow extends DealRow {
  agreed_amount_cents: number | null;
  escrow_status: string;
  stripe_session_id: string | null;
  stripe_payment_intent_id: string | null;
  platform_fee_cents: number | null;
  creator_payout_cents: number | null;
  accepted_application_id: string | null;
  accepted_user_id: string | null;
  paid_at: string | null;
}

const FULL_DEAL_COLS = `
  id, brand_name, budget_min, budget_max, niche, deliverables,
  description, deadline, posted_by, status, created_at,
  agreed_amount_cents, escrow_status, stripe_session_id,
  stripe_payment_intent_id, platform_fee_cents,
  creator_payout_cents, accepted_application_id, accepted_user_id, paid_at
`;

interface FullDealDto extends DealDto {
  postedBy: string;
  agreedAmountCents: number | null;
  escrowStatus: string;
  platformFeeCents: number | null;
  creatorPayoutCents: number | null;
  acceptedApplicationId: string | null;
  acceptedUserId: string | null;
  paidAt: string | null;
  applicationCount: number;
  myApplicationStatus: string | null;
}

function toFullDealDto(r: FullDealRow, applicationCount: number, myApplicationStatus: string | null): FullDealDto {
  return {
    ...toDealDto(r),
    postedBy: r.posted_by,
    agreedAmountCents: r.agreed_amount_cents,
    escrowStatus: r.escrow_status,
    platformFeeCents: r.platform_fee_cents,
    creatorPayoutCents: r.creator_payout_cents,
    acceptedApplicationId: r.accepted_application_id,
    acceptedUserId: r.accepted_user_id,
    paidAt: r.paid_at,
    applicationCount,
    myApplicationStatus,
  };
}

async function findDeal(dealId: string): Promise<FullDealRow | null> {
  const result = await db.execute(sql`
    SELECT ${sql.raw(FULL_DEAL_COLS)}
    FROM sponsor_deals
    WHERE id = ${dealId}
    LIMIT 1
  `);
  return (result.rows[0] as unknown as FullDealRow) ?? null;
}

async function countApplications(dealId: string): Promise<number> {
  const result = await db.execute(sql`
    SELECT COUNT(*)::int AS n FROM sponsor_applications WHERE deal_id = ${dealId}
  `);
  return Number((result.rows[0] as { n: number }).n ?? 0);
}

async function myApplicationStatus(dealId: string, userId: string): Promise<string | null> {
  const result = await db.execute(sql`
    SELECT status FROM sponsor_applications
    WHERE deal_id = ${dealId} AND user_id = ${userId}
    LIMIT 1
  `);
  const row = result.rows[0] as { status: string } | undefined;
  return row?.status ?? null;
}

/* GET /api/sponsors/deals/:id — deal detail. Free (pure UI read).
   Brand owner sees escrow internals; everyone sees the public fields. */
router.get("/sponsors/deals/:id", requireAuth, publicApiLimiter, async (req, res) => {
  const dealId = uuidParam(req.params["id"]);
  if (!dealId) {
    res.status(400).json({ error: "Invalid deal id." });
    return;
  }
  try {
    const deal = await findDeal(dealId);
    if (!deal) {
      res.status(404).json({ error: "Deal not found." });
      return;
    }
    const [applicationCount, myStatus] = await Promise.all([
      countApplications(dealId),
      myApplicationStatus(dealId, req.userId!),
    ]);
    const dto = toFullDealDto(deal, applicationCount, myStatus);
    /* Hide escrow internals from non-participants. */
    if (deal.posted_by !== req.userId && deal.accepted_user_id !== req.userId) {
      dto.platformFeeCents = null;
      dto.creatorPayoutCents = null;
    }
    res.json({ deal: dto });
  } catch (err) {
    logger.error({ err }, "[sponsors] failed to load deal detail");
    res.status(500).json({ error: "Could not load the deal — try again." });
  }
});

/* GET /api/sponsors/deals/:id/applications — brand reviews applications.
   Only the deal poster can see the pitch list. Free (pure UI read). */
router.get("/sponsors/deals/:id/applications", requireAuth, publicApiLimiter, async (req, res) => {
  const dealId = uuidParam(req.params["id"]);
  if (!dealId) {
    res.status(400).json({ error: "Invalid deal id." });
    return;
  }
  try {
    const deal = await findDeal(dealId);
    if (!deal) {
      res.status(404).json({ error: "Deal not found." });
      return;
    }
    if (deal.posted_by !== req.userId) {
      res.status(403).json({ error: "Only the brand that posted this deal can review applications." });
      return;
    }
    const result = await db.execute(sql`
      SELECT id, deal_id, user_id, pitch, status, portfolio_url, decided_at, created_at
      FROM sponsor_applications
      WHERE deal_id = ${dealId}
      ORDER BY created_at ASC
    `);
    res.json({ applications: result.rows });
  } catch (err) {
    logger.error({ err }, "[sponsors] failed to list applications");
    res.status(500).json({ error: "Could not load applications — try again." });
  }
});

const reviewApplicationSchema = z.object({
  action: z.enum(["accept", "reject"]),
  /* Agreed payout in cents — required when accepting. Must sit inside the
     deal's posted budget range so brands can't bait-and-switch. */
  agreedAmountCents: z.number().int().min(100).max(100000000).optional(),
});

/* PATCH /api/sponsors/applications/:id — brand accepts or rejects.
   Accepting locks the deal to that creator (other pending applications are
   rejected) and arms it for escrow funding. Free (pure UI action). */
router.patch("/sponsors/applications/:id", requireAuth, publicApiLimiter, async (req, res) => {
  const appId = uuidParam(req.params["id"]);
  const parsed = reviewApplicationSchema.safeParse(req.body ?? {});
  if (!appId || !parsed.success) {
    res.status(400).json({ error: "Invalid request.", details: !parsed.success ? parsed.error.issues.map((i) => i.message) : undefined });
    return;
  }
  try {
    const appRows = await db.execute(sql`
      SELECT a.id, a.deal_id, a.user_id, a.status, d.posted_by, d.status AS deal_status,
             d.budget_min, d.budget_max, d.accepted_application_id, d.brand_name
      FROM sponsor_applications a
      JOIN sponsor_deals d ON d.id = a.deal_id
      WHERE a.id = ${appId}
      LIMIT 1
    `);
    const app = appRows.rows[0] as unknown as {
      id: string; deal_id: string; user_id: string; status: string;
      posted_by: string; deal_status: string; budget_min: number; budget_max: number;
      accepted_application_id: string | null; brand_name: string;
    } | undefined;
    if (!app) {
      res.status(404).json({ error: "Application not found." });
      return;
    }
    if (app.posted_by !== req.userId) {
      res.status(403).json({ error: "Only the brand that posted this deal can review applications." });
      return;
    }
    if (app.status !== "pending") {
      res.status(409).json({ error: `This application was already ${app.status}.` });
      return;
    }

    if (parsed.data.action === "reject") {
      /* Claim the decision: only a still-pending application flips, so
         a racing double-review can't tell the creator twice. */
      const claimed = await db.execute(sql`
        UPDATE sponsor_applications
        SET status = 'rejected', decided_at = NOW()
        WHERE id = ${appId} AND status = 'pending'
        RETURNING id
      `);
      if (claimed.rows.length === 0) {
        res.status(409).json({ error: "This application was already decided." });
        return;
      }
      await tellSponsorParty({
        userId: app.user_id,
        dealId: app.deal_id,
        kind: "sponsor_application_rejected",
        title: "Application update",
        body: `${app.brand_name} went a different way on this deal — your application wasn't picked. More deals are posted all the time.`,
      });
      res.json({ success: true, status: "rejected" });
      return;
    }

    /* accept */
    if (app.deal_status !== "active") {
      res.status(409).json({ error: "This deal is no longer accepting creators." });
      return;
    }
    if (app.accepted_application_id) {
      res.status(409).json({ error: "This deal already has an accepted creator." });
      return;
    }
    const agreed = parsed.data.agreedAmountCents;
    if (!agreed) {
      res.status(400).json({ error: "Set the agreed payout (in cents) to accept a creator." });
      return;
    }
    const minCents = app.budget_min * 100;
    const maxCents = app.budget_max * 100;
    if (agreed < minCents || agreed > maxCents) {
      res.status(400).json({ error: `Agreed payout must be within the posted budget ($${app.budget_min.toLocaleString()}–$${app.budget_max.toLocaleString()}).` });
      return;
    }
    /* Claim the acceptance (same exactly-once discipline as reject):
       only a still-pending application flips. */
    const claimed = await db.execute(sql`
      UPDATE sponsor_applications
      SET status = 'accepted', decided_at = NOW()
      WHERE id = ${appId} AND status = 'pending'
      RETURNING id
    `);
    if (claimed.rows.length === 0) {
      res.status(409).json({ error: "This application was already decided." });
      return;
    }
    const autoRejected = await db.execute(sql`
      UPDATE sponsor_applications
      SET status = 'rejected', decided_at = NOW()
      WHERE deal_id = ${app.deal_id} AND id <> ${appId} AND status = 'pending'
      RETURNING user_id
    `);
    await db.execute(sql`
      UPDATE sponsor_deals
      SET accepted_application_id = ${appId}, accepted_user_id = ${app.user_id},
          agreed_amount_cents = ${agreed}
      WHERE id = ${app.deal_id}
    `);
    await tellSponsorParty({
      userId: app.user_id,
      dealId: app.deal_id,
      kind: "sponsor_application_accepted",
      title: "Your application was accepted",
      body: `${app.brand_name} picked you — agreed payout ${pipelineFmtMoney(agreed)}. The brand funds the escrow next; start the work once it's funded.`,
    });
    /* The creators who lost the deal to this acceptance were decided
       too — each hears it exactly once (their rows just flipped). */
    for (const row of autoRejected.rows as Array<{ user_id: string }>) {
      await tellSponsorParty({
        userId: row.user_id,
        dealId: app.deal_id,
        kind: "sponsor_application_rejected",
        title: "Application update",
        body: `${app.brand_name} picked another creator for this deal — your application wasn't picked. More deals are posted all the time.`,
      });
    }
    res.json({ success: true, status: "accepted", agreedAmountCents: agreed });
  } catch (err) {
    logger.error({ err }, "[sponsors] failed to review application");
    res.status(500).json({ error: "Could not review the application — try again." });
  }
});

const fundSchema = z.object({
  amountCents: z.number().int().min(100).max(100000000),
  /* Embedded checkout (owner law 2026-10-26: never leave the site):
     "embedded" creates the SAME escrow session in embedded_page
     ui_mode and answers its clientSecret so the brand pays on the
     page; absent/"hosted" keeps the hosted-URL shape. Honored only
     while the EMBEDDED_CHECKOUT kill switch is on. */
  uiMode: z.enum(["embedded", "hosted"]).optional(),
});

/**
 * Deterministic Stripe idempotency key for a sponsor escrow funding.
 * The intent is the durable funding act itself — the deal, its
 * accepted application, and the agreed amount: concurrent or retried
 * fund calls for that act reuse the original session instead of
 * minting a second payable one. A deal funds exactly once (its
 * escrow state machine refuses later attempts), so the intent never
 * needs to advance past a completion.
 */
export function buildSponsorEscrowCheckoutKey(args: {
  brandUserId: string;
  dealId: string;
  acceptedApplicationId: string;
  amountCents: number;
  /** The exact session parameters this key guards (presentation mode
   *  included), folded in as a fingerprint: the key identifies the
   *  request, not just the funding act — a parameter change under a
   *  reused key is what Stripe refuses. */
  requestParams?: unknown;
  /** Set ONLY when this attempt supersedes a proven-dead (expired /
   *  abandoned) Checkout session. A re-fund under the original key
   *  would make Stripe replay the dead session instead of minting a
   *  payable one, so the new attempt keys on the act PLUS the session
   *  it replaces: retries of THAT attempt reuse its key (and its one
   *  session), and a later supersede gets its own. Absent on a first
   *  attempt, so first-attempt keys are byte-identical to before. */
  supersededSessionId?: string | null;
}): string {
  return buildCheckoutSessionIdempotencyKey({
    memberId: args.brandUserId,
    rail: "sponsor-escrow",
    purchaseIntent: {
      dealId: args.dealId,
      acceptedApplicationId: args.acceptedApplicationId,
      amountCents: args.amountCents,
      ...(args.supersededSessionId
        ? { supersededSessionId: args.supersededSessionId }
        : {}),
    },
    requestFingerprint:
      args.requestParams === undefined ? undefined : fingerprintStripeRequestParams(args.requestParams),
  });
}

/* ── Abandoned-checkout re-fund (stack1400 item 5) ────────────────────
   A brand who opened the funding Checkout and walked away left the
   deal in 'funding' forever: the fund door refused every later attempt
   ("already funding") and nothing ever freed it — the session's
   expiry was handled by no webhook branch and no re-fund path. The
   fix has two doors, both keyed on the STORED session id so neither
   can free (or double-charge) a live or paid attempt:
   1. checkout.session.expired (webhook) and the sandbox supersede
      call freeSponsorEscrowFundingForSession — a guarded flip that
      only lands while the row is still 'funding' AND still carries
      that exact session id. Replays land zero rows: idempotent.
   2. A re-fund attempt lazily reconciles a 'funding' row against
      Stripe (a missed webhook must not strand the deal either):
      expired → free it and mint a fresh session; still open → hand
      back the SAME session (resume, never a second payable one);
      already paid → refuse (the webhook owns settlement); anything
      unverifiable → refuse with no state change. */

/** What a stored funding Checkout session's live Stripe state means
 *  for a re-fund attempt. Pure — pinned by unit tests. */
export type EscrowCheckoutSessionVerdict = "expired" | "open" | "paid" | "pending";

export function classifyEscrowCheckoutSession(session: {
  status?: string | null;
  payment_status?: string | null;
}): EscrowCheckoutSessionVerdict {
  if (session.status === "expired") return "expired";
  if (session.status === "complete" && session.payment_status === "paid") return "paid";
  if (session.status === "open") return "open";
  /* complete-but-unpaid (delayed payment settling) or anything
     unrecognized: not provably dead, not resumable here — the caller
     fails closed and changes nothing. */
  return "pending";
}

/**
 * Free a deal stuck in 'funding' back to 'unfunded', but ONLY for the
 * exact session that died. The guard (escrow_status='funding' AND
 * stripe_session_id = the dead session) is the whole safety story:
 * a webhook replay, a racing re-fund, or a stale expiry for a session
 * the deal has already moved past matches zero rows and changes
 * nothing — and a funded deal can never be freed by it. Returns
 * whether the flip landed.
 */
export async function freeSponsorEscrowFundingForSession(
  dealId: string,
  sessionId: string | null,
): Promise<boolean> {
  const freed = sessionId
    ? await db.execute(sql`
        UPDATE sponsor_deals
        SET escrow_status = 'unfunded', stripe_session_id = NULL
        WHERE id = ${dealId} AND escrow_status = 'funding' AND stripe_session_id = ${sessionId}
        RETURNING id
      `)
    : await db.execute(sql`
        UPDATE sponsor_deals
        SET escrow_status = 'unfunded', stripe_session_id = NULL
        WHERE id = ${dealId} AND escrow_status = 'funding' AND stripe_session_id IS NULL
        RETURNING id
      `);
  if (freed.rows.length > 0) {
    logger.info({ dealId, sessionId }, "[sponsors] stale funding freed — deal is re-fundable");
  }
  return freed.rows.length > 0;
}

/**
 * Base URL for the escrow funding session's return/success/cancel
 * landings. This route used to derive the base from REPLIT_DOMAINS
 * alone with an "http://localhost" fallback — on Render (where
 * REPLIT_DOMAINS is unset) every deployed funding session sent the
 * brand's browser to localhost after paying, killing the funded
 * landing (Gate #5, Nov 2). Settlement never depended on that
 * landing — it is webhook-owned — but the brand who just paid
 * landed on a dead page. The house helper derives the way the
 * other checkout rails do — explicit env domain first, then the
 * request's own forwarded host — and on a deployed runtime a
 * loopback base is refused outright: an honest "could not start
 * funding" beats a checkout that strands a paid deal.
 */
export function sponsorEscrowBaseUrl(req: Request): string {
  const base = checkoutBaseUrl(req);
  const deployed =
    process.env["NODE_ENV"] === "production" || !!process.env["RENDER"];
  const loopback = /^https?:\/\/(localhost|127\.0\.0\.1|\[::1\])(?::\d+)?(?:\/|$)/.test(base);
  if (deployed && isStripeConfigured() && loopback) {
    throw new Error(
      "Refusing to build a checkout return URL on a loopback base — no public base URL is configured for this deployment",
    );
  }
  return base;
}

/* POST /api/sponsors/deals/:id/fund — brand funds the escrow.
   With STRIPE_SECRET_KEY configured: returns a real Stripe Checkout
   URL — or, when the page asks for the embedded presentation, the
   session's clientSecret so the brand pays without leaving the site.
   Without it: sandbox mode — returns a mock session the frontend can
   "complete" to simulate the funding flow end to end. No credits involved;
   this is real money (or the sandbox stand-in). */
router.post("/sponsors/deals/:id/fund", requireAuth, publicApiLimiter, async (req, res) => {
  const dealId = uuidParam(req.params["id"]);
  const parsed = fundSchema.safeParse(req.body ?? {});
  if (!dealId || !parsed.success) {
    res.status(400).json({ error: "Invalid request." });
    return;
  }
  try {
    const deal = await findDeal(dealId);
    if (!deal) {
      res.status(404).json({ error: "Deal not found." });
      return;
    }
    if (deal.posted_by !== req.userId) {
      res.status(403).json({ error: "Only the brand that posted this deal can fund it." });
      return;
    }
    if (!deal.accepted_application_id) {
      res.status(409).json({ error: "Accept a creator's application before funding the deal." });
      return;
    }
    /* The session this attempt supersedes, when it frees a proven-dead
       one below — folded into the new session's idempotency key. */
    let supersededSessionId: string | null = null;
    if (deal.escrow_status === "funding") {
      /* Re-fund reconciliation (stack1400 item 5): 'funding' used to be
         a life sentence for an abandoned Checkout. Reconcile against
         the stored session before refusing — see the block comment at
         freeSponsorEscrowFundingForSession. */
      const staleSessionId = deal.stripe_session_id;
      if (!isStripeConfigured()) {
        /* Sandbox sessions carry no real money and never expire at a
           provider — an unconfirmed sandbox funding is abandoned by
           definition (confirm is what moves it to 'funded'), so a
           re-fund supersedes it with a fresh sandbox session. */
        const freed = await freeSponsorEscrowFundingForSession(dealId, staleSessionId);
        if (!freed) {
          const now = await findDeal(dealId);
          res.status(409).json({ error: `This deal is already ${now?.escrow_status ?? "funding"}.` });
          return;
        }
        supersededSessionId = staleSessionId;
      } else {
        if (!staleSessionId || staleSessionId.startsWith("sandbox_")) {
          /* No verifiable Stripe session is stored for this funding
             claim — freeing it on a guess could orphan a payable
             session. Fail closed, exactly as before. */
          res.status(409).json({ error: `This deal is already ${deal.escrow_status}.` });
          return;
        }
        let staleSession: Stripe.Checkout.Session;
        try {
          staleSession = await createGuardedStripeClient().checkout.sessions.retrieve(staleSessionId);
        } catch (err) {
          logger.warn({ err, dealId, staleSessionId }, "[sponsors] could not verify stale funding session — re-fund refused, nothing changed");
          res.status(503).json({ error: "Couldn't check the earlier checkout just now — no new payment was started. Try again in a moment." });
          return;
        }
        const verdict = classifyEscrowCheckoutSession(staleSession);
        if (verdict === "expired") {
          const freed = await freeSponsorEscrowFundingForSession(dealId, staleSessionId);
          if (!freed) {
            const now = await findDeal(dealId);
            res.status(409).json({ error: `This deal is already ${now?.escrow_status ?? "funding"}.` });
            return;
          }
          supersededSessionId = staleSessionId;
          /* fall through — the deal is 'unfunded' again */
        } else if (verdict === "open") {
          /* Still payable: hand back the SAME session. Minting a
             second one is how a brand pays twice. */
          if (staleSession.url) {
            res.json({ sandbox: false, checkoutUrl: staleSession.url, sessionId: staleSession.id, resumed: true });
            return;
          }
          if (staleSession.client_secret) {
            res.json({ sandbox: false, checkoutUrl: null, clientSecret: staleSession.client_secret, uiMode: "embedded", sessionId: staleSession.id, resumed: true });
            return;
          }
          res.status(409).json({ error: `This deal is already ${deal.escrow_status}.` });
          return;
        } else if (verdict === "paid") {
          /* The money already landed — settlement is webhook-owned;
             a second session would double-charge the brand. */
          res.status(409).json({ error: "This deal already paid — the escrow is settling." });
          return;
        } else {
          res.status(409).json({ error: `This deal is already ${deal.escrow_status}.` });
          return;
        }
      }
    } else if (deal.escrow_status !== "unfunded") {
      res.status(409).json({ error: `This deal is already ${deal.escrow_status}.` });
      return;
    }
    const amountCents = parsed.data.amountCents;
    if (deal.agreed_amount_cents && amountCents !== deal.agreed_amount_cents) {
      res.status(400).json({ error: `Funding amount must match the agreed payout ($${(deal.agreed_amount_cents / 100).toLocaleString()}).` });
      return;
    }

    await db.execute(sql`
      UPDATE sponsor_deals
      SET agreed_amount_cents = ${amountCents}, escrow_status = 'funding'
      WHERE id = ${dealId}
    `);

    if (!isStripeConfigured()) {
      /* Sandbox mode — no Stripe keys. The frontend "completes" this session
         via /api/sponsors/escrow/confirm to simulate the money movement. */
      const sessionId = `sandbox_${randomUUID()}`;
      await db.execute(sql`
        UPDATE sponsor_deals SET stripe_session_id = ${sessionId} WHERE id = ${dealId}
      `);
      logger.info({ dealId, amountCents }, "[sponsors] escrow funded in SANDBOX mode");
      res.json({
        sandbox: true,
        sessionId,
        amountCents,
        message: "Sandbox mode — no real money moved. Confirm to simulate funding.",
      });
      return;
    }

    const stripe = createGuardedStripeClient();
    const baseUrl = sponsorEscrowBaseUrl(req);
    const embeddedRequested =
      parsed.data.uiMode === "embedded" && isEmbeddedCheckoutEnabled();
    const successUrl = `${baseUrl}/sponsors/${dealId}?funded=1`;
    /* The amount and metadata are identical either way; the
       presentation makes it a different Stripe request, so the
       idempotency key fingerprints the exact parameters below. An
       embedded session takes a return_url (the same funded landing)
       instead of success/cancel URLs; funding still lands via the
       webhook. */
    const sessionParams: Stripe.Checkout.SessionCreateParams = {
      mode: "payment",
      payment_method_types: ["card"],
      line_items: [
        {
          price_data: {
            currency: "usd",
            unit_amount: amountCents,
            product_data: {
              name: `Sponsorship escrow — ${deal.brand_name}`,
              description: `Deal ${dealId.slice(0, 8)}… — funds held until the brand releases them`,
            },
          },
          quantity: 1,
        },
      ],
      metadata: {
        sponsor_deal_id: dealId,
        sponsor_escrow: "true",
        brand_user_id: req.userId!,
        amount_cents: String(amountCents),
      },
      ...(embeddedRequested
        ? { ui_mode: "embedded_page" as const, return_url: successUrl }
        : { success_url: successUrl, cancel_url: `${baseUrl}/sponsors/${dealId}?funded=0` }),
    };
    const idempotencyKey = buildSponsorEscrowCheckoutKey({
      brandUserId: req.userId!,
      dealId,
      acceptedApplicationId: deal.accepted_application_id,
      amountCents,
      requestParams: sessionParams,
      supersededSessionId,
    });
    const session = await stripe.checkout.sessions.create(sessionParams, { idempotencyKey });
    if (embeddedRequested && !session.client_secret) {
      /* An embedded session without a client secret cannot be
         mounted — throwing lands in the catch below, which resets
         the deal to unfunded exactly like a failed creation. */
      throw new Error("Checkout session did not return a client secret");
    }
    await db.execute(sql`
      UPDATE sponsor_deals SET stripe_session_id = ${session.id} WHERE id = ${dealId}
    `);
    if (embeddedRequested) {
      res.json({
        sandbox: false,
        checkoutUrl: null,
        clientSecret: session.client_secret,
        uiMode: "embedded",
        sessionId: session.id,
      });
      return;
    }
    res.json({ sandbox: false, checkoutUrl: session.url, sessionId: session.id });
  } catch (err) {
    logger.error({ err }, "[sponsors] failed to create escrow funding session");
    await db.execute(sql`
      UPDATE sponsor_deals SET escrow_status = 'unfunded' WHERE id = ${dealId} AND escrow_status = 'funding'
    `).catch(() => undefined);
    res.status(500).json({ error: "Could not start the funding flow — try again." });
  }
});

/* Mark an escrow funded — shared by the Stripe webhook (real money) and the
   sandbox confirm endpoint (test mode). Idempotent on session id. */
export async function markEscrowFunded(dealId: string, sessionId: string, paymentIntentId: string | null): Promise<{ ok: boolean; reason?: string }> {
  const deal = await findDeal(dealId);
  if (!deal) return { ok: false, reason: "deal-not-found" };
  if (deal.escrow_status === "funded" && deal.stripe_session_id === sessionId) {
    return { ok: true, reason: "already-funded" };
  }
  if (deal.escrow_status !== "funding" && deal.escrow_status !== "unfunded") {
    return { ok: false, reason: `bad-state:${deal.escrow_status}` };
  }
  /* The flip claims the from-states: concurrent webhook + poller +
     verify calls for the same funding land it exactly once, and only
     the lander tells the creator (fan-out truth, stack1100 Y3).
     The flip also stamps the funded split (15% of the agreed amount)
     so the deal page prints the fee / creator figures the moment the
     money lands — until now those columns were only written at
     release, so a funded deal showed "—" for both (Gate #5, Nov 2).
     Release still recomputes the split over what is actually held
     (post-refund) and overwrites these. */
  const fundedSplit = deal.agreed_amount_cents
    ? sponsorFeeSplit(deal.agreed_amount_cents)
    : null;
  const flipped = await db.execute(sql`
    UPDATE sponsor_deals
    SET escrow_status = 'funded', status = 'funded',
        stripe_session_id = ${sessionId},
        stripe_payment_intent_id = ${paymentIntentId},
        platform_fee_cents = COALESCE(${fundedSplit?.feeCents ?? null}, platform_fee_cents),
        creator_payout_cents = COALESCE(${fundedSplit?.netCents ?? null}, creator_payout_cents)
    WHERE id = ${dealId} AND escrow_status IN ('funding', 'unfunded')
    RETURNING id
  `);
  if (flipped.rows.length === 0) {
    const now = await findDeal(dealId);
    if (now?.escrow_status === "funded") return { ok: true, reason: "already-funded" };
    return { ok: false, reason: `bad-state:${now?.escrow_status ?? "gone"}` };
  }
  logger.info({ dealId, sessionId }, "[sponsors] escrow funded");
  if (deal.accepted_user_id) {
    await tellSponsorParty({
      userId: deal.accepted_user_id,
      dealId,
      kind: "sponsor_escrow_funded",
      title: "Escrow funded",
      body: deal.agreed_amount_cents
        ? `The brand funded the escrow (${pipelineFmtMoney(deal.agreed_amount_cents)}). You can start the work now.`
        : "The brand funded the escrow. You can start the work now.",
    });
  }
  return { ok: true };
}

export const escrowConfirmSchema = z.object({
  dealId: z.string().uuid(),
  sessionId: z.string().min(1).max(200),
});

/* POST /api/sponsors/escrow/confirm — SANDBOX ONLY. Simulates a successful
   Stripe payment for a sandbox funding session. Refuses to run when real
   Stripe keys are configured (the webhook owns that path then). */
router.post("/sponsors/escrow/confirm", requireAuth, publicApiLimiter, async (req, res) => {
  if (isStripeConfigured()) {
    res.status(400).json({ error: "Sandbox confirm is disabled — Stripe is configured; fund via Checkout." });
    return;
  }
  const parsed = escrowConfirmSchema.safeParse(req.body ?? {});
  if (!parsed.success) {
    invalidBody(res, parsed);
    return;
  }
  try {
    const deal = await findDeal(parsed.data.dealId);
    if (!deal) {
      res.status(404).json({ error: "Deal not found." });
      return;
    }
    if (deal.posted_by !== req.userId) {
      res.status(403).json({ error: "Only the brand can confirm funding." });
      return;
    }
    if (!deal.stripe_session_id || !deal.stripe_session_id.startsWith("sandbox_") || deal.stripe_session_id !== parsed.data.sessionId) {
      res.status(400).json({ error: "Unknown sandbox session." });
      return;
    }
    const result = await markEscrowFunded(deal.id, parsed.data.sessionId, null);
    if (!result.ok) {
      res.status(409).json({ error: `Could not confirm funding (${result.reason}).` });
      return;
    }
    res.json({ success: true, escrowStatus: "funded" });
  } catch (err) {
    logger.error({ err }, "[sponsors] sandbox escrow confirm failed");
    res.status(500).json({ error: "Could not confirm funding — try again." });
  }
});

/* POST /api/sponsors/deals/:id/start — accepted creator starts work.
   Deal: funded → in_progress. */
router.post("/sponsors/deals/:id/start", requireAuth, publicApiLimiter, async (req, res) => {
  const dealId = uuidParam(req.params["id"]);
  if (!dealId) {
    res.status(400).json({ error: "Invalid deal id." });
    return;
  }
  try {
    const deal = await findDeal(dealId);
    if (!deal) {
      res.status(404).json({ error: "Deal not found." });
      return;
    }
    if (deal.accepted_user_id !== req.userId) {
      res.status(403).json({ error: "Only the accepted creator can start this deal." });
      return;
    }
    if (deal.status !== "funded" || deal.escrow_status !== "funded") {
      res.status(409).json({ error: "The brand must fund the escrow before work starts." });
      return;
    }
    await db.execute(sql`UPDATE sponsor_deals SET status = 'in_progress' WHERE id = ${dealId}`);
    res.json({ success: true, status: "in_progress" });
  } catch (err) {
    logger.error({ err }, "[sponsors] failed to start deal");
    res.status(500).json({ error: "Could not start the deal — try again." });
  }
});

/* POST /api/sponsors/deals/:id/complete — accepted creator delivers.
   Deal: in_progress → completed. The brand then releases payment. */
router.post("/sponsors/deals/:id/complete", requireAuth, publicApiLimiter, async (req, res) => {
  const dealId = uuidParam(req.params["id"]);
  if (!dealId) {
    res.status(400).json({ error: "Invalid deal id." });
    return;
  }
  try {
    const deal = await findDeal(dealId);
    if (!deal) {
      res.status(404).json({ error: "Deal not found." });
      return;
    }
    if (deal.accepted_user_id !== req.userId) {
      res.status(403).json({ error: "Only the accepted creator can mark this deal complete." });
      return;
    }
    if (deal.status !== "in_progress") {
      res.status(409).json({ error: "Work must be started before it can be marked complete." });
      return;
    }
    const flipped = await db.execute(sql`
      UPDATE sponsor_deals SET status = 'completed'
      WHERE id = ${dealId} AND status = 'in_progress'
      RETURNING id
    `);
    if (flipped.rows.length === 0) {
      res.status(409).json({ error: "Work must be started before it can be marked complete." });
      return;
    }
    await tellSponsorParty({
      userId: deal.posted_by,
      dealId,
      kind: "sponsor_deal_completed",
      title: "Work marked complete",
      body: "Your creator marked the work complete. Review it and release payment when you're happy.",
    });
    res.json({ success: true, status: "completed" });
  } catch (err) {
    logger.error({ err }, "[sponsors] failed to complete deal");
    res.status(500).json({ error: "Could not mark the deal complete — try again." });
  }
});

/* POST /api/sponsors/deals/:id/release — brand releases the escrow to the
   creator. Bow Down Visuals keeps 15% (platform fee); the creator gets the
   rest. Writes the payout ledger row. Deal: completed → paid. */
router.post("/sponsors/deals/:id/release", requireAuth, publicApiLimiter, async (req, res) => {
  const dealId = uuidParam(req.params["id"]);
  if (!dealId) {
    res.status(400).json({ error: "Invalid deal id." });
    return;
  }
  try {
    const deal = await findDeal(dealId);
    if (!deal) {
      res.status(404).json({ error: "Deal not found." });
      return;
    }
    if (deal.posted_by !== req.userId) {
      res.status(403).json({ error: "Only the brand can release payment." });
      return;
    }
    if (deal.status !== "completed" || deal.escrow_status !== "funded") {
      res.status(409).json({ error: "The creator must deliver the work before payment releases." });
      return;
    }
    const gross = deal.agreed_amount_cents;
    if (!gross || gross <= 0 || !deal.accepted_user_id) {
      res.status(409).json({ error: "This deal has no agreed payout to release." });
      return;
    }
    /* ── Release only what is still held (money-hardening round 2) ──
       A partial refund against the funding charge leaves the escrow
       'funded' by design (the reversal engine keeps entitlements on
       partials), so the agreed figure is NOT what the platform still
       holds. Splitting the stale gross would promise the creator
       money already returned to the brand — released + refunded >
       charged. escrowHeldCents unions Stripe's live charge state
       with the reversal ledger (lost disputes live only there); a
       Stripe read failure fails closed — no release on a guess. */
    let held: Awaited<ReturnType<typeof escrowHeldCents>>;
    try {
      held = await escrowHeldCents({
        stripe: isStripeConfigured() ? createGuardedStripeClient() : null,
        paymentIntentId: deal.stripe_payment_intent_id,
        grossCents: gross,
      });
    } catch (err) {
      logger.error({ err, dealId }, "[sponsors] escrow release: held-amount verification failed — release refused");
      res.status(503).json({ error: "Couldn't verify the escrow balance just now — no money moved. Try again in a moment." });
      return;
    }
    if (held.heldCents <= 0) {
      res.status(409).json({ error: "The escrow payment was refunded in full — there is nothing left to release." });
      return;
    }
    const releaseGross = held.heldCents;
    const { feeCents, netCents } = sponsorFeeSplit(releaseGross);
    /* Fast-path idempotency check (pg-mem can't plan ON CONFLICT against
       the table-level UNIQUE(deal_id); the status guard below is the
       production race guard since release only runs from 'completed'). */
    const existingPayout = await db.execute(sql`
      SELECT id FROM sponsor_payouts WHERE deal_id = ${dealId} LIMIT 1
    `);
    let insertedPayoutId: string | null = null;
    if (existingPayout.rows.length === 0) {
      insertedPayoutId = randomUUID();
      await db.execute(sql`
        INSERT INTO sponsor_payouts (id, deal_id, creator_user_id, gross_cents, fee_cents, net_cents, status)
        VALUES (${insertedPayoutId}, ${dealId}, ${deal.accepted_user_id}, ${releaseGross}, ${feeCents}, ${netCents}, 'released')
      `);
    }
    /* The flip is a conditional claim, not a blind write: between
       the read above and this UPDATE, a full-refund reversal can
       un-fund the escrow (or a racing release can land). The old
       unconditional UPDATE overwrote either — a refunded deal came
       back 'released' with a payable payout row. Zero rows flipped
       means the state moved: void the just-written payout row (it
       was never settled against anything) and answer honestly. */
    const flipped = await db.execute(sql`
      UPDATE sponsor_deals
      SET status = 'paid', escrow_status = 'released',
          platform_fee_cents = ${feeCents}, creator_payout_cents = ${netCents},
          paid_at = NOW()
      WHERE id = ${dealId} AND status = 'completed' AND escrow_status = 'funded'
      RETURNING id
    `);
    if (flipped.rows.length === 0) {
      if (insertedPayoutId) {
        await db.execute(sql`DELETE FROM sponsor_payouts WHERE id = ${insertedPayoutId}`).catch(() => undefined);
      }
      res.status(409).json({ error: "This deal's escrow just changed — refresh and try again." });
      return;
    }
    logger.info(
      { dealId, gross, releaseGross, refundedCents: held.refundedCents, feeCents, netCents },
      "[sponsors] escrow released — platform fee collected",
    );
    /* The flip landed — the creator hears the money moved, naming the
       NET that actually released (never the stale agreed figure when
       part of the escrow was refunded first — L4 truth rule). */
    await tellSponsorParty({
      userId: deal.accepted_user_id,
      dealId,
      kind: "sponsor_payment_released",
      title: "Payment released",
      body: held.refundedCents > 0
        ? `You were paid ${pipelineFmtMoney(netCents)} for this sponsor deal. (${pipelineFmtMoney(held.refundedCents)} of the funded escrow was refunded to the brand before release, so the release split what was still held.)`
        : `You were paid ${pipelineFmtMoney(netCents)} for this sponsor deal.`,
    });
    res.json({
      success: true,
      status: "paid",
      grossCents: releaseGross,
      ...(held.refundedCents > 0 ? { refundedCents: held.refundedCents } : {}),
      platformFeeCents: feeCents,
      creatorPayoutCents: netCents,
    });
  } catch (err) {
    logger.error({ err }, "[sponsors] failed to release escrow");
    res.status(500).json({ error: "Could not release payment — try again." });
  }
});

/* ── Direct profile sponsorship (payfix sponsor-purchase lane) ──────────
   A signed-in user sponsors a SPECIFIC creator from that creator's
   /artist/:slug profile. There is NO platform-set sponsor price in the
   codebase (creator_profiles carries no sponsor price; media-kit rates
   are free-text display strings), so the price is the SPONSOR's own
   amount — the same way a brand sets the agreed amount on the existing
   rail — never a number this code invents.

   The purchase is a sponsor_deals row born already aimed at the creator:
   target_creator_user_id + accepted_user_id set, an accepted application
   row standing in for the creator's side, agreed_amount_cents locked.
   From there the EXISTING escrow lifecycle owns the money unchanged:
   fund (Stripe TEST, on-site PaymentIntent below — or the Checkout /
   sandbox paths on the deal page) → creator start → creator complete →
   sponsor release, where sponsorFeeSplit() applies
   SPONSOR_PLATFORM_FEE_BPS (default 1500 = 15% platform / 85% creator).
   The creator's consent step is Start: funded money only moves when the
   creator starts the work and delivers. */

const directSponsorSchema = z.object({
  amountCents: z.number().int().min(100).max(100000000),
  brandName: z.string().trim().min(1, "Tell the creator who is sponsoring them.").max(120),
  deliverables: z.string().trim().min(1, "Say what this sponsorship covers.").max(500),
  message: z.string().trim().max(2000).optional().default(""),
});

interface CreatorProfileLite {
  user_id: string;
  slug: string;
  display_name: string;
  vertical: string;
  is_public: boolean;
}

async function findPublicCreatorBySlug(slug: string): Promise<CreatorProfileLite | null> {
  const result = await db.execute(sql`
    SELECT user_id, slug, display_name, vertical, is_public
    FROM creator_profiles
    WHERE slug = ${slug.toLowerCase()}
    LIMIT 1
  `);
  const row = (result.rows[0] as unknown as CreatorProfileLite) ?? null;
  if (!row || !row.is_public) return null;
  return row;
}

function sponsorSplitDto(grossCents: number) {
  const { feeCents, netCents } = sponsorFeeSplit(grossCents);
  return {
    grossCents,
    feeCents,
    netCents,
    feeBps: SPONSOR_PLATFORM_FEE_BPS,
    feePct: SPONSOR_PLATFORM_FEE_BPS / 100,
    creatorPct: 100 - SPONSOR_PLATFORM_FEE_BPS / 100,
  };
}

/* GET /api/sponsors/creator/:slug — pre-pay quote surface for the profile
   Sponsor action: who you'd sponsor, the fee constant this rail actually
   applies, and the creator's existing public sponsors (recognition —
   only deals whose escrow actually funded are listed). */
router.get("/sponsors/creator/:slug", requireAuth, publicApiLimiter, async (req, res) => {
  const slug = typeof req.params["slug"] === "string" ? req.params["slug"] : "";
  if (!slug || slug.length > 120) {
    res.status(400).json({ error: "Invalid creator." });
    return;
  }
  try {
    const profile = await findPublicCreatorBySlug(slug);
    if (!profile) {
      res.status(404).json({ error: "That creator's page isn't public." });
      return;
    }
    const creatorUserId = String(profile.user_id);
    const sponsors = await db.execute(sql`
      SELECT brand_name, agreed_amount_cents, escrow_status, status, created_at
      FROM sponsor_deals
      WHERE target_creator_user_id = ${creatorUserId}
        AND escrow_status IN ('funded', 'released')
      ORDER BY created_at DESC
      LIMIT 20
    `);
    res.json({
      creator: { slug: profile.slug, displayName: profile.display_name, vertical: profile.vertical },
      isSelf: creatorUserId === req.userId,
      feeBps: SPONSOR_PLATFORM_FEE_BPS,
      feePct: SPONSOR_PLATFORM_FEE_BPS / 100,
      creatorPct: 100 - SPONSOR_PLATFORM_FEE_BPS / 100,
      sponsors: (sponsors.rows as { brand_name: string; agreed_amount_cents: number | null; escrow_status: string; status: string; created_at: string }[]).map((r) => ({
        brandName: r.brand_name,
        amountCents: r.agreed_amount_cents,
        escrowStatus: r.escrow_status,
        status: r.status,
        createdAt: r.created_at,
      })),
    });
  } catch (err) {
    logger.error({ err }, "[sponsors] failed to load creator sponsor quote");
    res.status(500).json({ error: "Could not load sponsorship for this creator — try again." });
  }
});

/* POST /api/sponsors/creator/:slug — create a direct sponsorship of THIS
   creator at the sponsor's own amount. Returns the deal plus the exact
   split the release step will apply, so the buyer sees price + split
   BEFORE paying. Paying is the separate fund step (escrow model). */
router.post("/sponsors/creator/:slug", requireAuth, publicApiLimiter, async (req, res) => {
  const slug = typeof req.params["slug"] === "string" ? req.params["slug"] : "";
  const parsed = directSponsorSchema.safeParse(req.body ?? {});
  if (!slug || slug.length > 120 || !parsed.success) {
    res.status(400).json({
      error: "Invalid sponsorship.",
      details: !parsed.success ? parsed.error.issues.map((i) => ({ field: i.path.join("."), message: i.message })) : undefined,
    });
    return;
  }
  try {
    const profile = await findPublicCreatorBySlug(slug);
    if (!profile) {
      res.status(404).json({ error: "That creator's page isn't public." });
      return;
    }
    const creatorUserId = String(profile.user_id);
    if (creatorUserId === req.userId) {
      res.status(400).json({ error: "You can't sponsor yourself." });
      return;
    }
    const { amountCents, brandName, deliverables, message } = parsed.data;
    const dealId = randomUUID();
    const applicationId = randomUUID();
    /* budget_min/budget_max are whole dollars on this table; the exact
       money lives in agreed_amount_cents. Floor/ceil keeps the agreed
       amount inside the stated range, same rule as application review. */
    const budgetMin = Math.floor(amountCents / 100);
    const budgetMax = Math.ceil(amountCents / 100);
    const deadline = new Date(Date.now() + 30 * 24 * 60 * 60 * 1000).toISOString();
    const description =
      message || `Direct sponsorship of ${profile.display_name} — bought from their Bow Down Visuals profile.`;
    await db.execute(sql`
      INSERT INTO sponsor_deals
        (id, brand_name, budget_min, budget_max, niche, deliverables, description, deadline, posted_by, status,
         agreed_amount_cents, escrow_status, accepted_application_id, accepted_user_id, target_creator_user_id)
      VALUES
        (${dealId}, ${brandName}, ${budgetMin}, ${budgetMax}, ${"Direct sponsorship"},
         ${deliverables}, ${description}, ${deadline}, ${req.userId!}, 'active',
         ${amountCents}, 'unfunded', ${applicationId}, ${creatorUserId}, ${creatorUserId})
    `);
    await db.execute(sql`
      INSERT INTO sponsor_applications (id, deal_id, user_id, pitch, portfolio_url, status, decided_at)
      VALUES (${applicationId}, ${dealId}, ${creatorUserId}, ${description}, ${null}, 'accepted', NOW())
    `);
    /* The deal exists and is aimed at this creator — they hear about
       it now, not when they happen to open the dashboard. */
    await tellSponsorParty({
      userId: creatorUserId,
      dealId,
      kind: "sponsor_direct",
      title: "New direct sponsorship",
      body: `${brandName} sponsored you directly for ${pipelineFmtMoney(amountCents)}. They fund the escrow next — start the work once it's funded.`,
    });
    const deal = await findDeal(dealId);
    res.json({
      deal: deal ? toFullDealDto(deal, 1, null) : null,
      targetCreatorUserId: creatorUserId,
      split: sponsorSplitDto(amountCents),
    });
  } catch (err) {
    logger.error({ err }, "[sponsors] failed to create direct sponsorship");
    res.status(500).json({ error: "Could not create that sponsorship — try again." });
  }
});

/**
 * Deterministic Stripe idempotency key for a sponsor escrow
 * PaymentIntent (the on-site funding path). Same intent discipline as
 * buildSponsorEscrowCheckoutKey: one funding act, one intent.
 */
export function buildSponsorEscrowPaymentIntentKey(args: {
  brandUserId: string;
  dealId: string;
  acceptedApplicationId: string;
  amountCents: number;
  /** The exact PaymentIntent parameters this key guards, folded in
   *  as a fingerprint (same discipline as the checkout key above). */
  requestParams?: unknown;
}): string {
  return buildCheckoutSessionIdempotencyKey({
    memberId: args.brandUserId,
    rail: "sponsor-escrow-pi",
    purchaseIntent: {
      dealId: args.dealId,
      acceptedApplicationId: args.acceptedApplicationId,
      amountCents: args.amountCents,
    },
    requestFingerprint:
      args.requestParams === undefined ? undefined : fingerprintStripeRequestParams(args.requestParams),
  });
}

/* POST /api/sponsors/deals/:id/fund-intent — ON-SITE funding (Stripe TEST
   PaymentIntent, the Express Pay pattern: the card is confirmed in the
   page with Stripe.js and POST /api/sponsors/escrow/verify settles the
   escrow — the buyer never leaves bowdownvisuals.com). Without Stripe
   keys: { sandbox: true } and the existing sandbox fund/confirm pair
   simulates the same movement. Replay-safe: a deal already in 'funding'
   returns its existing intent's client secret instead of minting a
   second payable intent. */
router.post("/sponsors/deals/:id/fund-intent", requireAuth, publicApiLimiter, async (req, res) => {
  const dealId = uuidParam(req.params["id"]);
  if (!dealId) {
    res.status(400).json({ error: "Invalid deal id." });
    return;
  }
  try {
    const deal = await findDeal(dealId);
    if (!deal) {
      res.status(404).json({ error: "Deal not found." });
      return;
    }
    if (deal.posted_by !== req.userId) {
      res.status(403).json({ error: "Only the brand that posted this deal can fund it." });
      return;
    }
    if (!deal.accepted_application_id || !deal.accepted_user_id) {
      res.status(409).json({ error: "Accept a creator's application before funding the deal." });
      return;
    }
    if (deal.escrow_status === "funded" || deal.escrow_status === "released") {
      res.status(409).json({ error: `This deal is already ${deal.escrow_status}.` });
      return;
    }
    const amountCents = deal.agreed_amount_cents;
    if (!amountCents || amountCents <= 0) {
      res.status(409).json({ error: "This deal has no agreed payout to fund." });
      return;
    }
    if (!isStripeConfigured()) {
      res.json({
        sandbox: true,
        amountCents,
        split: sponsorSplitDto(amountCents),
        message: "Sandbox mode — no real money moved. Fund + confirm to simulate funding.",
      });
      return;
    }

    const stripe = createGuardedStripeClient();

    /* Replay / resume: an intent already minted for this funding act is
       returned as-is while it is still confirmable. */
    if (deal.escrow_status === "funding" && deal.stripe_payment_intent_id) {
      const existing = await stripe.paymentIntents.retrieve(deal.stripe_payment_intent_id);
      if (existing.status === "succeeded") {
        res.status(409).json({ error: "This funding already paid — verify it to settle the escrow." });
        return;
      }
      if (existing.status !== "canceled") {
        res.json({
          sandbox: false,
          clientSecret: existing.client_secret,
          paymentIntentId: existing.id,
          amountCents,
          split: sponsorSplitDto(amountCents),
          resumed: true,
        });
        return;
      }
      /* canceled → fall through and mint a fresh intent for the same act */
    }

    await db.execute(sql`
      UPDATE sponsor_deals SET escrow_status = 'funding' WHERE id = ${dealId}
    `);
    const piParams: Stripe.PaymentIntentCreateParams = {
      amount: amountCents,
      currency: "usd",
      automatic_payment_methods: { enabled: true, allow_redirects: "never" },
      description: `Sponsorship escrow — ${deal.brand_name}`,
      metadata: {
        sponsor_deal_id: dealId,
        sponsor_escrow: "true",
        source: "sponsor_escrow",
        brand_user_id: req.userId!,
        amount_cents: String(amountCents),
      },
    };
    const idempotencyKey = buildSponsorEscrowPaymentIntentKey({
      brandUserId: req.userId!,
      dealId,
      acceptedApplicationId: deal.accepted_application_id,
      amountCents,
      requestParams: piParams,
    });
    const pi = await stripe.paymentIntents.create(piParams, { idempotencyKey });
    await db.execute(sql`
      UPDATE sponsor_deals SET stripe_payment_intent_id = ${pi.id} WHERE id = ${dealId}
    `);
    res.json({
      sandbox: false,
      clientSecret: pi.client_secret,
      paymentIntentId: pi.id,
      amountCents,
      split: sponsorSplitDto(amountCents),
    });
  } catch (err) {
    logger.error({ err }, "[sponsors] failed to create escrow payment intent");
    await db.execute(sql`
      UPDATE sponsor_deals SET escrow_status = 'unfunded'
      WHERE id = ${dealId} AND escrow_status = 'funding' AND stripe_payment_intent_id IS NULL
    `).catch(() => undefined);
    res.status(500).json({ error: "Could not start the funding flow — try again." });
  }
});

const escrowVerifySchema = z.object({
  dealId: z.string().uuid(),
  paymentIntentId: z.string().min(1).max(200),
});

/* POST /api/sponsors/escrow/verify — settle an on-site PaymentIntent
   funding. Mirrors /payments/express/verify: the intent is retrieved
   from Stripe server-side, its metadata + amount must match the deal,
   and markEscrowFunded settles exactly once (the
   payment_intent.succeeded webhook branch settles the same way if the
   tab closed first — both key on the PaymentIntent id). */
router.post("/sponsors/escrow/verify", requireAuth, publicApiLimiter, async (req, res) => {
  const parsed = escrowVerifySchema.safeParse(req.body ?? {});
  if (!parsed.success) {
    invalidBody(res, parsed);
    return;
  }
  if (!isStripeConfigured()) {
    res.status(400).json({ error: "Sandbox mode — confirm the sandbox funding instead." });
    return;
  }
  const { dealId, paymentIntentId } = parsed.data;
  try {
    const deal = await findDeal(dealId);
    if (!deal) {
      res.status(404).json({ error: "Deal not found." });
      return;
    }
    if (deal.posted_by !== req.userId) {
      res.status(403).json({ error: "Only the brand can verify this funding." });
      return;
    }
    const stripe = createGuardedStripeClient();
    const pi = await stripe.paymentIntents.retrieve(paymentIntentId);
    if (pi.metadata?.["sponsor_deal_id"] !== dealId) {
      res.status(400).json({ error: "That payment isn't for this sponsorship." });
      return;
    }
    if (pi.status !== "succeeded") {
      res.status(400).json({ error: "Payment has not been completed." });
      return;
    }
    if (deal.agreed_amount_cents && pi.amount !== deal.agreed_amount_cents) {
      res.status(400).json({ error: "Payment amount doesn't match the agreed sponsorship." });
      return;
    }
    if (deal.escrow_status === "funded" && deal.stripe_payment_intent_id === pi.id) {
      res.json({ success: true, escrowStatus: "funded", duplicate: true });
      return;
    }
    const result = await markEscrowFunded(dealId, pi.id, pi.id);
    if (!result.ok) {
      if (deal.escrow_status === "funded") {
        res.json({ success: true, escrowStatus: "funded", duplicate: true });
        return;
      }
      res.status(409).json({ error: `Could not settle funding (${result.reason}).` });
      return;
    }
    res.json({ success: true, escrowStatus: "funded", duplicate: result.reason === "already-funded" });
  } catch (err) {
    logger.error({ err }, "[sponsors] escrow verify failed");
    res.status(500).json({ error: "Could not verify funding — try again." });
  }
});

/* GET /api/sponsors/dashboard — my deals, my applications, my earnings.
   Free (pure UI read). */
router.get("/sponsors/dashboard", requireAuth, publicApiLimiter, async (req, res) => {
  try {
    const posted = await db.execute(sql`
      SELECT ${sql.raw(FULL_DEAL_COLS)}
      FROM sponsor_deals
      WHERE posted_by = ${req.userId!}
      ORDER BY created_at DESC
      LIMIT 100
    `);
    const applied = await db.execute(sql`
      SELECT a.id, a.deal_id, a.status AS application_status, a.pitch, a.created_at,
             d.brand_name, d.budget_min, d.budget_max, d.niche, d.status AS deal_status,
             d.agreed_amount_cents, d.escrow_status
      FROM sponsor_applications a
      JOIN sponsor_deals d ON d.id = a.deal_id
      WHERE a.user_id = ${req.userId!}
      ORDER BY a.created_at DESC
      LIMIT 100
    `);
    const payouts = await db.execute(sql`
      SELECT p.id, p.deal_id, p.gross_cents, p.fee_cents, p.net_cents, p.status, p.created_at,
             d.brand_name
      FROM sponsor_payouts p
      JOIN sponsor_deals d ON d.id = p.deal_id
      WHERE p.creator_user_id = ${req.userId!}
      ORDER BY p.created_at DESC
      LIMIT 100
    `);
    const postedRows = posted.rows as unknown as FullDealRow[];
    const postedDeals = await Promise.all(
      postedRows.map(async (d) => toFullDealDto(d, await countApplications(d.id), null)),
    );
    const totalEarnedCents = (payouts.rows as { net_cents: number }[]).reduce(
      (sum, p) => sum + Number(p.net_cents ?? 0), 0,
    );
    res.json({
      postedDeals,
      applications: applied.rows,
      payouts: payouts.rows,
      totalEarnedCents,
    });
  } catch (err) {
    logger.error({ err }, "[sponsors] failed to load dashboard");
    res.status(500).json({ error: "Could not load your dashboard — try again." });
  }
});

/* ─── Sponsor Deal Pipeline (consolidated onto this rail, stack800) ──────
   The creator's personal deal pipeline CRM — formerly the duplicate
   /api/wave8/sponsors/* surface (routes/wave8-sponsors.ts, retired). Same
   table (wave8_sponsor_deals), same behaviour, same prices; it now lives
   on the one sponsors rail under /api/sponsors/pipeline/*. It is NOT the
   marketplace above: no applications, no escrow, no counterparty — the
   creator tracks their OWN deals through pitched → negotiating → closed
   → paid, and mark-paid posts the value to their money tracker.

   Deal CRUD is free (pure DB). The AI follow-up draft costs 50 Visual
   Bucs: getOpenAI() pre-check (503 ai_unavailable) BEFORE charging, charge
   upfront, refund on any failure — the creator never pays for a failed
   draft. last_followup_at is updated only after the draft succeeds.

   GET    /api/sponsors/pipeline/deals            — list this user's deals
   POST   /api/sponsors/pipeline/deals            — create a deal (stage: "pitched")
   PATCH  /api/sponsors/pipeline/deals/:id        — update fields / move stage
   POST   /api/sponsors/pipeline/deals/:id/mark-paid — mark paid + ledger post
   POST   /api/sponsors/pipeline/followup         — 50 VB: AI follow-up draft */

const SPONSOR_FOLLOWUP_CREDIT_COST = 50;
const PIPELINE_STAGES = ["pitched", "negotiating", "closed", "paid"] as const;

const pipelineDealSchema = z.object({
  sponsorName: z.string().trim().min(1, "Give the sponsor a name.").max(120),
  dealValueCents: z.number().int().min(0).max(100_000_000_00).optional().default(0),
  contact: z.string().trim().max(160).optional().default(""),
  notes: z.string().trim().max(1000).optional().default(""),
});

const pipelineDealPatchSchema = z
  .object({
    sponsorName: z.string().trim().min(1).max(120).optional(),
    stage: z.enum(PIPELINE_STAGES).optional(),
    dealValueCents: z.number().int().min(0).max(100_000_000_00).optional(),
    contact: z.string().trim().max(160).optional(),
    notes: z.string().trim().max(1000).optional(),
  })
  .refine((d) => Object.values(d).some((v) => v !== undefined), { message: "Nothing to update." });

const pipelineFollowupSchema = z.object({
  dealId: z.string().trim().min(1, "dealId is required."),
});

type PipelineDealRow = typeof wave8SponsorDealsTable.$inferSelect;

function toPipelineDealDto(row: PipelineDealRow) {
  return {
    id: row.id,
    sponsorName: row.sponsor_name,
    stage: row.stage,
    dealValueCents: row.deal_value_cents,
    contact: row.contact,
    notes: row.notes,
    lastFollowupAt: row.last_followup_at,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

function pipelineOpenAiUnavailable(res: Response): boolean {
  /* getOpenAI() throws naming OPENAI_API_KEY when the key is missing. */
  try {
    getOpenAI();
    return false;
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    res.status(503).json({
      error: "ai_unavailable",
      message: msg.includes("OPENAI_API_KEY")
        ? "OPENAI_API_KEY is not configured — the follow-up drafter is unavailable."
        : "The follow-up drafter is unavailable right now.",
    });
    return true;
  }
}

function pipelineDaysSince(iso: string | Date | null): number | null {
  if (!iso) return null;
  const then = new Date(iso).getTime();
  if (!Number.isFinite(then)) return null;
  return Math.max(0, Math.floor((Date.now() - then) / 86_400_000));
}

function pipelineFmtMoney(cents: number): string {
  return `$${(cents / 100).toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
}

/* GET /api/sponsors/pipeline/deals — list deals, newest first */
router.get("/sponsors/pipeline/deals", requireAuth, async (req: Request, res: Response) => {
  try {
    const rows = await db
      .select()
      .from(wave8SponsorDealsTable)
      .where(eq(wave8SponsorDealsTable.user_id, req.userId!))
      .orderBy(desc(wave8SponsorDealsTable.created_at));
    res.json({ deals: rows.map(toPipelineDealDto) });
  } catch (err) {
    logger.error({ err }, "[sponsors-pipeline] list failed");
    res.status(500).json({ error: "Could not load your sponsor deals." });
  }
});

/* POST /api/sponsors/pipeline/deals — create a deal (free, starts pitched) */
router.post("/sponsors/pipeline/deals", requireAuth, publicApiLimiter, async (req: Request, res: Response) => {
  const parsed = pipelineDealSchema.safeParse(req.body ?? {});
  if (!parsed.success) {
    res.status(400).json({
      error: "Invalid sponsor deal.",
      details: parsed.error.issues.map((i) => ({ field: i.path.join("."), message: i.message })),
    });
    return;
  }
  try {
    const [row] = await db
      .insert(wave8SponsorDealsTable)
      .values({
        user_id: req.userId!,
        sponsor_name: parsed.data.sponsorName,
        stage: "pitched",
        deal_value_cents: parsed.data.dealValueCents ?? 0,
        contact: parsed.data.contact ?? "",
        notes: parsed.data.notes ?? "",
      })
      .returning();
    res.status(201).json({ deal: toPipelineDealDto(row) });
  } catch (err) {
    logger.error({ err }, "[sponsors-pipeline] create failed");
    res.status(500).json({ error: "Could not save the sponsor deal." });
  }
});

/* PATCH /api/sponsors/pipeline/deals/:id — update fields or move stage (free) */
router.patch("/sponsors/pipeline/deals/:id", requireAuth, publicApiLimiter, async (req: Request, res: Response) => {
  const id = Array.isArray(req.params.id) ? req.params.id[0] : req.params.id;
  if (!id) {
    res.status(400).json({ error: "Deal id is required." });
    return;
  }
  const parsed = pipelineDealPatchSchema.safeParse(req.body ?? {});
  if (!parsed.success) {
    res.status(400).json({
      error: "Invalid sponsor deal update.",
      details: parsed.error.issues.map((i) => ({ field: i.path.join("."), message: i.message })),
    });
    return;
  }
  try {
    const [row] = await db
      .update(wave8SponsorDealsTable)
      .set({
        ...(parsed.data.sponsorName !== undefined ? { sponsor_name: parsed.data.sponsorName } : {}),
        ...(parsed.data.stage !== undefined ? { stage: parsed.data.stage } : {}),
        ...(parsed.data.dealValueCents !== undefined ? { deal_value_cents: parsed.data.dealValueCents } : {}),
        ...(parsed.data.contact !== undefined ? { contact: parsed.data.contact } : {}),
        ...(parsed.data.notes !== undefined ? { notes: parsed.data.notes } : {}),
        updated_at: new Date(),
      })
      .where(and(eq(wave8SponsorDealsTable.id, id), eq(wave8SponsorDealsTable.user_id, req.userId!)))
      .returning();
    if (!row) {
      res.status(404).json({ error: "Sponsor deal not found." });
      return;
    }
    res.json({ deal: toPipelineDealDto(row) });
  } catch (err) {
    logger.error({ err }, "[sponsors-pipeline] update failed");
    res.status(500).json({ error: "Could not update the sponsor deal." });
  }
});

/* POST /api/sponsors/pipeline/deals/:id/mark-paid — TRANSACTIONAL.
   Marks the deal paid AND posts the deal value to the income ledger in a
   single DB transaction. If the ledger insert fails, the deal keeps its
   prior stage — the client can retry safely. Free (pure DB). */
router.post("/sponsors/pipeline/deals/:id/mark-paid", requireAuth, publicApiLimiter, async (req: Request, res: Response) => {
  const id = Array.isArray(req.params.id) ? req.params.id[0] : req.params.id;
  if (!id) {
    res.status(400).json({ error: "Deal id is required." });
    return;
  }
  try {
    const result = await db.transaction(async (tx) => {
      const [deal] = await tx
        .select()
        .from(wave8SponsorDealsTable)
        .where(and(eq(wave8SponsorDealsTable.id, id), eq(wave8SponsorDealsTable.user_id, req.userId!)))
        .limit(1);
      if (!deal) return null;
      const [updated] = await tx
        .update(wave8SponsorDealsTable)
        .set({ stage: "paid", updated_at: new Date() })
        .where(and(eq(wave8SponsorDealsTable.id, id), eq(wave8SponsorDealsTable.user_id, req.userId!)))
        .returning();
      let entry: unknown = null;
      if (updated.deal_value_cents > 0) {
        const [row] = await tx
          .insert(moneyEntriesTable)
          .values({
            user_id: req.userId!,
            entry_type: "income",
            category: "Sponsorship",
            amount_cents: updated.deal_value_cents,
            note: updated.sponsor_name.slice(0, 280),
            entry_date: new Date().toISOString().slice(0, 10),
          })
          .returning();
        entry = row;
      }
      return { deal: toPipelineDealDto(updated), entry, posted: !!entry };
    });
    if (!result) {
      res.status(404).json({ error: "Sponsor deal not found." });
      return;
    }
    res.json(result);
  } catch (err) {
    /* Transaction rolled back: the deal keeps its prior stage. Retryable. */
    logger.error({ err }, "[sponsors-pipeline] mark-paid failed, rolled back");
    res.status(500).json({ error: "Could not mark the deal paid — nothing was changed. Please try again." });
  }
});

/* POST /api/sponsors/pipeline/followup — 50 Visual Bucs: AI drafts a
   follow-up email grounded in the deal's real state (stage, value, notes,
   days since the last follow-up). last_followup_at is stamped only on
   success. Charge discipline unchanged from the retired wave8 rail:
   CreditsDisabledError from chargeCredits escapes to the app handler
   exactly as before — the lockdown behaviour is identical. */
router.post("/sponsors/pipeline/followup", requireAuth, publicApiLimiter, async (req: Request, res: Response) => {
  const parsed = pipelineFollowupSchema.safeParse(req.body ?? {});
  if (!parsed.success) {
    res.status(400).json({
      error: "Invalid follow-up request.",
      details: parsed.error.issues.map((i) => ({ field: i.path.join("."), message: i.message })),
    });
    return;
  }
  if (pipelineOpenAiUnavailable(res)) return;

  /* CA-5: durable replay pre-check BEFORE funding — the stored body also
     carries the follow-up timestamp, so a replay leaves
     last_followup_at exactly as the first draft set it (no re-draft AND
     no re-stamp). The intent is the request alone; the draft itself is a
     function of the deal row it names. */
  const followupKey = buildChargeIdempotencyKey("sponsors-followup", req.userId!, null, {
    ...parsed.data,
  });
  const followupStored = await findStoredGenerationResult("sponsors-followup", followupKey, req.userId!);
  if (followupStored && typeof followupStored["subject"] === "string") {
    res.json({ ...followupStored, replayed: true, replayNote: REPLAY_NOTE_FOLLOWUP });
    return;
  }

  const balance = req.userCredits ?? 0;
  if (balance < SPONSOR_FOLLOWUP_CREDIT_COST) {
    res.status(402).json({
      error: "out_of_credits",
      message: "You're out of Visual Bucs — top up to draft a sponsor follow-up.",
    });
    return;
  }
  let creditsRemaining = balance;
  try {
    creditsRemaining = await chargeCredits(req.userId!, SPONSOR_FOLLOWUP_CREDIT_COST, {
      action: "Sponsor Follow-up Draft",
    }, { idempotencyKey: followupKey });
  } catch (err) {
    if (err instanceof OutOfCreditsError) {
      res.status(402).json({
        error: "out_of_credits",
        message: "You're out of Visual Bucs — top up to draft a sponsor follow-up.",
      });
      return;
    }
    throw err;
  }

  try {
    const rows = await db
      .select()
      .from(wave8SponsorDealsTable)
      .where(and(eq(wave8SponsorDealsTable.id, parsed.data.dealId), eq(wave8SponsorDealsTable.user_id, req.userId!)))
      .limit(1);
    const deal = rows[0];
    if (!deal) {
      throw Object.assign(new Error("Sponsor deal not found."), { status: 404 });
    }

    const since = pipelineDaysSince(deal.last_followup_at);
    const recencyLine =
      since === null
        ? "No follow-up has been sent for this deal yet."
        : since === 0
          ? "A follow-up was already sent today."
          : `The last follow-up was ${since} day${since === 1 ? "" : "s"} ago.`;

    const completion = await getOpenAI().chat.completions.create({
      model: getTextModel(),
      response_format: { type: "json_object" },
      messages: [
        {
          role: "system",
          content:
            "You are a sponsorship deal closer for content creators. Draft ONE follow-up email " +
            "for a sponsor deal. Ground everything in the real deal details — never invent " +
            "numbers, deliverables, or past conversations. Keep it short, warm, and professional: " +
            "one clear nudge tied to the deal's current stage, no pressure, no fake urgency, no " +
            "made-up deadlines. Match the tone to the stage: pitched = re-open the conversation, " +
            "negotiating = move the terms forward, closed = lock in next steps, paid = thank " +
            "them and tee up the next campaign. Respond ONLY with JSON: " +
            '{ "subject": "<email subject line>", "body": "<the email body, plain text>" }.',
        },
        {
          role: "user",
          content: JSON.stringify({
            sponsorName: deal.sponsor_name,
            stage: deal.stage,
            dealValue: deal.deal_value_cents > 0 ? pipelineFmtMoney(deal.deal_value_cents) : "not set",
            contact: deal.contact || "not set",
            notes: deal.notes || "none",
            recency: recencyLine,
          }),
        },
      ],
    });

    const text = completion.choices[0]?.message?.content ?? "";
    let draft: { subject?: unknown; body?: unknown } = {};
    try {
      draft = JSON.parse(text);
    } catch {
      const stripped = text.replace(/```json?\s*/gi, "").replace(/```/g, "").trim();
      try {
        draft = JSON.parse(stripped);
      } catch {
        draft = {};
      }
    }
    const subject = typeof draft.subject === "string" && draft.subject.trim()
      ? draft.subject.trim().slice(0, 160)
      : `Following up with ${deal.sponsor_name}`;
    const body = typeof draft.body === "string" && draft.body.trim()
      ? draft.body.trim()
      : text.trim() || "Couldn't draft a follow-up — try again.";

    const [updated] = await db
      .update(wave8SponsorDealsTable)
      .set({ last_followup_at: new Date(), updated_at: new Date() })
      .where(and(eq(wave8SponsorDealsTable.id, deal.id), eq(wave8SponsorDealsTable.user_id, req.userId!)))
      .returning();

    const followupBody = {
      subject,
      body,
      lastFollowupAt: updated?.last_followup_at ?? new Date().toISOString(),
      creditsUsed: SPONSOR_FOLLOWUP_CREDIT_COST,
      creditsRemaining,
    };
    /* Persist BEFORE answering (fail-open inside the helper). */
    await storeGenerationResult("sponsors-followup", followupKey, req.userId!, { ...followupBody });
    res.json(followupBody);
  } catch (err) {
    /* The charge was taken before the model call — give it back so a
       provider failure never costs the creator. CA-5: a LANDED refund
       also VOIDS the charge's idempotency key. */
    let followupRefunded = true;
    try {
      await refundCredits(req.userId!, SPONSOR_FOLLOWUP_CREDIT_COST, {
        action: "Sponsor Follow-up Draft — Refund (draft failed)",
      });
    } catch (refundErr) {
      followupRefunded = false;
      logger.error(
        { err: refundErr, userId: req.userId },
        "[sponsors-pipeline] refund failed after follow-up draft failure",
      );
    }
    if (followupRefunded) {
      await voidChargeIdempotencyKey(followupKey).catch(() => false);
    }
    const status = (err as { status?: number }).status;
    if (status === 404) {
      res.status(404).json({ error: "Sponsor deal not found." });
      return;
    }
    if (err instanceof OpenAI.APIError && (err.status === 429 || err.code === "insufficient_quota")) {
      logger.warn({ err }, "[sponsors-pipeline] OpenAI rate limit / quota");
      res.status(503).json({ error: "The studio is catching its breath — try again in a moment." });
      return;
    }
    logger.error({ err }, "[sponsors-pipeline] follow-up draft failed");
    res.status(502).json({ error: "Could not draft the follow-up — try again." });
  }
});

export default router;
