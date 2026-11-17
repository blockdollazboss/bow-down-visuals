import { Router } from "express";
import { z } from "zod";
import { eq, and, count, desc, isNull } from "drizzle-orm";
import { publicApiLimiter } from "../../lib/rate-limit";
import { logger } from "../../lib/logger";
import { requireAuth } from "../../middlewares/require-auth";
import {
  db,
  emailListsTable,
  smsSubscribersTable,
  smsConsentEventsTable,
  smsCampaignsTable,
  EMAIL_FREE_SUBSCRIBER_LIMIT,
} from "@workspace/db";
import { isAdminUserId } from "../../lib/admin";
import {
  classifyInboundSms,
  getSmsProvider,
  isSmsAudienceMember,
  normalizePhone,
  smsConfigStatus,
  smsConsentTextFor,
} from "../../lib/sms";

const router = Router();

/* ─── SMS fan channel (Final Stack item 11, migration 0350) ─────────────
   The text-message channel beside the email channel, on the SAME fan
   lists: phone capture with a recorded opt-in, STOP/opt-out handling,
   an audience read, and a draft/send desk for text campaigns.

   ACTIVATION LINE (hard): live texting is not on. The provider sits
   behind env config (lib/sms.ts); with no live config the status door
   reports not_configured, and the send door refuses with 503 and
   stamps NOTHING — no fake sends, no fake success. Capture, consent,
   and opt-out are NOT gated: a fan's consent record and a fan's STOP
   are honored in every state.

   Pricing: nothing here charges credits — capture and drafts are
   interface + data (free, like lists), and sends are disabled at the
   line, so the credit delta is ZERO. No price was invented. */

async function ownList(req: { userId?: string }, id: string) {
  const [list] = await db
    .select()
    .from(emailListsTable)
    .where(and(eq(emailListsTable.id, id), eq(emailListsTable.userId, req.userId!)))
    .limit(1);
  return list ?? null;
}

async function recordConsentEvent(args: {
  subscriberId: string;
  listId: string;
  phone: string;
  kind: "opt_in" | "re_opt_in" | "opt_out";
  source: string;
  consentText?: string | null;
}) {
  await db.insert(smsConsentEventsTable).values({
    subscriberId: args.subscriberId,
    listId: args.listId,
    phone: args.phone,
    kind: args.kind,
    source: args.source,
    consentText: args.consentText ?? null,
  });
}

/* Shared capture core for the public door and the creator's manual
   add: normalize, enforce the free-tier cap on ACTIVE phone
   subscribers, then insert or re-activate. Re-joining after an
   opt-out is a re_opt_in with a FRESH consent record — the old
   opt-out stays in the event log, never erased. */
async function captureSmsSubscriber(args: {
  list: { id: string; name: string; userId: string };
  phoneRaw: string;
  name: string;
  source: string;
}): Promise<
  | { ok: true; subscriber: typeof smsSubscribersTable.$inferSelect; rejoined: boolean; already: boolean }
  | { ok: false; status: number; error: string; code: string }
> {
  const phone = normalizePhone(args.phoneRaw);
  if (!phone) {
    return { ok: false, status: 400, error: "Enter a valid phone number.", code: "invalid_phone" };
  }
  const [existing] = await db
    .select()
    .from(smsSubscribersTable)
    .where(and(eq(smsSubscribersTable.listId, args.list.id), eq(smsSubscribersTable.phone, phone)))
    .limit(1);
  const consentText = smsConsentTextFor(args.list.name);
  if (existing) {
    if (!existing.optedOutAt) {
      return { ok: true, subscriber: existing, rejoined: false, already: true };
    }
    const [updated] = await db
      .update(smsSubscribersTable)
      .set({
        optedOutAt: null,
        optOutSource: null,
        name: args.name || existing.name,
        source: args.source,
        consentAt: new Date(),
        consentSource: args.source,
        consentText,
      })
      .where(eq(smsSubscribersTable.id, existing.id))
      .returning();
    await recordConsentEvent({
      subscriberId: existing.id, listId: args.list.id, phone,
      kind: "re_opt_in", source: args.source, consentText,
    });
    return { ok: true, subscriber: updated ?? existing, rejoined: true, already: false };
  }
  const [{ value: activeCount }] = await db
    .select({ value: count() })
    .from(smsSubscribersTable)
    .where(and(eq(smsSubscribersTable.listId, args.list.id), isNull(smsSubscribersTable.optedOutAt)));
  if (activeCount >= EMAIL_FREE_SUBSCRIBER_LIMIT && !(await isAdminUserId(args.list.userId))) {
    return {
      ok: false, status: 403, code: "list_full",
      error: `This list has reached the ${EMAIL_FREE_SUBSCRIBER_LIMIT}-subscriber free tier.`,
    };
  }
  const [subscriber] = await db
    .insert(smsSubscribersTable)
    .values({
      listId: args.list.id,
      phone,
      name: args.name || null,
      source: args.source,
      consentAt: new Date(),
      consentSource: args.source,
      consentText,
    })
    .returning();
  await recordConsentEvent({
    subscriberId: subscriber.id, listId: args.list.id, phone,
    kind: "opt_in", source: args.source, consentText,
  });
  return { ok: true, subscriber, rejoined: false, already: false };
}

