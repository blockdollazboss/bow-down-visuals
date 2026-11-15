/**
 * shorts-desk-components — stack50 world parity, census item 1
 * source-contract pins. The Shorts desk must sit in the Community
 * Hall stack as a native desk ({ isLight, isGuest, onOpenStation })
 * carrying the whole /shorts surface on the page's own rails:
 * - the feed as a player with prev/next, the view counted once;
 * - like / follow / share / comments (with the moderation report
 *   dock on comments, guests included) on the media rails;
 * - the duet / stitch / sound doors stepping through into the
 *   editor on the panel-payload seeds — never a 2D bounce;
 * - the tip jar through the palace's own PortraitTip and the
 *   priced download through the store's embedded checkout;
 * - the owner's duet switch and Duet the King with the house
 *   pick on the king-duet rails;
 * - guests gated by the sign-in ask, never a dead button;
 * - honest loading / failed / empty states, both themes.
 */
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const read = (rel: string) => readFileSync(new URL(rel, import.meta.url), "utf8");
const desk = read("../../components/world/native/ShortsDesk.tsx");
const buy = read("../../components/world/native/ShortsBuy.tsx");
const panel = read("../../components/world/StationPanel.tsx");

describe("the desk shape + the Hall mount", () => {
  it("is a named desk rooted at its testid, taking the Hall's props", () => {
    expect(desk).toContain("export function ShortsDesk({");
    expect(desk).toContain('data-testid="world-shorts-desk"');
    expect(desk).toContain("isGuest: boolean");
    expect(desk).toContain("onOpenStation?: (stationId: string, payload?: PanelPayload | null) => void");
  });

  it("StationPanel stacks it at the Community Hall behind a DeskDoor, with the guest flag and the station door", () => {
    expect(panel).toContain('const ShortsDesk = lazy(() => import("@/components/world/native/ShortsDesk")');
    expect(panel).toContain("<ShortsDesk isLight={isLight} isGuest={isGuest} onOpenStation={props.onOpenStation} />");
    expect(panel).toContain('resetKey={`${station.id}:shorts`}');
  });

  it("the desk never links out to the 2D shorts page", () => {
    expect(desk).not.toContain('href="/shorts');
    expect(desk).not.toContain("duetEditorHref");
    expect(desk).not.toContain("stitchEditorHref");
    expect(desk).not.toContain("shortSoundEditorHref");
  });
});

describe("the player + the feed rails", () => {
  it("one video stage, play/pause surface, mute, prev/next with the position read out", () => {
    for (const needle of [
      'data-testid="world-shorts-player"',
      'data-testid="world-shorts-play-toggle"',
      'data-testid="world-shorts-prev"',
      'data-testid="world-shorts-next"',
      "worldShorts.positionLabel",
      "normalizeShortsFeed",
      "shortsFeedPath(cursor)",
      "mergeFeedItems",
    ]) {
      expect(desk, needle).toContain(needle);
    }
  });

  it("the view counts once per short, on the page's play rail with the fan code", () => {
    expect(desk).toContain("seenViews");
    expect(desk).toContain("playPathWithFanCode(shortPlayPath(item.id), currentFanCode())");
  });

  it("jump targets (parents, children, King clips) seed into the rail and play", () => {
    expect(desk).toContain("seedShortIntoFeed");
    expect(desk).toContain("normalizeShortItem");
    expect(desk).toContain("watchShort");
  });
});

describe("engagement — like, follow, share, comments, report", () => {
  it("like + follow ride the media/profile rails with optimistic flips", () => {
    expect(desk).toContain("shortLikePath(item.id, next)");
    expect(desk).toContain("creatorFollowPath(item.creator.id, next)");
  });

  it("share builds the page's own link + words from the desk seam", () => {
    expect(desk).toContain("shortShareUrl(window.location.origin, item.id, refCode)");
    expect(desk).toContain("shortShareText(item.title, item.creator.display_name)");
  });

  it("comments read + post on the media rail, and every comment carries the report dock", () => {
    expect(desk).toContain("shortCommentsPath(item.id)");
    expect(desk).toContain("normalizeShortComments");
    expect(desk).toContain('<ReportButton targetType="comment" targetId={c.id} variant="text" />');
  });

  it("the owner's duet switch rides its PATCH rail, on their own shorts only", () => {
    expect(desk).toContain("duetSettingsPath(item.id)");
    expect(desk).toContain('data-testid="world-shorts-duet-switch"');
    expect(desk).toContain("item.profile_id === myProfileId");
  });

  it("children linkage reads the duets/stitches rails", () => {
    expect(desk).toContain("shortChildrenPath(item.id, kind)");
    expect(desk).toContain("normalizeShortChildren");
  });
});

