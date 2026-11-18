/* ─── Stripe mode — the FE side of the server-reported mode (W2-34) ──
   The test-mode notes on the money surfaces (pricing page, in-World
   packs desk) used to be unconditional constants: they would have
   kept claiming "no real money is charged" the moment live keys
   landed. Now the copy is driven by the mode the SERVER reports
   through the established public-config channel — the push/config
   pattern (GET /api/push/config → lib/push-client):
   GET /api/payments/config → { mode, testMode }.

   Honesty rule (fail-safe): the note is suppressed ONLY when the
   server affirmatively reports "live". "test" shows it, and so does
   every unknown state — "unconfigured", a malformed payload, a
   non-200 answer, a failed fetch, or still-loading all parse to
   null, and null shows the note. The site IS in test mode until
   launch (Jan 1, 2027), so the test-mode wording is the honest
   default; a surface must never, by silence, let a visitor assume
   live payments are real when the server has not said so. */

export type StripeMode = "test" | "live";

export const STRIPE_MODE_CONFIG_PATH = "/api/payments/config";

/** Parse the /api/payments/config payload. Only the exact server
 *  enums count; "unconfigured" and anything malformed are unknown. */
export function parseStripeModeConfig(payload: unknown): StripeMode | null {
  if (!payload || typeof payload !== "object") return null;
  const mode = (payload as Record<string, unknown>)["mode"];
  if (mode === "test" || mode === "live") return mode;
  return null;
}

/** The one gate every test-mode note renders behind: shown for a
 *  reported test mode AND for unknown (fail-safe default), hidden
 *  ONLY for a server-reported live mode. */
export function shouldShowTestModeNote(mode: StripeMode | null): boolean {
  return mode !== "live";
}

export interface StripeModeDeps {
  fetchJson: (path: string) => Promise<{ status: number; json: unknown }>;
}

/** Fetch the server-reported mode — null on any failure or
 *  unrecognized answer (the push-client fetchPushConfig shape). */
export async function fetchStripeMode(deps: StripeModeDeps): Promise<StripeMode | null> {
  try {
    const { status, json } = await deps.fetchJson(STRIPE_MODE_CONFIG_PATH);
    if (status !== 200) return null;
    return parseStripeModeConfig(json);
  } catch {
    return null;
  }
}
