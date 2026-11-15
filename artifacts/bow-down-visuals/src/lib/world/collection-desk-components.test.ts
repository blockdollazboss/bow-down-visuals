/**
 * collection-desk-components — stack-50 census item 7
 * source-contract pins. The Fan Collection desk must sit
 * at the My Studio board as an ({ isLight }) desk (the
 * station is members-only, so no guest gate exists to
 * build), with:
 * - the shelf and the switch riding the 2D page's OWN
 *   helpers (fetchMyCollection / saveMyCollectionVisibility
 *   from lib/profile-website) — one client, never two;
 * - the flip computed by the seam and landed from the
 *   SAVED value the rail returns, never an optimistic guess;
 * - prices shown through the page's own collectionMoney
 *   (real purchase dollars, as the page shows them);
 * - no confirmed-spend seam: the rails are free.
 */
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const read = (rel: string) => readFileSync(new URL(rel, import.meta.url), "utf8");
const desk = read("../../components/world/native/CollectionDesk.tsx");
const panel = read("../../components/world/StationPanel.tsx");

describe("the desk shape + the My Studio mount", () => {
  it("is a named ({ isLight }) desk rooted at its testid", () => {
    expect(desk).toContain("export function CollectionDesk({ isLight }: { isLight: boolean })");
    expect(desk).toContain('data-testid="world-collection-desk"');
  });

  it("StationPanel stacks it at the My Studio board behind a DeskDoor", () => {
    expect(panel).toContain(
      'const CollectionDesk = lazy(() => import("@/components/world/native/CollectionDesk")',
    );
    expect(panel).toContain("<CollectionDesk isLight={isLight} />");
  });
});

describe("the shelf + the switch ride the page's own helpers", () => {
  it("loads and saves through lib/profile-website, landing the saved visibility", () => {
    expect(desk).toContain("fetchMyCollection()");
    expect(desk).toContain("saveMyCollectionVisibility(next)");
    expect(desk).toContain("setCollection({ ...collection, visibility: saved });");
    expect(desk).toContain("nextCollectionVisibility(collection.visibility)");
  });

  it("money renders through the page's own formatter", () => {
    expect(desk).toContain("collectionMoney(item.amountCents)");
  });

  it("no spend seam: the collection rails are free on both surfaces", () => {
    expect(desk).not.toContain("useConfirmedApi");
    expect(desk).not.toContain("confirmedFetch");
    expect(desk).not.toContain("CreditConfirm");
  });
});
