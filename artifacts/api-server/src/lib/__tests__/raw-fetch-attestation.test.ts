/**
 * Raw-fetch attestation (pre-launch security fix stack, Lane I, Item 5).
 *
 * The SSRF guard (lib/safe-fetch.ts) is the one shared door for
 * server-side fetches of caller-supplied URLs. A census of
 * artifacts/api-server/src found 88 files calling `fetch(`; 64 of
 * them did not reference the guard. Every one of those 64 was read
 * call-site by call-site and its URL traced to its origin:
 *
 *   - 62 are ATTESTED below: their fetch targets are fixed provider
 *     hosts, URLs returned by a fixed provider's API, our own storage
 *     URLs, operator env-configured endpoints, a user URL pinned by a
 *     dedicated in-file guard, not an HTTP fetch at all, or a fetch
 *     string inside served client JS. None of them can be aimed at an
 *     arbitrary caller-chosen host, so they stay raw BY DECISION, and
 *     this registry is that decision, in writing.
 *   - 2 were user-influenced and are now GUARD-WIRED:
 *     lib/catalog-import.ts (default download seam → fetchPublicUrl)
 *     and lib/api-webhooks.ts (defaultFetch → assertPublicHttpUrl).
 *     They import safe-fetch and so fall out of the unguarded set.
 *
 * This test recomputes the unguarded set from the live tree (a file
 * under src, tests excluded, that contains `fetch(` and no
 * `safe-fetch` reference) and asserts it equals the attested registry
 * EXACTLY. Any new unguarded raw-fetch file — or an attested file
 * quietly gaining a guard reference — fails here until a human reads
 * the call site, classifies it, and updates the registry (or wires
 * the guard). That is the point: no silent new raw-fetch surface.
 */
import { describe, it, expect } from "vitest";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative, sep } from "node:path";

const SRC_ROOT = join(__dirname, "..", "..");

type AttestationClass =
  | "FIXED" // constant/fixed provider host; path/query from non-URL inputs
  | "PROVIDER_RETURNED" // URL returned by a fixed provider's API/task output
  | "OWN_STORAGE" // own Supabase/R2 storage URL derived from stored refs/env
  | "CONFIG_ENV" // operator env-configured endpoint
  | "DEDICATED_GUARD" // user URL pinned/validated by a dedicated in-file guard
  | "NOT_HTTP" // no server-side HTTP fetch
  | "CLIENT_SIDE"; // fetch string inside served client JS

interface Attestation {
  file: string;
  classes: AttestationClass[];
  targets: string;
}

