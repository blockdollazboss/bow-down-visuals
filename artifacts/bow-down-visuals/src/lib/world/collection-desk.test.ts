/**
 * collection-desk — stack-50 census item 7 pins. The My
 * Studio board's Fan Collection desk is the owner half of
 * the 2D collection page, so the pins hold: the seam names
 * the website's own owner rails (GET /api/collections/me,
 * PUT /api/collections/me/visibility — the routes the page's
 * profile-website helpers ride); the visibility flip is
 * total over the rail's two states; the desk's view is the
 * owner's own (items / honestly-empty — the public page's
 * private state never applies to the /me read); and the
 * rails stay FREE — no /api/collections row exists in the
 * price registry, so the desk confirms no spend, like its
 * twin.
 *
 * TRANSLATION STATUS: the desk's palace framing
 * (worldCollection.*) is en-source; the other nine
 * catalogs carry the English VERBATIM, flagged UNREVIEWED
 * in the locale pin — they are not translations.
 */
import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import {
  COLLECTION_ME_PATH,
  COLLECTION_VISIBILITY_PATH,
  collectionDeskView,
  nextCollectionVisibility,
} from "./collection-desk";
import type { FanCollection } from "@/lib/profile-website";

const apiSrc = (rel: string) =>
  readFileSync(new URL(`../../../../api-server/src/${rel}`, import.meta.url), "utf8");
const feSrc = (rel: string) =>
  readFileSync(new URL(`../../${rel}`, import.meta.url), "utf8");

const FAN = { slug: "fan", displayName: "Fan", avatarUrl: null, profileUrl: "/artist/fan" };

describe("the rails — the website's own owner rails, free", () => {
  it("names the exact paths the page's helpers ride", () => {
    expect(COLLECTION_ME_PATH).toBe("/api/collections/me");
    expect(COLLECTION_VISIBILITY_PATH).toBe("/api/collections/me/visibility");
    const route = apiSrc("routes/profile-website.ts");
    expect(route).toContain('router.get("/collections/me", requireAuth');
    expect(route).toContain('router.put("/collections/me/visibility", requireAuth');
    const helpers = feSrc("lib/profile-website.ts");
    expect(helpers).toContain('fetch("/api/collections/me")');
    expect(helpers).toContain('"/api/collections/me/visibility"');
  });

  it("collections carry no registry price — the desk confirms no spend, like the twin", () => {
    const costs = feSrc("lib/credit-costs.ts");
    expect(costs).not.toContain('"/api/collections/me"');
  });
});

describe("the switch + the view", () => {
  it("the flip is total over the rail's two states", () => {
    expect(nextCollectionVisibility("public")).toBe("private");
    expect(nextCollectionVisibility("private")).toBe("public");
  });

  it("the owner's view is items or honestly-empty — never the public private state", () => {
    const empty: FanCollection = { fan: FAN, visibility: "private", items: [] };
    expect(collectionDeskView(empty)).toBe("empty");
    const one: FanCollection = {
      fan: FAN,
      visibility: "private",
      items: [
        {
          kind: "track",
          itemId: "t1",
          title: "Golden Hour",
          artworkUrl: null,
          creatorName: "Thy Cheat Code",
          creatorSlug: "thycheatcode",
          creatorUrl: "/artist/thycheatcode",
          amountCents: 500,
          purchasedAt: "2026-11-01T00:00:00.000Z",
        },
      ],
    };
    expect(collectionDeskView(one)).toBe("items");
  });
});
