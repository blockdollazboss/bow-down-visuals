/**
 * Tier-3 Expansion Wave 1 (build-order item 6) — fourteen more charged
 * tools, tested at the executor level with the REAL registry, catalog,
 * validators and handlers; only the rails' cores are faked (same
 * harness as operator-tier3.test.ts). Pins:
 *  - every Wave-1 price IS the price-book price (the catalog imports
 *    each rail's own constant — the constant-to-catalog pin against
 *    the REAL rail modules lives in operator-tier3.test.ts and
 *    operator-hands-price-integrity.test.ts, which mock nothing here)
 *  - a validator asks (never invents) for every missing required
 *    input — no pending row, no rail call
 *  - a confirmed action runs its rail core exactly once and reports
 *    the registry price as charged
 *  - the three bar-failing candidates ship NO tool at all
 *  - deterministic intent routes complete plain-words orders to the
 *    right tool and does not hijack sibling asks
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";

const MEMBER = "00000000-0000-4000-8000-0000000000e9";
const DEAL_ID = "11111111-2222-4333-8444-555555555555";
const ALBUM_ID = "00000000-0000-4000-8000-0000000000a1";

const state = vi.hoisted(() => ({
  balance: 100_000,
  cores: {
    beat: vi.fn(async (..._a: unknown[]) => ({ status: 200, body: { url: "https://cdn.example/beat.mp3", storagePath: "u/beat.mp3" } })),
    coverArt: vi.fn(async (..._a: unknown[]) => ({ status: 200, body: { url: "https://cdn.example/cover.png", path: "u/cover.png" } })),
    thumbnail: vi.fn(async (..._a: unknown[]) => ({ status: 200, body: { images: [{ url: "https://cdn.example/t1.png" }] } })),
    script: vi.fn(async (..._a: unknown[]) => ({ status: 200, body: { title: "My Script", hook: "Open strong", teleprompter: "Full script text" } })),
    titles: vi.fn(async (..._a: unknown[]) => ({ status: 200, body: { titles: [{ title: "Title One" }, { title: "Title Two" }] } })),
    sponsorMatch: vi.fn(async (..._a: unknown[]) => ({ status: 200, body: { matches: [{ brandName: "Acme", score: 90 }] } })),
    sponsorPitch: vi.fn(async (..._a: unknown[]) => ({ status: 200, body: { pitch: "Pitch text", subject: "Hello Acme" } })),
    invoice: vi.fn(async (..._a: unknown[]) => ({ status: 200, body: { invoice: { invoiceNumber: "INV-1", totalCents: 50_000, currency: "USD" } } })),
    album: vi.fn(async (..._a: unknown[]) => ({ status: 200, body: { album: { slug: "midnight-tapes", title: "Midnight Tapes" } } })),
    pressKit: vi.fn(async (..._a: unknown[]) => ({ status: 200, body: { kit: { handle: "wave-king" } } })),
    dealsFind: vi.fn(async (..._a: unknown[]) => ({ status: 200, body: { deals: [{ brand: "Acme", fitScore: 88 }] } })),
    hook: vi.fn(async (..._a: unknown[]) => ({ status: 200, body: { hooks: ["Hook one", "Hook two"] } })),
    cta: vi.fn(async (..._a: unknown[]) => ({ status: 200, body: { ctas: [{ text: "Subscribe now" }] } })),
    shopDesc: vi.fn(async (..._a: unknown[]) => ({ status: 200, body: { description: "A great hat." } })),
  },
}));

const h = vi.hoisted(() => ({ fake: null as any }));

vi.mock("@workspace/db", async (importOriginal) => {
  const actual = await importOriginal<any>();
  const { createFakeDb } = await import("../../routes/__tests__/_reach-fake-db");
  const fake = createFakeDb({
    operatorActions: actual.operatorActionsTable,
    operatorPendingActions: actual.operatorPendingActionsTable,
    bioPages: actual.bioPagesTable,
    ugcAds: actual.ugcAdsTable,
    albums: actual.albumsTable,
  });
  h.fake = fake;
  return { ...actual, db: fake.db };
});

vi.mock("../credits", () => ({
  getCreditBalance: async (_userId: string) => state.balance,
}));

/* The pre-Wave-1 Tier-3 rails: operator-tools-tier3.ts imports these
   statically, so they are stubbed exactly as in operator-tier3.test.ts. */
