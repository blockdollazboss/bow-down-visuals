/**
 * sections/shared.tsx i18n keying (Stack-50 Wave 7, W7-C01 helper).
 * The two shared strings (PlanNote default + EmptyScenes line) are keyed
 * into `editorSectionsShared.*` (2 keys) across all 10 catalogs (en
 * source; non-en byte-identical English-verbatim UNREVIEWED). Callers
 * that pass an explicit PlanNote text keep it verbatim.
 */
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const read = (rel: string) => readFileSync(new URL(rel, import.meta.url), "utf8");
const src = read("./shared.tsx");
const LOCALES = ["en", "ar", "de", "es", "fr", "hi", "it", "ja", "ko", "pt"] as const;

describe("shared.tsx is wired to editorSectionsShared", () => {
  it("PlanNote defaults through the key and EmptyScenes renders the key", () => {
    expect(src).toContain('t("editorSectionsShared.planNote"');
    expect(src).toContain('t("editorSectionsShared.emptyScenes")');
  });

  it("all 10 catalogs carry both keys, non-en verbatim UNREVIEWED", () => {
    const en = (JSON.parse(read(`../../../locales/en.json`)) as { editorSectionsShared: Record<string, string> }).editorSectionsShared;
    expect(Object.keys(en).sort()).toEqual(["emptyScenes", "planNote"]);
    expect(en.emptyScenes).toBe("No scenes in this project yet.");
    for (const loc of LOCALES) {
      const cat = (JSON.parse(read(`../../../locales/${loc}.json`)) as { editorSectionsShared: Record<string, string> }).editorSectionsShared;
      expect(cat, loc).toEqual(en);
    }
  });
});
