/**
 * studio-gear-checkout.test.ts — W2-35: Studio Gear rides the house
 * embedded rail. pg-mem + an acceptance-faithful fake Stripe at the
 * guarded-client seam (the membership-gifts pattern).
 *
 * Pins:
 *  - mode is server-reported from ONE source (the Stripe key mode):
 *    catalog answers testMode=true with no key and with an sk_test_
 *    key, false with an sk_live_ key — the FE never decides it.
 *  - NO key configured → the simulated completion survives, exactly
 *    as before: paid with a test_ session id, no Stripe call made.
 *  - Key configured → checkout creates a real embedded_page session
 *    (never a hosted redirect), binds its id, and does NOT mark the
 *    order paid; verify marks it paid exactly once (replay =
 *    duplicate); the direct settle (the webhook door) after verify
 *    is also a duplicate, so the two doors land once together.
 *  - verify refuses an unpaid session, another buyer's session, and
 *    a session whose amount doesn't match the order total.
 *  - the design-proof charge gate still refuses (409) before any
 *    session is created for an unapproved custom piece.
 *  - a provider failure answers house copy only — no raw provider
 *    text, no fake-paid fallback.
 */
import { describe, it, expect, vi, beforeEach, beforeAll, afterAll } from "vitest";
import express from "express";
import { randomUUID } from "node:crypto";
import { sql } from "drizzle-orm";

const BUYER = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const OTHER = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";

const h = vi.hoisted(() => ({
  db: null as any,
  userId: "",
  sessions: new Map<string, any>(),
  sessionSeq: 0,
  createdParams: [] as any[],
  createError: null as Error | null,
  nextSessionPaid: true,
}));

vi.mock("../../middlewares/require-auth", () => ({
  requireAuth: (req: any, _res: any, next: any) => {
    req.userId = h.userId;
    next();
  },
}));

vi.mock("../admin", () => ({
  requireAdmin: (_req: any, _res: any, next: any) => next(),
}));

vi.mock("@workspace/db", async (importOriginal) => {
  const actual = await importOriginal<any>();
  return { ...actual, get db() { return h.db; } };
});

vi.mock("../../lib/stripe-client", async (importOriginal) => {
  const actual = await importOriginal<any>();
  /* ACCEPTANCE-FAITHFUL at the ui_mode boundary (C-39): only
     Stripe's documented values are accepted; a rejected create
     stores NO session. */
  function validateSessionParams(params: any): void {
    if (params.ui_mode !== undefined && params.ui_mode !== "hosted" && params.ui_mode !== "embedded_page") {
      const err: any = new Error(
        `The ui_mode value '${params.ui_mode}' is no longer supported. Use 'embedded_page' instead.`,
      );
      err.type = "StripeInvalidRequestError";
      err.param = "ui_mode";
      throw err;
    }
    if (params.success_url !== undefined) {
      const err: any = new Error("Hosted URLs are not part of the embedded gear rail double.");
      err.type = "TestDoubleRefusal";
      throw err;
    }
  }
  return {
    ...actual,
    createGuardedStripeClient: () => ({
      checkout: {
        sessions: {
          create: async (params: any) => {
            if (h.createError) throw h.createError;
            validateSessionParams(params);
            h.sessionSeq += 1;
            const id = `cs_test_gear_${h.sessionSeq}`;
            const session = {
              id,
              client_secret: `${id}_secret`,
              payment_status: h.nextSessionPaid ? "paid" : "unpaid",
              payment_intent: `pi_gear_${h.sessionSeq}`,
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
    }),
  };
});

import studioGearRouter, { settleStudioGearSession } from "../studio-gear";
import { createTestDb } from "../../lib/__tests__/test-db";

const DDL = `
CREATE TABLE studio_gear_orders (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id text NOT NULL,
  items jsonb NOT NULL,
  total_cents integer NOT NULL,
  name text NOT NULL,
  email text NOT NULL,
  address text NOT NULL,
  city text NOT NULL,
  state text NOT NULL,
  zip text NOT NULL,
  status text NOT NULL DEFAULT 'received',
  proof_status text NOT NULL DEFAULT 'not_required',
  proof_url text,
  proof_note text,
  paid boolean NOT NULL DEFAULT false,
  test_mode boolean NOT NULL DEFAULT true,
  stripe_session_id text,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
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

async function orderRow(id: string): Promise<any> {
  const r = await h.db.execute(sql`SELECT * FROM studio_gear_orders WHERE id = ${id}`);
  return r.rows[0];
}

async function placeHouseOrder(): Promise<string> {
  const r = await call("POST", "/studio-gear/orders", {
    items: [{ product: "light-bar", variant: "house", option: "standard", qty: 1 }],
    name: "Gear Buyer",
    email: "buyer@example.com",
    address: "1 Studio Way",
    city: "Nashville",
    state: "TN",
    zip: "37201",
  });
  expect(r.status).toBe(201);
  return r.json.order.id as string;
}

beforeAll(async () => {
  const { db, mem } = createTestDb();
  h.db = db;
  /* pg-mem ships no gen_random_uuid — register it like the other
     pg-mem suites do, or the DDL's uuid default kills beforeAll and
     every test in the file reports as skipped. */
  mem.public.registerFunction({
    name: "gen_random_uuid",
    args: [],
    returns: "uuid" as never,
    impure: true,
    implementation: () => randomUUID(),
  });
  mem.public.none(DDL);
  const app = express();
  app.use(express.json());
  app.use("/api", studioGearRouter);
  await new Promise<void>((resolve) => {
    server = app.listen(0, () => {
      base = `http://127.0.0.1:${(server.address() as any).port}/api`;
      resolve();
    });
  });
});

