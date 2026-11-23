import { describe, it, expect, vi, beforeEach } from "vitest";
import type { AttemptStore } from "../social-idempotency";
import type {
  ScheduledPost,
  SchedulerPlatform,
} from "@workspace/db";
import {
  __testHooks,
  SCHEDULER_MAX_ATTEMPTS,
  type SchedulerDeps,
} from "../scheduler-jobs";
import {
  sanitizeBestTime,
  scheduledPostSchema,
  SCHEDULER_POST_CREDITS,
} from "../../routes/scheduler";

const { fireScheduledPost, publishDueScheduledPosts, normalizePost, fullCaption, memberPublishError, memberMediaError } = __testHooks;

/* ── Fakes ─────────────────────────────────────────────────────────────── */

function makePost(overrides: Partial<ScheduledPost> = {}): ScheduledPost {
  return {
    id: "post-1",
    user_id: "user-1",
    status: "scheduled",
    media_url: "https://cdn.example.com/clip.mp4",
    media_type: "video",
    caption: "Bow down",
    hashtags: "#sharkking",
    platforms: ["instagram", "tiktok"] as SchedulerPlatform[],
    account_ids: { instagram: "acct-ig", tiktok: "acct-tt" },
    scheduled_at: new Date(Date.now() - 60_000),
    posted_at: null,
    attempts: 1,
    last_error: null,
    credits_charged: 1,
    credits_refunded: false,
    ai_best_time: null,
    results: [],
    created_at: new Date(),
    updated_at: new Date(),
    ...overrides,
  } as ScheduledPost;
}

/** In-memory AttemptStore honoring the claim/replay/in_progress state machine. */
function makeAttemptStore() {
  const rows = new Map<string, { id: string; status: string; result: unknown; creditsDeducted: boolean; updatedAt: Date }>();
  let seq = 0;
  const calls = { completed: 0, marked: 0, failed: 0 };
  const store: AttemptStore = {
    async insertAttempt(input) {
      const k = `${input.userId}:${input.idempotencyKey}`;
      if (rows.has(k)) return { inserted: false, id: null };
      seq += 1;
      const id = `att-${seq}`;
      rows.set(k, { id, status: "processing", result: null, creditsDeducted: false, updatedAt: new Date() });
      return { inserted: true, id };
    },
    async getAttempt(userId, k) {
      const r = rows.get(`${userId}:${k}`);
      return (r ? {
        id: r.id, user_id: userId, platform: "instagram", idempotency_key: k,
        account_id: null, status: r.status, credits_deducted: r.creditsDeducted,
        result: r.result, error: null, created_at: r.updatedAt, updated_at: r.updatedAt,
      } : null) as never;
    },
    async reclaimAttempt(input) {
      const r = [...rows.values()].find((x) => x.id === input.id);
      if (!r || r.status !== input.expectedStatus) return false;
      r.status = "processing";
      r.updatedAt = new Date();
      return true;
    },
    async claimStaleProcessing() { return []; },
    async markCreditsDeducted(id) {
      calls.marked += 1;
      const r = [...rows.values()].find((x) => x.id === id);
      if (r) r.creditsDeducted = true;
    },
    async completeAttempt(id, result) {
      calls.completed += 1;
      const r = [...rows.values()].find((x) => x.id === id);
      if (r) { r.status = "succeeded"; r.result = result; }
    },
    async failAttempt(id) {
      calls.failed += 1;
      const r = [...rows.values()].find((x) => x.id === id);
      if (r) r.status = "failed";
    },
  };
  return { store, calls, rows };
}

