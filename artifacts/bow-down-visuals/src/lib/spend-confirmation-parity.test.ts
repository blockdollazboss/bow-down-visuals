/**
 * spend-confirmation-parity.test.ts — Stack 200 Lane C item 4.
 *
 * The Tour optimizer (300 VB) and the Analytics connected-tab AI calls
 * (insights + suggestions, 100 VB each) fired their priced POSTs with
 * NO spend confirmation, while the same actions in the World desks —
 * and every other priced call on the site — ride the confirmed path
 * (useConfirmedApi → CreditConfirm, price shown from the registry,
 * cancel = no request, no charge). These pins hold the 2D pages to
 * the same path at the same ruled prices:
 *
 *   - tour.tsx routes /api/tour/optimize through confirmedFetch and
 *     returns quietly on cancel (null) before reading the response;
 *   - analytics-hub.tsx's ConnectedAccountsTab routes
 *     /api/analytics/insights and /api/analytics/suggestions through
 *     confirmedFetch (its free /api/analytics/overview read keeps the
 *     plain authedFetch), each with the cancel return;
 *   - the registry prices the confirmation shows are unchanged
 *     (300 / 100 / 100) — this lane moves the path, never the price.
 */
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { getCreditCost } from "./credit-costs";

const read = (rel: string) => readFileSync(new URL(rel, import.meta.url), "utf8");

const tour = read("../pages/tour.tsx");
const hub = read("../pages/analytics-hub.tsx");
const syncTab = read("../components/sync-pitch/SyncTab.tsx");
const labelPitch = read("../pages/label-pitch.tsx");
const interviewPrep = read("../pages/interview-prep.tsx");
const llcGuide = read("../pages/llc-guide.tsx");
const vaultDrip = read("../components/scheduler/VaultDripSection.tsx");
const featureVersePanel = read("../components/collabs/FeatureVersePanel.tsx");
const academy = read("../pages/academy.tsx");
const ugcAdsPanel = read("../components/hub/UgcAdsPanel.tsx");
const ugcAdsLib = read("./ugc-ads.ts");
const brandKitPanel = read("../components/branding/BrandKitPanel.tsx");
const brandKitLib = read("./brand-kit.ts");
const socialComposer = read("../components/social/Composer.tsx");

/** Slice a top-level function body out of a page source. */
function bodyOf(src: string, startNeedle: string, endNeedle: string): string {
  const start = src.indexOf(startNeedle);
  const end = src.indexOf(endNeedle, start + startNeedle.length);
  expect(start).toBeGreaterThanOrEqual(0);
  expect(end).toBeGreaterThan(start);
  return src.slice(start, end);
}

describe("tour optimizer — confirmed path (stack200 C1)", () => {
  const optimize = bodyOf(tour, "async function optimize()", "function toggleCheck");

  it("routes the priced call through confirmedFetch, never a bare fetch", () => {
    expect(tour).toContain('import { useConfirmedApi } from "@/hooks/use-confirmed-api"');
    expect(optimize).toContain('confirmedFetch("/api/tour/optimize"');
    /* "await fetch(" cannot match inside "await confirmedFetch(" — the
       capital F keeps the two spellings distinct. */
    expect(optimize).not.toContain("await fetch(");
  });

  it("a cancel returns before any response handling — no request, no charge", () => {
    const callAt = optimize.indexOf('confirmedFetch("/api/tour/optimize"');
    const cancelAt = optimize.indexOf("if (!res) return;", callAt);
    const readAt = optimize.indexOf("res.json()", callAt);
    expect(cancelAt).toBeGreaterThan(callAt);
    expect(readAt).toBeGreaterThan(cancelAt);
  });
});

