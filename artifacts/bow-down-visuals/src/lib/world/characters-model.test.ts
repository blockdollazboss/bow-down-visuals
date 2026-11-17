/**
 * characters-model.test.ts — the picker side of the 3D install path
 * (0352, lane 13): normalizeVaultCharacters must carry the row's
 * model_url into VaultCharacter.modelUrl (snake_case AND camelCase
 * payloads), and a model-only character must stay a legal stored
 * pick — it has a body to stand on even with no portrait or loop.
 */
import { describe, expect, it } from "vitest";
import { normalizeVaultCharacters, reconcileStoredPick } from "./characters";

describe("normalizeVaultCharacters — model_url", () => {
  it("carries a snake_case model_url", () => {
    const out = normalizeVaultCharacters({
      vaults: [
        {
          id: "v1",
          artist_name: "Modeled",
          reference_image_url: "https://cdn.example/p.png",
          reference_video_url: null,
          model_url: "https://cdn.example/body.glb",
          user_id: "user-1",
        },
      ],
    }, "user-1");
    expect(out).toHaveLength(1);
    expect(out[0]!.modelUrl).toBe("https://cdn.example/body.glb");
    expect(out[0]!.portraitUrl).toBe("https://cdn.example/p.png");
  });

  it("carries a camelCase modelUrl", () => {
    const out = normalizeVaultCharacters([
      { id: "v2", artistName: "Camel", modelUrl: "https://cdn.example/c.glb" },
    ]);
    expect(out[0]!.modelUrl).toBe("https://cdn.example/c.glb");
  });

  it("no model → modelUrl null; blank model → null", () => {
    const out = normalizeVaultCharacters([
      { id: "v3", artist_name: "Flat", reference_image_url: "https://cdn.example/p.png" },
      { id: "v4", artist_name: "Blank", model_url: "   " },
    ]);
    expect(out[0]!.modelUrl).toBeNull();
    expect(out[1]!.modelUrl).toBeNull();
  });
});

describe("reconcileStoredPick — model-only pick", () => {
  const chars = normalizeVaultCharacters([
    { id: "flat", artist_name: "Flat", reference_image_url: "https://cdn.example/p.png" },
    { id: "modeled", artist_name: "Modeled", model_url: "https://cdn.example/b.glb" },
    { id: "empty", artist_name: "Empty" },
  ]);

  it("a stored pick on a model-only character survives", () => {
    expect(reconcileStoredPick(chars, "modeled")).toBe("modeled");
  });

  it("a stored pick on a portrait character still survives", () => {
    expect(reconcileStoredPick(chars, "flat")).toBe("flat");
  });

  it("a stored pick on a character with nothing to stand on is refused", () => {
    expect(reconcileStoredPick(chars, "empty")).toBeNull();
  });
});
