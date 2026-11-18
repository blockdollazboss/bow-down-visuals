/**
 * Gift membership (payfix lane 9) — pg-mem + fake Stripe at the
 * guarded-client seam.
 *
 * Pins:
 *  - grant exactly once: verify twice + a direct lib replay of the
 *    same session → one membership_gifts row, one recipient
 *    notification; the second answer is the duplicate receipt.
 *  - sender receipt + recipient notification naming the gifter;
 *    /mine shows sent for the sender and received for the recipient.
 *  - self-gift refused (400 SELF_GIFT), unknown recipient refused
 *    honestly (404 RECIPIENT_NOT_FOUND), nothing charged or granted.
 *  - glide-back: giftTierForProfile returns the tier inside the
 *    window and null after period_end (no cron, no writes).
 *  - collision: a second gift QUEUES behind the active gift (starts
 *    exactly when the first ends — no paid time lost, none doubled);
 *    checkout is embedded (ui_mode=embedded_page, mode=payment —
 *    never a subscription, never a hosted-page redirect).
 *  - house copy: a provider failure answers the site's established
 *    error words only — the provider's raw message (and its name)
 *    never reaches the response body; it stays in the server log.
 *
 * ACCEPTANCE-FAITHFUL DOUBLE (Stack 400, item C-39 audit): the
 * guarded-client double below used to accept ANY session params —
 * so this suite stayed green while the route sent ui_mode
 * "embedded", a value Stripe has retired (the Nov 8 staging log
 * proved the rejection against the sibling hosting rail:
 * StripeInvalidRequestError, param ui_mode). The route now sends
 * "embedded_page" (fixed in this wave), and the double VALIDATES
 * the param the real API validates — the ui_mode rule is written
 * from Stripe's current API documentation, never from the route:
 * any value other than the documented "hosted" / "embedded_page"
 * is rejected with the same Stripe-shaped error the live API
 * returns, and no session is stored for a rejected create. (The
 * gifts rail uses price_data, so the price-set and tax-code rules
 * of the hosting suite's double have nothing to bind to here.)
 */
import { describe, it, expect, vi, beforeEach, beforeAll, afterAll } from "vitest";
import express from "express";
import { sql } from "drizzle-orm";

const SENDER = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const SENDER_PROFILE = "11111111-1111-4111-8111-111111111111";
const RECIPIENT = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
const RECIPIENT_PROFILE = "22222222-2222-4222-8222-222222222222";

const h = vi.hoisted(() => ({
  db: null as any,
  userId: "",
  sessions: new Map<string, any>(),
  sessionSeq: 0,
  createdParams: [] as any[],
  /* Provider-failure controls for the house-copy pins: when set, the
     double fails the way the live provider does — a distinctive raw
     message on session-create, a throw at client construction —
     so the suite can prove none of that text reaches the client. */
  createError: null as Error | null,
  clientError: null as Error | null,
}));

vi.mock("../../middlewares/require-auth", () => ({
  requireAuth: (req: any, _res: any, next: any) => {
    req.userId = h.userId;
    next();
  },
}));

vi.mock("@workspace/db", async (importOriginal) => {
  const actual = await importOriginal<any>();
  return { ...actual, get db() { return h.db; } };
});

vi.mock("../../lib/stripe-client", async (importOriginal) => {
  const actual = await importOriginal<any>();
  /* ACCEPTANCE-FAITHFUL at the ui_mode boundary (C-39): the real
     API only accepts Stripe's currently documented ui_mode values
     ("hosted", "embedded_page"); the retired "embedded" is
     rejected with a StripeInvalidRequestError naming the param —
     the exact error the live API returned on staging (Nov 8).
     A rejected create stores NO session and records NO params. */
  function validateSessionParams(params: any): void {
    if (params.ui_mode !== undefined && params.ui_mode !== "hosted" && params.ui_mode !== "embedded_page") {
      const err: any = new Error(
        `The ui_mode value '${params.ui_mode}' is no longer supported. Use 'embedded_page' instead.`,
      );
      err.type = "StripeInvalidRequestError";
      err.code = "parameter_invalid";
      err.param = "ui_mode";
      err.statusCode = 400;
      throw err;
    }
  }
  return {
    ...actual,
    createGuardedStripeClient: () => {
      if (h.clientError) throw h.clientError;
      return {
        checkout: {
          sessions: {
            create: async (params: any) => {
              if (h.createError) throw h.createError;
              validateSessionParams(params);
            h.sessionSeq += 1;
            const id = `cs_test_gift_${h.sessionSeq}`;
            const session = {
              id,
              client_secret: `${id}_secret`,
              payment_status: "paid",
              payment_intent: `pi_gift_${h.sessionSeq}`,
              amount_total: Number(params.metadata.amount_cents),
              currency: "usd",
              metadata: params.metadata,
            };
              h.sessions.set(id, session);
              h.createdParams.push(params);
              return session;
            },
            retrieve: async (id: string) => {
              const s = h.sessions.get(id);
              if (!s) throw new Error("No such session");
              return s;
            },
          },
        },
      };
    },
  };
});

