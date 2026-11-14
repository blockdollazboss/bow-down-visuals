/* Pure pricing + speech-text contract for the chat-speak rail
   (POST /api/chat/speak). Kept in a separate module so the price
   contract is importable without loading the route (the operator
   catalog pins its chat.speak price to this exact constant — the
   bio-pricing precedent). routes/chat-speak.ts re-exports all three
   names, so existing imports from the route keep working. */

/** Visual Bucs per spoken reply (owner ruling Oct 20, 2026). */
export const CHAT_SPEAK_CREDITS =
  Number(process.env["CHAT_SPEAK_CREDITS"]) || 100;

/**
 * Hard cap on reply text, derived from the chat contract itself:
 * both chat routes cap message/history content at 2,000 chars and the
 * assistant's output is capped at CHAT_MAX_OUTPUT_TOKENS = 500
 * (lib/ai-chat-assistant.ts), so no real reply can exceed ~2,000
 * chars. Longer input is refused honestly — never truncated, since
 * truncating mid-reply would charge for a partial read.
 */
export const MAX_SPEAK_TEXT_CHARS = 2_000;

/**
 * "Bow" in Bow Down Visuals is BOWING — it rhymes with "how", never
 * bow-and-arrow (owner law, Oct 20, 2026). A TTS voice reading the
 * brand name cold can land the wrong vowel, so the fix lives at the
 * speak rail: ONLY the text handed to synthesis is respelled
 * ("Bough"), which forces the bowing read. The displayed/stored reply
 * text is never touched — members keep seeing the real brand name.
 * The bare .com form is expanded to words because a voice reading
 * "bowdownvisuals.com" cold hits the same wrong vowel.
 */
export function forSpeech(text: string): string {
  return text
    .replace(/\bbowdownvisuals\.com\b/gi, "Bough Down Visuals dot com")
    .replace(/\bbow\s+down\s+visuals\b/gi, "Bough Down Visuals")
    .replace(/\bbow\s+down\b/gi, "Bough Down");
}
