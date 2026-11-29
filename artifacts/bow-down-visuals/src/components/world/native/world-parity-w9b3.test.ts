/**
 * Source-contract pins for Stack 50 Wave 9 Lane B3 (World parity
 * docks): the fourteen 2D sub-features that never crossed over are
 * mounted in-World, whole where the 2D surface is a self-contained
 * component, and every charge rides the components' own
 * confirmedFetch — the same CreditConfirm treatment as 2D. If a
 * future edit unmounts a dock or swaps in a raw fetch, this file
 * turns red before the World drifts from the pages.
 *
 * Locale pins (§2): the five world files this lane edited for
 * mounts had their lane-C remainders keyed under the pre-existing
 * wave9.* namespace (extended, never a second copy): en source +
 * byte-identical English-verbatim values in all 10 catalogs
 * (UNREVIEWED, never agent-translated). The 4 cartoon direction
 * strings in CreateDesks are prompt data, never rendered
 * (CreateDesks.tsx:1283-1294) — they stay unkeyed per the house
 * discipline, and the pin below asserts exactly that.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

const FE = join(__dirname, "..", "..", "..");

function read(rel: string): string {
  return readFileSync(join(FE, rel), "utf8");
}

const gamesPanels = read("components/world/native/GamesPanels.tsx");
const studioBoard = read("components/world/native/boards/StudioBoard.tsx");
const audioTabs = read("components/world/native/AudioDeskTabs.tsx");
const referralsDesk = read("components/world/native/ReferralsDesk.tsx");
const academyDesk = read("components/world/native/AcademyDesk.tsx");
const shopStands = read("components/world/native/ShopStands.tsx");
const showcaseDesk = read("components/world/native/ShowcaseDesk.tsx");
const analyticsDesk = read("components/world/native/AnalyticsDesk.tsx");
const groupsDesk = read("components/world/native/GroupsDesk.tsx");
const socialDesk = read("components/world/native/SocialDesk.tsx");
const audioDesk = read("components/world/native/AudioDesk.tsx");
const createDesks = read("components/world/native/CreateDesks.tsx");

describe("W9-B13 — Remix King member section docked in the Arcade lobby", () => {
  it("mounts the 2D section whole beside the ContestsWall", () => {
    expect(gamesPanels).toContain(
      'import RemixKingSection from "@/components/remix-king/RemixKingSection";',
    );
    expect(gamesPanels).toContain('data-testid="world-arcade-remix-king"');
    expect(gamesPanels).toContain("<RemixKingSection />");
  });

  it("the member enter/vote rail rides inside the component", () => {
    const section = read("components/remix-king/RemixKingSection.tsx");
    expect(section).toContain("/api/remix-king/current");
  });
});

describe("W9-B14 — member contests page docked in the Arcade lobby", () => {
  it("mounts the /contests page whole behind a lazy door + memory Router", () => {
    expect(gamesPanels).toContain('const MemberContestsPage = lazy(() => import("@/pages/contests"));');
    expect(gamesPanels).toContain('memoryLocation({ path: "/contests" })');
    expect(gamesPanels).toContain("<Router hook={loc.hook}>");
    expect(gamesPanels).toContain('data-testid="world-arcade-member-contests"');
    expect(gamesPanels).toContain("<MemberContestsStepthrough />");
  });

  it("create/draw/announce ride inside the page, announce on confirmedFetch", () => {
    const page = read("pages/contests.tsx");
    expect(page).toContain('`/api/contests/${detail.id}/draw`');
    expect(page).toContain('`/api/contests/${detail.id}/announce`');
    expect(page).toContain("confirmedFetch");
    expect(page).toContain("/api/contests/:id/announce");
  });
});

describe("W9-B15 — Contest Hub action half docked in the StudioBoard challenges widget", () => {
  it("mounts the 2D widget whole below the board's own summary", () => {
    expect(studioBoard).toContain(
      'import ContestHubWidget from "@/components/challenges/ContestHubWidget";',
    );
    expect(studioBoard).toContain('data-testid="world-studio-widget-contest-hub"');
    expect(studioBoard).toContain("<ContestHubWidget />");
    // The read-only summary stays: it carries the live member-contest
    // counts the widget doesn't.
    expect(studioBoard).toContain('data-testid="world-studio-widget-challenges"');
  });

  it("the widget carries the Enter CTA + winners moment on its own read", () => {
    const widget = read("components/challenges/ContestHubWidget.tsx");
    expect(widget).toContain("/api/challenges/weekly");
    expect(widget).toContain("weekly_contest.enter_now");
    expect(widget).toContain("enterHref");
  });
});

describe("W9-B16 — Karaoke Mode + Cover Compare A/B docked in the Audio Library tab", () => {
  it("mounts KaraokePanel whole per song row", () => {
    expect(audioTabs).toContain(
      'import { KaraokePanel } from "@/components/player-upgrades/KaraokePanel";',
    );
    expect(audioTabs).toContain('data-testid="world-audio-library-karaoke"');
    expect(audioTabs).toContain(
      "<KaraokePanel songId={row.id} audioUrl={row.audioUrl} title={row.title} isLight={isLight} />",
    );
  });

  it("mounts CoverComparePlayer whole in the A/B overlay, fed by the covers disclosure", () => {
    expect(audioTabs).toContain(
      'import { CoverComparePlayer } from "@/components/song/CoverComparePlayer";',
    );
    expect(audioTabs).toContain('data-testid="world-audio-library-covers"');
    expect(audioTabs).toContain('data-testid="world-audio-library-compare"');
    expect(audioTabs).toContain("/api/song-cover/covers/${songId}");
    expect(audioTabs).toContain(
      "<CoverComparePlayer original={comparePair.original} cover={comparePair.cover} />",
    );
  });

  it("the karaoke rails ride inside the panel", () => {
    const panel = read("components/player-upgrades/KaraokePanel.tsx");
    expect(panel).toContain("/api/songs/${songId}/karaoke-settings");
    expect(panel).toContain("karaoke-singalongs/");
  });
});

describe("W9-B19 — Fan Links docked in the Referrals desk", () => {
  it("mounts the 2D panel whole", () => {
    expect(referralsDesk).toContain(
      'import { FanLinksPanel } from "@/components/referrals/FanLinksPanel";',
    );
    expect(referralsDesk).toContain('data-testid="world-referrals-fan-links"');
    expect(referralsDesk).toContain("<FanLinksPanel />");
  });

  it("the fan-links rails ride inside the panel", () => {
    const seam = read("lib/upg-fans.ts");
    expect(seam).toContain("/api/fan-links/mine");
    expect(seam).toContain("/api/fan-links/for-me");
    expect(seam).toContain('"/api/fan-links"');
  });
});

describe("W9-B20 — Course Builder authoring docked in the Academy desk", () => {
  it("mounts the 2D panel whole as the authoring tab", () => {
    expect(academyDesk).toContain(
      'import CourseBuilderPanel from "@/components/courses/CourseBuilderPanel";',
    );
    expect(academyDesk).toContain('"authoring"');
    expect(academyDesk).toContain('data-testid="world-academy-course-builder"');
    expect(academyDesk).toContain("<CourseBuilderPanel />");
  });

  it("the course authoring rails ride inside the panel", () => {
    const panel = read("components/courses/CourseBuilderPanel.tsx");
    expect(panel).toContain("fetchCreatedCourses");
    expect(panel).toContain("replaceCurriculum");
    const seam = read("lib/courses.ts");
    expect(seam).toContain("/api/courses/mine/created");
    expect(seam).toContain("`/api/courses`");
  });
});

describe("W9-B21 — Sponsor Pipeline full panel docked in StudioBoard", () => {
  it("mounts the 2D panel whole after SponsorDepthDesk", () => {
    expect(studioBoard).toContain(
      'import SponsorPipelinePanel from "@/components/wave8/SponsorPipeline";',
    );
    expect(studioBoard).toContain('data-testid="world-studio-sponsor-pipeline"');
    expect(studioBoard).toContain("<SponsorPipelinePanel />");
    // The component is aliased: `SponsorPipeline` is already the
    // sponsors-summary type from @/lib/world/studio-board.
  });

  it("deal CRUD + the 50 VB follow-up draft ride inside the panel", () => {
    const panel = read("components/wave8/SponsorPipeline.tsx");
    expect(panel).toContain("/api/sponsors/pipeline/deals");
    expect(panel).toContain("/api/sponsors/pipeline/followup");
    expect(panel).toContain("confirmedFetch");
  });
});

describe("W9-B22 — Product Offer buyer side docked in the shop stand cards", () => {
  it("mounts the 2D panel whole per product card (members only)", () => {
    expect(shopStands).toContain(
      'import ProductOfferPanel from "@/components/offers/ProductOfferPanel";',
    );
    expect(shopStands).toContain('data-testid="world-shop-product-offer"');
    expect(shopStands).toContain('itemKind="shop_product"');
    expect(shopStands).toContain("onCheckoutOffer={buyWithOffer}");
  });

  it("an accepted offer buys through the stand's own checkout, priced from the offer row", () => {
    expect(shopStands).toContain('"/api/storefronts/checkout"');
    expect(shopStands).toContain("offerId: offer.id");
    expect(shopStands).toContain("productId: offer.item_id");
  });
});

describe("W9-B23 — Showcase item video tools docked in the item view", () => {
  it("mounts the 2D tools whole against the opened item", () => {
    expect(showcaseDesk).toContain(
      'import { ShowcaseVideoTools } from "@/components/player-upgrades/ShowcaseVideoTools";',
    );
    expect(showcaseDesk).toContain('data-testid="world-showcase-desk-video-tools"');
    expect(showcaseDesk).toContain("<ShowcaseVideoTools itemId={item.item.id} />");
  });

  it("auto-chapters generate (150 VB) + the duel ride inside the component", () => {
    const tools = read("components/player-upgrades/ShowcaseVideoTools.tsx");
    expect(tools).toContain("`/api/showcase-items/${itemId}/auto-chapters/generate`");
    expect(tools).toContain("`/api/showcase-items/${itemId}/duel`");
  });
});

describe("W9-B24 — First 100 Fans card docked in the StudioBoard widget grid", () => {
  it("mounts the 2D card whole", () => {
    expect(studioBoard).toContain(
      'import { First100FansCard } from "@/components/First100FansCard";',
    );
    expect(studioBoard).toContain('data-testid="world-studio-first-100-fans"');
    expect(studioBoard).toContain("<First100FansCard />");
  });

  it("celebrate + dismiss ride inside the card", () => {
    const card = read("components/First100FansCard.tsx");
    expect(card).toContain('"/api/first100/celebrate"');
    expect(card).toContain("/api/first100/dismiss");
  });
});

describe("W9-B25 — Month Wrapped card docked in the Analytics desk dashboard", () => {
  it("mounts the 2D card whole after the overview card", () => {
    expect(analyticsDesk).toContain(
      'import { MonthWrappedCard } from "@/components/MonthWrappedCard";',
    );
    expect(analyticsDesk).toContain('data-testid="world-analytics-desk-month-wrapped"');
    expect(analyticsDesk).toContain("<MonthWrappedCard />");
  });

  it("the wrapped read rides inside the card", () => {
    const card = read("components/MonthWrappedCard.tsx");
    expect(card).toContain('"/api/month-wrapped"');
  });
});

describe("W9-B26 — Group Onboarding docked in the group room", () => {
  it("mounts the 2D panel whole with the room's own members", () => {
    expect(groupsDesk).toContain(
      'import { GroupOnboarding } from "@/components/trust/GroupOnboarding";',
    );
    expect(groupsDesk).toContain('data-testid="world-group-onboarding"');
    expect(groupsDesk).toContain(
      "members={detail.members.map((m) => ({ user_id: m.user_id, role: m.role }))}",
    );
  });

  it("join questions + role + request review ride inside the panel", () => {
    const panel = read("components/trust/GroupOnboarding.tsx");
    expect(panel).toContain("`/api/groups/${slug}/join-questions`");
    expect(panel).toContain("`/api/groups/${slug}/my-role`");
    expect(panel).toContain("`/api/groups/${slug}/join-requests`");
  });
});

describe("W9-B27 — Close Friends circle manager docked in the Community Hall feed", () => {
  it("mounts the 2D panel whole in the feed area (members only)", () => {
    expect(socialDesk).toContain(
      'import CloseFriendsPanel from "@/components/reach/CloseFriendsPanel";',
    );
    expect(socialDesk).toContain('data-testid="world-feed-close-friends"');
    expect(socialDesk).toContain("<CloseFriendsPanel />");
  });

  it("add/remove ride inside the panel on the reach rails", () => {
    const seam = read("lib/reach-api.ts");
    expect(seam).toContain("addCloseFriend");
    expect(seam).toContain("removeCloseFriend");
    expect(seam).toContain("/api/reach/close-friends");
  });
});

describe("W9-B28 — AssetHandoffs orphaned rails wired into the bench result areas", () => {
  it("mounts the 2D row whole in the Audio bench result (clip-description)", () => {
    expect(audioDesk).toContain(
      'import { AssetHandoffs } from "@/components/hub/AssetHandoffs";',
    );
    expect(audioDesk).toContain('data-testid="world-audio-handoffs"');
    expect(audioDesk).toContain('handoffs={["clip-description"]}');
  });

  it("mounts the 2D row whole in the Video Desk result (loop, auto-captions, clip-description)", () => {
    expect(createDesks).toContain(
      'import { AssetHandoffs } from "@/components/hub/AssetHandoffs";',
    );
    expect(createDesks).toContain('data-testid="world-create-video-handoffs"');
    expect(createDesks).toContain('handoffs={["loop", "auto-captions", "clip-description"]}');
  });

  it("mounts the 2D row whole in the Thumbnail Desk result (thumbnail-ab, meme)", () => {
    expect(createDesks).toContain('data-testid="world-create-thumbnail-handoffs"');
    expect(createDesks).toContain('handoffs={["thumbnail-ab", "meme"]}');
  });

  it("all five orphaned rails + the confirmation ride inside the component", () => {
    const row = read("components/hub/AssetHandoffs.tsx");
    for (const endpoint of [
      "/api/loop-video",
      "/api/auto-captions",
      "/api/thumbnail-ab",
      "/api/clip-description",
      "/api/meme",
    ]) {
      expect(row).toContain(endpoint);
    }
    expect(row).toContain("useConfirmedApi");
    expect(row).toContain("confirmedFetch(meta.endpoint");
  });
});

/* ─── §2 — locale pins for the five keyed surfaces ─────────────── */

