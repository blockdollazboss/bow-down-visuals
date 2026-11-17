import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

/* ─── /free-tools surface pins (Final Stack item 12) ────────────────
   The lead-magnet page is an acquisition door, and these pins keep
   it one:
   - it talks ONLY to the public free-tools API (usage + the two
     checks) — never to the member analyzers or any credit surface;
   - the cap door is a real sign-up/login handoff carrying the
     member analyzers' home as ?next=, in both the cap state and
     the result view (the result hands off, it does not dead-end);
   - the remaining-count chip is server-fed (free-tools-remaining),
     not a local guess;
   - it docks in the tools family: the tools index links here, the
     page lives in the shared SEO shell, and both themes are
     carried (light + dark branches via useIsLightTheme);
   - no provider names anywhere in the copy. */

const read = (rel: string) => readFileSync(new URL(rel, import.meta.url), "utf8");
const page = read("../pages/free-tools.tsx");
const toolsIndex = read("../pages/seo/tools-index.tsx");
const app = read("../App.tsx");

describe("/free-tools — the lead-magnet surface", () => {
  it("is routed in App.tsx and docked from the tools index", () => {
    expect(app).toContain('<Route path="/free-tools"><FreeTools /></Route>');
    expect(toolsIndex).toContain('href="/free-tools"');
  });

  it("talks only to the public free-tools API", () => {
    expect(page).toContain('fetch("/api/free-tools/usage")');
    expect(page).toContain("/api/free-tools/${mode}-check");
    expect(page).not.toContain("/api/analyze-hook");
    expect(page).not.toContain("title-studio");
    expect(page).not.toContain("/api/credits");
    expect(page).not.toContain("chargeCredits");
  });

  it("the cap door and the result both hand off into sign-up with the member home as next", () => {
    expect(page).toContain('data-testid="free-tools-cap-door"');
    expect(page).toContain('data-testid="free-tools-result"');
    const doors = page.match(/\/signup\?next=\/analytics-hub/g) ?? [];
    expect(doors.length).toBeGreaterThanOrEqual(3); // hero CTA, cap door, result handoff (+ banner)
    expect(page).toContain("/login?next=/analytics-hub");
    expect(page).toContain("free_cap_reached");
  });

  it("the remaining-count chip is server-fed", () => {
    expect(page).toContain('data-testid="free-tools-remaining"');
    expect(page).toContain("data.free");
  });

  it("lives in the shared SEO shell and carries both themes", () => {
    expect(page).toContain("SeoPageShell");
    expect(page).toContain("useIsLightTheme");
    expect(page).toContain("isLight");
  });

  it("names no provider in its copy", () => {
    const lower = page.toLowerCase();
    for (const name of ["openai", "groq", "gemini", "openrouter", "anthropic", "gpt-"]) {
      expect(lower).not.toContain(name);
    }
  });
});
