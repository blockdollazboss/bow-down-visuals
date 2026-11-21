/**
 * credit-costs-rail-truth.test.ts — the displayed registry must equal
 * the charge on the rail.
 *
 * The Stack-25 accuracy audit proved six CREDIT_COSTS entries
 * misrecorded what their rails charge (the pre-spend confirmation and
 * the operator both quote the registry): jewelry STL showed 200
 * against a 400 charge, auto-grade showed 200 against a 1 charge,
 * sample packs showed 100 against a 500 base charge, and the jewelry
 * estimate / music export / preview render showed prices for rails
 * that charge nothing. The price-registry correction moved every
 * DISPLAY to the rail truth — charges never moved — and these pins
 * re-derive both sides from the source files so display and charge
 * cannot drift apart silently again. (The operator-knowledge suite
 * pins the same six from the knowledge base's side.) One follow-up
 * did move a charge, by owner ruling (Oct 22, 2026): auto-grade's
 * rail default went from its pre-x100 leftover of 1 to 100 VB, and
 * its display moved in lockstep — the pin below now holds both
 * sides at 100.
 */
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { CREDIT_COSTS } from "./credit-costs";
import { DISTRIBUTION_TIERS, tierCredits } from "./distribution";

function readApi(rel: string): string {
  const url = new URL(`../../../api-server/src/${rel}`, import.meta.url);
  return readFileSync(url, "utf8");
}

/** Independent re-derivation of a server cost constant — plain literal,
    env-overridable default, and nullish-env forms — parsed from the
    named server file itself (mirrors the KB suite's derivation). */
function deriveServerConstant(rel: string, constant: string): number {
  const src = readApi(rel);
  const re = new RegExp(
    `(?:export\\s+)?const\\s+${constant}\\s*(?::\\s*number)?\\s*=\\s*(?:Number\\(process\\.env\\[["'][A-Z0-9_]+["']\\](?:\\s*\\?\\?\\s*\\d+)?\\)\\s*\\|\\|\\s*)?(\\d+)\\b`,
  );
  const m = src.match(re);
  expect(m, `${constant} in ${rel}`).toBeTruthy();
  return Number(m![1]);
}

