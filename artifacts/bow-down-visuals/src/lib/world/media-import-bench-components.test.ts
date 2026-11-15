/**
 * media-import-bench-components — Stack-50 world-tools
 * (census item 6) source-contract pins. The bench must stack
 * at the My Studio board right after the Auto-Clipper desk
 * as an ({ isLight }) bench, run the import through
 * confirmedFetch at the page's own 200 figure, keep the
 * page's rights framing + per-import rights gate, poll the
 * server-owned job at the page's cadence, and land the
 * finished file in the hub project.
 */
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const read = (rel: string) => readFileSync(new URL(rel, import.meta.url), "utf8");
const bench = read("../../components/world/native/MediaImportBench.tsx");
const panel = read("../../components/world/StationPanel.tsx");

describe("the bench shape + the My Studio board mount", () => {
  it("is a named ({ isLight }) bench rooted at its testid", () => {
    expect(bench).toContain("export function MediaImportBench({ isLight }: { isLight: boolean })");
    expect(bench).toContain('data-testid="world-media-import-bench"');
  });

  it("StationPanel stacks it at the my-studio board behind a DeskDoor, after the clipper", () => {
    expect(panel).toContain('const MediaImportBench = lazy(() => import("@/components/world/native/MediaImportBench")');
    expect(panel).toContain("<MediaImportBench isLight={isLight} />");
    expect(panel).toContain('resetKey={`${station.id}:media-import`}');
    expect(panel.indexOf("<MediaImportBench")).toBeGreaterThan(panel.indexOf("<AutoClipperDesk"));
  });
});

describe("the confirmed spend — the page's own figure", () => {
  it("the import runs through confirmedFetch at the page's 200 via overrideCost", () => {
    expect(bench).toContain("confirmedFetch(WORLD_IMPORT_PATH, {");
    expect(bench).toContain("overrideCost: WORLD_IMPORT_COST");
    expect(bench).toContain("overrideFeature: WORLD_IMPORT_FEATURE");
    expect(bench).toContain("buildImportBody({ url, format, rightsConfirmed })");
    expect(bench).toContain('t("importPage.importButton", { cost: WORLD_IMPORT_COST })');
  });

  it("declining the confirmation sends nothing; a 402 is the page's out-of-Bucs state", () => {
    expect(bench).toContain("if (!res) {");
    expect(bench).toContain('setStatus("idle");');
    expect(bench).toContain("res.status === 402");
    expect(bench).toContain("<OutOfCredits />");
  });
});

describe("the page's own flow, kept whole", () => {
  it("the rights framing stands up front and the per-import gate arms the button", () => {
    expect(bench).toContain('t("importPage.rightsTitle")');
    expect(bench).toContain('t("importPage.rightsBody")');
    expect(bench).toContain('t("importPage.confirmEmphasis")');
    expect(bench).toContain("disabled={!urlValid || !rightsConfirmed || !user}");
    expect(bench).toContain("importUrlLooksValid(url)");
  });

  it("both formats ride the page's own cards and words", () => {
    expect(bench).toContain('"importPage.formatVideo"');
    expect(bench).toContain('"importPage.formatAudio"');
    expect(bench).toContain("WORLD_IMPORT_PLATFORMS.join(");
  });

  it("the job polls the page's rail at the page's cadence; failure refunds in the page's words", () => {
    expect(bench).toContain("worldImportJobPath(jobId)");
    expect(bench).toContain("WORLD_IMPORT_POLL_MS");
    expect(bench).toContain("parseImportJob(data)");
    expect(bench).toContain('t("importPage.importFailedRefunded", { cost: WORLD_IMPORT_COST })');
    expect(bench).toContain('t("importPage.progressNote")');
  });

  it("the finished file plays here and flows into the hub project as the page's asset", () => {
    expect(bench).toContain('detail: "Media importer"');
    expect(bench).toContain('job.mediaType === "audio" ? "song" : "video"');
    expect(bench).toContain("formatImportBytes(fileSize, t)");
    expect(bench).toContain('t("worldMediaImportBench.inLibraryNote")');
    expect(bench).toContain('t("importPage.download")');
  });

  it("no 2D next-step links — the bench never bounces the member out of the room", () => {
    expect(bench).not.toContain("/audio-studio?tab=stems");
    expect(bench).not.toContain("/video-editor");
    expect(bench).not.toContain("/my-clips");
    expect(bench).not.toContain("wouter");
  });
});

describe("light/dark parity — theme-switched surfaces", () => {
  it("the bench branches its surfaces on isLight", () => {
    expect(bench).toContain('isLight ? "text-[#6B5B36]" : "text-white/50"');
    expect(bench).toContain('isLight ? "border-[#C9A84C]/40 bg-white/50" : "border-white/10 bg-white/5"');
  });
});
