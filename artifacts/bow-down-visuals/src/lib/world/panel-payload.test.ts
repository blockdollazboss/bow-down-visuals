/**
 * panel-payload.test.ts — Stack-100 #2 item 97: the panel-swap
 * protocol's payload channel.
 *
 * The claim under test: a desk handoff (Daily Drop "Use" is the
 * wired consumer) carries a template reference through the panel
 * swap — world.tsx target → StationPanel → CreateDeskPanel →
 * desk — and the receiving desk applies it ONLY when it parses
 * for its own station id and resolves in its own library. Every
 * other shape opens the desk blank, exactly as before the
 * channel existed. The payload carries template/state references
 * only — never money (pinned: the type has no numeric field and
 * the builders take a slug and nothing else).
 */
import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import {
  captionPackPayload,
  contractDraftPayload,
  coverArtScenePayload,
  hookTemplatePayload,
  libraryPresetPayload,
  parsePanelPayloadFor,
  shortDuetPayload,
  shortSoundPayload,
  shortStitchPayload,
  thumbnailTemplatePayload,
  videoTemplatePayload,
} from "./panel-payload";
import { dailyDropPanelPayload } from "./daily-drop-catalog";
import { hookTemplatePrefill, captionPackPrefill } from "./hook-desk";
import { getThumbnailTemplate } from "../../data/thumbnail-templates";
import { VIDEO_TEMPLATE_METAS, getVideoTemplateMeta } from "../../data/video-templates";
import { HOOK_TEMPLATES } from "../../data/hook-templates";
import { LIBRARY_PRESETS } from "../../data/library-presets";
import { CAPTION_PACKS } from "../../data/caption-templates";
import { THUMBNAIL_TEMPLATES } from "../../data/thumbnail-templates";

const read = (rel: string) => readFileSync(new URL(rel, import.meta.url), "utf8");

describe("builders — typed, slug-only, no money ever", () => {
  it("builds the three kinds from a slug and nothing else", () => {
    expect(hookTemplatePayload("new-single-release-hook")).toEqual({
      kind: "hook-template",
      templateSlug: "new-single-release-hook",
    });
    expect(captionPackPayload("single-release-captions")).toEqual({
      kind: "caption-pack",
      templateSlug: "single-release-captions",
    });
    expect(thumbnailTemplatePayload("hype-trailer-thumb")).toEqual({
      kind: "thumbnail-template",
      templateSlug: "hype-trailer-thumb",
    });
    for (const p of [hookTemplatePayload("x"), captionPackPayload("x"), thumbnailTemplatePayload("x")]) {
      expect(Object.values(p).some((v) => typeof v === "number")).toBe(false);
    }
  });
});

describe("parsePanelPayloadFor — defensive at the receiving desk", () => {
  it("accepts a payload addressed to the parsing station", () => {
    expect(parsePanelPayloadFor("hook-desk", hookTemplatePayload("a"))).toEqual({
      kind: "hook-template",
      templateSlug: "a",
    });
    expect(parsePanelPayloadFor("hook-desk", captionPackPayload("b"))).toEqual({
      kind: "caption-pack",
      templateSlug: "b",
    });
    expect(parsePanelPayloadFor("thumbnail-desk", thumbnailTemplatePayload("c"))).toEqual({
      kind: "thumbnail-template",
      templateSlug: "c",
    });
  });

  it("rejects a payload addressed to another desk (no cross-desk leakage)", () => {
    expect(parsePanelPayloadFor("thumbnail-desk", hookTemplatePayload("a"))).toBeNull();
    expect(parsePanelPayloadFor("hook-desk", thumbnailTemplatePayload("c"))).toBeNull();
    expect(parsePanelPayloadFor("song-desk", hookTemplatePayload("a"))).toBeNull();
    expect(parsePanelPayloadFor("visual-vibes-editor", thumbnailTemplatePayload("c"))).toBeNull();
  });

  it("rejects garbage wholesale — absent, non-record, drifted fields", () => {
    expect(parsePanelPayloadFor("hook-desk", null)).toBeNull();
    expect(parsePanelPayloadFor("hook-desk", undefined)).toBeNull();
    expect(parsePanelPayloadFor("hook-desk", "hook-template")).toBeNull();
    expect(parsePanelPayloadFor("hook-desk", [])).toBeNull();
    expect(parsePanelPayloadFor("hook-desk", { kind: "hook-template" })).toBeNull();
    expect(parsePanelPayloadFor("hook-desk", { kind: "hook-template", templateSlug: "" })).toBeNull();
    expect(parsePanelPayloadFor("hook-desk", { kind: "hook-template", templateSlug: "   " })).toBeNull();
    expect(parsePanelPayloadFor("hook-desk", { kind: "hook-template", templateSlug: 42 })).toBeNull();
    expect(parsePanelPayloadFor("hook-desk", { kind: "money", templateSlug: "a", amount: 100 })).toBeNull();
    expect(parsePanelPayloadFor("hook-desk", { templateSlug: "a" })).toBeNull();
  });
});

