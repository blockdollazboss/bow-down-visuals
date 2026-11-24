/**
 * W8-A03 pins for POST /lip-sync/run-all's durable scene errors.
 *
 * The run record (lip_sync_runs.scenes) is returned verbatim to the run's
 * owner by GET /lip-sync/run/:runId, so a stored scene error is member
 * copy: it must be house text only. Three seams are pinned here, in the
 * source-pin style of lip-sync-routegates.test.ts (the route module
 * pulls the whole provider pipeline):
 *  - the provider-direct recovery throw carries the house prefix alone —
 *    the provider's raw error text goes to the log, never the throw;
 *  - the enqueue catch stores memberJobError's house fallback, never a
 *    raw DB error message;
 *  - the scene catch stores memberJobError(err, "Lip-sync failed"), and
 *    waitForLipSyncSubJob's own failure copy is thrown as HouseJobError
 *    so the mapping keeps it verbatim.
 */
import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

const lipSyncSrc = readFileSync(
  fileURLToPath(new URL("../lip-sync.ts", import.meta.url)),
  "utf8",
);

describe("run-all stored scene errors are house-only (W8-A03)", () => {
  it("the provider-direct recovery throw is the house prefix alone, provider text logged", () => {
    expect(lipSyncSrc).not.toContain("${failPrefix}: ${providerError");
    expect(lipSyncSrc).toContain("throw new HouseJobError(failPrefix);");
    expect(lipSyncSrc).toContain(
      '"[lip-sync] provider-direct recovery: provider job failed"',
    );
  });

  it("the enqueue catch stores the house fallback via memberJobError", () => {
    expect(lipSyncSrc).toContain(
      'error: memberJobError(enqueueErr, "Lip-sync enqueue failed")',
    );
    expect(lipSyncSrc).not.toContain(
      'error: enqueueErr instanceof Error ? enqueueErr.message : "Lip-sync enqueue failed"',
    );
  });

  it("the scene catch stores memberJobError with the house fallback", () => {
    expect(lipSyncSrc).toContain('error: memberJobError(err, "Lip-sync failed")');
    expect(lipSyncSrc).not.toContain(
      'error: err instanceof Error ? err.message : "Lip-sync failed"',
    );
  });

  it("waitForLipSyncSubJob's house failure copy is thrown as HouseJobError", () => {
    expect(lipSyncSrc).toContain(
      'throw new HouseJobError("Lip-sync sub-job disappeared.");',
    );
    expect(lipSyncSrc).toContain(
      'throw new HouseJobError("Lip-sync timed out for this scene — keeping the original clip.");',
    );
  });
});
