import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import {
  FREE_TOOLS_DOORS_FALLBACK,
  FREE_TOOLS_USAGE_PATH,
  buildFreeCheckPayload,
  freeToolsCheckPath,
  freeToolsPlatforms,
  parseFreeCheckOutcome,
  parseFreeToolsDoors,
  parseFreeToolsState,
} from "./free-tools-guest";
import { PALACE_STATIONS, STATION_BY_ID } from "./stations";
import { resolveStationPanel } from "./station-panel";

/* ─── S50 W2-16 — the Hook Desk's guest tier ────────────────────────
   The guest tier on the Hook Desk must ride the SAME server rail
   the 2D /free-tools page rides (lead-magnet.ts: durable per-visitor
   daily cap of 3, one shared pool, 429 free_cap_reached with the
   sign-up door in the body) — never a second, in-world counter. */

const read = (rel: string) => readFileSync(new URL(rel, import.meta.url), "utf8");

describe("free-tools guest tier — the rail is the 2D page's rail", () => {
  it("the endpoints are the lead-magnet rail's exact paths", () => {
    expect(FREE_TOOLS_USAGE_PATH).toBe("/api/free-tools/usage");
    expect(freeToolsCheckPath("hook")).toBe("/api/free-tools/hook-check");
    expect(freeToolsCheckPath("title")).toBe("/api/free-tools/title-check");
  });

  it("the server rail itself carries those routes and the durable cap (cross-check)", () => {
    const rail = read("../../../../api-server/src/routes/lead-magnet.ts");
    expect(rail).toContain('"/free-tools/usage"');
    expect(rail).toContain('"/free-tools/hook-check"');
    expect(rail).toContain('"/free-tools/title-check"');
    expect(rail).toContain("FREE_LEAD_MAGNET_DAILY_CAP");
    expect(rail).toContain("getLeadMagnetUsageStore");
    expect(rail).toContain('"free_cap_reached"');
  });

  it("payloads match the rail's zod shapes (transcript for hooks, title for titles)", () => {
    expect(buildFreeCheckPayload("hook", "my opening line", "tiktok")).toEqual({
      transcript: "my opening line",
      platform: "tiktok",
    });
    expect(buildFreeCheckPayload("title", "My Title", "youtube")).toEqual({
      title: "My Title",
      platform: "youtube",
    });
  });

  it("platform lists are the route enums, verbatim", () => {
    expect(freeToolsPlatforms("hook")).toEqual(["tiktok", "instagram", "youtube", "x"]);
    expect(freeToolsPlatforms("title")).toEqual(["youtube", "tiktok", "instagram"]);
  });

  it("the fallback doors are the rail's own signup/login paths", () => {
    const rail = read("../../../../api-server/src/routes/lead-magnet.ts");
    expect(rail).toContain(`"${FREE_TOOLS_DOORS_FALLBACK.signupPath}"`);
    expect(rail).toContain(`"${FREE_TOOLS_DOORS_FALLBACK.loginPath}"`);
  });
});

describe("free-tools guest tier — wire parsing mirrors the 2D page", () => {
  it("parses the usage state; refuses a stateless wire", () => {
    expect(parseFreeToolsState({ free: { used: 1, cap: 3, remaining: 2 } })).toEqual({
      used: 1,
      cap: 3,
      remaining: 2,
    });
    expect(parseFreeToolsState({})).toBeNull();
    expect(parseFreeToolsState(null)).toBeNull();
    expect(parseFreeToolsState({ free: { used: 1 } })).toBeNull();
  });

  it("a 429 free_cap_reached is the cap door — with the rail's doors and state", () => {
    const out = parseFreeCheckOutcome(429, {
      error: "free_cap_reached",
      free: { used: 3, cap: 3, remaining: 0 },
      signupPath: "/signup?next=/analytics-hub",
      loginPath: "/login?next=/analytics-hub",
    });
    expect(out.kind).toBe("capped");
    if (out.kind === "capped") {
      expect(out.free).toEqual({ used: 3, cap: 3, remaining: 0 });
      expect(out.doors.signupPath).toBe("/signup?next=/analytics-hub");
    }
    /* A 429 that is NOT the cap answer is a plain failure. */
    expect(parseFreeCheckOutcome(429, { error: "rate_limited" }).kind).toBe("failed");
  });

  it("400 is invalid input; a 200 without analysis is a failure", () => {
    expect(parseFreeCheckOutcome(400, { error: "invalid" }).kind).toBe("invalid");
    expect(parseFreeCheckOutcome(200, {}).kind).toBe("failed");
    expect(parseFreeCheckOutcome(500, { analysis: {} }).kind).toBe("failed");
  });

  it("a good answer parses scores with honest zero defaults", () => {
    const out = parseFreeCheckOutcome(200, {
      free: { used: 1, cap: 3, remaining: 2 },
      analysis: {
        curiosityGap: 8,
        patternInterrupt: 6,
        clarity: 9,
        overallScore: 7,
        verdict: "Strong open.",
        weaknesses: ["Slow first line"],
        tips: ["Lead with the result"],
      },
    });
    expect(out.kind).toBe("ok");
    if (out.kind === "ok") {
      expect(out.analysis.scores.curiosityGap).toBe(8);
      expect(out.analysis.scores.specificity).toBe(0);
      expect(out.analysis.overallScore).toBe(7);
      expect(out.analysis.weaknesses).toEqual(["Slow first line"]);
      expect(out.free?.remaining).toBe(2);
    }
  });

  it("doors fall back to the rail's constants when the wire omits them", () => {
    expect(parseFreeToolsDoors({})).toEqual(FREE_TOOLS_DOORS_FALLBACK);
    expect(parseFreeToolsDoors({ signupPath: "/signup?next=/world" }).signupPath).toBe("/signup?next=/world");
  });
});

describe("free-tools guest tier — station wiring", () => {
  it("the Hook Desk carries the free-tools guest tier and stays members-only", () => {
    const desk = STATION_BY_ID.get("hook-desk")!;
    expect(desk.membersOnly).toBe(true);
    expect(desk.guestTier).toBe("free-tools");
    /* It is the ONLY station carrying a guest tier today. */
    expect(PALACE_STATIONS.filter((s) => s.guestTier).map((s) => s.id)).toEqual(["hook-desk"]);
  });

  it("guests resolve to the tier at the Hook Desk; members resolve to the member desk", () => {
    const desk = STATION_BY_ID.get("hook-desk")!;
    const guest = resolveStationPanel(desk, true);
    expect(guest.type).toBe("guest-tier");
    if (guest.type === "guest-tier") expect(guest.tier).toBe("free-tools");
    expect(resolveStationPanel(desk, false).type).toBe("native");
  });

  it("the panel host renders the guest desk for the guest-tier resolution", () => {
    const host = read("../../components/world/StationPanel.tsx");
    expect(host).toContain('case "guest-tier":');
    expect(host).toContain("FreeToolsGuestDesk");
  });

  it("the guest desk rides the seam and the page's own freeTools copy — no second counter", () => {
    const desk = read("../../components/world/native/FreeToolsGuestDesk.tsx");
    expect(desk).toContain("FREE_TOOLS_USAGE_PATH");
    expect(desk).toContain("freeToolsCheckPath");
    expect(desk).toContain("parseFreeCheckOutcome");
    expect(desk).toContain("freeTools.");
    expect(desk).toContain('data-testid="world-free-tools-cap-door"');
    /* No local daily counter may be invented in-world. */
    expect(desk).not.toMatch(/localStorage|sessionStorage/);
  });
});
