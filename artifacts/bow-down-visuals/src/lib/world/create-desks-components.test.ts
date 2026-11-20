/**
 * create-desks-components — Ring 2 Lane G source-contract pins.
 * The desks' components must ride the SITE's real endpoints (the
 * 2D pages are the reference implementation) — these pins fail if
 * a bench's rail moves, if a price stops being displayed before
 * the run, or if the quest chip is rendered anywhere except from
 * the shared server-diff hook.
 */
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const read = (rel: string) => readFileSync(new URL(rel, import.meta.url), "utf8");
const desks = read("../../components/world/native/CreateDesks.tsx");
const storyboard = read("../../components/world/native/StoryboardBench.tsx");
const songTabs = read("../../components/world/native/SongDeskTabs.tsx");
const thumbBenches = read("../../components/world/native/ThumbnailBenches.tsx");
const audioDesk = read("../../components/world/native/AudioDesk.tsx");
const shared = read("../../components/world/native/CreateDeskShared.tsx");
const resultLeaf = read("../../components/world/native/CreateResultLeaf.tsx");
const leaf = read("../../components/world/native/CreateDeskLeaf.tsx");

describe("2.3 storyboard bench contracts", () => {
  it("docks analysis, the audio scene flow, per-scene clips, draft autosave + project save", () => {
    // Stack-50 Wave 4 (B4-15): the analysis call rides CreditConfirm
    // through confirmedFetch, like the per-scene clips below — no
    // longer a bare fetch.
    expect(storyboard).toContain('confirmedFetch("/api/analyze-sections"');
    expect(storyboard).toContain("runAudioSceneFlow");
    /* Creation Desk lane: per-scene clips ride the rail through
       confirmedFetch (price shown, member confirms, charge on
       success) at the picked model's plan price — never a bare
       fetch at the old flat default. */
    expect(storyboard).toContain('confirmedFetch("/api/generate-runway-clip"');
    expect(storyboard).toContain('fetch("/api/drafts"');
    expect(storyboard).toContain("buildStoryboardProjectPayload");
    expect(storyboard).toContain("analyzeSectionsCost()");
    expect(storyboard).toContain("clipPlanCost(clipSettings)");
    expect(storyboard).toContain('data-testid="world-storyboard-approve"');
  });
});

describe("creation desk contracts (stack300)", () => {
  it("the Video Desk picks the model, confirms the price, and saves finished clips to the library", () => {
    /* The picker the 2D Scene Studio used to own alone, now docked
       at the desk and governing the bench under it. */
    expect(desks).toContain("<ClipModelPicker");
    expect(desks).toContain("clipSettings={clipSettings}");
    expect(resultLeaf).toContain('data-testid="world-clip-model-picker"');
    /* Generation through confirmedFetch at the plan's exact price.
       The payload's prompt is the desk's generationPrompt — the
       typed prompt, restyled by a picked Cartoon Studio style
       when one is picked (stack300 item 106). */
    expect(desks).toContain('confirmedFetch("/api/generate-runway-clip"');
    expect(desks).toContain("buildRunwayClipPayload(generationPrompt, negativePrompt, clipSettings)");
    expect(desks).toContain("costVisualBucs={clipPlanCost(clipSettings)}");
    /* On success the clip is saved to My Clips with SceneStudio's
       body — the shared helper posts it, the desk says so. */
    expect(leaf).toContain('fetch("/api/generated-clips"');
    expect(desks).toContain("buildGeneratedClipSavePayload({");
    expect(storyboard).toContain("buildGeneratedClipSavePayload({");
    expect(desks).toContain('data-testid="world-create-clip-library-note"');
    /* Send to the editor survives as an optional extra (the
       ResultChips rail), never the only persistence. */
    expect(desks).toContain("onSendToEditor");
  });

  it("the Song Desk shows ONE total and confirms it once", () => {
    /* The runner's price is the combined total (package + audio —
       800 at the default length, priced by the chosen length tier
       since audit #5), confirmed a single time before the package
       leg runs. */
    expect(desks).toContain("const deskTotalCost = songDeskTotalCost(useAdvanced ? adv.songLength : \"\")");
    expect(desks).toContain("costVisualBucs={deskTotalCost}");
    expect(desks).toContain("cost: deskTotalCost,");
    /* The audio leg rides that confirmation — its rail shows the
       covered-total note instead of a second price. */
    expect(desks).toContain("includedInTotal={deskTotalCost}");
    expect(resultLeaf).toContain("includedInTotal");
  });
});

