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
import { bioPagesTable, creatorProfilesTable, db, ugcAdsTable } from "@workspace/db";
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
};
