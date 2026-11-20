/**
 * Stack-50 world-confirm — census items 12, 13, 14: World charges
 * that skipped the CreditConfirm their 2D twins show.
 *
 * The house mechanism: `confirmedFetch` (hooks/use-confirmed-api)
 * resolves the price from lib/credit-costs.ts and shows the
 * CreditConfirm popup before spending; it returns null when the
 * member cancels, and every caller treats that null as a silent
 * no-op. A priced rail posted with plain fetch() charged with no
 * confirmation at all. Three World desks were the exceptions:
 *
 * - Item 12 — SongDeskTabs: Mashup (400), Hum-to-Song generate
 *   (500) and Inspo generate (200) posted plain fetch. Their twins
 *   (SongMashup.tsx, HumToSong.tsx, InspoTab.tsx) all confirm.
 *   Hum ANALYZE rides the same endpoint as generate, so it mirrors
 *   the twin's exact shape: confirmedFetch with skipConfirm (the
 *   analysis itself is free — no credit prompt). Inspo ANALYZE is
 *   registry-priced 0 and stays a plain fetch, as does Inspo's
 *   preset save — free rails were NOT swept into confirmations.
 * - Item 13 — StoryboardPlanner: panel art on
 *   /api/generate-artist-image (200) posted plain fetch. A cancel
 *   at the popup is not a failure: the frame state returns to idle
 *   and no error is named. The status poll stays a plain read.
 * - Item 14 — BrandOutreachPanel: the outreach draft
 *   (/api/brand-deals/outreach, 100) posted plain fetch; the Brand
 *   Deals page routes the identical call through confirmedFetch
 *   (its authedPost wrapper). The free UGC brief post stays plain.
 *
 * Amounts did not change — the registry pins at the bottom prove
 * the five prices are exactly what they were. Only the missing
 * confirmation was added.
 *
 * Stack-50 Wave 4 (A4-15 / B4-16) — ReleaseDesk: the AI metadata
 * and AI strategy benches (100 VB each) posted plain fetch, and
 * the tier-priced distribution submit (1,000+ VB) was confirmed
 * only via the native window.confirm. All three now ride
 * confirmedFetch — the submit with its live tier price as
 * overrideCost — and a cancel is a silent no-op on each. The
 * free draft delete keeps its native confirm (it charges
 * nothing; only charges moved).
 *
 * Stack-50 Wave 4 (B4-15) — StoryboardBench: Analyze Song
 * Sections (100 VB) posted plain fetch while its three 2D twins
 * (make-video, my-projects, song-and-video) all ride
 * confirmedFetch on the identical rail. It confirms now too;
 * the bench's per-scene clips already did.
 *
 * Stack-50 Wave 4 (B4-17) — BusinessDesks: the Promo Generator
 * (100 VB) posted plain fetch while the promo-cards POST beside
 * it in the same desk already rode confirmedFetch. It matches
 * the cards now; a cancel returns the job to idle, unsaid.
 *
 * Stack-50 Wave 4 (B4-18) — CoachMoneySubViews: Royalties AI
 * Insights (100 VB) posted plain fetch; the desk already knew
 * the price (it prints it in the out-of-credits message) but
 * never asked before spending it. It rides confirmedFetch now;
 * the out-of-credits messaging is unchanged.
 *
 * The FE suite runs in node (no DOM), so these tests pin the
 * machines in source, like the honest-load family.
 */
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const read = (rel: string) => readFileSync(new URL(rel, import.meta.url), "utf8");
const songTabs = read("./SongDeskTabs.tsx");
const planner = read("./StoryboardPlanner.tsx");
const outreach = read("./boards/BrandOutreachPanel.tsx");
const releaseDesk = read("./ReleaseDesk.tsx");
const storyboardBench = read("./StoryboardBench.tsx");
const businessDesks = read("./BusinessDesks.tsx");
const coachMoney = read("./CoachMoneySubViews.tsx");
const registry = read("../../../lib/credit-costs.ts");