function makeDeps(overrides: Partial<SchedulerDeps> = {}) {
  const { store, calls } = makeAttemptStore();
  const updates: Array<{ id: string; patch: Partial<ScheduledPost> }> = [];
  const refunds: Array<{ userId: string; amount: number }> = [];
  let claimed: ScheduledPost[] = [];
  const { publishers: publisherOverrides, ...rest } = overrides;
  const deps: SchedulerDeps = {
    attemptStore: store,
    claimDue: async () => claimed,
    updatePost: async (id, patch) => { updates.push({ id, patch }); },
    refund: async (userId, amount) => { refunds.push({ userId, amount }); },
    now: () => new Date("2026-09-25T12:00:00Z"),
    loadAccount: async (_userId, platform, _accountId) => ({
      accessToken: "tok",
      igUserId: platform === "instagram" ? "ig-user-1" : null,
      pageId: platform === "facebook" ? "page-1" : null,
      username: platform === "x" ? "creator" : null,
    }),
    downloadVideo: async () => Buffer.from("fake-video-bytes"),
    publishers: {
      instagram: async () => ({ mediaId: "ig-1", permalink: "https://ig/p/1" }),
      tiktok: async () => ({ publishId: "tt-1" }),
      facebook: async () => ({ videoId: "fb-1", permalink: "https://fb/v/1" }),
      x: async () => ({ tweetId: "tweet-1", permalink: "https://x.com/creator/status/tweet-1" }),
      ...(publisherOverrides ?? {}),
    },
    ...rest,
  };
  return {
    deps, updates, refunds, attemptCalls: calls,
    setClaimed: (posts: ScheduledPost[]) => { claimed = posts; },
  };
}

beforeEach(() => vi.clearAllMocks());