const LANGS = ["en", "ar", "de", "es", "fr", "hi", "it", "ja", "ko", "pt"] as const;
type Catalog = Record<string, unknown>;
const catalogs = new Map<string, Catalog>();
for (const lang of LANGS) {
  catalogs.set(
    lang,
    JSON.parse(readFileSync(join(FE, `locales/${lang}.json`), "utf8")) as Catalog,
  );
}

function flat(ns: unknown, prefix = ""): Map<string, string> {
  const out = new Map<string, string>();
  if (typeof ns !== "object" || ns === null) return out;
  for (const [k, v] of Object.entries(ns as Record<string, unknown>)) {
    if (typeof v === "string") out.set(prefix + k, v);
    else for (const [kk, vv] of flat(v, `${prefix}${k}.`)) out.set(kk, vv);
  }
  return out;
}

/** en source + byte-identical English-verbatim values in all 10
 *  catalogs (UNREVIEWED) for one wave9.* sub-namespace. */
function pinNamespace(ns: string, expected: Record<string, string>, src: string, srcRel: string) {
  describe(`i18n pin — ${ns}`, () => {
    it("keys the surface's strings with byte-identical en values in all 10 catalogs", () => {
      for (const lang of LANGS) {
        const leaves = flat((catalogs.get(lang) as Record<string, unknown>)?.["wave9"]?.[ns.split(".")[1]]);
        for (const [key, value] of Object.entries(expected)) {
          expect(leaves.get(key), `${lang}:${ns}.${key}`).toBe(value);
        }
        expect(leaves.size, `${lang}:${ns} leaf count`).toBe(Object.keys(expected).length);
      }
    });

    it("the source resolves every key through t()", () => {
      const source = read(srcRel);
      for (const key of Object.keys(expected)) {
        expect(source, `${ns}.${key}`).toContain(`t("wave9.${ns.split(".")[1]}.${key}")`);
      }
      void src;
    });
  });
}

