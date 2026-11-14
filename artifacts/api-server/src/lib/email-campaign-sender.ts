/**
 * Email campaign sender — the missing half of the Email List Builder.
 *
 * Until now a "campaign send" was a lie the API permitted: POSTing a
 * campaign inserted one row into email_campaigns and nothing ever sent
 * it (the audit: hidden_files/email-builder-audit.md, Finding 4). This
 * module is the actual sender, built on the staging transactional rail
 * (lib/email.ts → Resend, verified domain, EMAIL_FROM):
 *
 *  - Campaigns: claims `queued` rows (queued → sending → sent/failed —
 *    status is SERVER-OWNED; the route no longer accepts client-set
 *    "sent"), loads the list's ACTIVE subscribers (unsubscribedAt IS
 *    NULL), and sends per-recipient so one bad address fails one send
 *    log row, never the batch. Every attempt lands in
 *    email_campaign_sends with its provider id or honest error.
 *  - Welcome sequence: queueWelcomeSequence() is called by the public
 *    subscribe route for every NEW subscriber and writes one delivery
 *    row per configured step (1: now, 2: +24h, 3: +72h after step 2 —
 *    WELCOME_STEP_DELAYS_HOURS). drainEmailQueue() sends due rows,
 *    templating from the list's stored welcome{,2,3}Subject/Body.
 *  - Every send carries a working one-click unsubscribe link
 *    (/api/email-list/unsubscribe/:token) in the footer AND the
 *    List-Unsubscribe / List-Unsubscribe-Post headers.
 *  - FAIL-CLOSED for campaigns (unlike transactional fail-open): if
 *    Resend is not configured, claimed work is stamped `failed` with
 *    reason "no-provider" — a campaign must never report "sent" for
 *    mail that never left the building.
 *  - Open tracking stays HONEST: this sender records no opens — the
 *    tracked dispatch rail (lib/email-campaign-send.ts) owns the
 *    pixel/webhook engagement signals, and the dashboard reads only
 *    recorded signals (a list with no tracked sends still reports
 *    opensTracked: false — never a fabricated stat).
 *  - Claim scope (joined tree): the drain claims only plain
 *    whole-list campaigns. Segment campaigns are sent exclusively by
 *    the tracked dispatch (the audience a creator previewed is the
 *    audience that sends), and automation carriers are sent only by
 *    the automation runner — neither is ever claimed here.
 *
 * Trigger: the job poller (lib/job-poller.ts) calls drainEmailQueue()
 * on its existing tick — no new infrastructure, restart-safe because
 * all state lives in Postgres rows.
 *
 * Stale-queue gate (AUTOMATED — this replaces the former manual
 * staging step, which was documented only in this header): legacy
 * welcome rows the OLD subscribe code inserted as list-wide campaign
 * rows (recipientCount: 1, no recipient stored) are otherwise
 * indistinguishable from real campaigns, and draining one would send
 * a one-person welcome to the whole list. The drain now enforces the
 * gate in code on every pass — no manual clearing step remains:
 * isStaleQueuedCampaign() identifies a stale row by exactly that
 * legacy signature (recipientCount: 1 AND no recipient stored — zero
 * delivery rows and zero send-log rows for the campaign), a pre-claim
 * sweep clears each stale queued row to `failed`, and the post-claim
 * check refuses to send any stale row a claim returns. Every clear
 * is stamped on the campaign row and logged, in the same style as
 * the no-provider fail-closed stamp below. Fresh queued campaigns
 * (recipientCount: 0 at queue time) and re-queued campaigns whose
 * recipients ARE stored as delivery rows are never gated.
 */
import { randomUUID } from "node:crypto";
import { and, asc, eq, isNull, lte } from "drizzle-orm";
import {
  db as defaultDb,
  emailListsTable,
  emailSubscribersTable,
  emailCampaignsTable,
  emailCampaignDeliveriesTable,
  emailSequenceDeliveriesTable,
  emailCampaignSendsTable,
  type EmailList,
  type EmailSubscriber,
  type EmailCampaign,
  type EmailSequenceDelivery,
} from "@workspace/db";
import {
  sendEmail as defaultSendEmail,
  isEmailConfigured as defaultIsEmailConfigured,
  emailButton,
  emailShell,
  escapeHtml,
  baseUrlForEmail,
  type SendEmailResult,
  type EmailTheme,
  EMAIL_THEME_COLORS,
} from "./email";
import { resolveEmailThemeForRecipient } from "./email-theme-rotation";
import { logger } from "./logger";

