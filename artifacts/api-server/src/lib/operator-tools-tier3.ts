/* ─── Cloud Operator Phase 2, Lane E — Tier 3 charged tools ──────────
   The operator's paying hands. Every handler here runs the SAME rail
   the pages call, AS the member, through the rail's own exported
   core (lib/rail-core): the rail's charge is the ONLY charge, its
   refund behavior is unchanged, and its result is what the executor
   audits and reports. The executor's confirmation + daily cap +
   single-use consumption wrap every call; where a rail accepts a
   client idempotency key, the confirmation's key rides along as the
   second wall against a double charge.

   Arguments come from the member's message (the model copies them
   into the marker). Each tool's validateArgs runs at PROPOSAL time:
   a missing or wrong detail proposes nothing and asks — the
   operator never invents a prompt, a length, or a product. The
   normalized args are baked into the pending row, so what was
   confirmed is exactly what runs. Handlers re-check their money
   invariants defensively before calling the rail.

   Both former exclusions are closed by the operator build-order
   lanes: track publishing (publish.track) is here — its price is
   verified, and there is none: the rail (POST /api/publish/track)
   charges nothing and no price-book entry exists for it, so the
   tool is Tier 3 by the scope table with priceVb null and runs the
   executor's free path (no confirmation, no charge — exactly like
   its 2D twin). Spoken replies (chat.speak) are here too: they
   ride the chat-speak rail's own exported core (runChatSpeak),
   the rail's charge the only charge, its not-ready gate before
   any charge. */

import { and, eq } from "drizzle-orm";
import { albumsTable, bioPagesTable, creatorProfilesTable, db, pressKitHandleSchema, ugcAdsTable } from "@workspace/db";
import { getCreditBalance } from "./credits";
import { isAdminUserId } from "./admin";
import { logger } from "./logger";
import { railFailure, type RailCoreDeps, type RailCoreResult } from "./rail-core";
import type {
  OperatorArgsVerdict,
  OperatorTool,
  OperatorToolContext,
  ToolRunResult,
} from "./operator-tools";
import {
  clampLengthMs,
  creditCostForLength,
  MAX_LENGTH_MS,
  runGenerateMusicAudio,
  SongTooLongError,
  SONG_PRICE_TIERS,
} from "../routes/generate/music-audio";
import {
  runPollRunwayClip,
  runSubmitRunwayClip,
} from "../routes/generate/runway-clip";
import { runSaveGeneratedClip } from "../routes/generated-clips";
import { PUBLISH_COST, runPublishBioPage } from "../routes/bio-pages";
import { BRAND_KIT_COST, runGenerateBrandKit } from "../routes/generate/brand-kit";
import { HEADSHOT_CREDITS, runGenerateHeadshot } from "../routes/generate/headshot-studio";
import {
  STREAM_PACK_ASSETS,
  STREAM_PACK_CREDIT_COST,
  runGenerateStreamPack,
} from "../routes/generate/stream-pack";
import { GEN45_CREDIT_COST } from "../routes/generate/clip-pricing";
import { BIO_COST } from "../routes/generate/bio-pricing";
import {
  SFX_CREDIT_COST,
  SFX_CATEGORY_KEYS,
  isSfxCategoryKey,
  clampSfxDuration,
} from "../routes/generate/sfx-pricing";
import {
  CHAT_SPEAK_CREDITS,
  MAX_SPEAK_TEXT_CHARS,
} from "../routes/chat-speak-pricing";
import {
  UGC_STYLES,
  UGC_PERSONA_CREDIT_COST,
  UGC_VIDEO_CREDIT_COST,
  normalizeScript,
  runCreateUgcAd,
  runGenerateUgcAd,
  runGenerateUgcPersona,
} from "../routes/ugc-ads";

type Handler = OperatorTool["handler"];
type Validator = NonNullable<OperatorTool["validateArgs"]>;

/* ── Small shared helpers ───────────────────────────────────────────── */

function str(v: unknown): string | undefined {
  return typeof v === "string" && v.trim() ? v.trim() : undefined;
}

function num(v: unknown): number | undefined {
  const n = typeof v === "number" ? v : typeof v === "string" ? Number(v) : NaN;
  return Number.isFinite(n) ? n : undefined;
}

/** The rail-call identity for one operator action: the member
    themself, with a FRESH balance read standing in for the
    req.userCredits requireAuth stamps on real requests. */
async function railDeps(ctx: OperatorToolContext): Promise<RailCoreDeps> {
  return {
    userId: ctx.userId,
    userEmail: ctx.userEmail,
    userCredits: await getCreditBalance(ctx.userId),
    log: logger,
  };
}

const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

/* ── Songs (duration-tiered: four tools, one per tier) ─────────────── */

function songValidator(tierPriceVb: number): Validator {
  return async ({ args }) => {
    const prompt = str(args["prompt"]);
    if (!prompt) {
      return {
        ok: false,
        askText:
          "What's the song about? Give me the subject or the story in your words and I'll set it up — I won't invent one for you. 🦈",
      };
    }
    const lengthSeconds = num(args["lengthSeconds"]);
    if (lengthSeconds === undefined || lengthSeconds <= 0) {
      return {
        ok: false,
        askText:
          `How long should the song be? Up to 1 minute is ${creditCostForLength(60_000)} Visual Bucs, ` +
          `up to 3 minutes is ${creditCostForLength(180_000)}, up to 5 minutes is ${creditCostForLength(300_000)}, ` +
          `and up to 10 minutes is ${creditCostForLength(600_000)}. 🦈`,
      };
    }
    const ms = clampLengthMs(lengthSeconds);
    const cost = creditCostForLength(ms);
    if (cost !== tierPriceVb) {
      return {
        ok: false,
        askText:
          `A ${Math.round(ms / 1000)}-second song runs ${cost} Visual Bucs — that's a different length tier. ` +
          `Ask me for that length and I'll put the right price in front of you before anything runs. 🦈`,
      };
    }
    const normalized: Record<string, unknown> = {
      prompt,
      lengthSeconds: ms / 1000,
    };
    const songTitle = str(args["songTitle"]);
    if (songTitle) normalized["songTitle"] = songTitle;
    const lyrics = str(args["lyrics"]);
    if (lyrics) normalized["lyrics"] = lyrics;
    if (args["instrumental"] === true) normalized["instrumental"] = true;
    return { ok: true, args: normalized };
  };
}

function songHandler(tierPriceVb: number): Handler {
  return async (ctx) => {
    const prompt = str(ctx.args["prompt"]) ?? "";
    const ms = clampLengthMs(num(ctx.args["lengthSeconds"]) ?? 0);
    const cost = creditCostForLength(ms);
    /* Defensive: the confirmed tier is the charged tier. If the args
       no longer map to this tool's price, refuse BEFORE the rail —
       never charge a price the member didn't confirm. */
    if (cost !== tierPriceVb) {
      throw new Error(
        `Song length (${Math.round(ms / 1000)}s) prices at ${cost} Visual Bucs, not the confirmed ${tierPriceVb} — refused before the rail.`,
      );
    }
    const body: Record<string, unknown> = {
      prompt,
      lengthSeconds: ms / 1000,
    };
    const songTitle = str(ctx.args["songTitle"]);
    if (songTitle) body["songTitle"] = songTitle;
    const lyrics = str(ctx.args["lyrics"]);
    if (lyrics) body["lyrics"] = lyrics;
    if (ctx.args["instrumental"] === true) body["instrumental"] = true;

    const result = await runGenerateMusicAudio(await railDeps(ctx), body);
    if (result.status !== 200) {
      throw railFailure(result, "Song generation failed.");
    }
    return {
      summary: `Made a song (${Math.round(ms / 1000)} seconds)`,
      target: typeof result.body?.songId === "string" ? result.body.songId : null,
      priceCharged: cost,
      replyText:
        "Done — your song is made and saved in your song library, ready to play, share, or build on. 🦈",
    };
  };
}

/* ── The top tier (over 5 minutes, up to 10) + over-length parity ─────
   The direct rail sells the 2,400 top tier to everyone up to 10
   minutes and, since Lane B5, lets an ADMIN past it: never refused,
   never silently clamped — the provider is asked for the full length
   at the top tier's price. This tool carries the same rule into the
   operator (Lane D1, closing B5's named residual): length is resolved
   against the ONE fail-closed admin predicate (lib/admin.ts) before
   the rail is touched, so a member past 10 minutes is refused in the
   rail's own plain words before anything is quoted or charged, and
   the owner's confirmed length is the length that runs — the rail's
   own admin leg (music-audio.ts) does the rest, identically to the
   page, so the charge cannot drift from the direct path's. */

const TOP_SONG_TIER = SONG_PRICE_TIERS[SONG_PRICE_TIERS.length - 1]!;

/** The optional song fields, carried through verbatim (the same
    passthrough the other song tools apply field by field). */
function songExtras(source: Record<string, unknown>): Record<string, unknown> {
  const extras: Record<string, unknown> = {};
  const songTitle = str(source["songTitle"]);
  if (songTitle) extras["songTitle"] = songTitle;
  const lyrics = str(source["lyrics"]);
  if (lyrics) extras["lyrics"] = lyrics;
  if (source["instrumental"] === true) extras["instrumental"] = true;
  return extras;
}

function songMaxValidator(): Validator {
  return async ({ userId, args }) => {
    const prompt = str(args["prompt"]);
    if (!prompt) {
      return {
        ok: false,
        askText:
          "What's the song about? Give me the subject or the story in your words and I'll set it up — I won't invent one for you. 🦈",
      };
    }
    const lengthSeconds = num(args["lengthSeconds"]);
    if (lengthSeconds === undefined || lengthSeconds <= 0) {
      return {
        ok: false,
        askText:
          `How long should the song be? Up to 1 minute is ${creditCostForLength(60_000)} Visual Bucs, ` +
          `up to 3 minutes is ${creditCostForLength(180_000)}, up to 5 minutes is ${creditCostForLength(300_000)}, ` +
          `and up to 10 minutes is ${creditCostForLength(600_000)}. 🦈`,
      };
    }
    const rawMs = Math.round(lengthSeconds * 1000);
    if (rawMs > MAX_LENGTH_MS) {
      /* Over the top tier: the direct rail refuses a member plainly
         before any charge (item 21) and never refuses an admin (Lane
         B5) — the operator matches, in the rail's own words. An
         admin's normalized length stays the length he asked for:
         nothing here clamps it. */
      if (!(await isAdminUserId(userId))) {
        return { ok: false, askText: `${new SongTooLongError(rawMs).message} 🦈` };
      }
      return {
        ok: true,
        args: { prompt, lengthSeconds: rawMs / 1000, ...songExtras(args) },
      };
    }
    const ms = clampLengthMs(lengthSeconds);
    const cost = creditCostForLength(ms);
    if (cost !== TOP_SONG_TIER.cost) {
      return {
        ok: false,
        askText:
          `A ${Math.round(ms / 1000)}-second song runs ${cost} Visual Bucs — that's a different length tier. ` +
          `Ask me for that length and I'll put the right price in front of you before anything runs. 🦈`,
      };
    }
    return {
      ok: true,
      args: { prompt, lengthSeconds: ms / 1000, ...songExtras(args) },
    };
  };
}