describe("scheduler-jobs", () => {
  it("fires a due post across all platforms and marks it posted", async () => {
    const { deps, updates, setClaimed, attemptCalls } = makeDeps();
    setClaimed([makePost()]);
    const n = await publishDueScheduledPosts(deps);
    expect(n).toBe(1);
    expect(attemptCalls.completed).toBe(2); // instagram + tiktok
    expect(attemptCalls.marked).toBe(2); // credits were reserved at schedule time
    const terminal = updates.find((u) => u.patch.status === "posted");
    expect(terminal).toBeDefined();
    expect(terminal!.patch.posted_at).toBeInstanceOf(Date);
    expect(terminal!.patch.results).toHaveLength(2);
    expect(terminal!.patch.results!.every((r) => r.status === "posted")).toBe(true);
  });

  it("retries failed platforms on the next tick before giving up", async () => {
    const failing = makeDeps({
      publishers: {
        instagram: async () => { throw new Error("Meta exploded"); },
      },
    });
    failing.setClaimed([makePost({ attempts: 1 })]);
    await publishDueScheduledPosts(failing.deps);
    // attempts (1) < max (3): back to scheduled for retry, NO refund yet
    const retry = failing.updates.find((u) => u.patch.status === "scheduled");
    expect(retry).toBeDefined();
    expect(retry!.patch.scheduled_at).toBeInstanceOf(Date);
    expect(failing.refunds).toHaveLength(0);
    expect(failing.attemptCalls.failed).toBe(1);
  });

  it("does NOT refund on partial success — the post delivered to a platform", async () => {
    const failing = makeDeps({
      publishers: {
        instagram: async () => { throw new Error("Meta exploded"); },
        tiktok: async () => ({ publishId: "tt-ok" }),
      },
    });
    failing.setClaimed([makePost({ attempts: SCHEDULER_MAX_ATTEMPTS })]);
    await publishDueScheduledPosts(failing.deps);
    const terminal = failing.updates.find((u) => u.patch.status === "posted");
    expect(terminal).toBeDefined(); // tiktok posted → posted with partial results
    const results = terminal!.patch.results!;
    expect(results.find((r) => r.platform === "instagram")!.status).toBe("failed");
    expect(results.find((r) => r.platform === "tiktok")!.status).toBe("posted");
    // posted to tiktok → no refund
    expect(failing.refunds).toHaveLength(0);
  });

  it("refunds the 1-credit reservation when no platform posts", async () => {
    const failing = makeDeps({
      publishers: {
        instagram: async () => { throw new Error("nope"); },
        tiktok: async () => { throw new Error("nope"); },
      },
    });
    failing.setClaimed([makePost({ attempts: SCHEDULER_MAX_ATTEMPTS })]);
    await publishDueScheduledPosts(failing.deps);
    const terminal = failing.updates.find((u) => u.patch.status === "failed");
    expect(terminal).toBeDefined();
    expect(terminal!.patch.last_error).toContain("instagram");
    expect(failing.refunds).toEqual([{ userId: "user-1", amount: 1 }]);
  });

  it("replays an already-posted platform instead of posting twice (crash recovery)", async () => {
    const shared = makeAttemptStore();
    // Simulate a previous pass that completed the instagram attempt.
    const first = makeDeps({ attemptStore: shared.store });
    first.setClaimed([makePost({ platforms: ["instagram"] })]);
    await publishDueScheduledPosts(first.deps);
    expect(shared.calls.completed).toBe(1);

    // Second fire with the same deterministic key → replay, no new provider call.
    let providerCalls = 0;
    const second = makeDeps({
      attemptStore: shared.store,
      publishers: { instagram: async () => { providerCalls += 1; return { mediaId: "ig-2", permalink: null }; } },
    });
    const post = makePost({ platforms: ["instagram"] });
    await fireScheduledPost(post, second.deps);
    expect(providerCalls).toBe(0);
    const terminal = second.updates.find((u) => u.patch.status === "posted");
    expect(terminal).toBeDefined();
    expect(terminal!.patch.results![0].mediaId).toBe("ig-1"); // replayed result
  });

  it("skips a platform whose account is missing and reports it", async () => {
    const { deps, updates } = makeDeps();
    const post = makePost({ account_ids: { instagram: "acct-ig" } }); // tiktok missing
    await fireScheduledPost(post, deps);
    const terminal = updates.find((u) => u.patch.status === "posted");
    expect(terminal).toBeDefined();
    const tt = terminal!.patch.results!.find((r) => r.platform === "tiktok")!;
    expect(tt.status).toBe("skipped");
  });

  it("fails fast and refunds the 1-credit reservation when the media URL can't be resolved", async () => {
    const { deps, updates, refunds } = makeDeps();
    const post = makePost({ media_url: "not-a-url" });
    await fireScheduledPost(post, deps);
    const terminal = updates.find((u) => u.patch.status === "failed");
    expect(terminal).toBeDefined();
    expect(refunds).toEqual([{ userId: "user-1", amount: 1 }]);
  });

  it("never double-refunds a post already marked refunded", async () => {
    const { deps, refunds } = makeDeps();
    const post = makePost({ media_url: "not-a-url", credits_refunded: true });
    await fireScheduledPost(post, deps);
    expect(refunds).toHaveLength(0);
  });

  it("claims nothing when nothing is due", async () => {
    const { deps } = makeDeps();
    const n = await publishDueScheduledPosts(deps);
    expect(n).toBe(0);
  });

  it("fires an image post through the image publishers — on the terminal attempt TikTok fails with the reason, the rest still deliver and the post settles posted", async () => {
    const calls = { igImage: 0, fbPhoto: 0, igVideo: 0, fbVideo: 0, tt: 0 };
    const { deps, updates } = makeDeps({
      publishers: {
        instagramImage: async (input) => {
          calls.igImage += 1;
          expect(input.imageUrl).toBe("https://cdn.example.com/cover.jpg");
          expect(input.caption).toContain("https://bowdownvisuals.com/presave/golden-hour");
          return { mediaId: "ig-img-1", permalink: "https://ig/p/img1" };
        },
        facebookPhoto: async (input) => {
          calls.fbPhoto += 1;
          expect(input.imageUrl).toBe("https://cdn.example.com/cover.jpg");
          return { photoId: "fb-photo-1", permalink: "https://fb/photo/1" };
        },
        instagram: async () => { calls.igVideo += 1; return { mediaId: "ig-vid", permalink: null }; },
        facebook: async () => { calls.fbVideo += 1; return { videoId: "fb-vid", permalink: "" }; },
        tiktok: async () => { calls.tt += 1; return { publishId: "tt-1" }; },
      },
    });
    const post = makePost({
      media_url: "https://cdn.example.com/cover.jpg",
      media_type: "image",
      /* Terminal attempt — earlier attempts retry failed platforms
         (the house settle rule); the per-platform results and the
         partial-success settle are what this test pins down. */
      attempts: SCHEDULER_MAX_ATTEMPTS,
      caption: "Golden Hour drops Friday — pre-save it now: https://bowdownvisuals.com/presave/golden-hour",
      platforms: ["instagram", "tiktok", "facebook"] as SchedulerPlatform[],
      account_ids: { instagram: "acct-ig", tiktok: "acct-tt", facebook: "acct-fb" },
    });
    await fireScheduledPost(post, deps);
    expect(calls.igImage).toBe(1);
    expect(calls.fbPhoto).toBe(1);
    /* the video publishers and the TikTok upload are never touched */
    expect(calls.igVideo).toBe(0);
    expect(calls.fbVideo).toBe(0);
    expect(calls.tt).toBe(0);
    const terminal = updates.find((u) => u.patch.status === "posted");
    expect(terminal).toBeDefined();
    const byPlatform = new Map(terminal!.patch.results!.map((r) => [r.platform, r]));
    expect(byPlatform.get("instagram")!.status).toBe("posted");
    expect(byPlatform.get("facebook")!.status).toBe("posted");
    expect(byPlatform.get("facebook")!.mediaId).toBe("fb-photo-1");
    const tt = byPlatform.get("tiktok")!;
    expect(tt.status).toBe("failed");
    expect(tt.error).toMatch(/TikTok posts need a video/);
  });

  it("an image post aimed only at TikTok fails terminally and refunds — nothing posted anywhere", async () => {
    const { deps, updates, refunds } = makeDeps({
      publishers: {
        instagramImage: async () => ({ mediaId: "ig-img", permalink: null }),
        facebookPhoto: async () => ({ photoId: "fb-photo", permalink: "" }),
      },
    });
    const post = makePost({
      media_url: "https://cdn.example.com/cover.jpg",
      media_type: "image",
      attempts: SCHEDULER_MAX_ATTEMPTS,
      platforms: ["tiktok"] as SchedulerPlatform[],
      account_ids: { tiktok: "acct-tt" },
    });
    await fireScheduledPost(post, deps);
    const terminal = updates.find((u) => u.patch.status === "failed");
    expect(terminal).toBeDefined();
    expect(refunds).toEqual([{ userId: "user-1", amount: 1 }]);
  });
});