describe("2.4 song+video wizard contracts", () => {
  it("auto-transcribes on upload, applies the edit plan, saves the finished package", () => {
    /* Stack300 items 77+80: both charged wizard calls ride the
       confirmed rail (transcribe priced by probed length, the
       edit plan at aiEditPlanCost) — never a bare fetch. */
    expect(desks).toContain('confirmedFetch("/api/transcribe"');
    expect(desks).toContain('confirmedFetch("/api/generate/ai-edit-plan"');
    expect(desks).toContain("applyAiTransitionsToClips");
    expect(desks).toContain("buildSongVideoProjectPayload");
    expect(desks).toContain('data-testid="world-song-video-wizard"');
  });

  it("creation desk lane: the wizard's scenes generate in-world and its save needs no step-through", () => {
    /* Per-scene clips on the confirmed rail at the plan price,
       saved to My Clips as they land. */
    expect(desks).toContain('data-testid="world-song-video-make-clip"');
    expect(desks).toContain("withSceneClip");
    /* The finish is a plain /api/projects save from the wizard
       itself; the editor is a separate, optional button. */
    expect(desks).toContain('data-testid="world-song-video-save"');
    expect(desks).toContain('data-testid="world-song-video-editor"');
    /* Since stack1600 #37 the label resolves through the
       worldCreateDesk catalog (en carries this wording verbatim —
       pinned in create-desk-i18n.test.ts). */
    expect(desks).toContain('t("worldCreateDesk.savePackage")');
    expect(desks).not.toContain("Save + open in the editor");
  });
});

describe("2.5 song desk tab contracts", () => {
  it("inspo/mashup/hum benches + vault loading + intake ride the page tabs' endpoints", () => {
    expect(songTabs).toContain('fetch("/api/song-inspo/analyze"');
    expect(songTabs).toContain('"/api/song-inspo/generate"');
    expect(songTabs).toContain('fetch("/api/song-inspo/presets"');
    /* Stack-50 world-confirm (item 12): the two PRICED tab rails
       ride the same endpoints through confirmedFetch — the
       CreditConfirm their 2D twins show — not plain fetch. */
    expect(songTabs).toContain('confirmedFetch("/api/mashup"');
    expect(songTabs).toContain('confirmedFetch("/api/hum-to-song"');
    expect(songTabs).not.toContain('fetch("/api/mashup"');
    expect(songTabs).not.toContain('fetch("/api/hum-to-song"');
    expect(desks).toContain('fetch("/api/artist-vaults"');
    expect(desks).toContain("withArtistVault");
    expect(desks).toContain('confirmedFetch("/api/transcribe"');
    /* Since stack1600 #37 the bench tab labels resolve through the
       worldCreateDesk catalog — the keys ride in the desk source and
       the en catalog carries the original wording verbatim. */
    const en = JSON.parse(read("../../locales/en.json")) as {
      worldCreateDesk: Record<string, string>;
    };
    for (const [key, label] of [
      ["tabInspo", "Inspo"],
      ["tabMashup", "Mashup"],
      ["tabHum", "Hum to Song"],
    ] as const) {
      expect(desks).toContain(`worldCreateDesk.${key}`);
      expect(en.worldCreateDesk[key]).toBe(label);
    }
  });
});

