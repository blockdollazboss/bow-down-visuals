/**
 * promo-clip-bench-components — Stack-50 world-tools
 * (census item 4) source-contract pins. The bench must stack
 * in the Promote Room as an ({ isLight }) bench, run the
 * generation through callGenerateApi over confirmedFetch
 * (the registry's 100 confirmed before anything is sent),
 * keep both of the page's modes whole — project extraction,
 * clip picks, the vault, the font instruction — and land the
 * finished plan in the hub project.
 */
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const read = (rel: string) => readFileSync(new URL(rel, import.meta.url), "utf8");
const bench = read("../../components/world/native/PromoClipBench.tsx");
const panel = read("../../components/world/StationPanel.tsx");

describe("the bench shape + the Promote Room mount", () => {
  it("is a named ({ isLight }) bench rooted at its testid", () => {
    expect(bench).toContain("export function PromoClipBench({ isLight }: { isLight: boolean })");
    expect(bench).toContain('data-testid="world-promo-clip-bench"');
  });

  it("StationPanel stacks it in the promote-room behind a DeskDoor", () => {
    expect(panel).toContain('const PromoClipBench = lazy(() => import("@/components/world/native/PromoClipBench")');
    expect(panel).toContain("<PromoClipBench isLight={isLight} />");
    expect(panel).toContain('resetKey={`${station.id}:promo-clip`}');
  });
});

describe("the confirmed spend — the page's own seam", () => {
  it("generation runs callGenerateApi over confirmedFetch on the rail", () => {
    expect(bench).toContain("callGenerateApi(WORLD_PROMO_PATH, body, token, confirmedFetch)");
    expect(bench).toContain("if (!res) {");
  });

  it("both modes build their bodies through the seam's page-verbatim builders", () => {
    expect(bench).toContain("buildProjectPromoBody({");
    expect(bench).toContain("buildScratchPromoBody({ values: scratch, font: promoFont, artistVault: loadedVault })");
  });

  it("the out-of-Bucs answer is the page's own state", () => {
    expect(bench).toContain('msg === "out_of_credits"');
    expect(bench).toContain("<OutOfCredits />");
    expect(bench).toContain('t("promo-clip.costNote")');
  });
});

describe("the page's own flow, kept whole", () => {
  it("both modes are offered, with the page's mode cards and change-mode door", () => {
    expect(bench).toContain('t("promo-clip.modes.fromProject.title")');
    expect(bench).toContain('t("promo-clip.modes.fromScratch.title")');
    expect(bench).toContain('t("promo-clip.changeMode")');
  });

  it("the project load keeps its honest states — loading, error + retry, true empty", () => {
    expect(bench).toContain('data-testid="world-promo-projects-error"');
    expect(bench).toContain('t("promo-clip.projectsLoadError")');
    expect(bench).toContain('t("promo-clip.noProjects")');
    expect(bench).toContain("parsePromoProjects(await res.json().catch(() => null))");
  });

  it("project picks ride the seam's extraction — lyrics, clips, search", () => {
    expect(bench).toContain("extractPromoLyrics(selectedProject)");
    expect(bench).toContain("getPromoClips(selectedProject)");
    expect(bench).toContain("filterPromoProjects(projects, projectSearch)");
    expect(bench).toContain("selectedClipIds");
  });

  it("the scratch mode carries the page's vault selector + font picker", () => {
    expect(bench).toContain("<ArtistVaultSelector");
    expect(bench).toContain("setLoadedVault(vault)");
    expect(bench).toContain("<CreatorFontPicker");
    expect(bench).toContain("PROMO_DEFAULT_FONT");
  });

  it("the hook is required in scratch mode, with the page's own words", () => {
    expect(bench).toContain('t("promo-clip.form.hookRequired")');
    expect(bench).toContain("setHookError(true)");
  });

  it("the finished pack renders its sections here and the plan lands in the hub project", () => {
    expect(bench).toContain('data-testid="world-promo-result"');
    expect(bench).toContain("Object.entries(result.sections)");
    expect(bench).toContain('detail: "Promo Clip Maker"');
    expect(bench).toContain('kind: "script"');
    expect(bench).toContain('t("worldPromoClipBench.planSaved")');
  });
});

describe("light/dark parity — theme-switched surfaces", () => {
  it("the bench branches its surfaces on isLight", () => {
    expect(bench).toContain('isLight ? "text-[#6B5B36]" : "text-white/50"');
    expect(bench).toContain('isLight ? "border-[#C9A84C]/40 bg-white/50" : "border-white/10 bg-white/5"');
  });
});