describe("Stack-30 C4 — platform × media-type incompatibility is permanent", () => {
  it("an image post settles on the FIRST attempt: TikTok's permanent failure doesn't hold the post open for retries", async () => {
    const { deps, updates, refunds } = makeDeps({
      publishers: {
        instagramImage: async () => ({ mediaId: "ig-img-1", permalink: "https://ig/p/img1" }),
        facebookPhoto: async () => ({ photoId: "fb-photo-1", permalink: "https://fb/photo/1" }),
      },
    });
    const post = makePost({
      media_url: "https://cdn.example.com/cover.jpg",
      media_type: "image",
      attempts: 1, // first attempt — the old code sent this back for two more futile passes
      platforms: ["instagram", "tiktok", "facebook"] as SchedulerPlatform[],
      account_ids: { instagram: "acct-ig", tiktok: "acct-tt", facebook: "acct-fb" },
    });
    await fireScheduledPost(post, deps);
    /* No retry update at all — the post settled terminally. */
    expect(updates.find((u) => u.patch.status === "scheduled")).toBeUndefined();
    const terminal = updates.find((u) => u.patch.status === "posted");
    expect(terminal).toBeDefined();
    const byPlatform = new Map(terminal!.patch.results!.map((r) => [r.platform, r]));
    expect(byPlatform.get("instagram")!.status).toBe("posted");
    expect(byPlatform.get("facebook")!.status).toBe("posted");
    const tt = byPlatform.get("tiktok")!;
    expect(tt.status).toBe("failed");
    expect(tt.permanent).toBe(true);
    expect(tt.error).toMatch(/TikTok posts need a video/);
    expect(terminal!.patch.last_error).toContain("tiktok");
    /* Partial success — delivered somewhere — is not refunded. */
    expect(refunds).toHaveLength(0);
  });

  it("an image post aimed only at TikTok fails and refunds on the first attempt, not the third", async () => {
    const { deps, updates, refunds } = makeDeps();
    const post = makePost({
      media_url: "https://cdn.example.com/cover.jpg",
      media_type: "image",
      attempts: 1,
      platforms: ["tiktok"] as SchedulerPlatform[],
      account_ids: { tiktok: "acct-tt" },
    });
    await fireScheduledPost(post, deps);
    expect(updates.find((u) => u.patch.status === "scheduled")).toBeUndefined();
    const terminal = updates.find((u) => u.patch.status === "failed");
    expect(terminal).toBeDefined();
    expect(terminal!.patch.results![0]!.permanent).toBe(true);
    expect(refunds).toEqual([{ userId: "user-1", amount: 1 }]);
  });

  it("a permanent failure is never re-fired on a retry pass driven by another platform's transient failure", async () => {
    let igDown = true;
    const ctx = makeDeps({
      publishers: {
        instagramImage: async () => {
          if (igDown) throw new Error("Meta exploded");
          return { mediaId: "ig-img-1", permalink: null };
        },
      },
    });
    const post = makePost({
      media_url: "https://cdn.example.com/cover.jpg",
      media_type: "image",
      attempts: 1,
      platforms: ["instagram", "tiktok"] as SchedulerPlatform[],
      account_ids: { instagram: "acct-ig", tiktok: "acct-tt" },
    });
    await fireScheduledPost(post, ctx.deps);
    /* Pass 1: Instagram's transient failure holds the post open… */
    const retry = ctx.updates.find((u) => u.patch.status === "scheduled");
    expect(retry).toBeDefined();
    expect(ctx.attemptCalls.failed).toBe(2); // instagram + tiktok each recorded one failed attempt

    /* Pass 2 (the retry tick): the claimed row carries pass 1's
       results; Instagram now delivers. */
    igDown = false;
    const retryPost = makePost({
      media_url: "https://cdn.example.com/cover.jpg",
      media_type: "image",
      attempts: 2,
      platforms: ["instagram", "tiktok"] as SchedulerPlatform[],
      account_ids: { instagram: "acct-ig", tiktok: "acct-tt" },
      results: retry!.patch.results!,
    });
    await fireScheduledPost(retryPost, ctx.deps);
    /* TikTok was NOT re-fired (no second failed attempt recorded for
       it) and its stored permanent failure carried into the settle. */
    expect(ctx.attemptCalls.failed).toBe(2);
    const terminal = ctx.updates.filter((u) => u.patch.status === "posted").at(-1);
    expect(terminal).toBeDefined();
    const byPlatform = new Map(terminal!.patch.results!.map((r) => [r.platform, r]));
    expect(byPlatform.get("instagram")!.status).toBe("posted");
    const tt = byPlatform.get("tiktok")!;
    expect(tt.status).toBe("failed");
    expect(tt.permanent).toBe(true);
    expect(tt.error).toMatch(/TikTok posts need a video/);
  });

  it("a transient TikTok VIDEO failure is not classified permanent and still retries", async () => {
    const failing = makeDeps({
      publishers: {
        tiktok: async () => { throw new Error("network down"); },
      },
    });
    const post = makePost({ attempts: 1, platforms: ["tiktok"] as SchedulerPlatform[], account_ids: { tiktok: "acct-tt" } });
    await fireScheduledPost(post, failing.deps);
    const retry = failing.updates.find((u) => u.patch.status === "scheduled");
    expect(retry).toBeDefined();
    const tt = retry!.patch.results!.find((r) => r.platform === "tiktok")!;
    expect(tt.status).toBe("failed");
    expect(tt.permanent).toBeUndefined();
    expect(failing.refunds).toHaveLength(0);
  });
});

