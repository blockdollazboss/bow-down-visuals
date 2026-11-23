/**
 * LipSyncStudio i18n keying (Stack-50 Wave 8, W8-C13).
 *
 * The music-studio lip-sync surface (distinct from the editor's keyed
 * LipSyncSection) mixed member-facing copy with run internals. KEYED
 * into `lipSyncStudio.*` (97 keys; en source; the 9 non-en catalogs
 * carry the English text verbatim, UNREVIEWED, per the house pattern —
 * no agent translation) via the already-imported i18n.t: the concept
 * pills, the explainer, the readiness checklist, the artist card, the
 * run-all flow and its cost confirm, the single-clip flow, the
 * still-to-clip flow, run/scene state labels (display-only keying by
 * stored state value — the state values themselves stay English), and
 * every member-facing error fallback.
 * Money copy (the run-all cost confirm, the still-flow title with its
 * registry costs) is keyed VERBATIM only — figures untouched.
 * NOT KEYED (provider/debug class): server-returned status/step text
 * (data.step, st.error, e.message surfaces), job ids, and the
 * still-to-lipsync helper's internals in still-to-lipsync.ts.
 *
 * The FE suite runs in node (no DOM), so these tests pin the wiring
 * in source + catalog.
 */
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const read = (rel: string) => readFileSync(new URL(rel, import.meta.url), "utf8");
const src = read("./LipSyncStudio.tsx");

const LOCALES = ["en", "ar", "de", "es", "fr", "hi", "it", "ja", "ko", "pt"] as const;
type Catalog = { lipSyncStudio?: Record<string, string> };
const CATS: Record<string, Record<string, string>> = {};
for (const loc of LOCALES) {
  const cat = JSON.parse(read(`../../../locales/${loc}.json`)) as Catalog;
  CATS[loc] = cat.lipSyncStudio ?? {};
}

describe("LipSyncStudio is wired to the lipSyncStudio namespace", () => {
  it("keys via the already-imported i18n.t", () => {
    expect(src).toContain('import i18n from "@/lib/i18n";');
    expect(src).toContain('i18n.t("lipSyncStudio.connectedTitle")');
    expect(src).toContain('i18n.t("lipSync.refundNote", { credits })');
  });

  it("no bare hardcoded copy remains from the keyed member surface (spot pins)", () => {
    for (const literal of [
      '"What is Lip Sync?"',
      '"Lip Sync Readiness"',
      '"One-Click: Sync All Scenes & Export"',
      '"Create Lip Sync From Artist Image"',
      '"Lip sync could not start — please try again."',
      '"This run expired or was not found."',
    ]) {
      expect(src.includes(literal), literal).toBe(false);
    }
  });

  it("money copy is keyed verbatim — figures and price claims untouched", () => {
    expect(CATS.en!.confirmCost1A).toBe("300 Visual Bucs per scene");
    expect(CATS.en!.confirmCost1C).toBe("600 Visual Bucs per scene");
    expect(CATS.en!.confirmCost2C).toBe("400 Visual Bucs");
    expect(CATS.en!.stillTitleReady).toBe(
      "Animate the artist photo into a clip ({{clipCost}} Visual Bucs, charged only if the clip succeeds), then lip-sync it to your song ({{lipSyncCost}} Visual Bucs).",
    );
  });

  it("server step/status text stays unkeyed (provider class spot pin)", () => {
    expect(src).toContain("setClipStep(data.step ??");
  });
});

describe("lipSyncStudio catalog parity across all 10 catalogs", () => {
  it("en carries the full namespace (97 keys)", () => {
    expect(Object.keys(CATS.en!).length).toBe(97);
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

  it("every literal lipSyncStudio key in the component resolves in en", () => {
    const refs = new Set([...src.matchAll(/lipSyncStudio\.([A-Za-z0-9]+)/g)].map((m) => m[1]!));
    expect(refs.size).toBe(97);
    for (const r of refs) expect(CATS.en![r], r).toBeTypeOf("string");
  });

  it("no plural-suffixed (_one/_other) families were introduced", () => {
    for (const k of Object.keys(CATS.en!)) {
      expect(k.endsWith("_one") || k.endsWith("_other"), k).toBe(false);
    }
  });
});