const slice = (s: string, startMarker: string, endMarker: string) => {
  const a = s.indexOf(startMarker);
  const b = s.indexOf(endMarker, a);
  return s.slice(a, b);
};
const count = (s: string, needle: string) => s.split(needle).length - 1;

describe("item 12 — Song Desk tabs: every priced tap confirms first", () => {
  it("the file takes the confirmed-spend hook", () => {
    expect(songTabs).toContain('import { useConfirmedApi } from "@/hooks/use-confirmed-api";');
    expect(count(songTabs, "useConfirmedApi()")).toBe(3);
  });

  it("Mashup posts through confirmedFetch; the plain fetch is gone; cancel is a silent no-op", () => {
    const body = slice(songTabs, "const run = async () => {", "const songOptions =");
    expect(body).toContain('confirmedFetch("/api/mashup"');
    expect(body).toContain("if (!res) return; // user cancelled the credit confirmation");
    expect(songTabs).not.toContain('fetch("/api/mashup"');
    /* The response is still read strictly after the confirm gate. */
    expect(body.indexOf("if (!res) return;")).toBeLessThan(body.indexOf("if (!res.ok) throw"));
  });

  it("Hum-to-Song: analyze mirrors the twin (confirmedFetch, skipConfirm — analysis is free); generate confirms", () => {
    const hum = songTabs.slice(songTabs.indexOf("export function SongHumBench"));
    expect(count(hum, 'confirmedFetch("/api/hum-to-song"')).toBe(2);
    expect(hum).not.toContain('fetch("/api/hum-to-song"');
    const analyze = slice(hum, "const analyze = async () => {", "const generate = async () => {");
    expect(analyze).toContain("skipConfirm: true, // analysis is free — no credit prompt");
    const generate = slice(hum, "const generate = async () => {", "\n  return (");
    expect(generate).not.toContain("skipConfirm");
    expect(generate).toContain("if (!res) return; // user cancelled the credit confirmation");
  });

  it("Inspo generate hands confirmedFetch to callGenerateApi, exactly like InspoTab", () => {
    const body = slice(songTabs, "const generate = async () => {", "const savePreset = async () => {");
    expect(body).toContain("confirmedFetch,");
    expect(body).toContain("if (!result) return; // user cancelled the credit confirmation");
  });

  it("the free rails were not swept in: Inspo analyze (priced 0) and the preset save stay plain fetch", () => {
    expect(songTabs).toContain('fetch("/api/song-inspo/analyze"');
    expect(songTabs).toContain('fetch("/api/song-inspo/presets"');
    expect(songTabs).not.toContain('confirmedFetch("/api/song-inspo');
  });
});

describe("item 13 — Storyboard Planner: panel art confirms before charging", () => {
  it("the frame POST rides confirmedFetch; the plain fetch is gone", () => {
    expect(planner).toContain('import { useConfirmedApi } from "@/hooks/use-confirmed-api";');
    expect(planner).toContain('confirmedFetch("/api/generate-artist-image"');
    expect(planner).not.toContain('fetch("/api/generate-artist-image"');
  });

  it("a cancel is not a failure: the frame returns to idle and names no error", () => {
    const body = slice(planner, "const generateFrame = async", "const handoff = async");
    expect(body).toContain("if (!res) {");
    const cancelBlock = slice(body, "if (!res) {", "const data = ");
    expect(cancelBlock).toContain('setFrameStates((s) => ({ ...s, [panel.id]: "idle" }));');
    expect(cancelBlock).not.toContain("setFrameErrors");
  });

  it("the status poll stays a plain read — only the charge confirms", () => {
    expect(planner).toContain("fetch(`/api/generate-artist-image/${taskId}`");
  });
});

