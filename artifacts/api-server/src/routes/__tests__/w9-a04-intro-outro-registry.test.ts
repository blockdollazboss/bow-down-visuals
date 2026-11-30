/**
 * w9-a04-intro-outro-registry.test.ts — Stack 50 Wave 9, W9-A04.
 *
 * POST /api/intro-outro (ffmpeg rail) charged 350 VB with no registry
 * row and no FE caller. The fix adds the registry row; this pin holds:
 *   (a) the registry row exists at cost 350;
 *   (b) the row equals the rail's live charge (INTRO_OUTRO_COST);
 *   (c) the registry grows by exactly that one row: 332 → 333;
 *   (d) the Seedance /api/generate-intro-outro row is untouched at 750;
 *   (e) no FE surface calls /api/intro-outro yet — the route's fate
 *       (wire a caller vs remove the uncalled route) is still an open
 *       decision, and this assertion must be revisited the day it
 *       lands, not silently outlived.
 */
import { describe, it, expect } from "vitest";
import { readFileSync, readdirSync, statSync } from "node:fs";
import { join } from "node:path";

const FE_REGISTRY = new URL(
  "../../../../../artifacts/bow-down-visuals/src/lib/credit-costs.ts",
  import.meta.url,
);
const FE_SRC = new URL("../../../../../artifacts/bow-down-visuals/src", import.meta.url);
const RAIL_SRC = new URL("../generate/intro-outro-ffmpeg.ts", import.meta.url);

function registryCost(src: string, endpoint: string): number | null {
  const escaped = endpoint.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const m = src.match(new RegExp(`"${escaped}":\\s*\\{\\s*cost:\\s*(\\d+)`));
  return m ? Number(m[1]) : null;
}

function railCost(src: string): number | null {
  const m = src.match(
    /const\s+INTRO_OUTRO_COST\s*=\s*Number\(process\.env\["FFMPEG_INTRO_OUTRO_CREDITS"\]\)\s*\|\|\s*(\d+)/,
  );
  return m ? Number(m[1]) : null;
}

function walkFeSrcForEndpoint(dir: string, hits: string[]): void {
  for (const entry of readdirSync(dir)) {
    const full = join(dir, entry);
    const st = statSync(full);
    if (st.isDirectory()) {
      walkFeSrcForEndpoint(full, hits);
      continue;
    }
    // A caller can only live in source text — skip assets and binaries
    // so the walk stays well inside the suite's 15 s default timeout.
    if (!/\.(ts|tsx|js|jsx|mjs|cjs|json)$/.test(entry)) continue;
    // Test files are not shipped surfaces: a test may MENTION the
    // endpoint (Lane A's own A04 comment in composer-boost-fresh-read
    // documents the 332 -> 333 row) without any FE surface calling it.
    if (/\.test\.(ts|tsx|js|jsx|mjs|cjs)$/.test(entry)) continue;
    if (!st.isFile() || st.size > 2_000_000) continue;
    let text: string;
    try {
      text = readFileSync(full, "utf8");
    } catch {
      continue;
    }
    if (text.includes("/api/intro-outro") && !full.endsWith("lib/credit-costs.ts")) {
      hits.push(full);
    }
  }
}

describe("W9-A04 — /api/intro-outro registry row", () => {
  it("the registry row exists at 350 and equals the rail's live charge", () => {
    const registry = readFileSync(FE_REGISTRY, "utf8");
    expect(registryCost(registry, "/api/intro-outro")).toBe(350);
    const rail = readFileSync(RAIL_SRC, "utf8");
    expect(railCost(rail)).toBe(350);
    expect(registryCost(registry, "/api/intro-outro")).toBe(railCost(rail));
  });

  it("the registry grows by exactly one row: 332 -> 333", () => {
    const registry = readFileSync(FE_REGISTRY, "utf8");
    const rows = registry.match(/^  "\/api\//gm) ?? [];
    expect(rows.length).toBe(333);
  });

  it("the Seedance /api/generate-intro-outro row is untouched at 750", () => {
    const registry = readFileSync(FE_REGISTRY, "utf8");
    expect(registryCost(registry, "/api/generate-intro-outro")).toBe(750);
  });

  it("no FE surface calls /api/intro-outro yet — the route's fate is still open", { timeout: 60_000 }, () => {
    const hits: string[] = [];
    walkFeSrcForEndpoint(FE_SRC.pathname, hits);
    expect(hits).toEqual([]);
  });
});
