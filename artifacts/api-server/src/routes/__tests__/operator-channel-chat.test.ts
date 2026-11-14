/**
 * Channel fidelity — end to end over HTTP on BOTH chat surfaces:
 * POST /api/chat and POST /api/free-chat, with the real registry,
 * executor and chat glue; only the model client, the session
 * resolver, credits, the db, and the rails' provider-edge cores are
 * faked (operator-tier3-chat / operator-intent-chat patterns).
 *
 * Pins (operator build-order item ②):
 *  (a) a voice-flagged message (inputChannel: "voice") that triggers
 *      a tool writes audit channel "voice" — free tool via the marker
 *      turn, and a charged tool via the intent turn (pending row
 *      stores voice; the confirming "yes", also voice-flagged,
 *      audits voice)
 *  (b) a plain typed message (no inputChannel) writes "chat_text"
 *  (c) a Tier-4 marker: an admin session's attempt is audited
 *      "admin_command" (derived server-side from the tier — the
 *      request carried NO channel label that could produce it), and
 *      a non-admin's Tier-4 refusal is audited with the same derived
 *      channel + resultReason not_admin
 *  (d) a forged inputChannel ("admin_command", "automatic", junk)
 *      cannot reach the audit row: the request still succeeds and
 *      the row falls back to "chat_text" — and a forged
 *      "admin_command" on a Tier-3 action stays chat_text
 *  (e) free-chat parity: the voice flag works identically on
 *      /api/free-chat (the surface the live widget + mic use)
 */
import { describe, it, expect, vi, beforeAll, afterAll, beforeEach } from "vitest";
import express from "express";
import type { AddressInfo } from "node:net";

const MEMBER = "00000000-0000-4000-8000-0000000000f1";
const ADMIN = "00000000-0000-4000-8000-0000000000f2";
const ADMIN_EMAIL = "king@example.test";
const MEMBER_EMAIL = "member@example.test";

const state = vi.hoisted(() => {
  process.env.CHAT_CREDIT_COST = "0";
  return {
    reply: "All good, fin-friend. 🦈",
    balance: 100_000,
    sfxCalls: [] as unknown[][],
  };
});

const h = vi.hoisted(() => ({ fake: null as any }));

vi.mock("../../lib/ai-clients", () => ({
  getOpenAI: () => ({
    chat: {
      completions: {
        create: async () => ({ choices: [{ message: { content: state.reply } }] }),
      },
    },
  }),
  getTextModel: () => "test-model",
  LOW_REASONING_PARAMS: { reasoning_effort: "low" },
}));

vi.mock("../../lib/optional-auth", () => ({
  resolveOptionalSession: async (req: any) => {
    const user = req.headers["x-test-user"];
    if (user) {
      req.userId = String(user);
      req.userEmail = req.headers["x-test-email"] ? String(req.headers["x-test-email"]) : undefined;
    }
  },
}));

vi.mock("../../middlewares/require-auth", () => ({
  requireAuth: (req: any, res: any, next: any) => {
    const user = req.headers["x-test-user"];
    if (!user) {
      res.status(401).json({ error: "unauthorized" });
      return;
    }
    req.userId = String(user);
    req.userEmail = req.headers["x-test-email"] ? String(req.headers["x-test-email"]) : undefined;
    next();
  },
}));

vi.mock("../../lib/credits", () => {
  class OutOfCreditsError extends Error { readonly code = "OUT_OF_CREDITS"; }
  class LedgerWriteError extends Error { readonly code = "LEDGER_WRITE"; }
  return {
    OutOfCreditsError,
    LedgerWriteError,
    getCreditBalance: async (_userId: string) => state.balance,
    chargeCredits: async () => state.balance,
    refundCredits: async () => state.balance,
    buildChargeIdempotencyKey: () => "test-key",
    voidChargeIdempotencyKey: async () => true,
  };
});

/* No palace is mounted in this process (operator-tier4.test.ts
   pattern): the Tier-4 handlers reach the mounted palace through
   this getter, and a null palace makes an admin's verb fail
   honestly AFTER Gate 2 — without dragging the whole World route
   graph into this suite. */
vi.mock("../world", () => ({
  getActiveWorldPalace: () => null,
}));

vi.mock("@workspace/db", async (importOriginal) => {
  const actual = await importOriginal<any>();
  const { createFakeDb } = await import("./_reach-fake-db");
  const fake = createFakeDb({
    operatorActions: actual.operatorActionsTable,
    operatorPendingActions: actual.operatorPendingActionsTable,
    bioPages: actual.bioPagesTable,
    ugcAds: actual.ugcAdsTable,
  });
  h.fake = fake;
  return { ...actual, db: fake.db };
});