const ATTESTED: Attestation[] = [
  { file: "lib/bg-image-client.ts", classes: ["PROVIDER_RETURNED"], targets: "first.url from the OpenAI images.generate response" },
  { file: "lib/branding-fulfillment.ts", classes: ["OWN_STORAGE"], targets: "logoUrl = refreshSupabaseStorageUrl(rug.designUrl)" },
  { file: "lib/discord-bot-client.ts", classes: ["NOT_HTTP"], targets: "only fetch( hit is discord.js channels.fetch(channelId); HTTP goes through an injected fetchImpl to config.apiBaseUrl" },
  { file: "lib/distribution-aggregator.ts", classes: ["FIXED"], targets: "TOOLOST_BASE = env TOOLOST_API_BASE ?? https://api.toolost.com/v1, plus internal paths" },
  { file: "lib/distribution-toolost.ts", classes: ["FIXED", "PROVIDER_RETURNED", "OWN_STORAGE"], targets: "https://api.toolost.com/v1, https://toolost.com/oauth/*; PUT to provider-ticket uploadUrl; downloads of our refreshed storage URLs" },
  { file: "lib/elevenlabs.ts", classes: ["FIXED"], targets: "https://api.elevenlabs.io" },
  { file: "lib/google-calendar-client.ts", classes: ["FIXED"], targets: "googleJson wrapper; callers pass oauth2.googleapis.com / www.googleapis.com calendar URLs" },
  { file: "lib/job-notifications.ts", classes: ["CONFIG_ENV"], targets: "webhookUrl = env JOB_NOTIFY_DISCORD_WEBHOOK_URL" },
  { file: "lib/lulu-print.ts", classes: ["FIXED"], targets: "https://api.lulu.com or https://api.sandbox.lulu.com" },
  { file: "lib/objectStorage.ts", classes: ["FIXED"], targets: "REPLIT_SIDECAR_ENDPOINT http://127.0.0.1:1106 constant (internal sidecar by design) + SUPABASE_URL-env storage endpoints" },
  { file: "lib/podcast-feed.ts", classes: ["OWN_STORAGE"], targets: "probeLengthViaRange over refreshSupabaseStorageUrl(track.audioUrl) signed own-storage URLs" },
  { file: "lib/printful.ts", classes: ["FIXED"], targets: "https://api.printful.com plus internal paths" },
  { file: "lib/printkk.ts", classes: ["FIXED"], targets: "https://api.printkk.com/pkk-openapi" },
  { file: "lib/social-catalog.ts", classes: ["FIXED", "PROVIDER_RETURNED"], targets: "https://graph.instagram.com, https://graph.facebook.com; graphGetAbsolute follows Meta-returned paging.next URLs" },
  { file: "lib/social-meta.ts", classes: ["FIXED"], targets: "https://graph.instagram.com, https://graph.facebook.com, https://graph-video.facebook.com, Instagram OAuth" },
  { file: "lib/transcription.ts", classes: ["FIXED"], targets: "https://api.elevenlabs.io/v1/speech-to-text" },
  { file: "lib/veo-client.ts", classes: ["FIXED", "PROVIDER_RETURNED"], targets: "https://generativelanguage.googleapis.com; download of the Veo operation's returned videoUri" },
  { file: "lib/voice-swap.ts", classes: ["FIXED"], targets: "https://api.elevenlabs.io/v1/speech-to-speech/<voiceId>" },
  { file: "lib/wavespeed.ts", classes: ["FIXED"], targets: "env WAVESPEED_BASE_URL ?? https://api.wavespeed.ai/api/v3; model/prediction paths internal" },
  { file: "routes/analytics.ts", classes: ["FIXED"], targets: "default fetchImpl seam feeding https://graph.instagram.com/v21.0, https://graph.facebook.com/v21.0, https://open.tiktokapis.com/v2" },
  { file: "routes/chat-speak.ts", classes: ["FIXED"], targets: "https://api.elevenlabs.io/v1/text-to-speech/<voiceId>" },
  { file: "routes/discord.ts", classes: ["DEDICATED_GUARD"], targets: "user-stored webhook URL regex-pinned at save AND announce to ^https://(discord.com|discordapp.com)/api/webhooks/<id>/<token>$ (isValidWebhookUrl)" },
  { file: "routes/distribution-legacy.ts", classes: ["FIXED"], targets: "https://accounts.spotify.com/api/token, https://api.spotify.com/v1/me; api.spotify.com URL built from a parsed track/album id" },
  { file: "routes/embed.ts", classes: ["CLIENT_SIDE"], targets: "both fetch( hits are inside client-JS strings served in embed pages, calling relative /api/embed/... URLs in the visitor's browser" },
  { file: "routes/free-chat.ts", classes: ["FIXED"], targets: "postJson wrapper; sole caller passes https://api.groq.com/openai/v1/chat/completions" },
  { file: "routes/generate/ai-copilot.ts", classes: ["FIXED"], targets: "https://api.openai.com/v1/chat/completions" },
  { file: "routes/generate/avatar-presenter.ts", classes: ["PROVIDER_RETURNED"], targets: "providerVideoUrl = avatar provider's result.videoUrl" },
  { file: "routes/generate/beat.ts", classes: ["FIXED"], targets: "https://api.elevenlabs.io/v1/music" },
  { file: "routes/generate/bio-generator.ts", classes: ["FIXED"], targets: "https://api.openai.com/v1/chat/completions" },
  { file: "routes/generate/branding-shop.ts", classes: ["PROVIDER_RETURNED"], targets: "runwayUrl = Runway task output[0]" },
  { file: "routes/generate/broll-suggester.ts", classes: ["FIXED"], targets: "https://api.openai.com/v1/chat/completions" },
  { file: "routes/generate/clip-descriptions.ts", classes: ["FIXED"], targets: "https://api.openai.com/v1/chat/completions" },
  { file: "routes/generate/community-post.ts", classes: ["FIXED"], targets: "https://api.openai.com/v1/chat/completions" },
  { file: "routes/generate/cover-in-motion.ts", classes: ["PROVIDER_RETURNED"], targets: "url = Runway task.output[0] via waitForTask" },
  { file: "routes/generate/desc-ab-test.ts", classes: ["FIXED"], targets: "https://api.openai.com/v1/chat/completions" },
  { file: "routes/generate/hashtags.ts", classes: ["FIXED"], targets: "https://api.openai.com/v1/chat/completions" },
  { file: "routes/generate/hook-analyzer.ts", classes: ["FIXED"], targets: "https://api.openai.com/v1/chat/completions" },
  { file: "routes/generate/hum-to-song.ts", classes: ["FIXED"], targets: "https://api.elevenlabs.io /v1/music, /v1/music/upload" },
  { file: "routes/generate/idea-validator.ts", classes: ["FIXED"], targets: "https://api.openai.com/v1/chat/completions" },
  { file: "routes/generate/intro-outro.ts", classes: ["PROVIDER_RETURNED"], targets: "runwayUrl = Runway task.output[0]" },
  { file: "routes/generate/link-to-hit.ts", classes: ["FIXED"], targets: "host fixed: https://www.youtube.com/oembed or https://www.tiktok.com/oembed; the user URL travels only as an encodeURIComponent query param" },
  { file: "routes/generate/niche-analyzer.ts", classes: ["FIXED"], targets: "https://api.openai.com/v1/chat/completions" },
  { file: "routes/generate/photo-backdrop.ts", classes: ["FIXED", "PROVIDER_RETURNED"], targets: "generativelanguage.googleapis.com, https://api.ideogram.ai/v1/ideogram-v4/generate; download of Ideogram response data[0].url" },
  { file: "routes/generate/podcast-dialogue.ts", classes: ["FIXED"], targets: "https://api.elevenlabs.io/v1/text-to-dialogue" },
  { file: "routes/generate/podcast-intro.ts", classes: ["FIXED", "PROVIDER_RETURNED"], targets: "ElevenLabs TTS; bedUrl from the in-house generateMusicAudioInProcess result" },
  { file: "routes/generate/producer-tag.ts", classes: ["FIXED"], targets: "https://api.openai.com/v1/audio/speech; https://api.elevenlabs.io/v1/text-to-speech/<voiceId>" },
  { file: "routes/generate/script-to-video.ts", classes: ["FIXED"], targets: "https://api.openai.com/v1/chat/completions; https://api.openai.com/v1/audio/speech" },
  { file: "routes/generate/seo-score.ts", classes: ["FIXED"], targets: "https://api.openai.com/v1/chat/completions" },
  { file: "routes/generate/sfx.ts", classes: ["FIXED", "CONFIG_ENV"], targets: "env ELEVENLABS_SFX_URL ?? https://api.elevenlabs.io/v1/sound-generation" },
  { file: "routes/generate/social-analytics.ts", classes: ["FIXED"], targets: "https://api.openai.com/v1/chat/completions" },
  { file: "routes/generate/song-inspo.ts", classes: ["FIXED"], targets: "https://api.openai.com/v1/chat/completions" },
  { file: "routes/generate/stem-splitter.ts", classes: ["OWN_STORAGE"], targets: "downloadToFile callers pass job.stemUrls — own Supabase-storage refreshed URLs" },
  { file: "routes/generate/storyboard.ts", classes: ["FIXED"], targets: "https://api.openai.com/v1/chat/completions" },
  { file: "routes/generate/thumbnail-text.ts", classes: ["FIXED"], targets: "https://api.openai.com/v1/chat/completions" },
  { file: "routes/generate/translate-captions.ts", classes: ["FIXED"], targets: "https://api.openai.com/v1/chat/completions" },
  { file: "routes/generate/video-titles.ts", classes: ["FIXED"], targets: "https://api.openai.com/v1/chat/completions" },
  { file: "routes/generate/video-translator.ts", classes: ["FIXED"], targets: "https://api.elevenlabs.io/v1/text-to-speech/<voiceId>" },
  { file: "routes/generate/voiceover-pro.ts", classes: ["FIXED"], targets: "https://api.openai.com/v1/audio/speech" },
  { file: "routes/generate/voiceover.ts", classes: ["FIXED"], targets: "https://api.elevenlabs.io/v1/text-to-speech/<voiceId>" },
  { file: "routes/social-proof.ts", classes: ["FIXED"], targets: "default fetchImpl seam feeding analytics.ts overviewForAccount — fixed IG/FB/TikTok graph bases only" },
  { file: "routes/stock.ts", classes: ["FIXED"], targets: "https://api.pexels.com plus internal paths" },
  { file: "routes/ugc-ads.ts", classes: ["PROVIDER_RETURNED"], targets: "first.url from the OpenAI images.generate response; Runway task output downloads" },
];