describe("the Daily Drop handoff (the wired consumer)", () => {
  const entry = (kind: "hook" | "caption" | "thumbnail" | "video", key: string) => ({
    key,
    kind,
    href: "/x",
    isToday: false,
    archived: false,
  });

  it("maps hook/caption/thumbnail drops to their desk payloads; video honestly carries none", () => {
    expect(dailyDropPanelPayload(entry("hook", "grow-on-tiktok-hook"))).toEqual({
      kind: "hook-template",
      templateSlug: "grow-on-tiktok-hook",
    });
    expect(dailyDropPanelPayload(entry("caption", "merch-drop-captions"))).toEqual({
      kind: "caption-pack",
      templateSlug: "merch-drop-captions",
    });
    expect(dailyDropPanelPayload(entry("thumbnail", "gaming-video-thumbnail"))).toEqual({
      kind: "thumbnail-template",
      templateSlug: "gaming-video-thumbnail",
    });
    /* The editor door's seed is a project id, not a template slug —
       a video drop must not fake a prefill. */
    expect(dailyDropPanelPayload(entry("video", "hype-trailer"))).toBeNull();
  });

  it("every real drop slug resolves in the receiving desk's own library", () => {
    /* The server slate's keys (retention-drops DAILY_DROPS) are the
       template slugs of the three libraries — sampled here across
       all three kinds, the whole hook/caption/thumbnail libraries
       round-trip through their desk prefills. */
    for (const tpl of HOOK_TEMPLATES) {
      expect(hookTemplatePrefill(tpl.slug)).not.toBeNull();
    }
    for (const pack of CAPTION_PACKS) {
      expect(captionPackPrefill(pack.slug)).not.toBeNull();
    }
    for (const tpl of THUMBNAIL_TEMPLATES) {
      expect(getThumbnailTemplate(tpl.slug)).toBeDefined();
    }
    /* An unknown slug is the second gate: the desk prefills nothing. */
    expect(hookTemplatePrefill("no-such-template")).toBeNull();
    expect(captionPackPrefill("no-such-pack")).toBeNull();
    expect(getThumbnailTemplate("no-such-template")).toBeUndefined();
  });
});