describe("analytics connected tab — confirmed path (stack200 C1)", () => {
  const insights = bodyOf(hub, "async function runInsights()", "async function runSuggestions()");
  const suggestions = bodyOf(hub, "async function runSuggestions()", "export default function AnalyticsHub");

  it("insights rides confirmedFetch with the cancel return", () => {
    expect(insights).toContain('confirmedFetch("/api/analytics/insights"');
    expect(insights).not.toContain("authedFetch(");
    const callAt = insights.indexOf('confirmedFetch("/api/analytics/insights"');
    const cancelAt = insights.indexOf("if (!res) return;", callAt);
    const readAt = insights.indexOf("res.json()", callAt);
    expect(cancelAt).toBeGreaterThan(callAt);
    expect(readAt).toBeGreaterThan(cancelAt);
  });

  it("suggestions rides confirmedFetch with the cancel return", () => {
    expect(suggestions).toContain('confirmedFetch("/api/analytics/suggestions"');
    expect(suggestions).not.toContain("authedFetch(");
    const callAt = suggestions.indexOf('confirmedFetch("/api/analytics/suggestions"');
    const cancelAt = suggestions.indexOf("if (!res) return;", callAt);
    const readAt = suggestions.indexOf("res.json()", callAt);
    expect(cancelAt).toBeGreaterThan(callAt);
    expect(readAt).toBeGreaterThan(cancelAt);
  });

  it("the tab takes the hook, and the free overview read stays unconfirmed", () => {
    const tab = bodyOf(hub, "function ConnectedAccountsTab()", "export default function AnalyticsHub");
    expect(tab).toContain("const { confirmedFetch } = useConfirmedApi();");
    expect(tab).toContain('authedFetch("/api/analytics/overview")');
  });
});

describe("the prices the confirmation shows are the ruled ones (unchanged)", () => {
  it("registry: tour optimize 300, analytics insights 100, suggestions 100", () => {
    expect(getCreditCost("/api/tour/optimize")?.cost).toBe(300);
    expect(getCreditCost("/api/analytics/insights")?.cost).toBe(100);
    expect(getCreditCost("/api/analytics/suggestions")?.cost).toBe(100);
  });
});

describe("stack50 wave5 A5-08 — the missed 2D cluster confirms first", () => {
  it("SyncTab one-sheet (150) rides confirmedFetch with the cancel return", () => {
    const callAt = syncTab.indexOf('confirmedFetch("/api/sync-pitch/one-sheet"');
    expect(callAt).toBeGreaterThanOrEqual(0);
    expect(syncTab.indexOf("if (!res) return;", callAt)).toBeGreaterThan(callAt);
    expect(syncTab).not.toContain('authedFetch(getAccessToken, "/api/sync-pitch/one-sheet"');
  });

  it("label-pitch kit (300) rides confirmedFetch with the cancel return", () => {
    const callAt = labelPitch.indexOf('confirmedFetch("/api/label-pitch/kit"');
    expect(callAt).toBeGreaterThanOrEqual(0);
    expect(labelPitch.indexOf("if (!res) return;", callAt)).toBeGreaterThan(callAt);
    expect(labelPitch).not.toContain('authedFetch(getAccessToken, "/api/label-pitch/kit"');
  });

  it("interview-prep session (200) + feedback (100) ride confirmedFetch; the plain helper is gone", () => {
    expect(interviewPrep).toContain('confirmedFetch("/api/interview-prep/session"');
    expect(interviewPrep).toContain('confirmedFetch("/api/interview-prep/feedback"');
    expect(interviewPrep).not.toContain("authedPost(");
    expect(interviewPrep.split("if (!res) return;").length - 1).toBeGreaterThanOrEqual(2);
  });

  it("llc-guide ask (100) + plan (100) ride confirmedFetch; the plain helper is gone", () => {
    expect(llcGuide).toContain('confirmedFetch("/api/llc-guide/ask"');
    expect(llcGuide).toContain('confirmedFetch("/api/llc-guide/plan"');
    expect(llcGuide).not.toContain("authedPost(");
  });

  it("VaultDrip drafts ride confirmedFetch with skipConfirm — drafts are free on the rail", () => {
    expect(vaultDrip).toContain('confirmedFetch("/api/scheduler/posts"');
    expect(vaultDrip).toContain("skipConfirm: true");
    expect(vaultDrip).not.toContain('fetch("/api/scheduler/posts"');
  });

  it("registry: the A5-08 prices are the ruled ones (unchanged)", () => {
    expect(getCreditCost("/api/sync-pitch/one-sheet")?.cost).toBe(150);
    expect(getCreditCost("/api/label-pitch/kit")?.cost).toBe(300);
    expect(getCreditCost("/api/interview-prep/session")?.cost).toBe(200);
    expect(getCreditCost("/api/interview-prep/feedback")?.cost).toBe(100);
    expect(getCreditCost("/api/llc-guide/ask")?.cost).toBe(100);
    expect(getCreditCost("/api/llc-guide/plan")?.cost).toBe(100);
    expect(getCreditCost("/api/scheduler/posts")?.cost).toBe(100);
  });
});

