/**
 * Builder brand-system STEP 2 — prompt assembly v2 (brand-system-scope
 * §4 Layer 1, §5 step 2).
 *
 * POST /api/website-builder/generate + /edit over HTTP against pg-mem,
 * with the OpenAI client stubbed to CAPTURE the exact prompts (the
 * website-builder-seed suite's pattern — no live provider calls):
 *  (a) a generate with a full kit produces a prompt carrying the
 *      DESIGN SYSTEM block: palette hexes as named CSS variables, the
 *      member's PICKED font pair as the only permitted fonts, the logo
 *      as the header image, and the avoid-list as HARD PROHIBITIONS;
 *  (b) SYSTEM_PROMPT no longer contains "dark, premium" — the design
 *      bar is brand-derived (a light brand builds a light site);
 *  (c) an edit on a project with brief answers produces a prompt
 *      carrying the SAME design-system block (the drift gap is closed);
 *  (d) a member with no kit and no answers still generates — the
 *      prompt carries the honest degraded block and no tokens.
 * Plus pure renderer pins: an unconfirmed profile photo is never the
 * logo, and a paletteNote is direction, not tokens.
 */
import { describe, it, expect, vi, beforeEach, beforeAll, afterAll } from "vitest";
import { randomUUID } from "crypto";
import express from "express";
import type { AddressInfo } from "node:net";
import { sql } from "drizzle-orm";
import { DataType } from "pg-mem";

const testState = vi.hoisted(() => ({
  db: null as any,
  chargeCalls: [] as Array<{ userId: string; amount: number }>,
  refundCalls: [] as Array<{ userId: string; amount: number }>,
  lastCompletionArgs: null as any,
}));

vi.mock("../../middlewares/require-auth", () => ({
  requireAuth: (req: any, res: any, next: any) => {
    const u = req.headers["x-test-user"];
    if (!u) {
      res.status(401).json({ error: "unauthorized" });
      return;
    }
    req.userId = String(u);
    next();
  },
}));

vi.mock("../../lib/credits", () => ({
  OutOfCreditsError: class OutOfCreditsError extends Error {},
  buildChargeIdempotencyKey: (scope: string, userId: string, clientKey: unknown, intent: unknown) =>
    typeof clientKey === "string" && clientKey.trim().length >= 8
      ? `${scope}:${userId}:client:${clientKey.trim()}`
      : `${scope}:${userId}:${JSON.stringify(intent)}`,
  voidChargeIdempotencyKey: async (_key: string) => true,
  chargeCredits: vi.fn(async (userId: string, amount: number) => {
    testState.chargeCalls.push({ userId, amount });
    return 0;
  }),
  refundCredits: vi.fn(async (userId: string, amount: number) => {
    testState.refundCalls.push({ userId, amount });
  }),
}));

const FIXTURE_SITE = JSON.stringify({
  "index.html": "<!doctype html><html><head></head><body>Nova</body></html>",
  "about.html": "<!doctype html><html><body>About</body></html>",
  "styles.css": "body { background: #000; }",
  "script.js": "",
  "README.md": "# Site\n\n## Placeholders to replace\n- none",
});

vi.mock("../../lib/ai-clients", () => ({
  getTextModel: () => "gpt-test",
  LOW_REASONING_PARAMS: { reasoning_effort: "low" },
  getOpenAI: () => ({
    chat: {
      completions: {
        create: vi.fn(async (args: any) => {
          testState.lastCompletionArgs = args;
          return { choices: [{ message: { content: FIXTURE_SITE } }] };
        }),
      },
    },
  }),
}));

vi.mock("../../lib/rate-limit", () => ({
  publicApiLimiter: (_q: any, _s: any, n: any) => n(),
}));

vi.mock("@workspace/db", async (importOriginal) => {
  const actual = await importOriginal<any>();
  return { ...actual, get db() { return testState.db; } };
});

import websiteBuilderRouter, { SYSTEM_PROMPT } from "../generate/website-builder";
import { createTestDb } from "../../lib/__tests__/test-db";
import { __resetCa6ReplayCache } from "../generate/ca6-replay-guard";
import {
  resolveDesignSystem,
  buildDesignSystemContext,
} from "../../lib/website-builder-design-system";