vi.mock("../../routes/generate/music-audio", () => ({
  MAX_LENGTH_MS: 600_000,
  SONG_PRICE_TIERS: [
    { maxLengthMs: 60_000, cost: 400 },
    { maxLengthMs: 180_000, cost: 800 },
    { maxLengthMs: 300_000, cost: 1_200 },
    { maxLengthMs: 600_000, cost: 2_400 },
  ],
  SongTooLongError: class SongTooLongError extends Error {},
  creditCostForLength: (lengthMs: number) => (lengthMs <= 60_000 ? 400 : lengthMs <= 180_000 ? 800 : 1200),
  clampLengthMs: (raw: unknown) => {
    const n = Number(raw);
    if (!Number.isFinite(n) || n <= 0) return 60_000;
    return Math.min(300_000, Math.max(10_000, Math.round(n * 1000)));
  },
  runGenerateMusicAudio: vi.fn(async () => ({ status: 200, body: { songId: "song-1" } })),
}));
vi.mock("../../routes/generate/runway-clip", () => ({
  runSubmitRunwayClip: vi.fn(async () => ({ status: 200, body: { taskId: "task-1" } })),
  runPollRunwayClip: vi.fn(async () => ({ status: 200, body: { status: "succeeded" } })),
}));
vi.mock("../../routes/generated-clips", () => ({
  runSaveGeneratedClip: vi.fn(async () => ({ status: 201, body: { id: "clip-1" } })),
}));
vi.mock("../../routes/bio-pages", () => ({
  PUBLISH_COST: 100,
  runPublishBioPage: vi.fn(async () => ({ status: 200, body: { ok: true, slug: "wave-king" } })),
}));
vi.mock("../../routes/generate/brand-kit", () => ({
  BRAND_KIT_COST: 200,
  runGenerateBrandKit: vi.fn(async () => ({ status: 200, body: { brandName: "Wave Kings" } })),
}));
vi.mock("../../routes/generate/headshot-studio", () => ({
  HEADSHOT_CREDITS: 100,
  HEADSHOT_STUDIO_CREDIT_COST: 100,
  runGenerateHeadshot: vi.fn(async () => ({ status: 200, body: { taskId: "h1", url: "https://cdn.example/h.png", path: "u/h.png" } })),
}));
vi.mock("../../routes/generate/stream-pack", () => ({
  STREAM_PACK_CREDIT_COST: 100,
  STREAM_PACK_ASSETS: [{ key: "screen-starting", label: "Starting Soon Screen" }],
  runGenerateStreamPack: vi.fn(async () => ({ status: 200, body: { asset: "screen-starting", url: "https://cdn.example/p.png" } })),
}));
vi.mock("../../routes/ugc-ads", () => ({
  UGC_VIDEO_CREDIT_COST: 400,
  UGC_PERSONA_CREDIT_COST: 100,
  UGC_STYLES: ["unboxing", "honest-review", "problem-fix", "grwm"],
  normalizeScript: () => null,
  runCreateUgcAd: vi.fn(async () => ({ status: 201, body: { ad: { id: "ad-1" } } })),
  runGenerateUgcAd: vi.fn(async () => ({ status: 200, body: { ad: { id: "ad-1" } } })),
  runGenerateUgcPersona: vi.fn(async () => ({ status: 200, body: { personaUrl: "https://cdn.example/p.png" } })),
}));

/* Wave-1 rails: faked at their exported cores, constants at the
   price-book values the real rails export. */
