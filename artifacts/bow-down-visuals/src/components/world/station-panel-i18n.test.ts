/**
 * station-panel-i18n.test.ts — W8-C04 pin test.
 *
 * The StationPanel cluster's member-facing copy is keyed into the
 * existing worldStationPanel namespace: the panel chrome under
 * worldStationPanel.panel.* (60 keys) and every station's name +
 * tagline under worldStationPanel.stations.<id>.* (53 stations × 2),
 * display-only by station id — the registry in lib/world/stations
 * keeps the canonical English and the station-panel seam resolves
 * through the catalogs with the registry words as defaultValue.
 * transferButton (keyed in Stack 200) is untouched. en + verbatim
 * ×9 UNREVIEWED in all 10 catalogs; the money-bearing Treasury
 * strings ride verbatim in every catalog, never translated.
 */
import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";

const ROOT = resolve(__dirname, "../..");
const panelSrc = readFileSync(resolve(ROOT, "components/world/StationPanel.tsx"), "utf8");
const seamSrc = readFileSync(resolve(ROOT, "lib/world/station-panel.ts"), "utf8");
const stationsSrc = readFileSync(resolve(ROOT, "lib/world/stations.ts"), "utf8");

const LANGS = ["en", "ar", "de", "es", "fr", "hi", "it", "ja", "ko", "pt"] as const;
type Catalog = Record<string, unknown>;
const catalogs = new Map<string, Catalog>();
for (const lang of LANGS) {
  catalogs.set(
    lang,
    JSON.parse(readFileSync(resolve(ROOT, `locales/${lang}.json`), "utf8")) as Catalog,
  );
}

function flat(ns: unknown, prefix = ""): Map<string, string> {
  const out = new Map<string, string>();
  if (typeof ns !== "object" || ns === null) return out;
  for (const [k, v] of Object.entries(ns as Record<string, unknown>)) {
    if (typeof v === "string") out.set(prefix + k, v);
    else for (const [kk, vv] of flat(v, `${prefix}${k}.`)) out.set(kk, vv);
  }
  return out;
}
const enNs = flat(catalogs.get("en")?.["worldStationPanel"]);

/** Registry (id, name, tagline) triples parsed from stations.ts —
 *  both the palace shape and the creator-room shape. */
function registryStations(): Map<string, { name: string; tagline: string }> {
  const out = new Map<string, { name: string; tagline: string }>();
  const re =
    /id:\s*"([^"]+)",(?:\s*\n\s*roomId:[^,]+,)?\s*\n\s*name:\s*"((?:[^"\\]|\\.)*)",\s*\n\s*tagline:\s*"((?:[^"\\]|\\.)*)"/g;
  for (const m of stationsSrc.matchAll(re)) {
    out.set(m[1], {
      name: JSON.parse(`"${m[2]}"`) as string,
      tagline: JSON.parse(`"${m[3]}"`) as string,
    });
  }
  return out;
}

describe("StationPanel i18n (W8-C04, worldStationPanel)", () => {
  it("resolves station names/taglines through the seam with registry defaultValue", () => {
    expect(seamSrc).toContain("worldStationPanel.stations.${station.id}.name");
    expect(seamSrc).toContain("worldStationPanel.stations.${station.id}.tagline");
    expect(seamSrc).toContain("defaultValue: station.name");
    expect(seamSrc).toContain("defaultValue: station.tagline");
    expect(panelSrc).toContain("stationName(t, target.station)");
    expect(panelSrc).toContain("stationTagline(t, target.station)");
    expect(panelSrc).toContain("stationTagline(t, station)");
  });

  it("keeps the registry's canonical English in stations.ts (display-only keying)", () => {
    const reg = registryStations();
    expect(reg.size).toBe(53);
    expect(reg.get("kingdom-board")?.name).toBe("The Kingdom Board");
  });

  it("keys every station's name + tagline by id, byte-identical to the registry", () => {
    const reg = registryStations();
    for (const [id, { name, tagline }] of reg) {
      expect(enNs.get(`stations.${id}.name`), id).toBe(name);
      expect(enNs.get(`stations.${id}.tagline`), id).toBe(tagline);
    }
    const stationKeys = [...enNs.keys()].filter((k) => k.startsWith("stations."));
    expect(stationKeys.length).toBe(53 * 2);
  });

  it("keys the panel chrome — spot literals are gone from the surface", () => {
    for (const gone of [
      "Sign in to open it",
      "Hanging the portraits…",
      "Opening the vault ledger…",
      "Back to the room",
      "Return to the palace",
      "Claim today's drop",
      "The hourly crate",
      "Listening for fins…",
    ]) {
      expect(panelSrc).not.toContain(gone);
    }
    expect(panelSrc).toContain('t("worldStationPanel.panel.guestSignIn")');
    expect(panelSrc).toContain('t("worldStationPanel.panel.backToRoom")');
  });

  it("en namespace: 167 keys exactly (1 transfer + 106 stations + 60 panel)", () => {
    expect(enNs.size).toBe(167);
    expect(enNs.get("transferButton")).toBe("Open on the website ↗");
    expect([...enNs.keys()].filter((k) => k.startsWith("panel.")).length).toBe(60);
  });

  it("all 10 catalogs: identical key set, byte-identical values (verbatim ×9 UNREVIEWED)", () => {
    for (const lang of LANGS) {
      const ns = flat(catalogs.get(lang)?.["worldStationPanel"]);
      expect([...ns.keys()].sort(), lang).toEqual([...enNs.keys()].sort());
      for (const [k, v] of enNs) expect(ns.get(k), `${lang}:${k}`).toBe(v);
    }
  });

  it("money-bearing Treasury strings ride verbatim in every catalog", () => {
    for (const lang of LANGS) {
      const ns = flat(catalogs.get(lang)?.["worldStationPanel"]);
      expect(ns.get("panel.dailyClaimedNote"), lang).toContain("Visual Bucs");
      expect(ns.get("panel.crateClaimedNote"), lang).toContain("Visual Bucs");
      expect(ns.get("panel.dropClaimedNote"), lang).toContain("Visual Bucs");
    }
  });

  it("every literal panel key referenced in the surface resolves in en; refs == keys", () => {
    const refs = new Set<string>();
    for (const m of panelSrc.matchAll(/worldStationPanel\.panel\.([A-Za-z0-9]+)/g)) {
      refs.add(`panel.${m[1]}`);
    }
    const panelKeys = new Set([...enNs.keys()].filter((k) => k.startsWith("panel.")));
    expect([...refs].sort()).toEqual([...panelKeys].sort());
    for (const r of refs) expect(enNs.has(r), r).toBe(true);
  });

  it("no plural-suffixed keys ride this namespace", () => {
    for (const k of enNs.keys()) {
      expect(k).not.toMatch(/_(one|other)$/);
    }
  });
});
