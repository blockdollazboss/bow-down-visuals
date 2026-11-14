/**
 * Operator build-order item ① — the publish.track hand (Tier 3, FREE).
 *
 * The scope's Tier-3 table row "Publish my track" had a live rail
 * (POST /api/publish/track) but no operator tool. This suite pins the
 * hand that completes the row, at the executor level with the REAL
 * registry, catalog, validator and handler; only the rails' cores
 * (the provider edge) and the db are faked, in operator-tier3.test.ts
 * style:
 *
 *  - the catalog entry exists at tier 3 with priceVb null — the rail
 *    charges NOTHING ("Free — no credits charged", routes/publish.ts),
 *    so no price is invented and none is quoted or charged
 *  - because it is free, proposeAction refuses it as not_charged (no
 *    pending row, no confirmation) and it runs through the executor's
 *    normal free path, audit row included
 *  - the validator asks when the title or the audio link is missing —
 *    it never invents either — and when the member has no artist
 *    profile it tells them to create one first
 *  - profile resolution is server-side: the member's owned creator
 *    profile (creator_profiles, one per member) — the first owned
 *    profile, mirroring the Publish page's list[0]; an explicitly
 *    named profile is honored only when it is the member's own
 *  - the handler rides runPublishTrack with the rail's own body shape
 *    (profile_id / title / audio_url / is_published: true)
 *  - deterministic intent fires on clear publish asks (and extracts
 *    only what was stated), never on a bio-publish ask, a song-making
 *    ask, or a question about publishing
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";

const MEMBER = "00000000-0000-4000-8000-000000000111";
const OTHER = "00000000-0000-4000-8000-000000000222";
const PROFILE = "00000000-0000-4000-8000-0000000000a1";
const PROFILE2 = "00000000-0000-4000-8000-0000000000a2";
const FOREIGN_PROFILE = "00000000-0000-4000-8000-0000000000b9";
const TRACK_ID = "00000000-0000-4000-8000-0000000000c5";
const AUDIO = "https://cdn.example/neon-crown.mp3";

const state = vi.hoisted(() => ({
  balance: 100_000,
  cores: {
    song: vi.fn(async (..._a: unknown[]) => ({
      status: 200,
      body: { songId: "song-1", creditsRemaining: 99_600 },
    })),
    videoSubmit: vi.fn(async (..._a: unknown[]) => ({
      status: 200,
      body: { taskId: "task-1", creditCost: 400, model: "gen4.5" },
    })),
    videoPoll: vi.fn(async (..._a: unknown[]) => ({
      status: 200,
      body: { status: "succeeded", storageRef: "supabase://generated-clips/clips/x.mp4", url: "https://signed.example/x" },
    })),
    clipSave: vi.fn(async (..._a: unknown[]) => ({ status: 201, body: { id: "clip-1" } })),
    bioPublish: vi.fn(async (..._a: unknown[]) => ({
      status: 200,
      body: { ok: true, url: "https://bowdownvisuals.com/bio/wave-king", slug: "wave-king", creditsRemaining: 99_900 },
    })),
    brandKit: vi.fn(async (..._a: unknown[]) => ({
      status: 200,
      body: { brandName: "Wave Kings", kit: {}, brandKit: {}, saved: true, creditsRemaining: 99_800 },
    })),
    headshot: vi.fn(async (..._a: unknown[]) => ({
      status: 200,
      body: { taskId: "headshot-1", status: "succeeded", url: "https://cdn.example/headshot.png", path: "u/generated/headshot-1.png", creditCost: 100 },
    })),
    streamPack: vi.fn(async (..._a: unknown[]) => ({
      status: 200,
      body: { asset: "screen-starting", label: "Starting Soon Screen", url: "https://signed.example/pack.png", creditCost: 100 },
    })),
    ugcCreate: vi.fn(async (..._a: unknown[]) => ({
      status: 201,
      body: { ad: { id: "00000000-0000-4000-8000-0000000000c9" } },
    })),
    ugcGenerate: vi.fn(async (..._a: unknown[]) => ({
      status: 200,
      body: { ad: { id: "ad" }, creditsUsed: 400, creditsRemaining: 99_600 },
    })),
    ugcPersona: vi.fn(async (..._a: unknown[]) => ({
      status: 200,
      body: { personaUrl: "https://cdn.example/persona.png", creditsUsed: 100, creditsRemaining: 99_900 },
    })),
    publishTrack: vi.fn(async (..._a: unknown[]) => ({
      status: 201,
      body: {
        track: {
          id: TRACK_ID,
          profile_id: PROFILE,
          title: "Neon Crown",
          audio_url: AUDIO,
          is_published: true,
        },
      },
    })),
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
    creatorProfiles: actual.creatorProfilesTable,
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
  SongTooLongError: class SongTooLongError extends Error {
    readonly lengthMs: number;
    readonly maxLengthMs: number;
    constructor(lengthMs: number) {
      super(
        `That song is ${Math.round(lengthMs / 1000)} seconds long — songs can be up to 10 minutes (600 seconds). ` +
          `Pick a length of 10 minutes or less and try again. Nothing was charged.`,
      );
      this.name = "SongTooLongError";
      this.lengthMs = lengthMs;
      this.maxLengthMs = 600_000;
    }
  },
  creditCostForLength: (lengthMs: number) => {
    if (lengthMs <= 60_000) return 400;
    if (lengthMs <= 180_000) return 800;
    return 1200;
  },
  clampLengthMs: (raw: unknown) => {
    const n = Number(raw);
    if (!Number.isFinite(n) || n <= 0) return 60_000;
    const ms = Math.round(n * 1000);
    return Math.min(300_000, Math.max(10_000, ms));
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
vi.mock("../../routes/publish", () => ({
  runPublishTrack: (...a: unknown[]) => state.cores.publishTrack(...a),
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
  STREAM_PACK_ASSETS: [
    { key: "screen-starting", label: "Starting Soon Screen" },
    { key: "webcam-frame", label: "Webcam Frame" },
  ],
  runGenerateStreamPack: (...a: unknown[]) => state.cores.streamPack(...a),
}));
vi.mock("../../routes/ugc-ads", () => ({
  UGC_VIDEO_CREDIT_COST: 400,
  UGC_PERSONA_CREDIT_COST: 100,
  UGC_STYLES: ["unboxing", "honest-review", "problem-fix", "grwm"],
  normalizeScript: (raw: unknown) => {
    if (!raw || typeof raw !== "object") return null;
    const s = raw as any;
    const hook = typeof s.hook === "string" ? s.hook.trim() : "";
    const cta = typeof s.cta === "string" ? s.cta.trim() : "";
    const lines = Array.isArray(s.lines)
      ? s.lines.filter((l: unknown) => typeof l === "string" && l.trim()).map((l: string) => l.trim())
      : [];
    if (!hook || !cta || lines.length === 0 || lines.length > 6) return null;
    return { hook, lines, cta };
  },
  runCreateUgcAd: (...a: unknown[]) => state.cores.ugcCreate(...a),
  runGenerateUgcAd: (...a: unknown[]) => state.cores.ugcGenerate(...a),
  runGenerateUgcPersona: (...a: unknown[]) => state.cores.ugcPersona(...a),
}));

import { executeAction, proposeAction } from "../operator-executor";
import { getTool } from "../operator-tools";
import { OPERATOR_TOOL_DEFS, toolIsCharged } from "../operator-tool-catalog";
import {
  composeCapabilityReply,
  detectOperatorIntent,
  processOperatorIntentTurn,
  processOperatorReply,
} from "../operator-chat";

function auditRows() {
  return h.fake.store("operatorActions").rows;
}
function pendingRows() {
  return h.fake.store("operatorPendingActions").rows;
}
function seedProfile(userId = MEMBER, id = PROFILE) {
  h.fake.seed("creatorProfiles", [{ id, userId, slug: "wave-king" }]);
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

describe("catalog — the scope table's missing row, at its true price (none)", () => {
  it("publish.track is Tier 3, priceVb null, with a handler and a validator", () => {
    const def = OPERATOR_TOOL_DEFS.find((t) => t.id === "publish.track")!;
    expect(def).toBeTruthy();
    expect(def.tier).toBe(3);
    expect(def.name).toBe("Publish my track");
    expect(def.priceVb).toBeNull();
    expect(toolIsCharged(def)).toBe(false);
    const tool = getTool("publish.track")!;
    expect(typeof tool.handler).toBe("function");
    expect(typeof tool.validateArgs).toBe("function");
  });

  it("a free tool is never proposed for confirmation — proposeAction refuses not_charged, no pending row", async () => {
    seedProfile();
    const proposal = await proposeAction({
      userId: MEMBER,
      toolId: "publish.track",
      args: { title: "Neon Crown", audioUrl: AUDIO },
      channel: "chat",
    });
    expect(proposal).toMatchObject({ status: "refused", reason: "not_charged" });
    expect(pendingRows()).toHaveLength(0);
    expect(state.cores.publishTrack).not.toHaveBeenCalled();
  });

  it("the charged-actions capability list does not sell a free tool as charged", () => {
    expect(composeCapabilityReply()).not.toContain("Publish my track");
  });
});

describe("validator — asks, never invents (proposal time)", () => {
  const validate = (args: Record<string, unknown>, userId = MEMBER) =>
    getTool("publish.track")!.validateArgs!({ userId, args });

  it("missing title → asks for the title; missing audio link → asks for the link; the rail is never touched", async () => {
    seedProfile();
    const noTitle = await validate({ audioUrl: AUDIO });
    expect(noTitle.ok).toBe(false);
    if (!noTitle.ok) expect(noTitle.askText).toContain("title");
    const noAudio = await validate({ title: "Neon Crown" });
    expect(noAudio.ok).toBe(false);
    if (!noAudio.ok) expect(noAudio.askText).toContain("link");
    expect(state.cores.publishTrack).not.toHaveBeenCalled();
  });

  it("no artist profile → honest ask to create the profile first", async () => {
    const verdict = await validate({ title: "Neon Crown", audioUrl: AUDIO });
    expect(verdict.ok).toBe(false);
    if (!verdict.ok) expect(verdict.askText).toContain("artist profile");
    expect(state.cores.publishTrack).not.toHaveBeenCalled();
  });

  it("one owned profile → normalized args bake that profileId, isPublished true, and only the optionals the member gave", async () => {
    seedProfile();
    const verdict = await validate({
      title: "Neon Crown",
      audioUrl: AUDIO,
      genre: "Hip-Hop",
      category: "music",
      tags: ["crown", "anthem"],
    });
    expect(verdict.ok).toBe(true);
    if (verdict.ok) {
      expect(verdict.args).toEqual({
        profileId: PROFILE,
        title: "Neon Crown",
        audioUrl: AUDIO,
        isPublished: true,
        genre: "Hip-Hop",
        category: "music",
        tags: ["crown", "anthem"],
      });
    }
  });

  it("several owned profiles → the first owned profile wins (the Publish page's list[0] rule)", async () => {
    seedProfile(MEMBER, PROFILE);
    seedProfile(MEMBER, PROFILE2);
    const verdict = await validate({ title: "Neon Crown", audioUrl: AUDIO });
    expect(verdict.ok).toBe(true);
    if (verdict.ok) expect(verdict.args["profileId"]).toBe(PROFILE);
  });

  it("an explicitly named profile is honored only when it is the member's own", async () => {
    seedProfile(MEMBER, PROFILE);
    seedProfile(OTHER, FOREIGN_PROFILE);
    const foreign = await validate({ title: "Neon Crown", audioUrl: AUDIO, profileId: FOREIGN_PROFILE });
    expect(foreign.ok).toBe(false);
    if (!foreign.ok) expect(foreign.askText).toContain("isn't on your account");
    const own = await validate({ title: "Neon Crown", audioUrl: AUDIO, profileId: PROFILE });
    expect(own.ok).toBe(true);
  });
});

describe("handler — the free executor path, riding the rail's core", () => {
  it("happy path: publishes as the caller with the rail's body shape, charges 0, audits done with the tool id", async () => {
    seedProfile();
    const outcome = await executeAction({
      userId: MEMBER,
      toolId: "publish.track",
      /* No profileId in the args: the handler resolves it server-side. */
      args: { title: "Neon Crown", audioUrl: AUDIO, genre: "Hip-Hop" },
      channel: "chat",
    });
    expect(outcome.status).toBe("done");
    expect(outcome.priceCharged).toBe(0);
    expect(outcome.priceQuoted ?? null).toBeNull();
    expect(outcome.replyText).toContain("Neon Crown");
    expect(outcome.replyText).toContain("live on your artist profile");
    expect(state.cores.publishTrack).toHaveBeenCalledTimes(1);
    const [deps, body] = (state.cores.publishTrack as any).mock.calls[0];
    expect(deps.userId).toBe(MEMBER);
    expect(body).toEqual({
      profile_id: PROFILE,
      title: "Neon Crown",
      audio_url: AUDIO,
      is_published: true,
      genre: "Hip-Hop",
    });
    const done = auditRows().find((r: any) => r.result === "done");
    expect(done).toMatchObject({
      toolId: "publish.track",
      tier: 3,
      target: TRACK_ID,
      priceQuoted: null,
      priceCharged: 0,
    });
    expect(pendingRows()).toHaveLength(0);
  });

  it("no profile → the handler fails honestly (audited failed) and the rail is never called", async () => {
    const outcome = await executeAction({
      userId: MEMBER,
      toolId: "publish.track",
      args: { title: "Neon Crown", audioUrl: AUDIO },
      channel: "chat",
    });
    expect(outcome.status).toBe("failed");
    expect(state.cores.publishTrack).not.toHaveBeenCalled();
    const failed = auditRows().find((r: any) => r.result === "failed");
    expect(failed).toBeTruthy();
    expect(failed.resultReason).toContain("artist profile");
    expect(failed.priceCharged ?? null).toBeNull();
  });

  it("missing title or audio link at execution → failed, never published on invented details", async () => {
    seedProfile();
    const noTitle = await executeAction({
      userId: MEMBER,
      toolId: "publish.track",
      args: { audioUrl: AUDIO },
      channel: "chat",
    });
    expect(noTitle.status).toBe("failed");
    const noAudio = await executeAction({
      userId: MEMBER,
      toolId: "publish.track",
      args: { title: "Neon Crown" },
      channel: "chat",
    });
    expect(noAudio.status).toBe("failed");
    expect(state.cores.publishTrack).not.toHaveBeenCalled();
    expect(auditRows().some((r: any) => r.result === "done")).toBe(false);
  });

  it("a rail refusal (403, not the member's profile) audits failed with the rail's own message", async () => {
    seedProfile();
    (state.cores.publishTrack as any).mockResolvedValueOnce({
      status: 403,
      body: { error: "This profile does not belong to your account." },
    });
    const outcome = await executeAction({
      userId: MEMBER,
      toolId: "publish.track",
      args: { profileId: PROFILE, title: "Neon Crown", audioUrl: AUDIO, isPublished: true },
      channel: "chat",
    });
    expect(outcome.status).toBe("failed");
    const failed = auditRows().find((r: any) => r.result === "failed");
    expect(failed.resultReason).toContain("does not belong to your account");
    expect(auditRows().some((r: any) => r.result === "done")).toBe(false);
  });
});

