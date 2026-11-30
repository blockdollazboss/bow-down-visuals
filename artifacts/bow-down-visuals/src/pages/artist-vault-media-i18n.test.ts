/**
 * W9-B09 — the vault media half's one missing key, repaired where the
 * sections mount: `artistVault.cloneFilesTooLarge` was referenced by
 * LockedVoiceSection with THREE different defaultValues (one key
 * cannot hold three messages), so it now has two siblings —
 * cloneFilesSkipped + songTooLarge — and all three keys exist in all
 * 10 catalogs with byte-identical English-verbatim values
 * (UNREVIEWED). Narrow scope: the rest of artist-vault.tsx's ~25
 * remainder keys (prompt-rule guidance etc.) belong to the C08 lane,
 * not this mount.
 */
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const read = (rel: string) => readFileSync(new URL(rel, import.meta.url), "utf8");
const LOCALES = ["en", "ar", "de", "es", "fr", "hi", "it", "ja", "ko", "pt"] as const;
const KEYS: Record<string, string> = {
  "artistVault.cloneFilesTooLarge": "Those recordings are over 25 MB each — pick smaller files.",
  "artistVault.cloneFilesSkipped": "Recordings over 25 MB were skipped.",
  "artistVault.songTooLarge": "That song is over 25 MB — pick a smaller file.",
};

const CATS: Record<string, Record<string, string>> = {};
for (const loc of LOCALES) {
  const cat = JSON.parse(read(`../locales/${loc}.json`)) as Record<string, unknown>;
  const flat: Record<string, string> = {};
  const walk = (o: unknown, p = ""): void => {
    if (o && typeof o === "object")
      for (const [k, v] of Object.entries(o as Record<string, unknown>)) walk(v, p ? `${p}.${k}` : k);
    else if (typeof o === "string") flat[p] = o;
  };
  walk(cat);
  CATS[loc] = flat;
}
const SRC = read("./artist-vault.tsx");

describe("W9-B09 artistVault media-half keys", () => {
  it("all three keys exist with exact values in all 10 catalogs", () => {
    for (const [k, v] of Object.entries(KEYS)) {
      for (const loc of LOCALES) expect(CATS[loc]![k], `${loc}: ${k}`).toBe(v);
    }
  });

  it("the media sections reference each key exactly once with its own default", () => {
    for (const k of Object.keys(KEYS)) {
      expect(SRC).toContain(`t("${k}"`);
    }
    expect(SRC.match(/artistVault\.cloneFilesTooLarge/g)?.length).toBe(1);
    expect(SRC.match(/artistVault\.cloneFilesSkipped/g)?.length).toBe(1);
    expect(SRC.match(/artistVault\.songTooLarge/g)?.length).toBe(1);
  });
});
