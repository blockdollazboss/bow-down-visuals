/**
 * CollectionDesk (the in-World Fan Collection) — honest
 * load states (stack-50 census item 7, C-28 standard).
 *
 * A native desk on the shared states: the owner's copy
 * loads through the page's own fetcher (fetchMyCollection,
 * whose normalizer throws on a malformed payload) and a
 * failure lands on NativeErrorState with the desk's own
 * loadError copy; loading lands on NativeLoadingState; an
 * empty shelf renders NativeEmptyState. The visibility
 * flip is never optimistic — the desk waits for the rail
 * and lands the SAVED value, so a failed save leaves the
 * switch telling the truth.
 *
 * The FE suite runs in node (no DOM), so these tests pin
 * the machines in source.
 */
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const read = (rel: string) => readFileSync(new URL(rel, import.meta.url), "utf8");
const src = read("./CollectionDesk.tsx");

describe("the shelf loads proven or error — never dressed up", () => {
  it("the fetcher, the error state, and the loading state are pinned", () => {
    expect(src).toContain("const mine = await fetchMyCollection();");
    expect(src).toContain('message={t("worldCollection.loadError")}');
    expect(src).toContain('message={t("worldCollection.loading")}');
    expect(src).toContain('message={t("worldCollection.empty")}');
    expect(src).toContain('detail={t("worldCollection.emptyDetail")}');
  });

  it("the flip lands the saved value — no optimistic switch", () => {
    expect(src).toContain("const saved = await saveMyCollectionVisibility(next);");
    expect(src).toContain("setCollection({ ...collection, visibility: saved });");
    expect(src).not.toContain("visibility: next });");
  });
});