pinNamespace(
  "wave9.audioDeskTabs",
  {
    compareAb: "Compare A/B",
    coversEmpty: "No covers yet.",
    coversHide: "Hide covers",
    coversLoading: "Loading covers…",
    coversShow: "Covers",
  },
  audioTabs,
  "components/world/native/AudioDeskTabs.tsx",
);

pinNamespace(
  "wave9.academyDesk",
  {
    askCoachFeature: "Academy Ask the Coach",
    authorTab: "Course Builder",
    learningPathFeature: "Academy Learning Path",
    lessonFeature: "Academy Lesson",
  },
  academyDesk,
  "components/world/native/AcademyDesk.tsx",
);

pinNamespace(
  "wave9.shopStands",
  {
    aiImagePremiumFeature: "Product Image — Premium",
    altTextLabel: "Describe the product photo for screen readers",
    perkSuggesterFeature: "Membership perk suggester",
  },
  shopStands,
  "components/world/native/ShopStands.tsx",
);

pinNamespace(
  "wave9.audioDesk",
  {
    audioStudioBenchTitle: "Audio Studio bench",
    harmonyAiFeature: "Harmony Generator (AI harmonies)",
    harmonyClassicFeature: "Harmony Generator (Classic doubles)",
    myPodcastTitle: "My podcast",
  },
  audioDesk,
  "components/world/native/AudioDesk.tsx",
);

