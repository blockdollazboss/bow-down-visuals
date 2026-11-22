/**
 * PriorityDmLane — honest load states (Stack 50 Wave 6, B6-01 —
 * the last piece of the panel's "empty lie" family).
 *
 * Before: the lane's inbox GET had no error state at all. Its
 * rejection handler swallowed the failure into an empty row list
 * while `enabled` stayed at its initial false, so the render fell
 * into the platform kill-switch copy — "priority DMs are switched
 * off" — a false platform statement with no retry, on BOTH surfaces
 * (the 2D Messages page and, via the B5-06 mount, the World Post
 * Office). The same copy also flashed on every mount while the
 * read was still in flight, because there was no loading state.
 *
 * After: `enabled` starts UNKNOWN (null). The in-flight read shows
 * a loading line; a failure shows an error + retry; the gate-off
 * copy renders only when a settled load actually reports
 * enabled=false — the same honest states this file's SettingsCard
 * (priority-dm-settings-honest-load.test.ts) and Composer
 * (priority-dm-buy-honest-load.test.ts) already keep.
 *
 * The FE suite runs in node (no DOM), so — like the sibling pins —
 * these tests pin the state machine in source. Copy keys are
 * English in en.json; the other nine catalogs carry the English
 * verbatim as UNREVIEWED placeholders (the priorityDm namespace's
 * standing treatment).
 */
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const read = (rel: string) => readFileSync(new URL(rel, import.meta.url), "utf8");
const panel = read("./PriorityDmPanel.tsx");
/* Isolate the lane component (up to the composer component). */
const lane = panel.slice(
  panel.indexOf("export function PriorityDmLane"),
  panel.indexOf("export function PriorityDmComposer"),
);

const LOCALES = ["en", "es", "fr", "de", "it", "pt", "ar", "hi", "ja", "ko"] as const;
function flat(o: unknown, p = "", out: Record<string, string> = {}): Record<string, string> {
  if (o && typeof o === "object" && !Array.isArray(o)) {
    for (const [k, v] of Object.entries(o as Record<string, unknown>)) {
      const key = p ? `${p}.${k}` : k;
      if (v && typeof v === "object" && !Array.isArray(v)) flat(v, key, out);
      else out[key] = v as string;
    }
  }
  return out;
}

describe("failure path — no swallowed failure, no false gate-off", () => {
  it("enabled starts unknown, not false", () => {
    expect(lane).toContain("const [enabled, setEnabled] = useState<boolean | null>(null);");
    expect(lane).not.toContain("const [enabled, setEnabled] = useState(false);");
  });

  it("the rejection handler raises the error state — it never seeds an empty list", () => {
    expect(lane).toContain("() => { setLoadFailed(true); }");
    expect(lane).not.toContain("setRows([])");
  });

  it("the error state renders the load error and a retry that re-runs the real load", () => {
    const errorBranch = lane.slice(
      lane.indexOf("if (loadFailed)"),
      lane.indexOf("if (enabled === null)"),
    );
    expect(errorBranch).toContain('data-testid="priority-lane-load-error"');
    expect(errorBranch).toContain('t("priorityDm.laneLoadError")');
    expect(errorBranch).toContain('data-testid="priority-lane-retry"');
    expect(errorBranch).toContain("onClick={load}");
    expect(errorBranch).toContain('t("priorityDm.retry")');
    /* the retry clears the error before the read settles again */
    expect(lane).toContain("setLoadFailed(false)");
    expect(lane).toContain('api.get("/api/priority-dms/inbox")');
  });
});

describe("loading and genuine paths stay distinct from failure", () => {
  it("the in-flight read shows a loading line, never the gate-off copy", () => {
    expect(lane).toContain("if (enabled === null)");
    expect(lane).toContain('data-testid="priority-lane-loading"');
    expect(lane).toContain('t("priorityDm.laneLoading")');
  });

  it("render order is the contract: failure, loading, then gate-off", () => {
    const failAt = lane.indexOf('data-testid="priority-lane-load-error"');
    const loadAt = lane.indexOf('data-testid="priority-lane-loading"');
    const gateAt = lane.indexOf('data-testid="priority-lane-gate-off"');
    expect(failAt).toBeGreaterThan(-1);
    expect(loadAt).toBeGreaterThan(failAt);
    expect(gateAt).toBeGreaterThan(loadAt);
  });

  it("the gate-off copy renders only behind a settled enabled === false", () => {
    expect(lane).toContain("if (!enabled)");
    expect(lane).toContain("PRIORITY_DM_GATE_OFF_COPY");
    /* …and the genuine empty + rows still render behind enabled. */
    expect(lane).toContain("No priority DMs yet.");
    expect(lane).toContain('data-testid="priority-lane"');
  });
});

describe("copy keys exist in all 10 catalogs", () => {
  it.each(LOCALES)("%s carries the priorityDm lane honest-load keys", (loc) => {
    const cat = flat(JSON.parse(read(`../locales/${loc}.json`)));
    for (const k of ["priorityDm.laneLoading", "priorityDm.laneLoadError", "priorityDm.retry"]) {
      expect(typeof cat[k] === "string" && cat[k]!.trim() !== "", `${loc}: ${k}`).toBe(true);
    }
  });
});
