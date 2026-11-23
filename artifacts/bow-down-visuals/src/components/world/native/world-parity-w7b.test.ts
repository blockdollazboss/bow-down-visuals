/**
 * Source-contract pins for Stack 50 Wave 7 Lane B (World parity
 * docks): the four 2D sub-features that never crossed over are
 * mounted in-World, whole where the 2D surface is a self-contained
 * component, and every charge rides the components' own
 * confirmedFetch / the desk's confirmed rails — the same
 * CreditConfirm treatment as 2D. If a future edit unmounts a
 * dock, swaps in a raw fetch, or drops a mode, this file turns
 * red before the World drifts from the pages.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

const FE = join(__dirname, "..", "..", "..");

function read(rel: string): string {
  return readFileSync(join(FE, rel), "utf8");
}

const audioDesk = read("components/world/native/AudioDesk.tsx");
const audioTabs = read("components/world/native/AudioDeskTabs.tsx");
const analyticsDesk = read("components/world/native/AnalyticsDesk.tsx");
const liveBenches = read("components/world/native/LiveBenches.tsx");
const liveSeam = read("lib/world/live-benches.ts");
const audioSeam = read("lib/world/audio-benches.ts");

describe("W7-B01 — Producer Tag Maker docked in the World Audio desk", () => {
  it("mounts the 2D component whole on its own desk tab", () => {
    expect(audioDesk).toContain(
      'import { ProducerTagMaker } from "@/components/producer-tag/ProducerTagMaker";',
    );
    expect(audioDesk).toContain('data-testid="world-audio-producer-tag"');
    expect(audioDesk).toContain("<ProducerTagMaker />");
    expect(audioDesk).toContain('tag: "producerTag.tabLabel"');
  });

  it("the maker's own rails ride along inside the component (never forked)", () => {
    const maker = read("components/producer-tag/ProducerTagMaker.tsx");
    const ownTag = read("components/producer-tag/YourOwnTag.tsx");
    expect(maker).toContain("confirmedFetch");
    expect(maker).toContain("/api/producer-tag");
    expect(maker).toContain("/api/producer-tag/vault-voice");
    expect(maker).toContain("<YourOwnTag");
    expect(ownTag).toContain("/api/producer-tag/mine");
    expect(ownTag).toContain("/api/producer-tag/draft");
    expect(ownTag).toContain("/api/producer-tag/approve");
    expect(ownTag).toContain("/api/producer-tag/settings");
  });
});

describe("W7-B02 — Song Rework docked per row in the World Library tab", () => {
  it("mounts the 2D panel as a per-row expansion with the row's source", () => {
    expect(audioTabs).toContain(
      'import { SongReworkPanel } from "@/components/SongReworkPanel";',
    );
    expect(audioTabs).toContain('data-testid="world-audio-library-rework"');
    expect(audioTabs).toContain('data-testid="world-audio-library-rework-panel"');
    expect(audioTabs).toContain("songId: row.id");
    expect(audioTabs).toContain("audioUrl: row.audioUrl");
  });

  it("the panel's priced rails ride its own confirmedFetch", () => {
    const panel = read("components/SongReworkPanel.tsx");
    expect(panel).toContain("confirmedFetch");
    expect(panel).toContain("/api/song-remix");
    expect(panel).toContain("/api/song-replace-section");
  });
});

describe("W7-B03 — Fan Decoder docked in the World Analytics desk", () => {
  it("mounts the 2D section whole in the Analytics desk", () => {
    expect(analyticsDesk).toContain(
      'import FanDecoderSection from "@/components/analytics-hub/FanDecoderSection";',
    );
    expect(analyticsDesk).toContain('data-testid="world-analytics-desk-fan-decoder"');
    expect(analyticsDesk).toContain("<FanDecoderSection />");
  });

  it("the section's decode rail rides its own confirmedFetch", () => {
    const section = read("components/analytics-hub/FanDecoderSection.tsx");
    expect(section).toContain("confirmedFetch");
    expect(section).toContain("/api/fan-decoder/decode");
  });
});

describe("W7-B04a — podcast video + dialogue modes in the World Audio desk", () => {
  it("the podcast bench offers all four modes, labelled from the 2D podcast.* keys", () => {
    expect(audioDesk).toContain('value: "video"');
    expect(audioDesk).toContain('value: "dialogue"');
    expect(audioDesk).toContain('t("podcast.modes.videoLabel")');
    expect(audioDesk).toContain('t("podcast.modes.dialogueLabel")');
    expect(audioDesk).toContain('data-testid="world-audio-podcast-video"');
    expect(audioDesk).toContain('data-testid="world-audio-podcast-dialogue"');
  });

  it("dialogue rides its own confirmed rail + status read, with per-speaker voices", () => {
    expect(audioSeam).toContain('export const PODCAST_DIALOGUE_PATH = "/api/podcast/dialogue"');
    expect(audioSeam).toContain(
      'export const PODCAST_DIALOGUE_STATUS_PATH = "/api/podcast/dialogue/status"',
    );
    expect(audioSeam).toContain("buildPodcastDialoguePayload");
    expect(audioDesk).toContain("confirmedFetch(PODCAST_DIALOGUE_PATH");
    expect(audioDesk).toContain("parseDialogueSpeakers");
    expect(audioDesk).toContain("estimateDialogueCost");
    expect(audioDesk).toContain("PODCAST_DIALOGUE_STATUS_PATH");
  });

  it("video mode generates from a media URL on the generate rail", () => {
    expect(audioSeam).toContain("videoUrl: input.videoUrl?.trim() || undefined");
    expect(audioDesk).toContain('podMode === "video"');
  });
});

describe("W7-B04b — Guest Questions chain under the World bench result", () => {
  it("the seam carries the three chain rails at registry prices", () => {
    expect(liveSeam).toContain('export const PODCAST_INTRO_PATH = "/api/podcast-intro"');
    expect(liveSeam).toContain('export const SHOW_NOTES_PATH = "/api/show-notes"');
    expect(liveSeam).toContain('export const AUDIOGRAM_PATH = "/api/audiogram"');
    expect(liveSeam).toContain("buildPodcastIntroPayload");
    expect(liveSeam).toContain("buildShowNotesPayload");
    expect(liveSeam).toContain("buildAudiogramPayload");
  });

  it("every chain charge rides confirmedFetch in the bench", () => {
    expect(liveBenches).toContain('data-testid="world-guest-questions-chain"');
    expect(liveBenches).toContain("confirmedFetch(PODCAST_INTRO_PATH");
    expect(liveBenches).toContain("confirmedFetch(SHOW_NOTES_PATH");
    expect(liveBenches).toContain("confirmedFetch(AUDIOGRAM_PATH");
    expect(liveBenches).toContain('data-testid="world-guest-chain-intro-run"');
    expect(liveBenches).toContain('data-testid="world-guest-chain-notes-run"');
    expect(liveBenches).toContain('data-testid="world-guest-chain-audiogram-run"');
  });
});
