/**
 * Builder brand-system STEP 7 — persist the design system on the
 * project (brand-system-scope.md §3 + §5 step 7).
 *
 * POST /api/website-builder/generate + /edit + the project read paths
 * over HTTP against pg-mem, with the header-driven requireAuth mock
 * and a stubbed AI client (no live provider calls). Pins:
 *  (a) a generate with a kit stores the resolved snapshot inside the
 *      brief JSONB on BOTH the project row and the version row, and
 *      the response's seededFrom.designSystem is its summary;
 *  (b) changing the kit after the build does NOT change the project's
 *      persisted snapshot — the build's system is the one kept;
 *  (c) a legacy project (brief written before step 7, no designSystem)
 *      reads back with its exact shape, the read helper returns null,
 *      and nothing is fabricated for it — including across a restore;
 *  (d) normalizeBrief drops a garbage designSystem to absent and
 *      round-trips a valid one; the lib validator/helper agree;
 *  (e) an edit with no brand answers inherits the snapshot untouched;
 *  (f) an edit WITH new brand answers re-resolves and stores the new
 *      snapshot (palette/logo/fonts from the kit stay; the answered
 *      fields move).
 */
import { describe, it, expect, vi, beforeEach, beforeAll, afterAll } from "vitest";
import { randomUUID } from "crypto";
import express from "express";
import type { AddressInfo } from "node:net";
import { sql } from "drizzle-orm";
import { DataType } from "pg-mem";

const testState = vi.hoisted(() => ({
  db: null as any,
  aiFiles: {} as Record<string, string>,
  chargeCalls: [] as Array<{ userId: string; amount: number; action?: string }>,
  refundCalls: [] as Array<{ userId: string; amount: number }>,
}));

vi.mock("../../middlewares/require-auth", () => ({
  requireAuth: (req: any, res: any, next: any) => {
    const u = req.headers["x-test-user"];
    if (!u) { res.status(401).json({ error: "unauthorized" }); return; }
    req.userId = String(u); next();
  },
}));

vi.mock("@workspace/db", async (importOriginal) => {
  const actual = await importOriginal<any>();
  return { ...actual, get db() { return testState.db; } };
});

vi.mock("../../lib/rate-limit", () => ({ publicApiLimiter: (_q: any, _s: any, n: any) => n() }));

vi.mock("../../lib/ai-clients", () => ({
  getOpenAI: () => ({
    chat: {
      completions: {
        create: async () => ({
          choices: [{ message: { content: JSON.stringify(testState.aiFiles) } }],
        }),
      },
    },
  }),
  getTextModel: () => "test-model",
  LOW_REASONING_PARAMS: { reasoning_effort: "low" },
}));

vi.mock("../../lib/credits", () => {
  class OutOfCreditsError extends Error {}
  return {
    OutOfCreditsError,
    buildChargeIdempotencyKey: (scope: string, userId: string, clientKey: unknown, intent: unknown) =>
      typeof clientKey === "string" && clientKey.trim().length >= 8
        ? `${scope}:${userId}:client:${clientKey.trim()}`
        : `${scope}:${userId}:${JSON.stringify(intent)}`,
    voidChargeIdempotencyKey: async (_key: string) => true,
    chargeCredits: vi.fn(async (userId: string, amount: number, opts?: { action?: string }) => {
      testState.chargeCalls.push({ userId, amount, action: opts?.action });
    }),
    refundCredits: vi.fn(async (userId: string, amount: number) => {
      testState.refundCalls.push({ userId, amount });
    }),
  };
});

import websiteBuilderRouter, { normalizeBrief } from "../generate/website-builder";
import {
  designSystemFromBrief,
  normalizeDesignSystem,
  summarizeDesignSystem,
  type DesignSystem,
} from "../../lib/website-builder-design-system";
import { createTestDb } from "../../lib/__tests__/test-db";
import { __resetCa6ReplayCache } from "../generate/ca6-replay-guard";

const DDL = `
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
`;

const SITE_V1: Record<string, string> = {
  "index.html": "<!doctype html>\n<html><head><link rel=\"stylesheet\" href=\"styles.css\"></head><body><h1>Nova Reign</h1></body></html>",
  "styles.css": "body { background: #0B0B0F; color: #D4AF37; }",
  "script.js": "console.log('v1');",
  "README.md": "# Nova site\n",
};
const SITE_V2: Record<string, string> = {
  ...SITE_V1,
  "index.html": "<!doctype html>\n<html><head><link rel=\"stylesheet\" href=\"styles.css\"></head><body><h1>DARKER HERO</h1></body></html>",
};

const OWNER = randomUUID();
const PROFILE_ID = randomUUID();

