/**
 * MemeMachineSection (the meme caption machine) — honest
 * action states (Stack-400 C-28 components residual,
 * deep-pins tranche 6).
 *
 * An editor section with no mount load, the failure-taxonomy
 * shape: a 402 status OR the body's own out_of_credits error
 * code lands on the credits branch BEFORE the general gate,
 * and the captions render only from an ok response carrying
 * a non-empty list (`!res.ok || !data.captions?.length`) —
 * an ok-but-empty generation is a failure line, never an
 * empty caption wall presented as the result. The busy flag
 * clears in finally.
 *
 * NO FIX in this lane — the family already meets the standard.
 *
 * The FE suite runs in node (no DOM), so these tests pin the
 * machines in source.
 */
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const read = (rel: string) => readFileSync(new URL(rel, import.meta.url), "utf8");
const src = read("./MemeMachineSection.tsx");
const enCatalog = JSON.parse(read("../../../locales/en.json")) as {
  memeMachineSection: Record<string, string>;
};

describe("credits speak first; captions require a proven non-empty list", () => {
  it("the taxonomy and the gate are pinned", () => {
    expect(src).toContain('if (res.status === 402 || data.error === "out_of_credits") {');
    /* Stack-50 Wave 9 keyed the caption-generation failure fallback
       into memeMachineSection.captionGenerationFailed; pin both halves
       (keyed usage + catalog sentence) per the Wave 8 C02 pattern. */
    expect(src).toContain(
      'if (!res.ok || !data.captions?.length) throw new Error(apiErrorMessage(data, i18n.t("memeMachineSection.captionGenerationFailed")));',
    );
    expect(enCatalog.memeMachineSection.captionGenerationFailed).toBe("Caption generation failed.");
    expect(src).toContain("setLoading(false);");
  });
});
