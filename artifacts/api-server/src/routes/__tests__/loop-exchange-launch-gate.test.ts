/**
 * loop-exchange-launch-gate.test.ts — the launch gate (lib/pg-errors
 * schemaFallbackAllowed) proven end-to-end on one member of the
 * missing-schema → empty-success family.
 *
 * Same no-tables world as loop-exchange-premigration.test.ts (its own
 * file: separate module registry), but the posture switch is ARMED
 * (SCHEMA_FALLBACK_STRICT=1):
 *  - DISARMED control first: the public list answers the family's
 *    long-standing empty success, { loops: [] } with a 200.
 *  - ARMED: the very same missing table surfaces as an honest 500 —
 *    the empty success is refused and the error is logged.
 * The gate reads the env at call time, so one process pins both.
 */
import { describe, it, expect, vi, beforeAll, afterAll } from "vitest";
import { randomUUID } from "crypto";
import express from "express";
import type { AddressInfo } from "node:net";
import { newDb, DataType } from "pg-mem";
import { drizzle } from "drizzle-orm/node-postgres";

const h = vi.hoisted(() => ({ db: null as any, userId: "" }));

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

vi.mock("../../lib/rate-limit", () => ({
  publicApiLimiter: (_req: any, _res: any, next: any) => next(),
}));

vi.mock("../../lib/supabase-admin", async (importOriginal) => {
  const actual = await importOriginal<any>().catch(() => ({} as any));
  return { ...actual, addCreditsAtomic: vi.fn(async () => {}) };
});

import loopExchangeRouter from "../loop-exchange";

/* No loop tables — only the neighbours the routes might touch. */
const DDL = `
CREATE TABLE creator_profiles (
  id uuid PRIMARY KEY, user_id uuid NOT NULL, slug text NOT NULL, display_name text NOT NULL
);
CREATE TABLE credit_usage (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL, action text NOT NULL, credits_used integer NOT NULL,
  project_id uuid, team_id uuid, idempotency_key text,
  created_at timestamptz NOT NULL DEFAULT now()
);
`;

function createLoopTestDb() {
  const mem = newDb({ autoCreateForeignKeyIndices: true });
  mem.public.registerFunction({
    name: "gen_random_uuid",
    args: [],
    returns: DataType.uuid,
    impure: true,
    implementation: () => randomUUID(),
  });
  mem.public.none(DDL);
  const pg = mem.adapters.createPg();
  const pool = new pg.Pool();
  const shim = {
    query: async (config: unknown, values?: unknown[]) => {
      let cfg: unknown = config;
      let wantArray = false;
      if (cfg !== null && typeof cfg === "object" && !Array.isArray(cfg)) {
        const { types: _t, rowMode, ...rest } = cfg as Record<string, unknown>;
        wantArray = rowMode === "array";
        cfg = rest;
      }
      const result = (await (pool as any).query(cfg, values)) as any;
      if (wantArray && Array.isArray(result?.rows) && result.rows.length > 0) {
        const names = Object.keys(result.rows[0]);
        return { ...result, rows: result.rows.map((row: any) => names.map((n) => row[n])) };
      }
      return result;
    },
  };
  return drizzle(shim as never);
}

const realFetch = globalThis.fetch;
let server: any; let baseUrl: string;
const ENV_KEY = "SCHEMA_FALLBACK_STRICT";
let savedEnv: string | undefined;

beforeAll(async () => {
  savedEnv = process.env[ENV_KEY];
  delete process.env[ENV_KEY];
  h.db = createLoopTestDb();
  h.userId = randomUUID();
  const app = express();
  app.use(express.json());
  app.use("/api", loopExchangeRouter);
  app.use((err: any, _req: any, res: any, _next: any) => {
    res.status(500).json({ error: "unhandled" });
  });
  server = app.listen(0, "127.0.0.1");
  await new Promise<void>((r) => server.on("listening", r));
  baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}/api`;
});

afterAll(async () => {
  if (savedEnv === undefined) delete process.env[ENV_KEY];
  else process.env[ENV_KEY] = savedEnv;
  await new Promise<void>((r) => server.close(() => r()));
});

async function get(path: string) {
  const r = await realFetch(`${baseUrl}${path}`);
  return { status: r.status, json: (await r.json().catch(() => null)) as any };
}

describe("loop exchange — launch gate postures on a missing table", () => {
  it("DISARMED: the missing table still answers the empty success, flagged pending_setup (D-10)", async () => {
    delete process.env[ENV_KEY];
    const list = await get("/loop-exchange/loops");
    expect(list.status).toBe(200);
    expect(list.json).toEqual({ loops: [], pending_setup: true });
  });

  it("ARMED: the same missing table surfaces as an honest 500, never an empty success", async () => {
    process.env[ENV_KEY] = "1";
    const list = await get("/loop-exchange/loops");
    expect(list.status).toBe(500);
    expect(list.json).not.toEqual({ loops: [] });
    expect(list.json).not.toEqual({ loops: [], pending_setup: true });
  });
});
