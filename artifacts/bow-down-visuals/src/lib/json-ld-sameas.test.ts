/**
 * json-ld-sameas.test.ts — join26 pin for the find-doors lane's named
 * leftover: the Organization JSON-LD `sameAs` must be filled from the
 * SOCIAL_PROFILES registry (components/social-icons.tsx), never left
 * empty and never hand-copied (a hand copy would drift from the
 * footer's real links). Source-level pin, same style as
 * seo-share-invariants.test.ts.
 */
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const read = (rel: string) => readFileSync(new URL(rel, import.meta.url), "utf8");

const jsonLdSource = read("../components/seo/json-ld.tsx");
const socialIconsSource = read("../components/social-icons.tsx");

function constString(source: string, name: string): string {
  const m = source.match(new RegExp(`export const ${name} = "([^"]+)";`));
  if (!m) throw new Error(`${name} not found`);
  return m[1];
}

/** Resolve the registry's href templates exactly as the code builds them. */
function registryHrefs(): string[] {
  const socialHandle = constString(socialIconsSource, "SOCIAL_HANDLE");
  const tiktokHandle = constString(socialIconsSource, "TIKTOK_HANDLE");
  const block = socialIconsSource.match(/export const SOCIAL_PROFILES = \[([\s\S]*?)\] as const;/);
  if (!block) throw new Error("SOCIAL_PROFILES block not found");
  return [...block[1].matchAll(/href: `([^`]+)`/g)].map((m) =>
    m[1]
      .replace("${SOCIAL_HANDLE.slice(1)}", socialHandle.slice(1))
      .replace("${SOCIAL_HANDLE}", socialHandle)
      .replace("${TIKTOK_HANDLE}", tiktokHandle),
  );
}

describe("ORGANIZATION_JSON_LD sameAs (join26)", () => {
  it("is derived from the SOCIAL_PROFILES registry, not a literal", () => {
    expect(jsonLdSource).toContain(
      'import { SOCIAL_PROFILES } from "@/components/social-icons";',
    );
    expect(jsonLdSource).toContain(
      "sameAs: SOCIAL_PROFILES.map((profile) => profile.href),",
    );
    expect(jsonLdSource).not.toContain("sameAs: []");
  });

  it("the registry resolves to exactly the four house profiles", () => {
    expect(registryHrefs()).toEqual([
      "https://www.instagram.com/bowdownvisuals",
      "https://www.tiktok.com/@bdboss3200",
      "https://www.youtube.com/@bowdownvisuals",
      "https://www.threads.net/@bowdownvisuals",
    ]);
  });
});