describe("2.6–2.8 audio desk contracts", () => {
  it("the full bench is registry-driven and the A/B player + beat fields are docked", () => {
    expect(audioDesk).toContain("AUDIO_BENCHES");
    expect(audioDesk).toContain("interpretAudioBenchResponse");
    expect(audioDesk).toContain('data-testid="world-audio-full-bench"');
    expect(audioDesk).toContain("<ABAudioPlayer");
    expect(resultLeaf).toContain('data-testid="world-audio-ab-player"');
    expect(resultLeaf).toContain("peaksFromChannelData");
    /* 2.8: beat posts the surfaced fields, not the silent defaults */
    expect(audioDesk).toContain("bpm: beatBpm");
    expect(audioDesk).toContain("musicalKey: beatKey");
    expect(audioDesk).toContain("lengthSeconds: beatLength");
    expect(audioDesk).toContain("title: beatTitle");
  });

  it("stack-20 #11: the beat fields speak the website's ranges, and the result wears them", () => {
    /* BPM runs through the shared page clamp — the raw text-field
       math (`|| 140` with no range) is gone. */
    expect(audioDesk).toContain("setBeatBpm(beatBpmInputOf(v))");
    expect(audioDesk).not.toContain('label="BPM" value={String(beatBpm)} onChange={(v) => setBeatBpm(Number(v.replace(/[^0-9]/g, "")) || 140)}');
    /* Key + length are selects over the page's own lists, sourced
       from the shared constants — the desk's old private lists
       (18 keys incl. minors, free-text seconds) are gone. */
    expect(audioDesk).toContain("options={BEAT_KEYS.map((k) => ({ value: k, label: k }))}");
    expect(audioDesk).not.toContain('"Cm", "Dm", "Em", "Fm", "Gm", "Am"');
    expect(audioDesk).toContain("options={BEAT_LENGTHS.map((d) => ({ value: String(d.value), label: d.label }))}");
    expect(audioDesk).not.toContain('label="Length (seconds)"');
    /* The title is capped at the panel at the endpoint's max. */
    expect(audioDesk).toContain("setBeatTitle(v.slice(0, BEAT_TITLE_MAX))");
    /* The landed beat is labelled with the chosen title + numbers. */
    expect(audioDesk).toContain("beatResultTitleOf({");
    expect(audioDesk).not.toContain('isBeat ? "Your beat" : "Your sound effect"');
  });
});

describe("2.9–2.11 thumbnail + cover contracts", () => {
  it("thumbnail benches ride the studio endpoints with the overlay editor + CTR bench", () => {
    /* Stack 400 B-03: the four charged rails ride confirmedFetch
       (the CreditConfirm gates the spend first) — the pins name
       confirmedFetch, not the bare fetch these used to be. */
    expect(thumbBenches).toContain('confirmedFetch("/api/thumbnail-generator"');
    expect(thumbBenches).toContain('confirmedFetch("/api/wave8/thumbnail-ab/variants"');
    expect(thumbBenches).toContain('confirmedFetch("/api/thumbnail-test"');
    expect(thumbBenches).toContain('data-testid="world-thumbnail-overlay-preview"');
    expect(thumbBenches).toContain('data-testid="world-thumbnail-face-upload"');
    expect(thumbBenches).toContain("ctrPredictionOfResponse");
  });

  it("R2 #10: partial batches render failed slots + a fresh-batch retry; the winner is saved, not just marked", () => {
    /* Partial honesty: landed variations from a stopped batch are
       parsed and shown; missing ones render as failed slots; the
       retry is a fresh batch run (the failed one was refunded). */
    expect(thumbBenches).toContain("thumbnailPartialImagesOfResponse");
    expect(thumbBenches).toContain("thumbnailBenchSlots");
    expect(thumbBenches).toContain('data-testid="world-thumbnail-bench"');
    expect(thumbBenches).toContain('data-testid="world-thumbnail-failed-slot"');
    expect(thumbBenches).toContain('data-testid="world-thumbnail-fresh-batch"');
    expect(thumbBenches).toContain("worldCreateMedia.thBatchNote");
    /* No client-side image fabrication: variations come only from
       the server's responses — no canvas, no object-url minting of
       results (face/candidate previews are the only createObjectURL
       uses, both pre-existing upload previews). */
    expect(thumbBenches).not.toContain("canvas");
    /* Head-to-head: the A/B pair renders large (aspect-video) with
       the frozen original beside them, and a real pick button. */
    expect(thumbBenches).toContain('data-testid="world-thumbnail-pick-winner"');
    expect(thumbBenches).toContain("aspect-video w-full object-cover");
    expect(thumbBenches).toContain("variantsSource");
    /* The winner SAVES on the website's rail: the permanent url is
       written to the packaging handoff key Video Studio reads, and
       the winner bar offers the publish-protocol door. */
    expect(thumbBenches).toContain("localStorage.setItem(THUMBNAIL_WINNER_HANDOFF_KEY, url)");
    expect(thumbBenches).toContain('data-testid="world-thumbnail-winner"');
    expect(thumbBenches).toContain("buildThumbnailWinnerPublishHref");
    expect(thumbBenches).toContain("worldCreateMedia.thWinnerSaved");
  });

  it("cover desk carries presets, attribution, share tracking, showcase + history", () => {
    expect(desks).toContain('data-testid="world-cover-preset-grid"');
    expect(desks).toContain("COVER_ART_PRESETS");
    expect(desks).toContain('data-testid="world-cover-attribution-toggle"');
    expect(desks).toContain('fetch("/api/showcase/publish"');
    expect(desks).toContain('fetch("/api/shares"');
    expect(desks).toContain('data-testid="world-cover-history"');
  });

  it("cover history restore swaps the whole work — never another cover's motion or showcase slug", () => {
    // history entries restore through the restore handler, not a bare URL swap
    expect(desks).toContain("onClick={() => restoreCover(url)}");
    // slice the handler body and pin the resets INSIDE it
    const start = desks.indexOf("const restoreCover = (url: string) => {");
    expect(start).toBeGreaterThan(-1);
    const body = desks.slice(start, desks.indexOf("const runMotion", start));
    // restoring the cover already on the desk is a no-op (keeps its own live link)
    expect(body).toContain("if (url === coverUrl) return;");
    expect(body).toContain("setCoverUrl(url);");
    expect(body).toContain('setState("done");');
    expect(body).toContain("setError(null);");
    // the previous cover's motion video + showcase slug never follow a restore
    expect(body).toContain("setMotionUrl(null);");
    expect(body).toContain('setMotionState("idle");');
    expect(body).toContain("setShowcaseSlug(null);");
    // history growth rides the dedupe/cap seam, not an inline prepend
    expect(desks).toContain("pushCoverHistory(h, data.url!)");
  });
});