function songMaxHandler(): Handler {
  return async (ctx) => {
    const prompt = str(ctx.args["prompt"]) ?? "";
    const rawMs = Math.round((num(ctx.args["lengthSeconds"]) ?? 0) * 1000);
    let ms: number;
    let cost: number;
    if (rawMs > MAX_LENGTH_MS) {
      /* Defensive mirror of the validator (a confirmed proposal was
         already admin-checked there): a member can never carry a
         confirmed over-length song into the rail, and an admin's
         length runs unclamped at the top tier — priced by the same
         expression the rail itself uses, so the operator's charge is
         the direct path's charge for the same request. */
      if (!(await isAdminUserId(ctx.userId))) {
        throw new SongTooLongError(rawMs);
      }
      ms = rawMs;
      cost = TOP_SONG_TIER.cost;
    } else {
      ms = clampLengthMs(rawMs / 1000);
      cost = creditCostForLength(ms);
      /* Defensive: the confirmed tier is the charged tier. If the
         args no longer map to this tool's price, refuse BEFORE the
         rail — never charge a price the member didn't confirm. */
      if (cost !== TOP_SONG_TIER.cost) {
        throw new Error(
          `Song length (${Math.round(ms / 1000)}s) prices at ${cost} Visual Bucs, not the confirmed ${TOP_SONG_TIER.cost} — refused before the rail.`,
        );
      }
    }
    const body: Record<string, unknown> = {
      prompt,
      lengthSeconds: ms / 1000,
      ...songExtras(ctx.args),
    };

    const result = await runGenerateMusicAudio(await railDeps(ctx), body);
    if (result.status !== 200) {
      throw railFailure(result, "Song generation failed.");
    }
    return {
      summary: `Made a song (${Math.round(ms / 1000)} seconds)`,
      target: typeof result.body?.songId === "string" ? result.body.songId : null,
      priceCharged: cost,
      replyText:
        "Done — your song is made and saved in your song library, ready to play, share, or build on. 🦈",
    };
  };
}

/* ── Gen 4.5 video (job-based rail) ─────────────────────────────────── */

/** Completion driver for an operator-started runway clip. The rail
    charges ONLY on success, inside its own poll handler — this
    driver simply polls that exact handler (as the member) until the
    task lands, then saves the clip into the member's library through
    the generated-clips rail, so an operator-started video finishes
    the same way a page-started one does. Exported for tests. */
export async function driveOperatorVideoTask(input: {
  userId: string;
  taskId: string;
  prompt: string;
  intervalMs?: number;
  maxAttempts?: number;
}): Promise<"saved" | "failed" | "timeout"> {
  const intervalMs = input.intervalMs ?? 15_000;
  const maxAttempts = input.maxAttempts ?? 80; // ~20 minutes at 15s
  for (let attempt = 0; attempt < maxAttempts; attempt++) {
    if (attempt > 0) await sleep(intervalMs);
    let result: RailCoreResult;
    try {
      result = await runPollRunwayClip(
        {
          userId: input.userId,
          userCredits: await getCreditBalance(input.userId),
          log: logger,
        },
        input.taskId,
      );
    } catch {
      continue; // transient poll error — keep driving, bounded
    }
    const b = (result.body ?? {}) as Record<string, unknown>;
    if (result.status >= 500) continue;
    if (b["status"] === "processing") continue;
    if (b["status"] === "succeeded") {
      const videoUrl =
        typeof b["storageRef"] === "string"
          ? b["storageRef"]
          : typeof b["url"] === "string"
            ? b["url"]
            : null;
      if (!videoUrl) return "failed";
      const save = await runSaveGeneratedClip(
        { userId: input.userId, userCredits: 0, log: logger },
        {
          videoUrl,
          runwayJobId: input.taskId,
          title: input.prompt.slice(0, 80) || "Operator video",
          prompt: input.prompt,
        },
      );
      return save.status < 300 ? "saved" : "failed";
    }
    /* failed / cancelled / anything else terminal: the rail charged
       nothing for a failed task — that is its own rule. */
    return "failed";
  }
  return "timeout";
}

const videoValidator: Validator = async ({ args }) => {
  const prompt = str(args["prompt"]);
  if (!prompt) {
    return {
      ok: false,
      askText:
        "What should the video show? Describe the scene in your words and I'll set it up — I won't invent one for you. 🦈",
    };
  }
  return { ok: true, args: { prompt } };
};

const videoHandler: Handler = async (ctx) => {
  const prompt = str(ctx.args["prompt"]) ?? "";
  const result = await runSubmitRunwayClip(await railDeps(ctx), {
    promptText: prompt,
    model: "gen4.5",
  });
  if (result.status !== 200) {
    throw railFailure(result, "Video generation could not be started.");
  }
  const taskId = result.body?.taskId;
  if (typeof taskId !== "string" || !taskId) {
    throw new Error("The video rail started no task — nothing was charged.");
  }
  /* The rail is job-based: it charges on success, inside its poll
     handler. Drive it to completion in the background so the clip
     actually lands in the member's library; the reply says exactly
     that much and no more. */
  void driveOperatorVideoTask({ userId: ctx.userId, taskId, prompt }).catch((err) =>
    logger.error({ err, taskId }, "[operator] video completion driver failed"),
  );
  return {
    summary: "Started a Gen 4.5 video",
    target: taskId,
    /* Nothing has been charged yet — the rail charges on success.
       Reporting the registry price here would write a lie into the
       audit; the charge, when it lands, is in the credit ledger. */
    priceCharged: 0,
    replyText:
      `Your video is generating now. The ${GEN45_CREDIT_COST} Visual Bucs land only when it finishes — ` +
      `if it fails, nothing is charged. When it's ready it'll be in your video library and generation history. 🦈`,
  };
};

/* ── Bio publish ────────────────────────────────────────────────────── */

const bioValidator: Validator = async ({ userId, args }) => {
  const rows = await db
    .select()
    .from(bioPagesTable)
    .where(eq(bioPagesTable.userId, userId));
  const pageArg = str(args["page"]);
  if (pageArg) {
    const wanted = pageArg.toLowerCase();
    const page = rows.find(
      (r) =>
        r.id === pageArg ||
        r.slug.toLowerCase() === wanted ||
        (r.displayName ?? "").toLowerCase() === wanted,
    );
    if (!page) {
      return {
        ok: false,
        askText: `I couldn't find a bio page matching "${pageArg}" on your account — check the name and ask me again. 🦈`,
      };
    }
    if (page.isPublished) {
      return {
        ok: false,
        askText: `Your "${page.displayName || page.slug}" bio page is already published — it's live. 🦈`,
      };
    }
    return { ok: true, args: { pageId: page.id } };
  }
  const drafts = rows.filter((r) => !r.isPublished);
  if (drafts.length === 0) {
    return {
      ok: false,
      askText:
        rows.length > 0
          ? "All your bio pages are already published — there's nothing waiting to go live. 🦈"
          : "You don't have a bio page yet — build one on the Bio Page page first, and then I can publish it for you. 🦈",
    };
  }
  if (drafts.length > 1) {
    const names = drafts.map((r) => `"${r.displayName || r.slug}"`).join(", ");
    return {
      ok: false,
      askText: `You have ${drafts.length} unpublished bio pages: ${names}. Which one should I publish? Name it and ask me again. 🦈`,
    };
  }
  return { ok: true, args: { pageId: drafts[0]!.id } };
};

const bioHandler: Handler = async (ctx) => {
  const pageId = str(ctx.args["pageId"]) ?? "";
  const result = await runPublishBioPage(await railDeps(ctx), pageId);
  if (result.status !== 200) {
    throw railFailure(result, "Publishing the bio page failed.");
  }
  return {
    summary: `Published bio page ${result.body?.slug ?? pageId}`,
    target: typeof result.body?.slug === "string" ? result.body.slug : pageId,
    priceCharged: PUBLISH_COST,
    replyText: `Published — your bio page is live at ${result.body?.url ?? "your bio page"}. 🦈`,
  };
};

/* ── Publish track (FREE — the scope table's missing Tier-3 row) ──────
   Rides POST /api/publish/track through its extracted core
   (runPublishTrack in routes/publish.ts): same validation, same
   ownership check, same mirror-on-save, same INSERT into
   profile_tracks, same refreshed response — and the same price,
   which is none. Loaded dynamically (the bioGenerate/sfx convention)
   so registry load never drags the publish route's upload stack in.

   PROFILE RESOLUTION: the member never names a profile id in chat.
   creator_profiles carries one profile per member (user_id UNIQUE,
   and GET /api/creator-profiles returns that single profile), and
   the Publish page publishes to the FIRST profile its list read
   returns (publish.tsx: list[0]). The validator mirrors both facts:
   the member's owned profiles are read server-side, an explicitly
   named profileId is honored only when it is one of theirs, and
   otherwise the first owned profile is used. No profile at all is
   an honest ask — create the artist profile first — never a guess. */

async function ownedCreatorProfiles(userId: string) {
  return db
    .select()
    .from(creatorProfilesTable)
    .where(eq(creatorProfilesTable.userId, userId));
}

const publishTrackValidator: Validator = async ({ userId, args }) => {
  const title = str(args["title"]);
  if (!title) {
    return {
      ok: false,
      askText:
        "What's the track's title? Tell me the name it should go live under and I'll publish it — I won't invent one for you. 🦈",
    };
  }
  const audioUrl = str(args["audioUrl"]) ?? str(args["audio_url"]);
  if (!audioUrl) {
    return {
      ok: false,
      askText:
        "I need the track itself — the link to the song or clip you made (for example the one I just made for you). Give me that link and I'll put it up. 🦈",
    };
  }
  const profiles = await ownedCreatorProfiles(userId);
  if (profiles.length === 0) {
    return {
      ok: false,
      askText:
        "You don't have an artist profile yet — create your artist profile first (on the Publish page), and then I can publish your track onto it. 🦈",
    };
  }
  const namedProfileId = str(args["profileId"]) ?? str(args["profile_id"]);
  let profileId: string;
  if (namedProfileId) {
    if (!profiles.some((p) => p.id === namedProfileId)) {
      return {
        ok: false,
        askText:
          "That profile isn't on your account — I can only publish to your own artist profile. Ask me again and I'll use yours. 🦈",
      };
    }
    profileId = namedProfileId;
  } else {
    /* First owned profile — the Publish page's own rule (list[0]);
       creator_profiles is one-per-member, so this is normally the
       member's only profile. */
    profileId = profiles[0]!.id;
  }
  const normalized: Record<string, unknown> = {
    profileId,
    title,
    audioUrl,
    isPublished: true,
  };
  const genre = str(args["genre"]);
  if (genre) normalized["genre"] = genre;
  const artworkUrl = str(args["artworkUrl"]) ?? str(args["artwork_url"]);
  if (artworkUrl) normalized["artworkUrl"] = artworkUrl;
  const category = str(args["category"]);
  if (category) normalized["category"] = category;
  const tags = strList(args["tags"]);
  if (tags.length > 0) normalized["tags"] = tags;
  return { ok: true, args: normalized };
};