import membershipGiftsRouter from "../membership-gifts";
import {
  addMonthsClamped,
  computeGiftWindow,
  fulfillGiftMembership,
  giftAmountCents,
  giftTierForProfile,
  highestGiftTierAt,
  resolveGiftRecipient,
  __setMembershipGiftPushGate,
} from "../../lib/membership-gifts";
import { createTestDb } from "../../lib/__tests__/test-db";

const DDL = `
CREATE TABLE profiles (
  id uuid PRIMARY KEY,
  email text,
  display_name text
);
CREATE TABLE creator_profiles (
  id uuid PRIMARY KEY,
  user_id uuid NOT NULL,
  slug text NOT NULL,
  display_name text NOT NULL
);
CREATE TABLE membership_gifts (
  id uuid PRIMARY KEY,
  sender_user_id uuid NOT NULL,
  recipient_user_id uuid NOT NULL,
  recipient_profile_id uuid NOT NULL REFERENCES creator_profiles(id) ON DELETE CASCADE,
  tier text NOT NULL,
  months integer NOT NULL DEFAULT 1,
  status text NOT NULL DEFAULT 'active',
  stripe_session_id text NOT NULL,
  stripe_payment_intent_id text,
  amount_cents integer,
  currency text,
  period_start timestamptz NOT NULL,
  period_end timestamptz NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT membership_gifts_tier_check CHECK (tier IN ('pro','elite')),
  CONSTRAINT membership_gifts_status_check CHECK (status IN ('active','refunded')),
  CONSTRAINT membership_gifts_months_check CHECK (months >= 1 AND months <= 12)
);
CREATE UNIQUE INDEX membership_gifts_stripe_session_uidx ON membership_gifts (stripe_session_id);
CREATE TABLE notifications (
  id uuid PRIMARY KEY,
  user_id uuid NOT NULL,
  kind text NOT NULL,
  title text NOT NULL,
  body text NOT NULL DEFAULT '',
  link text NOT NULL DEFAULT '',
  is_read boolean NOT NULL DEFAULT false,
  created_at timestamptz NOT NULL DEFAULT now()
);`;

let server: ReturnType<typeof express.application.listen>;
let base = "";

