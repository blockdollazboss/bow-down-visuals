/**
 * provider-free-payloads.test.ts — stack50-wave3 A-11 pins (W2-04 style).
 *
 * House rule (Wave 2, W2-04): user-facing API error payloads and
 * user-visible stored notes never name providers or demand provider
 * keys. These pins hold the A-11 surfaces to provider-free house copy:
 * the product-photo 503s, the sandbox-confirm 400s, the payout-setup
 * message, and the "via Stripe" purchase notes. Provider names may
 * stay in server logs and code comments — only the payload strings
 * below are pinned.
 *
 * Stack 50 Wave 4 extends the same pins: A4-04 (image routes),
 * A4-05 (audio routes), A4-06 (runway-clip polls) and A4-07
 * (intro-outro / logo) — raw provider errors go to server logs only.
 */
import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";

const read = (p: string) => readFileSync(join(__dirname, p), "utf8");

const productPhoto = read("../generate/product-photo.ts");
const headshotStudio = read("../generate/headshot-studio.ts");
const photoBackdrop = read("../generate/photo-backdrop.ts");
const photoEnhance = read("../generate/photo-enhance.ts");
const musicAudio = read("../generate/music-audio.ts");
const songCover = read("../generate/song-cover.ts");
const humToSong = read("../generate/hum-to-song.ts");
const finishMySong = read("../generate/finish-my-song.ts");
const podcast = read("../generate/podcast.ts");
const runwayClip = read("../generate/runway-clip.ts");
const introOutro = read("../generate/intro-outro.ts");
const logo = read("../generate/logo.ts");
const sponsors = read("../generate/sponsors.ts");
const performanceBookings = read("../performance-bookings.ts");
const stripeConnect = read("../stripe-connect.ts");
const giftCards = read("../gift-cards.ts");
const store = read("../store.ts");
const storefront = read("../storefront.ts");
const books = read("../books.ts");
const artistVoices = read("../artist-voices.ts");
const brandingShop = read("../generate/branding-shop.ts");
const creatorTiers = read("../creator-tiers.ts");
const thumbnail = read("../generate/thumbnail.ts");
const improvePrompt = read("../generate/improve-prompt.ts");
const improveStyle = read("../generate/improve-style.ts");
const artistVaults = read("../artist-vaults.ts");
const stemSplitter = read("../generate/stem-splitter.ts");
const songRemix = read("../song-remix.ts");
const singingVoice = read("../generate/singing-voice.ts");
const upscaleGenerative = read("../generate/upscale-generative.ts");
const admin = read("../admin.ts");

describe("A-11 product-photo provider-key gates speak house copy", () => {
  it("503s never name Nano Banana / Gemini / Ideogram or demand an API key", () => {
    expect(productPhoto).not.toContain("Nano Banana is not connected");
    expect(productPhoto).not.toContain("Connect a Gemini API key");
    expect(productPhoto).not.toContain("Ideogram is not connected");
    expect(productPhoto).not.toContain("Connect an Ideogram API key");
    expect(productPhoto).toContain(
      'error: "Product photos aren\'t available right now — nothing was charged."',
    );
  });
});

describe("A-11 sandbox-confirm + payout-setup payloads name no provider", () => {
  it("sandbox confirm 400s no longer say Stripe is configured", () => {
    for (const src of [sponsors, performanceBookings]) {
      expect(src).not.toContain("Stripe is configured");
      expect(src).toContain('"Sandbox confirm is disabled — fund via Checkout."');
    }
  });

  it("NOT_ONBOARDED message says payout setup, not Stripe setup", () => {
    expect(stripeConnect).not.toContain("Finish your Stripe setup");
    expect(stripeConnect).toContain('"Finish your payout setup before your first payout."');
  });
});

describe("A4-03 books print-order payloads name no provider", () => {
  it("print-order + validation failures speak house copy, never the provider's words", () => {
    expect(books).not.toContain("Lulu rejected the print order");
    expect(books).not.toContain("Print file validation failed: ${");
    expect(books).toContain(
      '"Your print order couldn\'t be placed — your Visual Bucs were refunded. Please try again."',
    );
    expect(books).toContain(
      '"Your print files didn\'t pass validation — check the book and try again."',
    );
  });
});

describe("A4-08 artist-voices 402s name no provider plan", () => {
  it("IVC gate says the surface can't clone right now, never 'your ElevenLabs plan'", () => {
    expect(artistVoices).not.toContain("Your ElevenLabs plan");
    expect(artistVoices).not.toContain("Upgrade your ElevenLabs plan");
    expect(artistVoices).toContain(
      '"This surface can\'t use instant voice cloning right now — nothing was charged."',
    );
  });
});