/** The two user-influenced files wired through the shared guard. */
const GUARD_WIRED: Array<{ file: string; guard: string }> = [
  { file: "lib/catalog-import.ts", guard: "fetchPublicUrl" },
  { file: "lib/api-webhooks.ts", guard: "assertPublicHttpUrl" },
];

function walkTsFiles(dir: string): string[] {
  const out: string[] = [];
  for (const entry of readdirSync(dir)) {
    const full = join(dir, entry);
    if (statSync(full).isDirectory()) {
      out.push(...walkTsFiles(full));
    } else if (entry.endsWith(".ts")) {
      out.push(full);
    }
  }
  return out;
}

function isTestPath(rel: string): boolean {
  return (
    rel.split("/").includes("__tests__") ||
    rel.endsWith(".test.ts") ||
    rel.endsWith(".spec.ts")
  );
}

/** Recompute the unguarded set exactly as the census defined it. */
function computeUnguardedSet(): string[] {
  const unguarded: string[] = [];
  for (const full of walkTsFiles(SRC_ROOT)) {
    const rel = relative(SRC_ROOT, full).split(sep).join("/");
    if (isTestPath(rel)) continue;
    const text = readFileSync(full, "utf8");
    if (text.includes("fetch(") && !text.includes("safe-fetch")) {
      unguarded.push(rel);
    }
  }
  return unguarded.sort();
}

