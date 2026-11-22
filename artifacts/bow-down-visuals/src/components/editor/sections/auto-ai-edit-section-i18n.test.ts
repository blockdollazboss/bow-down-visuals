/**
 * AutoAiEditSection i18n keying (Stack-50 Wave 6, C6-05).
 *
 * The section was hardcoded English with no catalog namespace. It is
 * now keyed into `autoAiEditSection.*` across all 10 catalogs (en
 * source; the 9 non-en catalogs carry the English text verbatim,
 * UNREVIEWED, per the house pattern — no agent translation).
 *
 * AI_EDIT_STYLE_DEFS (editor-settings.ts) render only here as the
 * style grid; they are keyed under this namespace via labelKey/descKey
 * (the captionTemplates def precedent). The defs' `name` field is
 * RETAINED as an English API-payload string only — it is the
 * ai-edit-plan `styleName` read by this section and by the world
 * CreateDesks payload builder, and is never rendered. Plan data
 * (effect names, color grades, caption preset ids, transition type
 * names) is data, not copy, and stays raw.
 *
 * The FE suite runs in node (no DOM), so these tests pin the wiring in
 * source + catalog.
 */
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const read = (rel: string) => readFileSync(new URL(rel, import.meta.url), "utf8");
const src = read("./AutoAiEditSection.tsx");
const lib = read("../../../lib/editor-settings.ts");

const LOCALES = ["en", "ar", "de", "es", "fr", "hi", "it", "ja", "ko", "pt"] as const;

function flatten(obj: unknown, prefix = "", out: Record<string, string> = {}): Record<string, string> {
  if (obj && typeof obj === "object") {
    for (const [k, v] of Object.entries(obj as Record<string, unknown>)) {
      flatten(v, prefix ? `${prefix}.${k}` : k, out);
    }
  } else if (typeof obj === "string") {
    out[prefix] = obj;
  }
  return out;
}

const CATS: Record<string, Record<string, string>> = {};
for (const loc of LOCALES) {
  const cat = JSON.parse(read(`../../../locales/${loc}.json`)) as { autoAiEditSection?: unknown };
  CATS[loc] = flatten(cat.autoAiEditSection ?? {});
}

describe("AutoAiEditSection is wired to the autoAiEditSection namespace", () => {
  it("imports and calls useTranslation", () => {
    expect(src).toContain('import { useTranslation } from "react-i18next";');
    expect(src).toContain("const { t } = useTranslation();");
  });

  it("AI_EDIT_STYLE_DEFS carry labelKey/descKey and render through t(); name stays payload-only", () => {
    expect(lib).toContain('labelKey: "autoAiEditSection.styles.viral-tiktok.name"');
    expect(lib).toContain('descKey: "autoAiEditSection.styles.gold-luxury-brand.desc"');
    expect(src).toContain("{t(def.labelKey)}");
    expect(src).toContain("{t(def.descKey)}");
    expect(src).not.toContain("{def.name}");
    expect(src).not.toContain("{def.description}");
    // the payload read of .name is the one remaining raw use
    expect(src).toContain("styleName: AI_EDIT_STYLE_DEFS.find((d) => d.id === aiEdit.style)?.name ?? aiEdit.style,");
  });

  it("status/debug row labels are keys, rendered t(label)", () => {
    expect(src).toContain('"autoAiEditSection.rows.clipsFound"');
    expect(src).toContain("label={t(label)}");
  });

  it("no bare hardcoded copy remains from the pre-keying surface (spot pins)", () => {
    for (const literal of [
      ">Turbo Edit Whole Video</h3>",
      '"Edit Applied ✓"',
      '"Reset to Clean Edit"',
      '"No transition plan to apply. Generate an Edit Plan first."',
      'title="Transition Plan"',
      "AI Edit is free during development. Visual Bucs may apply in production.\"",
    ]) {
      expect(src.includes(literal), literal).toBe(false);
    }
  });
});

describe("autoAiEditSection catalog parity across all 10 catalogs", () => {
  it("en carries the full namespace (103 keys, flattened)", () => {
    expect(Object.keys(CATS.en!).length).toBe(103);
  });

  it("every catalog carries the same key set, non-empty, English-verbatim UNREVIEWED", () => {
    const enKeys = Object.keys(CATS.en!).sort();
    for (const loc of LOCALES) {
      expect(Object.keys(CATS[loc]!).sort(), loc).toEqual(enKeys);
      for (const k of enKeys) {
        expect(typeof CATS[loc]![k] === "string" && CATS[loc]![k]!.length > 0, `${loc}: ${k}`).toBe(true);
        expect(CATS[loc]![k], `${loc}: ${k}`).toBe(CATS.en![k]);
      }
    }
  });

  it("every literal autoAiEditSection key in the component + lib defs resolves in en", () => {
    const refs = new Set(
      [...(src + lib).matchAll(/autoAiEditSection\.([A-Za-z0-9.-]+)/g)].map((m) => m[1]!),
    );
    expect(refs.size).toBe(103);
    for (const r of refs) expect(CATS.en![r], r).toBeTypeOf("string");
  });

  it("no plural-suffixed (_one/_other) families were introduced — count messages select their full key literally", () => {
    for (const k of Object.keys(CATS.en!)) {
      expect(k.endsWith("_one") || k.endsWith("_other"), k).toBe(false);
    }
    expect(src).toContain('"autoAiEditSection.toastTransitionsDescOne"');
    expect(src).toContain('"autoAiEditSection.toastTransitionsDescOther"');
  });
});
