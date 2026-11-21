/**
 * CaptionsSection (the editor's captions desk) — honest
 * action states (Stack-400 C-28 components residual,
 * deep-pins tranche 6).
 *
 * The caption lines themselves are local editor state; the
 * section's one charged call is the AI SYNC (transcribe +
 * match), and it is an honesty exemplar:
 * - a declined credit confirmation (null res) returns
 *   claiming nothing;
 * - non-ok throws the server's message; an ok response with
 *   NO timestamped segments throws its own specific error
 *   ("may have no vocals") — an empty transcription is a
 *   failure, never a silent wipe of the existing captions;
 * - the sync result is VALIDATED before it may overwrite:
 *   more than half invalid timings rejects the whole sync
 *   with "Existing captions were not overwritten.", a
 *   partially bad result is auto-repaired and the repair is
 *   narrated in the status line;
 * - the final status narrates the proven counts (matched /
 *   needs-review), and the syncing flag clears in finally.
 *
 * NO FIX in this lane — the family already meets the standard.
 *
 * The FE suite runs in node (no DOM), so these tests pin the
 * machines in source.
 */
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const read = (rel: string) => readFileSync(new URL(rel, import.meta.url), "utf8");
const src = read("./CaptionsSection.tsx");

describe("the AI sync proves its result before overwriting a single caption", () => {
  it("cancel claims nothing; non-ok and empty-segment responses both throw honestly", () => {
    expect(src).toContain("if (!res) return; // user cancelled the credit confirmation");
    expect(src).toContain('throw new Error(apiErrorMessage(err, t("captionsSection.transcriptionFailed")));');
    expect(src).toContain('throw new Error(t("captionsSection.noSegments"));');
  });

  it("a mostly-invalid sync is rejected WITHOUT overwriting, and says so", () => {
    expect(src).toContain("if (bad > 0.5) {");
    expect(src).toContain('t("captionsSection.syncFailedValidation", { pct: Math.round(bad * 100) })');
    expect(src).toContain("const finalLines = bad > 0 ? repairCaptionTimings(syncedLines, songDuration) : syncedLines;");
  });

  it("the status narrates proven counts and the flag clears in finally", () => {
    expect(src).toContain('setAiSyncStatus({ type: "error", message: t("captionsSection.aiSyncFailed", { msg }) });');
    expect(src).toContain("setAiSyncing(false);");
  });
});

/* Stack-50 Wave 5 (C5-05): the section's copy is keyed into the
   captionsSection catalog namespace — the honest-state lines above now
   resolve through the catalog. The safety-critical strings stay pinned
   verbatim in en. */
describe("captionsSection catalog carries the honest-state copy verbatim (en)", () => {
  const en = JSON.parse(read("../../../locales/en.json")) as { captionsSection: Record<string, string> };
  it("transcription / validation / sync-failure strings are exact", () => {
    expect(en.captionsSection.transcriptionFailed).toBe("Transcription failed");
    expect(en.captionsSection.noSegments).toBe("No timestamped segments returned. The song may have no vocals, or try again.");
    expect(en.captionsSection.syncFailedValidation).toBe("Sync failed validation — {{pct}}% of rows had invalid timings. Existing captions were not overwritten.");
    expect(en.captionsSection.aiSyncFailed).toBe("AI sync failed: {{msg}}");
  });
});
