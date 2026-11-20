/**
 * json-ld-escape.test.ts — Aikido SAST #4 (json-ld half) fix pin.
 *
 * JsonLd renders creator-controlled strings (display name, bio, album
 * and track titles) into a <script type="application/ld+json"> block on
 * public pages. Before the fix it dropped JSON.stringify(data) in raw,
 * so a stored "</script>" sequence in any of those fields broke out of
 * the block and injected markup on the site's own origin. The fix
 * mirrors the server twin's guard (api-server og-preview.ts): escape
 * "</" as "<\/" — valid JSON, parse-transparent, never a breakout.
 *
 * The serializer lives in a plain .ts module so this suite can import
 * the real function; the component wiring is pinned at source level,
 * same style as json-ld-sameas.test.ts (the .tsx cannot be imported
 * under this vitest setup).
 */
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { serializeJsonLd } from "@/components/seo/json-ld-serialize";

const jsonLdSource = readFileSync(
  new URL("../components/seo/json-ld.tsx", import.meta.url),
  "utf8",
);

const PAYLOAD = "</script><script>alert('xss')</script>";

describe("serializeJsonLd (Aikido #4 json-ld escape)", () => {
  it("a stored </script> payload in a creator display name cannot break out", () => {
    const out = serializeJsonLd({
      "@type": "Person",
      name: `DJ ${PAYLOAD}`,
    });
    // No "</" sequence survives — every one is escaped.
    expect(out).not.toContain("</");
    expect(out).toContain("<\\/script>");
    // Parse-transparent: a JSON reader sees the original text verbatim.
    expect(JSON.parse(out)).toEqual({
      "@type": "Person",
      name: `DJ ${PAYLOAD}`,
    });
  });

  it("payloads in bio, album title and track titles are all escaped", () => {
    const data = {
      "@type": "MusicAlbum",
      name: `Greatest ${PAYLOAD}`,
      description: `bio text ${PAYLOAD} trailing`,
      track: [
        { "@type": "MusicRecording", name: `Song ${PAYLOAD}` },
        { "@type": "MusicRecording", name: "Plain title" },
      ],
    };
    const out = serializeJsonLd(data);
    expect(out).not.toContain("</");
    expect(JSON.parse(out)).toEqual(data);
  });

  it("ordinary data without </ sequences is byte-identical to JSON.stringify", () => {
    const data = {
      "@type": "WebSite",
      name: "Bow Down Visuals",
      url: "https://bowdownvisuals.com",
    };
    expect(serializeJsonLd(data)).toBe(JSON.stringify(data));
  });
});

describe("JsonLd component wiring (Aikido #4)", () => {
  it("renders through serializeJsonLd, never raw JSON.stringify", () => {
    expect(jsonLdSource).toContain("serializeJsonLd(data)");
    expect(jsonLdSource).not.toContain("__html: JSON.stringify(data)");
  });
});
