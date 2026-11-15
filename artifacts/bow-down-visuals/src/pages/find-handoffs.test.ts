/**
 * find-handoffs.test.ts — Stack-50 lane "find-handoffs" pins
 * (orgdesign census items 11–14).
 *
 * Company law (ONE-WEBSITE FEEL / NOTHING DIFFICULT): a state that
 * names its next step must carry a real door to it, and a door must
 * never promise what the member cannot open. Four fixes pinned here,
 * in the dead-end-doors / dead-end-handoffs source-pin style:
 *
 *  11. My Projects → Websites empty state: the "Build Website" door
 *      points at an AdminRoute-gated route, so for members it was a
 *      silent bounce to /dashboard. The gate itself stays (owner's
 *      launch call); admins keep the door, members get an honest
 *      opens-at-launch state instead.
 *  12. Interview Prep ended with no hand-off; it now carries the
 *      next-steps strip its PROMOTE siblings carry (Press Kit /
 *      Label Pitch / Promote).
 *  13. Distribute's empty-song state named the Make Song page as
 *      bare text; it now carries the door to /create?panel=song.
 *  14. Press Kit's "generate one in Branding" note was a plain
 *      span; the no-kit note now carries a door to /branding-kit.
 */
import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";

const SRC = join(__dirname, "..");
const read = (p: string) => readFileSync(join(SRC, p), "utf8");

const app = read("App.tsx");
const myProjects = read("pages/my-projects.tsx");
const interviewPrep = read("pages/interview-prep.tsx");
const distribute = read("pages/distribute.tsx");
const pressKit = read("pages/press-kit.tsx");

/** The block of `src` starting at `marker`. */
function blockAfter(src: string, marker: string, span = 3200): string {
  const i = src.indexOf(marker);
  expect(i, `marker not found: ${marker}`).toBeGreaterThanOrEqual(0);
  return src.slice(i, i + span);
}

/** One door element, from its testid to the end of its Link. */
function door(src: string, testid: string): string {
  const block = blockAfter(src, `data-testid="${testid}"`, 700);
  return block.slice(0, block.indexOf("</Link>"));
}

describe("hand-off targets are real routes", () => {
  for (const route of ["/website-builder", "/create", "/branding-kit", "/press-kit", "/label-pitch", "/promote"]) {
    it(`${route} exists in App.tsx`, () => {
      expect(app).toContain(`path="${route}"`);
    });
  }

  it("the website-builder route stays AdminRoute-gated (the gate is not opened)", () => {
    const block = blockAfter(app, 'path="/website-builder"', 300);
    expect(block).toContain("AdminRoute");
  });
});

describe("Item 11 — My Projects websites empty state is honest for members", () => {
  it("the page mirrors the gate with useIsAdmin", () => {
    expect(myProjects).toContain('import { useIsAdmin } from "@/lib/use-is-admin";');
    expect(myProjects).toContain("const isAdmin = useIsAdmin();");
  });

  it("the Build Website door renders only for admins", () => {
    const block = blockAfter(myProjects, 't("myProjects.noWebsites")', 2400);
    expect(block.indexOf("isAdmin ? (")).toBeGreaterThanOrEqual(0);
    expect(block.indexOf("isAdmin ? (")).toBeLessThan(block.indexOf('href="/website-builder"'));
  });

  it("members get the opens-at-launch state, not a door", () => {
    const block = blockAfter(myProjects, 't("myProjects.noWebsites")', 2400);
    expect(block).toContain('data-testid="my-projects-builder-opens-at-launch"');
    expect(block).toContain('t("myProjects.builderOpensAtLaunch")');
    const note = blockAfter(block, 'data-testid="my-projects-builder-opens-at-launch"', 300);
    expect(note).not.toContain("href=");
  });
});

describe("Item 12 — Interview Prep hands off to its PROMOTE family", () => {
  it("the next-steps section renders after the session results", () => {
    expect(interviewPrep.indexOf('data-testid="interview-prep-next-steps"')).toBeGreaterThan(
      interviewPrep.indexOf("session.disclaimer"),
    );
  });

  it("carries doors to press kit, label pitch and promote", () => {
    const block = blockAfter(interviewPrep, 'data-testid="interview-prep-next-steps"');
    expect(block).toContain('href="/press-kit"');
    expect(block).toContain('href="/label-pitch"');
    expect(block).toContain('href="/promote"');
  });

  it("each door is one unconditional element (both themes reach it)", () => {
    for (const testid of [
      "interview-prep-handoff-press-kit",
      "interview-prep-handoff-label-pitch",
      "interview-prep-handoff-promote",
    ]) {
      expect(door(interviewPrep, testid)).not.toContain("isLight");
    }
  });
});

describe("Item 13 — Distribute's empty-song state carries the Make Song door", () => {
  it("the door sits inside the empty state, after the state marker", () => {
    const block = blockAfter(distribute, "songs.length === 0", 1200);
    expect(block).toContain('data-testid="distribute-make-song-door"');
    expect(block).toContain('href="/create?panel=song"');
    expect(block).toContain('t("distribute.make_a_song")');
  });

  it("the door is one unconditional element (both themes reach it)", () => {
    expect(door(distribute, "distribute-make-song-door")).not.toContain("isLight");
  });
});

describe("Item 14 — Press Kit's no-kit note carries the Branding Kit door", () => {
  it("only the no-kit outcome arms the door", () => {
    const none = blockAfter(pressKit, 't("press-kit.brandKit.none"', 400);
    expect(none).toContain("setBrandImportNeedsKit(true)");
    expect(pressKit).toContain("setBrandImportNeedsKit(false)");
  });

  it("the door renders beside the note, gated on the no-kit flag", () => {
    expect(pressKit).toContain("brandImportNote && brandImportNeedsKit");
    const block = blockAfter(pressKit, "brandImportNote && brandImportNeedsKit", 700);
    expect(block).toContain('href="/branding-kit"');
    expect(block).toContain('data-testid="press-kit-brand-kit-door"');
  });

  it("the door is one unconditional element (both themes reach it)", () => {
    expect(door(pressKit, "press-kit-brand-kit-door")).not.toContain("isLight");
  });
});

describe("the new copy is keyed in all 10 catalogs, English-verbatim outside en", () => {
  const LOCALES = ["en", "es", "fr", "pt", "de", "it", "hi", "ar", "ja", "ko"] as const;
  const cats = Object.fromEntries(
    LOCALES.map((l) => [l, JSON.parse(read(`locales/${l}.json`)) as Record<string, Record<string, string>>]),
  );
  const KEYS: [string, string][] = [
    ["myProjects", "builderOpensAtLaunch"],
    ["distribute", "make_a_song"],
    ["interviewPrep", "handoffLabelPitch"],
    ["interviewPrep", "handoffPressKit"],
    ["interviewPrep", "handoffPromote"],
    ["interviewPrep", "nextStepsBlurb"],
    ["interviewPrep", "nextStepsTitle"],
  ];
  for (const [ns, key] of KEYS) {
    it(`${ns}.${key} exists non-empty everywhere and matches en outside en`, () => {
      const enVal = cats.en[ns]?.[key];
      expect(typeof enVal).toBe("string");
      expect(enVal.length).toBeGreaterThan(0);
      for (const loc of LOCALES.slice(1)) {
        expect(cats[loc][ns]?.[key], `${ns}.${key} missing in ${loc}`).toBe(enVal);
      }
    });
  }
});