pinNamespace(
  "wave9.createDesks",
  {
    thumbnailDraftTitle: "Thumbnail draft",
    thumbnailTitle: "Thumbnail",
    videoDeskClipTitle: "Video Desk clip",
  },
  createDesks,
  "components/world/native/CreateDesks.tsx",
);

describe("i18n pin — wave9.createDesks prompt-data exclusion", () => {
  it("the cartoon direction strings stay prompt data, never catalogued as UI copy", () => {
    // CreateDesks.tsx:1283-1294 documents them as prompt data mirrored
    // from the page; they feed prompt payloads only (lines 1453, 1814,
    // 1914) and never render. No wave9.createDesks key holds them.
    const leaves = flat((catalogs.get("en") as Record<string, unknown>)?.["wave9"]?.["createDesks"]);
    for (const value of leaves.values()) {
      expect(value).not.toContain("cel-shaded");
      expect(value).not.toContain("halftone dot shading");
    }
    expect(createDesks).toContain("directions are prompt data mirrored from the page, not UI");
  });

  it("no hardcoded copy of the keyed literals survives in the edited files", () => {
    expect(audioDesk).not.toContain('"Audio Studio bench"');
    expect(audioDesk).not.toContain('"My podcast"');
    expect(audioDesk).not.toContain('"Harmony Generator (AI harmonies)"');
    expect(academyDesk).not.toContain('"Academy Learning Path"');
    expect(academyDesk).not.toContain('"Academy Lesson"');
    expect(academyDesk).not.toContain('"Academy Ask the Coach"');
    expect(shopStands).not.toContain('"Product Image — Premium"');
    expect(shopStands).not.toContain('"Describe the product photo for screen readers"');
    expect(shopStands).not.toContain('"Membership perk suggester"');
    expect(createDesks).not.toContain('|| "Video Desk clip"');
    expect(createDesks).not.toContain('|| "Thumbnail draft"');
    expect(createDesks).not.toContain('|| "Thumbnail",');
  });
});