const KIT_V1 = {
  brandName: "Nova Reign",
  vibe: "royal, cinematic",
  industry: "music",
  colors: [
    { hex: "#D4AF37", name: "Royal Gold", role: "primary" },
    { hex: "#0B0B0F", name: "Midnight", role: "background" },
  ],
  fonts: [{ heading: "Cinzel", body: "Inter", usage: "headings/body" }],
  logoPrompt: "a crown",
  taglines: ["Crowned in gold."],
  selectedTagline: "Crowned in gold.",
  logoUrl: "https://cdn.example.com/nova/logo.png",
  bioLines: ["Atlanta-born. Crown-wearing."],
  pressFacts: ["Sold out The Loft in 2025"],
  generatedAt: "2026-01-01T00:00:00.000Z",
  updatedAt: "2026-01-01T00:00:00.000Z",
};

/* The same member, a month later: a completely different kit. */
const KIT_V2 = {
  ...KIT_V1,
  brandName: "Nova Reign",
  vibe: "soft and pastel",
  colors: [{ hex: "#F7E7CE", name: "Cream", role: "primary" }],
  fonts: [{ heading: "Quicksand", body: "Nunito", usage: "everything" }],
  logoUrl: "https://cdn.example.com/nova/new-logo.png",
  selectedTagline: "A softer reign.",
  taglines: ["A softer reign."],
};

/* The exact system a generate must resolve + persist for KIT_V1 with
   the brief answers in GENERATE_BODY (brief imagery/avoid win; the
   kit holds neither). */
const EXPECTED_SYSTEM: DesignSystem = {
  palette: [
    { hex: "#D4AF37", name: "Royal Gold", role: "primary" },
    { hex: "#0B0B0F", name: "Midnight", role: "background" },
  ],
  paletteNote: null,
  typography: { heading: "Cinzel", body: "Inter", usage: "headings/body", fontPairIndex: 0 },
  logo: { url: "https://cdn.example.com/nova/logo.png", source: "kit" },
  logoCandidate: null,
  brandName: "Nova Reign",
  tagline: "Crowned in gold.",
  voice: { vibe: "royal, cinematic", bioLines: ["Atlanta-born. Crown-wearing."], source: "kit" },
  imageryStyle: "minimal, lots of empty space",
  avoidList: "no purple gradients, no autoplay",
  layoutDensity: "big-hero",
};

const GENERATE_BODY = {
  template: "artist-site",
  businessName: "Nova Reign",
  description: "Homepage for my music — latest single up front, videos, store, and my upcoming shows.",
  imageryStyle: "minimal, lots of empty space",
  avoidList: "no purple gradients, no autoplay",
  layoutDensity: "big-hero",
};

const realFetch = globalThis.fetch;
let server: any;
let baseUrl: string;

beforeAll(async () => {
  const app = express();
  app.use(express.json());
  app.use((req: any, _res: any, next: any) => { req.log = { error: () => {}, info: () => {} }; next(); });
  app.use("/api/website-builder", websiteBuilderRouter);
  server = app.listen(0, "127.0.0.1");
  await new Promise<void>((r) => server.on("listening", r));
  baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});
afterAll(async () => { await new Promise<void>((r) => server.close(() => r())); });

beforeEach(() => {
  __resetCa6ReplayCache();
  const { db, mem } = createTestDb();
  mem.public.registerFunction({ name: "gen_random_uuid", returns: DataType.uuid, implementation: () => randomUUID() });
  mem.public.none(DDL);
  testState.db = db;
  testState.aiFiles = SITE_V1;
  testState.chargeCalls = [];
  testState.refundCalls = [];
});

