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
const FE = join(__dirname, "..", "..", "..");
const schedulerDesk = read("components/world/native/SchedulerDesk.tsx");
const emailListDesk = read("components/world/native/EmailListDesk.tsx");
const audioTabs = read("components/world/native/AudioDeskTabs.tsx");
const releaseDesk = read("components/world/native/ReleaseDesk.tsx");
const stationPanel = read("components/world/StationPanel.tsx");
const beatsDesk = read("components/world/native/BeatsDesk.tsx");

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

describe("W8-B06 — Evergreen + Vault Drip docked in the World Scheduler desk", () => {
  it("mounts both 2D scheduler tab panels whole", () => {
    expect(schedulerDesk).toContain(
      'import EvergreenPanel from "@/components/scheduler/EvergreenPanel";',
    );
    expect(schedulerDesk).toContain(
      'import VaultDripSection from "@/components/scheduler/VaultDripSection";',
    );
    expect(schedulerDesk).toContain('data-testid="world-scheduler-evergreen"');
    expect(schedulerDesk).toContain("<EvergreenPanel />");
    expect(schedulerDesk).toContain('data-testid="world-scheduler-vault-drip"');
    expect(schedulerDesk).toContain("<VaultDripSection />");
  });

  it("the panels' own free rails ride along inside them (never forked)", () => {
    const evergreen = read("components/scheduler/EvergreenPanel.tsx");
    const evergreenLib = read("lib/evergreen.ts");
    const drip = read("components/scheduler/VaultDripSection.tsx");
    expect(evergreen).toContain("EVERGREEN_PATHS");
    expect(evergreenLib).toContain("/api/evergreen/proposals");
    expect(evergreenLib).toContain("/api/evergreen/candidates");
    expect(drip).toContain("confirmedFetch");
    expect(drip).toContain("/api/scheduler/posts");
  });
});

describe("W8-B07 — Fan Segments docked in the World Email List desk", () => {
  it("mounts the 2D panel whole where the read-only readout sat", () => {
    expect(emailListDesk).toContain(
      'import FanSegmentsPanel from "@/components/FanSegmentsPanel";',
    );
    expect(emailListDesk).toContain('data-testid="world-email-list-fan-segments"');
    expect(emailListDesk).toContain("<FanSegmentsPanel />");
    expect(emailListDesk).not.toContain('data-testid="world-email-list-segments"');
  });

  it("the panel carries segment CRUD + preview + the campaign send", () => {
    const panel = read("components/FanSegmentsPanel.tsx");
    expect(panel).toContain("/api/email-list/fan-segments");
    expect(panel).toContain("/api/email-list/fan-segments/preview");
    expect(panel).toContain("/api/email-list/fan-segments/send");
  });
});

describe("W8-B08 — /songs panels docked in the World Audio desk Library tab", () => {
  it("mounts Open Verse under the library and Remix Chain + Sample Clearance per row", () => {
    expect(audioTabs).toContain(
      'import OpenVerseDesk from "@/components/songs/OpenVerseDesk";',
    );
    expect(audioTabs).toContain(
      'import { RemixChain } from "@/components/songs/RemixChain";',
    );
    expect(audioTabs).toContain(
      'import { SampleClearancePanel } from "@/components/sample-clearance/SampleClearancePanel";',
    );
    expect(audioTabs).toContain('data-testid="world-audio-library-open-verse"');
    expect(audioTabs).toContain("<OpenVerseDesk />");
    expect(audioTabs).toContain('data-testid="world-audio-library-chain"');
    expect(audioTabs).toContain(
      "<RemixChain songId={row.id} songTitle={row.title} songAudioUrl={row.audioUrl} />",
    );
    expect(audioTabs).toContain('data-testid="world-audio-library-clearance"');
    expect(audioTabs).toContain(
      "<SampleClearancePanel songId={row.id} getAccessToken={getAccessToken} isLight={isLight} />",
    );
  });

  it("the panels' own free rails ride along inside them", () => {
    const openVerse = read("components/songs/OpenVerseDesk.tsx");
    const remix = read("components/songs/RemixChain.tsx");
    const clearance = read("components/sample-clearance/SampleClearancePanel.tsx");
    expect(openVerse).toContain("/api/open-verse/open");
    expect(openVerse).toContain("/api/open-verse/mine");
    expect(remix).toContain("/api/wave9a/versions");
    expect(clearance).toContain("/api/sample-clearance/songs/");
    expect(clearance).toContain("/api/sample-clearance/declarations/");
  });
});