describe("video-template — the fourth kind (Stack-100 wave 4, item 27)", () => {
  it("builds from a slug and nothing else — no money ever", () => {
    expect(videoTemplatePayload("lyric-sync-cut")).toEqual({
      kind: "video-template",
      templateSlug: "lyric-sync-cut",
    });
    expect(Object.values(videoTemplatePayload("x")).some((v) => typeof v === "number")).toBe(false);
  });

  it("parses only at the Video Desk — every other desk rejects it", () => {
    expect(parsePanelPayloadFor("video-desk", videoTemplatePayload("a"))).toEqual({
      kind: "video-template",
      templateSlug: "a",
    });
    expect(parsePanelPayloadFor("hook-desk", videoTemplatePayload("a"))).toBeNull();
    expect(parsePanelPayloadFor("thumbnail-desk", videoTemplatePayload("a"))).toBeNull();
    expect(parsePanelPayloadFor("song-desk", videoTemplatePayload("a"))).toBeNull();
    /* …and the Video Desk takes none of the older kinds. */
    expect(parsePanelPayloadFor("video-desk", hookTemplatePayload("a"))).toBeNull();
    expect(parsePanelPayloadFor("video-desk", captionPackPayload("a"))).toBeNull();
    expect(parsePanelPayloadFor("video-desk", thumbnailTemplatePayload("a"))).toBeNull();
  });

  it("rejects garbage wholesale for the new kind too", () => {
    expect(parsePanelPayloadFor("video-desk", null)).toBeNull();
    expect(parsePanelPayloadFor("video-desk", { kind: "video-template" })).toBeNull();
    expect(parsePanelPayloadFor("video-desk", { kind: "video-template", templateSlug: "" })).toBeNull();
    expect(parsePanelPayloadFor("video-desk", { kind: "video-template", templateSlug: "  " })).toBeNull();
    expect(parsePanelPayloadFor("video-desk", { kind: "video-template", templateSlug: 250 })).toBeNull();
    expect(parsePanelPayloadFor("video-desk", { kind: "video-template", templateSlug: "a", cost: 250 })).toEqual({
      kind: "video-template",
      templateSlug: "a",
    });
  });

  it("every catalog key in the site's library resolves at the receiving desk's first gate", () => {
    for (const meta of VIDEO_TEMPLATE_METAS) {
      expect(getVideoTemplateMeta(meta.key)?.key).toBe(meta.key);
    }
    expect(getVideoTemplateMeta("no-such-template")).toBeNull();
  });
});

describe("library-preset — the fifth kind (stack100 phase-2 join repair)", () => {
  it("builds from a param + slug and nothing else — no money ever", () => {
    expect(libraryPresetPayload("fx", "golden-hour")).toEqual({
      kind: "library-preset",
      param: "fx",
      slug: "golden-hour",
    });
    expect(Object.values(libraryPresetPayload("fx", "x")).some((v) => typeof v === "number")).toBe(false);
  });

  it("parses only at the editor station — every desk rejects it", () => {
    expect(parsePanelPayloadFor("visual-vibes-editor", libraryPresetPayload("textstyle", "a"))).toEqual({
      kind: "library-preset",
      param: "textstyle",
      slug: "a",
    });
    expect(parsePanelPayloadFor("hook-desk", libraryPresetPayload("fx", "a"))).toBeNull();
    expect(parsePanelPayloadFor("video-desk", libraryPresetPayload("fx", "a"))).toBeNull();
    /* …and the editor station takes none of the desk kinds. */
    expect(parsePanelPayloadFor("visual-vibes-editor", hookTemplatePayload("a"))).toBeNull();
    expect(parsePanelPayloadFor("visual-vibes-editor", videoTemplatePayload("a"))).toBeNull();
  });

  it("rejects garbage wholesale — bad param, empty slug, drifted fields", () => {
    expect(parsePanelPayloadFor("visual-vibes-editor", null)).toBeNull();
    expect(parsePanelPayloadFor("visual-vibes-editor", { kind: "library-preset" })).toBeNull();
    expect(parsePanelPayloadFor("visual-vibes-editor", { kind: "library-preset", param: "project", slug: "a" })).toBeNull();
    expect(parsePanelPayloadFor("visual-vibes-editor", { kind: "library-preset", param: "fx", slug: "" })).toBeNull();
    expect(parsePanelPayloadFor("visual-vibes-editor", { kind: "library-preset", param: "fx", slug: "  " })).toBeNull();
    expect(parsePanelPayloadFor("visual-vibes-editor", { kind: "library-preset", param: "fx", slug: 250 })).toBeNull();
  });

  it("every preset in the page's catalog parses at the editor's gate", () => {
    for (const preset of LIBRARY_PRESETS) {
      const param =
        preset.category === "Text Styles"
          ? "textstyle"
          : preset.category === "Transitions"
            ? "transition"
            : "fx";
      expect(parsePanelPayloadFor("visual-vibes-editor", libraryPresetPayload(param, preset.slug))).toEqual({
        kind: "library-preset",
        param,
        slug: preset.slug,
      });
    }
    expect(LIBRARY_PRESETS.length).toBeGreaterThan(0);
  });
});

