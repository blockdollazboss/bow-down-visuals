/**
 * Builder brand-system STEP 6 — brand checker + in-charge repair
 * (brand-system-scope §4 Layer 3, §5 step 6, §6).
 *
 * Two halves:
 *  - Pure checker units for lib/website-builder-brand-check:
 *    deterministic, no AI — palette/derived-neutral colors, the font
 *    pair, the header logo, avoid-list terms + the gradient pattern
 *    ban, the nothing-resolved trivial pass, garbage-in safety.
 *  - POST /api/website-builder/generate over HTTP against pg-mem
 *    with a QUEUE-based model fake (no live provider calls): a clean
 *    first pass makes no second call; a violating build spends
 *    exactly ONE repair call inside the same single 3,000 charge and
 *    delivers/saves the repaired files; a still-violating repair is
 *    delivered anyway with brandCheck failed and the remaining
 *    violations named; a throwing repair delivers the ORIGINAL
 *    files and the build still succeeds; a replay never re-runs
 *    the repair; a member with nothing resolved gets "skipped".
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
  modelQueue: [] as Array<string | Error>,
  modelCalls: [] as any[],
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

vi.mock("../../lib/ai-clients", () => ({
  getTextModel: () => "gpt-test",
  LOW_REASONING_PARAMS: { reasoning_effort: "low" },
  getOpenAI: () => ({
    chat: {
      completions: {
        create: vi.fn(async (args: any) => {
          testState.modelCalls.push(args);
          const next = testState.modelQueue.shift();
          if (next === undefined) throw new Error("unexpected model call — queue empty");
          if (next instanceof Error) throw next;
          return { choices: [{ message: { content: next } }] };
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

import websiteBuilderRouter from "../generate/website-builder";
import { createTestDb } from "../../lib/__tests__/test-db";
import { __resetCa6ReplayCache } from "../generate/ca6-replay-guard";
import { checkBrandCompliance } from "../../lib/website-builder-brand-check";
import type { DesignSystem } from "../../lib/website-builder-design-system";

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

const OWNER = randomUUID();
const OWNER_EMPTY = randomUUID();
const PROFILE_ID = randomUUID();
const LOGO_URL = "https://cdn.example.com/nova/logo.png";

const KIT = {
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
  logoUrl: LOGO_URL,
  bioLines: ["Atlanta-born. Crown-wearing."],
  pressFacts: ["Sold out The Loft in 2025"],
  generatedAt: "2026-01-01T00:00:00.000Z",
  updatedAt: "2026-01-01T00:00:00.000Z",
};

const CLEAN_SITE: Record<string, string> = {
  "index.html": `<!doctype html><html><head><link rel="stylesheet" href="styles.css"></head><body><header class="site-header"><img src="${LOGO_URL}" alt="Nova Reign logo"></header><h1>Nova Reign</h1></body></html>`,
  "about.html": "<!doctype html><html><body>About Nova</body></html>",
  "styles.css":
    ":root { --brand-primary: #D4AF37; } body { background: #0B0B0F; color: #FFFFFF; font-family: 'Inter', sans-serif; } h1 { font-family: 'Cinzel', serif; color: #d4af37; }",
  "script.js": "console.log('clean');",
  "README.md": "# Nova site\n",
};

const VIOLATING_SITE: Record<string, string> = {
  "index.html":
    "<!doctype html><html><head><link rel=\"stylesheet\" href=\"styles.css\"></head><body><h1>Nova Reign</h1></body></html>",
  "about.html": "<!doctype html><html><body>About Nova</body></html>",
  "styles.css":
    "body { background: #FF00FF; font-family: 'Comic Sans MS', cursive; } h1 { color: #0B0B0F; }",
  "script.js": "console.log('violating');",
  "README.md": "# Nova site\n",
};

const REPAIRED_SITE: Record<string, string> = {
  ...CLEAN_SITE,
  "index.html": CLEAN_SITE["index.html"]!.replace("Nova Reign</h1>", "Nova Reign — Repaired</h1>"),
  "script.js": "console.log('repaired');",
};

/* The repair fixed the logo and the font but left the off-palette
   magenta — the delivered files must be THESE, with the remaining
   violation named. */
const STILL_VIOLATING_SITE: Record<string, string> = {
  ...REPAIRED_SITE,
  "styles.css":
    ":root { --brand-primary: #D4AF37; } body { background: #FF00FF; font-family: 'Inter', sans-serif; }",
};

