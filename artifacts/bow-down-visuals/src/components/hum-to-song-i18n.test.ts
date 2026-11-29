/**
 * W8-C14 — HumToSong keyed into humToSong.* (73 keys).
 * Record/analyze/generate/extend flow: step chrome, analysis badges,
 * form labels/placeholders, toasts and error fallbacks. Excluded:
 * stored hub-asset labels/details/defaults ("Hum Song", "Built from
 * your hum", …), the share payload text, the extend API prompt
 * assembly, and the spend-confirm feature label. Money lines
 * (generateBtn / refundNote / extendCostBtn) stay en-verbatim in ALL
 * catalogs. en source; non-en byte-identical English-verbatim
 * UNREVIEWED.
 */
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const read = (rel: string) => readFileSync(new URL(rel, import.meta.url), "utf8");
const LOCALES = ["en", "ar", "de", "es", "fr", "hi", "it", "ja", "ko", "pt"] as const;
const NS = "humToSong";
const EXPECTED_KEYS = 78;

function flat(o: unknown, p = "", out: Record<string, string> = {}): Record<string, string> {
  if (o && typeof o === "object") for (const [k, v] of Object.entries(o as Record<string, unknown>)) flat(v, p ? `${p}.${k}` : k, out);
  else if (typeof o === "string") out[p] = o;
  return out;
}
const CATS: Record<string, Record<string, string>> = {};
for (const loc of LOCALES) {
  const cat = JSON.parse(read(`../locales/${loc}.json`)) as Record<string, unknown>;
  CATS[loc] = flat(cat[NS] ?? {}, NS);
}
const SRC = read("./HumToSong.tsx");

describe("W8-C14 humToSong i18n", () => {
  it("namespace has exactly the expected key count in en", () => {
    expect(Object.keys(CATS.en!).length).toBe(EXPECTED_KEYS);
  });

  it("all 10 catalogs carry the namespace with exact key parity", () => {
    const enKeys = Object.keys(CATS.en!).sort();
    for (const loc of LOCALES) expect(Object.keys(CATS[loc]!).sort(), loc).toEqual(enKeys);
  });

  it("non-en values are byte-identical English-verbatim (UNREVIEWED)", () => {
    for (const loc of LOCALES.slice(1))
      for (const k of Object.keys(CATS.en!)) expect(CATS[loc]![k], `${loc}: ${k}`).toBe(CATS.en![k]);
  });

  it("literal key references in the component equal the catalog key set", () => {
    const refs = new Set([...SRC.matchAll(/humToSong\.([A-Za-z0-9]+)/g)].map((m) => `${NS}.${m[1]}`));
    expect([...refs].sort()).toEqual(Object.keys(CATS.en!).sort());
  });

  it("money lines are the registry-priced templates, verbatim everywhere", () => {
    for (const loc of LOCALES) {
      expect(CATS[loc]!["humToSong.generateBtn"], loc).toBe("Turn my hum into a song — {{price}} Visual Bucs");
      expect(CATS[loc]!["humToSong.refundNote"], loc).toBe("60-second full arrangement. If generation fails, your {{price}} Visual Bucs are refunded automatically.");
      expect(CATS[loc]!["humToSong.extendCostBtn"], loc).toBe("Extend 30s — 400 Visual Bucs");
      expect(CATS[loc]!["humToSong.referralNote"], loc).toBe("Shared links carry your referral code — every friend who joins earns you 25% of their credit buys.");
    }
    expect(SRC).toContain('t("humToSong.generateBtn", { price: HUM_PRICE })');
    expect(SRC).toContain('t("humToSong.refundNote", { price: HUM_PRICE })');
  });

  it("no bare hardcoded copy remains (spot pins)", () => {
    for (const lit of [
      '"1. Hum your melody"', '"Record my hum"', '"Upload voice memo"',
      '"Your song is ready"', '"Take it further"', '"Extend the arrangement"',
      '"Song generation failed."', '"Extension came back empty."',
    ]) expect(SRC, lit).not.toContain(lit);
  });

  it("excluded classes stay English in source", () => {
    /* Stored asset defaults + share payload + extend prompt assembly. */
    expect(SRC).toContain('"Hum recording"');
    expect(SRC).toContain("I hummed a melody and Bow Down Visuals turned it into a full song");
    expect(SRC).toContain("Hum-to-song arrangement (${result.analysis.keyEstimate");
    expect(SRC).toContain('overrideFeature: "Extend Audio"');
  });
});
