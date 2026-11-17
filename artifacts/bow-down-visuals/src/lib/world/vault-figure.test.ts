/**
 * vault-figure.test.ts — the 3D-body preference law (0352, lane 13):
 *
 *  - a character WITH a model_url stands as its GLB body; the flat
 *    portrait/loop rides along as the fallback the scene stands
 *    when the body cannot load;
 *  - a character WITHOUT one resolves to the flat figure, exactly
 *    the pre-0352 behaviour;
 *  - a blank/whitespace model_url is no model;
 *  - the hall-scene wiring is pinned in source: reconcileFigure
 *    consults vaultFigureSource, tries loadVaultModelBody FIRST,
 *    and falls back to standFlat() when the body resolves null —
 *    never a broken figure, never a white statue.
 */
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { characterRefHasFigure, vaultFigureSource } from "./vault-figure";

describe("vaultFigureSource", () => {
  it("prefers the GLB body when model_url is set, carrying the flat fallback", () => {
    expect(
      vaultFigureSource({
        portraitUrl: "https://cdn.example/p.png",
        loopUrl: "https://cdn.example/l.mp4",
        modelUrl: "https://cdn.example/body.glb",
      }),
    ).toEqual({
      kind: "glb",
      url: "https://cdn.example/body.glb",
      portraitUrl: "https://cdn.example/p.png",
      loopUrl: "https://cdn.example/l.mp4",
    });
  });

  it("a model-only character still resolves to the GLB with null fallbacks", () => {
    expect(
      vaultFigureSource({ portraitUrl: null, loopUrl: null, modelUrl: "https://cdn.example/b.glb" }),
    ).toEqual({
      kind: "glb",
      url: "https://cdn.example/b.glb",
      portraitUrl: null,
      loopUrl: null,
    });
  });

  it("no model → the flat figure, unchanged", () => {
    expect(
      vaultFigureSource({ portraitUrl: "https://cdn.example/p.png", loopUrl: null, modelUrl: null }),
    ).toEqual({ kind: "flat", portraitUrl: "https://cdn.example/p.png", loopUrl: null });
  });

  it("an absent modelUrl field is the flat figure", () => {
    expect(vaultFigureSource({ portraitUrl: null, loopUrl: "https://cdn.example/l.mp4" })).toEqual({
      kind: "flat",
      portraitUrl: null,
      loopUrl: "https://cdn.example/l.mp4",
    });
  });

  it("a blank model_url is no model", () => {
    expect(
      vaultFigureSource({ portraitUrl: "https://cdn.example/p.png", loopUrl: null, modelUrl: "   " }),
    ).toEqual({ kind: "flat", portraitUrl: "https://cdn.example/p.png", loopUrl: null });
  });
});

describe("characterRefHasFigure", () => {
  it("any one of portrait, loop, or model is enough to stand", () => {
    expect(characterRefHasFigure({ portraitUrl: "x", loopUrl: null, modelUrl: null })).toBe(true);
    expect(characterRefHasFigure({ portraitUrl: null, loopUrl: "x", modelUrl: null })).toBe(true);
    expect(characterRefHasFigure({ portraitUrl: null, loopUrl: null, modelUrl: "x" })).toBe(true);
  });

  it("nothing at all is not a figure", () => {
    expect(characterRefHasFigure({ portraitUrl: null, loopUrl: null, modelUrl: null })).toBe(false);
    expect(characterRefHasFigure({ portraitUrl: " ", loopUrl: null })).toBe(false);
  });
});

describe("hall-scene wiring (source pins)", () => {
  const scene = readFileSync(new URL("./hall-scene.ts", import.meta.url), "utf8");
  const reconcileStart = scene.indexOf("private reconcileFigure");
  const reconcileEnd = scene.indexOf("private reconcileGuardFigure", reconcileStart);
  const reconcile = scene.slice(reconcileStart, reconcileEnd);

  it("reconcileFigure exists and consults the preference law", () => {
    expect(reconcileStart).toBeGreaterThan(-1);
    expect(reconcile).toContain("vaultFigureSource(want)");
    expect(reconcile).toContain("characterRefHasFigure(peer.character)");
  });

  it("the GLB body is attempted and a null body falls back to the flat figure", () => {
    expect(reconcile).toContain("loadVaultModelBody(source.url)");
    const glbAt = reconcile.indexOf('source.kind === "glb"');
    const fallbackAt = reconcile.indexOf("standFlat();", glbAt);
    expect(glbAt).toBeGreaterThan(-1);
    expect(fallbackAt).toBeGreaterThan(glbAt);
    expect(reconcile).toContain("if (!body)");
  });

  it("a landed body swaps in as the figure (not as a portrait)", () => {
    expect(reconcile).toContain("this.swapFigure(rig, body, null, wantId)");
  });

  it("the flat path itself is preserved as standFlat", () => {
    expect(reconcile).toContain("const standFlat = (): void => {");
    expect(reconcile).toContain("buildPortraitFigure(img, null)");
  });
});

describe("world-client wiring (source pins)", () => {
  const client = readFileSync(new URL("./world-client.ts", import.meta.url), "utf8");

  it("the peer.character normalizer carries modelUrl and accepts a model-only ref", () => {
    expect(client).toContain('r["modelUrl"]');
    expect(client).toContain("portraitUrl !== null || loopUrl !== null || modelUrl !== null");
    expect(client).toContain("if (modelUrl) character.modelUrl = modelUrl;");
  });
});