const GENERATE_BODY = {
  template: "artist-site",
  businessName: "Nova Reign",
  description: "Homepage for my music — latest single up front, videos, store, and my upcoming shows.",
};

const CHECKED_AGAINST = "2 colors · Cinzel / Inter · logo present";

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
  testState.modelQueue = [];
  testState.modelCalls = [];
});

async function seedKit() {
  await testState.db.execute(sql`
    INSERT INTO creator_profiles (id, user_id, display_name, bio, vertical, avatar_url, social_links, theme_config)
    VALUES (${PROFILE_ID}, ${OWNER}, 'Nova Reign', 'Hip-hop artist from Atlanta.', 'music',
      'https://cdn.example.com/nova/avatar.jpg', '{}'::jsonb,
      ${JSON.stringify({ brandKit: KIT })}::jsonb)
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

async function get(user: string, path: string) {
  const r = await realFetch(`${baseUrl}${path}`, {
    headers: { "x-test-user": user },
  });
  return { status: r.status, json: (await r.json().catch(() => ({}))) as any };
}

/* ─── generate integration ─────────────────────────────────────────── */

describe("step 6 — /generate brand check + in-charge repair", () => {
  it("first-pass clean → no second model call, brandCheck passed, one 3,000 charge", async () => {
    await seedKit();
    testState.modelQueue = [JSON.stringify(CLEAN_SITE)];
    const r = await post(OWNER, "/generate", GENERATE_BODY);
    expect(r.status).toBe(200);
    expect(testState.modelCalls).toHaveLength(1);
    expect(testState.chargeCalls).toEqual([{ userId: OWNER, amount: 3000 }]);
    expect(r.json.brandCheck).toEqual({
      status: "passed",
      violations: [],
      checkedAgainst: CHECKED_AGAINST,
    });
    expect(r.json.files).toEqual(CLEAN_SITE);
    const v1 = await get(OWNER, `/projects/${r.json.projectId}/versions/1`);
    expect(v1.json.files).toEqual(CLEAN_SITE);
  });

  it("violating output → exactly one repair call inside the same charge; repaired files delivered + saved; replay never re-runs the repair", async () => {
    await seedKit();
    testState.modelQueue = [JSON.stringify(VIOLATING_SITE), JSON.stringify(REPAIRED_SITE)];
    const r = await post(OWNER, "/generate", { ...GENERATE_BODY, clientRef: "step6-repair" });
    expect(r.status).toBe(200);
    expect(testState.modelCalls).toHaveLength(2);
    /* ONE charge of exactly 3,000 — the repair is inside it. */
    expect(testState.chargeCalls).toEqual([{ userId: OWNER, amount: 3000 }]);
    expect(testState.refundCalls).toEqual([]);
    expect(r.json.brandCheck).toEqual({
      status: "repaired",
      violations: [],
      checkedAgainst: CHECKED_AGAINST,
    });
    expect(r.json.files).toEqual(REPAIRED_SITE);

    /* The repair prompt is the edit shape: current files + an
       instruction naming the violations + the DESIGN SYSTEM block. */
    const repairUser = testState.modelCalls[1].messages.find((m: any) => m.role === "user").content as string;
    expect(repairUser).toContain("BRAND CHECK — REPAIR PASS");
    expect(repairUser).toContain("#FF00FF");
    expect(repairUser).toContain("Comic Sans MS");
    expect(repairUser).toContain(LOGO_URL);
    expect(repairUser).toContain("DESIGN SYSTEM");
    expect(repairUser).toContain("--brand-primary: #D4AF37");
    expect(repairUser).toContain(JSON.stringify(VIOLATING_SITE).slice(0, 60));

    const v1 = await get(OWNER, `/projects/${r.json.projectId}/versions/1`);
    expect(v1.json.files).toEqual(REPAIRED_SITE);

    /* Replay of the same build: stored result, no new model call,
       no new charge, brandCheck carried as stored. */
    const replay = await post(OWNER, "/generate", { ...GENERATE_BODY, clientRef: "step6-repair" });
    expect(replay.status).toBe(200);
    expect(replay.json.replayed).toBe(true);
    expect(replay.json.brandCheck).toEqual(r.json.brandCheck);
    expect(testState.modelCalls).toHaveLength(2);
    expect(testState.chargeCalls).toHaveLength(1);
  });

  it("still-violating repair → repaired files delivered anyway, brandCheck failed with the remaining violations named, charge still exactly one 3,000", async () => {
    await seedKit();
    testState.modelQueue = [JSON.stringify(VIOLATING_SITE), JSON.stringify(STILL_VIOLATING_SITE)];
    const r = await post(OWNER, "/generate", GENERATE_BODY);
    expect(r.status).toBe(200);
    expect(testState.modelCalls).toHaveLength(2);
    expect(testState.chargeCalls).toEqual([{ userId: OWNER, amount: 3000 }]);
    expect(r.json.files).toEqual(STILL_VIOLATING_SITE);
    expect(r.json.brandCheck.status).toBe("failed");
    expect(r.json.brandCheck.checkedAgainst).toBe(CHECKED_AGAINST);
    /* The remaining violation is the magenta; the fixed logo/font
       violations are NOT reported. */
    expect(r.json.brandCheck.violations).toHaveLength(1);
    expect(r.json.brandCheck.violations[0]).toContain("#FF00FF");
    const v1 = await get(OWNER, `/projects/${r.json.projectId}/versions/1`);
    expect(v1.json.files).toEqual(STILL_VIOLATING_SITE);
  });

  it("repair call throws → ORIGINAL files delivered, build succeeds, brandCheck failed with the first-pass violations", async () => {
    await seedKit();
    testState.modelQueue = [JSON.stringify(VIOLATING_SITE), new Error("model down on repair")];
    const r = await post(OWNER, "/generate", GENERATE_BODY);
    expect(r.status).toBe(200);
    expect(testState.modelCalls).toHaveLength(2);
    expect(testState.chargeCalls).toEqual([{ userId: OWNER, amount: 3000 }]);
    expect(testState.refundCalls).toEqual([]);
    expect(r.json.files).toEqual(VIOLATING_SITE);
    expect(r.json.brandCheck.status).toBe("failed");
    expect(r.json.brandCheck.violations.join(" ")).toContain("#FF00FF");
    expect(r.json.brandCheck.violations.join(" ")).toContain(LOGO_URL);
    const v1 = await get(OWNER, `/projects/${r.json.projectId}/versions/1`);
    expect(v1.json.files).toEqual(VIOLATING_SITE);
  });

  it("nothing enforceable resolved → brandCheck skipped, no repair call, build proceeds", async () => {
    testState.modelQueue = [JSON.stringify(VIOLATING_SITE)];
    const r = await post(OWNER_EMPTY, "/generate", {
      ...GENERATE_BODY,
      businessName: "Brand New",
    });
    expect(r.status).toBe(200);
    expect(testState.modelCalls).toHaveLength(1);
    expect(r.json.brandCheck).toEqual({
      status: "skipped",
      violations: [],
      checkedAgainst: "0 colors · no font pair · no logo",
    });
    expect(r.json.files).toEqual(VIOLATING_SITE);
  });
});

/* ─── checker units ────────────────────────────────────────────────── */

function makeSystem(overrides: Partial<DesignSystem>): DesignSystem {
  return {
    palette: [
      { hex: "#D4AF37", name: "Royal Gold", role: "primary" },
      { hex: "#0B0B0F", name: "Midnight", role: "background" },
    ],
    paletteNote: null,
    typography: { heading: "Cinzel", body: "Inter", usage: "", fontPairIndex: 0 },
    logo: { url: LOGO_URL, source: "kit" },
    logoCandidate: null,
    brandName: "Nova Reign",
    tagline: null,
    voice: null,
    imageryStyle: null,
    avoidList: null,
    layoutDensity: null,
    ...overrides,
  };
}

const FULL_SYSTEM = makeSystem({});
const NO_LOGO = makeSystem({ logo: null });

describe("step 6 — checker units: colors", () => {
  it("hex in the palette passes (any case, 3-digit expansion of a palette gray)", () => {
    const r = checkBrandCompliance(
      { "styles.css": "body { background: #0b0b0f; color: #D4AF37; border-color: #fff; }" },
      NO_LOGO,
    );
    expect(r).toEqual({ passed: true, checked: true, violations: [] });
  });

  it("off-palette hex fails with a color violation naming the hex", () => {
    const r = checkBrandCompliance(
      { "styles.css": "body { background: #FF00FF; }" },
      NO_LOGO,
    );
    expect(r.passed).toBe(false);
    expect(r.violations).toHaveLength(1);
    expect(r.violations[0]!.kind).toBe("color");
    expect(r.violations[0]!.detail).toContain("#FF00FF");
  });

  it("derived neutrals pass: true grays and an HSL lightness variant of a palette hue", () => {
    /* #7E671B is #D4AF37 at the same hue/saturation, darker lightness. */
    const r = checkBrandCompliance(
      { "styles.css": "body { color: #808080; } a { color: #7E671B; } b { color: #000; }" },
      NO_LOGO,
    );
    expect(r.passed).toBe(true);
    expect(r.violations).toEqual([]);
  });

  it("a palette hue at a materially different saturation is NOT a derived neutral (RGB tint toward white)", () => {
    /* #F5D67B is gold mixed toward white: same hue family, saturation
       ~0.86 vs the palette's ~0.65 — outside the lightness-only rule. */
    const r = checkBrandCompliance(
      { "styles.css": "body { color: #F5D67B; }", },
      makeSystem({ palette: [{ hex: "#D4AF37", name: "Royal Gold", role: "primary" }], logo: null }),
    );
    expect(r.passed).toBe(false);
    expect(r.violations[0]!.kind).toBe("color");
  });

  it("hexes are enforced in inline style attributes and <style> blocks, not in prose files", () => {
    const inAttr = checkBrandCompliance(
      { "index.html": `<p style="color: #FF00FF">x</p>`, "styles.css": "body { color: #D4AF37; }" },
      NO_LOGO,
    );
    expect(inAttr.passed).toBe(false);
    expect(inAttr.violations[0]!.detail).toContain("index.html");

    const inBlock = checkBrandCompliance(
      { "index.html": `<style>body { color: #FF00FF; }</style>`, "styles.css": "body { color: #D4AF37; }" },
      NO_LOGO,
    );
    expect(inBlock.passed).toBe(false);

    const inProse = checkBrandCompliance(
      { "README.md": "Our old brand used #FF00FF everywhere.", "styles.css": "body { color: #D4AF37; }" },
      NO_LOGO,
    );
    expect(inProse.passed).toBe(true);
  });

  it("an empty palette disables the color rule entirely", () => {
    const r = checkBrandCompliance(
      { "styles.css": "body { background: #FF00FF; }" },
      makeSystem({ palette: [], typography: null, logo: null }),
    );
    expect(r).toEqual({ passed: true, checked: false, violations: [] });
  });
});

