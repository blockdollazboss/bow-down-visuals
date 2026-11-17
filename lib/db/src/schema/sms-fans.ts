import { pgTable, uuid, text, timestamp, integer, uniqueIndex, index } from "drizzle-orm/pg-core";
import { createInsertSchema } from "drizzle-zod";
import { z } from "zod/v4";
import { emailListsTable } from "./email-lists";

/* ─── SMS fan channel (migration 0350, Final Stack item 11) ─────────────
   The text-message channel beside the email channel, built on the SAME
   fan lists (email_lists): a list gains phone subscribers next to its
   email subscribers, and text campaigns next to its email campaigns.

   ACTIVATION LINE: real fan texting is NOT live. The house texting
   account is trial-only today; live sending needs the owner's paid
   upgrade + A2P registration later. Everything here is capture,
   consent, audience, and draft plumbing — the send rail sits behind
   env config in the api-server (lib/sms.ts) and, with no live config,
   refuses honestly instead of faking a send. No credits are charged
   for anything in this channel: drafts and capture are interface +
   data (free, like lists themselves), and sends are disabled at the
   line, so the credit delta is ZERO — no price was invented. */

/* ─── SMS subscribers ─────────────────────────────────────────────────────
   One row per (list, phone). The phone is stored ONLY in normalized
   E.164 form (normalization lives in api-server lib/sms.ts). The
   consent record is the row itself: consent_at + consent_source +
   consent_text (the exact opt-in wording the fan agreed to) are set
   at capture and refreshed on every re-opt-in. Opt-out is absolute:
   a row with opted_out_at set is excluded from every audience,
   exactly like an unsubscribed email subscriber. */

export const smsSubscribersTable = pgTable("sms_subscribers", {
  id:        uuid("id").primaryKey().defaultRandom(),
  listId:    uuid("list_id").notNull().references(() => emailListsTable.id, { onDelete: "cascade" }),
  /* Normalized E.164, e.g. +15551234567. */
  phone:     text("phone").notNull(),
  name:      text("name"),
  /* Where the signup came from: "landing" | "embed" | "import" | "manual" */
  source:    text("source").notNull().default("landing"),
  /* The opt-in record: when consent was given, through which surface,
     and the exact wording shown at that moment. Never null on a live
     row — capture without explicit consent is refused by the route. */
  consentAt:     timestamp("consent_at", { withTimezone: true }).notNull(),
  consentSource: text("consent_source").notNull(),
  consentText:   text("consent_text").notNull(),
  /* Opt-out: stamped by a STOP keyword (inbound rail), by the creator
     from the desk, or by the fan through support. optOutSource says
     which: "stop_keyword" | "creator" | "support". */
  optedOutAt:     timestamp("opted_out_at", { withTimezone: true }),
  optOutSource:   text("opt_out_source"),
  subscribedAt: timestamp("subscribed_at", { withTimezone: true }).defaultNow().notNull(),
}, (t) => [
  uniqueIndex("sms_subscribers_list_phone_ux").on(t.listId, t.phone),
  index("sms_subscribers_phone_idx").on(t.phone),
]);

const insertSmsSubscriberSchema = createInsertSchema(smsSubscribersTable)
  .omit({ id: true, subscribedAt: true, optedOutAt: true, optOutSource: true })
  .extend({
    phone: z.string().min(8).max(16),
    name: z.string().max(120).optional(),
    consentText: z.string().min(1).max(500),
  });
export type SmsSubscriber = typeof smsSubscribersTable.$inferSelect;

/* ─── Consent events ──────────────────────────────────────────────────────
   Append-only audit of every consent transition: opt_in (first
   capture), re_opt_in (a fan who had stopped texts rejoins), opt_out
   (STOP / creator / support). The subscriber row carries the current
   state; this log is the history a compliance question is answered
   from. */

export const SMS_CONSENT_EVENT_KINDS = ["opt_in", "re_opt_in", "opt_out"] as const;
export type SmsConsentEventKind = (typeof SMS_CONSENT_EVENT_KINDS)[number];

export const smsConsentEventsTable = pgTable("sms_consent_events", {
  id:           uuid("id").primaryKey().defaultRandom(),
  subscriberId: uuid("subscriber_id").notNull().references(() => smsSubscribersTable.id, { onDelete: "cascade" }),
  listId:       uuid("list_id").notNull(),
  phone:        text("phone").notNull(),
  kind:         text("kind").notNull().$type<SmsConsentEventKind>(),
  /* landing | embed | import | manual | stop_keyword | creator | support */
  source:       text("source").notNull(),
  /* The opt-in wording for opt_in / re_opt_in rows; null on opt_out. */
  consentText:  text("consent_text"),
  createdAt:    timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
}, (t) => [
  index("sms_consent_events_subscriber_idx").on(t.subscriberId, t.createdAt),
  index("sms_consent_events_phone_idx").on(t.phone),
]);

export type SmsConsentEvent = typeof smsConsentEventsTable.$inferSelect;

/* ─── SMS campaigns ───────────────────────────────────────────────────────
   The text-message mirror of email_campaigns. status is SERVER-OWNED:
   "draft" is the only client-creatable state; "queued" / "sending" /
   "sent" / "failed" are stamped exclusively by the send rail after a
   configured provider actually accepts messages. While the channel
   is not configured the send door refuses and the row stays a draft —
   it never wears a status it didn't earn. One text body, no subject:
   a text is a single short message (length is surfaced in the desk). */

export const smsCampaignsTable = pgTable("sms_campaigns", {
  id:        uuid("id").primaryKey().defaultRandom(),
  listId:    uuid("list_id").notNull().references(() => emailListsTable.id, { onDelete: "cascade" }),
  body:      text("body").notNull(),
  status:    text("status").notNull().default("draft"),
  /* Audience size resolved at dispatch time (0 until a real send). */
  recipientCount: integer("recipient_count").notNull().default(0),
  deliveredCount: integer("delivered_count").notNull().default(0),
  sentAt:    timestamp("sent_at", { withTimezone: true }),
  createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
}, (t) => [
  index("sms_campaigns_list_idx").on(t.listId, t.createdAt),
]);

const insertSmsCampaignSchema = createInsertSchema(smsCampaignsTable)
  .omit({ id: true, createdAt: true, sentAt: true, recipientCount: true, deliveredCount: true })
  .extend({
    body: z.string().min(1, "Message is required.").max(1600),
    status: z.enum(["draft", "queued", "sending", "sent", "failed"]).default("draft"),
  });
export type SmsCampaign = typeof smsCampaignsTable.$inferSelect;