describe("cover-art-scene — the seventh kind (stack300 item 96)", () => {
  it("builds from a scene URL and nothing else — no money ever", () => {
    expect(coverArtScenePayload("https://cdn.example/scene.jpg")).toEqual({
      kind: "cover-art-scene",
      sceneUrl: "https://cdn.example/scene.jpg",
    });
    expect(
      Object.values(coverArtScenePayload("https://cdn.example/scene.jpg")).some(
        (v) => typeof v === "number",
      ),
    ).toBe(false);
  });

  it("parses only at the Cover Art desk — every other desk rejects it", () => {
    expect(parsePanelPayloadFor("cover-art-desk", coverArtScenePayload("https://x/y.jpg"))).toEqual({
      kind: "cover-art-scene",
      sceneUrl: "https://x/y.jpg",
    });
    expect(parsePanelPayloadFor("video-desk", coverArtScenePayload("https://x/y.jpg"))).toBeNull();
    expect(parsePanelPayloadFor("hook-desk", coverArtScenePayload("https://x/y.jpg"))).toBeNull();
    expect(parsePanelPayloadFor("thumbnail-desk", coverArtScenePayload("https://x/y.jpg"))).toBeNull();
    /* …and the Cover Art desk takes none of the older kinds. */
    expect(parsePanelPayloadFor("cover-art-desk", hookTemplatePayload("a"))).toBeNull();
    expect(parsePanelPayloadFor("cover-art-desk", videoTemplatePayload("a"))).toBeNull();
    expect(parsePanelPayloadFor("cover-art-desk", libraryPresetPayload("fx", "a"))).toBeNull();
  });

  it("rejects garbage wholesale — absent, drifted, empty scene URL", () => {
    expect(parsePanelPayloadFor("cover-art-desk", null)).toBeNull();
    expect(parsePanelPayloadFor("cover-art-desk", undefined)).toBeNull();
    expect(parsePanelPayloadFor("cover-art-desk", { kind: "cover-art-scene" })).toBeNull();
    expect(parsePanelPayloadFor("cover-art-desk", { kind: "cover-art-scene", sceneUrl: "" })).toBeNull();
    expect(parsePanelPayloadFor("cover-art-desk", { kind: "cover-art-scene", sceneUrl: "   " })).toBeNull();
    expect(parsePanelPayloadFor("cover-art-desk", { kind: "cover-art-scene", sceneUrl: 42 })).toBeNull();
    expect(parsePanelPayloadFor("cover-art-desk", { kind: "cover-art-scene", templateSlug: "a" })).toBeNull();
  });
});

describe("the channel is threaded end to end (source pins)", () => {
  const worldSrc = read("../../pages/world.tsx");
  const panelSrc = read("../../components/world/StationPanel.tsx");
  const catalogSrc = read("../../components/world/native/DailyDropCatalog.tsx");
  const hookDeskSrc = read("../../components/world/native/HookDesk.tsx");
  const benchesSrc = read("../../components/world/native/ThumbnailBenches.tsx");
  const createDesksSrc = read("../../components/world/native/CreateDesks.tsx");

  it("world.tsx carries the payload on the panel target", () => {
    expect(worldSrc).toContain("payload: payload ?? null");
  });

  it("StationPanel forwards the target payload into the Create desks", () => {
    expect(panelSrc).toContain("payload?: PanelPayload | null");
    expect(panelSrc).toContain("panelPayload={target.payload ?? null}");
  });

  it("the Daily Drop Use button sends station + payload together", () => {
    expect(catalogSrc).toContain("onOpenStation(stationId, dailyDropPanelPayload(entry))");
  });

  it("both receiving desks parse defensively for their own station", () => {
    expect(hookDeskSrc).toContain('parsePanelPayloadFor(HOOK_DESK_STATION_ID, props.panelPayload)');
    expect(benchesSrc).toContain('parsePanelPayloadFor("thumbnail-desk", panelPayload)');
    expect(createDesksSrc).toContain("panelPayload={props.panelPayload ?? null}");
  });
});