describe("raw-fetch attestation (Item 5)", () => {
  it("the unguarded raw-fetch set is exactly the attested registry", () => {
    const expected = ATTESTED.map((a) => a.file).sort();
    expect(new Set(expected).size).toBe(expected.length); // no duplicate registry rows
    expect(computeUnguardedSet()).toEqual(expected);
  });

  it("every attested file exists and still fetches raw (registry is not stale)", () => {
    for (const entry of ATTESTED) {
      const text = readFileSync(join(SRC_ROOT, entry.file), "utf8");
      expect(text, entry.file).toContain("fetch(");
      expect(text, entry.file).not.toContain("safe-fetch");
      expect(entry.classes.length, entry.file).toBeGreaterThan(0);
      expect(entry.targets.length, entry.file).toBeGreaterThan(0);
    }
  });

  it("the guard-wired files route their default fetch through lib/safe-fetch", () => {
    for (const { file, guard } of GUARD_WIRED) {
      const text = readFileSync(join(SRC_ROOT, file), "utf8");
      expect(text, file).toContain('from "./safe-fetch"');
      expect(text, file).toContain(guard);
    }
    // catalog-import: the default seam itself is the guarded fetch.
    const catalog = readFileSync(join(SRC_ROOT, "lib/catalog-import.ts"), "utf8");
    expect(catalog).toContain("fetchImpl: (url, init) => fetchPublicUrl(url, init ?? {})");
    // api-webhooks: defaultFetch validates through the guard before fetching.
    const webhooks = readFileSync(join(SRC_ROOT, "lib/api-webhooks.ts"), "utf8");
    expect(webhooks).toContain("await assertPublicHttpUrl(url);");
  });
});