vi.mock("../../routes/generate/beat", () => ({
  BEAT_CREDIT_COST: 300,
  runGenerateBeat: (...a: unknown[]) => state.cores.beat(...a),
}));
vi.mock("../../routes/generate/cover-art", () => ({
  COVER_ART_STANDARD_CREDITS: 200,
  runGenerateCoverArt: (...a: unknown[]) => state.cores.coverArt(...a),
}));
vi.mock("../../routes/generate/thumbnail-generator", () => ({
  BATCH_CREDIT_COST: 200,
  runGenerateThumbnail: (...a: unknown[]) => state.cores.thumbnail(...a),
}));
vi.mock("../../routes/generate/script-writer", () => ({
  SCRIPT_WRITER_CREDIT_COST: 200,
  runScriptWriter: (...a: unknown[]) => state.cores.script(...a),
}));
vi.mock("../../routes/generate/title-studio", () => ({
  TITLE_STUDIO_CREDITS: 100,
  runTitleStudio: (...a: unknown[]) => state.cores.titles(...a),
}));
vi.mock("../../routes/generate/sponsors", () => ({
  SPONSOR_AI_CREDIT_COST: 100,
  runSponsorMatch: (...a: unknown[]) => state.cores.sponsorMatch(...a),
  runSponsorPitch: (...a: unknown[]) => state.cores.sponsorPitch(...a),
}));
vi.mock("../../routes/generate/invoice", () => ({
  INVOICE_CREDIT_COST: 50,
  runGenerateInvoiceCore: (...a: unknown[]) => state.cores.invoice(...a),
}));
vi.mock("../../routes/albums", () => ({
  ALBUM_PUBLISH_COST: 300,
  runPublishAlbum: (...a: unknown[]) => state.cores.album(...a),
}));
vi.mock("../../routes/generate/press-kit", () => ({
  PRESS_KIT_GENERATE_CREDITS: 300,
  runGeneratePressKit: (...a: unknown[]) => state.cores.pressKit(...a),
}));
vi.mock("../../routes/generate/brand-deals", () => ({
  BRAND_DEAL_CREDIT_COST: 200,
  runFindBrandDeals: (...a: unknown[]) => state.cores.dealsFind(...a),
}));
vi.mock("../../routes/generate/hook-studio", () => ({
  HOOK_STUDIO_CREDITS: 100,
  runHookStudio: (...a: unknown[]) => state.cores.hook(...a),
}));
vi.mock("../../routes/generate/cta-generator", () => ({
  CTA_GENERATOR_CREDITS: 50,
  runGenerateCta: (...a: unknown[]) => state.cores.cta(...a),
}));
vi.mock("../../routes/generate/shops", () => ({
  SHOP_AI_CREDIT_COST: 100,
  runShopProductDescription: (...a: unknown[]) => state.cores.shopDesc(...a),
}));

import { executeAction, proposeAction } from "../operator-executor";
import { getTool, OPERATOR_TOOLS } from "../operator-tools";
import { OPERATOR_TOOL_DEFS } from "../operator-tool-catalog";
import { detectOperatorIntent } from "../operator-chat";

function pendingRows() {
  return h.fake.store("operatorPendingActions").rows;
}

async function proposeAndConfirm(toolId: string, args: Record<string, unknown>) {
  const proposal = await proposeAction({ userId: MEMBER, toolId, args, channel: "chat" });
  expect(proposal.status).toBe("proposed");
  if (proposal.status !== "proposed") throw new Error("unreachable");
  const row = pendingRows().find((r: any) => r.id === proposal.pendingId);
  const outcome = await executeAction({
    userId: MEMBER,
    toolId,
    args: (row?.args as Record<string, unknown>) ?? {},
    channel: "chat",
    pendingId: proposal.pendingId,
  });
  return { proposal, outcome };
}

