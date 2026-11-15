/**
 * translator-bench-components — Stack-50 world-tools
 * (census item 3) source-contract pins. The bench must stack
 * at the Video Desk as an ({ isLight }) bench, run the
 * translate through confirmedFetch at the page's own
 * estimate with the registry's feature words, reuse the
 * page's lib whole (languages, estimate inputs, voice rule),
 * poll the page's job rail, and keep the page's honest
 * voice-load states.
 */
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const read = (rel: string) => readFileSync(new URL(rel, import.meta.url), "utf8");
const bench = read("../../components/world/native/TranslatorBench.tsx");
const panel = read("../../components/world/StationPanel.tsx");

describe("the bench shape + the Video Desk mount", () => {
  it("is a named ({ isLight }) bench rooted at its testid", () => {
    expect(bench).toContain("export function TranslatorBench({ isLight }: { isLight: boolean })");
    expect(bench).toContain('data-testid="world-translator-bench"');
  });

  it("StationPanel stacks it at the video-desk behind a DeskDoor", () => {
    expect(panel).toContain('const TranslatorBench = lazy(() => import("@/components/world/native/TranslatorBench")');
    expect(panel).toContain("<TranslatorBench isLight={isLight} />");
    expect(panel).toContain('resetKey={`${station.id}:translator`}');
  });
});

describe("the confirmed spend — the page's estimate at the page's price", () => {
  it("the translate runs through confirmedFetch with the estimate + registry feature", () => {
    expect(bench).toContain("confirmedFetch(WORLD_TRANSLATOR_PATH, {");
    expect(bench).toContain("overrideCost: estimate.credits");
    expect(bench).toContain("overrideFeature: WORLD_TRANSLATOR_FEATURE");
  });

  it("the estimate is the seam's quote over the page's own inputs", () => {
    expect(bench).toContain("translatorQuote(durationSec, selectedLangs.length)");
    expect(bench).toContain("TRANSLATOR_MAX_BYTES");
    expect(bench).toContain("TRANSLATOR_MAX_LANGUAGES");
  });

  it("a declined confirmation sends nothing — the null return is handled", () => {
    expect(bench).toContain("if (!res) {");
    expect(bench).toContain("setTranslating(false);");
  });

  it("the 402 carries the page's out-of-Bucs state", () => {
    expect(bench).toContain("res.status === 402");
    expect(bench).toContain("<OutOfCredits />");
    expect(bench).toContain('t("translate.outOfCreditsMessage")');
  });
});

describe("the page's own flow, kept whole", () => {
  it("voices open on the creator's own voice via the page's helper, with honest load states", () => {
    expect(bench).toContain("pickDefaultVoiceId(list, activeArtist?.voice_id)");
    expect(bench).toContain('data-testid="world-translator-voices-error"');
    expect(bench).toContain('t("translate.voicesLoadError")');
    expect(bench).toContain('t("translate.noVoices")');
  });

  it("the job polls the page's rail at the page's cadence and lands outputs in the hub project", () => {
    expect(bench).toContain("worldTranslatorJobPath(jobId)");
    expect(bench).toContain("JOB_POLL_MS");
    expect(bench).toContain("parseTranslatorJob(data)");
    expect(bench).toContain('detail: "Video translator"');
  });

  it("finished dubs and their free subtitle files download from inside the room", () => {
    expect(bench).toContain("download={`dubbed-${out.language}.mp4`}");
    expect(bench).toContain("download={`subtitles-${out.language}.srt`}");
    expect(bench).toContain("partitionTranslatorOutputs(job)");
  });

  it("the honesty note is the page's own constant", () => {
    expect(bench).toContain("HONESTY_NOTE");
  });
});

describe("light/dark parity — theme-switched surfaces", () => {
  it("the bench branches its surfaces on isLight", () => {
    expect(bench).toContain('isLight ? "text-[#6B5B36]" : "text-white/50"');
    expect(bench).toContain('isLight ? "border-[#C9A84C]/40 bg-white/50" : "border-white/10 bg-white/5"');
  });
});
