/**
 * Wiring pins for fan call-ins (Video Calls Phase 2): the fan panel
 * is docked on the live watch surface, the queue panel is docked in
 * the go-live broadcast tab beside the (different) guest-invite
 * rail, both ride the Phase-1 peer + the call-in API client, and no
 * surface in the flow carries a price or a credits door.
 */
import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";

const SRC = join(__dirname, "..");
const read = (rel: string) => readFileSync(join(SRC, rel), "utf8");

describe("call-in surfaces are docked, not standalone", () => {
  it("the watch page docks the fan panel in its own boundary", () => {
    const page = read("pages/live-watch.tsx");
    expect(page).toContain('name="live-watch-call-in"');
    expect(page).toContain("<CallInPanel");
    expect(page).toContain('from "@/components/live/CallInPanel"');
  });
  it("the go-live broadcast tab docks the queue panel beside GuestPanel", () => {
    const page = read("pages/go-live.tsx");
    expect(page).toContain('name="go-live-callin-queue"');
    expect(page).toContain("<CallInQueuePanel");
    expect(page).toContain("<GuestPanel");
  });
});

describe("both panels ride the Phase-1 rails", () => {
  it("fan + host media go through VideoCallPeer and the call.signal frame shape", () => {
    for (const rel of ["components/live/CallInPanel.tsx", "components/go-live/CallInQueuePanel.tsx"]) {
      const src = read(rel);
      expect(src).toContain("VideoCallPeer");
      expect(src).toContain("buildSignalFrame");
      expect(src).toContain("buildCallInWsUrl");
      expect(src).toContain("liveCallIns.");
    }
  });
  it("the fan is the caller, the host is the callee", () => {
    expect(read("components/live/CallInPanel.tsx")).toContain("startOutgoing");
    expect(read("components/go-live/CallInQueuePanel.tsx")).toContain("acceptIncoming");
  });
  it("the API client speaks to the call-ins routes only", () => {
    const api = read("lib/go-live/callin-api.ts");
    expect(api).toContain("/call-ins");
    expect(api).toContain("/call-in-config");
    expect(api).toContain("/mine");
  });
});

describe("the flow is free and provider-free in copy", () => {
  it("no credits, prices or provider names anywhere in the new surfaces", () => {
    for (const rel of [
      "components/live/CallInPanel.tsx",
      "components/go-live/CallInQueuePanel.tsx",
      "lib/live-callin.ts",
      "lib/go-live/callin-api.ts",
    ]) {
      const src = read(rel).toLowerCase();
      expect(src).not.toMatch(/twilio|agora|daily\.co|100 ?vb|visual bucs|credit_cost|price_vb/);
    }
    const en = JSON.parse(read("locales/en.json")) as Record<string, Record<string, string>>;
    const ns = en["liveCallIns"]!;
    expect(ns["freeBadge"]).toContain("no credits");
    for (const v of Object.values(ns)) {
      expect(v.toLowerCase()).not.toMatch(/twilio|agora|stripe|paypal/);
    }
  });
  it("all ten catalogs carry the full liveCallIns namespace", () => {
    const en = JSON.parse(read("locales/en.json")) as Record<string, Record<string, string>>;
    const keys = Object.keys(en["liveCallIns"]!).sort();
    expect(keys.length).toBeGreaterThan(30);
    for (const lang of ["ar", "de", "es", "fr", "hi", "it", "ja", "ko", "pt"]) {
      const cat = JSON.parse(read(`locales/${lang}.json`)) as Record<string, Record<string, string>>;
      expect(Object.keys(cat["liveCallIns"]!).sort(), lang).toEqual(keys);
      for (const v of Object.values(cat["liveCallIns"]!)) expect(v.trim().length).toBeGreaterThan(0);
    }
  });
});