describe("W7-A02 — stored scheduler errors are house copy, never raw err.message", () => {
  const RAW = "graph.facebook.com/v19.0 500 ECONNRESET upstream token endpoint 10.0.0.5";

  it("a non-typed publisher failure stores the house fallback in the result and last_error — raw text absent", async () => {
    const failing = makeDeps({
      publishers: {
        instagram: async () => { throw new Error(RAW); },
        tiktok: async () => { throw new Error(RAW); },
      },
    });
    failing.setClaimed([makePost({ attempts: SCHEDULER_MAX_ATTEMPTS })]);
    await publishDueScheduledPosts(failing.deps);
    const terminal = failing.updates.find((u) => u.patch.status === "failed");
    expect(terminal).toBeDefined();
    for (const r of terminal!.patch.results!) {
      expect(r.error).toBe("Couldn't publish to this platform.");
    }
    expect(terminal!.patch.last_error).toBe(
      "instagram: Couldn't publish to this platform. | tiktok: Couldn't publish to this platform.",
    );
    expect(JSON.stringify(failing.updates)).not.toContain(RAW);
    expect(JSON.stringify(failing.updates)).not.toContain("graph.facebook.com");
  });

  it("a non-Error thrower also stores the house fallback", async () => {
    const failing = makeDeps({
      publishers: {
        instagram: async () => { throw "raw string failure from the platform SDK"; },
      },
    });
    const post = makePost({ attempts: SCHEDULER_MAX_ATTEMPTS, platforms: ["instagram"] as SchedulerPlatform[], account_ids: { instagram: "acct-ig" } });
    await fireScheduledPost(post, failing.deps);
    const terminal = failing.updates.find((u) => u.patch.status === "failed");
    expect(terminal!.patch.results![0]!.error).toBe("Couldn't publish to this platform.");
    expect(JSON.stringify(failing.updates)).not.toContain("raw string failure");
  });

  it("this module's own house literals still pass through (missing IG user id)", async () => {
    const { deps, updates } = makeDeps({
      loadAccount: async (_userId, platform, _accountId) => ({
        accessToken: "tok",
        igUserId: null,
        pageId: platform === "facebook" ? "page-1" : null,
        username: null,
      }),
    });
    const post = makePost({ attempts: SCHEDULER_MAX_ATTEMPTS, platforms: ["instagram"] as SchedulerPlatform[], account_ids: { instagram: "acct-ig" } });
    await fireScheduledPost(post, deps);
    const terminal = updates.find((u) => u.patch.status === "failed");
    expect(terminal!.patch.results![0]!.error).toBe("The Instagram account is missing its IG user id.");
  });

  it("memberPublishError maps raw errors to the fallback and keeps house/typed copy", () => {
    expect(memberPublishError(new Error(RAW))).toBe("Couldn't publish to this platform.");
    expect(memberPublishError(new Error("The connected tiktok account is no longer available."))).toBe(
      "The connected tiktok account is no longer available.",
    );
    expect(memberPublishError(undefined)).toBe("Couldn't publish to this platform.");
  });

  it("an unresolvable media URL stores resolveMediaUrl's own house literal as last_error", async () => {
    const { deps, updates } = makeDeps();
    await fireScheduledPost(makePost({ media_url: "not-a-url" }), deps);
    const terminal = updates.find((u) => u.patch.status === "failed");
    expect(terminal!.patch.last_error).toBe("Couldn't resolve a public https URL for the scheduled media.");
  });

  it("memberMediaError maps raw storage/network text to the house fallback — raw text absent", () => {
    const rawStorage = "PostgrestException: JWT expired signing supabase.co/storage/v1 at 10.0.0.9";
    expect(memberMediaError(new Error(rawStorage))).toBe("Couldn't load the scheduled media.");
    expect(memberMediaError(new Error("Couldn't resolve a public https URL for the scheduled media."))).toBe(
      "Couldn't resolve a public https URL for the scheduled media.",
    );
    expect(memberMediaError("boom")).toBe("Couldn't load the scheduled media.");
  });
});