/* ── Channel status (auth — the desk's honest on/off read) ─────────────── */

router.get("/email-list/sms/status", requireAuth, publicApiLimiter, async (_req, res) => {
  const status = smsConfigStatus();
  /* State only — env names/values never leave the server. */
  res.json({ configured: status.configured, state: status.state });
});

/* ── Public: phone capture (no auth — join pages + embed forms) ──────────
   Consent is a hard input: without an explicit opt-in there is no
   capture, whatever else the request carries. */

const subscribeSmsSchema = z.object({
  handle: z.string().min(1),
  phone: z.string().min(1),
  name: z.string().max(120).optional().default(""),
  source: z.enum(["embed", "landing", "import"]).default("landing"),
  consent: z.literal(true),
});

router.post("/email-list/subscribe-sms", publicApiLimiter, async (req, res) => {
  const parsed = subscribeSmsSchema.safeParse(req.body ?? {});
  if (!parsed.success) {
    res.status(400).json({
      error: "Invalid signup request — a phone number and explicit opt-in consent are required.",
      code: "consent_required",
    });
    return;
  }
  const [list] = await db
    .select()
    .from(emailListsTable)
    .where(eq(emailListsTable.handle, parsed.data.handle.toLowerCase()))
    .limit(1);
  if (!list) {
    res.status(404).json({ error: "List not found.", code: "list_not_found" });
    return;
  }
  const result = await captureSmsSubscriber({
    list, phoneRaw: parsed.data.phone, name: parsed.data.name.trim(), source: parsed.data.source,
  });
  if (!result.ok) {
    res.status(result.status).json({ error: result.error, code: result.code });
    return;
  }
  res.json({ ok: true, alreadySubscribed: result.already, rejoined: result.rejoined, listName: list.name });
});

/* ── Public: inbound text door (STOP / START / HELP) ─────────────────────
   The door a configured provider's inbound webhook posts to at
   activation. The keyword logic is live NOW so the handling is built
   and tested before a single real text can arrive: STOP opts the
   number out on every list it is on (scoped to one list when a
   handle is supplied), START re-opts-in only numbers that previously
   stopped (it never creates a subscriber — capture needs the consent
   door above), HELP and anything else change nothing. */

const inboundSchema = z.object({
  phone: z.string().min(1),
  body: z.string().max(1600).default(""),
  handle: z.string().optional(),
});