const DDL = `
CREATE TABLE creator_profiles (
  id uuid PRIMARY KEY, user_id uuid NOT NULL, display_name text NOT NULL,
  bio text NOT NULL DEFAULT '', vertical text NOT NULL DEFAULT 'music',
  avatar_url text, banner_url text,
  social_links jsonb NOT NULL DEFAULT '{}', theme_config jsonb NOT NULL DEFAULT '{}'
);
CREATE TABLE songs (
  id uuid PRIMARY KEY, user_id uuid NOT NULL, title text NOT NULL,
  genre text, cover_art_url text, created_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE generated_clips (
  id uuid PRIMARY KEY, user_id uuid NOT NULL, title text,
  thumbnail_url text, video_url text, status text NOT NULL DEFAULT 'completed',
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE store_products (
  id uuid PRIMARY KEY, profile_id uuid NOT NULL, kind text NOT NULL,
  title text NOT NULL, description text NOT NULL DEFAULT '',
  price_cents integer NOT NULL, is_active boolean NOT NULL DEFAULT true,
  created_at timestamptz NOT NULL DEFAULT now()
, affiliate_enabled boolean NOT NULL DEFAULT false, affiliate_commission_bps integer, media_alt_texts jsonb NOT NULL DEFAULT '[]', gift_card_denominations_cents jsonb, bump_product_id uuid, bump_percent_off integer NOT NULL DEFAULT 0);
CREATE TABLE tour_dates (
  id uuid PRIMARY KEY, user_id uuid NOT NULL, city text NOT NULL,
  venue text NOT NULL, show_date timestamptz NOT NULL, notes text,
  status text NOT NULL DEFAULT 'upcoming', created_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE website_builder_projects (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id UUID NOT NULL,
  client_ref TEXT,
  name TEXT NOT NULL,
  template TEXT NOT NULL,
  brief JSONB NOT NULL DEFAULT '{}'::jsonb,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX website_builder_projects_client_ref_idx
  ON website_builder_projects (user_id, client_ref);
CREATE INDEX website_builder_projects_user_idx
  ON website_builder_projects (user_id, updated_at DESC);
CREATE TABLE website_builder_versions (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  project_id UUID NOT NULL REFERENCES website_builder_projects(id) ON DELETE CASCADE,
  version INTEGER NOT NULL,
  source TEXT NOT NULL CHECK (source IN ('generate', 'regenerate', 'edit', 'restore', 'save')),
  note TEXT,
  brief JSONB NOT NULL DEFAULT '{}'::jsonb,
  files JSONB NOT NULL,
  file_count INTEGER NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX website_builder_versions_project_version_idx
  ON website_builder_versions (project_id, version);
`;

const OWNER_A = randomUUID();
const OWNER_EMPTY = randomUUID();
const PROFILE_A = randomUUID();

const realFetch = globalThis.fetch;
let server: any;
let baseUrl: string;

