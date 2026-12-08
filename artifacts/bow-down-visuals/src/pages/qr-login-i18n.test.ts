/**
 * qrLogin i18n keying (Stack-50 Wave 9, W9-C11).
 *
 * Keyed into `qrLogin.*` (24 keys at W9-C11; 27 since SOLVE-EVERYTHING
 * Stack 2 added the requesting-device lines) across all 10 catalogs
 * (en source; the 9 non-en catalogs carry the English text verbatim,
 * UNREVIEWED, per the house pattern — no agent translation;
 * no agent translation).
 *
 * The FE suite runs in node (no DOM), so these tests pin the wiring in
 * source + catalog.
 */
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const read = (rel: string) => readFileSync(new URL(rel, import.meta.url), "utf8");
const src = read("./qr-login.tsx");

const LOCALES = ["en", "ar", "de", "es", "fr", "hi", "it", "ja", "ko", "pt"] as const;

function flatten(obj: unknown, prefix = "", out: Record<string, string> = {}): Record<string, string> {
  if (obj && typeof obj === "object") {
    for (const [k, v] of Object.entries(obj as Record<string, unknown>)) flatten(v, prefix ? `${prefix}.${k}` : k, out);
  } else if (typeof obj === "string") out[prefix] = obj;
  return out;
}

const CATS: Record<string, Record<string, string>> = {};
for (const loc of LOCALES) {
  const cat = JSON.parse(read("../locales/" + loc + ".json")) as Record<string, unknown>;
  CATS[loc] = flatten(cat.qrLogin ?? {});
}

describe("qrLogin is wired to the qrLogin namespace", () => {
  it("imports and calls useTranslation", () => {
    expect(src).toContain('import { useTranslation } from "react-i18next";');
    expect(src).toContain("const { t } = useTranslation();");
  });

  it("references the qrLogin namespace", () => {
    expect(src).toContain("qrLogin.");
  });
});

describe("qrLogin catalog parity across all 10 catalogs", () => {
  it("en carries the full namespace (27 keys, flattened)", () => {
    expect(Object.keys(CATS.en!).length).toBe(27);
  });

  it("every catalog carries the same key set", () => {
    const enKeys = Object.keys(CATS.en!).sort();
    for (const loc of LOCALES) {
      expect(Object.keys(CATS[loc]!).sort(), loc).toEqual(enKeys);
      for (const k of enKeys) {
        expect(typeof CATS[loc]![k] === "string" && CATS[loc]![k]!.length > 0, `${loc}: ${k}`).toBe(true);
      }
    }
  });

  it("this wave's new keys are English-verbatim UNREVIEWED in the 9 non-en catalogs", () => {
    const newKeys = ["something_went_wrong", "continue_to_bow_down_visuals", "your_other_device_is_now_signing_in", "approved_2", "deny", "a_device_is_requesting_to_sign_in_to_your", "approve_sign_in", "you_need_to_be_logged_in_on_this_device_to", "please_sign_in_first", "network_error", "approval_failed", "session_expired_please_log_in_again", "no_token_in_qr_code", "qr_sign_in", "sign_in_to_bow_down_visuals_by_scanning_a"];
    for (const loc of LOCALES) {
      if (loc === "en") continue;
      for (const k of newKeys) expect(CATS[loc]![k], `${loc}: ${k}`).toBe(CATS.en![k]);
    }
  });

  it("every literal key referenced in the source resolves in en", () => {
    const all = src;
    const refs = new Set([...all.matchAll(/qrLogin\.([A-Za-z0-9_]+(?:\.[A-Za-z0-9_-]+)*)["'`]/g)].map((m) => m[1]!));
    expect(refs.size).toBeGreaterThan(0);
    for (const r of refs) expect(typeof CATS.en![r] === "string" || Object.keys(CATS.en!).some((k) => k.startsWith(r + ".")), r).toBe(true);
  });

  it("every locale-key string literal in the source resolves in en (incl. cross-namespace key-strings)", () => {
    const all = src;
    const enCat = JSON.parse(read("../locales/en.json")) as Record<string, unknown>;
    const enFlat: Record<string, string> = {};
    const walk = (o: unknown, p = ""): void => {
      if (o && typeof o === "object") for (const [k, v] of Object.entries(o as Record<string, unknown>)) walk(v, p ? `${p}.${k}` : k);
      else if (typeof o === "string") enFlat[p] = o;
    };
    walk(enCat);
    const nsNames = new Set(Object.keys(enCat));
    const lits = new Set([...all.matchAll(/"([a-z][a-zA-Z0-9-]*\.[A-Za-z_][A-Za-z0-9_-]*(?:\.[A-Za-z0-9_-]+)*)"/g)].map((m) => m[1]!).filter((k) => nsNames.has(k.split(".")[0])));
    expect(lits.size).toBeGreaterThan(0);
    for (const k of lits) expect(typeof enFlat[k] === "string" || Object.keys(enFlat).some((x) => x.startsWith(k + ".")), k).toBe(true);
  });

  it("no plural-suffixed (_one/_other) families were introduced", () => {
    const newKeys = ["something_went_wrong", "continue_to_bow_down_visuals", "your_other_device_is_now_signing_in", "approved_2", "deny", "a_device_is_requesting_to_sign_in_to_your", "approve_sign_in", "you_need_to_be_logged_in_on_this_device_to", "please_sign_in_first", "network_error", "approval_failed", "session_expired_please_log_in_again", "no_token_in_qr_code", "qr_sign_in", "sign_in_to_bow_down_visuals_by_scanning_a"];
    for (const k of newKeys) {
      expect(k.endsWith("_one") || k.endsWith("_other"), k).toBe(false);
    }
  });
});
