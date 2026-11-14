/**
 * Brand-system step 3 — template-as-skeleton generation.
 *
 * Pins:
 *  - POST /generate with a GALLERY template: the captured model prompt
 *    carries the SKELETON block — the template's sections in order, its
 *    starter page list, and the structural outline of its starter
 *    index.html — with the keep-structure / re-skin-with-the-brand
 *    instruction;
 *  - POST /generate with each BRIEF-ONLY template: the captured prompt
 *    carries that template's pinned sections, in order;
 *  - POST /generate with NO template: the request is rejected by the
 *    schema before any model call, so no prompt — and no skeleton
 *    block — is ever produced; the renderer itself returns "" for an
 *    absent/unknown key, which is what keeps a no-template prompt
 *    byte-identical to before this step;
 *  - the pinned brief-only section lists, pinned directly against the
 *    template definitions (BRIEF_ONLY_TEMPLATES), and the renderer's
 *    length cap.
 *
 * The model is the same keyed fake as the CA-6 suite (pg-mem with the
 * real stored-results table) — no live provider calls.
 */
import { describe, it, expect, vi, beforeEach, beforeAll, afterAll } from "vitest";
import { randomUUID } from "crypto";
import express from "express";
import type { AddressInfo } from "node:net";
import { DataType } from "pg-mem";

const testState = vi.hoisted(() => ({
  db: null as any,
  aiFiles: {} as Record<string, string>,
  prompts: [] as string[],
  balance: 100_000,
  chargedKeys: new Set<string>(),
}));

vi.mock("../../middlewares/require-auth", () => ({
  requireAuth: (req: any, res: any, next: any) => {
    const u = req.headers["x-test-user"];
    if (!u) { res.status(401).json({ error: "unauthorized" }); return; }
    req.userId = String(u);
    req.userCredits = testState.balance;
    next();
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
        create: async (params: any) => {
          const userMsg = (params.messages as Array<{ role: string; content: string }>)
            .find((m) => m.role === "user");
          testState.prompts.push(userMsg?.content ?? "");
          return {
            choices: [{ message: { content: JSON.stringify(testState.aiFiles) } }],
          };
        },
      },
    },
  }),
  getTextModel: () => "test-model",
  LOW_REASONING_PARAMS: { reasoning_effort: "low" },
}));

vi.mock("../../lib/credits", () => {
  class OutOfCreditsError extends Error { readonly code = "OUT_OF_CREDITS"; }
  class LedgerWriteError extends Error { readonly code = "LEDGER_WRITE"; }
  return {
    OutOfCreditsError,
    LedgerWriteError,
    buildChargeIdempotencyKey: (scope: string, userId: string, clientKey: unknown, intent: unknown) =>
      typeof clientKey === "string" && clientKey.trim().length >= 8
        ? `${scope}:${userId}:client:${clientKey.trim()}`
        : `${scope}:${userId}:${JSON.stringify(intent)}`,
    chargeCredits: async (_userId: string, amount: number, _meta: unknown, opts?: { idempotencyKey?: string | null }) => {
      const key = opts?.idempotencyKey ?? "";
      if (key && testState.chargedKeys.has(key)) return testState.balance;
      if (testState.balance < amount) throw new OutOfCreditsError("out");
      testState.balance -= amount;
      if (key) testState.chargedKeys.add(key);
      return testState.balance;
    },
    refundCredits: async (_userId: string, amount: number) => {
      testState.balance += amount;
      return testState.balance;
    },
    voidChargeIdempotencyKey: async (key: string) => testState.chargedKeys.delete(key),
  };
});