/* Rail provider-edge cores — same stubbing as the Tier-3/intent
   suites; only the SFX core is exercised here, the rest keep the
   real registry's imports resolvable. */
vi.mock("../generate/bio-generator", () => ({
  BIO_COST: 100,
  generateBiosForUser: async () => ({
    bios: [{ platform: "Instagram", bio: "ig bio", charCount: 6, limit: 150 }],
    creditsRemaining: 99_900,
  }),
}));
vi.mock("../generate/sfx", () => ({
  runGenerateSfx: async (...a: unknown[]) => {
    state.sfxCalls.push(a);
    return { status: 200, body: { url: "https://cdn.example/sfx/thunder.mp3", storagePath: "u/sfx/thunder.mp3" } };
  },
  generateSfxHandler: async () => {},
}));
vi.mock("../generate/music-audio", () => ({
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
      super("song too long");
      this.name = "SongTooLongError";
      this.lengthMs = lengthMs;
      this.maxLengthMs = 600_000;
    }
  },
  creditCostForLength: (lengthMs: number) => (lengthMs <= 60_000 ? 400 : lengthMs <= 180_000 ? 800 : 1200),
  clampLengthMs: (raw: unknown) => {
    const n = Number(raw);
    if (!Number.isFinite(n) || n <= 0) return 60_000;
    return Math.min(300_000, Math.max(10_000, Math.round(n * 1000)));
  },
  runGenerateMusicAudio: async () => ({ status: 200, body: { songId: "song-1" } }),
}));
vi.mock("../generate/runway-clip", () => ({
  runSubmitRunwayClip: async () => ({ status: 200, body: { taskId: "task-1", creditCost: 400 } }),
  runPollRunwayClip: async () => ({ status: 200, body: { status: "succeeded", storageRef: "supabase://generated-clips/clips/x.mp4" } }),
}));
vi.mock("../generated-clips", () => ({
  runSaveGeneratedClip: async () => ({ status: 201, body: { id: "clip-1" } }),
}));
vi.mock("../bio-pages", () => ({
  PUBLISH_COST: 100,
  runPublishBioPage: async () => ({ status: 200, body: { ok: true, url: "https://bowdownvisuals.com/bio/x", slug: "x" } }),
}));
vi.mock("../generate/brand-kit", () => ({
  BRAND_KIT_COST: 200,
  runGenerateBrandKit: async () => ({ status: 200, body: { brandName: "Wave Kings", kit: {}, brandKit: {}, saved: true, creditsRemaining: 99_800 } }),
}));
vi.mock("../generate/headshot-studio", () => ({
  HEADSHOT_CREDITS: 100,
  HEADSHOT_STUDIO_CREDIT_COST: 100,
  runGenerateHeadshot: async () => ({ status: 200, body: { url: "https://cdn.example/h.png", path: "p", creditCost: 100 } }),
}));
vi.mock("../generate/stream-pack", () => ({
  STREAM_PACK_CREDIT_COST: 100,
  STREAM_PACK_ASSETS: [{ key: "screen-starting", label: "Starting Soon Screen" }],
  runGenerateStreamPack: async () => ({ status: 200, body: { asset: "screen-starting", label: "Starting Soon Screen", creditCost: 100 } }),
}));
vi.mock("../ugc-ads", () => ({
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
  runCreateUgcAd: async () => ({ status: 201, body: { ad: { id: "00000000-0000-4000-8000-0000000000c9" } } }),
  runGenerateUgcAd: async () => ({ status: 200, body: { ad: { id: "ad" }, creditsUsed: 400 } }),
  runGenerateUgcPersona: async () => ({ status: 200, body: { personaUrl: "https://cdn.example/p.png", creditsUsed: 100 } }),
}));

import chatRouter from "../chat";
import freeChatRouter from "../free-chat";

let server: any;
let baseUrl: string;

beforeAll(async () => {
  const app = express();
  app.use(express.json());
  app.use("/api", chatRouter);
  app.use("/api", freeChatRouter);
  await new Promise<void>((resolve) => {
    server = app.listen(0, () => resolve());
  });
  baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});

afterAll(async () => {
  await new Promise<void>((resolve) => server.close(() => resolve()));
});

beforeEach(() => {
  h.fake.clear();
  state.reply = "All good, fin-friend. 🦈";
  state.balance = 100_000;
  state.sfxCalls = [];
  delete process.env["OPERATOR_HANDS_ENABLED"];
  delete process.env["GROQ_API_KEY"];
  process.env["ADMIN_EMAILS"] = ADMIN_EMAIL;
});

interface PostOpts {
  who?: string;
  email?: string;
  inputChannel?: unknown;
}