describe("A4-09 branding-shop payloads name no provider or key", () => {
  it("demo-order message drops the API-key instruction; refresh speaks house copy", () => {
    expect(brandingShop).not.toContain("connect a Printful API key");
    expect(brandingShop).toContain(
      '"Order received! Demo fulfillment is simulating the dropship flow. No payment has been taken."',
    );
    expect(brandingShop).not.toContain('res.status(msg === "Order not found" ? 404 : 502).json({ error: msg })');
    expect(brandingShop).toContain(
      '"Couldn\'t refresh that order — try again in a moment."',
    );
  });
});

describe("A4-10 creator-tier preview 502 speaks house copy", () => {
  it("proration preview failure never forwards the raw provider/library message", () => {
    expect(creatorTiers).not.toContain("Couldn't price that change: ${msg}");
    expect(creatorTiers).toContain(
      '"Couldn\'t price that change — try again in a moment."',
    );
  });
});

describe("D4-04 books.ts 5xx responses never forward raw err.message", () => {
  it("no 500/502 site in books.ts interpolates the caught error", () => {
    expect(books).not.toContain("status(500).json({ error: err instanceof Error");
    expect(books).not.toContain("status(502).json({ error: err instanceof Error");
    /* The fixed house sentences stand in their place. */
    expect(books).toContain('res.status(500).json({ error: "Failed to list books" })');
    expect(books).toContain('res.status(500).json({ error: "Print order failed" })');
    expect(books).toContain('res.status(500).json({ error: "Quote failed" })');
  });
});

describe("A4-04 image routes: key gates + generation catches speak house copy", () => {
  it("headshot-studio 503s never name Ideogram / Gemini or demand an API key", () => {
    expect(headshotStudio).not.toContain("Ideogram is not connected");
    expect(headshotStudio).not.toContain("Add IDEOGRAM_API_KEY");
    expect(headshotStudio).not.toContain("Add GEMINI_API_KEY");
    expect(headshotStudio).toContain(
      'error: "Headshots aren\'t available right now — nothing was charged."',
    );
  });

  it("headshot-studio generation catch returns house copy, raw error to log only", () => {
    expect(headshotStudio).not.toContain("res.status(500).json({ error: msg })");
    expect(headshotStudio).toContain(
      'res.status(500).json({ error: "Headshot generation failed — nothing was charged." })',
    );
  });

  it("photo-backdrop 503 never names the missing env var", () => {
    expect(photoBackdrop).not.toContain("is not set). Pick a solid color");
    expect(photoBackdrop).not.toContain("${missing} is not set");
    expect(photoBackdrop).toContain(
      "AI backdrops aren't available right now — nothing was charged.",
    );
  });

  it("photo-backdrop failure returns house refund copy (refund fields preserved)", () => {
    expect(photoBackdrop).not.toContain("res.status(500).json({ error: message,");
    expect(photoBackdrop).toContain(
      '"Backdrop generation failed — your Visual Bucs were refunded. Please try again."',
    );
    expect(photoBackdrop).toContain("creditsRefunded: refunded, prepCreditsRefunded: prepRefunded");
  });

  it("photo-enhance catch returns house copy for provider failures", () => {
    expect(photoEnhance).toContain(
      '"Photo enhancement failed — nothing was charged."',
    );
  });

  it("product-photo generation catch returns house copy, not the caught message", () => {
    expect(productPhoto).not.toContain("res.status(status).json({ error: msg })");
    expect(productPhoto).toContain(
      '"Product photo generation failed — nothing was charged."',
    );
    expect(productPhoto).toContain(
      '"Product photos aren\'t available right now — nothing was charged."',
    );
  });
});

describe("A4-05 audio routes: post-charge failures speak house refund copy", () => {
  it("music-audio generate + extend catches never forward the caught message", () => {
    expect(musicAudio).not.toContain("res.status(500).json({ error: message })");
    expect(musicAudio).toContain(
      '"Music generation failed — your Visual Bucs were refunded. Please try again."',
    );
    expect(musicAudio).toContain(
      '"Song extension failed — your Visual Bucs were refunded. Please try again."',
    );
  });

  it("song-cover generation catch returns house refund copy", () => {
    expect(songCover).not.toContain(
      'res.status(500).json({ error: err instanceof Error ? err.message : "Cover generation failed." })',
    );
    expect(songCover).toContain(
      '"Cover generation failed — your Visual Bucs were refunded. Please try again."',
    );
  });

  it("hum-to-song outer catch returns house refund copy", () => {
    expect(humToSong).not.toContain("res.status(500).json({ error: message })");
    expect(humToSong).toContain(
      '"Song generation failed — your Visual Bucs were refunded. Please try again."',
    );
  });

  it("podcast script-resolution never forwards the raw SDK error (pre-charge stage)", () => {
    expect(podcast).not.toContain(
      'error: err instanceof Error ? err.message : "Could not prepare your episode — try again."',
    );
    expect(podcast).toContain(
      'error: "Could not prepare your episode — please try again."',
    );
  });
});