beforeEach(() => {
  h.fake.clear();
  state.balance = 100_000;
  for (const fn of Object.values(state.cores)) (fn as any).mockClear();
  delete process.env["OPERATOR_HANDS_ENABLED"];
});

afterEach(() => {
  delete process.env["OPERATOR_HANDS_ENABLED"];
});

const GOOD_ARGS: Record<string, Record<string, unknown>> = {
  "generate.beat": { vibe: "dark trap" },
  "generate.coverart": { songTitle: "Midnight Run", artistName: "Wave King" },
  "generate.thumbnail": { prompt: "a shark wearing a crown" },
  "write.script": { topic: "starting a label", platform: "youtube", length: "medium", tone: "educational" },
  "write.titles": { topic: "quitting my job", platform: "youtube" },
  "sponsors.match": { niche: "fitness coach" },
  "sponsors.pitch": { dealId: DEAL_ID, niche: "hip-hop artist" },
  "money.invoice": {
    brandName: "Acme Brands",
    creatorName: "Wave King",
    lineItems: [{ description: "sponsored post", quantity: 1, rateCents: 50_000 }],
    dueDate: "2026-12-20",
  },
  "publish.album": {},
  "presskit.generate": { handle: "wave-king", artist_name: "Wave King" },
  "deals.find": { niche: "music creator", audienceSize: "10k-50k", platforms: ["youtube"], contentStyle: "tutorials" },
  "write.hook": { videoType: "tutorial" },
  "write.cta": { videoTopic: "my new single", ctaGoal: "subscribe" },
  "shops.product-description": { productName: "Crown Snapback" },
};

const PRICES: Record<string, number> = {
  "generate.beat": 300,
  "generate.coverart": 200,
  "generate.thumbnail": 200,
  "write.script": 200,
  "write.titles": 100,
  "sponsors.match": 100,
  "sponsors.pitch": 100,
  "money.invoice": 50,
  "publish.album": 300,
  "presskit.generate": 300,
  "deals.find": 200,
  "write.hook": 100,
  "write.cta": 50,
  "shops.product-description": 100,
};

const CORE_OF: Record<string, () => any> = {
  "generate.beat": () => state.cores.beat,
  "generate.coverart": () => state.cores.coverArt,
  "generate.thumbnail": () => state.cores.thumbnail,
  "write.script": () => state.cores.script,
  "write.titles": () => state.cores.titles,
  "sponsors.match": () => state.cores.sponsorMatch,
  "sponsors.pitch": () => state.cores.sponsorPitch,
  "money.invoice": () => state.cores.invoice,
  "publish.album": () => state.cores.album,
  "presskit.generate": () => state.cores.pressKit,
  "deals.find": () => state.cores.dealsFind,
  "write.hook": () => state.cores.hook,
  "write.cta": () => state.cores.cta,
  "shops.product-description": () => state.cores.shopDesc,
};

function seedOneDraftAlbum() {
  h.fake.seed("albums", [
    { id: ALBUM_ID, user_id: MEMBER, title: "Midnight Tapes", slug: "midnight-tapes", status: "draft" },
  ]);
}

describe("registry + price pins", () => {
  it("registers all fourteen Wave-1 tools at Tier 3 with handler + validator, at the price-book prices", () => {
    const ids = OPERATOR_TOOLS.map((t) => t.id);
    for (const [id, price] of Object.entries(PRICES)) {
      expect(ids).toContain(id);
      const tool = getTool(id)!;
      expect(tool.tier).toBe(3);
      expect(typeof tool.handler).toBe("function");
      expect(typeof tool.validateArgs).toBe("function");
      expect(OPERATOR_TOOL_DEFS.find((t) => t.id === id)!.priceVb).toBe(price);
    }
  });

  it("ships NO tool for the three bar-failing candidates", () => {
    /* generate.voiceover: per-minute pricing — no fixed priceVb.
       generate.logo: two tier prices charged through env-overridden
       route locals, not the exported pricing constants.
       posts.assist: boost/admin funding can make the rail charge 0. */
    expect(getTool("generate.voiceover")).toBeUndefined();
    expect(getTool("generate.logo")).toBeUndefined();
    expect(getTool("posts.assist")).toBeUndefined();
    expect(OPERATOR_TOOL_DEFS.some((t) => t.id === "generate.voiceover")).toBe(false);
    expect(OPERATOR_TOOL_DEFS.some((t) => t.id === "generate.logo")).toBe(false);
    expect(OPERATOR_TOOL_DEFS.some((t) => t.id === "posts.assist")).toBe(false);
  });
});