async function post(path: string, message: string, opts: PostOpts = {}) {
  const res = await fetch(`${baseUrl}${path}`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      ...(opts.who ? { "x-test-user": opts.who } : {}),
      ...(opts.email ? { "x-test-email": opts.email } : {}),
    },
    body: JSON.stringify({
      message,
      ...("inputChannel" in opts ? { inputChannel: opts.inputChannel } : {}),
    }),
  });
  return { status: res.status, json: (await res.json().catch(() => ({}))) as any };
}
const postChat = (m: string, o?: PostOpts) => post("/api/chat", m, o);
const postFreeChat = (m: string, o?: PostOpts) => post("/api/free-chat", m, o);

function auditRows(): any[] {
  return h.fake.store("operatorActions").rows;
}
function pendingRows(): any[] {
  return h.fake.store("operatorPendingActions").rows;
}

describe("POST /api/chat — voice vs typed arrival", () => {
  it("(a) a voice-flagged message that triggers a free tool writes audit channel 'voice'", async () => {
    state.reply = "Let me pull that up.\n[[DO:credits.balance]]";
    const { status, json } = await postChat("How many Visual Bucs do I have?", {
      who: MEMBER, email: MEMBER_EMAIL, inputChannel: "voice",
    });
    expect(status).toBe(200);
    expect(json.action).toMatchObject({ toolId: "credits.balance", status: "done" });
    expect(auditRows()).toHaveLength(1);
    expect(auditRows()[0]).toMatchObject({ toolId: "credits.balance", result: "done", channel: "voice" });
  });

  it("(b) a plain typed message writes audit channel 'chat_text'", async () => {
    state.reply = "Let me pull that up.\n[[DO:credits.balance]]";
    const { status, json } = await postChat("How many Visual Bucs do I have?", {
      who: MEMBER, email: MEMBER_EMAIL,
    });
    expect(status).toBe(200);
    expect(json.action).toMatchObject({ toolId: "credits.balance", status: "done" });
    expect(auditRows()[0]).toMatchObject({ channel: "chat_text" });
  });

  it("(a) a voice-flagged charged order stores 'voice' on the pending row and audits 'voice' when its voice 'yes' runs it", async () => {
    const proposal = await postChat("Make me a sound effect of thunder crashing", {
      who: MEMBER, email: MEMBER_EMAIL, inputChannel: "voice",
    });
    expect(proposal.json.action).toMatchObject({ toolId: "sfx.generate", status: "proposed" });
    expect(pendingRows()).toHaveLength(1);
    expect(pendingRows()[0]).toMatchObject({ toolId: "sfx.generate", channel: "voice" });

    const yes = await postChat("yes", { who: MEMBER, email: MEMBER_EMAIL, inputChannel: "voice" });
    expect(yes.json.action).toMatchObject({ toolId: "sfx.generate", status: "done" });
    expect(state.sfxCalls).toHaveLength(1);
    const done = auditRows().filter((r: any) => r.result === "done");
    expect(done).toHaveLength(1);
    expect(done[0]).toMatchObject({ toolId: "sfx.generate", channel: "voice" });
  });
});