describe("normalizePost / fullCaption", () => {
  it("parses stringified jsonb columns", () => {
    const row = { ...makePost(), platforms: '["facebook"]', account_ids: '{"facebook":"a1"}', results: "[]" } as unknown as ScheduledPost;
    const p = normalizePost(row);
    expect(p.platforms).toEqual(["facebook"]);
    expect(p.account_ids).toEqual({ facebook: "a1" });
  });

  it("joins caption and hashtags with a newline", () => {
    expect(fullCaption(makePost())).toBe("Bow down\n#sharkking");
    expect(fullCaption(makePost({ hashtags: "" }))).toBe("Bow down");
  });
});

describe("sanitizeBestTime", () => {
  const platforms = ["instagram", "tiktok"] as ("instagram" | "tiktok")[];

  it("keeps valid slots and drops garbage", () => {
    const slots = sanitizeBestTime(
      [
        { date: "2026-09-28", time: "18:00", platform: "instagram", reason: "Evening scroll" },
        { date: "not-a-date", time: "18:00", platform: "tiktok" },
        { date: "2026-09-29", time: "9am", platform: "tiktok" },
        { date: "2026-09-29", time: "12:30", platform: "youtube", reason: "x".repeat(500) },
        null,
        "junk",
      ],
      platforms,
    );
    expect(slots).toHaveLength(2);
    expect(slots[0]).toMatchObject({ date: "2026-09-28", time: "18:00", platform: "instagram" });
    // unknown platform falls back to the first selected platform
    expect(slots[1].platform).toBe("instagram");
    expect(slots[1].reason.length).toBeLessThanOrEqual(160);
  });

  it("returns [] for non-arrays", () => {
    expect(sanitizeBestTime(null, platforms)).toEqual([]);
    expect(sanitizeBestTime({ slots: [] }, platforms)).toEqual([]);
  });
});

