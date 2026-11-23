/**
 * Source-contract pins for Stack 50 Wave 8 Lane B (World parity
 * docks): the docked 2D panels the Wave 8 census found inside the
 * scheduler, email-list, songs, distribute and promote surfaces are
 * mounted in-World, whole, and every charge rides the panels' own
 * confirmedFetch / confirmed rails — the same CreditConfirm
 * treatment as 2D. If a future edit unmounts a dock or drops a
 * panel, this file turns red before the World drifts from the pages.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

const FE = join(__dirname, "..", "..", "..");

function read(rel: string): string {
  return readFileSync(join(FE, rel), "utf8");
}

const schedulerDesk = read("components/world/native/SchedulerDesk.tsx");
const emailListDesk = read("components/world/native/EmailListDesk.tsx");
const audioTabs = read("components/world/native/AudioDeskTabs.tsx");
const releaseDesk = read("components/world/native/ReleaseDesk.tsx");
const stationPanel = read("components/world/StationPanel.tsx");
const beatsDesk = read("components/world/native/BeatsDesk.tsx");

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