describe("POST /api/chat — Tier 4 derivation and forgery resistance", () => {
  it("(c) a Tier-4 marker from a NON-admin is refused and audited as 'admin_command' (derived from the tier, not the request)", async () => {
    state.reply = 'Right away. [[DO:world.kick {"target":"Marcus"}]]';
    const { status, json } = await postChat("Remove Marcus from the World", {
      who: MEMBER, email: MEMBER_EMAIL,
    });
    expect(status).toBe(200);
    expect(json.action).toMatchObject({ toolId: "world.kick", status: "refused", reason: "not_admin" });
    expect(auditRows()).toHaveLength(1);
    expect(auditRows()[0]).toMatchObject({
      toolId: "world.kick", tier: 4, result: "refused", resultReason: "not_admin",
      channel: "admin_command", adminEmail: null,
    });
  });

  it("(c) a Tier-4 marker from an ADMIN session is audited as 'admin_command' — the request carried no such label", async () => {
    /* No palace is mounted in this process, so the real handler
       fails honestly AFTER Gate 2 passes — the row under test is
       the channel derivation, which must hold for the admin's
       attempt exactly as for a completed execution (the completed
       execution itself is pinned in lib operator-channel.test.ts
       and the real-rail suites). */
    state.reply = 'Done. [[DO:world.kick {"target":"Marcus"}]]';
    const { json } = await postChat("Remove Marcus from the World", {
      who: ADMIN, email: ADMIN_EMAIL,
    });
    expect(json.action.toolId).toBe("world.kick");
    expect(json.action.status).not.toBe("refused");
    const rows = auditRows().filter((r: any) => r.toolId === "world.kick");
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ tier: 4, channel: "admin_command", adminEmail: ADMIN_EMAIL });
    expect(rows[0].resultReason).not.toBe("not_admin");
  });

  it("(d) forged inputChannel values fall back to chat_text and never reach the audit row", async () => {
    state.reply = "Let me pull that up.\n[[DO:credits.balance]]";
    for (const forged of ["admin_command", "automatic", "VOICE", 42, { channel: "voice" }]) {
      h.fake.clear();
      const { status, json } = await postChat("How many Visual Bucs do I have?", {
        who: MEMBER, email: MEMBER_EMAIL, inputChannel: forged,
      });
      expect(status, String(forged)).toBe(200);
      expect(json.action).toMatchObject({ toolId: "credits.balance", status: "done" });
      expect(auditRows()).toHaveLength(1);
      expect(auditRows()[0].channel).toBe("chat_text");
    }
  });

  it("(d) a forged 'admin_command' on a Tier-3 action stays chat_text — on the pending row and the audit row", async () => {
    const proposal = await postChat("Make me a sound effect of thunder crashing", {
      who: ADMIN, email: ADMIN_EMAIL, inputChannel: "admin_command",
    });
    expect(proposal.json.action).toMatchObject({ toolId: "sfx.generate", status: "proposed" });
    expect(pendingRows()[0]).toMatchObject({ toolId: "sfx.generate", channel: "chat_text" });

    const yes = await postChat("yes", { who: ADMIN, email: ADMIN_EMAIL, inputChannel: "admin_command" });
    expect(yes.json.action).toMatchObject({ toolId: "sfx.generate", status: "done" });
    const done = auditRows().filter((r: any) => r.result === "done");
    expect(done).toHaveLength(1);
    /* An admin running a Tier-3 action is NOT an admin command. */
    expect(done[0]).toMatchObject({ toolId: "sfx.generate", tier: 3, channel: "chat_text" });
  });

  it("(d) an admin's Tier-3 action arriving as voice stays voice (arrival kept, tier decides)", async () => {
    await postChat("Make me a sound effect of thunder crashing", {
      who: ADMIN, email: ADMIN_EMAIL, inputChannel: "voice",
    });
    const yes = await postChat("yes", { who: ADMIN, email: ADMIN_EMAIL, inputChannel: "voice" });
    expect(yes.json.action).toMatchObject({ toolId: "sfx.generate", status: "done" });
    const done = auditRows().filter((r: any) => r.result === "done");
    expect(done[0]).toMatchObject({ tier: 3, channel: "voice" });
  });
});

describe("POST /api/free-chat — voice parity (the live widget surface, mic seam)", () => {
  it("(e) a voice-flagged charged order proposes with pending channel 'voice', and its voice 'yes' audits 'voice'", async () => {
    const proposal = await postFreeChat("Make me a sound effect of thunder crashing", {
      who: MEMBER, email: MEMBER_EMAIL, inputChannel: "voice",
    });
    expect(proposal.status).toBe(200);
    expect(proposal.json.action).toMatchObject({ toolId: "sfx.generate", status: "proposed" });
    expect(pendingRows()).toHaveLength(1);
    expect(pendingRows()[0]).toMatchObject({ channel: "voice" });

    const yes = await postFreeChat("yes", { who: MEMBER, email: MEMBER_EMAIL, inputChannel: "voice" });
    expect(yes.json.action).toMatchObject({ toolId: "sfx.generate", status: "done" });
    const done = auditRows().filter((r: any) => r.result === "done");
    expect(done).toHaveLength(1);
    expect(done[0]).toMatchObject({ channel: "voice" });
  });

  it("(e) a typed free-chat order audits 'chat_text', and a forged label there falls back too", async () => {
    const typed = await postFreeChat("Make me a sound effect of thunder crashing", {
      who: MEMBER, email: MEMBER_EMAIL,
    });
    expect(typed.json.action).toMatchObject({ status: "proposed" });
    expect(pendingRows()[0]).toMatchObject({ channel: "chat_text" });
    await postFreeChat("yes", { who: MEMBER, email: MEMBER_EMAIL });
    expect(auditRows().filter((r: any) => r.result === "done")[0]).toMatchObject({ channel: "chat_text" });

    h.fake.clear();
    state.sfxCalls = [];
    const forged = await postFreeChat("Make me a sound effect of thunder crashing", {
      who: MEMBER, email: MEMBER_EMAIL, inputChannel: "admin_command",
    });
    expect(forged.json.action).toMatchObject({ status: "proposed" });
    expect(pendingRows()[0]).toMatchObject({ channel: "chat_text" });
  });
});
