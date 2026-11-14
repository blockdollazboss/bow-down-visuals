import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

/* ─── Auto-Clipper page (step 4) — wiring + control census ────────────
   The FE suite runs in node (no DOM), so the page's contract is
   pinned at the source the way the sibling page pins run (the
   honest-load family): the route registration, the four source
   cards with their REAL names, the reused-content line verbatim,
   the World desk rendering the same flow, and the control census —
   every <button> in the flow carries an onClick, so nothing on the
   page is a dead control (house law). The behavior behind those
   controls is exercised with a mocked API in lib/auto-clipper.test.ts. */

const read = (rel: string) => readFileSync(new URL(rel, import.meta.url), "utf8");
const readJson = (rel: string) => JSON.parse(read(rel)) as Record<string, any>;

const flow = read("../components/auto-clipper/AutoClipperFlow.tsx");
const page = read("./auto-clipper.tsx");
const desk = read("../components/world/native/AutoClipperDesk.tsx");
const app = read("../App.tsx");
const station = read("../components/world/StationPanel.tsx");
const sidebar = read("../components/layout/app-sidebar.tsx");
const en = readJson("../locales/en.json");

describe("route + docking", () => {
  it("the page is registered at /auto-clipper behind ProtectedRoute, docked from the CREATE sidebar section", () => {
    expect(app).toContain('const AutoClipper   = lazyWithRetry(() => import("@/pages/auto-clipper"));');
    expect(app).toContain('<Route path="/auto-clipper"><ProtectedRoute><AutoClipper /></ProtectedRoute></Route>');
    expect(sidebar).toContain('{ href: "/auto-clipper", labelKey: "nav.autoClipper"');
    expect(en.nav.autoClipper).toBe("Auto-Clipper");
  });

  it("the page is a shell over the shared flow; the World desk renders the SAME flow (parity is structural)", () => {
    expect(page).toContain('<AutoClipperFlow variant="page" isLight={isLight} />');
    expect(desk).toContain('<AutoClipperFlow variant="desk" isLight={isLight} />');
    expect(station).toContain('import("@/components/world/native/AutoClipperDesk")');
    expect(station).toContain("<AutoClipperDesk isLight={isLight} />");
  });
});

describe("the source picker — §8 step 1, verbatim", () => {
  it("all four source cards carry their real names", () => {
    expect(en.autoClipper.sourceTwitch).toBe("A creator or a Twitch link");
    expect(en.autoClipper.sourceYoutube).toBe("A YouTube link");
    expect(en.autoClipper.sourceUpload).toBe("Upload a video");
    expect(en.autoClipper.sourceBroadcasts).toBe("Your Bow Down broadcasts");
    for (const key of ["sourceTwitch", "sourceYoutube", "sourceUpload", "sourceBroadcasts"]) {
      expect(flow).toContain(`t("autoClipper.${key}")`);
    }
  });

  it("the reused-content line sits under the picker, verbatim", () => {
    expect(en.autoClipper.reusedContentLine).toBe(
      "Clips you post to other platforms follow those platforms' own rules for reused content.",
    );
    expect(flow).toContain('t("autoClipper.reusedContentLine")');
  });

  it("the upload card states the 4 GB ceiling before upload starts", () => {
    expect(en.autoClipper.uploadCeiling).toContain("4 GB");
    expect(flow).toContain("CLIPPER_UPLOAD_MAX_BYTES");
  });

  it("an unsaved broadcast says so plainly and its pick button is disabled", () => {
    expect(en.autoClipper.recordingNotSaved).toContain("No recording was saved for this stream");
    expect(flow).toContain("disabled={!b.hasVod || pickingBroadcastId === b.id}");
  });
});

