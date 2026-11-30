/**
 * dead-end-doors.test.ts — Lane J3 (stack900) dead-end audit pins.
 *
 * Company law (NOTHING DIFFICULT): an empty state, an error state, or a
 * success moment that names its next step but offers no door to it is a
 * defect. The audit found five live instances; each fix is pinned here:
 * the door exists, it sits INSIDE the state it rescues (after the state
 * marker in source order), it points at a route that exists in App.tsx,
 * and it renders unconditionally within the state block — the themed
 * container branches on isLight, the door does not, so both themes get it.
 */
import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";

const SRC = join(__dirname, "..");
const read = (p: string) => readFileSync(join(SRC, p), "utf8");

const app = read("App.tsx");
const reserve = read("components/MadeToOrderReserve.tsx");
const gameLinks = read("components/GameLinksSettings.tsx");
const myMusic = read("pages/my-music.tsx");
const earnings = read("pages/earnings.tsx");
const memberships = read("pages/memberships.tsx");
const saved = read("pages/saved.tsx");
const discordRoles = read("components/DiscordRoleSyncSettings.tsx");
const en = JSON.parse(read("locales/en.json")) as Record<string, Record<string, string>>;

/** The block of `src` starting at `marker` — used to prove a door lives
 *  inside the state it belongs to, not somewhere else on the page. */
function blockAfter(src: string, marker: string, span = 2400): string {
  const i = src.indexOf(marker);
  expect(i, `marker not found: ${marker}`).toBeGreaterThanOrEqual(0);
  return src.slice(i, i + span);
}

describe("dead-end doors — targets are real routes", () => {
  for (const route of ["/storefronts", "/explore", "/brand-deals", "/my-shop", "/promote"]) {
    it(`${route} exists in App.tsx`, () => {
      expect(app).toContain(`path="${route}"`);
    });
  }
});

describe("Made-to-order reserve — success door (Wave 2, census area 3 cand. 3)", () => {
  it("/library exists in App.tsx", () => {
    expect(app).toContain('path="/library"');
  });

  it("the success state carries a door to Library → Purchases, where the proof is approved", () => {
    const block = blockAfter(reserve, 'data-testid="made-to-order-reserved"', 900);
    expect(block).toContain('data-testid="made-to-order-library-door"');
    expect(block).toContain('href="/library?tab=purchases"');
    expect(block).toContain('t("shop.reserveLibraryLink")');
  });
});

describe("Game Links settings — empty-state door (Wave 2, census area 3 cand. 4)", () => {
  it("/link-game exists in App.tsx", () => {
    expect(app).toContain('path="/link-game"');
  });

  it("the empty state carries a door to /link-game, where linking happens", () => {
    const block = blockAfter(gameLinks, 'data-testid="game-links-empty"', 900);
    expect(block).toContain('data-testid="game-links-link-door"');
    expect(block).toContain('href="/link-game"');
    expect(block).toContain('t("gameLink.pageTitle")');
  });
});

describe("My Music — empty library door", () => {
  it("the empty state carries a door to /storefronts", () => {
    const block = blockAfter(myMusic, 't("myMusic.nothing_here_yet")');
    expect(block).toContain('data-testid="my-music-browse-drops"');
    expect(block).toContain('href="/storefronts"');
    expect(block).toContain('t("myMusic.browse_the_drops")');
    expect(en.myMusic.nothing_here_yet).toBe("Nothing here yet");
    expect(en.myMusic.browse_the_drops).toBe("Browse the drops");
  });

  it("the door is one unconditional element (both themes reach it)", () => {
    const block = blockAfter(myMusic, 'data-testid="my-music-browse-drops"', 400);
    const doorOnly = block.slice(0, block.indexOf("</Link>"));
    expect(doorOnly).not.toContain("isLight");
    expect(doorOnly).toContain('t("myMusic.browse_the_drops")');
    expect(en.myMusic.browse_the_drops).toBe("Browse the drops");
  });
});

describe("Earnings — every failure surface has a working retry", () => {
  it("one shared reload backs the page", () => {
    expect(earnings).toContain("const reload = () => { setFailed(false); setData(null); setReloadKey((k) => k + 1); };");
    expect(earnings).toContain("onClick={reload}");
  });

  it("all seven source cards receive the retry", () => {
    /* Seven since 0325 added the Performance bookings card beside
       the six from 0323 (Shoutouts + Tip jar beside Store sales,
       Beats, Memberships and Brand deals) — every card keeps a
       working retry, none is a dead end. */
    expect(earnings.match(/onRetry=\{reload\}/g)).toHaveLength(7);
    const block = blockAfter(earnings, 'data-testid="earnings-source-retry"', 500);
    expect(block).toContain("Try again");
    expect(earnings).toContain("onClick={onRetry}");
  });

  it("the tips card error carries its own retry button", () => {
    /* Joined stack1400: the stage-tips work added earlier-page uses of
       the same status expression (the header totals), so anchor on
       the Tips card's own error branch — the '? (' form is unique to
       it (the card and its retry are unchanged). */
    const block = blockAfter(earnings, 'sources.tips.status === "error" ? (', 900);
    expect(block).toContain('data-testid="earnings-tips-retry"');
    expect(block).toContain("onClick={reload}");
  });

  it("the pending-payout card re-runs its own fetch on retry", () => {
    expect(earnings).toContain('data-testid="earnings-payout-retry"');
    expect(earnings).toContain("}, [getToken, reloadKey]);");
  });
});