describe("item 14 — Brand Outreach: the draft confirms; the free brief stays plain", () => {
  it("the outreach POST rides confirmedFetch; the plain fetch is gone; cancel is a no-op", () => {
    expect(outreach).toContain('import { useConfirmedApi } from "@/hooks/use-confirmed-api";');
    expect(outreach).toContain('confirmedFetch("/api/brand-deals/outreach"');
    expect(outreach).not.toContain('fetch("/api/brand-deals/outreach"');
    const body = slice(outreach, "const submitOutreach = async () => {", "const copyDraft = async () => {");
    expect(body).toContain("if (!res) return; // user cancelled the credit confirmation — a no-op, as on the Brand Deals page");
    /* The answer is still parse-or-nothing after the confirm gate. */
    expect(body).toContain("const result = res.ok ? normalizeBrandOutreachResult(body) : null;");
  });

  it("the brief post carries no price and stays a plain fetch", () => {
    expect(outreach).toContain('fetch("/api/ugc-briefs"');
    expect(outreach).not.toContain('confirmedFetch("/api/ugc-briefs"');
  });
});

describe("A4-15 / B4-16 — Release Desk: every charge confirms first", () => {
  it("the desk takes the confirmed-spend hook", () => {
    expect(releaseDesk).toContain('import { useConfirmedApi } from "@/hooks/use-confirmed-api";');
    expect(releaseDesk).toContain("const { confirmedFetch } = useConfirmedApi();");
  });

  it("AI metadata rides confirmedFetch; the plain fetch is gone; cancel is a silent no-op; the 402 still names out-of-Bucs", () => {
    const body = slice(releaseDesk, "const generateMetadata = async () => {", "const generateStrategy = async () => {");
    expect(body).toContain('confirmedFetch("/api/distribution/metadata"');
    expect(body).toContain("if (!res) return; // user cancelled the credit confirmation");
    expect(releaseDesk).not.toContain('fetch("/api/distribution/metadata"');
    expect(body).toContain("if (res.status === 402) {");
    expect(body).toContain('setAiNote(t("worldScheduleRelease.relAiOutOfBucs"));');
    /* The payload builder is untouched — only the confirmation was added. */
    expect(body).toContain("buildMetadataPayload({ vibe, lyrics: draft.lyrics, artistName: selected.artistName, workingTitle: selected.title })");
  });

  it("AI strategy rides confirmedFetch; the plain fetch is gone; cancel is a silent no-op; the 402 still names out-of-Bucs", () => {
    const body = slice(releaseDesk, "const generateStrategy = async () => {", "const saveAiPackage = async () => {");
    expect(body).toContain('confirmedFetch("/api/distribution/strategy"');
    expect(body).toContain("if (!res) return; // user cancelled the credit confirmation");
    expect(releaseDesk).not.toContain('fetch("/api/distribution/strategy"');
    expect(body).toContain("if (res.status === 402) {");
    expect(body).toContain('setAiNote(t("worldScheduleRelease.relAiOutOfBucs"));');
    expect(body).toContain("buildStrategyPayload(selected, meta)");
  });

  it("the tier-priced submit rides confirmedFetch at the live tier price; window.confirm is gone from it; the 402 still lands", () => {
    const body = slice(releaseDesk, "const submitRelease = async () => {", "const deleteDraft = async () => {");
    expect(body).toContain("const price = submitPriceFor(pricing, selected.releaseType);");
    expect(body).toContain("confirmedFetch(`/api/distribution/releases/${selected.id}/submit`");
    expect(body).toContain("overrideCost: price,");
    expect(body).toContain("if (!res) return; // user cancelled the credit confirmation");
    expect(body).not.toContain("window.confirm");
    expect(body).not.toContain('fetch(`/api/distribution/releases/${selected.id}/submit`');
    expect(body).toContain("if (res.status === 402) {");
    expect(body).toContain('setError(t("worldScheduleRelease.relSubmitOutOfBucs"));');
  });
});