describe("2.1 + 2.2 publish rail + jukebox chip contracts (stack-20 round 2, #3/#4)", () => {
  it("both song desks publish on the site's rail, with every honest state on the card", () => {
    /* The rail: profile lookup, then the /publish page's endpoint. */
    expect(desks).toContain('fetch("/api/creator-profiles"');
    expect(desks).toContain('fetch("/api/publish/track"');
    expect(desks).toContain("buildPublishTrackPayload({");
    expect(desks).toContain("publishedTrackIdOfResponse(json)");
    /* Already published can never publish twice from the card. */
    expect(desks).toContain("if (!audioUrl || publishBusy || publishedTrackId) return;");
    /* The publish chip is offered only once real audio exists and
       retires the moment the publish lands — at BOTH song desks. */
    expect(desks.split("onPublish={rail.audioUrl && !rail.published").length - 1).toBe(2);
    expect(desks.split("jukeboxTrackId={rail.publishedTrackId}").length - 1).toBe(2);
    expect(desks.split("onJukeboxAdd={rail.queueToJukebox}").length - 1).toBe(2);
    /* Failure shows its reason on the card, never a silent dark. */
    expect(desks).toContain('data-testid="world-create-publish-error"');
    expect(shared).toContain('data-testid="world-create-chip-published"');
    expect(shared).toContain('t("worldCreateDesk.chipPublished")');
    expect(shared).toContain('data-testid="world-create-chip-publish"');
    expect(shared).toContain(
      'props.publishBusy ? t("worldCreateDesk.chipPublishing") : t("worldCreateDesk.chipPublish")',
    );
  });

  it("the jukebox chip is live only behind the gate; unpublished it sits dark as a span with its reason", () => {
    expect(shared).toContain("jukeboxChipStateOf({");
    expect(shared).toContain('data-testid="world-create-chip-jukebox"');
    expect(shared).toContain("onClick={() => props.onJukeboxAdd?.(trackId)}");
    /* The dark face: its own testid, the reason on its face, and —
       pinned by position — a <span>, not a <button>: it takes no
       click, so it can never be a dead one. */
    const darkAt = shared.indexOf('data-testid="world-create-chip-jukebox-dark"');
    expect(darkAt).toBeGreaterThan(-1);
    expect(shared.slice(shared.lastIndexOf("<span", darkAt), darkAt)).toContain("<span");
    expect(shared).toContain('t("worldCreateDesk.chipJukeboxDark")');
    expect(shared).toContain('aria-disabled="true"');
  });
});