router.post("/email-list/sms/inbound", publicApiLimiter, async (req, res) => {
  const parsed = inboundSchema.safeParse(req.body ?? {});
  if (!parsed.success) {
    res.status(400).json({ error: "Invalid inbound message.", code: "invalid_inbound" });
    return;
  }
  const phone = normalizePhone(parsed.data.phone);
  if (!phone) {
    res.status(400).json({ error: "Invalid phone number.", code: "invalid_phone" });
    return;
  }
  const kind = classifyInboundSms(parsed.data.body);
  if (kind === "help" || kind === "other") {
    res.json({ ok: true, kind, affected: 0 });
    return;
  }
  let rows = await db
    .select()
    .from(smsSubscribersTable)
    .where(eq(smsSubscribersTable.phone, phone));
  if (parsed.data.handle) {
    const [list] = await db
      .select({ id: emailListsTable.id })
      .from(emailListsTable)
      .where(eq(emailListsTable.handle, parsed.data.handle.toLowerCase()))
      .limit(1);
    if (!list) {
      res.status(404).json({ error: "List not found.", code: "list_not_found" });
      return;
    }
    rows = rows.filter((r) => r.listId === list.id);
  }
  let affected = 0;
  for (const row of rows) {
    if (kind === "opt_out" && !row.optedOutAt) {
      await db
        .update(smsSubscribersTable)
        .set({ optedOutAt: new Date(), optOutSource: "stop_keyword" })
        .where(eq(smsSubscribersTable.id, row.id));
      await recordConsentEvent({
        subscriberId: row.id, listId: row.listId, phone,
        kind: "opt_out", source: "stop_keyword",
      });
      affected++;
    } else if (kind === "opt_in" && row.optedOutAt) {
      const [list] = await db
        .select({ name: emailListsTable.name })
        .from(emailListsTable)
        .where(eq(emailListsTable.id, row.listId))
        .limit(1);
      const consentText = smsConsentTextFor(list?.name ?? "this creator");
      await db
        .update(smsSubscribersTable)
        .set({
          optedOutAt: null, optOutSource: null,
          consentAt: new Date(), consentSource: "start_keyword", consentText,
        })
        .where(eq(smsSubscribersTable.id, row.id));
      await recordConsentEvent({
        subscriberId: row.id, listId: row.listId, phone,
        kind: "re_opt_in", source: "start_keyword", consentText,
      });
      affected++;
    }
  }
  res.json({ ok: true, kind, affected });
});

/* ── Authed: audience (subscribers + stats for the desk) ──────────────── */

router.get("/email-list/lists/:id/sms-subscribers", requireAuth, publicApiLimiter, async (req, res) => {
  const id = String(req.params.id ?? "");
  const list = await ownList(req, id);
  if (!list) {
    res.status(404).json({ error: "List not found." });
    return;
  }
  const subscribers = await db
    .select()
    .from(smsSubscribersTable)
    .where(eq(smsSubscribersTable.listId, id))
    .orderBy(desc(smsSubscribersTable.subscribedAt))
    .limit(500);
  const total = subscribers.length;
  const optedOut = subscribers.filter((s) => s.optedOutAt).length;
  res.json({
    subscribers,
    stats: {
      total,
      active: total - optedOut,
      optedOut,
      freeLimit: EMAIL_FREE_SUBSCRIBER_LIMIT,
      sendsConfigured: smsConfigStatus().configured,
    },
  });
});

const manualAddSchema = z.object({
  phone: z.string().min(1),
  name: z.string().max(120).optional().default(""),
  /* The creator attests the fan opted in — the same hard consent
     input as the public door, recorded with source "manual". */
  consent: z.literal(true),
});

router.post("/email-list/lists/:id/sms-subscribers", requireAuth, publicApiLimiter, async (req, res) => {
  const id = String(req.params.id ?? "");
  const list = await ownList(req, id);
  if (!list) {
    res.status(404).json({ error: "List not found." });
    return;
  }
  const parsed = manualAddSchema.safeParse(req.body ?? {});
  if (!parsed.success) {
    res.status(400).json({
      error: "A phone number and the fan's opt-in consent are required.",
      code: "consent_required",
    });
    return;
  }
  const result = await captureSmsSubscriber({
    list, phoneRaw: parsed.data.phone, name: parsed.data.name.trim(), source: "manual",
  });
  if (!result.ok) {
    res.status(result.status).json({ error: result.error, code: result.code });
    return;
  }
  res.status(201).json({ subscriber: result.subscriber, rejoined: result.rejoined });
});

router.post("/email-list/lists/:id/sms-subscribers/:subId/opt-out", requireAuth, publicApiLimiter, async (req, res) => {
  const id = String(req.params.id ?? "");
  const subId = String(req.params.subId ?? "");
  const list = await ownList(req, id);
  if (!list) {
    res.status(404).json({ error: "List not found." });
    return;
  }
  const [sub] = await db
    .select()
    .from(smsSubscribersTable)
    .where(and(eq(smsSubscribersTable.id, subId), eq(smsSubscribersTable.listId, id)))
    .limit(1);
  if (!sub) {
    res.status(404).json({ error: "Subscriber not found." });
    return;
  }
  if (!sub.optedOutAt) {
    await db
      .update(smsSubscribersTable)
      .set({ optedOutAt: new Date(), optOutSource: "creator" })
      .where(eq(smsSubscribersTable.id, subId));
    await recordConsentEvent({
      subscriberId: sub.id, listId: id, phone: sub.phone,
      kind: "opt_out", source: "creator",
    });
  }
  res.json({ ok: true });
});

