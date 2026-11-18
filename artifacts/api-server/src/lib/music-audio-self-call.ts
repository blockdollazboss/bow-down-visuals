/* ─── In-process music-audio self-call (Stack 50 Wave 2, W2-32) ────────
   bg-music and podcast-intro used to call POST /api/generate-music-audio
   over HTTP at `${API_BASE_URL || "http://localhost:3001"}` — a fallback
   port this server has never listened on (its default is 8080), so with
   API_BASE_URL unset both rails failed every call after charging (the
   failure path refunded, but the features were dead).

   The generate-music-audio handler is cleanly callable in-process: it
   already exports runGenerateMusicAudio (routes/generate/music-audio,
   built on lib/rail-core), the same entry the operator's Tier-3 song
   tools use. This helper is the one door
   the two rails now share — same handler, same validation, same tiered
   charge and refund-on-failure inside the rail; only the transport
   changed (no HTTP, no API_BASE_URL, no self-referential port).

   The identity is the CALLER's own: a fresh balance read stands in for
   the req.userCredits requireAuth would have stamped, exactly as the
   operator path does (lib/operator-tools-tier3 railDeps). */
import { runGenerateMusicAudio } from "../routes/generate/music-audio";
import { getCreditBalance } from "./credits";
import { logger } from "./logger";
import { railFailure } from "./rail-core";

export interface MusicAudioSelfCallInput {
  prompt: string;
  instrumental: boolean;
  /** Requested length in seconds — the rail prices by its own tiers. */
  durationSec: number;
}

/** Generate one music bed/track in-process and return its audio URL.
 *  Throws on any non-200 rail answer (callers' existing failure paths
 *  refund their own charge via refundCreditsGuaranteed, unchanged). */
export async function generateMusicAudioInProcess(
  userId: string,
  input: MusicAudioSelfCallInput,
): Promise<{ url: string }> {
  const result = await runGenerateMusicAudio(
    {
      userId,
      userCredits: await getCreditBalance(userId),
      log: logger,
    },
    {
      prompt: input.prompt,
      instrumental: input.instrumental,
      lengthSeconds: input.durationSec,
      /* The old HTTP body's `style` field was never read by the rail's
         schema; it is carried in the prompt by both callers already. */
    },
  );
  if (result.status !== 200) {
    throw railFailure(result, "Music generation failed.");
  }
  const url = result.body?.url || result.body?.audioUrl;
  if (!url) throw new Error("No audio URL returned.");
  return { url };
}