describe("§5(a) quest chip contracts", () => {
  it("the chip reads server truth via the shared hook and renders only from its lines", () => {
    expect(resultLeaf).toContain('fetch("/api/retention/quests"');
    expect(resultLeaf).toContain("questAdvancesBetween");
    expect(resultLeaf).toContain('data-testid="world-create-quest-chip"');
    expect(resultLeaf).toContain("if (lines.length === 0) return null");
    for (const src of [desks, storyboard, songTabs, thumbBenches, audioDesk]) {
      expect(src).toContain("useQuestProgressChip");
    }
  });
});

describe("stack300 — the six desks confirm before they charge (items 76–81)", () => {
  it("song+video, video plan and thumbnail ride callGenerateApi through confirmedFetch at the desk's own price", () => {
    expect(desks).toContain('callGenerateApi("/api/generate-song-video", payload, token, (input, init) =>');
    expect(desks).toContain("overrideCost: songVideoDeskCost()");
    expect(desks).toContain('callGenerateApi("/api/generate-video-plan", buildVideoPlanPayload(prompt), token, (input, init) =>');
    expect(desks).toContain("overrideCost: videoPlanCost()");
    expect(desks).toContain("overrideCost: thumbnailDeskCost()");
    /* None of the three remains a bare, unconfirmed call. */
    expect(desks).not.toContain('callGenerateApi("/api/generate-song-video", payload, token)');
    expect(desks).not.toContain('callGenerateApi("/api/generate-video-plan", buildVideoPlanPayload(prompt), token)');
  });

  it("the cover desk's three charged calls ride confirmedFetch at their tier/model prices", () => {
    expect(desks).toContain('confirmedFetch("/api/cover-art"');
    expect(desks).toContain("overrideCost: coverArtCost(tier)");
    expect(desks).toContain('confirmedFetch("/api/cover-in-motion/animate"');
    expect(desks).toContain("overrideCost: coverInMotionCost()");
    expect(desks).toContain('confirmedFetch("/api/generate-artist-image"');
    expect(desks).toContain("overrideCost: artistImageCost(imageModel)");
    expect(desks).not.toContain('fetch("/api/cover-art"');
    expect(desks).not.toContain('fetch("/api/cover-in-motion/animate"');
    expect(desks).not.toContain('fetch("/api/generate-artist-image"');
  });

  it("both transcribe intakes probe the file and quote the length schedule", () => {
    const hits = desks.match(/overrideCost: transcribeCostForDurationSec\(durationSec\)/g) ?? [];
    expect(hits.length).toBe(2);
    expect(desks).toContain("probeMediaDurationSec(file)");
    expect(desks).not.toContain('fetch("/api/transcribe"');
  });

  it("a declined confirmation returns the desk to idle — the start-failed errors are gone from the confirmed calls", () => {
    expect(desks).not.toContain("songVideoStartFailed");
    expect(desks).not.toContain("planStartFailed");
    expect(desks).not.toContain("thumbnailStartFailed");
  });
});

describe("stack300 — Video Desk bench isolation + the cover-art handoff (items 96, 106, 109)", () => {
  it("each stacked bench sits behind its own PanelBoundary", () => {
    for (const key of [
      'resetKey="video-desk-storyboard"',
      'resetKey="video-desk-storyboard-planner"',
      'resetKey="video-desk-templates"',
      'resetKey="video-desk-locations"',
    ]) {
      expect(desks, key).toContain(key);
    }
  });

  it("the Cover Art desk seeds its prompt from a cover-art-scene payload with the page's words", () => {
    expect(desks).toContain('parsePanelPayloadFor("cover-art-desk", props.panelPayload ?? null)');
    expect(desks).toContain("Set against this saved location backdrop: ${scene}");
    expect(desks).toContain("set against this saved location backdrop: ${scene}");
  });

  it("the Cartoon Studio family rides both desks, mirrored from the page's presets", () => {
    expect(desks).toContain("CARTOON_STYLE_PRESETS");
    expect(desks).toContain('data-testid="world-cartoon-style-strip"');
    expect(desks).toContain("${prompt.trim()}, ${cartoon.direction}");
    expect(desks).toContain("Cartoon character design sheet, ${cartoon.direction}. ");
    for (const key of [
      "cartoonStudio.styleAnimeName",
      "cartoonStudio.style3dToonName",
      "cartoonStudio.styleClassic2dName",
      "cartoonStudio.styleComicName",
    ]) {
      expect(desks, key).toContain(key);
    }
  });
});
