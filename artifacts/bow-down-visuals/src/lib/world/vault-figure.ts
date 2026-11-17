/**
 * vault-figure.ts — which figure a Creative Vault character stands
 * as in the World (pure decisions; the three.js loading lives in
 * vault-figure-scene.ts, the standing/swapping in hall-scene.ts).
 *
 * The install path (migration 0352, Final Stack lane 13): a
 * character's vault row can carry a 3D body (model_url — a GLB the
 * creator uploaded) next to its flat portrait and living loop.
 * The preference law:
 *
 *  - model_url SET → the character stands as its 3D body. The
 *    loader tries the GLB first (vault-figure-scene); the flat
 *    portrait/loop below is the FALLBACK, standing whenever the
 *    body cannot load — a texture-less parse, a dead URL, a
 *    degenerate body — so a post is never a broken figure and
 *    never a white statue.
 *  - model_url UNSET → the flat figure, exactly as before this
 *    lane: portrait first, living loop for a video-only character.
 *
 * This generalizes the guard-only fixture pattern (guard-fixtures:
 * a GLB body preferred, a dignified stand-in as the fallback) to
 * every creator's character. Installing any SPECIFIC model stays
 * Gate-1 — this module is the road, not a body.
 */

export interface VaultFigureRefLike {
  portraitUrl: string | null;
  loopUrl: string | null;
  modelUrl?: string | null;
}

export type VaultFigureSource =
  | {
      kind: "glb";
      /** The body to try first. */
      url: string;
      /** The flat figure that stands when the body cannot load. */
      portraitUrl: string | null;
      loopUrl: string | null;
    }
  | {
      kind: "flat";
      portraitUrl: string | null;
      loopUrl: string | null;
    };

const clean = (v: string | null | undefined): string | null =>
  typeof v === "string" && v.trim() ? v.trim() : null;

/** The figure source a character ref resolves to. A blank or
 *  whitespace model_url is NO model — the flat figure stands. */
export function vaultFigureSource(ref: VaultFigureRefLike): VaultFigureSource {
  const portraitUrl = clean(ref.portraitUrl);
  const loopUrl = clean(ref.loopUrl);
  const modelUrl = clean(ref.modelUrl);
  if (modelUrl) return { kind: "glb", url: modelUrl, portraitUrl, loopUrl };
  return { kind: "flat", portraitUrl, loopUrl };
}

/** True when the ref carries anything to stand in the hall with:
 *  a portrait, a living loop, or a 3D body. (The server resolver
 *  applies the same rule before broadcasting the ref.) */
export function characterRefHasFigure(ref: VaultFigureRefLike): boolean {
  return Boolean(clean(ref.portraitUrl) || clean(ref.loopUrl) || clean(ref.modelUrl));
}