describe("chat paths — marker and deterministic intent", () => {
  it("a marker with title + audio link executes free through the executor (no confirmation)", async () => {
    seedProfile();
    const turn = await processOperatorReply({
      userId: MEMBER,
      channel: "chat_text",
      modelReply: `On it. [[DO:publish.track {"title":"Neon Crown","audioUrl":"${AUDIO}"}]]`,
    });
    expect(turn?.action).toMatchObject({ toolId: "publish.track", status: "done", priceCharged: 0 });
    expect(turn?.replyText).toContain("live on your artist profile");
    expect(state.cores.publishTrack).toHaveBeenCalledTimes(1);
    expect(pendingRows()).toHaveLength(0);
  });

  it("a marker with no details asks (missing_args) and publishes nothing", async () => {
    seedProfile();
    const turn = await processOperatorReply({
      userId: MEMBER,
      channel: "chat_text",
      modelReply: `On it. [[DO:publish.track]]`,
    });
    expect(turn?.action).toMatchObject({ toolId: "publish.track", status: "refused", reason: "missing_args" });
    expect(turn?.replyText).toContain("title");
    expect(state.cores.publishTrack).not.toHaveBeenCalled();
  });

  it("a COMPLETE deterministic publish order runs in the intent turn; an incomplete one falls through to the model path", async () => {
    seedProfile();
    const complete = await processOperatorIntentTurn({
      userId: MEMBER,
      channel: "chat_text",
      message: `Publish my track "Neon Crown" ${AUDIO}`,
    });
    expect(complete?.action).toMatchObject({ toolId: "publish.track", status: "done", priceCharged: 0 });
    expect(state.cores.publishTrack).toHaveBeenCalledTimes(1);

    const incomplete = await processOperatorIntentTurn({
      userId: MEMBER,
      channel: "chat_text",
      message: "Publish my track",
    });
    expect(incomplete).toBeNull();
    expect(state.cores.publishTrack).toHaveBeenCalledTimes(1);
  });
});