/* ─── Dependency-injection seams (tests stub these; mirrors the
       SchedulerDeps pattern in scheduler-jobs.ts) ─────────────────────── */

export interface EmailSenderDeps {
  /** Peek queued campaigns in the claim scope WITHOUT claiming them
      (the stale-queue gate screens these before any claim). */
  listQueuedCampaigns?: (limit: number) => Promise<EmailCampaign[]>;
  /** How many recipients are STORED for a campaign: delivery rows
      (tracked dispatch) + send-log rows (this sender). The legacy
      welcome rows stored none — see isStaleQueuedCampaign. */
  countStoredRecipients?: (campaignId: string) => Promise<number>;
  /** Claim queued campaigns: queued → sending, atomically per row. */
  claimQueuedCampaigns?: (limit: number) => Promise<EmailCampaign[]>;
  /** Claim due sequence deliveries: queued → sending, atomically per row. */
  claimDueDeliveries?: (limit: number, now: Date) => Promise<EmailSequenceDelivery[]>;
  loadList?: (listId: string) => Promise<EmailList | null>;
  loadActiveSubscribers?: (listId: string) => Promise<EmailSubscriber[]>;
  loadSubscriber?: (subscriberId: string) => Promise<EmailSubscriber | null>;
  recordSend?: (row: {
    campaignId?: string | null;
    deliveryId?: string | null;
    subscriberId?: string | null;
    email: string;
    status: "sent" | "failed";
    providerId?: string | null;
    error?: string | null;
    sentAt?: Date | null;
  }) => Promise<void>;
  updateCampaign?: (id: string, patch: Partial<EmailCampaign>) => Promise<void>;
  updateDelivery?: (id: string, patch: Partial<EmailSequenceDelivery>) => Promise<void>;
  /** Enqueue one sequence-delivery row; must be idempotent per (subscriber, step). */
  insertDelivery?: (row: {
    listId: string;
    subscriberId: string;
    step: number;
    scheduledFor: Date;
  }) => Promise<void>;
  send?: (opts: {
    to: string;
    subject: string;
    html: string;
    text?: string;
    headers?: Record<string, string>;
    /** Theme-rotation bookkeeping, forwarded to the real sendEmail. */
    theme?: EmailTheme;
    themeRecipient?: string;
  }) => Promise<SendEmailResult>;
  isConfigured?: () => boolean;
  now?: () => Date;
  baseUrl?: () => string;
}

const CAMPAIGN_BATCH = 5;
const DELIVERY_BATCH = 25;
/** How many queued rows the stale-queue gate screens per drain pass.
    Larger than CAMPAIGN_BATCH so a legacy backlog clears faster than
    the claim could ever reach it; the poller ticks every ~30s, so
    anything beyond one sweep drains within a few passes. */
const STALE_GATE_BATCH = 25;

/** Welcome-sequence step timing (hours after the previous step):
    step 1 on signup, step 2 +24h, step 3 +72h after step 2. */
const WELCOME_STEP_DELAYS_HOURS: Record<number, number> = {
  1: 0,
  2: 24,
  3: 72,
};

/* ─── Pure helpers (unit-tested directly) ──────────────────────────────── */