describe("Earnings — zero state hands back to the surfaces that fill it", () => {
  it("renders only on a complete honest zero (never over a partial load)", () => {
    expect(earnings).toContain('data-testid="earnings-zero-next-steps"');
    expect(earnings).toContain("data.totalCents === 0 && !data.partial");
  });

  it("carries the three doors: sell, deals, promote", () => {
    const block = blockAfter(earnings, 'data-testid="earnings-zero-next-steps"', 2600);
    expect(block).toContain('href="/my-shop"');
    expect(block).toContain('href="/brand-deals"');
    expect(block).toContain('href="/promote"');
  });
});

describe("Memberships — 'Your memberships' empty door", () => {
  it("the empty fan-club card carries a door to /explore", () => {
    const block = blockAfter(memberships, 't("memberships.youReNotMemberOf")');
    expect(block).toContain('data-testid="memberships-find-creators"');
    expect(block).toContain('href="/explore"');
    expect(block).toContain('t("memberships.findCreatorsToJoin")');
    expect(en.memberships.youReNotMemberOf).toContain("You're not a member of any fan club yet");
    expect(en.memberships.findCreatorsToJoin).toBe("Find creators to join");
  });
});

describe("Saved — empty bookmarks door", () => {
  it("the empty state carries a door to /explore", () => {
    const block = blockAfter(saved, 't("saved.nothing_saved_here_yet")');
    expect(block).toContain('data-testid="saved-explore-door"');
    expect(block).toContain('href="/explore"');
    expect(block).toContain('t("saved.explore_what_s_out_there")');
    expect(en.saved.nothing_saved_here_yet).toContain("Nothing saved here yet");
    expect(en.saved.explore_what_s_out_there).toBe("Explore what's out there");
  });

  it("the pre-existing error retry is untouched", () => {
    expect(saved).toContain("setRetryNonce((n) => n + 1)");
  });
});

describe("Discord role sync — prerequisite states carry doors (S50 W2-19/W2-20)", () => {
  it("the guild-missing state is a door to the Discord bot settings", () => {
    const gi = discordRoles.indexOf('data-testid="discord-roles-guild-door"');
    const door = discordRoles.slice(Math.max(0, gi - 200), gi + 200);
    expect(discordRoles.indexOf("!mappings.guild_id")).toBeLessThan(discordRoles.indexOf('data-testid="discord-roles-guild-door"'));
    expect(door).toContain('href="/go-live?tab=discord"');
    expect(door).toContain("discordRoles.guildMissing");
    expect(app).toContain('path="/go-live"');
    expect(app).toContain('<Redirect to="/go-live?tab=discord" />');
  });

  it("the no-tiers state is a door to /memberships", () => {
    const ti = discordRoles.indexOf('data-testid="discord-roles-no-tiers-door"');
    const door = discordRoles.slice(Math.max(0, ti - 200), ti + 200);
    expect(discordRoles.indexOf("mappings.tiers.length === 0")).toBeLessThan(discordRoles.indexOf('data-testid="discord-roles-no-tiers-door"'));
    expect(door).toContain('href="/memberships"');
    expect(door).toContain("discordRoles.noTiers");
    expect(app).toContain('path="/memberships"');
  });
});

describe("QR sign-in — success and error doors (Stack50 W3 C-01)", () => {
  const qrLogin = read("pages/qr-login.tsx");

  it("the done state carries a door onward to /dashboard", () => {
    const block = blockAfter(qrLogin, 't("qrLogin.approved_2")', 900);
    expect(block).toContain('data-testid="qr-login-continue-door"');
    expect(block).toContain('setLocation("/dashboard")');
    expect(app).toContain('path="/dashboard"');
    expect(en.qrLogin.approved_2).toBe("Approved!");
  });

  it("the error state carries a retry and a back-to-sign-in door", () => {
    const block = blockAfter(qrLogin, 't("qrLogin.something_went_wrong")', 1200);
    expect(block).toContain('data-testid="qr-login-retry-door"');
    expect(block).toContain("window.location.reload()");
    expect(block).toContain('data-testid="qr-login-signin-door"');
    expect(block).toContain('setLocation("/login")');
    expect(app).toContain('path="/login"');
    expect(en.qrLogin.something_went_wrong).toBe("Something Went Wrong");
  });
});