beforeAll(async () => {
  const app = express();
  app.use(express.json());
  app.use((req: any, _res: any, next: any) => {
    req.log = { error: () => {}, info: () => {} };
    next();
  });
  app.use("/api/website-builder", websiteBuilderRouter);
  server = app.listen(0, "127.0.0.1");
  await new Promise<void>((r) => server.on("listening", r));
  baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}/api/website-builder`;
});

afterAll(async () => {
  await new Promise<void>((r) => server.close(() => r()));
});

beforeEach(() => {
  __resetCa6ReplayCache();
  const { db, mem } = createTestDb();
  mem.public.registerFunction({
    name: "gen_random_uuid",
    returns: DataType.uuid,
    implementation: () => randomUUID(),
  });
  mem.public.none(DDL);
  testState.db = db;
  testState.chargeCalls = [];
  testState.refundCalls = [];
  testState.lastCompletionArgs = null;
});

async function seedOwnerA() {
  const db = testState.db;
  const brandKit = {
    brandName: "Nova Reign",
    vibe: "royal, cinematic",
    industry: "music",
    colors: [
      { hex: "#D4AF37", name: "Royal Gold", role: "primary" },
      { hex: "#F5D67B", name: "Crown Light", role: "accent" },
      { hex: "#0B0B0F", name: "Midnight", role: "background" },
    ],
    fonts: [
      { heading: "Cinzel", body: "Inter", usage: "Default" },
      { heading: "Playfair Display", body: "Source Sans", usage: "Editorial" },
    ],
    logoPrompt: "a crown",
    taglines: ["Crowned in gold."],
    selectedTagline: "Crowned in gold.",
    logoUrl: "https://cdn.example.com/nova/logo.png",
    bioLines: ["Atlanta-born. Crown-wearing."],
    pressFacts: ["Sold out The Loft in 2025"],
    generatedAt: "2026-01-01T00:00:00.000Z",
    updatedAt: "2026-01-01T00:00:00.000Z",
  };
  await db.execute(sql`
    INSERT INTO creator_profiles (id, user_id, display_name, bio, vertical, avatar_url, social_links, theme_config)
    VALUES (${PROFILE_A}, ${OWNER_A}, 'Nova Reign', 'Hip-hop artist from Atlanta.', 'music',
      'https://cdn.example.com/nova/avatar.jpg',
      ${JSON.stringify({ youtube: "https://youtube.com/@novareign" })}::jsonb,
      ${JSON.stringify({ brandKit })}::jsonb)
  `);
}

async function post(user: string, path: string, body: unknown) {
  const r = await realFetch(`${baseUrl}${path}`, {
    method: "POST",
    headers: { "Content-Type": "application/json", "x-test-user": user },
    body: JSON.stringify(body),
  });
  return { status: r.status, json: (await r.json().catch(() => ({}))) as any };
}

const GENERATE_BODY = {
  template: "artist-site",
  businessName: "Nova Reign",
  description: "Homepage for my music — latest single up front, videos, store, and my upcoming shows.",
  style: "royal and cinematic",
  colorScheme: "gold on midnight",
  avoidList: "no purple gradients, no autoplay",
  imageryStyle: "photo-forward, real artwork only",
  layoutDensity: "balanced",
  fontPairIndex: 1,
};

function promptParts() {
  const args = testState.lastCompletionArgs;
  expect(args).toBeTruthy();
  const system = args.messages.find((m: any) => m.role === "system")?.content as string;
  const user = args.messages.find((m: any) => m.role === "user")?.content as string;
  return { system, user };
}

/** The DESIGN SYSTEM block's binding tokens, shared by (a) and (c). */
function expectDesignSystemBlock(user: string) {
  expect(user).toContain("DESIGN SYSTEM");
  /* Palette as named CSS variables, hexes verbatim. */
  expect(user).toContain("--brand-primary: #D4AF37");
  expect(user).toContain("--brand-accent: #F5D67B");
  expect(user).toContain("--brand-background: #0B0B0F");
  expect(user).toContain("styles.css MUST define");
  expect(user).toContain("no color outside this palette");
  /* The member's PICKED pair (index 1), as the only permitted fonts. */
  expect(user).toContain('Headings: "Playfair Display"');
  expect(user).toContain('Body: "Source Sans"');
  expect(user).toContain("ONLY permitted font-family");
  /* The logo as the header image, never redrawn. */
  expect(user).toContain("https://cdn.example.com/nova/logo.png");
  expect(user).toContain("never draw, redraw, or substitute");
  /* Imagery rule + avoid-list as hard prohibitions. */
  expect(user).toContain("Imagery rule: photo-forward, real artwork only");
  expect(user).toContain("HARD PROHIBITIONS");
  expect(user).toContain("no purple gradients");
  expect(user).toContain("no autoplay");
}

describe("step 2 — (a) generate carries the DESIGN SYSTEM block", () => {
  it("full kit + brief answers → tokens, picked fonts, logo, prohibitions in the captured prompt", async () => {
    await seedOwnerA();
    const r = await post(OWNER_A, "/generate", GENERATE_BODY);
    expect(r.status).toBe(200);
    expect(testState.chargeCalls).toEqual([{ userId: OWNER_A, amount: 3000 }]);
    const { user } = promptParts();
    expectDesignSystemBlock(user);
    expect(user).toContain("Layout density: balanced");
  });
});

describe("step 2 — (b) the design bar is brand-derived", () => {
  it("SYSTEM_PROMPT no longer contains 'dark, premium' and sets the look from the design system", () => {
    expect(SYSTEM_PROMPT).not.toContain("dark, premium");
    expect(SYSTEM_PROMPT).toContain("the look is set by the DESIGN SYSTEM");
    expect(SYSTEM_PROMPT).toContain("A light brand builds a light site");
    /* The quality bar survives the swap. */
    expect(SYSTEM_PROMPT).toContain("$2,000 custom site");
    expect(SYSTEM_PROMPT).toContain("Generous whitespace".toLowerCase());
  });

  it("the captured system prompt on a live generate matches", async () => {
    await seedOwnerA();
    const r = await post(OWNER_A, "/generate", GENERATE_BODY);
    expect(r.status).toBe(200);
    const { system } = promptParts();
    expect(system).not.toContain("dark, premium");
    expect(system).toContain("A light brand builds a light site");
  });
});

describe("step 2 — (c) edit re-anchors to the same design system", () => {
  it("an edit on a project with brief answers carries the same DESIGN SYSTEM block", async () => {
    await seedOwnerA();
    const gen = await post(OWNER_A, "/generate", { ...GENERATE_BODY, clientRef: "step2-edit" });
    expect(gen.status).toBe(200);
    const projectId = gen.json.projectId as string;
    expect(projectId).toBeTruthy();

    testState.lastCompletionArgs = null;
    const edit = await post(OWNER_A, "/edit", {
      template: "artist-site",
      businessName: "Nova Reign",
      currentFiles: { "index.html": "<html></html>", "styles.css": "body{}" },
      editRequest: "Make the hero darker",
      projectId,
    });
    expect(edit.status).toBe(200);
    expect(testState.chargeCalls).toEqual([
      { userId: OWNER_A, amount: 3000 },
      { userId: OWNER_A, amount: 200 },
    ]);
    const { system, user } = promptParts();
    expect(system).not.toContain("dark, premium");
    expectDesignSystemBlock(user);
    /* The edit is told it may darken WITHIN the system, not leave it. */
    expect(user).toContain("stay INSIDE the design system");
    expect(user).toContain("Make the hero darker");
  });
});

describe("step 2 — (d) no kit, no answers: honest degraded block, still generates", () => {
  it("an empty member builds with the degraded note and no imposed tokens", async () => {
    const r = await post(OWNER_EMPTY, "/generate", {
      template: "artist-site",
      businessName: "Brand New",
      description: "Homepage for my music — latest single up front, videos, store, and my upcoming shows.",
    });
    expect(r.status).toBe(200);
    /* Step 7's merge added the design-system summary to seededFrom:
       for an empty member it is the honest all-absent summary of the
       build-time brand (name only, from the brief). */
    expect(r.json.seededFrom).toEqual({
      profile: false,
      brandKit: false,
      songs: 0,
      videos: 0,
      products: 0,
      shows: 0,
      designSystem: {
        brandName: "Brand New",
        fontPair: null,
        label: "0 colors · no font pair · no logo",
        layoutDensity: null,
        logoCandidatePresent: false,
        logoPresent: false,
        paletteCount: 0,
      },
    });
    const { user } = promptParts();
    expect(user).toContain("DESIGN SYSTEM");
    expect(user).toContain("NO SAVED BRAND TOKENS WERE RESOLVED");
    expect(user).toContain("text wordmark");
    expect(user).toContain("do not claim any palette, font, or logo");
    /* No token table was imposed on a member who has no brand. */
    expect(user).not.toContain("--brand-primary:");
    expect(user).not.toContain(":root {");
  });
});

describe("step 2 — renderer pins (pure)", () => {
  it("an unconfirmed profile photo is never rendered as the logo", () => {
    const resolved = resolveDesignSystem({
      profile: { avatarUrl: "https://cdn.example.com/nova/avatar.jpg" },
      brandKit: null,
      brief: { businessName: "Nova Reign" },
    });
    const block = buildDesignSystemContext(resolved);
    expect(block).toContain("NOT a logo");
    expect(block).toContain("do NOT use it as the logo");
    expect(block).toContain("text wordmark");
  });

  it("a paletteNote is direction, not tokens — no CSS variable is minted from prose", () => {
    const resolved = resolveDesignSystem({
      profile: null,
      brandKit: null,
      brief: { colorScheme: "sunset oranges and deep teal", businessName: "Typed Name" },
    });
    const block = buildDesignSystemContext(resolved);
    expect(block).toContain("sunset oranges and deep teal");
    expect(block).toContain("NOT tokens");
    expect(block).not.toContain("--brand-");
  });

  it("an empty resolution degrades to the honest note, never empty tokens", () => {
    const block = buildDesignSystemContext(resolveDesignSystem({ seed: null, brief: {} }));
    expect(block).toContain("NO SAVED BRAND TOKENS WERE RESOLVED");
    expect(block).not.toContain(":root {");
    expect(block).not.toContain("--brand-");
  });
});