describe("detectOperatorIntent — publish asks in, boundaries clean", () => {
  it("fires on clear publish imperatives", () => {
    expect(detectOperatorIntent("Publish my track")).toEqual({ toolId: "publish.track", args: {} });
    expect(detectOperatorIntent("Publish my song")).toEqual({ toolId: "publish.track", args: {} });
    expect(detectOperatorIntent("Put my track up")).toEqual({ toolId: "publish.track", args: {} });
    expect(detectOperatorIntent("Please publish my track")).toEqual({ toolId: "publish.track", args: {} });
  });

  it("extracts only the title and audio link the member actually stated", () => {
    expect(detectOperatorIntent(`Publish my track "Neon Crown" ${AUDIO}`)).toEqual({
      toolId: "publish.track",
      args: { title: "Neon Crown", audioUrl: AUDIO },
    });
    const bare = detectOperatorIntent("Publish my track");
    expect(bare?.args).not.toHaveProperty("title");
    expect(bare?.args).not.toHaveProperty("audioUrl");
  });

  it("a bio-publish ask does NOT route here — bio.publish keeps it", () => {
    expect(detectOperatorIntent("Publish my bio page")?.toolId).toBe("bio.publish");
    expect(detectOperatorIntent("Publish my bio")?.toolId).toBe("bio.publish");
  });

  it("a song-MAKING ask does NOT route here — the song tiers keep it", () => {
    expect(detectOperatorIntent("Make me a song about summer nights for 30 seconds")).toEqual({
      toolId: "generate.song.short",
      args: { prompt: "summer nights", lengthSeconds: 30 },
    });
    expect(detectOperatorIntent("Make me a track about summer nights for 30 seconds")?.toolId).toBe(
      "generate.song.short",
    );
  });

  it("questions about publishing are NOT orders", () => {
    expect(detectOperatorIntent("How do I publish a track?")).toBeNull();
    expect(detectOperatorIntent("What does publishing a track cost?")).toBeNull();
    expect(detectOperatorIntent("Where is the publish page?")).toBeNull();
  });
});