describe("step 6 — checker units: fonts", () => {
  it("off-pair font fails; the pair and generic fallbacks pass", () => {
    const bad = checkBrandCompliance(
      { "styles.css": "body { font-family: 'Comic Sans MS', cursive; }" },
      NO_LOGO,
    );
    expect(bad.passed).toBe(false);
    expect(bad.violations[0]!.kind).toBe("font");
    expect(bad.violations[0]!.detail).toContain("Comic Sans MS");
    expect(bad.violations[0]!.detail).toContain("Cinzel / Inter");

    const good = checkBrandCompliance(
      {
        "styles.css":
          "body { font-family: 'Inter', sans-serif; } h1 { font-family: Cinzel, serif; } code { font-family: monospace; } .sys { font-family: system-ui, -apple-system, 'Segoe UI', sans-serif; }",
      },
      NO_LOGO,
    );
    expect(good.passed).toBe(true);
  });

  it("no typography resolved → font rule not enforced", () => {
    const r = checkBrandCompliance(
      { "styles.css": "body { font-family: 'Comic Sans MS', cursive; }" },
      makeSystem({ typography: null, palette: [], logo: null }),
    );
    expect(r.checked).toBe(false);
    expect(r.passed).toBe(true);
  });
});

describe("step 6 — checker units: logo in the header region", () => {
  it("logo inside <header> passes; logo only after the header fails; no logo fails", () => {
    const inHeader = checkBrandCompliance(
      { "index.html": `<header><img src="${LOGO_URL}"></header><main>x</main>`, "styles.css": "" },
      FULL_SYSTEM,
    );
    expect(inHeader.passed).toBe(true);

    const inFooter = checkBrandCompliance(
      { "index.html": `<header><h1>x</h1></header><footer><img src="${LOGO_URL}"></footer>`, "styles.css": "" },
      FULL_SYSTEM,
    );
    expect(inFooter.passed).toBe(false);
    expect(inFooter.violations[0]!.kind).toBe("logo");

    const absent = checkBrandCompliance(
      { "index.html": `<header><h1>x</h1></header>`, "styles.css": "" },
      FULL_SYSTEM,
    );
    expect(absent.passed).toBe(false);
    expect(absent.violations[0]!.detail).toContain(LOGO_URL);
  });

  it("no logo resolved → logo rule not enforced", () => {
    const r = checkBrandCompliance(
      { "index.html": "<header><h1>x</h1></header>", "styles.css": "" },
      NO_LOGO,
    );
    expect(r.passed).toBe(true);
  });
});