describe("A5-01 hum-to-song + finish-my-song success influenceNote names no provider", () => {
  it("text-reference success notes speak house copy in both routes", () => {
    for (const src of [humToSong, finishMySong]) {
      expect(src).not.toContain("This ElevenLabs account can't take audio references");
    }
    expect(humToSong).toContain(
      "This surface can't take audio references, so the arrangement was built from your hum's extracted melody (tempo, key, phrasing) as a detailed text brief. The hum is saved to your project and can be re-referenced.",
    );
    expect(finishMySong).toContain(
      "This surface can't take audio references, so the finished song was built from your demo's extracted melody (tempo, key, phrasing) plus the completed lyrics as a detailed brief.",
    );
  });

  it("audio-conditioning success notes keep the house 'music model' wording", () => {
    expect(humToSong).toContain(
      "Your hum was passed to the music model as an audio reference, so the arrangement follows its melody directly.",
    );
    expect(finishMySong).toContain(
      "Your demo was passed to the music model as an audio reference, so the finished song follows its melody directly.",
    );
  });
});

describe("A5-06 thumbnail success payload imageError speaks house copy", () => {
  it("generateThumbnailImage catch logs the raw SDK error and returns a house sentence", () => {
    expect(thumbnail).not.toContain(
      'error: err instanceof Error ? err.message : "Image generation failed."',
    );
    expect(thumbnail).toContain(
      'error: "The thumbnail image couldn\'t be rendered right now — please try again."',
    );
    expect(thumbnail).toContain('"[generate-thumbnail] image generation failed"');
  });
});

describe("A5-07 improve-prompt + improve-style generic 4xx speaks house copy", () => {
  it("neither classifier passes the raw SDK message through on the 4xx branch", () => {
    for (const src of [improvePrompt, improveStyle]) {
      expect(src).not.toContain("message: err.message ||");
    }
    expect(improvePrompt).toContain(
      'message: "The AI provider rejected this prompt as invalid."',
    );
    expect(improveStyle).toContain(
      'message: "The AI provider rejected this style as invalid."',
    );
  });
});

describe("A4-06 runway-clip poll + submit payloads name no provider, forward no raw text", () => {
  it("describeRunwayFailure speaks provider-free house copy and never falls back to raw text", () => {
    expect(runwayClip).not.toContain("Runway rejected the reference photo");
    expect(runwayClip).not.toContain("Runway couldn't process the reference photo");
    expect(runwayClip).not.toContain("Runway had an internal error");
    expect(runwayClip).not.toContain("Runway generation failed with no further details.");
    expect(runwayClip).not.toContain("return rawFailure ??");
    expect(runwayClip).toContain(
      "The reference photo was rejected by content moderation.",
    );
    expect(runwayClip).toContain("rawFailure },");
  });

  it("Veo poll failure returns house copy, not the provider's error string", () => {
    expect(runwayClip).not.toContain('error: poll.error ?? "Veo 3.1 generation failed."');
    expect(runwayClip).not.toContain('"Unknown or expired Veo task."');
    expect(runwayClip).not.toContain('"Veo generated the clip but saving it failed.');
    expect(runwayClip).toContain('"Unknown or expired clip task."');
  });

  it("poll catches return house copy and the banned fallback string is gone file-wide", () => {
    expect(runwayClip).not.toContain('"Runway API returned an error"');
    expect(runwayClip).not.toContain("res.status(500).json({ error: msg })");
    expect(runwayClip).toContain(
      '"Couldn\'t check your clip\'s progress. Please try again."',
    );
    expect(runwayClip).toContain(
      '"Clip generation failed — your Visual Bucs were refunded. Please try again."',
    );
  });
});