describe("stack50 wave6 A6-03 — Academy 2D page confirms all three 100 VB rails", () => {
  it("postAcademy rides the passed confirmed fetch, never a bare fetch, and a cancel resolves null", () => {
    expect(academy).toContain('import { useConfirmedApi, type FetchImpl } from "@/hooks/use-confirmed-api";');
    const helper = bodyOf(academy, "async function postAcademy", "function AcademyMain()");
    expect(helper).toContain("await fetchImpl(path, {");
    expect(helper).toContain("if (res === null) return null;");
    expect(helper).not.toContain("await fetch(");
    expect(academy).not.toContain("await fetch(");
  });

  it("all three call sites pass confirmedFetch and return quietly on cancel", () => {
    expect(academy).toContain('postAcademy<LearningPath>("/api/academy/learning-path"');
    expect(academy).toContain('postAcademy<{ lesson: GeneratedLesson }>("/api/academy/lesson"');
    expect(academy).toContain('postAcademy<{ answer: string }>("/api/academy/ask"');
    expect(academy.split("}, confirmedFetch);").length - 1).toBe(3);
    expect(academy.split("if (!data) return;").length - 1).toBeGreaterThanOrEqual(2);
    expect(academy).toContain("if (!data) { setActiveLessonKey(null); return; }");
    expect(academy).toContain("const { confirmedFetch } = useConfirmedApi();");
  });

  it("registry: the three academy prices are the ruled 100 (unchanged)", () => {
    expect(getCreditCost("/api/academy/learning-path")?.cost).toBe(100);
    expect(getCreditCost("/api/academy/lesson")?.cost).toBe(100);
    expect(getCreditCost("/api/academy/ask")?.cost).toBe(100);
  });
});

describe("stack50 wave6 A6-04 — UGC Ads panel confirms persona (100) + ad video (400), station-style overrides", () => {
  it("the lib routes both charged calls through the passed confirmed fetch with the station's overrides", () => {
    expect(ugcAdsLib).toContain('apiConfirmed<any>("/api/ugc-ads/persona"');
    expect(ugcAdsLib).toContain("overrideCost: UGC_PERSONA_CREDIT_COST");
    expect(ugcAdsLib).toContain('overrideFeature: "UGC Creator Persona"');
    expect(ugcAdsLib).toContain("overrideCost: UGC_VIDEO_CREDIT_COST");
    expect(ugcAdsLib).toContain('overrideFeature: "UGC Ad Video"');
    expect(ugcAdsLib).toContain("if (res === null) return null;");
  });

  it("the panel passes confirmedFetch at all three charged call sites and returns quietly on cancel", () => {
    expect(ugcAdsPanel).toContain('import { useConfirmedApi } from "@/hooks/use-confirmed-api";');
    expect(ugcAdsPanel).toContain("const { confirmedFetch } = useConfirmedApi();");
    expect(ugcAdsPanel).toContain("personaKeyRef.current, confirmedFetch)");
    expect(ugcAdsPanel.split("generateUgcAdVideo(await token(), ad.id, confirmedFetch)").length - 1).toBe(2);
    expect(ugcAdsPanel).toContain("if (!persona) return;");
    expect(ugcAdsPanel).toContain("if (!generated) return;");
  });

  it("the brief-funding Stripe rail is untouched by the conversion", () => {
    expect(ugcAdsPanel).toContain("confirmUgcBriefFunding");
    expect(ugcAdsLib).not.toContain("apiConfirmed<any>(\"/api/ugc-briefs");
  });

  it("registry: persona 100, video generate 400 (unchanged)", () => {
    expect(getCreditCost("/api/ugc-ads/persona")?.cost).toBe(100);
    expect(getCreditCost("/api/ugc-ads/:id/generate")?.cost).toBe(400);
  });
});