describe("scheduledPostSchema", () => {
  const base = {
    mediaUrl: "https://cdn.example.com/v.mp4",
    platforms: ["instagram"],
    accountIds: { instagram: "123e4567-e89b-12d3-a456-426614174000" },
  };

  it("accepts a valid scheduled post", () => {
    const r = scheduledPostSchema.safeParse({ ...base, scheduledAt: new Date(Date.now() + 3600_000).toISOString() });
    expect(r.success).toBe(true);
  });

  it("rejects empty platforms", () => {
    const r = scheduledPostSchema.safeParse({ ...base, platforms: [] });
    expect(r.success).toBe(false);
  });

  it("rejects unknown platforms", () => {
    const r = scheduledPostSchema.safeParse({ ...base, platforms: ["myspace"] });
    expect(r.success).toBe(false);
  });

  it("rejects empty mediaUrl", () => {
    const r = scheduledPostSchema.safeParse({ ...base, mediaUrl: "" });
    expect(r.success).toBe(false);
  });

  it("accepts a release announcement composed through the existing fields — cover art as an image post, the link in the caption", () => {
    const caption =
      "🎵 Golden Hour by Thy Cheat Code drops Friday — pre-save it now: https://bowdownvisuals.com/presave/golden-hour Made with Bow Down Visuals";
    const r = scheduledPostSchema.safeParse({
      ...base,
      mediaUrl: "https://cdn.example.com/cover.jpg",
      mediaType: "image",
      caption,
      scheduledAt: new Date(Date.now() + 3600_000).toISOString(),
    });
    expect(r.success).toBe(true);
    if (r.success) {
      expect(r.data.mediaType).toBe("image");
      expect(r.data.caption).toContain("/presave/golden-hour");
    }
  });

  it("defaults mediaType to video when a handoff doesn't say", () => {
    const r = scheduledPostSchema.safeParse({ ...base });
    expect(r.success).toBe(true);
    if (r.success) expect(r.data.mediaType).toBe("video");
  });
});