afterAll(async () => {
  delete process.env["STRIPE_SECRET_KEY"];
  await new Promise<void>((resolve) => server.close(() => resolve()));
});

beforeEach(async () => {
  await h.db.execute(sql.raw(`DELETE FROM studio_gear_orders`));
  h.sessions.clear();
  h.createdParams = [];
  h.sessionSeq = 0;
  h.createError = null;
  h.nextSessionPaid = true;
  h.userId = BUYER;
  delete process.env["STRIPE_SECRET_KEY"];
});

describe("mode — ONE server source (the Stripe key mode)", () => {
  it("catalog reports testMode from the key mode: none → true, sk_test → true, sk_live → false", async () => {
    let r = await call("GET", "/studio-gear/catalog");
    expect(r.json.testMode).toBe(true);
    process.env["STRIPE_SECRET_KEY"] = "sk_test_fake";
    r = await call("GET", "/studio-gear/catalog");
    expect(r.json.testMode).toBe(true);
    process.env["STRIPE_SECRET_KEY"] = "sk_live_fake";
    r = await call("GET", "/studio-gear/catalog");
    expect(r.json.testMode).toBe(false);
  });

  it("a placed order's row is stamped with the server-reported mode", async () => {
    const id = await placeHouseOrder();
    const row = await orderRow(id);
    expect(row.test_mode).toBe(true);
  });
});

describe("no key configured — the simulated completion survives (test mode only)", () => {
  it("checkout completes with a test_ session id and never touches Stripe", async () => {
    const id = await placeHouseOrder();
    const r = await call("POST", "/studio-gear/checkout", { orderId: id });
    expect(r.status).toBe(200);
    expect(r.json.mock).toBe(true);
    expect(r.json.testMode).toBe(true);
    expect(r.json.message).toContain("no real payment was taken");
    expect(h.createdParams.length).toBe(0);
    const row = await orderRow(id);
    expect(row.paid).toBe(true);
    expect(String(row.stripe_session_id)).toMatch(/^test_/);
    expect(row.status).toBe("in_production");
  });
});

