/**
 * Footer social row — live profile links (Stack-50 findability lane,
 * census item 3).
 *
 * The footer's Instagram / TikTok / YouTube icons shipped as dead
 * "coming soon" spans (cursor-not-allowed, aria-disabled) long after
 * the brand's accounts went live. This suite pins the fix: the row
 * renders real <a> links to the brand's profiles — Instagram, YouTube
 * and Threads under the site's own SOCIAL_HANDLE (@bowdownvisuals,
 * social-icons.tsx), TikTok under the owner's stated @bdboss3200 —
 * and the dead-span pattern cannot come back.
 */
import { readFileSync } from "node:fs";
import { describe, it, expect } from "vitest";

const footer = readFileSync(new URL("./footer.tsx", import.meta.url), "utf8");
const socialIcons = readFileSync(
  new URL("../social-icons.tsx", import.meta.url),
  "utf8",
);

describe("footer social row — real profile links, no dead spans", () => {
  it("the profile registry is built from the site's own handles", () => {
    expect(socialIcons).toContain('SOCIAL_HANDLE = "@bowdownvisuals"');
    expect(socialIcons).toContain('TIKTOK_HANDLE = "@bdboss3200"');
    expect(socialIcons).toContain(
      "https://www.instagram.com/${SOCIAL_HANDLE.slice(1)}",
    );
    expect(socialIcons).toContain(
      "https://www.tiktok.com/${TIKTOK_HANDLE}",
    );
    expect(socialIcons).toContain(
      "https://www.youtube.com/${SOCIAL_HANDLE}",
    );
    expect(socialIcons).toContain(
      "https://www.threads.net/${SOCIAL_HANDLE}",
    );
  });

  it("all four live channels are in the registry, Threads included", () => {
    for (const key of ["instagram", "tiktok", "youtube", "threads"]) {
      expect(socialIcons).toContain(`key: "${key}"`);
    }
  });

  it("the footer renders the registry as external links", () => {
    expect(footer).toContain("SOCIAL_PROFILES.map");
    expect(footer).toContain('target="_blank"');
    expect(footer).toContain('rel="noopener noreferrer"');
    expect(footer).toContain("data-social-link={key}");
  });

  it("the dead coming-soon pattern is gone", () => {
    expect(footer).not.toContain("SOCIALS_COMING_SOON");
    expect(footer).not.toContain("coming soon");
    expect(footer).not.toContain("cursor-not-allowed");
    expect(footer).not.toContain('aria-disabled="true"');
  });

  it("the printed handle is itself a door to the first profile", () => {
    expect(footer).toContain("href={SOCIAL_PROFILES[0].href}");
    expect(footer).toContain("{SOCIAL_HANDLE}");
  });
});