import websiteBuilderRouter from "../generate/website-builder";
import {
  WEBSITE_TEMPLATES,
  BRIEF_ONLY_TEMPLATES,
  SKELETON_BLOCK_MAX_CHARS,
  extractIndexOutline,
  renderTemplateSkeleton,
} from "../generate/website-templates";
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
CREATE TABLE generation_stored_results (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id UUID NOT NULL,
  rail TEXT NOT NULL,
  idempotency_key TEXT NOT NULL,
  result JSONB NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX generation_stored_results_key_idx
  ON generation_stored_results (idempotency_key);
`;

const SITE: Record<string, string> = {
  "index.html": "<!doctype html>\n<html><body><h1>SKELETON SITE</h1></body></html>",
  "styles.css": "body { background: #0a0a0a; }",
  "script.js": "console.log('v1');",
  "README.md": "# V1\n",
};

const OWNER = randomUUID();
const realFetch = globalThis.fetch;
let server: any;
let baseUrl: string;

beforeAll(async () => {
  const app = express();
  app.use(express.json());
  app.use((req: any, _res: any, next: any) => { req.log = { error: () => {}, info: () => {}, warn: () => {} }; next(); });
  app.use("/api/website-builder", websiteBuilderRouter);
  server = app.listen(0, "127.0.0.1");
  await new Promise<void>((r) => server.on("listening", r));
  baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});
afterAll(async () => { await new Promise<void>((r) => server.close(() => r())); });

beforeEach(() => {
  const { db, mem } = createTestDb();
  mem.public.registerFunction({ name: "gen_random_uuid", returns: DataType.uuid, implementation: () => randomUUID() });
  mem.public.none(DDL);
  testState.db = db;
  testState.aiFiles = SITE;
  testState.prompts = [];
  testState.balance = 100_000;
  testState.chargedKeys.clear();
  __resetCa6ReplayCache();
});

async function req(user: string, method: string, path: string, body?: unknown) {
  const r = await realFetch(`${baseUrl}${path}`, {
    method,
    headers: { "Content-Type": "application/json", "x-test-user": user },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  return { status: r.status, json: (await r.json().catch(() => ({}))) as any };
}

async function generate(template: string, description: string) {
  const res = await req(OWNER, "POST", "/api/website-builder/generate", {
    template,
    businessName: "Skeleton Tester",
    description,
  });
  expect(res.status).toBe(200);
  expect(testState.prompts).toHaveLength(1);
  return testState.prompts[0]!;
}

/** The "Sections, in order:" list portion of a prompt's skeleton block. */
function skeletonSectionList(prompt: string): string {
  const start = prompt.indexOf("Sections, in order:");
  expect(start, "prompt must carry a skeleton section list").toBeGreaterThan(-1);
  const rest = prompt.slice(start);
  const end = rest.indexOf("Pages/files");
  expect(end, "skeleton block must carry a pages/files line").toBeGreaterThan(-1);
  return rest.slice(0, end);
}

function expectSectionsInOrder(prompt: string, sections: string[]) {
  const list = skeletonSectionList(prompt);
  let last = -1;
  sections.forEach((s, i) => {
    const line = `${i + 1}. ${s}`;
    const idx = list.indexOf(line);
    expect(idx, `section list must contain "${line}"`).toBeGreaterThan(last);
    last = idx;
  });
}

describe("generate prompt — template skeleton (step 3)", () => {
  it("(a) gallery template: prompt carries the skeleton block — sections in order, page list, index outline", async () => {
    const template = WEBSITE_TEMPLATES.find((t) => t.id === "artist-site")!;
    const prompt = await generate(
      "artist-site",
      "A skeleton test build for a gallery template prompt check.",
    );

    expect(prompt).toContain("TEMPLATE SKELETON — REQUIRED STRUCTURE");
    expect(prompt).toContain("Keep this structure and section order");
    expect(prompt).toContain("the template owns the layout, the brand owns the look");
    expect(prompt).toContain("do NOT carry over");
    expectSectionsInOrder(prompt, template.sections);
    // The starter page/file list rides along.
    expect(prompt).toContain(
      `Pages/files in the starter build: ${Object.keys(template.files).join(", ")}`,
    );
    // The structural outline of the starter index.html: landmarks + classes.
    expect(prompt).toContain('<header class="site-header">');
    expect(prompt).toContain('<section class="hero">');
    expect(prompt).toContain('<footer class="site-footer">');
    // The outline is landmarks only — never the starter file's full text.
    expect(prompt).not.toContain("[Your Stage Name]");
    expect(prompt.length).toBeLessThan(60_000);
  });

  it("(b) brief-only templates: prompt carries each pinned section list, in order", async () => {
    for (const t of BRIEF_ONLY_TEMPLATES) {
      testState.prompts = [];
      testState.chargedKeys.clear();
      __resetCa6ReplayCache();
      const prompt = await generate(
        t.id,
        `A skeleton test build for the ${t.name} prompt check.`,
      );
      expect(prompt).toContain(
        `TEMPLATE SKELETON — REQUIRED STRUCTURE (template: ${t.name})`,
      );
      expectSectionsInOrder(prompt, [...t.sections]);
    }
  });

  it("(c) no template: no model call, no prompt, no skeleton block", async () => {
    const res = await req(OWNER, "POST", "/api/website-builder/generate", {
      businessName: "No Template",
      description: "A build request that names no template at all here.",
    });
    expect(res.status).toBe(400);
    expect(testState.prompts).toHaveLength(0);
  });
});

describe("skeleton renderer — unit pins", () => {
  it("(d) the brief-only section lists are pinned verbatim in the template definitions", () => {
    const byId = new Map(BRIEF_ONLY_TEMPLATES.map((t) => [t.id, t]));
    expect(byId.get("press-kit")!.sections).toEqual([
      "Bio",
      "Photos",
      "Music & videos",
      "Press quotes",
      "Tour dates",
      "Booking contact",
    ]);
    expect(byId.get("link-in-bio")!.sections).toEqual([
      "Profile header",
      "Smart link cards",
      "Latest release spotlight",
      "Social icons",
      "Newsletter capture",
    ]);
    expect(byId.get("tour-page")!.sections).toEqual([
      "Tour dates & tickets",
      "VIP packages",
      "City-by-city details",
      "Presale mailing list",
    ]);
    // Labels/descriptions moved verbatim from website-builder.ts.
    expect(byId.get("press-kit")!.name).toBe("Press Kit");
    expect(byId.get("link-in-bio")!.name).toBe("Link-in-Bio Plus");
    expect(byId.get("tour-page")!.name).toBe("Tour Page");
  });

  it("renderer returns \"\" for an absent or unknown template key", () => {
    expect(renderTemplateSkeleton(undefined)).toBe("");
    expect(renderTemplateSkeleton(null)).toBe("");
    expect(renderTemplateSkeleton("")).toBe("");
    expect(renderTemplateSkeleton("no-such-template")).toBe("");
  });

  it("every template's rendered block fits the length cap", () => {
    for (const t of [...WEBSITE_TEMPLATES, ...BRIEF_ONLY_TEMPLATES]) {
      const block = renderTemplateSkeleton(t.id);
      expect(block.length, `${t.id} skeleton must fit the cap`).toBeLessThanOrEqual(
        SKELETON_BLOCK_MAX_CHARS,
      );
      expect(block).toContain("TEMPLATE SKELETON — REQUIRED STRUCTURE");
    }
  });

  it("outline extraction yields landmarks with id/class, in document order, and nothing else", () => {
    const html = [
      "<!DOCTYPE html><html><body>",
      '<header class="site-header"><nav class="site-nav" data-nav></nav></header>',
      '<main><section id="music" class="section"><p>copy</p></section></main>',
      '<footer class="site-footer"></footer>',
      "</body></html>",
    ].join("\n");
    expect(extractIndexOutline(html)).toEqual([
      '<header class="site-header">',
      '<nav class="site-nav">',
      "<main>",
      '<section id="music" class="section">',
      '<footer class="site-footer">',
    ]);
  });
});