describe("B4-15 — Storyboard Bench: Analyze Song Sections confirms first", () => {
  it("analyze rides confirmedFetch; the plain fetch is gone; cancel is a silent no-op", () => {
    const body = slice(storyboardBench, "const analyze = async () => {", "const scenesFromAudio = async () => {");
    expect(body).toContain('confirmedFetch("/api/analyze-sections"');
    expect(body).toContain("if (!res) return; // user cancelled the credit confirmation");
    expect(storyboardBench).not.toContain('fetch("/api/analyze-sections"');
    /* The charge error and the payload builder are untouched. */
    expect(body).toContain('if (!res.ok) throw new Error(t("worldCreateMedia.sbErrAnalysisCharge"));');
    expect(body).toContain("buildAnalyzeSectionsPayload(lyrics)");
    /* The response is still read strictly after the confirm gate. */
    expect(body.indexOf("if (!res) return;")).toBeLessThan(body.indexOf("if (!res.ok) throw"));
  });
});

describe("B4-17 — Promote Desk: the Promo Generator confirms first, like the cards beside it", () => {
  it("runPromo rides confirmedFetch; the plain fetch is gone; a cancel returns the job to idle; the 402 still lands", () => {
    const body = slice(businessDesks, "const runPromo = async () => {", "const runCards = async () => {");
    expect(body).toContain('confirmedFetch("/api/promo-generator"');
    expect(businessDesks).not.toContain('fetch("/api/promo-generator"');
    expect(body).toContain('setPromoJob("idle");');
    expect(body).toContain("if (res.status === 402) {");
    expect(body).toContain('setPromoError(t("worldCoachMoney.bizPromoOutOfBucs"));');
    /* The payload builder is untouched — only the confirmation was added. */
    expect(body).toContain("buildPromoGeneratorPayload({");
  });

  it("the neighboring promo-cards POST still rides confirmedFetch (the pattern matched, not moved)", () => {
    const body = slice(businessDesks, "const runCards = async () => {", "const cardShareText = () =>");
    expect(body).toContain('confirmedFetch("/api/promo-cards"');
    expect(body).toContain("if (!res) return;");
  });
});

describe("B4-18 — Coach Money royalties: AI Insights confirms first", () => {
  it("the royalties section takes the confirmed-spend hook", () => {
    const section = slice(coachMoney, "export function CoachRoyaltiesSection", "const runInsights = async () => {");
    expect(section).toContain("const { confirmedFetch } = useConfirmedApi();");
  });

  it("runInsights rides confirmedFetch; the plain fetch is gone; cancel is a silent no-op; the out-of-credits message is unchanged", () => {
    const body = slice(coachMoney, "const runInsights = async () => {", "if (loading) return <NativeLoadingState");
    expect(body).toContain('confirmedFetch("/api/royalties/insights"');
    expect(body).toContain("if (!res) return; // user cancelled the credit confirmation");
    expect(coachMoney).not.toContain('fetch("/api/royalties/insights"');
    expect(body).toContain("isOutOfCreditsResponse(res.status, data)");
    expect(body).toContain('t("worldCoachMoney.subInsightsOut", { cost: ROYALTY_INSIGHTS_COST_VISUAL_BUCS })');
    /* The response is still read strictly after the confirm gate. */
    expect(body.indexOf("if (!res) return;")).toBeLessThan(body.indexOf("if (!res.ok) {"));
  });
});

describe("no price moved — the registry still charges exactly what it charged", () => {
  it.each([
    ['"/api/song-inspo/generate": { cost: 200', "Inspo generate"],
    ['"/api/hum-to-song": { cost: 500', "Hum to Song"],
    ['"/api/mashup": { cost: 400', "Mashup"],
    ['"/api/generate-artist-image": { cost: 200', "panel art"],
    ['"/api/brand-deals/outreach": { cost: 100', "outreach draft"],
    ['"/api/distribution/metadata": { cost: 100', "distribution metadata AI"],
    ['"/api/distribution/strategy": { cost: 100', "distribution strategy AI"],
    ['"/api/distribution/releases/:id/submit": { cost: 1000', "distribution submit (base tier)"],
    ['"/api/analyze-sections": { cost: 100', "analyze song sections"],
    ['"/api/promo-generator": { cost: 100', "promo generator"],
    ['"/api/royalties/insights": { cost: 100', "royalty insights"],
  ])("registry pin: %s (%s)", (pin) => {
    expect(registry).toContain(pin);
  });
});