describe("contract-draft — the generator → analyzer handoff (stack50 wave 2, W2-09)", () => {
  const DRAFT = "BRAND SPONSORSHIP AGREEMENT — draft text ".repeat(6);

  it("builds from the draft + its type family and nothing else — no money ever", () => {
    expect(contractDraftPayload(DRAFT, "brand-deal")).toEqual({
      kind: "contract-draft",
      draft: DRAFT,
      contractType: "brand-deal",
    });
    expect(
      Object.values(contractDraftPayload(DRAFT, "brand-deal")).some((v) => typeof v === "number"),
    ).toBe(false);
  });

  it("parses only at the Promote Room — every other desk rejects it", () => {
    expect(parsePanelPayloadFor("promote-room", contractDraftPayload(DRAFT, "brand-deal"))).toEqual({
      kind: "contract-draft",
      draft: DRAFT,
      contractType: "brand-deal",
    });
    expect(parsePanelPayloadFor("hook-desk", contractDraftPayload(DRAFT, "brand-deal"))).toBeNull();
    expect(parsePanelPayloadFor("video-desk", contractDraftPayload(DRAFT, "brand-deal"))).toBeNull();
    expect(parsePanelPayloadFor("visual-vibes-editor", contractDraftPayload(DRAFT, "brand-deal"))).toBeNull();
    /* …and the Promote Room takes none of the older kinds. */
    expect(parsePanelPayloadFor("promote-room", hookTemplatePayload("a"))).toBeNull();
    expect(parsePanelPayloadFor("promote-room", shortDuetPayload("vid-1"))).toBeNull();
  });

  it("rejects garbage wholesale — absent, blank draft, missing or drifted type", () => {
    expect(parsePanelPayloadFor("promote-room", null)).toBeNull();
    expect(parsePanelPayloadFor("promote-room", undefined)).toBeNull();
    expect(parsePanelPayloadFor("promote-room", { kind: "contract-draft" })).toBeNull();
    expect(parsePanelPayloadFor("promote-room", { kind: "contract-draft", draft: "", contractType: "brand-deal" })).toBeNull();
    expect(parsePanelPayloadFor("promote-room", { kind: "contract-draft", draft: "   ", contractType: "brand-deal" })).toBeNull();
    expect(parsePanelPayloadFor("promote-room", { kind: "contract-draft", draft: 42, contractType: "brand-deal" })).toBeNull();
    expect(parsePanelPayloadFor("promote-room", { kind: "contract-draft", draft: DRAFT })).toBeNull();
    expect(parsePanelPayloadFor("promote-room", { kind: "contract-draft", draft: DRAFT, contractType: "" })).toBeNull();
    expect(parsePanelPayloadFor("promote-room", { kind: "contract-draft", draft: DRAFT, contractType: 42 })).toBeNull();
  });

  it("the handoff is threaded end to end (source pins)", () => {
    const generatorSrc = read("../../components/world/native/ContractGenerator.tsx");
    const analyzerSrc = read("../../components/world/native/ContractAnalyzer.tsx");
    const desksSrc = read("../../components/world/native/BusinessDesks.tsx");
    const panelSrc = read("../../components/world/StationPanel.tsx");
    /* The generator rides the channel — and never ejects same-tab again. */
    expect(generatorSrc).toContain(
      "onOpenStation(CONTRACT_DESK_STATION_ID, contractDraftPayload(result.draft, contractType))",
    );
    expect(generatorSrc).not.toContain("window.location.assign");
    expect(generatorSrc).not.toContain("window.location.href");
    /* The analyzer parses the payload for its own station and prefills. */
    expect(analyzerSrc).toContain("parsePanelPayloadFor(CONTRACT_DESK_STATION_ID, panelPayload)");
    expect(analyzerSrc).toContain("setContractText(payload.draft)");
    /* The room's desk forwards both halves of the channel untouched. */
    expect(desksSrc).toContain("<ContractAnalyzer isLight={isLight} panelPayload={panelPayload ?? null} />");
    expect(desksSrc).toContain("<ContractGenerator isLight={isLight} onOpenStation={onOpenStation} />");
    expect(panelSrc).toContain(
      "<PromoteDesk isLight={isLight} isGuest={isGuest} panelPayload={target.payload ?? null} onOpenStation={props.onOpenStation} />",
    );
  });
});