describe("stack50 wave6 A6-05 — Brand Kit generation (200 VB) confirms first", () => {
  it("the lib's charged rail accepts the confirmed fetch and reads a cancel as null; free rails keep the plain path", () => {
    expect(brandKitLib).toContain('import type { FetchImpl } from "@/hooks/use-confirmed-api";');
    expect(brandKitLib).toContain("if (confirmedRes === null) return null;");
    expect(brandKitLib).toContain("if (data === null) return null;");
    expect(brandKitLib).toContain("}, fetchImpl);");
  });

  it("the panel — the only generateBrandKit caller — passes confirmedFetch and returns quietly on cancel", () => {
    expect(brandKitPanel).toContain('import { useConfirmedApi } from "@/hooks/use-confirmed-api";');
    expect(brandKitPanel).toContain("const { confirmedFetch } = useConfirmedApi();");
    expect(brandKitPanel).toContain("}, confirmedFetch);");
    expect(brandKitPanel).toContain("if (!result) return;");
  });

  it("registry: brand-kit generate is the ruled 200 (unchanged)", () => {
    expect(getCreditCost("/api/brand-kit")?.cost).toBe(200);
  });
});

describe("stack50 wave6 A6-06 — Social Composer Post Assist confirms; a boost-funded assist is never dialog-blocked", () => {
  const assist = bodyOf(socialComposer, "async function assist()", "async function publish()");

  it("assist rides confirmedFetch, never the plain apiJson, with the cancel return before any response handling", () => {
    expect(socialComposer).toContain('import { useConfirmedApi } from "@/hooks/use-confirmed-api";');
    expect(assist).toContain('confirmedFetch("/api/posts/assist"');
    expect(assist).not.toContain("apiJson");
    const callAt = assist.indexOf('confirmedFetch("/api/posts/assist"');
    const cancelAt = assist.indexOf("if (!res) return;", callAt);
    const readAt = assist.indexOf("res.json()", callAt);
    expect(cancelAt).toBeGreaterThan(callAt);
    expect(readAt).toBeGreaterThan(cancelAt);
  });

  it("the boost-funded case rides skipConfirm (server funding order: boost first, charge only past the allowance)", () => {
    /* W7-A03: the standing that decides skipConfirm is a FRESH re-read
       taken immediately before the assist call — the box-open standing
       could go stale-exhausted and produce an unconfirmed charge. The
       A6-06 guarantee is unchanged: a boost-funded (fresh > 0) assist
       still rides skipConfirm and is never dialog-blocked. */
    expect(assist).toContain("const freshBoostsLeft = await readBoostsLeft();");
    expect(assist).toContain("const boostFunded = freshBoostsLeft !== null && freshBoostsLeft > 0;");
    expect(assist).not.toContain("boostsLeft !== null && boostsLeft > 0");
    expect(assist.indexOf("await readBoostsLeft()")).toBeLessThan(assist.indexOf('confirmedFetch("/api/posts/assist"'));
    expect(assist).toContain("...(boostFunded ? { skipConfirm: true } : {})");
    /* The response's boost report still updates the standing, and a
       replay still reads as a replay — the funding never double-fires. */
    expect(assist).toContain("if (data.boost) setBoostsLeft(data.boost.remaining);");
    expect(assist).toContain("if (data.replayed)");
  });

  it("registry: post assist is the ruled 100 (unchanged)", () => {
    expect(getCreditCost("/api/posts/assist")?.cost).toBe(100);
  });
});

describe("stack50 wave5 A5-09 — Feature Verse fund confirms at the order's own price", () => {
  it("only the fund action rides confirmedFetch, with overrideCost + overrideFeature mirroring the World desk", () => {
    expect(featureVersePanel).toContain('import { useConfirmedApi } from "@/hooks/use-confirmed-api";');
    expect(featureVersePanel).toContain('if (action === "fund")');
    expect(featureVersePanel).toContain("overrideCost: order.priceVb");
    expect(featureVersePanel).toContain("overrideFeature: FEATURE_VERSE_FUND_FEATURE");
    expect(featureVersePanel).toContain("if (!fundRes) return;");
    /* Other actions stay on the plain authed path. */
    expect(featureVersePanel).toContain("await authed(featureVerseActionPath(order.id, action), { method: \"POST\", body })");
  });
});
