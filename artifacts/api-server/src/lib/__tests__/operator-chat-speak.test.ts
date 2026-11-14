/**
 * Spoken-reply lane — the operator's chat.speak tool (Tier 3), tested
 * at the executor level with the REAL registry, catalog, validator
 * and handler; only the rails' cores (the provider edge) and the db
 * are faked, in the operator-tier3.test.ts style. The chat-speak
 * core itself is pinned against the real handler in
 * routes/__tests__/chat-speak-core.test.ts.
 *
 * Pins:
 *  - the catalog price IS the rail's CHAT_SPEAK_CREDITS (100)
 *  - the validator asks with no text, and refuses over-cap text
 *    honestly (never truncates) — nothing is proposed either way
 *  - a confirmed speak runs the core exactly once, AS the member,
 *    with the confirmation's idempotency key riding into the rail,
 *    and the reply carries the playable audio URL
 *  - voice_not_ready surfaces as an honest failure (audited failed
 *    with the rail's own words), never a success
 *  - a provider failure likewise audits failed, no charge claimed
 *  - intent: clear speak asks are recognized; explicit words are
 *    carried as the text; a bare ask carries NO text (the intent
 *    turn falls through — the marker path owns the reply's words);
 *    informational questions about speaking are not orders
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";

const MEMBER = "00000000-0000-4000-8000-000000000051";

const state = vi.hoisted(() => ({
  balance: 100_000,
  speakMode: "ok" as "ok" | "not_ready" | "provider_fail",
  cores: {
    song: vi.fn(async (..._a: unknown[]) => ({ status: 200, body: { songId: "song-1" } })),
    videoSubmit: vi.fn(async (..._a: unknown[]) => ({ status: 200, body: { taskId: "task-1" } })),
    videoPoll: vi.fn(async (..._a: unknown[]) => ({ status: 200, body: { status: "succeeded" } })),
    clipSave: vi.fn(async (..._a: unknown[]) => ({ status: 201, body: { id: "clip-1" } })),
    bioPublish: vi.fn(async (..._a: unknown[]) => ({ status: 200, body: { ok: true, url: "https://x/bio", slug: "s" } })),
    brandKit: vi.fn(async (..._a: unknown[]) => ({ status: 200, body: { brandName: "B", saved: true } })),
    headshot: vi.fn(async (..._a: unknown[]) => ({ status: 200, body: { url: "https://cdn.example/h.png", path: "p" } })),
    streamPack: vi.fn(async (..._a: unknown[]) => ({ status: 200, body: { asset: "screen-starting", label: "Starting Soon Screen" } })),
    ugcCreate: vi.fn(async (..._a: unknown[]) => ({ status: 201, body: { ad: { id: "ad-1" } } })),
    ugcGenerate: vi.fn(async (..._a: unknown[]) => ({ status: 200, body: {} })),
    ugcPersona: vi.fn(async (..._a: unknown[]) => ({ status: 200, body: { personaUrl: "https://cdn.example/p.png" } })),
    speak: vi.fn(async (..._a: unknown[]) => {
      if (state.speakMode === "not_ready") {
        return {
          status: 503,
          body: {
            error: "voice_not_ready",
            message:
              "Thy Cheat Code's voice is still being cast — spoken replies aren't ready yet. Nothing was charged.",
          },
        };
      }
      if (state.speakMode === "provider_fail") {
        return {
          status: 502,
          body: { error: "Voice generation failed — your Visual Bucs were refunded. Please try again." },
        };
      }
      return {
        status: 200,
        body: {
          audioUrl: "https://storage.example/user-1/chat-speak/abc.mp3",
          audioRef: "generated-clips/user-1/chat-speak/abc.mp3",
          audioPlayUrl: "https://storage.example/user-1/chat-speak/abc.mp3?signed=play",
          creditsUsed: 100,
          creditsRemaining: 99_900,
        },
      };
    }),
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
  });
  h.fake = fake;
  return { ...actual, db: fake.db };
});

vi.mock("../credits", () => ({
  getCreditBalance: async (_userId: string) => state.balance,
}));

vi.mock("../../routes/generate/music-audio", () => ({
  MAX_LENGTH_MS: 600_000,
  SONG_PRICE_TIERS: [
    { maxLengthMs: 60_000, cost: 400 },
    { maxLengthMs: 180_000, cost: 800 },
    { maxLengthMs: 300_000, cost: 1_200 },
    { maxLengthMs: 600_000, cost: 2_400 },
  ],
  SongTooLongError: class SongTooLongError extends Error {},
  creditCostForLength: (lengthMs: number) => {
    if (lengthMs <= 60_000) return 400;
    if (lengthMs <= 180_000) return 800;
    return 1200;
  },
  clampLengthMs: (raw: unknown) => {
    const n = Number(raw);
    if (!Number.isFinite(n) || n <= 0) return 60_000;
    return Math.min(300_000, Math.max(10_000, Math.round(n * 1000)));
  },
  runGenerateMusicAudio: (...a: unknown[]) => state.cores.song(...a),
}));
vi.mock("../../routes/generate/runway-clip", () => ({
  runSubmitRunwayClip: (...a: unknown[]) => state.cores.videoSubmit(...a),
  runPollRunwayClip: (...a: unknown[]) => state.cores.videoPoll(...a),
}));
vi.mock("../../routes/generated-clips", () => ({
  runSaveGeneratedClip: (...a: unknown[]) => state.cores.clipSave(...a),
}));
vi.mock("../../routes/bio-pages", () => ({
  PUBLISH_COST: 100,
  runPublishBioPage: (...a: unknown[]) => state.cores.bioPublish(...a),
}));
vi.mock("../../routes/generate/brand-kit", () => ({
  BRAND_KIT_COST: 200,
  runGenerateBrandKit: (...a: unknown[]) => state.cores.brandKit(...a),
}));
vi.mock("../../routes/generate/headshot-studio", () => ({
  HEADSHOT_CREDITS: 100,
  HEADSHOT_STUDIO_CREDIT_COST: 100,
  runGenerateHeadshot: (...a: unknown[]) => state.cores.headshot(...a),
}));
vi.mock("../../routes/generate/stream-pack", () => ({
  STREAM_PACK_CREDIT_COST: 100,
  STREAM_PACK_ASSETS: [{ key: "screen-starting", label: "Starting Soon Screen" }],
  runGenerateStreamPack: (...a: unknown[]) => state.cores.streamPack(...a),
}));
vi.mock("../../routes/ugc-ads", () => ({
  UGC_VIDEO_CREDIT_COST: 400,
  UGC_PERSONA_CREDIT_COST: 100,
  UGC_STYLES: ["unboxing", "honest-review", "problem-fix", "grwm"],
  normalizeScript: (_raw: unknown) => null,
  runCreateUgcAd: (...a: unknown[]) => state.cores.ugcCreate(...a),
  runGenerateUgcAd: (...a: unknown[]) => state.cores.ugcGenerate(...a),
  runGenerateUgcPersona: (...a: unknown[]) => state.cores.ugcPersona(...a),
}));
/* The speak core: the real constants (spread from the light pricing
   module) + a state-driven fake core with the rail's own result
   shapes. The REAL core is pinned in chat-speak-core.test.ts. */