describe("the Shorts kinds — duet / stitch / sound (stack50 world-shorts)", () => {
  it("builders carry an id and nothing else", () => {
    expect(shortDuetPayload("vid-1")).toEqual({ kind: "short-duet", videoId: "vid-1" });
    expect(shortStitchPayload("vid-2")).toEqual({ kind: "short-stitch", videoId: "vid-2" });
    expect(shortSoundPayload("snd-1")).toEqual({ kind: "short-sound", soundId: "snd-1" });
  });

  it("parse for the editor step-through, the only station that speaks them", () => {
    expect(parsePanelPayloadFor("visual-vibes-editor", shortDuetPayload("vid-1"))).toEqual({
      kind: "short-duet",
      videoId: "vid-1",
    });
    expect(parsePanelPayloadFor("visual-vibes-editor", shortStitchPayload("vid-2"))).toEqual({
      kind: "short-stitch",
      videoId: "vid-2",
    });
    expect(parsePanelPayloadFor("visual-vibes-editor", shortSoundPayload("snd-1"))).toEqual({
      kind: "short-sound",
      soundId: "snd-1",
    });
  });

  it("no other station may apply them — a Shorts seed addressed elsewhere opens blank", () => {
    expect(parsePanelPayloadFor("video-desk", shortDuetPayload("vid-1"))).toBeNull();
    expect(parsePanelPayloadFor("hook-desk", shortSoundPayload("snd-1"))).toBeNull();
    expect(parsePanelPayloadFor("community-hall", shortStitchPayload("vid-2"))).toBeNull();
  });

  it("shape drift parses to null — missing, blank, or wrong-field ids", () => {
    expect(parsePanelPayloadFor("visual-vibes-editor", { kind: "short-duet" })).toBeNull();
    expect(parsePanelPayloadFor("visual-vibes-editor", { kind: "short-duet", videoId: "" })).toBeNull();
    expect(parsePanelPayloadFor("visual-vibes-editor", { kind: "short-duet", videoId: "   " })).toBeNull();
    expect(parsePanelPayloadFor("visual-vibes-editor", { kind: "short-duet", soundId: "snd-1" })).toBeNull();
    expect(parsePanelPayloadFor("visual-vibes-editor", { kind: "short-sound", videoId: "vid-1" })).toBeNull();
    expect(parsePanelPayloadFor("visual-vibes-editor", { kind: "short-sound", soundId: 42 })).toBeNull();
  });

  it("StationPanel seeds the three kinds into the step-through (source pin)", () => {
    const panelSrc = read("../../components/world/StationPanel.tsx");
    expect(panelSrc).toContain('stepPayload?.kind === "short-duet"');
    expect(panelSrc).toContain('stepPayload?.kind === "short-stitch"');
    expect(panelSrc).toContain('stepPayload?.kind === "short-sound"');
    expect(panelSrc).toContain("shortSeed={shortSeed}");
  });
});