describe("step 6 — checker units: avoid-list", () => {
  it("a negated term bans the thing itself: 'no autoplay' fails when autoplay appears", () => {
    const r = checkBrandCompliance(
      { "index.html": "<video autoplay muted></video>", "styles.css": "" },
      makeSystem({ avoidList: "no autoplay", palette: [], typography: null, logo: null }),
    );
    expect(r.passed).toBe(false);
    expect(r.violations.some((v) => v.kind === "avoid-term" && v.detail.includes("autoplay"))).toBe(true);
  });

  it("a plain phrase term fails when it appears in any file's text", () => {
    const r = checkBrandCompliance(
      { "README.md": "Photos: stock photos from a library.", "styles.css": "" },
      makeSystem({ avoidList: "stock photos", palette: [], typography: null, logo: null }),
    );
    expect(r.passed).toBe(false);
    expect(r.violations[0]!.kind).toBe("avoid-term");
  });

  it("the gradient pattern ban fires only when the avoid-list names gradients", () => {
    const css = "body { background: linear-gradient(#D4AF37, #0B0B0F); }";
    const banned = checkBrandCompliance(
      { "styles.css": css },
      makeSystem({ avoidList: "no purple gradients", logo: null }),
    );
    expect(banned.passed).toBe(false);
    expect(banned.violations.some((v) => v.kind === "avoid-pattern" && v.detail.includes("linear-gradient"))).toBe(true);

    const allowed = checkBrandCompliance(
      { "styles.css": css },
      makeSystem({ avoidList: "no autoplay", logo: null }),
    );
    expect(allowed.passed).toBe(true);
  });
});