/* ── Authed: text campaigns (drafts + the gated send door) ────────────── */

router.get("/email-list/lists/:id/sms-campaigns", requireAuth, publicApiLimiter, async (req, res) => {
  const id = String(req.params.id ?? "");
  const list = await ownList(req, id);
  if (!list) {
    res.status(404).json({ error: "List not found." });
    return;
  }
  const campaigns = await db
    .select()
    .from(smsCampaignsTable)
    .where(eq(smsCampaignsTable.listId, id))
    .orderBy(desc(smsCampaignsTable.createdAt))
    .limit(50);
  res.json({ campaigns, sendsConfigured: smsConfigStatus().configured });
});

const smsCampaignSchema = z.object({
  body: z.string().min(1, "Message is required.").max(1600),
  /* Server-owned status: a client may only ever create a draft.
     Asking for any other state is a 400, never a believed lie. */
  status: z.enum(["draft"]).default("draft"),
});

router.post("/email-list/lists/:id/sms-campaigns", requireAuth, publicApiLimiter, async (req, res) => {
  const id = String(req.params.id ?? "");
  const list = await ownList(req, id);
  if (!list) {
    res.status(404).json({ error: "List not found." });
    return;
  }
  const parsed = smsCampaignSchema.safeParse(req.body ?? {});
  if (!parsed.success) {
    res.status(400).json({
      error: "Invalid text campaign.",
      details: parsed.error.issues.map((i) => ({ field: i.path.join("."), message: i.message })),
    });
    return;
  }
  const [campaign] = await db
    .insert(smsCampaignsTable)
    .values({ listId: id, body: parsed.data.body, status: "draft" })
    .returning();
  res.status(201).json({ campaign });
});

router.post("/email-list/lists/:id/sms-campaigns/:campaignId/send", requireAuth, publicApiLimiter, async (req, res) => {
  const id = String(req.params.id ?? "");
  const campaignId = String(req.params.campaignId ?? "");
  const list = await ownList(req, id);
  if (!list) {
    res.status(404).json({ error: "List not found." });
    return;
  }
  const [campaign] = await db
    .select()
    .from(smsCampaignsTable)
    .where(and(eq(smsCampaignsTable.id, campaignId), eq(smsCampaignsTable.listId, id)))
    .limit(1);
  if (!campaign) {
    res.status(404).json({ error: "Campaign not found." });
    return;
  }
  if (campaign.status !== "draft" && campaign.status !== "failed") {
    res.status(409).json({ error: `Campaign is ${campaign.status} — it can't be sent again from here.`, code: "not_sendable" });
    return;
  }
  /* THE ACTIVATION LINE: no live provider config → refuse honestly,
     stamp nothing, charge nothing. The campaign stays exactly what
     it is — a draft — until activation day. */
  const provider = getSmsProvider();
  if (!provider) {
    res.status(503).json({
      error: "Text message sending isn't turned on yet — your draft is saved and will be sendable once texting is activated on this account.",
      code: "not_configured",
    });
    return;
  }
  const audience = (
    await db
      .select()
      .from(smsSubscribersTable)
      .where(eq(smsSubscribersTable.listId, id))
  ).filter(isSmsAudienceMember);
  await db
    .update(smsCampaignsTable)
    .set({ status: "sending" })
    .where(eq(smsCampaignsTable.id, campaignId));
  let delivered = 0;
  for (const sub of audience) {
    const result = await provider.sendOne(sub.phone, campaign.body);
    if (result.ok) delivered++;
    else logger.warn({ campaignId, error: result.error }, "[sms] recipient send failed");
  }
  const [fresh] = await db
    .update(smsCampaignsTable)
    .set({
      status: delivered > 0 ? "sent" : "failed",
      recipientCount: audience.length,
      deliveredCount: delivered,
      sentAt: delivered > 0 ? new Date() : null,
    })
    .where(eq(smsCampaignsTable.id, campaignId))
    .returning();
  res.json({ campaign: fresh ?? campaign, dispatch: { attempted: audience.length, delivered } });
});

export default router;
