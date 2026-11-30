/**
 * W9 check-first gap-fill i18n — Wave 9 C-World keying.
 * Keys referenced with t(key, {defaultValue}) but missing from every catalog,
 * so every locale rendered the English defaultValue (or the raw key where no
 * defaultValue existed). en source = the former defaultValue text;
 * non-en byte-identical English-verbatim UNREVIEWED. defaultValue params
 * stripped at the call sites.
 */
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const read = (rel: string) => readFileSync(new URL(rel, import.meta.url), "utf8");
const LOCALES = ["en", "ar", "de", "es", "fr", "hi", "it", "ja", "ko", "pt"] as const;

function flat(o: unknown, p = "", out: Record<string, string> = {}): Record<string, string> {
  if (o && typeof o === "object") for (const [k, v] of Object.entries(o as Record<string, unknown>)) flat(v, p ? `${p}.${k}` : k, out);
  else if (typeof o === "string") out[p] = o;
  return out;
}
const SRC = read("./AccountSettingsDesk.tsx");

describe("W9 check-first accountSettingsDesk gap-fill i18n", () => {
  const EXPECTED: Record<string, string> = {
    "monthWrapped.loadError": "Couldn't load your Wrapped preference.",
    "monthWrapped.retry": "Retry",
    "monthWrapped.saveFailed": "Couldn't save — try again.",
    "monthWrapped.saved": "Wrapped preference saved.",
    "monthWrapped.settingsSubtitle": "A monthly recap of your real plays, sales and new fans, waiting in Analytics.",
    "monthWrapped.settingsTitle": "Your Month, Wrapped",
    "monthWrapped.toggleDesc": "On: one recap per month is made from your real numbers and docked in Analytics — it shares only when you tap Share. Off: no recap is made at all.",
    "monthWrapped.toggleTitle": "Make my monthly Wrapped",
    "settings.contentWarnings.hideDesc": "Always hide posts with this label from my feeds — no cover, no reveal.",
    "settings.contentWarnings.loadError": "Couldn't load your content warning settings.",
    "settings.contentWarnings.retry": "Retry",
    "settings.contentWarnings.saveFailed": "Couldn't save that — try again",
    "settings.contentWarnings.saved": "Content warning settings saved",
    "settings.contentWarnings.subtitle": "Creators label their own posts. Labelled media stays covered until you tap to reveal it — or hide a label from your feeds completely, for you only.",
    "settings.contentWarnings.title": "Content warnings",
    "settings.pushDenied": "Notifications are blocked in your browser settings.",
    "settings.pushDescription": "Real pings on your phone and computer — not just the bell. You choose what earns a ping.",
    "settings.pushError": "Something went wrong — try again.",
    "settings.pushNotConfigured": "Device pings aren't switched on for the site yet — the bell still catches everything.",
    "settings.pushPrefsError": "Your alert choices couldn't load — tap to retry.",
    "settings.pushPrefsNote": "These choices apply on every device. Turning one off silences the ping — the bell still keeps the record.",
    "settings.pushSignedOut": "Sign in to turn on device pings.",
    "settings.pushThisDevice": "Ping this device",
    "settings.pushTitle": "Device notifications",
    "settings.pushUnsupported": "This browser can't receive device pings."
};
  const cats: Record<string, Record<string, string>> = {};
  for (const loc of LOCALES)
    cats[loc] = flat(JSON.parse(read(`../../../locales/${loc}.json`)) as Record<string, unknown>);

  it("en carries every gap-fill key with the expected value", () => {
    for (const [k, v] of Object.entries(EXPECTED)) expect(cats.en![k]).toBe(v);
  });

  it("all 10 catalogs carry every gap-fill key byte-identical", () => {
    for (const loc of LOCALES)
      for (const [k, v] of Object.entries(EXPECTED)) expect(cats[loc]![k], `${loc}: ${k}`).toBe(v);
  });

  it("every gap-fill key is referenced from the component source", () => {
    for (const k of Object.keys(EXPECTED)) expect(SRC.includes(`t("${k}"`)).toBe(true);
  });
});