describe("validator asks — never invents (no pending row, no rail call)", () => {
  const MISSING: Array<[string, Record<string, unknown>]> = [
    ["generate.beat", {}],
    ["generate.coverart", { artistName: "Wave King" }],
    ["generate.coverart", { songTitle: "Midnight Run" }],
    ["generate.coverart", { songTitle: "Midnight Run", artistName: "Wave King", tier: "premium" }],
    ["generate.thumbnail", {}],
    ["write.script", { topic: "starting a label", platform: "youtube", length: "medium" }],
    ["write.script", { topic: "starting a label", platform: "youtube", tone: "educational" }],
    ["write.titles", { topic: "quitting my job" }],
    ["sponsors.match", {}],
    ["sponsors.pitch", { niche: "hip-hop artist" }],
    ["sponsors.pitch", { dealId: "not-a-uuid", niche: "hip-hop artist" }],
    ["sponsors.pitch", { dealId: DEAL_ID }],
    ["money.invoice", { creatorName: "Wave King", lineItems: [{ description: "post", quantity: 1, rateCents: 100 }], dueDate: "2026-12-20" }],
    ["money.invoice", { brandName: "Acme", creatorName: "Wave King", dueDate: "2026-12-20" }],
    ["money.invoice", { brandName: "Acme", creatorName: "Wave King", lineItems: [{ description: "post", quantity: 1, rateCents: 100 }] }],
    ["presskit.generate", { artist_name: "Wave King" }],
    ["presskit.generate", { handle: "wave-king" }],
    ["presskit.generate", { handle: "Bad Handle!", artist_name: "Wave King" }],
    ["deals.find", { niche: "music creator", audienceSize: "10k-50k", platforms: ["youtube"] }],
    ["deals.find", { niche: "music creator", platforms: ["youtube"], contentStyle: "tutorials" }],
    ["write.hook", {}],
    ["write.hook", { videoType: "vlog-diary" }],
    ["write.cta", { videoTopic: "my new single" }],
    ["write.cta", { ctaGoal: "subscribe" }],
    ["shops.product-description", {}],
  ];

  it.each(MISSING)("%s with %o proposes nothing and asks", async (toolId, args) => {
    const proposal = await proposeAction({ userId: MEMBER, toolId, args, channel: "chat" });
    expect(proposal.status).toBe("refused");
    if (proposal.status === "refused") {
      expect(proposal.reason).toBe("missing_args");
      expect(proposal.askText).toBeTruthy();
    }
    expect(pendingRows()).toHaveLength(0);
    expect(CORE_OF[toolId]!()).not.toHaveBeenCalled();
  });

  it("publish.album asks when the member has no album, and names the choice when they have several drafts", async () => {
    const none = await proposeAction({ userId: MEMBER, toolId: "publish.album", args: {}, channel: "chat" });
    expect(none.status).toBe("refused");

    h.fake.seed("albums", [
      { id: ALBUM_ID, user_id: MEMBER, title: "Midnight Tapes", slug: "midnight-tapes", status: "draft" },
      { id: "00000000-0000-4000-8000-0000000000a2", user_id: MEMBER, title: "Second Draft", slug: "second-draft", status: "draft" },
    ]);
    const several = await proposeAction({ userId: MEMBER, toolId: "publish.album", args: {}, channel: "chat" });
    expect(several.status).toBe("refused");
    if (several.status === "refused") {
      expect(several.askText).toContain("Midnight Tapes");
      expect(several.askText).toContain("Second Draft");
    }
    expect(state.cores.album).not.toHaveBeenCalled();

    const named = await proposeAction({
      userId: MEMBER,
      toolId: "publish.album",
      args: { album: "Second Draft" },
      channel: "chat",
    });
    expect(named.status).toBe("proposed");
  });
});