vi.mock("../../routes/chat-speak", async () => {
  const pricing = await import("../../routes/chat-speak-pricing");
  return { ...pricing, runChatSpeak: (...a: unknown[]) => state.cores.speak(...a) };
});

import { executeAction, proposeAction } from "../operator-executor";
import { getTool } from "../operator-tools";
import { OPERATOR_TOOL_DEFS } from "../operator-tool-catalog";
import { detectOperatorIntent, processOperatorIntentTurn } from "../operator-chat";
import { CHAT_SPEAK_CREDITS, MAX_SPEAK_TEXT_CHARS } from "../../routes/chat-speak-pricing";

function auditRows() {
  return h.fake.store("operatorActions").rows;
}
function pendingRows() {
  return h.fake.store("operatorPendingActions").rows;
}

beforeEach(() => {
  h.fake.clear();
  state.balance = 100_000;
  state.speakMode = "ok";
  for (const fn of Object.values(state.cores)) (fn as any).mockClear();
  delete process.env["OPERATOR_HANDS_ENABLED"];
});
afterEach(() => {
  delete process.env["OPERATOR_HANDS_ENABLED"];
});

async function proposeAndConfirm(args: Record<string, unknown>) {
  const proposal = await proposeAction({ userId: MEMBER, toolId: "chat.speak", args, channel: "chat" });
  if (proposal.status !== "proposed") throw new Error(`expected proposed, got ${JSON.stringify(proposal)}`);
  const row = pendingRows().find((r: any) => r.id === proposal.pendingId);
  const outcome = await executeAction({
    userId: MEMBER,
    toolId: "chat.speak",
    args: (row?.args as Record<string, unknown>) ?? args,
    channel: "chat",
    pendingId: proposal.pendingId,
  });
  return { proposal, outcome };
}