describe("key configured — the real embedded-session path (in Stripe test mode)", () => {
  beforeEach(() => {
    process.env["STRIPE_SECRET_KEY"] = "sk_test_fake";
  });

  it("checkout creates an embedded_page session, binds it, and does NOT mark the order paid", async () => {
    const id = await placeHouseOrder();
    const r = await call("POST", "/studio-gear/checkout", { orderId: id });
    expect(r.status).toBe(200);
    expect(r.json.mock).toBe(false);
    expect(r.json.testMode).toBe(true); // sk_test_ key: test mode, honestly reported
    expect(r.json.clientSecret).toContain("_secret");
    expect(r.json.uiMode).toBe("embedded_page");
    expect(r.json.checkoutUrl).toBeUndefined();

    const params = h.createdParams[0];
    expect(params.mode).toBe("payment");
    expect(params.ui_mode).toBe("embedded_page");
    expect(params.success_url).toBeUndefined();
    expect(params.line_items[0].price_data.unit_amount).toBe(7900);
    expect(params.metadata).toMatchObject({
      kind: "studio_gear_order",
      studio_gear_order_id: id,
      user_id: BUYER,
      amount_cents: "7900",
    });
    expect(params.return_url).toContain("session_id={CHECKOUT_SESSION_ID}");

    const row = await orderRow(id);
    expect(row.paid).toBe(false);
    expect(row.stripe_session_id).toBe(r.json.sessionId);
    expect(row.status).toBe("received");
  });

  it("verify marks paid exactly once; replay and the webhook-door settle are duplicates", async () => {
    const id = await placeHouseOrder();
    const co = await call("POST", "/studio-gear/checkout", { orderId: id });
    const sessionId = co.json.sessionId as string;

    const v1 = await call("POST", "/studio-gear/verify", { sessionId });
    expect(v1.status).toBe(200);
    expect(v1.json.success).toBe(true);
    expect(v1.json.duplicate).toBe(false);
    expect(v1.json.status).toBe("in_production");
    let row = await orderRow(id);
    expect(row.paid).toBe(true);
    expect(row.test_mode).toBe(true);
    expect(row.stripe_session_id).toBe(sessionId);

    const v2 = await call("POST", "/studio-gear/verify", { sessionId });
    expect(v2.status).toBe(200);
    expect(v2.json.duplicate).toBe(true);

    /* The webhook door runs the same settle — after verify it can
       only ever be a duplicate. */
    const session = h.sessions.get(sessionId);
    const viaWebhook = await settleStudioGearSession(session);
    expect(viaWebhook.httpStatus).toBe(200);
    expect(viaWebhook.duplicate).toBe(true);
    row = await orderRow(id);
    expect(row.paid).toBe(true);
    expect(row.status).toBe("in_production");
  });

  it("the webhook-door settle alone (buyer never returned) marks the order paid", async () => {
    const id = await placeHouseOrder();
    const co = await call("POST", "/studio-gear/checkout", { orderId: id });
    const session = h.sessions.get(co.json.sessionId as string);
    const settled = await settleStudioGearSession(session);
    expect(settled).toMatchObject({ found: true, duplicate: false, httpStatus: 200, status: "in_production" });
    expect((await orderRow(id)).paid).toBe(true);
  });

  it("verify refuses an unpaid session — the order stays unpaid", async () => {
    h.nextSessionPaid = false;
    const id = await placeHouseOrder();
    const co = await call("POST", "/studio-gear/checkout", { orderId: id });
    const v = await call("POST", "/studio-gear/verify", { sessionId: co.json.sessionId });
    expect(v.status).toBe(400);
    expect((await orderRow(id)).paid).toBe(false);
  });

  it("verify refuses another buyer's session", async () => {
    const id = await placeHouseOrder();
    const co = await call("POST", "/studio-gear/checkout", { orderId: id });
    h.userId = OTHER;
    const v = await call("POST", "/studio-gear/verify", { sessionId: co.json.sessionId });
    expect(v.status).toBe(403);
    expect((await orderRow(id)).paid).toBe(false);
  });

  it("the settle refuses a session whose amount doesn't match the order total", async () => {
    const id = await placeHouseOrder();
    const co = await call("POST", "/studio-gear/checkout", { orderId: id });
    const session = { ...h.sessions.get(co.json.sessionId as string), amount_total: 100 };
    const settled = await settleStudioGearSession(session);
    expect(settled.httpStatus).toBe(400);
    expect((await orderRow(id)).paid).toBe(false);
  });

  it("the design-proof gate still refuses before any session exists", async () => {
    const placed = await call("POST", "/studio-gear/orders", {
      items: [{ product: "mic-wrap", variant: "custom", option: "standard", qty: 1, customText: "MY SHOW" }],
      name: "Gear Buyer",
      email: "buyer@example.com",
      address: "1 Studio Way",
      city: "Nashville",
      state: "TN",
      zip: "37201",
    });
    expect(placed.status).toBe(201);
    const r = await call("POST", "/studio-gear/checkout", { orderId: placed.json.order.id });
    expect(r.status).toBe(409);
    expect(r.json.code).toBe("proof_not_approved");
    expect(h.createdParams.length).toBe(0);
    expect((await orderRow(placed.json.order.id)).paid).toBe(false);
  });

  it("provider failure answers house copy and never fake-pays the order", async () => {
    h.createError = new Error("RAW_PROVIDER_LEAK_MARKER_9b1: No such price; a live-mode key was used.");
    const id = await placeHouseOrder();
    const r = await call("POST", "/studio-gear/checkout", { orderId: id });
    expect(r.status).toBe(502);
    expect(r.json.error).toBe("Checkout couldn't start — try again in a moment.");
    expect(r.json.code).toBe("CHECKOUT_SESSION_FAILED");
    expect(JSON.stringify(r.json)).not.toContain("RAW_PROVIDER_LEAK_MARKER_9b1");
    expect(JSON.stringify(r.json)).not.toContain("Stripe");
    const row = await orderRow(id);
    expect(row.paid).toBe(false);
    expect(row.stripe_session_id).toBeNull();
  });
});