describe("step 6 — checker units: trivial pass + garbage safety", () => {
  it("an all-empty system checks nothing and passes trivially (checked=false)", () => {
    const empty = makeSystem({
      palette: [],
      typography: null,
      logo: null,
      avoidList: null,
    });
    const r = checkBrandCompliance(VIOLATING_SITE, empty);
    expect(r).toEqual({ passed: true, checked: false, violations: [] });
  });

  it("garbage in → violations or trivial pass, never a throw", () => {
    expect(() => checkBrandCompliance(null, FULL_SYSTEM)).not.toThrow();
    expect(checkBrandCompliance(null, FULL_SYSTEM).passed).toBe(false);
    /* An unreadable file map is a violation even with no system;
       a readable map with no system is the trivial pass. */
    expect(checkBrandCompliance(undefined, undefined).passed).toBe(false);
    expect(checkBrandCompliance(VIOLATING_SITE, undefined)).toEqual({
      passed: true,
      checked: false,
      violations: [],
    });
    expect(() =>
      checkBrandCompliance({ "styles.css": 42 } as any, FULL_SYSTEM),
    ).not.toThrow();
    expect(() =>
      checkBrandCompliance(VIOLATING_SITE, { palette: "red" } as any),
    ).not.toThrow();
  });

  it("the check discriminates: Fixture A's clean output fails against a disjoint system", () => {
    const systemB = makeSystem({
      palette: [{ hex: "#2E5E4E", name: "Forest", role: "primary" }],
      typography: { heading: "Quicksand", body: "Nunito", usage: "", fontPairIndex: 0 },
      logo: { url: "https://cdn.example.com/other/logo.png", source: "kit" },
    });
    const r = checkBrandCompliance(CLEAN_SITE, systemB);
    expect(r.passed).toBe(false);
    expect(r.violations.some((v) => v.kind === "color")).toBe(true);
    expect(r.violations.some((v) => v.kind === "font")).toBe(true);
    expect(r.violations.some((v) => v.kind === "logo")).toBe(true);
  });
});