describe("chat.speak — catalog + price pin", () => {
  it("is a Tier 3 tool priced at the rail's own CHAT_SPEAK_CREDITS", () => {
    const def = OPERATOR_TOOL_DEFS.find((t) => t.id === "chat.speak")!;
    expect(def.tier).toBe(3);
    expect(def.name).toBe("Say that out loud");
    expect(def.priceVb).toBe(CHAT_SPEAK_CREDITS);
    expect(CHAT_SPEAK_CREDITS).toBe(100);
    const tool = getTool("chat.speak")!;
    expect(typeof tool.handler).toBe("function");
    expect(typeof tool.validateArgs).toBe("function");
  });
});

describe("chat.speak — validator", () => {
  it("asks when no text is given — nothing is proposed", async () => {
    const proposal = await proposeAction({ userId: MEMBER, toolId: "chat.speak", args: {}, channel: "chat" });
    expect(proposal.status).toBe("refused");
    if (proposal.status === "refused") {
      expect(proposal.reason).toBe("missing_args");
      expect(proposal.askText).toContain("What should I say out loud?");
    }
    expect(pendingRows()).toHaveLength(0);
    expect(state.cores.speak).not.toHaveBeenCalled();
  });

  it("asks on whitespace-only text", async () => {
    const proposal = await proposeAction({
      userId: MEMBER, toolId: "chat.speak", args: { text: "   " }, channel: "chat",
    });
    expect(proposal.status).toBe("refused");
    expect(pendingRows()).toHaveLength(0);
  });

  it("refuses over-cap text honestly — never truncates, nothing proposed", async () => {
    const proposal = await proposeAction({
      userId: MEMBER,
      toolId: "chat.speak",
      args: { text: "x".repeat(MAX_SPEAK_TEXT_CHARS + 1) },
      channel: "chat",
    });
    expect(proposal.status).toBe("refused");
    if (proposal.status === "refused") {
      expect(proposal.reason).toBe("missing_args");
      expect(proposal.askText).toContain("too long to speak");
    }
    expect(pendingRows()).toHaveLength(0);
    expect(state.cores.speak).not.toHaveBeenCalled();
  });

  it("accepts text exactly at the cap", async () => {
    const proposal = await proposeAction({
      userId: MEMBER,
      toolId: "chat.speak",
      args: { text: "x".repeat(MAX_SPEAK_TEXT_CHARS) },
      channel: "chat",
    });
    expect(proposal.status).toBe("proposed");
  });
});