/**
 * The stale-queue gate predicate — the automated form of the manual
 * staging step this header used to prescribe. A campaign row is a
 * STALE legacy welcome row iff BOTH halves of the legacy signature
 * hold (see header):
 *   - recipientCount === 1 — the OLD subscribe code inserted its
 *     welcome rows with exactly that stamp. Real campaigns are
 *     inserted with the schema default (0) and only ever gain a
 *     recipientCount when a sender settles them, and
 *   - storedRecipientCount === 0 — "no recipient stored": the legacy
 *     insert recorded no subscriber anywhere (no delivery row, no
 *     send-log row), so the one intended recipient is unknowable and
 *     the row must never be widened to a whole-list send.
 * The second half is load-bearing: a legitimate campaign that the
 * tracked dispatch settled with exactly one delivery and that the
 * creator later re-queued carries recipientCount 1 WITH its recipient
 * stored as a delivery row — it is fresh work, never gated.
 * Callers apply this only to rows in the drain's claim scope (queued,
 * or just claimed from queued, with the kind/segment/automation
 * filters the claim and peek queries already enforce).
 */
export function isStaleQueuedCampaign(
  campaign: Pick<EmailCampaign, "recipientCount">,
  storedRecipientCount: number,
): boolean {
  return campaign.recipientCount === 1 && storedRecipientCount === 0;
}

/** One-click unsubscribe URL for a subscriber (public, token-gated). */
export function unsubscribeUrlFor(baseUrl: string, token: string): string {
  return `${baseUrl.replace(/\/$/, "")}/api/email-list/unsubscribe/${token}`;
}

export function listUnsubscribeHeaders(unsubscribeUrl: string): Record<string, string> {
  return {
    "List-Unsubscribe": `<${unsubscribeUrl}>`,
    "List-Unsubscribe-Post": "List-Unsubscribe=One-Click",
  };
}

/** Plain-text body → branded HTML: escaped paragraphs + unsubscribe footer.
 *  `theme` is the recipient's rotation theme (company-theme pair).
 *  `cta` (optional) renders the shell's gradient primary button
 *  between the body and the footer — the welcome sequence passes
 *  its dashboard call-to-action (Nov 12, 2026); campaigns pass none. */
export function buildEmailHtml(
  subject: string,
  bodyText: string,
  unsubscribeUrl: string,
  theme?: EmailTheme,
  cta?: { href: string; label: string },
): string {
  /* Small print sits directly on the panel — the shell's themed
     tokens, so it stays AA-legible in the dark send too (the
     light-surface EMAIL_COLORS accents are box-only tokens). */
  const t = EMAIL_THEME_COLORS[theme ?? "light"];
  const paragraphs = bodyText
    .split(/\n\s*\n/)
    .map((p) => p.trim())
    .filter(Boolean)
    .map(
      (p) =>
        `<p style="margin:0 0 14px;line-height:1.6;">${escapeHtml(p).replace(/\n/g, "<br>")}</p>`,
    )
    .join("");
  const button = cta ? emailButton(cta.href, cta.label) : "";
  const footer =
    `<p style="margin:20px 0 0;font-size:12px;color:${t.muted};">` +
    `Don't want these emails? <a href="${unsubscribeUrl}" style="color:${t.goldText};">Unsubscribe</a>` +
    `</p>`;
  return emailShell(subject, paragraphs + button + footer, { theme });
}

/** The stored template for one sequence step, or null if unconfigured. */
export function welcomeStepContent(
  list: Pick<
    EmailList,
    | "welcomeSubject"
    | "welcomeBody"
    | "welcome2Subject"
    | "welcome2Body"
    | "welcome3Subject"
    | "welcome3Body"
  >,
  step: number,
): { subject: string; body: string } | null {
  const byStep: Record<number, { subject: string | null; body: string | null }> = {
    1: { subject: list.welcomeSubject, body: list.welcomeBody },
    2: { subject: list.welcome2Subject, body: list.welcome2Body },
    3: { subject: list.welcome3Subject, body: list.welcome3Body },
  };
  const tpl = byStep[step];
  if (!tpl || !tpl.subject || !tpl.body) return null;
  return { subject: tpl.subject, body: tpl.body };
}

/** Scheduled time for each step, anchored at signup. Step 3 is +72h
    after step 2 per the locked sequence spec (so +96h from signup). */
export function welcomeStepTimes(anchor: Date): Record<number, Date> {
  const times: Record<number, Date> = {};
  let cursor = anchor.getTime();
  for (const step of [1, 2, 3]) {
    cursor += (WELCOME_STEP_DELAYS_HOURS[step] ?? 0) * 3_600_000;
    times[step] = new Date(cursor);
  }
  return times;
}