const publishTrackHandler: Handler = async (ctx) => {
  /* Defensive mirror of the validator: the executor's free path
     runs handlers without a proposal gate, so the same refusals
     live here — a title or audio link is never invented, and the
     profile is re-resolved server-side when none was baked in. */
  const title = str(ctx.args["title"]);
  if (!title) {
    throw new Error("I need the track's title before I can publish it — name it and I'll put it up.");
  }
  const audioUrl = str(ctx.args["audioUrl"]) ?? str(ctx.args["audio_url"]);
  if (!audioUrl) {
    throw new Error("I need the track's audio link — the song or clip you made — before I can publish it.");
  }
  let profileId = str(ctx.args["profileId"]) ?? str(ctx.args["profile_id"]);
  if (!profileId) {
    const profiles = await ownedCreatorProfiles(ctx.userId);
    if (profiles.length === 0) {
      throw new Error("You don't have an artist profile yet — create your artist profile first, and then I can publish your track onto it.");
    }
    profileId = profiles[0]!.id;
  }
  const body: Record<string, unknown> = {
    profile_id: profileId,
    title,
    audio_url: audioUrl,
    is_published: true,
  };
  const genre = str(ctx.args["genre"]);
  if (genre) body["genre"] = genre;
  const artworkUrl = str(ctx.args["artworkUrl"]) ?? str(ctx.args["artwork_url"]);
  if (artworkUrl) body["artwork_url"] = artworkUrl;
  const category = str(ctx.args["category"]);
  if (category) body["category"] = category;
  const tags = strList(ctx.args["tags"]);
  if (tags.length > 0) body["tags"] = tags;

  const { runPublishTrack } = await import("../routes/publish");
  const result = await runPublishTrack(await railDeps(ctx), body);
  if (result.status !== 201) {
    throw railFailure(result, "Publishing the track failed.");
  }
  const track = (result.body?.track ?? {}) as Record<string, unknown>;
  return {
    summary: `Published track "${title}"`,
    target: typeof track["id"] === "string" || typeof track["id"] === "number" ? String(track["id"]) : profileId,
    /* The rail charges nothing — the audit must say exactly that. */
    priceCharged: 0,
    replyText: `Published — "${title}" is live on your artist profile now, ready to play and share. Publishing a track is free, so nothing was charged. 🦈`,
  };
};

/* ── Bio generate (payfix lane: the PASS-4 gap) ────────────────────────
   The Bio Generator rail's shared core (generateBiosForUser) is the
   SAME function the page and the public API call: one BIO_COST charge
   through lib/credits, full refund on any generation failure, and the
   confirmation's idempotency key passes through so a confirmed action
   charges exactly once at the rail too. Loaded dynamically (the
   operator-tools.ts convention for route-module rails) so registry
   load never drags the route in. */

function strList(v: unknown): string[] {
  if (Array.isArray(v)) {
    return v.filter((x): x is string => typeof x === "string" && !!x.trim()).map((x) => x.trim());
  }
  if (typeof v === "string" && v.trim()) {
    return v.split(/,|\band\b/i).map((x) => x.trim()).filter(Boolean);
  }
  return [];
}

const bioGenerateValidator: Validator = async ({ args }) => {
  const niche = str(args["niche"]);
  if (!niche || niche.length < 2) {
    return {
      ok: false,
      askText:
        "What's your niche — what do you create? A few words (hip-hop artist, fitness coach, gamer) and I'll set the bios up. 🦈",
    };
  }
  const personality = strList(args["personality"]);
  if (personality.length === 0) {
    return {
      ok: false,
      askText:
        "What personality should the bios carry — funny, bold, luxury, raw? Give me one or a few traits in your words. 🦈",
    };
  }
  const normalized: Record<string, unknown> = { niche, personality };
  const achievements = strList(args["achievements"]);
  if (achievements.length > 0) normalized["achievements"] = achievements;
  const cta = str(args["cta"]);
  if (cta) normalized["cta"] = cta;
  const handle = str(args["handle"]);
  if (handle) normalized["handle"] = handle;
  return { ok: true, args: normalized };
};

const bioGenerateHandler: Handler = async (ctx) => {
  const { generateBiosForUser } = await import("../routes/generate/bio-generator");
  const data = {
    niche: str(ctx.args["niche"]) ?? "",
    personality: strList(ctx.args["personality"]),
    achievements: strList(ctx.args["achievements"]),
    cta: str(ctx.args["cta"]),
    handle: str(ctx.args["handle"]),
  };
  /* Throws on failure — the core has already refunded in full, and
     the executor audits the failure honestly (no charge claimed). */
  const result = await generateBiosForUser(ctx.userId, data, {
    action: "Bio Generator",
    idempotencyKey: ctx.idempotencyKey ?? null,
  });
  const lines = result.bios.map((b) => `${b.platform}: ${b.bio}`).join("\n");
  return {
    summary: `Generated bios for ${data.niche}`,
    target: data.niche,
    priceCharged: BIO_COST,
    idempotencyKey: ctx.idempotencyKey ?? null,
    replyText: `Done — your bios are made. 🦈\n${lines}`,
  };
};

/* ── SFX generate (payfix lane: the PASS-4 gap) ───────────────────────
   Runs the SFX page's own extracted handler through rail-core
   (runGenerateSfx): same SFX_CREDIT_COST charge-before-provider,
   same refund-on-failure, same history/library record. */

const sfxValidator: Validator = async ({ args }) => {
  const prompt = str(args["prompt"]);
  if (!prompt || prompt.length < 3) {
    return {
      ok: false,
      askText:
        "What sound should I make — rain on a tent, a cinematic boom, a notification pop? Describe it in your words and I'll set it up. 🦈",
    };
  }
  const normalized: Record<string, unknown> = { prompt };
  const category = str(args["category"]);
  if (category !== undefined && !isSfxCategoryKey(category)) {
    return {
      ok: false,
      askText: `That category isn't one of the SFX categories — pick one of: ${SFX_CATEGORY_KEYS.join(", ")}, or just describe the sound and I'll use the everyday (foley) style. 🦈`,
    };
  }
  if (category) normalized["category"] = category;
  const duration = num(args["durationSeconds"]);
  if (duration !== undefined) normalized["durationSeconds"] = clampSfxDuration(duration);
  return { ok: true, args: normalized };
};

const sfxHandler: Handler = async (ctx) => {
  const { runGenerateSfx } = await import("../routes/generate/sfx");
  const body: Record<string, unknown> = { prompt: str(ctx.args["prompt"]) ?? "" };
  const category = str(ctx.args["category"]);
  if (category) body["category"] = category;
  const duration = num(ctx.args["durationSeconds"]);
  if (duration !== undefined) body["durationSeconds"] = clampSfxDuration(duration);
  const result = await runGenerateSfx(await railDeps(ctx), body);
  if (result.status !== 200) {
    throw railFailure(result, "Sound generation failed.");
  }
  return {
    summary: `Made a sound effect (${body["prompt"]})`,
    target: typeof result.body?.storagePath === "string" ? result.body.storagePath : null,
    priceCharged: SFX_CREDIT_COST,
    replyText: `Done — your sound effect is made and saved in your SFX library: ${result.body?.url ?? "open the SFX page to hear it"}. 🦈`,
  };
};

/* ── Brand kit ──────────────────────────────────────────────────────── */

const brandKitValidator: Validator = async ({ args }) => {
  const brandName = str(args["brandName"]);
  if (!brandName) {
    return {
      ok: false,
      askText: "What's the brand or artist name for the kit? Tell me and I'll set it up. 🦈",
    };
  }
  const vibe = str(args["vibe"]);
  if (!vibe || vibe.length < 3) {
    return {
      ok: false,
      askText:
        "What vibe should the kit carry — regal and gold, raw street, clean and minimal? A few words is plenty. 🦈",
    };
  }
  const normalized: Record<string, unknown> = { brandName, vibe };
  const industry = str(args["industry"]);
  if (industry) normalized["industry"] = industry;
  return { ok: true, args: normalized };
};

const brandKitHandler: Handler = async (ctx) => {
  const brandName = str(ctx.args["brandName"]) ?? "";
  const body: Record<string, unknown> = {
    brandName,
    vibe: str(ctx.args["vibe"]) ?? "",
  };
  const industry = str(ctx.args["industry"]);
  if (industry) body["industry"] = industry;
  const result = await runGenerateBrandKit(await railDeps(ctx), body);
  if (result.status !== 200) {
    throw railFailure(result, "Brand kit generation failed.");
  }
  return {
    summary: `Made a brand kit for ${brandName}`,
    target: brandName,
    priceCharged: BRAND_KIT_COST,
    replyText: result.body?.saved
      ? `Done — your brand kit for ${brandName} is made and saved to your brand record, ready to carry across your pages. 🦈`
      : `Done — your brand kit for ${brandName} is made. It couldn't be saved to your profile just now, so grab it from the Brand Kit page to keep it. 🦈`,
  };
};

/* ── Headshot ───────────────────────────────────────────────────────── */

const HEADSHOT_PRESET_IDS = ["studio", "stage", "street", "luxury"] as const;