async function call(method: string, path: string, body?: unknown): Promise<{ status: number; json: any }> {
  const res = await fetch(`${base}${path}`, {
    method,
    headers: { "Content-Type": "application/json" },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  return { status: res.status, json: await res.json().catch(() => null) };
}

async function count(table: string): Promise<number> {
  const r = await h.db.execute(sql.raw(`SELECT COUNT(*)::int AS c FROM ${table}`));
  return Number(r.rows[0].c);
}

beforeAll(async () => {
  const { db, mem } = createTestDb();
  h.db = db;
  mem.public.none(DDL);
  const app = express();
  app.use(express.json());
  app.use("/api", membershipGiftsRouter);
  await new Promise<void>((resolve) => {
    server = app.listen(0, () => {
      base = `http://127.0.0.1:${(server.address() as any).port}/api`;
      resolve();
    });
  });
});

afterAll(async () => {
  await new Promise<void>((resolve) => server.close(() => resolve()));
});

beforeEach(async () => {
  await h.db.execute(sql.raw(`DELETE FROM membership_gifts`));
  await h.db.execute(sql.raw(`DELETE FROM notifications`));
  await h.db.execute(sql.raw(`DELETE FROM creator_profiles`));
  await h.db.execute(sql.raw(`DELETE FROM profiles`));
  h.sessions.clear();
  h.createdParams = [];
  h.sessionSeq = 0;
  h.createError = null;
  h.clientError = null;
  h.userId = SENDER;
  await h.db.execute(sql`
    INSERT INTO profiles (id, email, display_name) VALUES
      (${SENDER}, 'sender@example.com', 'Gift Giver'),
      (${RECIPIENT}, 'recipient@example.com', 'Lucky Creator')
  `);
  await h.db.execute(sql`
    INSERT INTO creator_profiles (id, user_id, slug, display_name) VALUES
      (${SENDER_PROFILE}, ${SENDER}, 'gift-giver', 'Gift Giver'),
      (${RECIPIENT_PROFILE}, ${RECIPIENT}, 'lucky-creator', 'Lucky Creator')
  `);
});

describe("pure window math", () => {
  it("prices from the approved plans: Pro $12, Elite $29, per month", () => {
    expect(giftAmountCents("pro", 1)).toBe(1200);
    expect(giftAmountCents("elite", 1)).toBe(2900);
    expect(giftAmountCents("elite", 3)).toBe(8700);
  });

  it("addMonthsClamped clamps Jan 31 + 1 month to Feb 28", () => {
    const end = addMonthsClamped(new Date("2026-01-31T00:00:00Z"), 1);
    expect(end.toISOString().slice(0, 10)).toBe("2026-02-28");
  });

  it("computeGiftWindow queues behind the latest existing coverage", () => {
    const now = new Date("2026-10-26T00:00:00Z");
    const w = computeGiftWindow([new Date("2026-12-15T00:00:00Z")], now, 1);
    expect(w.periodStart.toISOString()).toBe("2026-12-15T00:00:00.000Z");
    expect(w.periodEnd.toISOString()).toBe("2027-01-15T00:00:00.000Z");
    const fresh = computeGiftWindow([], now, 2);
    expect(fresh.periodStart.toISOString()).toBe(now.toISOString());
  });

  it("highestGiftTierAt glides back: null before, tier inside, null after", () => {
    const rows = [{
      tier: "elite", status: "active",
      periodStart: "2026-10-26T00:00:00Z", periodEnd: "2026-11-26T00:00:00Z",
    }];
    expect(highestGiftTierAt(rows, new Date("2026-10-25T00:00:00Z"))).toBeNull();
    expect(highestGiftTierAt(rows, new Date("2026-11-01T00:00:00Z"))).toBe("elite");
    expect(highestGiftTierAt(rows, new Date("2026-11-26T00:00:00Z"))).toBeNull();
    expect(highestGiftTierAt([{ ...rows[0], status: "refunded" }], new Date("2026-11-01T00:00:00Z"))).toBeNull();
  });
});

describe("recipient resolution", () => {
  it("resolves by handle (with or without @) and by email, case-insensitive", async () => {
    expect((await resolveGiftRecipient("@Lucky-Creator"))?.userId).toBe(RECIPIENT);
    expect((await resolveGiftRecipient("lucky-creator"))?.profileId).toBe(RECIPIENT_PROFILE);
    expect((await resolveGiftRecipient("RECIPIENT@Example.com"))?.userId).toBe(RECIPIENT);
  });

  it("unknown handle and unknown email resolve to null", async () => {
    expect(await resolveGiftRecipient("no-such-person")).toBeNull();
    expect(await resolveGiftRecipient("ghost@example.com")).toBeNull();
  });
});

describe("checkout refusals", () => {
  it("self-gift is refused honestly, no session created", async () => {
    const r = await call("POST", "/membership-gifts/checkout", { recipient: "gift-giver", tier: "pro", months: 1 });
    expect(r.status).toBe(400);
    expect(r.json.error).toBe("SELF_GIFT");
    expect(h.createdParams.length).toBe(0);
  });

  it("unknown recipient is refused honestly, no session created", async () => {
    const r = await call("POST", "/membership-gifts/checkout", { recipient: "nobody-here", tier: "elite", months: 1 });
    expect(r.status).toBe(404);
    expect(r.json.error).toBe("RECIPIENT_NOT_FOUND");
    expect(h.createdParams.length).toBe(0);
  });

  it("recipient preview names who you are gifting before you pay", async () => {
    const r = await call("GET", "/membership-gifts/recipient?lookup=@lucky-creator");
    expect(r.status).toBe(200);
    expect(r.json.recipient).toEqual({ displayName: "Lucky Creator", slug: "lucky-creator" });
  });
});

describe("checkout → verify: grant exactly once", () => {
  it("creates an EMBEDDED one-time payment session (never a subscription, never hosted redirect)", async () => {
    const r = await call("POST", "/membership-gifts/checkout", { recipient: "lucky-creator", tier: "pro", months: 1 });
    expect(r.status).toBe(200);
    expect(r.json.clientSecret).toContain("_secret");
    expect(r.json.amountCents).toBe(1200);
    expect(r.json.noRenewCopy).toContain("does not auto-renew");
    const params = h.createdParams[0];
    expect(params.mode).toBe("payment");
    expect(params.ui_mode).toBe("embedded_page");
    expect(params.line_items[0].price_data.unit_amount).toBe(1200);
    expect(params.metadata.kind).toBe("membership_gift");
    expect(params.metadata.recipient_user_id).toBe(RECIPIENT);
  });

  it("verify grants once: one row, one notification naming the gifter; replay returns the duplicate receipt", async () => {
    const co = await call("POST", "/membership-gifts/checkout", { recipient: "lucky-creator", tier: "elite", months: 1 });
    const sessionId = co.json.sessionId;

    const v1 = await call("POST", "/membership-gifts/verify", { sessionId });
    expect(v1.status).toBe(200);
    expect(v1.json.success).toBe(true);
    expect(v1.json.duplicate).toBe(false);
    expect(v1.json.receipt.tier).toBe("elite");
    expect(v1.json.receipt.displayStatus).toBe("active");
    expect(await count("membership_gifts")).toBe(1);
    expect(await count("notifications")).toBe(1);

    const notif = await h.db.execute(sql`SELECT * FROM notifications LIMIT 1`);
    expect(notif.rows[0].user_id).toBe(RECIPIENT);
    expect(notif.rows[0].kind).toBe("membership_gift");
    expect(String(notif.rows[0].body)).toContain("Gift Giver");
    expect(String(notif.rows[0].body)).toContain("does not auto-renew");
    expect(String(notif.rows[0].body)).toContain("glides back to Free");

    /* Replay through verify AND through the lib (the webhook door):
       still one row, still one notification. */
    const v2 = await call("POST", "/membership-gifts/verify", { sessionId });
    expect(v2.json.duplicate).toBe(true);
    expect(v2.json.receipt.id).toBe(v1.json.receipt.id);
    const replay = await fulfillGiftMembership({
      sessionId, paymentIntentId: "pi_gift_1", amountCents: 2900, currency: "usd",
      senderUserId: SENDER, recipientUserId: RECIPIENT, recipientProfileId: RECIPIENT_PROFILE,
      tier: "elite", months: 1,
    });
    expect(replay.duplicate).toBe(true);
    expect(await count("membership_gifts")).toBe(1);
    expect(await count("notifications")).toBe(1);
  });

  it("sender receipt + recipient view: /mine shows the gift on both sides", async () => {
    const co = await call("POST", "/membership-gifts/checkout", { recipient: "lucky-creator", tier: "pro", months: 2 });
    await call("POST", "/membership-gifts/verify", { sessionId: co.json.sessionId });

    const mineSender = await call("GET", "/membership-gifts/mine");
    expect(mineSender.json.sent.length).toBe(1);
    expect(mineSender.json.sent[0].counterpartyName).toBe("Lucky Creator");
    expect(mineSender.json.sent[0].amountCents).toBe(2400);
    expect(mineSender.json.received.length).toBe(0);

    h.userId = RECIPIENT;
    const mineRecipient = await call("GET", "/membership-gifts/mine");
    expect(mineRecipient.json.received.length).toBe(1);
    expect(mineRecipient.json.received[0].counterpartyName).toBe("Gift Giver");
    expect(mineRecipient.json.received[0].displayStatus).toBe("active");
  });

  it("verify refuses a session that is not the caller's gift", async () => {
    const co = await call("POST", "/membership-gifts/checkout", { recipient: "lucky-creator", tier: "pro", months: 1 });
    h.userId = RECIPIENT;
    const v = await call("POST", "/membership-gifts/verify", { sessionId: co.json.sessionId });
    expect(v.status).toBe(403);
    expect(await count("membership_gifts")).toBe(0);
  });
});

describe("verify fulfillment failure — the paid-but-ungrantable door (W2-29a)", () => {
  it("fulfillment throws at verify → 500 house copy promising the webhook, NO partial grant", async () => {
    const co = await call("POST", "/membership-gifts/checkout", { recipient: "lucky-creator", tier: "pro", months: 1 });
    expect(co.status).toBe(200);
    const sessionId = co.json.sessionId;

    /* Force the grant itself to throw the way a broken fulfillment
       does: point the paid session's recipient profile at a profile
       that does not exist, so fulfillGiftMembership's INSERT fails
       on the entitlement FK — after Stripe has taken the money.
       The route must answer the house 500 whose copy promises the
       webhook door (proven on the webhook side by
       lib/__tests__/stripe-webhook-membership-gift.test.ts), and it
       must leave NO partial grant behind: no gift row, no bell. */
    const session = h.sessions.get(sessionId);
    session.metadata.recipient_profile_id = "99999999-9999-4999-8999-999999999999";

    const v = await call("POST", "/membership-gifts/verify", { sessionId });
    expect(v.status).toBe(500);
    expect(v.json.error).toBe(
      "Payment confirmed but the gift couldn't be granted yet. It will land via our payment webhook — if it hasn't within a few minutes, contact support with your receipt.",
    );
    expect(await count("membership_gifts")).toBe(0);
    expect(await count("notifications")).toBe(0);
  });
});

describe("collision + glide-back", () => {
  it("a second gift queues behind the active gift — starts exactly when the first ends", async () => {
    const first = await fulfillGiftMembership({
      sessionId: "cs_first", paymentIntentId: "pi_1", amountCents: 1200, currency: "usd",
      senderUserId: SENDER, recipientUserId: RECIPIENT, recipientProfileId: RECIPIENT_PROFILE,
      tier: "pro", months: 1, now: new Date("2026-10-26T12:00:00Z"),
    });
    const second = await fulfillGiftMembership({
      sessionId: "cs_second", paymentIntentId: "pi_2", amountCents: 2900, currency: "usd",
      senderUserId: SENDER, recipientUserId: RECIPIENT, recipientProfileId: RECIPIENT_PROFILE,
      tier: "elite", months: 1, now: new Date("2026-10-27T12:00:00Z"),
    });
    expect(second.duplicate).toBe(false);
    expect(new Date(second.gift.period_start).toISOString()).toBe(new Date(first.gift.period_end).toISOString());

    /* During gift 1: Pro. During gift 2 (queued Elite): Elite.
       After both windows: null — the glide back to Free. */
    expect(await giftTierForProfile(RECIPIENT_PROFILE, new Date("2026-11-01T00:00:00Z"))).toBe("pro");
    expect(await giftTierForProfile(RECIPIENT_PROFILE, new Date("2026-12-01T00:00:00Z"))).toBe("elite");
    expect(await giftTierForProfile(RECIPIENT_PROFILE, new Date("2027-01-01T00:00:00Z"))).toBeNull();
  });
});

describe("recipient device ping (fan-out truth, stack1100 Y3)", () => {
  it("grant pings the recipient once through the money gate; a replay pings never", async () => {
    const pings: Array<{ userId: string; category: string; kind: string; title: string }> = [];
    __setMembershipGiftPushGate(async (userId, category, payload) => {
      pings.push({ userId, category, kind: payload.kind, title: payload.title });
      return { sent: 1, pruned: 0, failed: 0, skippedReason: null };
    });
    try {
      const input = {
        sessionId: "cs_gift_ping_1", paymentIntentId: "pi_gift_ping_1", amountCents: 1200, currency: "usd",
        senderUserId: SENDER, recipientUserId: RECIPIENT, recipientProfileId: RECIPIENT_PROFILE,
        tier: "pro" as const, months: 1,
      };
      const first = await fulfillGiftMembership(input);
      expect(first.duplicate).toBe(false);
      expect(pings).toHaveLength(1);
      expect(pings[0]).toMatchObject({ userId: RECIPIENT, category: "money", kind: "membership_gift" });
      expect(pings[0]!.title).toContain("Gift Giver");

      const replay = await fulfillGiftMembership(input);
      expect(replay.duplicate).toBe(true);
      expect(pings).toHaveLength(1);
      expect(await count("notifications")).toBe(1);
    } finally {
      __setMembershipGiftPushGate(null);
    }
  });

  it("a silenced money category still lands exactly one bell and never un-grants", async () => {
    __setMembershipGiftPushGate(async () => null); // category off — the gate answers null
    try {
      const granted = await fulfillGiftMembership({
        sessionId: "cs_gift_ping_2", paymentIntentId: "pi_gift_ping_2", amountCents: 2900, currency: "usd",
        senderUserId: SENDER, recipientUserId: RECIPIENT, recipientProfileId: RECIPIENT_PROFILE,
        tier: "elite", months: 1,
      });
      expect(granted.duplicate).toBe(false);
      expect(await count("membership_gifts")).toBe(1);
      expect(await count("notifications")).toBe(1);
    } finally {
      __setMembershipGiftPushGate(null);
    }
  });
});

describe("C-39 — the acceptance-faithful double (the seam the old suite faked)", () => {
  it("the double rejects the retired ui_mode value with Stripe's documented error shape — no session is stored", async () => {
    /* Reach the double the only way anything reaches Stripe here:
       through the guarded client the route uses. A create carrying
       the retired value must throw the live API's rejection; the
       current value must succeed. */
    const { createGuardedStripeClient } = await import("../../lib/stripe-client");
    const stripe: any = createGuardedStripeClient();
    await expect(
      stripe.checkout.sessions.create({
        mode: "payment",
        ui_mode: "embedded",
        metadata: { amount_cents: "1200" },
      }),
    ).rejects.toMatchObject({
      type: "StripeInvalidRequestError",
      param: "ui_mode",
      message: expect.stringContaining("no longer supported"),
    });
    expect(h.sessions.size).toBe(0);
    const accepted = await stripe.checkout.sessions.create({
      mode: "payment",
      ui_mode: "embedded_page",
      metadata: { amount_cents: "1200" },
    });
    expect(accepted.client_secret).toContain("_secret");
    expect(h.sessions.size).toBe(1);
  });

  it("source guard: the route sends ui_mode \"embedded_page\" and never the retired value", async () => {
    const fs = await import("node:fs");
    const path = await import("node:path");
    const src = fs.readFileSync(path.join(__dirname, "..", "membership-gifts.ts"), "utf8");
    expect(src).toContain('ui_mode: "embedded_page"');
    expect(src).not.toContain('ui_mode: "embedded"');
  });
});

describe("house copy — provider failures never leak raw provider text", () => {
  /* The raw provider message the double fails with: distinctive on
     purpose, so any leak into a response body is unmissable. */
  const RAW_PROVIDER_MESSAGE = "RAW_PROVIDER_LEAK_MARKER_7f3a: No such price: 'price_deadbeef'; a live-mode key was used with a test-mode account.";

  it("session-create failure answers the house checkout copy and nothing of the provider's", async () => {
    h.createError = new Error(RAW_PROVIDER_MESSAGE);
    const { status, json } = await call("POST", "/membership-gifts/checkout", {
      recipient: "@lucky-creator",
      tier: "pro",
      months: 1,
    });
    expect(status).toBe(502);
    expect(json.error).toBe("Checkout couldn't start — try again in a moment.");
    expect(json.code).toBe("CHECKOUT_SESSION_FAILED");
    const body = JSON.stringify(json);
    expect(body).not.toContain("RAW_PROVIDER_LEAK_MARKER_7f3a");
    expect(body).not.toContain("Stripe");
    expect(await count("membership_gifts")).toBe(0);
  });

  it("client construction failure on checkout answers the house availability copy", async () => {
    h.clientError = new Error(RAW_PROVIDER_MESSAGE);
    const { status, json } = await call("POST", "/membership-gifts/checkout", {
      recipient: "@lucky-creator",
      tier: "pro",
      months: 1,
    });
    expect(status).toBe(500);
    expect(json.error).toBe("Checkout isn't available right now.");
    const body = JSON.stringify(json);
    expect(body).not.toContain("RAW_PROVIDER_LEAK_MARKER_7f3a");
    expect(body).not.toContain("Stripe");
    expect(await count("membership_gifts")).toBe(0);
  });

  it("client construction failure on verify answers the house billing copy", async () => {
    h.clientError = new Error(RAW_PROVIDER_MESSAGE);
    const { status, json } = await call("POST", "/membership-gifts/verify", { sessionId: "cs_test_gift_1" });
    expect(status).toBe(502);
    expect(json.error).toBe("Billing is unavailable right now — try again in a moment.");
    const body = JSON.stringify(json);
    expect(body).not.toContain("RAW_PROVIDER_LEAK_MARKER_7f3a");
    expect(body).not.toContain("Stripe");
  });

  it("source guard: no response in the gifts route carries a raw error message", async () => {
    const fs = await import("node:fs");
    const path = await import("node:path");
    const src = fs.readFileSync(path.join(__dirname, "..", "membership-gifts.ts"), "utf8");
    expect(src).not.toContain("(err as Error).message");
    expect(src).not.toContain("${msg}");
    expect(src).not.toContain("Stripe couldn't start checkout");
  });
});