/** Tokens are server-generated; legacy rows were backfilled in 0181. */
function ensureUnsubscribeToken(sub: EmailSubscriber): string {
  return sub.unsubscribeToken ?? randomUUID().replace(/-/g, "");
}

/**
 * The welcome path prepends a "Hi," greeting to the stored template —
 * but templates that open with their own greeting ("Yo — welcome to
 * the cheat code.") must not be double-greeted (the owner's first
 * welcome email arrived with a stray template "Hi," sitting directly
 * above the body's own opening line). If the body already starts with
 * a greeting, it is sent exactly as written.
 */
const OPENS_WITH_GREETING = /^(hi|hello|hey|yo|welcome|greetings)\b/i;
export function withWelcomeGreeting(
  name: string | null | undefined,
  body: string,
): string {
  if (OPENS_WITH_GREETING.test(body.trim())) return body;
  return `Hi${name ? ` ${name}` : ""},\n\n${body}`;
}

/* ─── Default (real DB) deps ───────────────────────────────────────────── */

function defaultDeps(): Required<EmailSenderDeps> {
  const db = defaultDb;
  return {
    listQueuedCampaigns: async (limit) =>
      db
        .select()
        .from(emailCampaignsTable)
        .where(
          and(
            eq(emailCampaignsTable.status, "queued"),
            /* Same claim scope as claimQueuedCampaigns below — the
               gate screens exactly the pool the drain can claim. */
            isNull(emailCampaignsTable.segmentId),
            isNull(emailCampaignsTable.automationId),
            eq(emailCampaignsTable.kind, "campaign"),
          ),
        )
        .orderBy(asc(emailCampaignsTable.createdAt))
        .limit(limit),
    countStoredRecipients: async (campaignId) => {
      const [deliveries, sends] = await Promise.all([
        db
          .select({ id: emailCampaignDeliveriesTable.id })
          .from(emailCampaignDeliveriesTable)
          .where(eq(emailCampaignDeliveriesTable.campaignId, campaignId)),
        db
          .select({ id: emailCampaignSendsTable.id })
          .from(emailCampaignSendsTable)
          .where(eq(emailCampaignSendsTable.campaignId, campaignId)),
      ]);
      return deliveries.length + sends.length;
    },
    claimQueuedCampaigns: async (limit) => {
      const queued = await db
        .select({ id: emailCampaignsTable.id })
        .from(emailCampaignsTable)
        .where(
          and(
            eq(emailCampaignsTable.status, "queued"),
            /* Segment campaigns belong to the tracked dispatch and
               automation carriers to the automation runner — the
               drain never claims either (see header). Fan-segment
               campaigns (kind "fan_segment", fan-graph phase 2)
               belong to dispatchCampaignToAudience alone: their
               audience is a fan-graph resolution the drain cannot
               reproduce, and claiming one here would widen it to
               the whole list. */
            isNull(emailCampaignsTable.segmentId),
            isNull(emailCampaignsTable.automationId),
            eq(emailCampaignsTable.kind, "campaign"),
          ),
        )
        .orderBy(asc(emailCampaignsTable.createdAt))
        .limit(limit);
      const claimed: EmailCampaign[] = [];
      for (const { id } of queued) {
        const [row] = await db
          .update(emailCampaignsTable)
          .set({ status: "sending" })
          .where(and(eq(emailCampaignsTable.id, id), eq(emailCampaignsTable.status, "queued")))
          .returning();
        if (row) claimed.push(row);
      }
      return claimed;
    },
    claimDueDeliveries: async (limit, now) => {
      const due = await db
        .select({ id: emailSequenceDeliveriesTable.id })
        .from(emailSequenceDeliveriesTable)
        .where(
          and(
            eq(emailSequenceDeliveriesTable.status, "queued"),
            lte(emailSequenceDeliveriesTable.scheduledFor, now),
          ),
        )
        .orderBy(asc(emailSequenceDeliveriesTable.scheduledFor))
        .limit(limit);
      const claimed: EmailSequenceDelivery[] = [];
      for (const { id } of due) {
        const [row] = await db
          .update(emailSequenceDeliveriesTable)
          .set({ status: "sending" })
          .where(
            and(
              eq(emailSequenceDeliveriesTable.id, id),
              eq(emailSequenceDeliveriesTable.status, "queued"),
            ),
          )
          .returning();
        if (row) claimed.push(row);
      }
      return claimed;
    },
    loadList: async (listId) => {
      const [list] = await db
        .select()
        .from(emailListsTable)
        .where(eq(emailListsTable.id, listId))
        .limit(1);
      return list ?? null;
    },
    loadActiveSubscribers: async (listId) =>
      db
        .select()
        .from(emailSubscribersTable)
        .where(
          and(
            eq(emailSubscribersTable.listId, listId),
            isNull(emailSubscribersTable.unsubscribedAt),
          ),
        ),
    loadSubscriber: async (subscriberId) => {
      const [sub] = await db
        .select()
        .from(emailSubscribersTable)
        .where(eq(emailSubscribersTable.id, subscriberId))
        .limit(1);
      return sub ?? null;
    },
    recordSend: async (row) => {
      await db.insert(emailCampaignSendsTable).values(row);
    },
    updateCampaign: async (id, patch) => {
      await db.update(emailCampaignsTable).set(patch).where(eq(emailCampaignsTable.id, id));
    },
    updateDelivery: async (id, patch) => {
      await db
        .update(emailSequenceDeliveriesTable)
        .set(patch)
        .where(eq(emailSequenceDeliveriesTable.id, id));
    },
    insertDelivery: async (row) => {
      await db
        .insert(emailSequenceDeliveriesTable)
        .values({ ...row, status: "queued" })
        .onConflictDoNothing();
    },
    send: (opts) => defaultSendEmail(opts),
    isConfigured: () => defaultIsEmailConfigured(),
    now: () => new Date(),
    baseUrl: () => baseUrlForEmail(),
  };
}