describe("chat.speak — confirmed execution rides the core", () => {
  it("happy path: one core call as the member, confirmation key rides in, reply carries the playable URL", async () => {
    const { proposal, outcome } = await proposeAndConfirm({ text: "Welcome to the palace." });
    expect(proposal.priceQuoted).toBe(100);
    expect(outcome.status).toBe("done");
    expect(outcome.priceCharged).toBe(100);
    expect(outcome.replyText).toContain("https://storage.example/user-1/chat-speak/abc.mp3?signed=play");
    expect(state.cores.speak).toHaveBeenCalledTimes(1);
    const [deps, input] = (state.cores.speak as any).mock.calls[0];
    expect(deps.userId).toBe(MEMBER);
    expect(input.text).toBe("Welcome to the palace.");
    expect(input.idempotencyKey).toBe(`operator:${proposal.pendingId}`);
    const done = auditRows().find((r: any) => r.result === "done");
    expect(done).toMatchObject({ toolId: "chat.speak", priceQuoted: 100, priceCharged: 100 });
  });

  it("voice_not_ready → honest failure, audited with the rail's words, no success claimed", async () => {
    state.speakMode = "not_ready";
    const { outcome } = await proposeAndConfirm({ text: "Welcome to the palace." });
    expect(outcome.status).toBe("failed");
    expect(auditRows().some((r: any) => r.result === "done")).toBe(false);
    const failed = auditRows().find((r: any) => r.result === "failed");
    expect(failed.resultReason).toContain("still being cast");
    expect(failed.priceCharged ?? null).toBeNull();
  });

  it("provider failure → honest failure, audited, no done row", async () => {
    state.speakMode = "provider_fail";
    const { outcome } = await proposeAndConfirm({ text: "Welcome to the palace." });
    expect(outcome.status).toBe("failed");
    expect(auditRows().some((r: any) => r.result === "done")).toBe(false);
    const failed = auditRows().find((r: any) => r.result === "failed");
    expect(failed.resultReason).toContain("refunded");
  });

  it("never runs without a confirmation", async () => {
    const outcome = await executeAction({
      userId: MEMBER, toolId: "chat.speak", args: { text: "Sneaky." }, channel: "chat",
    });
    expect(outcome.status).toBe("refused");
    expect(outcome.reason).toBe("no_confirmation");
    expect(state.cores.speak).not.toHaveBeenCalled();
  });
});

describe("chat.speak — deterministic intent", () => {
  it("recognizes the clear speak asks", () => {
    expect(detectOperatorIntent("Say that out loud")?.toolId).toBe("chat.speak");
    expect(detectOperatorIntent("Read it to me")?.toolId).toBe("chat.speak");
    expect(detectOperatorIntent("Speak that")?.toolId).toBe("chat.speak");
    expect(detectOperatorIntent("Can you say that out loud?")?.toolId).toBe("chat.speak");
    expect(detectOperatorIntent("Please read that back to me")?.toolId).toBe("chat.speak");
  });

  it("a bare ask carries NO text — nothing is fabricated to speak", () => {
    expect(detectOperatorIntent("Say that out loud")?.args).toEqual({});
    expect(detectOperatorIntent("Read it to me")?.args).toEqual({});
    expect(detectOperatorIntent("Say my quests out loud")?.args).toEqual({});
  });

  it("carries the member's explicit words as the text", () => {
    expect(detectOperatorIntent('Say "Welcome home, creator" out loud')?.args).toEqual({
      text: "Welcome home, creator",
    });
    expect(detectOperatorIntent("Read this back to me: Your quests are ready")?.args).toEqual({
      text: "Your quests are ready",
    });
    expect(detectOperatorIntent("Say welcome to the palace out loud")?.args).toEqual({
      text: "welcome to the palace",
    });
  });

  it("informational questions about speaking are not orders", () => {
    expect(detectOperatorIntent("How do I get a reply read out loud?")).toBeNull();
    expect(detectOperatorIntent("How can I make it say that out loud?")).toBeNull();
  });

  it("the intent turn falls through on a bare ask (the marker path owns the reply's words)", async () => {
    const turn = await processOperatorIntentTurn({
      userId: MEMBER, channel: "chat", message: "Say that out loud",
    });
    expect(turn).toBeNull();
    expect(pendingRows()).toHaveLength(0);
  });

  it("the intent turn proposes directly when the member gave the words", async () => {
    const turn = await processOperatorIntentTurn({
      userId: MEMBER, channel: "chat", message: 'Say "Welcome home, creator" out loud',
    });
    expect(turn).not.toBeNull();
    expect(turn!.action).toMatchObject({ toolId: "chat.speak", status: "proposed", priceQuoted: 100 });
    expect(turn!.replyText).toContain("Say that out loud — 100 Visual Bucs");
  });
});