describe("confirmed execution — one rail call at the registry price", () => {
  it.each(Object.keys(PRICES))("%s runs its core once and charges the registry price", async (toolId) => {
    if (toolId === "publish.album") seedOneDraftAlbum();
    const { proposal, outcome } = await proposeAndConfirm(toolId, GOOD_ARGS[toolId]!);
    expect(proposal.priceQuoted).toBe(PRICES[toolId]);
    expect(outcome.status).toBe("done");
    expect(outcome.priceCharged).toBe(PRICES[toolId]);
    expect(CORE_OF[toolId]!()).toHaveBeenCalledTimes(1);
  });

  it("generate.beat passes only the member's stated fields to the rail body", async () => {
    await proposeAndConfirm("generate.beat", { vibe: "dark trap", bpm: 140, priceVb: 1 });
    const [, body] = (state.cores.beat as any).mock.calls[0];
    expect(body).toEqual({ vibe: "dark trap", bpm: 140 });
  });

  it("generate.coverart runs the standard tier ONLY (the confirmed 200, never the 300 premium)", async () => {
    await proposeAndConfirm("generate.coverart", GOOD_ARGS["generate.coverart"]!);
    const [, body] = (state.cores.coverArt as any).mock.calls[0];
    expect(body).toMatchObject({ tier: "standard" });
  });

  it("sponsors.match with no active deals reports the rail's refund honestly — priceCharged 0", async () => {
    (state.cores.sponsorMatch as any).mockResolvedValue({ status: 200, body: { matches: [] } });
    const { outcome } = await proposeAndConfirm("sponsors.match", GOOD_ARGS["sponsors.match"]!);
    expect(outcome.status).toBe("done");
    expect(outcome.priceCharged).toBe(0);
    expect(outcome.replyText).toContain("nothing was charged");
  });

  it("money.invoice accepts a single described item + dollar amount and normalizes it to cents", async () => {
    const { outcome } = await proposeAndConfirm("money.invoice", {
      brandName: "Acme Brands",
      creatorName: "Wave King",
      itemDescription: "sponsored post",
      amount: 500,
      dueDate: "2026-12-20",
    });
    expect(outcome.status).toBe("done");
    const [, body] = (state.cores.invoice as any).mock.calls[0];
    expect(body.lineItems).toEqual([{ description: "sponsored post", quantity: 1, rateCents: 50_000 }]);
  });

  it("a rail failure fails the action — no charge claimed", async () => {
    (state.cores.beat as any).mockResolvedValue({ status: 500, body: { error: "Beat generation failed upstream." } });
    const { outcome } = await proposeAndConfirm("generate.beat", GOOD_ARGS["generate.beat"]!);
    expect(outcome.status).toBe("failed");
  });
});