function resolveDeps(deps: EmailSenderDeps): Required<EmailSenderDeps> {
  return { ...defaultDeps(), ...deps } as Required<EmailSenderDeps>;
}

/* ─── Welcome sequence trigger ─────────────────────────────────────────── */

/**
 * Queue the welcome sequence for a NEW subscriber. Only steps with a
 * stored template on the list are queued. Best-effort by contract: the
 * caller (subscribe route) treats a throw as non-fatal to the signup.
 * Returns the steps queued.
 */
export async function queueWelcomeSequence(
  list: EmailList,
  subscriber: EmailSubscriber,
  deps: EmailSenderDeps = {},
): Promise<number[]> {
  const d = resolveDeps(deps);
  const times = welcomeStepTimes(d.now());
  const queued: number[] = [];
  for (const step of [1, 2, 3]) {
    if (!welcomeStepContent(list, step)) continue;
    await d.insertDelivery({
      listId: list.id,
      subscriberId: subscriber.id,
      step,
      scheduledFor: times[step]!,
    });
    queued.push(step);
  }
  return queued;
}

/* ─── Sending ──────────────────────────────────────────────────────────── */

interface SendOutcome {
  delivered: number;
  attempted: number;
}

async function sendToRecipient(
  d: Required<EmailSenderDeps>,
  args: {
    campaignId?: string | null;
    deliveryId?: string | null;
    subscriber: EmailSubscriber;
    subject: string;
    bodyText: string;
    /** Optional primary CTA rendered as the gradient button —
        the welcome sequence's dashboard call-to-action. */
    cta?: { href: string; label: string };
  },
): Promise<boolean> {
  const url = unsubscribeUrlFor(d.baseUrl(), ensureUnsubscribeToken(args.subscriber));
  /* Company-theme rotation: this customer's theme for this send;
     sendEmail records the flip only when the send is verified sent. */
  const theme = await resolveEmailThemeForRecipient(args.subscriber.email);
  const result = await d.send({
    to: args.subscriber.email,
    subject: args.subject,
    html: buildEmailHtml(args.subject, args.bodyText, url, theme, args.cta),
    text: `${args.bodyText}\n\nUnsubscribe: ${url}`,
    headers: listUnsubscribeHeaders(url),
    theme,
    themeRecipient: args.subscriber.email,
  });
  await d.recordSend({
    campaignId: args.campaignId ?? null,
    deliveryId: args.deliveryId ?? null,
    subscriberId: args.subscriber.id,
    email: args.subscriber.email,
    status: result.sent ? "sent" : "failed",
    providerId: result.id ?? null,
    error: result.sent ? null : (result.reason ?? "send-failed"),
    sentAt: result.sent ? d.now() : null,
  });
  return result.sent;
}