const headshotValidator: Validator = async ({ args }) => {
  const preset = str(args["preset"]);
  if (preset && !(HEADSHOT_PRESET_IDS as readonly string[]).includes(preset)) {
    return {
      ok: false,
      askText:
        "That look isn't one of the headshot presets — pick studio, stage, street, or luxury, or describe the look in your own words. 🦈",
    };
  }
  const promptText = str(args["promptText"]);
  const ref = str(args["referenceImageUrl"]);
  const normalized: Record<string, unknown> = {
    mode: promptText ? "manual" : preset ? "preset" : "autopilot",
  };
  if (preset) normalized["preset"] = preset;
  if (promptText) normalized["promptText"] = promptText;
  if (ref && /^https:\/\//i.test(ref)) normalized["referenceImageUrl"] = ref;
  return { ok: true, args: normalized };
};

const headshotHandler: Handler = async (ctx) => {
  const body: Record<string, unknown> = {
    mode: str(ctx.args["mode"]) ?? "autopilot",
  };
  const preset = str(ctx.args["preset"]);
  if (preset) body["preset"] = preset;
  const promptText = str(ctx.args["promptText"]);
  if (promptText) body["promptText"] = promptText;
  const ref = str(ctx.args["referenceImageUrl"]);
  if (ref) body["referenceImageUrl"] = ref;
  const result = await runGenerateHeadshot(await railDeps(ctx), body);
  if (result.status !== 200) {
    throw railFailure(result, "Headshot generation failed.");
  }
  return {
    summary: "Made a headshot",
    target: typeof result.body?.path === "string" ? result.body.path : null,
    priceCharged: HEADSHOT_CREDITS,
    replyText: `Your headshot is ready: ${result.body?.url ?? "check your library"}. 🦈`,
  };
};

/* ── Stream pack asset ──────────────────────────────────────────────── */

const streamPackValidator: Validator = async ({ args }) => {
  const assetKey = str(args["asset"]);
  if (!assetKey) {
    return {
      ok: false,
      askText:
        "Which stream graphic should I make — a starting-soon screen, be-right-back screen, ending screen, webcam frame, chat frame, an alert, or a panel? One per ask. 🦈",
    };
  }
  const asset = STREAM_PACK_ASSETS.find((a) => a.key === assetKey);
  if (!asset) {
    const labels = STREAM_PACK_ASSETS.map((a) => a.label).join(", ");
    return {
      ok: false,
      askText: `I don't have a stream graphic called "${assetKey}". The pack has: ${labels}. Which one? 🦈`,
    };
  }
  const channelName = str(args["channelName"]);
  if (!channelName) {
    return {
      ok: false,
      askText: "What channel name should the graphic carry? Tell me and I'll set it up. 🦈",
    };
  }
  const normalized: Record<string, unknown> = { asset: assetKey, channelName };
  const theme = str(args["theme"]);
  if (theme) normalized["theme"] = theme;
  return { ok: true, args: normalized };
};

const streamPackHandler: Handler = async (ctx) => {
  const body: Record<string, unknown> = {
    asset: str(ctx.args["asset"]) ?? "",
    channelName: str(ctx.args["channelName"]) ?? "",
  };
  const theme = str(ctx.args["theme"]);
  if (theme) body["theme"] = theme;
  const result = await runGenerateStreamPack(await railDeps(ctx), body);
  if (result.status !== 200) {
    throw railFailure(result, "Stream graphic generation failed.");
  }
  const label =
    typeof result.body?.label === "string" ? result.body.label : "stream graphic";
  return {
    summary: `Made a stream graphic (${label})`,
    target: typeof result.body?.asset === "string" ? result.body.asset : null,
    priceCharged: STREAM_PACK_CREDIT_COST,
    replyText: `Done — your ${label} graphic is made and saved in your stream pack library, ready to apply in the studio. 🦈`,
  };
};

/* ── UGC persona ────────────────────────────────────────────────────── */

const ugcPersonaValidator: Validator = async ({ args }) => {
  const description = str(args["description"]);
  if (!description || description.length < 10) {
    return {
      ok: false,
      askText:
        "Describe the persona — who are they, roughly how old, what's their vibe? A sentence or two in your words is plenty; I won't invent them for you. 🦈",
    };
  }
  return { ok: true, args: { description: description.slice(0, 400) } };
};

const ugcPersonaHandler: Handler = async (ctx) => {
  const body: Record<string, unknown> = {
    description: str(ctx.args["description"]) ?? "",
  };
  /* The rail accepts a client idempotency key: the confirmation's
     key rides in, so a re-run of this same confirmed action can
     never charge twice at the rail. */
  if (ctx.idempotencyKey) body["idempotencyKey"] = ctx.idempotencyKey;
  const result = await runGenerateUgcPersona(await railDeps(ctx), body);
  if (result.status !== 200) {
    throw railFailure(result, "Persona generation failed.");
  }
  return {
    summary: "Made a UGC persona",
    priceCharged: UGC_PERSONA_CREDIT_COST,
    idempotencyKey: ctx.idempotencyKey ?? null,
    replyText: `Your persona is ready: ${result.body?.personaUrl ?? "check Promote → UGC Product Ads"} — use them as the face of your product ads. 🦈`,
  };
};

/* ── UGC product ad video ───────────────────────────────────────────── */

type UgcAdRow = typeof ugcAdsTable.$inferSelect;

function ugcAdBlocker(ad: UgcAdRow): string | null {
  if (ad.status === "ready") {
    return `Your "${ad.productName}" ad is already generated — it's waiting in your UGC ads. 🦈`;
  }
  if (ad.status === "generating") {
    return `Your "${ad.productName}" ad is already generating — give it a moment and check your UGC ads. 🦈`;
  }
  if (!normalizeScript(ad.script)) {
    return `Your "${ad.productName}" ad needs a script first — give me a hook line, the spoken lines, and a call to action, or write it on the UGC Product Ads page. 🦈`;
  }
  return null;
}

const ugcVideoValidator: Validator = async ({ userId, args }) => {
  const adIdArg = str(args["adId"]);
  if (adIdArg) {
    const [ad] = await db
      .select()
      .from(ugcAdsTable)
      .where(and(eq(ugcAdsTable.id, adIdArg), eq(ugcAdsTable.userId, userId)))
      .limit(1);
    if (!ad) {
      return {
        ok: false,
        askText: "I couldn't find that ad on your account — check your UGC ads and ask me again. 🦈",
      };
    }
    const blocker = ugcAdBlocker(ad);
    if (blocker) return { ok: false, askText: blocker };
    return { ok: true, args: { adId: ad.id } };
  }

  /* A brand-new ad in the same ask: product + style + the member's
     own script must ALL be present — never an invented script. */
  const productName = str(args["productName"]);
  const style = str(args["style"]);
  const script = normalizeScript(args["script"]);
  if (args["productName"] !== undefined || args["style"] !== undefined || args["script"] !== undefined) {
    if (!productName) {
      return { ok: false, askText: "What's the product the ad is for? Name it and I'll set it up. 🦈" };
    }
    if (!style || !(UGC_STYLES as readonly string[]).includes(style)) {
      return {
        ok: false,
        askText: `Pick a style for the ad: ${UGC_STYLES.join(", ")}. Which one fits your product? 🦈`,
      };
    }
    if (!script) {
      return {
        ok: false,
        askText:
          "The ad needs your script — a hook line, the lines the persona speaks, and a call to action. Give me those in your words and I'll set it up; I won't write one and charge you for it sight unseen. 🦈",
      };
    }
    const normalized: Record<string, unknown> = { productName, style, script };
    const productBlurb = str(args["productBlurb"]);
    if (productBlurb) normalized["productBlurb"] = productBlurb;
    return { ok: true, args: normalized };
  }

  /* No details: find the member's one ad that's ready to generate. */
  const mine = await db
    .select()
    .from(ugcAdsTable)
    .where(eq(ugcAdsTable.userId, userId));
  const ready = mine.filter(
    (a) => (a.status === "draft" || a.status === "failed") && normalizeScript(a.script),
  );
  if (ready.length === 1) return { ok: true, args: { adId: ready[0]!.id } };
  if (ready.length > 1) {
    const names = ready.map((a) => `"${a.productName}"`).join(", ");
    return {
      ok: false,
      askText: `You have ${ready.length} ads ready to generate: ${names}. Which one should I run? Name it and ask me again. 🦈`,
    };
  }
  return {
    ok: false,
    askText:
      "You don't have a UGC ad ready to generate. Tell me the product, the style (unboxing, honest-review, problem-fix, or grwm), and your script — hook, spoken lines, call to action — or set the ad up on the UGC Product Ads page first and I'll generate it from there. 🦈",
  };
};

const ugcVideoHandler: Handler = async (ctx) => {
  const deps = await railDeps(ctx);
  let adId = str(ctx.args["adId"]);
  if (!adId) {
    /* Free first half: create the ad record through its own rail
       (brief/shop truth intact), then render it. Only the render
       charges. */
    const created = await runCreateUgcAd(deps, {
      productSource: "upload",
      productName: str(ctx.args["productName"]) ?? "",
      productBlurb: str(ctx.args["productBlurb"]),
      style: str(ctx.args["style"]) ?? "",
      script: ctx.args["script"] ?? null,
    });
    if (created.status !== 201) {
      throw railFailure(created, "Could not set that ad up.");
    }
    adId = created.body?.ad?.id;
    if (typeof adId !== "string" || !adId) {
      throw new Error("The ad was set up without an id — nothing was charged.");
    }
  }
  const genBody: Record<string, unknown> = {};
  if (ctx.idempotencyKey) genBody["idempotencyKey"] = ctx.idempotencyKey;
  const result = await runGenerateUgcAd(deps, adId, genBody);
  if (result.status !== 200) {
    throw railFailure(result, "The ad didn't generate.");
  }
  if (result.body?.alreadyGenerated) {
    return {
      summary: "UGC ad was already generated",
      target: adId,
      priceCharged: 0,
      replyText:
        "That ad was already generated — it's in your UGC ads, and nothing was charged again. 🦈",
    };
  }
  return {
    summary: "Generated a UGC product ad video",
    target: adId,
    priceCharged: UGC_VIDEO_CREDIT_COST,
    idempotencyKey: ctx.idempotencyKey ?? null,
    replyText:
      "Done — your product ad is rendered and saved in your UGC ads and your clip library. 🦈",
  };
};

/* ── Spoken reply (chat-speak rail) ───────────────────────────────────
   Rides the rail's exported core (runChatSpeak, dynamically loaded
   like the bio-generator/sfx cores so registry load never drags the
   route in): same not-ready gate BEFORE any charge (voice uncast →
   503 voice_not_ready, zero charges), same charge-before-provider,
   same refund + void on provider/storage failure. The
   confirmation's idempotency key rides into the rail as its client
   key, so the rail's derived charge key incorporates it — a
   confirmed speak retried can never double-charge. */

const speakValidator: Validator = async ({ args }) => {
  const raw = args["text"];
  if (typeof raw === "string" && raw.length > MAX_SPEAK_TEXT_CHARS) {
    return {
      ok: false,
      askText:
        `That text is too long to speak — the limit is ${MAX_SPEAK_TEXT_CHARS} characters and I won't cut it off mid-thought. ` +
        `Give me a shorter piece to say and I'll set it up. 🦈`,
    };
  }
  const text = str(raw);
  if (!text) {
    return {
      ok: false,
      askText:
        "What should I say out loud? Give me the words — or ask me something first and then tell me to read my answer back — and I'll set it up. I won't invent words to speak for you. 🦈",
    };
  }
  return { ok: true, args: { text } };
};

const speakHandler: Handler = async (ctx) => {
  const text = str(ctx.args["text"]) ?? "";
  /* Defensive mirror of the validator: refuse honestly above the
     cap BEFORE the rail — never truncate a spoken reply. */
  if (text.length > MAX_SPEAK_TEXT_CHARS) {
    throw new Error(
      `Speak text is ${text.length} characters — over the ${MAX_SPEAK_TEXT_CHARS}-character cap. Refused before the rail; nothing was charged.`,
    );
  }
  const { runChatSpeak } = await import("../routes/chat-speak");
  const result = await runChatSpeak(await railDeps(ctx), {
    text,
    idempotencyKey: ctx.idempotencyKey ?? undefined,
  });
  if (result.status !== 200) {
    throw railFailure(result, "Spoken reply failed.");
  }
  const playUrl =
    typeof result.body?.audioPlayUrl === "string" && result.body.audioPlayUrl
      ? result.body.audioPlayUrl
      : typeof result.body?.audioUrl === "string"
        ? result.body.audioUrl
        : "";
  return {
    summary: "Spoke a reply out loud",
    target: typeof result.body?.audioRef === "string" ? result.body.audioRef : null,
    priceCharged: CHAT_SPEAK_CREDITS,
    idempotencyKey: ctx.idempotencyKey ?? null,
    replyText: playUrl
      ? `Here it is, out loud — press play: ${playUrl} 🦈`
      : "Done — your spoken reply is ready in chat. 🦈",
  };
};
/* ── Tier-3 Expansion Wave 1 (operator build-order item 6) ────────────
   Fourteen more charged rails, each riding its rail's EXPORTED CORE
   in the same style as Lane E above: the rail's charge is the only
   charge, its refund behavior is unchanged, and each validator asks
   (never invents) when a required detail is missing. Handlers reach
   their rail cores by dynamic import (the bio.generate convention),
   so registry load never drags a route module in.

   Deliberately NOT in this wave (bar failures, named in the lane
   report): generate.voiceover (per-minute pricing — no fixed
   priceVb can express it), generate.logo (two tier prices, 100
   async-reserve / 200 sync, and the route charges through its own
   env-overridden locals, not the exported pricing constants), and
   posts.assist (funding is not a fixed charge — plan boosts and the
   admin path can fund an assist for 0 VB, so a fixed registry price
   would misstate what the rail charges). */

/* ── Beat (fixed BEAT_CREDIT_COST) ──────────────────────────────────── */

const beatValidator: Validator = async ({ args }) => {
  const vibe = str(args["vibe"]);
  if (!vibe || vibe.length < 3) {
    return {
      ok: false,
      askText:
        "What vibe should the beat carry — dark trap, smooth lofi, bouncy afrobeats? Describe it in your words and I'll set it up. 🦈",
    };
  }
  const normalized: Record<string, unknown> = { vibe };
  const genre = str(args["genre"]);
  if (genre) normalized["genre"] = genre;
  const bpm = num(args["bpm"]);
  if (bpm !== undefined) normalized["bpm"] = bpm;
  const musicalKey = str(args["musicalKey"]);
  if (musicalKey) normalized["musicalKey"] = musicalKey;
  const lengthSeconds = num(args["lengthSeconds"]);
  if (lengthSeconds !== undefined) normalized["lengthSeconds"] = lengthSeconds;
  const beatTitle = str(args["beatTitle"]);
  if (beatTitle) normalized["beatTitle"] = beatTitle;
  return { ok: true, args: normalized };
};

const beatHandler: Handler = async (ctx) => {
  const { runGenerateBeat } = await import("../routes/generate/beat");
  const { BEAT_CREDIT_COST } = await import("../routes/generate/beat");
  const body: Record<string, unknown> = { vibe: str(ctx.args["vibe"]) ?? "" };
  const genre = str(ctx.args["genre"]);
  if (genre) body["genre"] = genre;
  const bpm = num(ctx.args["bpm"]);
  if (bpm !== undefined) body["bpm"] = bpm;
  const musicalKey = str(ctx.args["musicalKey"]);
  if (musicalKey) body["musicalKey"] = musicalKey;
  const lengthSeconds = num(ctx.args["lengthSeconds"]);
  if (lengthSeconds !== undefined) body["lengthSeconds"] = lengthSeconds;
  const beatTitle = str(ctx.args["beatTitle"]);
  if (beatTitle) body["beatTitle"] = beatTitle;
  const result = await runGenerateBeat(await railDeps(ctx), body);
  if (result.status !== 200) {
    throw railFailure(result, "Beat generation failed.");
  }
  return {
    summary: `Made a beat (${body["vibe"]})`,
    target: typeof result.body?.storagePath === "string" ? result.body.storagePath : null,
    priceCharged: BEAT_CREDIT_COST,
    replyText: `Done — your beat is made and saved in your generation history: ${result.body?.url ?? "open the Beat Maker page to hear it"}. 🦈`,
  };
};

/* ── Cover art (standard tier only — the fixed 200 VB price) ──────────
   The rail's other tier (premium, 300 VB) is a different price, so
   this tool runs the standard tier ONLY: the validator refuses a
   premium ask instead of quoting 200 and charging 300. */

const COVER_ART_STYLE_KEYS = ["luxury-gold", "dark-moody", "vibrant-pop", "retro", "minimal", "chrome-y2k"];
const COVER_ART_RATIO_KEYS = ["1:1", "16:9", "9:16"];

const coverArtValidator: Validator = async ({ args }) => {
  const tier = str(args["tier"]);
  if (tier && tier !== "standard") {
    return {
      ok: false,
      askText:
        "In chat I run cover art at the standard tier (200 Visual Bucs). The premium tier is 300 and lives on the Cover Art page — ask me for standard here, or open that page for premium. 🦈",
    };
  }
  const songTitle = str(args["songTitle"]);
  if (!songTitle) {
    return { ok: false, askText: "What's the song title for the cover? Tell me and I'll set it up. 🦈" };
  }
  const artistName = str(args["artistName"]);
  if (!artistName) {
    return { ok: false, askText: "What artist name should the cover carry? Tell me and I'll set it up. 🦈" };
  }
  const style = str(args["style"]);
  if (style && !COVER_ART_STYLE_KEYS.includes(style)) {
    return {
      ok: false,
      askText: `That style isn't one of the cover art styles — pick one of: ${COVER_ART_STYLE_KEYS.join(", ")}. 🦈`,
    };
  }
  const aspectRatio = str(args["aspectRatio"]);
  if (aspectRatio && !COVER_ART_RATIO_KEYS.includes(aspectRatio)) {
    return {
      ok: false,
      askText: `That ratio isn't one of the cover art ratios — pick one of: ${COVER_ART_RATIO_KEYS.join(", ")}. 🦈`,
    };
  }
  const normalized: Record<string, unknown> = { songTitle, artistName, tier: "standard" };
  const mood = str(args["mood"]);
  if (mood) normalized["mood"] = mood;
  if (style) normalized["style"] = style;
  if (aspectRatio) normalized["aspectRatio"] = aspectRatio;
  const layout = str(args["layout"]);
  if (layout) normalized["layout"] = layout;
  return { ok: true, args: normalized };
};

const coverArtHandler: Handler = async (ctx) => {
  const { runGenerateCoverArt } = await import("../routes/generate/cover-art");
  const { COVER_ART_STANDARD_CREDITS } = await import("../routes/generate/cover-art");
  const body: Record<string, unknown> = {
    songTitle: str(ctx.args["songTitle"]) ?? "",
    artistName: str(ctx.args["artistName"]) ?? "",
    tier: "standard",
  };
  const mood = str(ctx.args["mood"]);
  if (mood) body["mood"] = mood;
  const style = str(ctx.args["style"]);
  if (style) body["style"] = style;
  const aspectRatio = str(ctx.args["aspectRatio"]);
  if (aspectRatio) body["aspectRatio"] = aspectRatio;
  const layout = str(ctx.args["layout"]);
  if (layout) body["layout"] = layout;
  const result = await runGenerateCoverArt(await railDeps(ctx), body);
  if (result.status !== 200) {
    throw railFailure(result, "Cover art generation failed.");
  }
  return {
    summary: `Made cover art for ${body["songTitle"]}`,
    target: typeof result.body?.path === "string" ? result.body.path : null,
    priceCharged: COVER_ART_STANDARD_CREDITS,
    replyText: `Done — your cover art for "${body["songTitle"]}" is ready: ${result.body?.url ?? "check your library"}. 🦈`,
  };
};

/* ── Thumbnail (fixed BATCH_CREDIT_COST per 4-variation batch) ──────── */

const THUMBNAIL_STYLE_KEYS = ["bold-text-pop", "shocked-face", "before-after", "luxury", "gaming", "vlog"];

const thumbnailValidator: Validator = async ({ args }) => {
  const prompt = str(args["prompt"]);
  if (!prompt || prompt.length < 3) {
    return {
      ok: false,
      askText:
        "What should the thumbnail show? Describe the scene in your words and I'll set it up — I won't invent one for you. 🦈",
    };
  }
  const stylePreset = str(args["stylePreset"]);
  if (stylePreset && !THUMBNAIL_STYLE_KEYS.includes(stylePreset)) {
    return {
      ok: false,
      askText: `That style isn't one of the thumbnail styles — pick one of: ${THUMBNAIL_STYLE_KEYS.join(", ")}. 🦈`,
    };
  }
  const aspectRatio = str(args["aspectRatio"]);
  if (aspectRatio && !["16:9", "9:16"].includes(aspectRatio)) {
    return { ok: false, askText: "Thumbnails come in 16:9 (YouTube) or 9:16 (Shorts) — which one? 🦈" };
  }
  const normalized: Record<string, unknown> = { prompt };
  if (stylePreset) normalized["stylePreset"] = stylePreset;
  if (aspectRatio) normalized["aspectRatio"] = aspectRatio;
  const overlayText = str(args["overlayText"]);
  if (overlayText) normalized["overlayText"] = overlayText;
  const overlayFont = str(args["overlayFont"]);
  if (overlayFont) normalized["overlayFont"] = overlayFont;
  return { ok: true, args: normalized };
};

const thumbnailHandler: Handler = async (ctx) => {
  const { runGenerateThumbnail } = await import("../routes/generate/thumbnail-generator");
  const { BATCH_CREDIT_COST } = await import("../routes/generate/thumbnail-generator");
  const body: Record<string, unknown> = { prompt: str(ctx.args["prompt"]) ?? "" };
  const stylePreset = str(ctx.args["stylePreset"]);
  if (stylePreset) body["stylePreset"] = stylePreset;
  const aspectRatio = str(ctx.args["aspectRatio"]);
  if (aspectRatio) body["aspectRatio"] = aspectRatio;
  const overlayText = str(ctx.args["overlayText"]);
  if (overlayText) body["overlayText"] = overlayText;
  const overlayFont = str(ctx.args["overlayFont"]);
  if (overlayFont) body["overlayFont"] = overlayFont;
  const result = await runGenerateThumbnail(await railDeps(ctx), body);
  if (result.status !== 200) {
    throw railFailure(result, "Thumbnail generation failed.");
  }
  const images = Array.isArray(result.body?.images) ? result.body.images : [];
  const first = images[0] as { url?: unknown } | undefined;
  return {
    summary: `Made a thumbnail batch (${body["prompt"]})`,
    target: typeof first?.url === "string" ? first.url : null,
    priceCharged: BATCH_CREDIT_COST,
    replyText: `Done — your thumbnail batch of ${images.length || 4} variations is made and saved in your thumbnail library${typeof first?.url === "string" ? `: ${first.url}` : ""}. 🦈`,
  };
};

/* ── Script writer (fixed SCRIPT_WRITER_CREDIT_COST) ────────────────── */

const SCRIPT_PLATFORMS = ["youtube", "tiktok", "reels"];
const SCRIPT_LENGTHS = ["short", "medium", "long", "deep"];
const SCRIPT_TONES = ["educational", "entertaining", "inspirational", "controversial"];

const scriptValidator: Validator = async ({ args }) => {
  const topic = str(args["topic"]);
  if (!topic) {
    return { ok: false, askText: "What should the script be about? Give me the topic in your words and I'll set it up. 🦈" };
  }
  const platform = str(args["platform"]);
  if (!platform || !SCRIPT_PLATFORMS.includes(platform)) {
    return { ok: false, askText: `Which platform is the script for — ${SCRIPT_PLATFORMS.join(", ")}? 🦈` };
  }
  const length = str(args["length"]);
  if (!length || !SCRIPT_LENGTHS.includes(length)) {
    return {
      ok: false,
      askText: "How long should the script run — short (under a minute), medium (1-3 minutes), long (3-10), or deep (10+)? 🦈",
    };
  }
  const tone = str(args["tone"]);
  if (!tone || !SCRIPT_TONES.includes(tone)) {
    return { ok: false, askText: `What tone should it carry — ${SCRIPT_TONES.join(", ")}? 🦈` };
  }
  const normalized: Record<string, unknown> = { topic, platform, length, tone };
  const audience = str(args["audience"]);
  if (audience) normalized["audience"] = audience;
  const ctaGoal = str(args["ctaGoal"]);
  if (ctaGoal) normalized["ctaGoal"] = ctaGoal;
  return { ok: true, args: normalized };
};

const scriptHandler: Handler = async (ctx) => {
  const { runScriptWriter } = await import("../routes/generate/script-writer");
  const { SCRIPT_WRITER_CREDIT_COST } = await import("../routes/generate/script-writer");
  const body: Record<string, unknown> = {
    topic: str(ctx.args["topic"]) ?? "",
    platform: str(ctx.args["platform"]) ?? "",
    length: str(ctx.args["length"]) ?? "",
    tone: str(ctx.args["tone"]) ?? "",
  };
  const audience = str(ctx.args["audience"]);
  if (audience) body["audience"] = audience;
  const ctaGoal = str(ctx.args["ctaGoal"]);
  if (ctaGoal) body["ctaGoal"] = ctaGoal;
  const result = await runScriptWriter(await railDeps(ctx), body);
  if (result.status !== 200) {
    throw railFailure(result, "Script writing failed.");
  }
  const title = typeof result.body?.title === "string" ? result.body.title : "your script";
  const hook = typeof result.body?.hook === "string" ? result.body.hook : "";
  const teleprompter = typeof result.body?.teleprompter === "string" ? result.body.teleprompter : "";
  return {
    summary: `Wrote a script (${body["topic"]})`,
    target: title,
    priceCharged: SCRIPT_WRITER_CREDIT_COST,
    replyText:
      `Done — your script "${title}" is written.${hook ? ` It opens with: "${hook}"` : ""} 🦈` +
      (teleprompter ? `\n${teleprompter}` : ""),
  };
};

/* ── Title studio (fixed TITLE_STUDIO_CREDITS) ──────────────────────── */

const TITLE_PLATFORMS = ["youtube", "tiktok", "instagram"];
const TITLE_TONES = ["hype", "professional", "funny"];

const titlesValidator: Validator = async ({ args }) => {
  const topic = str(args["topic"]);
  if (!topic) {
    return { ok: false, askText: "What is the video about? Give me the topic in your words and I'll package it. 🦈" };
  }
  const platform = str(args["platform"]);
  if (!platform || !TITLE_PLATFORMS.includes(platform)) {
    return { ok: false, askText: `Which platform are the titles for — ${TITLE_PLATFORMS.join(", ")}? 🦈` };
  }
  const tone = str(args["tone"]);
  if (tone && !TITLE_TONES.includes(tone)) {
    return { ok: false, askText: `That tone isn't one of the title tones — pick one of: ${TITLE_TONES.join(", ")}. 🦈` };
  }
  const normalized: Record<string, unknown> = { topic, platform };
  if (tone) normalized["tone"] = tone;
  const keywords = str(args["keywords"]);
  if (keywords) normalized["keywords"] = keywords;
  return { ok: true, args: normalized };
};

const titlesHandler: Handler = async (ctx) => {
  const { runTitleStudio } = await import("../routes/generate/title-studio");
  const { TITLE_STUDIO_CREDITS } = await import("../routes/generate/title-studio");
  const body: Record<string, unknown> = {
    topic: str(ctx.args["topic"]) ?? "",
    platform: str(ctx.args["platform"]) ?? "",
  };
  const tone = str(ctx.args["tone"]);
  if (tone) body["tone"] = tone;
  const keywords = str(ctx.args["keywords"]);
  if (keywords) body["keywords"] = keywords;
  const result = await runTitleStudio(await railDeps(ctx), body);
  if (result.status !== 200) {
    throw railFailure(result, "Title packaging failed.");
  }
  const titles = Array.isArray(result.body?.titles) ? result.body.titles : [];
  const lines = titles
    .slice(0, 5)
    .map((t: { title?: unknown }) => (typeof t?.title === "string" ? `• ${t.title}` : ""))
    .filter(Boolean)
    .join("\n");
  return {
    summary: `Packaged titles (${body["topic"]})`,
    target: typeof titles[0]?.title === "string" ? titles[0].title : null,
    priceCharged: TITLE_STUDIO_CREDITS,
    replyText: `Done — your title pack is ready. Top picks:\n${lines} 🦈`,
  };
};

/* ── Sponsor deal matcher (fixed SPONSOR_AI_CREDIT_COST) ────────────── */

const sponsorMatchValidator: Validator = async ({ args }) => {
  const niche = str(args["niche"]);
  if (!niche) {
    return { ok: false, askText: "What's your niche — what do you create? A few words and I'll find your matches. 🦈" };
  }
  const normalized: Record<string, unknown> = { niche };
  const followers = num(args["followers"]);
  if (followers !== undefined) normalized["followers"] = Math.max(0, Math.round(followers));
  const platforms = strList(args["platforms"]);
  if (platforms.length > 0) normalized["platforms"] = platforms;
  return { ok: true, args: normalized };
};

const sponsorMatchHandler: Handler = async (ctx) => {
  const { runSponsorMatch } = await import("../routes/generate/sponsors");
  const { SPONSOR_AI_CREDIT_COST } = await import("../routes/generate/sponsors");
  const body: Record<string, unknown> = { niche: str(ctx.args["niche"]) ?? "" };
  const followers = num(ctx.args["followers"]);
  if (followers !== undefined) body["followers"] = Math.max(0, Math.round(followers));
  const platforms = strList(ctx.args["platforms"]);
  if (platforms.length > 0) body["platforms"] = platforms;
  const result = await runSponsorMatch(await railDeps(ctx), body);
  if (result.status !== 200) {
    throw railFailure(result, "Deal matching failed.");
  }
  const matches = Array.isArray(result.body?.matches) ? result.body.matches : [];
  if (matches.length === 0) {
    /* The rail refunds in full when there are no active deals —
       report exactly that: no charge. */
    return {
      summary: "Ran the deal matcher (no active deals)",
      priceCharged: 0,
      replyText: "No active sponsor deals right now — nothing was charged. Check back soon and I'll run it again. 🦈",
    };
  }
  const lines = matches
    .map((m: { brandName?: unknown; score?: unknown }) =>
      typeof m?.brandName === "string" ? `• ${m.brandName}${typeof m.score === "number" ? ` — ${m.score}/100 fit` : ""}` : "",
    )
    .filter(Boolean)
    .join("\n");
  return {
    summary: `Found sponsor matches for ${body["niche"]}`,
    priceCharged: SPONSOR_AI_CREDIT_COST,
    replyText: `Done — your best sponsor matches:\n${lines} 🦈`,
  };
};

/* ── Sponsor pitch writer (fixed SPONSOR_AI_CREDIT_COST) ────────────── */

const SPONSOR_PITCH_TONES = ["professional", "bold", "friendly"];
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const sponsorPitchValidator: Validator = async ({ args }) => {
  const dealId = str(args["dealId"]);
  if (!dealId || !UUID_RE.test(dealId)) {
    return {
      ok: false,
      askText:
        "Which deal should I pitch for? Give me the deal's id (it's on the deal's page in Brand Deals) and I'll set it up — I won't pick a deal for you. 🦈",
    };
  }
  const niche = str(args["niche"]);
  if (!niche) {
    return { ok: false, askText: "What's your niche — what do you create? A few words and I'll write the pitch. 🦈" };
  }
  const tone = str(args["tone"]);
  if (tone && !SPONSOR_PITCH_TONES.includes(tone)) {
    return { ok: false, askText: `That tone isn't one of the pitch tones — pick one of: ${SPONSOR_PITCH_TONES.join(", ")}. 🦈` };
  }
  const normalized: Record<string, unknown> = { dealId, niche };
  const creatorName = str(args["creatorName"]);
  if (creatorName) normalized["creatorName"] = creatorName;
  const followers = num(args["followers"]);
  if (followers !== undefined) normalized["followers"] = Math.max(0, Math.round(followers));
  const platforms = strList(args["platforms"]);
  if (platforms.length > 0) normalized["platforms"] = platforms;
  const achievements = str(args["achievements"]);
  if (achievements) normalized["achievements"] = achievements;
  if (tone) normalized["tone"] = tone;
  return { ok: true, args: normalized };
};

const sponsorPitchHandler: Handler = async (ctx) => {
  const { runSponsorPitch } = await import("../routes/generate/sponsors");
  const { SPONSOR_AI_CREDIT_COST } = await import("../routes/generate/sponsors");
  const body: Record<string, unknown> = {
    dealId: str(ctx.args["dealId"]) ?? "",
    niche: str(ctx.args["niche"]) ?? "",
  };
  const creatorName = str(ctx.args["creatorName"]);
  if (creatorName) body["creatorName"] = creatorName;
  const followers = num(ctx.args["followers"]);
  if (followers !== undefined) body["followers"] = Math.max(0, Math.round(followers));
  const platforms = strList(ctx.args["platforms"]);
  if (platforms.length > 0) body["platforms"] = platforms;
  const achievements = str(ctx.args["achievements"]);
  if (achievements) body["achievements"] = achievements;
  const tone = str(ctx.args["tone"]);
  if (tone) body["tone"] = tone;
  const result = await runSponsorPitch(await railDeps(ctx), body);
  if (result.status !== 200) {
    throw railFailure(result, "Pitch writing failed.");
  }
  const pitch = typeof result.body?.pitch === "string" ? result.body.pitch : "";
  const subject = typeof result.body?.subject === "string" ? result.body.subject : "";
  return {
    summary: "Wrote a sponsor pitch",
    target: body["dealId"] as string,
    priceCharged: SPONSOR_AI_CREDIT_COST,
    replyText: `Done — your pitch is written.${subject ? ` Subject: ${subject}` : ""} 🦈\n${pitch}`,
  };
};

/* ── Invoice (fixed INVOICE_CREDIT_COST) ──────────────────────────────
   The amount and the client come from the member, never from the
   operator: the validator accepts either full lineItems or a single
   described item + its amount, and asks when either is missing. */

interface InvoiceLine {
  description: string;
  quantity: number;
  rateCents: number;
}

function normalizeInvoiceLines(args: Record<string, unknown>): InvoiceLine[] | null {
  if (Array.isArray(args["lineItems"])) {
    const lines: InvoiceLine[] = [];
    for (const raw of args["lineItems"]) {
      if (!raw || typeof raw !== "object") continue;
      const item = raw as Record<string, unknown>;
      const description = str(item["description"]);
      const rateCents = num(item["rateCents"]) ?? num(item["amountCents"]);
      if (!description || rateCents === undefined || rateCents < 0) continue;
      const quantity = num(item["quantity"]);
      lines.push({
        description,
        quantity: quantity !== undefined && quantity > 0 ? quantity : 1,
        rateCents: Math.round(rateCents),
      });
    }
    return lines.length > 0 ? lines : null;
  }
  const description = str(args["itemDescription"]) ?? str(args["description"]);
  const amountCents =
    num(args["amountCents"]) ?? (num(args["amount"]) !== undefined ? Math.round(num(args["amount"])! * 100) : undefined);
  if (description && amountCents !== undefined && amountCents >= 0) {
    return [{ description, quantity: 1, rateCents: amountCents }];
  }
  return null;
}

const invoiceValidator: Validator = async ({ args }) => {
  const brandName = str(args["brandName"]);
  if (!brandName) {
    return { ok: false, askText: "Who is the invoice for — what brand or client name goes on it? 🦈" };
  }
  const creatorName = str(args["creatorName"]);
  if (!creatorName) {
    return { ok: false, askText: "What creator name should the invoice be from — your name or artist name? 🦈" };
  }
  const lineItems = normalizeInvoiceLines(args);
  if (!lineItems) {
    return {
      ok: false,
      askText:
        "What am I billing for, and how much? Give me each item and its amount (like \"sponsored post, $500\") — I won't invent a charge for you. 🦈",
    };
  }
  const dueDate = str(args["dueDate"]);
  if (!dueDate || Number.isNaN(Date.parse(dueDate))) {
    return { ok: false, askText: "When is the invoice due? Give me a date (like 2026-12-20) and I'll set it up. 🦈" };
  }
  const normalized: Record<string, unknown> = { brandName, creatorName, lineItems, dueDate };
  const brandEmail = str(args["brandEmail"]);
  if (brandEmail) normalized["brandEmail"] = brandEmail;
  const creatorEmail = str(args["creatorEmail"]);
  if (creatorEmail) normalized["creatorEmail"] = creatorEmail;
  const paymentDetails = str(args["paymentDetails"]);
  if (paymentDetails) normalized["paymentDetails"] = paymentDetails;
  const currency = str(args["currency"]);
  if (currency) normalized["currency"] = currency.toUpperCase();
  const notes = str(args["notes"]);
  if (notes) normalized["notes"] = notes;
  return { ok: true, args: normalized };
};

const invoiceHandler: Handler = async (ctx) => {
  const { runGenerateInvoiceCore } = await import("../routes/generate/invoice");
  const { INVOICE_CREDIT_COST } = await import("../routes/generate/invoice");
  const body: Record<string, unknown> = {
    brandName: str(ctx.args["brandName"]) ?? "",
    creatorName: str(ctx.args["creatorName"]) ?? "",
    lineItems: Array.isArray(ctx.args["lineItems"]) ? ctx.args["lineItems"] : [],
    dueDate: str(ctx.args["dueDate"]) ?? "",
  };
  const brandEmail = str(ctx.args["brandEmail"]);
  if (brandEmail) body["brandEmail"] = brandEmail;
  const creatorEmail = str(ctx.args["creatorEmail"]);
  if (creatorEmail) body["creatorEmail"] = creatorEmail;
  const paymentDetails = str(ctx.args["paymentDetails"]);
  if (paymentDetails) body["paymentDetails"] = paymentDetails;
  const currency = str(ctx.args["currency"]);
  if (currency) body["currency"] = currency;
  const notes = str(ctx.args["notes"]);
  if (notes) body["notes"] = notes;
  const result = await runGenerateInvoiceCore(await railDeps(ctx), body);
  if (result.status !== 200) {
    throw railFailure(result, "Invoice generation failed.");
  }
  const invoice = (result.body?.invoice ?? {}) as { invoiceNumber?: unknown; totalCents?: unknown; currency?: unknown };
  const number = typeof invoice.invoiceNumber === "string" ? invoice.invoiceNumber : "your invoice";
  const total =
    typeof invoice.totalCents === "number"
      ? ` for $${(invoice.totalCents / 100).toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`
      : "";
  return {
    summary: `Generated invoice ${number}`,
    target: number,
    priceCharged: INVOICE_CREDIT_COST,
    replyText: `Done — invoice ${number}${total} is generated and saved in your invoice list, ready to send. 🦈`,
  };
};

/* ── Album publish (fixed ALBUM_PUBLISH_COST) ─────────────────────────
   Mirrors bio.publish: resolve the member's own album by id, title,
   or slug at proposal time with the exactly-one-or-ask discipline. */

const albumValidator: Validator = async ({ userId, args }) => {
  const rows = await db
    .select()
    .from(albumsTable)
    .where(eq(albumsTable.user_id, userId));
  const albumArg = str(args["album"]);
  if (albumArg) {
    const wanted = albumArg.toLowerCase();
    const album = rows.find(
      (r) =>
        r.id === albumArg ||
        (r.slug ?? "").toLowerCase() === wanted ||
        r.title.toLowerCase() === wanted,
    );
    if (!album) {
      return {
        ok: false,
        askText: `I couldn't find an album matching "${albumArg}" on your account — check the name and ask me again. 🦈`,
      };
    }
    if (album.status === "published") {
      return { ok: false, askText: `Your album "${album.title}" is already published — it's live. 🦈` };
    }
    return { ok: true, args: { albumId: album.id } };
  }
  const drafts = rows.filter((r) => r.status !== "published");
  if (drafts.length === 0) {
    return {
      ok: false,
      askText:
        rows.length > 0
          ? "All your albums are already published — there's nothing waiting to go live. 🦈"
          : "You don't have an album yet — build one on the Albums page first, and then I can publish it for you. 🦈",
    };
  }
  if (drafts.length > 1) {
    const names = drafts.map((r) => `"${r.title}"`).join(", ");
    return {
      ok: false,
      askText: `You have ${drafts.length} unpublished albums: ${names}. Which one should I publish? Name it and ask me again. 🦈`,
    };
  }
  return { ok: true, args: { albumId: drafts[0]!.id } };
};

const albumHandler: Handler = async (ctx) => {
  const { runPublishAlbum } = await import("../routes/albums");
  const { ALBUM_PUBLISH_COST } = await import("../routes/albums");
  const albumId = str(ctx.args["albumId"]) ?? "";
  const result = await runPublishAlbum(await railDeps(ctx), albumId);
  if (result.status !== 200) {
    throw railFailure(result, "Publishing the album failed.");
  }
  const album = (result.body?.album ?? {}) as { slug?: unknown; title?: unknown };
  const slug = typeof album.slug === "string" ? album.slug : null;
  const title = typeof album.title === "string" ? album.title : "your album";
  return {
    summary: `Published album ${title}`,
    target: slug ?? albumId,
    priceCharged: ALBUM_PUBLISH_COST,
    replyText: `Published — your album "${title}" is live${slug ? ` at /album/${slug}` : ""}. 🦈`,
  };
};

/* ── Press kit (fixed PRESS_KIT_GENERATE_CREDITS) ───────────────────── */

const pressKitValidator: Validator = async ({ args }) => {
  const artistName = str(args["artist_name"]) ?? str(args["artistName"]);
  if (!artistName) {
    return { ok: false, askText: "What artist name goes on the press kit? Tell me and I'll set it up. 🦈" };
  }
  const handleRaw = str(args["handle"]);
  if (!handleRaw) {
    return {
      ok: false,
      askText:
        "What handle should the press kit live at — like /press/your-handle (lowercase letters, numbers, hyphens)? Pick one and I'll set it up. 🦈",
    };
  }
  const handle = handleRaw.toLowerCase().replace(/^@/, "");
  if (!pressKitHandleSchema.safeParse(handle).success) {
    return {
      ok: false,
      askText:
        "That handle won't work — handles are 3-30 characters of lowercase letters, numbers, and hyphens, with no hyphen at either end. Pick another and ask me again. 🦈",
    };
  }
  const normalized: Record<string, unknown> = { handle, artist_name: artistName };
  const tagline = str(args["tagline"]);
  if (tagline) normalized["tagline"] = tagline;
  const genre = str(args["genre"]);
  if (genre) normalized["genre"] = genre;
  const location = str(args["location"]);
  if (location) normalized["location"] = location;
  const bookingEmail = str(args["booking_email"]) ?? str(args["bookingEmail"]);
  if (bookingEmail) normalized["booking_email"] = bookingEmail;
  const achievements = strList(args["achievements"]);
  if (achievements.length > 0) normalized["achievements"] = achievements;
  return { ok: true, args: normalized };
};

const pressKitHandler: Handler = async (ctx) => {
  const { runGeneratePressKit } = await import("../routes/generate/press-kit");
  const { PRESS_KIT_GENERATE_CREDITS } = await import("../routes/generate/press-kit");
  const body: Record<string, unknown> = {
    handle: str(ctx.args["handle"]) ?? "",
    artist_name: str(ctx.args["artist_name"]) ?? "",
  };
  const tagline = str(ctx.args["tagline"]);
  if (tagline) body["tagline"] = tagline;
  const genre = str(ctx.args["genre"]);
  if (genre) body["genre"] = genre;
  const location = str(ctx.args["location"]);
  if (location) body["location"] = location;
  const bookingEmail = str(ctx.args["booking_email"]);
  if (bookingEmail) body["booking_email"] = bookingEmail;
  const achievements = strList(ctx.args["achievements"]);
  if (achievements.length > 0) body["achievements"] = achievements;
  const result = await runGeneratePressKit(await railDeps(ctx), body);
  if (result.status !== 200) {
    throw railFailure(result, "Press kit generation failed.");
  }
  const kit = (result.body?.kit ?? {}) as { handle?: unknown };
  const handle = typeof kit.handle === "string" ? kit.handle : body["handle"];
  return {
    summary: `Made a press kit (${handle})`,
    target: typeof handle === "string" ? handle : null,
    priceCharged: PRESS_KIT_GENERATE_CREDITS,
    replyText: `Done — your press kit is live at /press/${handle}. 🦈`,
  };
};

/* ── Brand deal finder (fixed BRAND_DEAL_CREDIT_COST) ───────────────── */

const DEAL_AUDIENCE_SIZES = ["under-1k", "1k-10k", "10k-50k", "50k-250k", "250k-plus"];
const DEAL_TYPE_KEYS = ["sponsored-post", "affiliate", "ambassadorship", "product-gifting", "usage-licensing"];

const dealsFindValidator: Validator = async ({ args }) => {
  const niche = str(args["niche"]);
  if (!niche) {
    return { ok: false, askText: "What's your niche — what do you create? A few words and I'll hunt for deals. 🦈" };
  }
  const audienceSize = str(args["audienceSize"]);
  if (!audienceSize || !DEAL_AUDIENCE_SIZES.includes(audienceSize)) {
    return {
      ok: false,
      askText: `How big is your audience — ${DEAL_AUDIENCE_SIZES.join(", ")}? Pick the band you're in. 🦈`,
    };
  }
  const platforms = strList(args["platforms"]);
  if (platforms.length === 0) {
    return { ok: false, askText: "Which platforms do you post on — YouTube, TikTok, Instagram? Name at least one. 🦈" };
  }
  const contentStyle = str(args["contentStyle"]);
  if (!contentStyle) {
    return { ok: false, askText: "What's your content style in a few words — reviews, skits, tutorials, live sessions? 🦈" };
  }
  const dealTypes = strList(args["dealTypes"]).filter((d) => DEAL_TYPE_KEYS.includes(d));
  const normalized: Record<string, unknown> = { niche, audienceSize, platforms, contentStyle };
  if (dealTypes.length > 0) normalized["dealTypes"] = dealTypes;
  return { ok: true, args: normalized };
};

const dealsFindHandler: Handler = async (ctx) => {
  const { runFindBrandDeals } = await import("../routes/generate/brand-deals");
  const { BRAND_DEAL_CREDIT_COST } = await import("../routes/generate/brand-deals");
  const body: Record<string, unknown> = {
    niche: str(ctx.args["niche"]) ?? "",
    audienceSize: str(ctx.args["audienceSize"]) ?? "",
    platforms: strList(ctx.args["platforms"]),
    contentStyle: str(ctx.args["contentStyle"]) ?? "",
  };
  const dealTypes = strList(ctx.args["dealTypes"]);
  if (dealTypes.length > 0) body["dealTypes"] = dealTypes;
  const result = await runFindBrandDeals(await railDeps(ctx), body);
  if (result.status !== 200) {
    throw railFailure(result, "Brand deal search failed.");
  }
  const deals = Array.isArray(result.body?.deals) ? result.body.deals : [];
  const lines = deals
    .slice(0, 5)
    .map((d: { brand?: unknown; fitScore?: unknown }) =>
      typeof d?.brand === "string" ? `• ${d.brand}${typeof d.fitScore === "number" ? ` — ${d.fitScore}/100 fit` : ""}` : "",
    )
    .filter(Boolean)
    .join("\n");
  return {
    summary: `Found brand deals for ${body["niche"]}`,
    priceCharged: BRAND_DEAL_CREDIT_COST,
    replyText: `Done — brand opportunities that fit you:\n${lines}\nVerify each program on the brand's own pages before you pitch — programs and payouts change. 🦈`,
  };
};

/* ── Hook studio, hooks mode (fixed HOOK_STUDIO_CREDITS) ────────────── */

const HOOK_VIDEO_TYPES = ["music-promo", "behind-the-scenes", "tutorial", "announcement"];

const hookValidator: Validator = async ({ args }) => {
  const videoType = str(args["videoType"]);
  if (!videoType || !HOOK_VIDEO_TYPES.includes(videoType)) {
    return {
      ok: false,
      askText: `What kind of video are the hooks for — ${HOOK_VIDEO_TYPES.join(", ")}? 🦈`,
    };
  }
  const normalized: Record<string, unknown> = { mode: "hooks", videoType };
  const topic = str(args["topic"]);
  if (topic) normalized["topic"] = topic;
  return { ok: true, args: normalized };
};

const hookHandler: Handler = async (ctx) => {
  const { runHookStudio } = await import("../routes/generate/hook-studio");
  const { HOOK_STUDIO_CREDITS } = await import("../routes/generate/hook-studio");
  const body: Record<string, unknown> = {
    mode: "hooks",
    videoType: str(ctx.args["videoType"]) ?? "",
  };
  const topic = str(ctx.args["topic"]);
  if (topic) body["topic"] = topic;
  const result = await runHookStudio(await railDeps(ctx), body);
  if (result.status !== 200) {
    throw railFailure(result, "Hook generation failed.");
  }
  const hooks = Array.isArray(result.body?.hooks) ? result.body.hooks : [];
  const lines = hooks
    .filter((h: unknown): h is string => typeof h === "string")
    .map((h: string) => `• ${h}`)
    .join("\n");
  return {
    summary: "Wrote video hooks",
    priceCharged: HOOK_STUDIO_CREDITS,
    replyText: `Done — your opening hooks:\n${lines} 🦈`,
  };
};

/* ── CTA generator (fixed CTA_GENERATOR_CREDITS) ────────────────────── */

const CTA_GOALS = ["subscribe", "comment", "share", "follow", "buy", "stream"];
const CTA_PLATFORMS = ["tiktok", "instagram", "youtube", "twitter", "facebook"];

const ctaValidator: Validator = async ({ args }) => {
  const videoTopic = str(args["videoTopic"]);
  if (!videoTopic) {
    return { ok: false, askText: "What is the video about? Give me the topic in your words and I'll write the CTAs. 🦈" };
  }
  const ctaGoal = str(args["ctaGoal"]);
  if (!ctaGoal || !CTA_GOALS.includes(ctaGoal)) {
    return { ok: false, askText: `What should the call to action drive — ${CTA_GOALS.join(", ")}? 🦈` };
  }
  const platform = str(args["platform"]);
  if (platform && !CTA_PLATFORMS.includes(platform)) {
    return { ok: false, askText: `That platform isn't one of the CTA platforms — pick one of: ${CTA_PLATFORMS.join(", ")}. 🦈` };
  }
  const normalized: Record<string, unknown> = { videoTopic, ctaGoal };
  if (platform) normalized["platform"] = platform;
  const tone = str(args["tone"]);
  if (tone) normalized["tone"] = tone;
  return { ok: true, args: normalized };
};

const ctaHandler: Handler = async (ctx) => {
  const { runGenerateCta } = await import("../routes/generate/cta-generator");
  const { CTA_GENERATOR_CREDITS } = await import("../routes/generate/cta-generator");
  const body: Record<string, unknown> = {
    videoTopic: str(ctx.args["videoTopic"]) ?? "",
    ctaGoal: str(ctx.args["ctaGoal"]) ?? "",
  };
  const platform = str(ctx.args["platform"]);
  if (platform) body["platform"] = platform;
  const tone = str(ctx.args["tone"]);
  if (tone) body["tone"] = tone;
  const result = await runGenerateCta(await railDeps(ctx), body);
  if (result.status !== 200) {
    throw railFailure(result, "CTA generation failed.");
  }
  const ctas = Array.isArray(result.body?.ctas) ? result.body.ctas : [];
  const lines = ctas
    .slice(0, 5)
    .map((c: { text?: unknown }) => (typeof c?.text === "string" ? `• ${c.text}` : ""))
    .filter(Boolean)
    .join("\n");
  return {
    summary: `Wrote CTAs (${body["videoTopic"]})`,
    priceCharged: CTA_GENERATOR_CREDITS,
    replyText: `Done — your strongest calls to action:\n${lines} 🦈`,
  };
};

/* ── Shop product description (fixed SHOP_AI_CREDIT_COST) ───────────── */

const SHOP_DESC_TONES = ["luxury", "playful", "minimal", "bold"];

const shopDescValidator: Validator = async ({ args }) => {
  const productName = str(args["productName"]);
  if (!productName) {
    return { ok: false, askText: "What's the product's name? Tell me and I'll write its description. 🦈" };
  }
  const tone = str(args["tone"]);
  if (tone && !SHOP_DESC_TONES.includes(tone)) {
    return { ok: false, askText: `That tone isn't one of the description tones — pick one of: ${SHOP_DESC_TONES.join(", ")}. 🦈` };
  }
  const normalized: Record<string, unknown> = { productName };
  const details = str(args["details"]);
  if (details) normalized["details"] = details;
  const price = str(args["price"]);
  if (price) normalized["price"] = price;
  if (tone) normalized["tone"] = tone;
  return { ok: true, args: normalized };
};

const shopDescHandler: Handler = async (ctx) => {
  const { runShopProductDescription } = await import("../routes/generate/shops");
  const { SHOP_AI_CREDIT_COST } = await import("../routes/generate/shops");
  const body: Record<string, unknown> = { productName: str(ctx.args["productName"]) ?? "" };
  const details = str(ctx.args["details"]);
  if (details) body["details"] = details;
  const price = str(ctx.args["price"]);
  if (price) body["price"] = price;
  const tone = str(ctx.args["tone"]);
  if (tone) body["tone"] = tone;
  const result = await runShopProductDescription(await railDeps(ctx), body);
  if (result.status !== 200) {
    throw railFailure(result, "Product description writing failed.");
  }
  const description = typeof result.body?.description === "string" ? result.body.description : "";
  return {
    summary: `Wrote a product description (${body["productName"]})`,
    target: body["productName"] as string,
    priceCharged: SHOP_AI_CREDIT_COST,
    replyText: `Done — your product description:\n${description} 🦈`,
  };
};


/* ── The merged Lane E surface ──────────────────────────────────────── */

export const TIER3_HANDLERS: Record<string, Handler> = {
  "generate.song.short": songHandler(creditCostForLength(60_000)),
  "generate.song.standard": songHandler(creditCostForLength(180_000)),
  "generate.song.long": songHandler(creditCostForLength(300_000)),
  "generate.song.max": songMaxHandler(),
  "generate.video": videoHandler,
  "publish.track": publishTrackHandler,
  "bio.publish": bioHandler,
  "bio.generate": bioGenerateHandler,
  "sfx.generate": sfxHandler,
  "brandkit.generate": brandKitHandler,
  "headshot.generate": headshotHandler,
  "streampack.asset": streamPackHandler,
  "ugc.video": ugcVideoHandler,
  "ugc.persona": ugcPersonaHandler,
  "chat.speak": speakHandler,
  "generate.beat": beatHandler,
  "generate.coverart": coverArtHandler,
  "generate.thumbnail": thumbnailHandler,
  "write.script": scriptHandler,
  "write.titles": titlesHandler,
  "sponsors.match": sponsorMatchHandler,
  "sponsors.pitch": sponsorPitchHandler,
  "money.invoice": invoiceHandler,
  "publish.album": albumHandler,
  "presskit.generate": pressKitHandler,
  "deals.find": dealsFindHandler,
  "write.hook": hookHandler,
  "write.cta": ctaHandler,
  "shops.product-description": shopDescHandler,
};

export const TIER3_VALIDATORS: Record<string, Validator> = {
  "generate.song.short": songValidator(creditCostForLength(60_000)),
  "generate.song.standard": songValidator(creditCostForLength(180_000)),
  "generate.song.long": songValidator(creditCostForLength(300_000)),
  "generate.song.max": songMaxValidator(),
  "generate.video": videoValidator,
  "publish.track": publishTrackValidator,
  "bio.publish": bioValidator,
  "bio.generate": bioGenerateValidator,
  "sfx.generate": sfxValidator,
  "brandkit.generate": brandKitValidator,
  "headshot.generate": headshotValidator,
  "streampack.asset": streamPackValidator,
  "ugc.video": ugcVideoValidator,
  "ugc.persona": ugcPersonaValidator,
  "chat.speak": speakValidator,
  "generate.beat": beatValidator,
  "generate.coverart": coverArtValidator,
  "generate.thumbnail": thumbnailValidator,
  "write.script": scriptValidator,
  "write.titles": titlesValidator,
  "sponsors.match": sponsorMatchValidator,
  "sponsors.pitch": sponsorPitchValidator,
  "money.invoice": invoiceValidator,
  "publish.album": albumValidator,
  "presskit.generate": pressKitValidator,
  "deals.find": dealsFindValidator,
  "write.hook": hookValidator,
  "write.cta": ctaValidator,
  "shops.product-description": shopDescValidator,
};
