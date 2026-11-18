/**
 * Provider display labels (stack800 lane 3 — the provider-string leak
 * pin, board #60's family; Stack-50 Wave 2, W2-05 — provider names out
 * of customer copy entirely). Raw provider ids are internal names:
 * the avatar-presenter status endpoint answers the closed enum
 * "heygen" | "hedra", and a scene's `provider` field is a free
 * string written by generation flows. Neither may reach a customer
 * surface — and neither may the providers' public brand names
 * (stack_copy_laws: HeyGen, Hedra and Runway never appear in user
 * copy). These pure helpers are the only doors:
 *
 * - avatarProviderLabel: EVERY id → the generic feature name
 *   ("AI avatar"), exactly as the unknown-id fallback always did.
 * - sceneProviderLabel: EVERY id → null, so the caller falls back to
 *   its generic wording ("Scene Clip") or hides the badge — there is
 *   no scene provider badge anymore.
 */

export function avatarProviderLabel(provider: string | null | undefined): string {
  void provider;
  return "AI avatar";
}

export function sceneProviderLabel(provider: string | null | undefined): string | null {
  void provider;
  return null;
}