describe("confirm → scan → moments — the honest states", () => {
  it("the found-source card confirms before any charge, with the scan price shown from the per-hour shape", () => {
    expect(flow).toContain('t("autoClipper.scanThisStream")');
    expect(flow).toContain('t("autoClipper.nothingChargedYet")');
    expect(flow).toContain("autoClipperScanPriceVb(source.durationSec)");
    expect(flow).toContain('getCreditCost("/api/auto-clipper/scans")');
  });

  it("the running scan renders the real stages and the leave-and-come-back line", () => {
    expect(en.autoClipper.stageFetching).toBe("Fetching the audio");
    expect(en.autoClipper.stageTranscribing).toBe("Transcribing");
    expect(en.autoClipper.stageEnergy).toBe("Listening for the loud moments");
    expect(en.autoClipper.stageScoring).toBe("Scoring the moments");
    expect(en.autoClipper.stageReady).toBe("Ready");
    expect(en.autoClipper.leaveLine).toBe("You can leave — the scan keeps going and your moments will be here.");
    expect(flow).toContain("CLIPPER_SCAN_STAGES.map");
  });

  it("leaving and returning restores scans from GET /scans (the list load on mount + the running poll)", () => {
    expect(flow).toContain("listClipperScans(plainFetch)");
    expect(flow).toContain("getClipperScan(plainFetch, s.id)");
  });

  it("the empty scan shows the Bucs-back line; the failed scan shows its error + refund state", () => {
    expect(en.autoClipper.emptyResult).toBe("No clip-worthy moments found in this one — your Bucs are back.");
    expect(flow).toContain('data-testid="auto-clipper-scan-empty"');
    expect(flow).toContain('data-testid="auto-clipper-scan-failed"');
    expect(flow).toContain("activeScan.creditsRefunded");
  });

  it("moments render quote OR the Loud peak label, and a score only where one exists", () => {
    expect(flow).toContain("isEnergyOnlyMoment(m)");
    expect(en.autoClipper.loudPeak).toBe("Loud peak");
    expect(flow).toContain("m.score !== null");
    /* Find results merge visually distinct from scan moments. */
    expect(flow).toContain('t("autoClipper.findBadge")');
    expect(en.autoClipper.findBadge).toBe("Quick Find");
    expect(en.autoClipper.findNotFound).toContain("Not in this one");
  });

  it("the spec line is printed exactly, and no forbidden claim appears anywhere in the surface", () => {
    expect(en.autoClipper.specLine).toBe("Clips render at 720×1280 — 1080×1920 through the export rail.");
    for (const src of [flow, page, desk]) {
      expect(src).not.toContain("4K");
      expect(src.toLowerCase()).not.toContain("face detection");
      expect(src.toLowerCase()).not.toContain("face tracking");
    }
    expect(en.autoClipper.subjectTracking).toContain("Subject tracking");
    expect(en.autoClipper.reframeCentre).toContain("Centre crop");
  });
});

describe("control census — every button on the page does real work", () => {
  it("every <button> in the flow carries an onClick handler", () => {
    const chunks = flow.split("<button").slice(1);
    expect(chunks.length).toBeGreaterThan(15);
    for (const chunk of chunks) {
      const openTag = chunk.slice(0, chunk.indexOf(">"));
      expect(openTag, `button without onClick: ${openTag.slice(0, 80)}`).toContain("onClick");
    }
  });

  it("every control is wired to a real rail or a real local action — no placeholder handlers", () => {
    expect(flow).not.toContain("onClick={() => {}}");
    expect(flow).not.toContain("TODO");
    /* The doors are real: shorts create, editor attach, export rail. */
    expect(flow).toContain("postClipToShorts(plainFetch, profileId, clip, shortsCopy)");
    expect(flow).toContain("attachClipToScene(plainFetch, selectedProject.id, clip, scene)");
    expect(flow).toContain("startClipExport(paidFetch, attachedProjectId, clip, branded)");
    expect(flow).toContain("pollExportJob({ jobId: started.jobId, getAccessToken");
    /* Finish rails: reframe + captions at their own prices. */
    expect(flow).toContain("reframeClipperClip(paidFetch, clip.videoUrl)");
    expect(flow).toContain("burnClipperCaptions(paidFetch, clip.videoUrl)");
    /* No silence-trim control exists — no rail renders one (named gap). */
    expect(flow.toLowerCase()).not.toContain("silence");
  });
});

describe("step 6 — attribution carriage on the surfaces", () => {
  it("the cut rides the scan id (and only the scan id) into the cut rail", () => {
    expect(flow).toContain("startClipperCuts(paidFetch, videoRef, pickedMoments, activeScan.id)");
    /* No creator name is ever constructed client-side for the cut. */
    expect(flow).not.toContain("creatorName: scan");
    expect(flow).not.toContain("creatorName: activeScan");
  });

  it("finished clips take their credit from the cut job's server stamp, not the page's scan view", () => {
    expect(flow).toContain("finishedClipCreditFields(job.sourceCredit)");
    expect(flow).not.toContain("scan.credit?.creatorName ? scan.credit : null");
  });

  it("the clip card renders the credit line + source link, and 'Source unknown' for an uncaptured external source", () => {
    expect(flow).toContain('data-testid="auto-clipper-clip-credit"');
    expect(flow).toContain("clipCreditDisplay(clip)");
    expect(flow).toContain('creditDisplay.unknown ? t("autoClipper.sourceUnknown") : creditDisplay.line');
    expect(en.autoClipper.sourceUnknown).toBe("Source unknown");
    expect(en.autoClipper.sourceLink).toBe("Source");
  });

  it("Post to Shorts opens a copy field pre-filled with the credit line — editable before anything posts", () => {
    expect(flow).toContain("setShortsCopy(shortsCopyPrefill(clip))");
    expect(flow).toContain('t("autoClipper.shortsCopyLabel")');
    expect(flow).toContain('t("autoClipper.shortsCopyHint")');
    expect(en.autoClipper.shortsCopyLabel).toBe("Your post copy");
    expect(en.autoClipper.shortsCopyHint).toContain("credit line is filled in for you");
    /* The edited copy is what posts. */
    expect(flow).toContain("postClipToShorts(plainFetch, profileId, clip, shortsCopy)");
  });
});