describe("W8-B09 — release-editor panels docked in the World Release desk detail", () => {
  it("mounts all four panels whole against the selected release", () => {
    expect(releaseDesk).toContain(
      'import { CatalogVaultPanel } from "@/components/distribute/CatalogVaultPanel";',
    );
    expect(releaseDesk).toContain(
      'import { DropDayKitPanel } from "@/components/distribute/DropDayKitPanel";',
    );
    expect(releaseDesk).toContain(
      'import { GlobalDropPanel } from "@/components/distribute/GlobalDropPanel";',
    );
    expect(releaseDesk).toContain(
      'import { SampleClearanceShipCheck } from "@/components/sample-clearance/SampleClearancePanel";',
    );
    expect(releaseDesk).toContain('data-testid="world-release-docked-panels"');
    expect(releaseDesk).toContain('data-testid="world-release-catalog-vault"');
    expect(releaseDesk).toContain("vaulted={vaultedIds.has(selected.id)}");
    expect(releaseDesk).toContain('data-testid="world-release-drop-day-kit"');
    expect(releaseDesk).toContain(
      "<DropDayKitPanel releaseId={selected.id} authFetch={deskAuthFetch} />",
    );
    expect(releaseDesk).toContain('data-testid="world-release-global-drop"');
    expect(releaseDesk).toContain(
      "<GlobalDropPanel releaseId={selected.id} authFetch={deskAuthFetch} />",
    );
    expect(releaseDesk).toContain('data-testid="world-release-clearance-ship-check"');
    expect(releaseDesk).toContain("songId={selected.songId}");
  });

  it("the paid vault purchase rides the panel's own confirmedFetch at the registry rail", () => {
    const vault = read("components/distribute/CatalogVaultPanel.tsx");
    const kit = read("components/distribute/DropDayKitPanel.tsx");
    const drop = read("components/distribute/GlobalDropPanel.tsx");
    const clearance = read("components/sample-clearance/SampleClearancePanel.tsx");
    expect(vault).toContain("confirmedFetch");
    expect(vault).toContain("/api/catalog-vault/vault");
    expect(kit).toContain("/api/drop-day-kits");
    expect(drop).toContain("/api/global-drop");
    expect(clearance).toContain("/api/sample-clearance/releases/");
    expect(clearance).toContain("pre-ship");
  });
});

describe("W8-B10 — Promote panels docked in the Promote Room stack", () => {
  it("lazy-mounts all four panels whole as DeskDoors beside Unlock Gates", () => {
    for (const [file, name, testid] of [
      ["ResultsWallPanel", "ResultsWallPanel", "world-promote-results-wall"],
      ["ViralSpikeKitPanel", "ViralSpikeKitPanel", "world-promote-viral-spike-kit"],
      ["WidgetsDeskPanel", "WidgetsDeskPanel", "world-promote-widgets-desk"],
      ["StreamOverlaysPanel", "StreamOverlaysPanel", "world-promote-stream-overlays"],
    ] as const) {
      expect(stationPanel).toContain(
        `import("@/components/promote/${file}").then((m) => ({ default: m.${name} }))`,
      );
      expect(stationPanel).toContain(`data-testid="${testid}"`);
      expect(stationPanel).toContain(`<${name} />`);
    }
  });

  it("the panels' own rails ride along inside them", () => {
    expect(read("components/promote/ResultsWallPanel.tsx")).toContain("/api/results-wall");
    expect(read("components/promote/ViralSpikeKitPanel.tsx")).toContain("/api/viral-spike-kits");
    expect(read("components/promote/WidgetsDeskPanel.tsx")).toContain("/api/embed/mine");
    const overlays = read("components/promote/StreamOverlaysPanel.tsx");
    expect(overlays).toContain("/api/overlay/test-alert");
    expect(overlays).toContain("/api/overlay/token/reset");
  });
});

describe("W8-B11 — Loop Exchange + Sound Fit docked in the Beats browse tab and Audio sounds area", () => {
  it("mounts both panels whole in the Beats desk browse tab", () => {
    expect(beatsDesk).toContain(
      'import LoopExchangePanel from "@/components/loop-exchange/LoopExchangePanel";',
    );
    expect(beatsDesk).toContain(
      'import SoundFitPanel from "@/components/sound-fit/SoundFitPanel";',
    );
    expect(beatsDesk).toContain('data-testid="world-beats-loop-exchange"');
    expect(beatsDesk).toContain("<LoopExchangePanel />");
    expect(beatsDesk).toContain('data-testid="world-beats-sound-fit"');
    expect(beatsDesk).toContain("<SoundFitPanel />");
  });

  it("mounts both panels whole in the Audio desk sounds area", () => {
    expect(audioTabs).toContain('data-testid="world-audio-sounds-sound-fit"');
    expect(audioTabs).toContain('data-testid="world-audio-sounds-loop-exchange"');
  });

  it("the panels' own rails ride along inside them", () => {
    const loops = read("components/loop-exchange/LoopExchangePanel.tsx");
    const fit = read("components/sound-fit/SoundFitPanel.tsx");
    expect(loops).toContain("/api/loop-exchange/loops");
    expect(loops).toContain("/api/loop-exchange/mine");
    expect(loops).toContain("/api/loop-exchange/builds/");
    expect(fit).toContain("/api/sound-fit/");
  });
});