describe("Join-the-list landing — success and not-found doors (Stack50 W3 C-02)", () => {
  const join = read("pages/join.tsx");

  it("the not-found state carries a door home", () => {
    const block = blockAfter(join, 't("auth.listNotFound")', 1200);
    expect(block).toContain('data-testid="join-notfound-home-door"');
    expect(block).toContain('href="/"');
    expect(block).toContain('t("auth.goHome")');
  });

  it("the done state carries Explore and home doors", () => {
    const block = blockAfter(join, 't("auth.joinedTitle")', 1600);
    expect(block).toContain('data-testid="join-done-explore-door"');
    expect(block).toContain('href="/explore"');
    expect(block).toContain('t("auth.seeWhatsOn")');
    expect(block).toContain('data-testid="join-done-home-door"');
    expect(block).toContain('t("auth.goHome")');
    expect(app).toContain('path="/explore"');
  });
});

describe("Unlock gate — load-error card (Stack50 W3 C-03)", () => {
  const unlock = read("pages/unlock.tsx");

  it("the error state is a card with a refetch retry and a home door, not a bare paragraph", () => {
    const block = blockAfter(unlock, 'data-testid="unlock-load-error"', 1400);
    expect(block).toContain('data-testid="unlock-retry-door"');
    expect(block).toContain("setRetryNonce((n) => n + 1)");
    expect(block).toContain('data-testid="unlock-home-door"');
    expect(block).toContain('href="/"');
  });

  it("the retry nonce actually re-runs the gate fetch", () => {
    expect(unlock).toContain("}, [slug, retryNonce]);");
  });
});

describe("Splits agreement — load-error card (Stack50 W4 C4-05)", () => {
  const splits = read("pages/splits-agreement.tsx");

  it("the error state is a card with a refetch retry and a home door, not a bare paragraph", () => {
    const block = blockAfter(splits, 'data-testid="splits-load-error"', 1400);
    expect(block).toContain('data-testid="splits-retry-door"');
    expect(block).toContain("setRetryNonce((n) => n + 1)");
    expect(block).toContain('data-testid="splits-home-door"');
    expect(block).toContain('href="/"');
    expect(block).toContain('t("notFound.backToHome")');
    expect(app).toContain('path="/splits/:slug"');
  });

  it("the retry nonce actually re-runs the agreement fetch", () => {
    expect(splits).toContain("}, [slug, retryNonce, t]);");
  });

  it("the page's strings ride the splitsAgreement namespace, not literals", () => {
    expect(splits).toContain('t("splitsAgreement.loading")');
    expect(splits).toContain('t("splitsAgreement.notFound")');
    expect(splits).toContain('t("splitsAgreement.badge")');
    expect(splits).toContain('t("splitsAgreement.agreedShares")');
    expect(splits).not.toContain("Loading the split agreement");
    expect(splits).not.toContain("Royalty split agreement");
  });

  it("splitsAgreement keys exist in all 10 catalogs, English-verbatim outside en (UNREVIEWED)", { timeout: 60_000 }, () => {
    const en = JSON.parse(read("locales/en.json")) as Record<string, Record<string, string>>;
    const ns = en.splitsAgreement;
    expect(ns).toBeTruthy();
    expect(Object.keys(ns).sort()).toEqual([
      "agreedShares", "agreementVersion", "badge", "effective", "loadFailed",
      "loading", "madeWith", "madeWithTagline", "notFound", "pageDescription",
      "pageTitle", "retry",
    ]);
    for (const loc of ["ar", "de", "es", "fr", "hi", "it", "ja", "ko", "pt"]) {
      const cat = JSON.parse(read(`locales/${loc}.json`)) as Record<string, Record<string, string>>;
      expect(cat.splitsAgreement, loc).toEqual(ns);
    }
  });
});

describe("Groups / Events — empty-box CTAs (Stack50 W3 C-04)", () => {
  const groups = read("pages/groups.tsx");
  const events = read("pages/events.tsx");

  it("the groups empty box carries the create CTA and a sign-in door", () => {
    const block = blockAfter(groups, 't("groups.no_groups_found")', 1400);
    expect(block).toContain('data-testid="groups-empty-create-door"');
    expect(block).toContain("setShowCreate(true)");
    expect(block).toContain('data-testid="groups-empty-signin-door"');
    expect(block).toContain('href="/login"');
    expect(en.groups.no_groups_found).toBe("No groups found.");
  });

  it("the events empty box carries the create CTA and a sign-in door", () => {
    const block = blockAfter(events, 't("events.nothing_on_the_calendar")', 1600);
    expect(block).toContain('data-testid="events-empty-create-door"');
    expect(block).toContain("setShowCreate(true)");
    expect(block).toContain('data-testid="events-empty-signin-door"');
    expect(block).toContain('href="/login"');
    expect(en.events.nothing_on_the_calendar).toBe("Nothing on the calendar.");
  });
});