describe("the editor doors — step through, seeded, never a bounce", () => {
  it("duet, stitch and sound hand the editor station their payload kinds", () => {
    expect(desk).toContain('onOpenStation?.("visual-vibes-editor", payload)');
    expect(desk).toContain("shortDuetPayload(item.id)");
    expect(desk).toContain("shortStitchPayload(item.id)");
    expect(desk).toContain("shortSoundPayload(item.sound!.id)");
  });

  it("a video whose creator switched duets OFF offers no duet door", () => {
    expect(desk).toContain("item.duets_enabled && (");
    expect(desk).toContain('data-testid="world-shorts-duet"');
  });

  it("making a short hands over to the Video Desk station", () => {
    expect(desk).toContain('onOpenStation("video-desk")');
    expect(desk).toContain('data-testid="world-shorts-make"');
  });
});

describe("the money doors — in-world rails, embedded first", () => {
  it("the tip jar is the palace's own PortraitTip, probed like the page probes it", () => {
    expect(desk).toContain("<PortraitTip slug={item.creator.slug} isLight={isLight} isGuest={isGuest} />");
    expect(desk).toContain("tipPagePath(item.creator.slug)");
    expect(desk).toContain("parseTipPage");
  });

  it("the priced download opens the store checkout section, priced by the server's card", () => {
    expect(desk).toContain("<ShortsBuy videoId={item.id} isLight={isLight} isGuest={isGuest} />");
    expect(desk).toContain("item.download_price_cents > 0");
    expect(buy).toContain("storeItemPath(\"video\", videoId)");
    expect(buy).toContain("STORE_CHECKOUT_PATH");
    expect(buy).toContain('uiMode: "embedded"');
    expect(buy).toContain("<EmbeddedSessionCheckout clientSecret={embeddedSecret} />");
    expect(buy).toContain('data["error"] === "ALREADY_OWNED"');
  });

  it("no Bucs rail, no CreditConfirm, no price table anywhere on the desk", () => {
    expect(desk).not.toContain("confirmedFetch");
    expect(desk).not.toContain("useConfirmedApi");
    expect(buy).not.toContain("confirmedFetch");
    expect(buy).not.toContain("credit-costs");
  });
});

describe("Duet the King — the King's rail with the house pick", () => {
  it("the section reads the shared king-duet seam and credits the fan on the pick", () => {
    expect(desk).toContain("fetchKingDuetRail()");
    expect(desk).toContain('data-testid="world-shorts-king"');
    expect(desk).toContain("worldShorts.kingHousePickBadge");
    expect(desk).toContain("worldShorts.byCreator");
  });

  it("the house controls ride the same feature/lift rail, folding the server's stamp", () => {
    expect(desk).toContain("kingFeatureRequest(videoId, feature)");
    expect(desk).toContain("normalizeKingDuetCandidates");
    expect(desk).toContain("clipDuetsPath(clipId)");
    expect(desk).toContain("withKingFeaturedAt");
    expect(desk).toContain('data-testid="world-shorts-king-pick-open"');
  });

  it("open clips and picks alike can be watched in the player", () => {
    expect(desk).toContain("onWatch(c.id)");
    expect(desk).toContain("onWatch(f.id)");
  });
});

describe("guests + honest states + themes", () => {
  it("member actions pass the guest gate; the ask renders in plain words", () => {
    expect(desk).toContain("memberActionAllowed(isGuest)");
    expect(desk).toContain("guardMember");
    expect(desk).toContain('data-testid="world-shorts-guest-note"');
    expect(desk).toContain("worldShorts.guestNote");
  });

  it("loading, failed (with retry) and empty are three honest states", () => {
    expect(desk).toContain("NativeLoadingState");
    expect(desk).toContain("NativeErrorState");
    expect(desk).toContain("NativeEmptyState");
    expect(desk).toContain("worldShorts.loadErrorTitle");
    expect(desk).toContain("worldShorts.emptyMessage");
  });

  it("the desk branches its surfaces on isLight", () => {
    expect(desk).toContain('isLight ? "text-[#6B5B36]" : "text-white/50"');
    expect(desk).toContain('isLight ? "border-[#C9A84C]/40 bg-white/50" : "border-white/10 bg-white/5"');
  });
});