async function req(user: string, method: string, path: string, body?: unknown) {
  const r = await realFetch(`${baseUrl}${path}`, {
    method,
    headers: { "Content-Type": "application/json", "x-test-user": user },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  return { status: r.status, json: (await r.json().catch(() => ({}))) as any };
}

async function seedKit(kit: unknown) {
  await testState.db.execute(sql`
    INSERT INTO creator_profiles (id, user_id, display_name, bio, vertical, avatar_url, social_links, theme_config)
    VALUES (${PROFILE_ID}, ${OWNER}, 'Nova Reign', 'Hip-hop artist from Atlanta.', 'music',
      'https://cdn.example.com/nova/avatar.jpg', '{}'::jsonb,
      ${JSON.stringify({ brandKit: kit })}::jsonb)
  `);
}

async function generateWithKit() {
  await seedKit(KIT_V1);
  const gen = await req(OWNER, "POST", "/api/website-builder/generate", {
    ...GENERATE_BODY,
    clientRef: "step7-build-1",
  });
  expect(gen.status).toBe(200);
  return gen;
}

describe("step 7 — persist the design system on the project", () => {
  it("(a) generate with a kit stores the resolved snapshot on project AND version brief; seededFrom carries its summary", async () => {
    const gen = await generateWithKit();
    const projectId = gen.json.projectId as string;

    expect(gen.json.seededFrom.designSystem).toEqual(summarizeDesignSystem(EXPECTED_SYSTEM));
    expect(gen.json.seededFrom).toMatchObject({ profile: true, brandKit: true });

    const v1 = await req(OWNER, "GET", `/api/website-builder/projects/${projectId}/versions/1`);
    expect(v1.status).toBe(200);
    expect(v1.json.brief.designSystem).toEqual(EXPECTED_SYSTEM);

    const detail = await req(OWNER, "GET", `/api/website-builder/projects/${projectId}`);
    expect(detail.status).toBe(200);
    expect(detail.json.project.brief.designSystem).toEqual(EXPECTED_SYSTEM);
    /* Project brief mirrors the head version's brief — snapshot included. */
    expect(detail.json.project.brief).toEqual(v1.json.brief);
    /* The read helper extracts exactly what was stored. */
    expect(designSystemFromBrief(detail.json.project.brief)).toEqual(EXPECTED_SYSTEM);
  });

  it("(b) the kit changing after the build leaves the persisted snapshot unchanged", async () => {
    const gen = await generateWithKit();
    const projectId = gen.json.projectId as string;

    /* The member redoes their whole brand kit after the build. */
    await testState.db.execute(sql`
      UPDATE creator_profiles
      SET theme_config = ${JSON.stringify({ brandKit: KIT_V2 })}::jsonb
      WHERE user_id = ${OWNER}
    `);

    const detail = await req(OWNER, "GET", `/api/website-builder/projects/${projectId}`);
    expect(detail.json.project.brief.designSystem).toEqual(EXPECTED_SYSTEM);
    const v1 = await req(OWNER, "GET", `/api/website-builder/projects/${projectId}/versions/1`);
    expect(v1.json.brief.designSystem).toEqual(EXPECTED_SYSTEM);
    /* A fresh resolve against today's kit WOULD differ — the snapshot
       is the build's system, not a live re-read. */
    expect(detail.json.project.brief.designSystem.palette[0].hex).toBe("#D4AF37");
    expect(detail.json.project.brief.designSystem.logo.url).toBe("https://cdn.example.com/nova/logo.png");
  });

  it("(c) a legacy project (brief without designSystem) reads with its exact shape; helper returns null; restore fabricates nothing", async () => {
    const projectId = randomUUID();
    const legacyBrief = { description: "An old build.", style: "dark luxury", colorScheme: "black and gold" };
    await testState.db.execute(sql`
      INSERT INTO website_builder_projects (id, user_id, client_ref, name, template, brief)
      VALUES (${projectId}, ${OWNER}, NULL, 'Legacy Site', 'artist-site', ${JSON.stringify(legacyBrief)}::jsonb)
    `);
    await testState.db.execute(sql`
      INSERT INTO website_builder_versions (id, project_id, version, source, note, brief, files, file_count)
      VALUES (${randomUUID()}, ${projectId}, 1, 'generate', NULL, ${JSON.stringify(legacyBrief)}::jsonb,
        ${JSON.stringify(SITE_V1)}::jsonb, ${Object.keys(SITE_V1).length})
    `);

    const detail = await req(OWNER, "GET", `/api/website-builder/projects/${projectId}`);
    expect(detail.status).toBe(200);
    expect(detail.json.project.brief).toEqual(legacyBrief);
    expect(detail.json.project.brief).not.toHaveProperty("designSystem");
    expect(designSystemFromBrief(detail.json.project.brief)).toBeNull();

    const v1 = await req(OWNER, "GET", `/api/website-builder/projects/${projectId}/versions/1`);
    expect(v1.json.brief).toEqual(legacyBrief);

    const restore = await req(OWNER, "POST", `/api/website-builder/projects/${projectId}/versions/1/restore`);
    expect(restore.status).toBe(200);
    expect(restore.json.brief).toEqual(legacyBrief);
    expect(restore.json.brief).not.toHaveProperty("designSystem");
  });

  it("(e) an edit with no brand answers keeps the SAME snapshot on the new version and the project brief", async () => {
    const gen = await generateWithKit();
    const projectId = gen.json.projectId as string;
    const v1 = await req(OWNER, "GET", `/api/website-builder/projects/${projectId}/versions/1`);

    testState.aiFiles = SITE_V2;
    const edit = await req(OWNER, "POST", "/api/website-builder/edit", {
      template: GENERATE_BODY.template,
      businessName: GENERATE_BODY.businessName,
      currentFiles: SITE_V1,
      editRequest: "Make the hero darker",
      projectId,
    });
    expect(edit.status).toBe(200);
    expect(edit.json.version).toBe(2);

    const v2 = await req(OWNER, "GET", `/api/website-builder/projects/${projectId}/versions/2`);
    expect(v2.json.brief).toEqual(v1.json.brief);
    expect(v2.json.brief.designSystem).toEqual(EXPECTED_SYSTEM);
    const detail = await req(OWNER, "GET", `/api/website-builder/projects/${projectId}`);
    expect(detail.json.project.brief.designSystem).toEqual(EXPECTED_SYSTEM);
  });

  it("(f) an edit WITH new brand answers re-resolves and stores the new snapshot", async () => {
    const gen = await generateWithKit();
    const projectId = gen.json.projectId as string;

    testState.aiFiles = SITE_V2;
    const edit = await req(OWNER, "POST", "/api/website-builder/edit", {
      template: GENERATE_BODY.template,
      businessName: GENERATE_BODY.businessName,
      currentFiles: SITE_V1,
      editRequest: "Make the hero darker",
      projectId,
      avoidList: "no gradients at all",
      layoutDensity: "compact",
    });
    expect(edit.status).toBe(200);

    const v2 = await req(OWNER, "GET", `/api/website-builder/projects/${projectId}/versions/2`);
    expect(v2.json.brief.avoidList).toBe("no gradients at all");
    expect(v2.json.brief.layoutDensity).toBe("compact");
    expect(v2.json.brief.designSystem).toEqual({
      ...EXPECTED_SYSTEM,
      avoidList: "no gradients at all",
      layoutDensity: "compact",
    });
    /* The unanswered fields re-resolve from the same kit + merged
       brief — palette, fonts, logo, imagery are unchanged. */
    expect(v2.json.brief.designSystem.palette).toEqual(EXPECTED_SYSTEM.palette);
    expect(v2.json.brief.designSystem.typography).toEqual(EXPECTED_SYSTEM.typography);
  });
});

describe("step 7 — normalizeBrief / design-system shape validation (d)", () => {
  const BASE = { description: "d", style: "s", colorScheme: "c" };

  it("round-trips a valid snapshot exactly", () => {
    const brief = normalizeBrief({ ...BASE, designSystem: EXPECTED_SYSTEM });
    expect(brief.designSystem).toEqual(EXPECTED_SYSTEM);
    expect(designSystemFromBrief(brief)).toEqual(EXPECTED_SYSTEM);
    /* The brief may also arrive as a JSON string (some drivers). */
    expect(designSystemFromBrief(JSON.stringify({ designSystem: EXPECTED_SYSTEM }))).toEqual(EXPECTED_SYSTEM);
  });

  it("drops garbage designSystem values to absent — never a crash, never a partial snapshot", () => {
    const garbage: unknown[] = [
      "nope",
      42,
      [],
      { palette: [] }, // partial: missing top-level keys
      { ...EXPECTED_SYSTEM, palette: "red" },
      { ...EXPECTED_SYSTEM, typography: { heading: 7, body: "Inter", usage: "", fontPairIndex: 0 } },
      { ...EXPECTED_SYSTEM, logo: { url: "https://x.example/l.png", source: "profile-avatar" } },
      { ...EXPECTED_SYSTEM, layoutDensity: "sprawling" },
      { ...EXPECTED_SYSTEM, voice: { vibe: "x", bioLines: [1], source: "kit" } },
    ];
    for (const g of garbage) {
      const brief = normalizeBrief({ ...BASE, designSystem: g });
      expect(brief).toEqual(BASE);
      expect(brief).not.toHaveProperty("designSystem");
      expect(normalizeDesignSystem(g)).toBeNull();
      expect(designSystemFromBrief({ designSystem: g })).toBeNull();
    }
  });

  it("absent stays absent, and unknown extra keys are stripped from a valid snapshot", () => {
    expect(normalizeBrief(BASE)).toEqual(BASE);
    expect(normalizeBrief(BASE)).not.toHaveProperty("designSystem");
    expect(designSystemFromBrief(BASE)).toBeNull();
    expect(designSystemFromBrief(null)).toBeNull();
    expect(designSystemFromBrief("not json")).toBeNull();

    const withExtra = { ...EXPECTED_SYSTEM, futureField: "surprise" };
    expect(normalizeDesignSystem(withExtra)).toEqual(EXPECTED_SYSTEM);
  });
});