async function sendOneCampaign(
  d: Required<EmailSenderDeps>,
  campaign: EmailCampaign,
): Promise<SendOutcome> {
  if (!d.isConfigured()) {
    await d.updateCampaign(campaign.id, { status: "failed" });
    logger.warn({ campaignId: campaign.id }, "[email-sender] campaign failed: no provider configured");
    return { delivered: 0, attempted: 0 };
  }
  const subscribers = await d.loadActiveSubscribers(campaign.listId);
  let delivered = 0;
  for (const sub of subscribers) {
    try {
      if (await sendToRecipient(d, { campaignId: campaign.id, subscriber: sub, subject: campaign.subject, bodyText: campaign.body })) {
        delivered += 1;
      }
    } catch (err) {
      /* Per-recipient isolation: log the failure, keep the batch moving. */
      logger.warn({ err, campaignId: campaign.id, subscriberId: sub.id }, "[email-sender] recipient send threw; continuing batch");
      await d
        .recordSend({
          campaignId: campaign.id,
          subscriberId: sub.id,
          email: sub.email,
          status: "failed",
          error: err instanceof Error ? err.message : "exception",
        })
        .catch(() => undefined);
    }
  }
  const attempted = subscribers.length;
  if (attempted > 0 && delivered === 0) {
    await d.updateCampaign(campaign.id, { status: "failed", recipientCount: 0 });
  } else {
    await d.updateCampaign(campaign.id, {
      status: "sent",
      sentAt: d.now(),
      recipientCount: delivered,
    });
  }
  return { delivered, attempted };
}

async function sendOneDelivery(
  d: Required<EmailSenderDeps>,
  delivery: EmailSequenceDelivery,
): Promise<void> {
  const [list, subscriber] = await Promise.all([
    d.loadList(delivery.listId),
    d.loadSubscriber(delivery.subscriberId),
  ]);
  if (!list || !subscriber || subscriber.unsubscribedAt) {
    await d.updateDelivery(delivery.id, {
      status: "skipped",
      error: !list ? "list-gone" : !subscriber ? "subscriber-gone" : "unsubscribed",
    });
    return;
  }
  const tpl = welcomeStepContent(list, delivery.step);
  if (!tpl) {
    await d.updateDelivery(delivery.id, { status: "skipped", error: "no-template" });
    return;
  }
  if (!d.isConfigured()) {
    await d.updateDelivery(delivery.id, { status: "failed", error: "no-provider" });
    return;
  }
  const body = withWelcomeGreeting(subscriber.name, tpl.body);
  const ok = await sendToRecipient(d, {
    deliveryId: delivery.id,
    subscriber,
    subject: tpl.subject,
    bodyText: body,
    /* The welcome sequence's call-to-action is the dashboard — the
       destination its copy already points the new member to ("start
       from your dashboard"), presented as the shell's gradient
       primary button (Nov 12, 2026). No new destination, no new
       claims — the button names the place the copy names. */
    cta: {
      href: `${baseUrlForEmail().replace(/\/$/, "")}/dashboard`,
      label: "Open my dashboard",
    },
  });
  await d.updateDelivery(delivery.id, {
    status: ok ? "sent" : "failed",
    sentAt: ok ? d.now() : null,
    error: ok ? null : "send-failed",
  });
}

/**
 * The stale-queue gate's clear stamp: if the campaign is a stale
 * legacy welcome row (isStaleQueuedCampaign), stamp it `failed` with
 * the count reset — the same ledger-visible style as sendOneCampaign's
 * honest stamps — log it, and report true so the caller never sends
 * it. Fresh rows are untouched and report false.
 */