describe("detectOperatorIntent — Wave 1 surfaces", () => {
  it("extracts complete plain-words orders, stated fields only", () => {
    expect(detectOperatorIntent("Make me a beat with a dark trap vibe")).toEqual({
      toolId: "generate.beat",
      args: { vibe: "dark trap", genre: "trap" },
    });
    expect(detectOperatorIntent('Make cover art for "Midnight Run" by Wave King')).toEqual({
      toolId: "generate.coverart",
      args: { songTitle: "Midnight Run", artistName: "Wave King" },
    });
    expect(detectOperatorIntent("Make a thumbnail showing a shark wearing a crown")).toEqual({
      toolId: "generate.thumbnail",
      args: { prompt: "a shark wearing a crown" },
    });
    expect(detectOperatorIntent("Write a script about starting a label for youtube, medium length, educational tone")).toEqual({
      toolId: "write.script",
      args: { topic: "starting a label", platform: "youtube", length: "medium", tone: "educational" },
    });
    expect(detectOperatorIntent("Write titles for my video about quitting my job for youtube")).toEqual({
      toolId: "write.titles",
      args: { topic: "quitting my job", platform: "youtube" },
    });
    expect(detectOperatorIntent("Write hooks for a tutorial video about editing vocals")).toEqual({
      toolId: "write.hook",
      args: { videoType: "tutorial", topic: "editing vocals" },
    });
    expect(detectOperatorIntent("Write a call to action for my video about my new single to get subscribers")).toEqual({
      toolId: "write.cta",
      args: { videoTopic: "my new single", ctaGoal: "subscribe" },
    });
    expect(detectOperatorIntent(`Write a sponsor pitch for deal ${DEAL_ID}, niche: hip-hop artist`)).toEqual({
      toolId: "sponsors.pitch",
      args: { dealId: DEAL_ID, niche: "hip-hop artist" },
    });
    expect(detectOperatorIntent("Find my sponsor matches, niche: fitness coach")).toEqual({
      toolId: "sponsors.match",
      args: { niche: "fitness coach" },
    });
    expect(detectOperatorIntent("Find brand deals for a music creator, audience 10k-50k, platforms youtube and instagram, content style tutorials")).toEqual({
      toolId: "deals.find",
      args: { niche: "music creator", audienceSize: "10k-50k", platforms: ["youtube", "instagram"], contentStyle: "tutorials" },
    });
    expect(detectOperatorIntent("Generate an invoice for Acme Brands from Wave King for a sponsored post, $500, due 2026-12-20")).toEqual({
      toolId: "money.invoice",
      args: { brandName: "Acme Brands", creatorName: "Wave King", itemDescription: "sponsored post", amount: 500, dueDate: "2026-12-20" },
    });
    expect(detectOperatorIntent('Publish my album "Midnight Tapes"')).toEqual({
      toolId: "publish.album",
      args: { album: "Midnight Tapes" },
    });
    expect(detectOperatorIntent("Publish my album")).toEqual({ toolId: "publish.album", args: {} });
    expect(detectOperatorIntent("Make my press kit, handle wave-king, artist name Wave King")).toEqual({
      toolId: "presskit.generate",
      args: { handle: "wave-king", artist_name: "Wave King" },
    });
    expect(detectOperatorIntent('Write a product description for "Crown Snapback"')).toEqual({
      toolId: "shops.product-description",
      args: { productName: "Crown Snapback" },
    });
  });

  it("does not hijack sibling asks", () => {
    /* A video ABOUT thumbnails is a video, not a thumbnail batch. */
    expect(detectOperatorIntent("Make a video about thumbnail styles")?.toolId).toBe("generate.video");
    /* Cover art for a song is cover art, not a song generation. */
    expect(detectOperatorIntent("Make cover art for my new song")?.toolId).toBe("generate.coverart");
    /* Plain song and bio-publish asks keep their original tools. */
    expect(detectOperatorIntent("Make me a song about summer nights for 30 seconds")?.toolId).toBe("generate.song.short");
    expect(detectOperatorIntent("Publish my bio page")?.toolId).toBe("bio.publish");
    /* Brand deals (the finder) is not the on-site sponsor matcher. */
    expect(detectOperatorIntent("Find brand deals for a music creator")?.toolId).toBe("deals.find");
    /* Informational questions are not orders. */
    expect(detectOperatorIntent("How do I make a beat?")).toBeNull();
    expect(detectOperatorIntent("What does an invoice cost?")).toBeNull();
    expect(detectOperatorIntent("Where is the press kit page?")).toBeNull();
  });
});
