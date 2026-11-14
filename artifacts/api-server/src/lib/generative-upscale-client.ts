/**
 * generative-upscale-client.ts — premium GENERATIVE video upscale provider
 * abstraction (Topaz-style: the model invents plausible detail, unlike the
 * existing ffmpeg Lanczos upscale which only resamples pixels).
 *
 * This is a SEPARATE product from the ffmpeg upscaler at /api/upscale and
 * must always be priced separately (premium) — never merged into it.
 *
 * No provider key is configured yet — every live call path is gated behind
 * generativeUpscaleConfigured() and throws GenerativeUpscaleNotConfiguredError.
 *
 * Env:
 *   GENERATIVE_UPSCALE_API_KEY — generative upscale provider API key
 *   GENERATIVE_UPSCALE_API_URL — optional override for the provider base URL
 *
 * DO NOT make live provider calls until a key is provisioned and the user
 * has approved the provider. (Pricing is already approved: the official
 * price is 1,500 Visual Bucs — owner ruling A-05, 2026-10-24, pinned by
 * GENERATIVE_UPSCALE_CREDIT_COST in routes/generate/upscale-generative.ts.)
 */

/**
 * The live submit call is deliberately NOT implemented yet
 * (submitGenerativeUpscale below throws): no provider has been
 * approved for this surface. Key presence alone therefore does NOT
 * make the capability available — a key landing in the environment
 * must never flip this surface into charge-then-fail. Flip this to
 * true in the same change that writes the real provider call.
 */
const PROVIDER_CALL_IMPLEMENTED = false;

/**
 * True only when an upscale can actually run end to end: the
 * provider call is implemented AND a provider key is configured.
 * The UI gates on this, and the POST route refuses (before any
 * charge) whenever it is false.
 */
export function generativeUpscaleConfigured(): boolean {
  return PROVIDER_CALL_IMPLEMENTED && !!process.env["GENERATIVE_UPSCALE_API_KEY"];
}

export class GenerativeUpscaleNotConfiguredError extends Error {
  readonly code = "GENERATIVE_UPSCALE_NOT_CONFIGURED";
  constructor() {
    super(
      "AI Upscale isn't available yet — we're still finishing it. " +
        "You haven't been charged. The standard video upscaler still works.",
    );
    this.name = "GenerativeUpscaleNotConfiguredError";
  }
}

function requireConfigured(): void {
  if (!generativeUpscaleConfigured()) throw new GenerativeUpscaleNotConfiguredError();
}

export type GenerativeUpscaleTarget = "1080p" | "4k";

interface GenerativeUpscaleRequest {
  /** Public URL of the source video. */
  sourceVideoUrl: string;
  target: GenerativeUpscaleTarget;
  /** 0-100: how aggressively the model reconstructs detail. */
  creativity?: number;
  userId: string;
}

interface GenerativeUpscaleResult {
  providerJobId: string;
  status: "queued" | "processing" | "done" | "failed";
  videoUrl?: string;
}

/**
 * Submits a generative upscale to the configured provider.
 * NOT IMPLEMENTED — generativeUpscaleConfigured() stays false until
 * the provider call is written (requires user approval of the
 * provider first; the 1,500 VB price is already official — ruling
 * A-05), so the route refuses before any charge and this stays
 * unreachable from the API; the throws here are the second line of
 * defense.
 */
export async function submitGenerativeUpscale(_req: GenerativeUpscaleRequest): Promise<GenerativeUpscaleResult> {
  requireConfigured();
  // Provider call deliberately not implemented: the provider itself is
  // not approved/wired yet (the 1,500 VB price IS approved — ruling A-05).
  throw new Error(
    "Generative upscale provider is configured but the live submit call is not implemented yet — " +
      "needs provider approval before any paid upscale runs.",
  );
}