async function clearStaleCampaign(
  d: Required<EmailSenderDeps>,
  campaign: EmailCampaign,
): Promise<boolean> {
  const stored = await d.countStoredRecipients(campaign.id);
  if (!isStaleQueuedCampaign(campaign, stored)) return false;
  await d.updateCampaign(campaign.id, { status: "failed", recipientCount: 0 });
  logger.warn(
    { campaignId: campaign.id, listId: campaign.listId, recipientCount: campaign.recipientCount },
    "[email-sender] stale queued campaign cleared by queue gate (legacy welcome row: recipientCount 1, no recipient stored) — not sent",
  );
  return true;
}

/**
 * One drain pass: the stale-queue gate first, then queued campaigns,
 * then due welcome deliveries. Called by the job poller tick; safe to
 * call any time (claims are conditional updates, so overlapping
 * passes can't double-send).
 */
export async function drainEmailQueue(
  deps: EmailSenderDeps = {},
): Promise<{ campaigns: SendOutcome; deliveries: number; staleCleared: number }> {
  const d = resolveDeps(deps);
  /* ── Stale-queue gate (before the claim): screen the queued pool
     and clear every stale legacy welcome row, so it can neither be
     claimed nor sent this pass or any later one. FAIL-CLOSED: if the
     gate itself cannot run, campaign claiming is skipped for this
     pass rather than draining an unscreened pool — deliveries (each
     addressed to one stored subscriber) still drain. */
  let staleCleared = 0;
  let gateFailed = false;
  try {
    const queued = await d.listQueuedCampaigns(STALE_GATE_BATCH);
    for (const row of queued) {
      try {
        if (await clearStaleCampaign(d, row)) staleCleared += 1;
      } catch (err) {
        gateFailed = true;
        logger.warn({ err, campaignId: row.id }, "[email-sender] stale-queue gate could not screen a queued campaign; campaign drain held this pass");
      }
    }
  } catch (err) {
    gateFailed = true;
    logger.error({ err }, "[email-sender] stale-queue gate failed; campaign drain held this pass (fail-closed)");
  }
  const campaigns = gateFailed ? [] : await d.claimQueuedCampaigns(CAMPAIGN_BATCH);
  let deliveredTotal = 0;
  let attemptedTotal = 0;
  for (const campaign of campaigns) {
    /* Post-claim check: the gate predicate re-applied to every claimed
       row, so no claim implementation can hand the sender a stale row
       the sweep missed (e.g. one queued beyond the sweep batch). A
       row whose screening throws is held fail-closed the same way —
       stamped failed, never sent. */
    try {
      if (await clearStaleCampaign(d, campaign)) {
        staleCleared += 1;
        continue;
      }
    } catch (err) {
      logger.error({ err, campaignId: campaign.id }, "[email-sender] stale-queue gate could not screen a claimed campaign; holding it unsent (fail-closed)");
      await d.updateCampaign(campaign.id, { status: "failed" }).catch(() => undefined);
      continue;
    }
    const outcome = await sendOneCampaign(d, campaign);
    deliveredTotal += outcome.delivered;
    attemptedTotal += outcome.attempted;
  }
  const deliveries = await d.claimDueDeliveries(DELIVERY_BATCH, d.now());
  for (const delivery of deliveries) {
    try {
      await sendOneDelivery(d, delivery);
    } catch (err) {
      logger.warn({ err, deliveryId: delivery.id }, "[email-sender] delivery threw; continuing");
      await d
        .updateDelivery(delivery.id, { status: "failed", error: "exception" })
        .catch(() => undefined);
    }
  }
  if (campaigns.length || deliveries.length || staleCleared) {
    logger.info(
      { campaigns: campaigns.length, deliveries: deliveries.length, staleCleared },
      "[email-sender] drain pass complete",
    );
  }
  return {
    campaigns: { delivered: deliveredTotal, attempted: attemptedTotal },
    deliveries: deliveries.length,
    staleCleared,
  };
}

export const __testHooks = { sendOneCampaign, sendOneDelivery };