describe("CREDIT_COSTS displayed prices equal the rails' charges (Stack-25 six)", () => {
  it("jewelry STL export: registry == JEWELRY_STL_CREDIT_COST (400)", () => {
    const rail = deriveServerConstant("routes/generate/jewelry-pricing.ts", "JEWELRY_STL_CREDIT_COST");
    expect(rail).toBe(400);
    expect(CREDIT_COSTS["/api/jewelry/export-stl"]?.cost).toBe(rail);
  });

  // Price audit #1 (2026-11-02): the Gen4.5 Standard clip registry entry
  // is the figure Scene Studio now quotes (display + spend-confirm
  // override, pinned in components/scene-studio-price-wiring.test.ts).
  // It must equal the rail's flat charge — the audit found the component
  // quoting 5 against this 400 charge.
  it("generate runway clip (Gen4.5): registry == GEN45_CREDIT_COST (400)", () => {
    const rail = deriveServerConstant("routes/generate/clip-pricing.ts", "GEN45_CREDIT_COST");
    expect(rail).toBe(400);
    expect(CREDIT_COSTS["/api/generate-runway-clip"]?.cost).toBe(rail);
  });

  it("auto grade: registry == PRO_TOOLS_AI_CREDITS (100)", () => {
    const rail = deriveServerConstant("routes/generate/pro-tools-ai.ts", "PRO_TOOLS_AI_CREDITS");
    expect(rail).toBe(100);
    expect(CREDIT_COSTS["/api/pro-tools/auto-grade"]?.cost).toBe(rail);
  });

  it("sample pack generate: registry base == SAMPLE_PACK_10_CREDITS (500), tiers 1200 / 2000 on the rail", () => {
    const base = deriveServerConstant("routes/generate/sample-pack-pricing.ts", "SAMPLE_PACK_10_CREDITS");
    expect(base).toBe(500);
    expect(deriveServerConstant("routes/generate/sample-pack-pricing.ts", "SAMPLE_PACK_25_CREDITS")).toBe(1200);
    expect(deriveServerConstant("routes/generate/sample-pack-pricing.ts", "SAMPLE_PACK_50_CREDITS")).toBe(2000);
    expect(CREDIT_COSTS["/api/sample-pack/generate"]?.cost).toBe(base);
  });

  const FREE_RAILS = [
    { endpoint: "/api/jewelry/estimate", file: "routes/generate/jewelry.ts", handler: "/jewelry/estimate" },
    { endpoint: "/api/music/export", file: "routes/music-export.ts", handler: "/music/export" },
    { endpoint: "/api/music/preview-render", file: "routes/music-export.ts", handler: "/music/preview-render" },
  ] as const;

  // Stack-28 item 1 (A2-01): the FE distribution fallback constants are a
  // LIVE display path (initial paint + any pricing-fetch failure, including
  // the pre-spend confirmation). They displayed 10/20/30 while the rail
  // charges 1,000/2,000/3,000 — a 100× understatement. The fallback now
  // equals RELEASE_TIER_CREDITS; the rail never reads the FE constants, so
  // no charge moved. Pin re-derives the rail side from the server source:
  // single falls back to DISTRIBUTION_RELEASE_CREDITS, ep/album are
  // env-overridable literals in RELEASE_TIER_CREDITS.
  it("distribution fallback tiers == RELEASE_TIER_CREDITS (1000/2000/3000)", () => {
    const single = deriveServerConstant("routes/generate/distribution.ts", "DISTRIBUTION_RELEASE_CREDITS");
    expect(single).toBe(1000);
    const src = readApi("routes/generate/distribution.ts");
    const ep = src.match(/ep:\s*Number\(process\.env\[["'][A-Z0-9_]+["']\]\)\s*\|\|\s*(\d+)/);
    const album = src.match(/album:\s*Number\(process\.env\[["'][A-Z0-9_]+["']\]\)\s*\|\|\s*(\d+)/);
    expect(ep, "RELEASE_TIER_CREDITS.ep").toBeTruthy();
    expect(album, "RELEASE_TIER_CREDITS.album").toBeTruthy();
    const rail = { single, ep: Number(ep![1]), album: Number(album![1]) };
    expect(rail).toEqual({ single: 1000, ep: 2000, album: 3000 });
    for (const tier of DISTRIBUTION_TIERS) {
      expect(tier.credits).toBe(rail[tier.type]);
      expect(tierCredits(tier.type)).toBe(rail[tier.type]);
    }
    expect(tierCredits("unknown-type")).toBe(rail.single);
  });

  // Stack-28 item 3 (A2-04): the pre-x100 stale family. Eight actions
  // displayed 1–2 VB and had NO registry entry; displays now read the
  // rail truth and the registry records each charge, pinned here by
  // re-deriving every rail constant from its server source file.
  const STALE_FAMILY = [
    { endpoint: "/api/meme-machine/captions", file: "routes/generate/meme-machine.ts", constant: "CAPTIONS_CREDITS", cost: 100 },
    { endpoint: "/api/style-stealer/analyze", file: "routes/generate/style-stealer.ts", constant: "ANALYZE_CREDITS", cost: 200 },
    { endpoint: "/api/three-second-lab/openings", file: "routes/generate/three-second-lab.ts", constant: "OPENINGS_CREDITS", cost: 200 },
    { endpoint: "/api/stream-copilot/prep", file: "routes/generate/stream-copilot.ts", constant: "PREP_CREDITS", cost: 100 },
    { endpoint: "/api/stream-copilot/clip-plan", file: "routes/generate/stream-copilot.ts", constant: "CLIP_PLAN_CREDITS", cost: 100 },
    { endpoint: "/api/trend-jacker/draft", file: "routes/generate/trend-jacker.ts", constant: "DRAFT_CREDITS", cost: 200 },
    { endpoint: "/api/lyric-stories/generate", file: "routes/generate/lyric-stories.ts", constant: "CREDITS_PER_CARD", cost: 200 },
    { endpoint: "/api/community/moderate", file: "routes/generate/community.ts", constant: "COMMUNITY_MODERATE_CREDITS", cost: 100 },
    { endpoint: "/api/community/sentiment", file: "routes/generate/community.ts", constant: "COMMUNITY_SENTIMENT_CREDITS", cost: 100 },
    { endpoint: "/api/community/superfans", file: "routes/generate/community.ts", constant: "COMMUNITY_SUPERFAN_CREDITS", cost: 100 },
    { endpoint: "/api/comment-replies", file: "routes/generate/community.ts", constant: "COMMUNITY_REPLY_CREDITS", cost: 100 },
  ] as const;

  for (const spec of STALE_FAMILY) {
    it(`${spec.endpoint}: registry == ${spec.constant} (${spec.cost})`, () => {
      const rail = deriveServerConstant(spec.file, spec.constant);
      expect(rail).toBe(spec.cost);
      expect(CREDIT_COSTS[spec.endpoint]?.cost).toBe(rail);
    });
  }

  // Stack-28 item 5 (A2-08): the single-shot thumbnail registry said 100,
  // but the rail charges TEXT_CREDIT_COST (100) + IMAGE_CREDIT_COST (200)
  // = 300 on delivery and its 402 pre-check requires 300 up front.
  // Registry now displays the delivered 300, pinned against both parts.
  it("single-shot thumbnail: registry == TEXT_CREDIT_COST + IMAGE_CREDIT_COST (300)", () => {
    const text = deriveServerConstant("routes/generate/thumbnail.ts", "TEXT_CREDIT_COST");
    const image = deriveServerConstant("routes/generate/thumbnail.ts", "IMAGE_CREDIT_COST");
    expect(text).toBe(100);
    expect(image).toBe(200);
    expect(CREDIT_COSTS["/api/generate-thumbnail"]?.cost).toBe(text + image);
  });

  // Stack-28 item 9 (A2-06) recorded the old three-way disagreement;
  // Stack1400 price-fix (audit #4) resolves it. DECIDED (owner ruling,
  // Oct 27): /api/chat carries NO separate charge — the rail default
  // is now CHAT_CREDIT_COST ?? "0" and the registry records 0. An
  // explicit env setting > 0 still wins on the rail (the function-side
  // override is pinned in the api-server chat-credit-cost suite).
  it("/api/chat: registry == getChatCreditCost() default (0, decided free)", () => {
    const src = readApi("lib/ai-chat-assistant.ts");
    const m = src.match(/CHAT_CREDIT_COST"\]\s*\?\?\s*"(\d+)"/);
    expect(m, "CHAT_CREDIT_COST default").toBeTruthy();
    const railDefault = Number(m![1]);
    expect(railDefault).toBe(0);
    expect(CREDIT_COSTS["/api/chat"]?.cost).toBe(railDefault);
    expect(CREDIT_COSTS["/api/chat"]?.cost).toBe(0);
  });

  // Q182 / ruling A-05: AI Upscale is officially 1,500 VB — the registry
  // display, the upscale page's own constant, and the rail charge must
  // all agree at 1,500, and the registry entry must NOT sit under the
  // "PLACEHOLDER prices" group comment (the placeholder state A-05
  // killed). The classic ffmpeg upscale stays 300 on both sides.
  it("generative AI upscale: registry == page == GENERATIVE_UPSCALE_CREDIT_COST (1500, official)", () => {
    const rail = deriveServerConstant("routes/generate/upscale-generative.ts", "GENERATIVE_UPSCALE_CREDIT_COST");
    expect(rail).toBe(1500);
    expect(CREDIT_COSTS["/api/ai-upscale"]?.cost).toBe(rail);
    expect(CREDIT_COSTS["/api/upscale"]?.cost).toBe(300);

    const page = readFileSync(new URL("../pages/upscale.tsx", import.meta.url), "utf8");
    expect(page).toMatch(/const GENERATIVE_UPSCALE_CREDIT_COST = (?:1500|getCreditCost\("\/api\/ai-upscale"\)\?\.cost \?\? 1500);/);

    const registrySrc = readFileSync(new URL("./credit-costs.ts", import.meta.url), "utf8");
    const idx = registrySrc.indexOf('"/api/ai-upscale"');
    expect(idx).toBeGreaterThanOrEqual(0);
    const before = registrySrc.slice(Math.max(0, idx - 320), idx);
    expect(before).toContain("owner ruling A-05");
    expect(before).not.toContain("PLACEHOLDER prices");
  });

  for (const spec of FREE_RAILS) {
    it(`${spec.endpoint}: handler charges nothing and the registry displays 0`, () => {
      const src = readApi(spec.file);
      const start = src.indexOf(`router.post("${spec.handler}"`);
      expect(start, `${spec.handler} in ${spec.file}`).toBeGreaterThanOrEqual(0);
      const rest = src.slice(start);
      // The handler slice ends at the START of the next router registration.
      // CA lanes extracted charge helpers as top-level `async function`s
      // declared BETWEEN route registrations (e.g. jewelry.ts's
      // runJewelryConsult sits between /jewelry/estimate and
      // /jewelry/consult), so a top-level function declaration also ends
      // this handler's text. The handler body itself never declares one.
      const next = rest.slice(1).search(/\n\s*(?:router\.(get|post|put|patch|delete)\(|async function\s|function\s)/);
      const slice = next < 0 ? rest : rest.slice(0, next + 1);
      expect(slice).not.toMatch(/chargeCredits\s*\(|deductCredits\s*\(/);
      expect(CREDIT_COSTS[spec.endpoint]?.cost).toBe(0);
    });
  }
});

describe("CREDIT_COSTS parity-wave rows equal the rails' charges (Stack1400)", () => {
  // The World parity waves built in-World desks for these four families
  // before the registry had rows for their rails, so the desks charged
  // through explicit per-desk overrides. The rows now exist; these pins
  // re-derive every figure from the server source so registry, desks,
  // and rails cannot drift apart silently.
  const PARITY_ROWS = [
    { endpoint: "/api/label-pitch/kit", file: "routes/generate/label-pitch.ts", constant: "LABEL_PITCH_CREDIT_COST", cost: 300 },
    { endpoint: "/api/email-list/newsletter", file: "routes/generate/email-list-helpers.ts", constant: "EMAIL_NEWSLETTER_CREDIT_COST", cost: 100 },
    { endpoint: "/api/academy/learning-path", file: "routes/generate/academy.ts", constant: "ACADEMY_CREDIT_COST", cost: 100 },
    { endpoint: "/api/academy/lesson", file: "routes/generate/academy.ts", constant: "ACADEMY_CREDIT_COST", cost: 100 },
    { endpoint: "/api/academy/ask", file: "routes/generate/academy.ts", constant: "ACADEMY_CREDIT_COST", cost: 100 },
    { endpoint: "/api/movies/concept", file: "routes/generate/movies.ts", constant: "CONCEPT_CREDITS", cost: 400 },
    { endpoint: "/api/movies/clip-detect", file: "routes/generate/movies.ts", constant: "CLIP_DETECT_CREDITS", cost: 300 },
  ] as const;

  for (const spec of PARITY_ROWS) {
    it(`${spec.endpoint}: registry == ${spec.constant} (${spec.cost})`, () => {
      const rail = deriveServerConstant(spec.file, spec.constant);
      expect(rail).toBe(spec.cost);
      expect(CREDIT_COSTS[spec.endpoint]?.cost).toBe(rail);
    });
  }
});

describe("CREDIT_COSTS price-coherence backfill rows equal the rails' charges (2026-11-03 census)", () => {
  // The 2026-11-03 four-way census found these rails charging with no
  // registry row at all — pages and World desks quoted the server
  // constants directly, so the operator KB could not quote the prices.
  // Rows were added to the registry mirroring the constants; these pins
  // re-derive every figure from the server source so the three cannot
  // drift apart silently. No rail amount changed anywhere in this lane.
  const BACKFILL_ROWS = [
    { endpoint: "/api/songs/:id/remix", file: "routes/songs.ts", constant: "REMIX_CREDIT_COST", cost: 300 },
    { endpoint: "/api/llc-guide/ask", file: "routes/generate/llc-guide.ts", constant: "LLC_GUIDE_CREDIT_COST", cost: 100 },
    { endpoint: "/api/llc-guide/plan", file: "routes/generate/llc-guide.ts", constant: "LLC_GUIDE_CREDIT_COST", cost: 100 },
    { endpoint: "/api/detect/media", file: "routes/generate/media-detector.ts", constant: "DETECTION_CREDITS", cost: 200 },
    { endpoint: "/api/remove-video-background", file: "routes/generate/video-background-removal.ts", constant: "VIDEO_BG_REMOVAL_COST", cost: 500 },
    { endpoint: "/api/brand-calculator/calculate", file: "routes/generate/brand-calculator.ts", constant: "BRAND_CALC_CREDIT_COST", cost: 200 },
    { endpoint: "/api/interview-prep/session", file: "routes/generate/interview-prep.ts", constant: "INTERVIEW_PREP_CREDIT_COST", cost: 200 },
    { endpoint: "/api/interview-prep/feedback", file: "routes/generate/interview-prep.ts", constant: "INTERVIEW_FEEDBACK_CREDIT_COST", cost: 100 },
    { endpoint: "/api/ai-interview/questions", file: "routes/generate/ai-interview.ts", constant: "QUESTIONS_CREDITS", cost: 100 },
    { endpoint: "/api/ai-interview/package", file: "routes/generate/ai-interview.ts", constant: "PACKAGE_CREDITS", cost: 200 },
    { endpoint: "/api/promo-generator", file: "routes/generate/promo-generator.ts", constant: "PROMO_GENERATOR_CREDITS", cost: 100 },
    { endpoint: "/api/brand-kit", file: "routes/generate/brand-kit.ts", constant: "BRAND_KIT_COST", cost: 200 },
    { endpoint: "/api/contracts/analyze", file: "routes/generate/contract-analyzer.ts", constant: "CONTRACT_ANALYSIS_CREDITS", cost: 300 },
    { endpoint: "/api/cover-in-motion/animate", file: "routes/generate/cover-in-motion.ts", constant: "MOTION_CREDIT_COST", cost: 400 },
    { endpoint: "/api/finish-my-song/complete", file: "routes/generate/finish-my-song.ts", constant: "FINISH_CREDIT_COST", cost: 400 },
    { endpoint: "/api/rate-my-mix/analyze", file: "routes/generate/rate-my-mix.ts", constant: "MIX_CREDIT_COST", cost: 100 },
    { endpoint: "/api/scheduler/posts", file: "routes/scheduler.ts", constant: "SCHEDULER_POST_CREDITS", cost: 100 },
    { endpoint: "/api/scheduler/best-time", file: "routes/scheduler.ts", constant: "SCHEDULER_BEST_TIME_CREDITS", cost: 100 },
    { endpoint: "/api/ugc-ads/persona", file: "routes/ugc-ads.ts", constant: "UGC_PERSONA_CREDIT_COST", cost: 100 },
    { endpoint: "/api/memberships/ai-perks", file: "routes/generate/memberships.ts", constant: "MEMBERSHIPS_AI_CREDITS", cost: 100 },
    { endpoint: "/api/royalties/insights", file: "routes/generate/royalties.ts", constant: "ROYALTY_INSIGHTS_CREDITS", cost: 100 },
    { endpoint: "/api/beats/:id/ai-tags", file: "routes/generate/beats-pricing.ts", constant: "BEAT_AI_TAGS_CREDIT_COST", cost: 100 },
    { endpoint: "/api/contests/:id/announce", file: "routes/generate/contests.ts", constant: "CONTEST_ANNOUNCE_CREDIT_COST", cost: 100 },
    { endpoint: "/api/distribution/metadata", file: "routes/generate/distribution.ts", constant: "AI_CREDIT_COST", cost: 100 },
    { endpoint: "/api/distribution/strategy", file: "routes/generate/distribution.ts", constant: "AI_CREDIT_COST", cost: 100 },
    { endpoint: "/api/distribution/releases/:id/submit", file: "routes/generate/distribution.ts", constant: "DISTRIBUTION_RELEASE_CREDITS", cost: 1000 },
  ] as const;

  for (const spec of BACKFILL_ROWS) {
    it(`${spec.endpoint}: registry == ${spec.constant} (${spec.cost})`, () => {
      const rail = deriveServerConstant(spec.file, spec.constant);
      expect(rail).toBe(spec.cost);
      expect(CREDIT_COSTS[spec.endpoint]?.cost).toBe(rail);
    });
  }

  it("/api/ugc-ads/:id/generate: registry == GEN45_CREDIT_COST (400) via the UGC_VIDEO_CREDIT_COST alias", () => {
    // routes/ugc-ads.ts sets UGC_VIDEO_CREDIT_COST = GEN45_CREDIT_COST;
    // the numeric source of truth is clip-pricing.ts.
    const rail = deriveServerConstant("routes/generate/clip-pricing.ts", "GEN45_CREDIT_COST");
    expect(rail).toBe(400);
    expect(CREDIT_COSTS["/api/ugc-ads/:id/generate"]?.cost).toBe(rail);
  });
});

describe("CREDIT_COSTS stack50 money-rails rows equal the rails' charges", () => {
  // Stack-50 census (Area A, items 2 + 5): Podcast Multiply charged
  // 300 with NO registry row — so its spend confirmation never fired —
  // and seven more rails charged with no row at all, invisible to the
  // operator. The rows now exist at exactly the charged amounts; these
  // pins re-derive every figure from the server source so registry
  // and rail cannot drift apart silently. No charge moved.
  const MONEY_RAILS = [
    { endpoint: "/api/podcast/multiply", file: "routes/generate/podcast-multiplier.ts", constant: "PODCAST_MULTIPLIER_CREDITS", cost: 300 },
    { endpoint: "/api/comment-to-video/scripts", file: "routes/generate/comment-to-video.ts", constant: "SCRIPTS_CREDITS", cost: 200 },
    { endpoint: "/api/dream-collab/concept", file: "routes/generate/dream-collab.ts", constant: "CONCEPT_CREDITS", cost: 200 },
    { endpoint: "/api/link-to-hit/analyze", file: "routes/generate/link-to-hit.ts", constant: "ANALYZE_CREDITS", cost: 300 },
    { endpoint: "/api/podcast-intro", file: "routes/generate/podcast-intro.ts", constant: "PODCAST_INTRO_COST", cost: 300 },
    { endpoint: "/api/show-notes", file: "routes/generate/show-notes.ts", constant: "SHOW_NOTES_COST", cost: 100 },
    { endpoint: "/api/fan-decoder/decode", file: "routes/generate/fan-decoder.ts", constant: "DECODE_CREDITS", cost: 100 },
    { endpoint: "/api/ai-copilot/analyze", file: "routes/generate/ai-copilot.ts", constant: "COPILOT_COST", cost: 50 },
  ] as const;

  for (const spec of MONEY_RAILS) {
    it(`${spec.endpoint}: registry == ${spec.constant} (${spec.cost})`, () => {
      const rail = deriveServerConstant(spec.file, spec.constant);
      expect(rail).toBe(spec.cost);
      expect(CREDIT_COSTS[spec.endpoint]?.cost).toBe(rail);
    });
  }

  // Stack-50 census (Area A, items 3 + 4): the watermark-removal and
  // background-removal rows carried PLACEHOLDER / unapproved flags in
  // the registry while both rails were live and charging 200. The
  // flags are resolved to the standing charged prices — the amounts
  // never changed — and these pins hold display == charge and keep
  // the flags from coming back.
  const RESOLVED_PLACEHOLDERS = [
    { endpoint: "/api/watermark-removal", file: "routes/generate/watermark-removal.ts", constant: "WATERMARK_REMOVAL_CREDIT_COST", cost: 200 },
    { endpoint: "/api/remove-background", file: "routes/generate/background-removal.ts", constant: "BG_REMOVAL_COST", cost: 200 },
  ] as const;

  for (const spec of RESOLVED_PLACEHOLDERS) {
    it(`${spec.endpoint}: registry == ${spec.constant} (${spec.cost}) and no PLACEHOLDER flag stands over the row`, () => {
      const rail = deriveServerConstant(spec.file, spec.constant);
      expect(rail).toBe(spec.cost);
      expect(CREDIT_COSTS[spec.endpoint]?.cost).toBe(rail);

      const registrySrc = readFileSync(new URL("./credit-costs.ts", import.meta.url), "utf8");
      const idx = registrySrc.indexOf(`"${spec.endpoint}"`);
      expect(idx).toBeGreaterThanOrEqual(0);
      const before = registrySrc.slice(Math.max(0, idx - 400), idx);
      expect(before).toContain("Price RESOLVED (stack50 money-rails)");
      expect(before).not.toContain("PLACEHOLDER");
    });
  }
});

describe("CREDIT_COSTS stack50-wave2 money-rails rows equal the rails' charges", () => {
  // Stack-50 Wave 2 census (Area 1, candidate 1): the Repurpose pack
  // charged 500/100/100 with NO registry row and its page section
  // called plain fetch — so no spend confirmation ever fired. The
  // rows now exist at exactly the charged amounts and the pack
  // section routes through confirmedFetch; these pins re-derive
  // every figure from the server source so registry and rail cannot
  // drift apart silently. No charge moved.
  const REPURPOSE_RAILS = [
    { endpoint: "/api/repurpose/analyze", file: "routes/generate/repurpose.ts", constant: "REPURPOSE_PACK_CREDITS", cost: 500 },
    { endpoint: "/api/repurpose/reroll", file: "routes/generate/repurpose.ts", constant: "REPURPOSE_REROLL_CREDITS", cost: 100 },
    { endpoint: "/api/repurpose/reroll-thumbnail", file: "routes/generate/repurpose.ts", constant: "REPURPOSE_REROLL_CREDITS", cost: 100 },
  ] as const;

  for (const spec of REPURPOSE_RAILS) {
    it(`${spec.endpoint}: registry == ${spec.constant} (${spec.cost})`, () => {
      const rail = deriveServerConstant(spec.file, spec.constant);
      expect(rail).toBe(spec.cost);
      expect(CREDIT_COSTS[spec.endpoint]?.cost).toBe(rail);
    });
  }

  // Stack-50 Wave 2 census (Area 1, candidate 2): Pre-Production
  // charged 100/100/200 with NO registry row and its section called
  // plain fetch through a local helper — so no spend confirmation
  // ever fired. The rows now exist at exactly the charged amounts
  // and the section routes through confirmedFetch; these pins hold
  // registry == rail. No charge moved.
  //
  // UPDATED DECISION (Stack-50 Wave 4, A4-17): this block originally
  // recorded the server-side /pre-production/pack endpoint as
  // "deliberately NOT registered" because it has no FE caller. That
  // Wave-2 rationale was superseded by Wave 3's A-23, which
  // registered 44 no-caller rails for completeness on the principle
  // that the registry is the single source of truth for what a rail
  // charges — a rail with no screen caller still charges any
  // caller, so its price belongs in the registry. The pack rail is
  // therefore now REGISTERED at its already-charged 300 VB, pinned
  // in the stack50-wave4 describe below alongside the other two
  // A4-17 rails (community/reply-draft, discord/ai-announcement).
  // This is a decision change recorded openly, not a silent
  // contradiction of the Wave-2 record; no charge moved.
  const PRE_PRODUCTION_RAILS = [
    { endpoint: "/api/pre-production/bible", file: "routes/generate/pre-production.ts", constant: "TEXT_CREDIT_COST", cost: 100 },
    { endpoint: "/api/pre-production/storyboard", file: "routes/generate/pre-production.ts", constant: "TEXT_CREDIT_COST", cost: 100 },
    { endpoint: "/api/pre-production/image", file: "routes/generate/pre-production.ts", constant: "IMAGE_CREDIT_COST", cost: 200 },
  ] as const;

  for (const spec of PRE_PRODUCTION_RAILS) {
    it(`${spec.endpoint}: registry == ${spec.constant} (${spec.cost})`, () => {
      const rail = deriveServerConstant(spec.file, spec.constant);
      expect(rail).toBe(spec.cost);
      expect(CREDIT_COSTS[spec.endpoint]?.cost).toBe(rail);
    });
  }

  // Stack-50 Wave 2 census (Area 1, candidate 9): the music-audio
  // extend rail charges creditCostForLength(extendMs); the FE caller
  // extends by the default 30s, which prices at the first
  // SONG_PRICE_TIERS rung. Confirmation already fired via the caller's
  // overrideCost — the gap was quotability: no registry row existed.
  // The row now records the rung; this pin re-derives the rung from
  // the server source so registry and rail cannot drift. No charge
  // moved.
  it("/api/generate-music-audio/extend: registry == first SONG_PRICE_TIERS rung (400, the 30s default extend)", () => {
    const src = readApi("routes/generate/music-audio.ts");
    const tiers = src.match(
      /SONG_PRICE_TIERS\s*=\s*\[\s*\{\s*maxLengthMs:\s*60_000,\s*cost:\s*(\d+)\s*\}/,
    );
    expect(tiers, "first SONG_PRICE_TIERS rung in music-audio.ts").toBeTruthy();
    const rail = Number(tiers![1]);
    expect(rail).toBe(400);
    expect(CREDIT_COSTS["/api/generate-music-audio/extend"]?.cost).toBe(rail);
    expect(CREDIT_COSTS["/api/generate-music-audio/extend"]?.feature).toBe("Extend Audio");
  });
});

describe("CREDIT_COSTS spoken-reply row equals the chat-speak rail (QC-200 #14)", () => {
  // The chat drawer's speak button never reads its price from this
  // registry — it reads GET /api/chat/speak/status live — but the
  // operator's knowledge base quotes CREDIT_COSTS, and until this row
  // existed the KB had no spoken-reply price to quote at all (the
  // operator denied the feature exists, Sitting C Q159). The row
  // mirrors the rail's CHAT_SPEAK_CREDITS default; this pin keeps
  // registry and rail from drifting apart.
  it("/api/chat/speak: registry == CHAT_SPEAK_CREDITS (100)", () => {
    const rail = deriveServerConstant("routes/chat-speak-pricing.ts", "CHAT_SPEAK_CREDITS");
    expect(rail).toBe(100);
    expect(CREDIT_COSTS["/api/chat/speak"]?.cost).toBe(rail);
    expect(CREDIT_COSTS["/api/chat/speak"]?.feature).toBe("Spoken Reply");
  });
});

describe("CREDIT_COSTS stack50-wave3 money-rails rows equal the rails' charges", () => {
  // Stack-50 Wave 3 census (Area A, A-18): the Lyric Video render
  // rail charged 500 with NO registry row and the page called plain
  // fetch — so no spend confirmation ever fired. The row now exists
  // at exactly the charged amount and the page routes through
  // confirmedFetch; this pin re-derives the figure from the server
  // source so registry and rail cannot drift apart silently. No
  // charge moved.
  it("/api/lyric-video/render: registry == LYRIC_RENDER_CREDIT_COST (500)", () => {
    const rail = deriveServerConstant("routes/generate/lyric-video.ts", "LYRIC_RENDER_CREDIT_COST");
    expect(rail).toBe(500);
    expect(CREDIT_COSTS["/api/lyric-video/render"]?.cost).toBe(rail);
  });

  // Stack-50 Wave 3 census (Area A, A-19): the Artist Vault's
  // from-song (200), reference-video (1,500) and loop (200) rails
  // charged with NO registry rows and every paid call on the page
  // was plain fetch. The rows now exist at exactly the charged
  // amounts and the page's paid calls route through confirmedFetch
  // (registry price as overrideCost — the :id-route pattern); these
  // pins re-derive every figure from the server source. The
  // reference-video charge is REF_VIDEO_DURATION_SEC ×
  // SEEDANCE_720P_CREDITS_PER_SEC_DEFAULT on the rail, so the pin
  // re-derives both factors. No charge moved.
  const VAULT_RAILS = [
    { endpoint: "/api/artist-vaults/:id/voice/from-song", file: "routes/artist-voices.ts", constant: "FROM_SONG_CREDIT_COST", cost: 200 },
    { endpoint: "/api/artist-vaults/:id/reference-video/loop", file: "routes/artist-vaults.ts", constant: "LOOP_VIDEO_CREDITS", cost: 200 },
  ] as const;

  for (const spec of VAULT_RAILS) {
    it(`${spec.endpoint}: registry == ${spec.constant} (${spec.cost})`, () => {
      const rail = deriveServerConstant(spec.file, spec.constant);
      expect(rail).toBe(spec.cost);
      expect(CREDIT_COSTS[spec.endpoint]?.cost).toBe(rail);
    });
  }

  it("/api/artist-vaults/:id/reference-video: registry == REF_VIDEO_DURATION_SEC × SEEDANCE_720P_CREDITS_PER_SEC_DEFAULT (1500)", () => {
    const seconds = deriveServerConstant("routes/artist-vaults.ts", "REF_VIDEO_DURATION_SEC");
    const perSec = deriveServerConstant("routes/generate/clip-pricing.ts", "SEEDANCE_720P_CREDITS_PER_SEC_DEFAULT");
    expect(seconds).toBe(5);
    expect(perSec).toBe(300);
    expect(CREDIT_COSTS["/api/artist-vaults/:id/reference-video"]?.cost).toBe(seconds * perSec);
  });

  // Stack-50 Wave 3 census (Area A, A-20): the Priority DM send rail
  // charged the ruled 100 VB with NO registry row and the composer
  // sent through the plain injected api.post. The row now exists at
  // exactly the charged amount and the composer routes through
  // confirmedFetch; this pin re-derives the figure from the server
  // source. No charge moved.
  it("/api/priority-dms/send: registry == PRIORITY_DM_PRICE_VB (100)", () => {
    const rail = deriveServerConstant("lib/priority-dms.ts", "PRIORITY_DM_PRICE_VB");
    expect(rail).toBe(100);
    expect(CREDIT_COSTS["/api/priority-dms/send"]?.cost).toBe(rail);
  });

  // Stack-50 Wave 3 census (Area A, A-21): the Theme Pack purchase
  // rail charged 1,000 VB with NO registry row and the desk bought
  // with plain fetch. The row now exists at exactly the charged
  // amount and buyPack routes through confirmedFetch; this pin
  // re-derives the figure from the server source. No charge moved.
  it("/api/theme-packs/purchase: registry == THEME_PACK_PRICE_VB (1000)", () => {
    const rail = deriveServerConstant("routes/theme-packs.ts", "THEME_PACK_PRICE_VB");
    expect(rail).toBe(1000);
    expect(CREDIT_COSTS["/api/theme-packs/purchase"]?.cost).toBe(rail);
  });

  // Stack-50 Wave 3 census (Area A, A-22): the Smart Clips render
  // rail charged 200 VB per approved clip with NO registry row —
  // the World desk confirmed via overrideCost, but the operator
  // could not quote the price. The row now records the per-clip
  // charge; this pin re-derives the figure from the server source.
  // No charge moved.
  it("/api/smart-clips: registry == SMART_CLIPS_PER_CLIP (200, per clip)", () => {
    const rail = deriveServerConstant("routes/generate/video-to-shorts.ts", "SMART_CLIPS_PER_CLIP");
    expect(rail).toBe(200);
    expect(CREDIT_COSTS["/api/smart-clips"]?.cost).toBe(rail);
  });
});

describe("CREDIT_COSTS stack50-wave3 backfill rows equal the rails' charges (A-23)", () => {
  // Stack-50 Wave 3 census (Area A, A-23): 44 standalone rails
  // charged with NO registry row and no FE screen caller. The rows
  // now exist at exactly the charged amounts — registry-completeness
  // only, no charge and no behavior changed — and these pins
  // re-derive every figure from the server source so registry and
  // rail cannot drift apart silently. Each spec was verified
  // handler-by-handler (route literal + cost constant + charge
  // call) against the census table before the row was written.
  const BACKFILL_RAILS = [
    { endpoint: "/api/add-watermark", file: "routes/generate/watermark.ts", constant: "WATERMARK_COST", cost: 100 },
    { endpoint: "/api/animate-logo", file: "routes/generate/logo-animator.ts", constant: "LOGO_ANIMATOR_COST", cost: 200 },
    { endpoint: "/api/animated-text", file: "routes/generate/text-animator.ts", constant: "TEXT_ANIMATOR_COST", cost: 200 },
    { endpoint: "/api/apply-transition", file: "routes/generate/transitions.ts", constant: "TRANSITION_COST", cost: 200 },
    { endpoint: "/api/beat-sync", file: "routes/generate/beat-sync.ts", constant: "BEAT_SYNC_COST", cost: 350 },
    { endpoint: "/api/bg-music", file: "routes/generate/bg-music.ts", constant: "BG_MUSIC_COST", cost: 400 },
    { endpoint: "/api/broll-suggest", file: "routes/generate/broll-suggester.ts", constant: "BROLL_COST", cost: 75 },
    { endpoint: "/api/chapter-art", file: "routes/generate/chapter-art.ts", constant: "CHAPTER_ART_COST", cost: 150 },
    { endpoint: "/api/chapters", file: "routes/generate/chapters.ts", constant: "CHAPTERS_COST", cost: 150 },
    { endpoint: "/api/collage", file: "routes/generate/collage.ts", constant: "COLLAGE_COST", cost: 300 },
    { endpoint: "/api/convert-aspect", file: "routes/generate/aspect-convert.ts", constant: "CONVERT_COST", cost: 150 },
    { endpoint: "/api/dub-video", file: "routes/generate/video-dub.ts", constant: "DUB_COST", cost: 500 },
    { endpoint: "/api/duck-audio", file: "routes/generate/audio-ducking.ts", constant: "DUCK_COST", cost: 150 },
    { endpoint: "/api/end-screen", file: "routes/generate/end-screen.ts", constant: "END_SCREEN_COST", cost: 250 },
    { endpoint: "/api/extract-thumbnails", file: "routes/generate/thumb-extract.ts", constant: "THUMB_EXTRACT_COST", cost: 100 },
    { endpoint: "/api/find-quotes", file: "routes/generate/quote-finder.ts", constant: "QUOTE_FINDER_COST", cost: 150 },
    { endpoint: "/api/generate-bio", file: "routes/generate/bio-pricing.ts", constant: "BIO_COST", cost: 100 },
    { endpoint: "/api/generate-lyrics", file: "routes/generate/lyrics-generator.ts", constant: "LYRICS_COST", cost: 100 },
    { endpoint: "/api/hashtags", file: "routes/generate/hashtags.ts", constant: "HASHTAG_COST", cost: 50 },
    { endpoint: "/api/media-import", file: "routes/generate/media-importer.ts", constant: "MEDIA_IMPORT_CREDIT_COST", cost: 200 },
    { endpoint: "/api/merge-videos", file: "routes/generate/video-merger.ts", constant: "MERGE_COST", cost: 250 },
    { endpoint: "/api/normalize-volume", file: "routes/generate/volume-norm.ts", constant: "NORM_COST", cost: 100 },
    { endpoint: "/api/predict-ctr", file: "routes/generate/ctr-predictor.ts", constant: "CTR_PREDICTOR_COST", cost: 100 },
    { endpoint: "/api/reaction-video", file: "routes/generate/reaction-video.ts", constant: "REACTION_VIDEO_COST", cost: 250 },
    { endpoint: "/api/remove-silence", file: "routes/generate/silence-removal.ts", constant: "SILENCE_COST", cost: 200 },
    { endpoint: "/api/replace-video-bg", file: "routes/generate/bg-replacer.ts", constant: "BG_REPLACER_COST", cost: 400 },
    { endpoint: "/api/reverse-video", file: "routes/generate/reverse-video.ts", constant: "REVERSE_COST", cost: 150 },
    { endpoint: "/api/script-to-video", file: "routes/generate/script-to-video.ts", constant: "SCRIPT_VIDEO_COST", cost: 2000 },
    { endpoint: "/api/slideshow", file: "routes/generate/slideshow.ts", constant: "SLIDESHOW_COST", cost: 250 },
    { endpoint: "/api/storyboard", file: "routes/generate/storyboard.ts", constant: "STORYBOARD_COST", cost: 350 },
    { endpoint: "/api/testimonial-video", file: "routes/generate/testimonial.ts", constant: "TESTIMONIAL_COST", cost: 300 },
    { endpoint: "/api/thumb-background", file: "routes/generate/thumb-bg.ts", constant: "THUMB_BG_COST", cost: 200 },
    { endpoint: "/api/thumbnail-text", file: "routes/generate/thumbnail-text.ts", constant: "TEXT_COST", cost: 50 },
    { endpoint: "/api/video-style", file: "routes/generate/video-styles.ts", constant: "STYLE_FX_COST", cost: 300 },
    { endpoint: "/api/video-titles", file: "routes/generate/video-titles.ts", constant: "TITLES_COST", cost: 50 },
    { endpoint: "/api/video-to-gif", file: "routes/generate/gif-converter.ts", constant: "GIF_COST", cost: 150 },
    { endpoint: "/api/virtual-bg", file: "routes/generate/virtual-bg.ts", constant: "VIRTUAL_BG_COST", cost: 400 },
    { endpoint: "/api/voice-effect", file: "routes/generate/voice-effects.ts", constant: "VOICE_FX_COST", cost: 100 },
    { endpoint: "/api/voiceover-pro", file: "routes/generate/voiceover-pro.ts", constant: "VOICEOVER_PRO_COST", cost: 150 },
    { endpoint: "/api/analyze-post", file: "routes/generate/social-analytics.ts", constant: "ANALYZE_COST", cost: 100 },
    { endpoint: "/api/test-descriptions", file: "routes/generate/desc-ab-test.ts", constant: "DESC_AB_TEST_COST", cost: 75 },
    { endpoint: "/api/trim-video", file: "routes/generate/video-trim.ts", constant: "TRIM_COST", cost: 100 },
    { endpoint: "/api/speak-as", file: "routes/generate/voice-clone.ts", constant: "SPEAK_COST", cost: 150 },
    { endpoint: "/api/showcase-items/:itemId/auto-chapters/generate", file: "routes/player-upgrades.ts", constant: "AUTO_CHAPTERS_COST", cost: 150 },
  ] as const;

  for (const spec of BACKFILL_RAILS) {
    it(`${spec.endpoint}: registry == ${spec.constant} (${spec.cost})`, () => {
      const rail = deriveServerConstant(spec.file, spec.constant);
      expect(rail).toBe(spec.cost);
      expect(CREDIT_COSTS[spec.endpoint]?.cost).toBe(rail);
    });
  }
});

describe("CREDIT_COSTS stack50-wave4 rows equal the rails' charges", () => {
  // Stack-50 Wave 4 census (Area A, A4-16): the Branding Shop AI
  // design rail charged 200 VB (BRANDING_SHOP_DESIGN_COST default,
  // refund + idempotency on the rail) with NO registry row, and
  // BrandingShop called it through a plain local fetch helper — so
  // no spend confirmation ever fired. The row now exists at exactly
  // the charged amount and designBrandKit routes through
  // confirmedFetch; this pin re-derives the figure from the server
  // source so registry and rail cannot drift apart silently.
  // Registration is completeness only — no charge moved.
  it("/api/branding-shop/design: registry == DESIGN_CREDIT_COST (200)", () => {
    const rail = deriveServerConstant("routes/generate/branding-shop.ts", "DESIGN_CREDIT_COST");
    expect(rail).toBe(200);
    expect(CREDIT_COSTS["/api/branding-shop/design"]?.cost).toBe(rail);
  });

  it("BrandingShop designBrandKit rides confirmedFetch with the cancel return", () => {
    const shop = readFileSync(new URL("../components/branding/BrandingShop.tsx", import.meta.url), "utf8");
    const callAt = shop.indexOf('confirmedFetch("/api/branding-shop/design"');
    expect(callAt).toBeGreaterThanOrEqual(0);
    expect(shop.indexOf("if (!res) return;", callAt)).toBeGreaterThan(callAt);
    expect(shop).not.toContain('authed("/api/branding-shop/design"');
  });

  // Stack-50 Wave 4 census (Area A, A4-17): three more charged flat
  // rails with NO registry row — community/reply-draft (its
  // moderate/sentiment/superfans siblings were already registered),
  // discord/ai-announcement, and pre-production/pack. The rows now
  // exist at exactly the charged amounts; these pins re-derive
  // every figure from the server source. Registration is
  // completeness only — no charge moved. The pack row reconciles
  // the Wave-2 "deliberately NOT registered" record: Wave 3's A-23
  // registered 44 no-caller rails for completeness because the
  // registry is the single source of truth, and that principle —
  // recorded in the Wave-2 block above and in credit-costs.ts —
  // supersedes the old no-caller rationale.
  const WAVE4_RAILS = [
    { endpoint: "/api/community/reply-draft", file: "routes/generate/community.ts", constant: "COMMUNITY_REPLY_CREDITS", cost: 100 },
    { endpoint: "/api/discord/ai-announcement", file: "routes/discord.ts", constant: "AI_ANNOUNCEMENT_CREDITS", cost: 100 },
    { endpoint: "/api/pre-production/pack", file: "routes/generate/pre-production.ts", constant: "PACK_TEXT_CREDIT_COST", cost: 300 },
  ] as const;

  for (const spec of WAVE4_RAILS) {
    it(`${spec.endpoint}: registry == ${spec.constant} (${spec.cost})`, () => {
      const rail = deriveServerConstant(spec.file, spec.constant);
      expect(rail).toBe(spec.cost);
      expect(CREDIT_COSTS[spec.endpoint]?.cost).toBe(rail);
    });
  }
});

describe("CREDIT_COSTS stack50-wave5 rows equal the rails' charges", () => {
  // Stack-50 Wave 5 census (Area A, A5-10): the bare POST
  // /api/repurpose text-pack rail charged 200 VB
  // (REPURPOSE_TEXT_CREDITS default, balance pre-check + idempotency
  // + refunds on the rail) with NO registry row, while its /analyze,
  // /reroll and /reroll-thumbnail siblings were registered in Wave 2.
  // The row now exists at exactly the charged amount; this pin
  // re-derives the figure from the server source so registry and
  // rail cannot drift apart silently. Registration is completeness
  // only — no charge moved.
  it("/api/repurpose: registry == REPURPOSE_TEXT_CREDITS (200)", () => {
    const rail = deriveServerConstant("routes/generate/repurpose.ts", "REPURPOSE_TEXT_CREDITS");
    expect(rail).toBe(200);
    expect(CREDIT_COSTS["/api/repurpose"]?.cost).toBe(rail);
  });

  it("the bare row does not shadow its longer sibling rows", () => {
    expect(CREDIT_COSTS["/api/repurpose/analyze"]?.cost).toBe(500);
    expect(CREDIT_COSTS["/api/repurpose/reroll"]?.cost).toBe(100);
    expect(CREDIT_COSTS["/api/repurpose/reroll-thumbnail"]?.cost).toBe(100);
  });
});
