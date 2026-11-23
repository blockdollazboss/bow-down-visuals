/**
 * Source-contract pins for Stack 50 Wave 8 Lane B (World parity
 * docks): the five 2D sub-features that never crossed over are
 * mounted in-World, whole where the 2D surface is a self-contained
 * component, and every charge rides the components' own
 * confirmedFetch — the same CreditConfirm treatment as 2D. If a
 * future edit unmounts a dock or swaps in a raw fetch, this file
 * turns red before the World drifts from the pages.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

const FE = join(__dirname, "..", "..", "..");

function read(rel: string): string {
  return readFileSync(join(FE, rel), "utf8");
}

const analyticsDesk = read("components/world/native/AnalyticsDesk.tsx");
const audioDesk = read("components/world/native/AudioDesk.tsx");

describe("W8-B01 — Audience Room docked in the World Analytics desk", () => {
  it("mounts the 2D panel whole in the Analytics desk", () => {
    expect(analyticsDesk).toContain(
      'import { AudienceRoomPanel } from "@/components/analytics-hub/AudienceRoomPanel";',
    );
    expect(analyticsDesk).toContain('data-testid="world-analytics-desk-audience-room"');
    expect(analyticsDesk).toContain("<AudienceRoomPanel />");
  });

  it("the panel's free read rides inside the component (never forked)", () => {
    const panel = read("components/analytics-hub/AudienceRoomPanel.tsx");
    expect(panel).toContain("AUDIENCE_ROOM_PATH");
    const seam = read("lib/upg-fans.ts");
    expect(seam).toContain("/api/audience-room");
  });
});

describe("W8-B02 — Milestone Tracker + Retention strip docked in the World Analytics desk", () => {
  it("mounts both 2D panels whole in the Analytics desk", () => {
    expect(analyticsDesk).toContain(
      'import MilestoneTracker from "@/components/analytics-hub/MilestoneTracker";',
    );
    expect(analyticsDesk).toContain('data-testid="world-analytics-desk-milestones"');
    expect(analyticsDesk).toContain("<MilestoneTracker />");
    expect(analyticsDesk).toContain(
      'import { RetentionPanel } from "@/components/trust/TrustPanels";',
    );
    expect(analyticsDesk).toContain('data-testid="world-analytics-desk-retention"');
    expect(analyticsDesk).toContain("<RetentionPanel />");
  });

  it("the panels' free rails ride inside the components", () => {
    const tracker = read("components/analytics-hub/MilestoneTracker.tsx");
    expect(tracker).toContain("/api/milestones/log");
    expect(tracker).toContain("/api/milestones/import-csv");
    const trust = read("components/trust/TrustPanels.tsx");
    expect(trust).toContain("/api/analytics/videos/");
    expect(trust).toContain("/retention");
  });
});

describe("W8-B03 — Content ID Monitor docked in the World Analytics desk", () => {
  it("mounts the 2D panel whole in the Analytics desk", () => {
    expect(analyticsDesk).toContain(
      'import ContentIdMonitor from "@/components/analytics-hub/ContentIdMonitor";',
    );
    expect(analyticsDesk).toContain('data-testid="world-analytics-desk-content-id"');
    expect(analyticsDesk).toContain("<ContentIdMonitor />");
  });

  it("the panel's free rails ride inside the component", () => {
    const panel = read("components/analytics-hub/ContentIdMonitor.tsx");
    expect(panel).toContain("/api/content-id/optins");
    expect(panel).toContain("/api/content-id/detections");
    expect(panel).toContain("/api/money");
  });
});

describe("W8-B04 — Podcast Multiply docked against the World podcast bench result", () => {
  it("mounts the 2D panel whole against the bench's finished-episode result", () => {
    expect(audioDesk).toContain(
      'import { PodcastMultiplyPanel } from "@/components/audio-studio/PodcastMultiplyPanel";',
    );
    expect(audioDesk).toContain('data-testid="world-audio-podcast-multiply"');
    expect(audioDesk).toContain('benchId === "podcast" && result.urls.length > 0');
    expect(audioDesk).toContain("episodeAudioUrl={result.urls[0]!.url}");
    expect(audioDesk).toContain("transcript={script}");
  });

  it("the kit charge rides the panel's own confirmedFetch at the registry price", () => {
    const panel = read("components/audio-studio/PodcastMultiplyPanel.tsx");
    expect(panel).toContain("confirmedFetch");
    expect(panel).toContain("/api/podcast/multiply");
    expect(panel).toContain("PODCAST_MULTIPLIER_COST = 300");
    const costs = read("lib/credit-costs.ts");
    expect(costs).toContain("/api/podcast/multiply");
  });
});

describe("W8-B05 — Podcast Publish docked under the World podcast bench", () => {
  it("mounts the 2D panel whole under the podcast bench", () => {
    expect(audioDesk).toContain(
      'import { PodcastPublishPanel } from "@/components/audio-studio/PodcastPublishPanel";',
    );
    expect(audioDesk).toContain('data-testid="world-audio-podcast-publish"');
    expect(audioDesk).toContain("<PodcastPublishPanel />");
  });

  it("the panel's free feed rails ride inside the component", () => {
    const panel = read("components/audio-studio/PodcastPublishPanel.tsx");
    expect(panel).toContain("/api/podcast-feed/me");
    expect(panel).toContain("/api/podcast-feed/me/settings");
  });
});
