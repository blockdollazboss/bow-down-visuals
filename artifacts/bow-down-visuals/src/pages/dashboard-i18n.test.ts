import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
const read = (rel: string) => readFileSync(new URL(rel, import.meta.url), "utf8");
const SRC = read("./dashboard.tsx");
const LOCALES = ["en", "ar", "de", "es", "fr", "hi", "it", "ja", "ko", "pt"] as const;
function flatten(obj: unknown, prefix = "", out: Record<string, string> = {}): Record<string, string> {
  if (obj && typeof obj === "object") for (const [k, v] of Object.entries(obj as Record<string, unknown>)) flatten(v, prefix ? `${prefix}.${k}` : k, out);
  else if (typeof obj === "string") out[prefix] = obj;
  return out;
}
const CATS: Record<string, Record<string, string>> = {};
for (const loc of LOCALES) { const cat = JSON.parse(read(`../locales/${loc}.json`)) as Record<string, unknown>; let node: unknown = cat; for (const p of ["dashboard"]) node = (node as Record<string, unknown>)?.[p]; CATS[loc] = flatten(node ?? {}); }

describe("dashboard i18n", () => {
  const en = CATS.en!;
  const nsKeys = Object.keys(en);
  it("en carries the full namespace (105 keys)", () => { expect(nsKeys.length).toBe(105); });
  it("every catalog same key set, non-empty", () => {
    for (const loc of LOCALES) {
      expect(Object.keys(CATS[loc]!).sort(), loc).toEqual(nsKeys.sort());
      for (const k of nsKeys) expect(CATS[loc]![k], `${loc}: ${k}`).not.toBe("");
    }
  });
  it("new keys are English-verbatim UNREVIEWED in every catalog", () => {
    for (const k of ["couldnTLoad", "couldnTLoad2", "couldnTLoadYourDashboard", "creator", "fromAmber500016", "fromAmber500022", "fromEmerald500016", "fromEmerald500022", "fromFuchsia500016", "fromOrange500016", "fromOrange500022", "fromPink500022", "fromPrimary014To", "fromSky500016", "fromSky500022", "fromYellow500016", "labelCouldnTLoad", "paymentCancelledNoChargesWere", "paymentSuccessfulAddingVisualBucs", "paymentSuccessfulYourVisualBucs", "retry", "somethingWentWrongOnOur", "somethingWentWrongOnOur2", "streak", "tryAgain", "weCouldnTConfirmYour", "weCouldnTReachServer", "yourMoneyPipeline", "yourProjects", "yourRecentActivity"]) { for (const loc of LOCALES) expect(CATS[loc]![k], `${loc}: ${k}`).toBe(en[k]); }
  });
  it("every new key is referenced in this file", () => {
    for (const k of ["couldnTLoad", "couldnTLoad2", "couldnTLoadYourDashboard", "creator", "fromAmber500016", "fromAmber500022", "fromEmerald500016", "fromEmerald500022", "fromFuchsia500016", "fromOrange500016", "fromOrange500022", "fromPink500022", "fromPrimary014To", "fromSky500016", "fromSky500022", "fromYellow500016", "labelCouldnTLoad", "paymentCancelledNoChargesWere", "paymentSuccessfulAddingVisualBucs", "paymentSuccessfulYourVisualBucs", "retry", "somethingWentWrongOnOur", "somethingWentWrongOnOur2", "streak", "tryAgain", "weCouldnTConfirmYour", "weCouldnTReachServer", "yourMoneyPipeline", "yourProjects", "yourRecentActivity"]) expect(SRC.includes(`dashboard.${k}`), k).toBe(true);
  });
  it("imports useTranslation", () => { expect(SRC.includes("useTranslation")).toBe(true); });
  it("keyed literals are gone from the source", () => {
    expect(SRC.includes("We couldn't confirm your Visual Bucs yet. Your payment went through \u2014 check your balance in a moment, and contact support if they're still missing.")).toBe(false);
    expect(SRC.includes("We couldn't reach the server to confirm your Visual Bucs. Refresh to check your balance \u2014 if they're missing, contact support.")).toBe(false);
    expect(SRC.includes("Something went wrong on our end \u2014 your projects and progress are safe, this page just couldn't load them.")).toBe(false);
    expect(SRC.includes("Something went wrong on our end \u2014 this section just couldn\u2019t load. The rest of your dashboard is fine.")).toBe(false);
    expect(SRC.includes("from-emerald-500/[0.22] via-green-600/[0.08] to-transparent")).toBe(false);
    expect(SRC.includes("from-amber-500/[0.22] via-yellow-600/[0.08] to-transparent")).toBe(false);
  });
});