describe("scheduler pricing constants", () => {
  it("scheduling costs 100 Visual Bucs per post, regardless of platform count", () => {
    expect(SCHEDULER_POST_CREDITS).toBe(100);
  });
});

describe("scheduler-jobs — X (Twitter) platform (Wave-4 #42)", () => {
  it("accepts x as a schedulable platform, up to all four platforms at once", () => {
    const base = {
      mediaUrl: "https://cdn.example.com/clip.mp4",
      caption: "hi",
      accountIds: {},
    };
    expect(scheduledPostSchema.safeParse({ ...base, platforms: ["x"] }).success).toBe(true);
    expect(
      scheduledPostSchema.safeParse({ ...base, platforms: ["instagram", "tiktok", "facebook", "x"] }).success,
    ).toBe(true);
  });

  it("fires an X post: caption+hashtags as the tweet text, media bytes uploaded, permalink recorded", async () => {
    const seen: Array<{ text: string; mediaCategory?: string; username?: string }> = [];
    const { deps, updates, setClaimed } = makeDeps({
      publishers: {
        x: async (input) => {
          seen.push({ text: input.text, mediaCategory: input.mediaCategory, username: input.username });
          return { tweetId: "tweet-9", permalink: "https://x.com/creator/status/tweet-9" };
        },
      },
    });
    setClaimed([
      makePost({
        platforms: ["x"] as SchedulerPlatform[],
        account_ids: { x: "acct-x" },
      }),
    ]);
    const n = await publishDueScheduledPosts(deps);
    expect(n).toBe(1);
    expect(seen).toEqual([{ text: "Bow down\n#sharkking", mediaCategory: "tweet_video", username: "creator" }]);
    const terminal = updates.find((u) => u.patch.status === "posted");
    expect(terminal).toBeDefined();
    const results = (terminal!.patch.results ?? []) as Array<{ platform: string; status: string; mediaId?: string; permalink?: string | null }>;
    expect(results).toEqual([
      { platform: "x", status: "posted", mediaId: "tweet-9", permalink: "https://x.com/creator/status/tweet-9" },
    ]);
  });

  it("settles an over-280 caption as a PERMANENT X failure — no retry, other platforms still post, no refund on partial success", async () => {
    const { deps, updates, refunds, setClaimed } = makeDeps();
    setClaimed([
      makePost({
        caption: "a".repeat(281),
        hashtags: "",
        platforms: ["instagram", "x"] as SchedulerPlatform[],
        account_ids: { instagram: "acct-ig", x: "acct-x" },
      }),
    ]);
    await publishDueScheduledPosts(deps);
    /* No retry scheduling for the X failure: the post settles terminally. */
    expect(updates.some((u) => u.patch.status === "scheduled")).toBe(false);
    const terminal = updates.find((u) => u.patch.status === "posted");
    expect(terminal).toBeDefined();
    const results = (terminal!.patch.results ?? []) as Array<{ platform: string; status: string; permanent?: boolean; error?: string }>;
    const xResult = results.find((r) => r.platform === "x");
    expect(xResult?.status).toBe("failed");
    expect(xResult?.permanent).toBe(true);
    expect(xResult?.error).toMatch(/280/);
    expect(results.find((r) => r.platform === "instagram")?.status).toBe("posted");
    expect(refunds).toHaveLength(0); // partial success — the post delivered
  });
});