describe("A4-07 intro-outro + logo: no raw provider errors, no banned fallback", () => {
  it("neither file contains the Wave-3-banned fallback or forwards a caught message", () => {
    for (const src of [introOutro, logo]) {
      expect(src).not.toContain('"Runway API returned an error"');
      expect(src).not.toContain("res.status(500).json({ error: msg })");
    }
  });

  it("intro-outro submit + poll failures speak house refund copy; raw failure is logged", () => {
    expect(introOutro).toContain(
      '"Intro/outro generation failed — your Visual Bucs were refunded. Please try again."',
    );
    expect(introOutro).toContain(
      '"Intro/outro generation failed — your Visual Bucs were refunded."',
    );
    expect(introOutro).not.toContain("error: (task as { failure?: string }).failure ??");
    expect(introOutro).toContain("failure: (task as { failure?: string }).failure ?? null");
    expect(introOutro).toContain(
      '"Couldn\'t check your intro/outro\'s progress. Please try again."',
    );
  });

  it("logo submit, premium catch + poll failures speak house refund copy; raw failure is logged", () => {
    expect(logo).toContain(
      '"Logo generation failed — your Visual Bucs were refunded. Please try again."',
    );
    expect(logo).toContain(
      '"Logo generation failed — your Visual Bucs were refunded."',
    );
    expect(logo).not.toContain("error: (task as { failure?: string }).failure ??");
    expect(logo).toContain("failure: (task as { failure?: string }).failure ?? null");
    expect(logo).toContain(
      '"Couldn\'t check your logo\'s progress. Please try again."',
    );
  });
});

describe("D5-03 raw err.message never reaches a user-facing 5xx payload", () => {
  it("artist-vaults insert failure carries house copy only, no detail field", () => {
    expect(artistVaults).not.toContain("detail: err instanceof Error ? err.message");
    expect(artistVaults).toContain('"Could not save the vault. Please try again."');
  });

  it("music-audio + song-cover unexpected charge failures speak house copy", () => {
    expect(musicAudio).not.toContain("deductErr instanceof Error ? deductErr.message");
    expect(musicAudio).toContain('res.status(500).json({ error: "Generation failed" })');
    expect(musicAudio).toContain('res.status(500).json({ error: "Extension failed" })');
    expect(songCover).not.toContain("deductErr instanceof Error ? deductErr.message");
    expect(songCover).toContain('res.status(500).json({ error: "Cover generation failed." })');
  });

  it("stem-splitter remix failure speaks house copy", () => {
    expect(stemSplitter).not.toContain('error: err instanceof Error ? err.message : "Remix failed"');
    expect(stemSplitter).toContain('error: "Remix failed"');
  });

  it("song-remix catches + provider throw speak house refund copy only", () => {
    expect(songRemix).not.toContain("err instanceof Error ? err.message");
    expect(songRemix).not.toContain("Music provider error (${res.status})");
    expect(songRemix).toContain(
      '"Remix failed — your Visual Bucs were refunded. Please try again."',
    );
    expect(songRemix).toContain(
      '"Section replacement failed — your Visual Bucs were refunded. Please try again."',
    );
  });

  it("singing-voice + upscale-generative LEDGER_ERROR branches speak house copy", () => {
    for (const src of [singingVoice, upscaleGenerative]) {
      expect(src).not.toContain('error: "LEDGER_ERROR", message: e.message');
      expect(src).toContain(
        'error: "LEDGER_ERROR", message: "Credit ledger write failed — no Visual Bucs were charged. Please try again."',
      );
    }
  });

  it("admin set-plan-tier + remove-duplicate-shark failures speak house copy", () => {
    expect(admin).not.toContain("Could not set plan tier: ${detail}");
    expect(admin).toContain('"Could not set plan tier. Please try again."');
    expect(admin).toContain('"Could not remove the duplicate vault. Please try again."');
  });
});

describe("A-11 purchase notes name no provider", () => {
  it("gift-card / store / storefront notes drop 'via Stripe'", () => {
    expect(giftCards).not.toContain("Real-money purchase via Stripe");
    expect(giftCards).toContain("Real-money purchase. The gift card is stored value");
    expect(store).not.toContain("Real-money purchase via Stripe");
    expect(store).toContain('"Real-money purchase. This is not Visual Bucs (AI credits)."');
    expect(storefront).not.toContain("Real-money purchase via Stripe");
    expect(storefront).not.toContain("Real-money sales via Stripe");
    expect(storefront).not.toContain("cash out through Stripe Connect");
    expect(storefront).toContain("cash out from this dashboard.");
    expect(storefront).not.toContain("refunds the buyer in full through Stripe");
    expect(storefront).toContain("Cancelling a paid booking refunds the buyer in full.");
  });
});
