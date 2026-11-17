/**
 * SVG (traced vector) export for generated logos — Stack 20 item 5.
 *
 * Pins:
 *  1. The tracer produces a TRUE SVG from a raster logo buffer: real
 *     <path> shapes with fills, and NO raster embed — no <image>
 *     element, no data: URI. An embedded-raster "SVG" is forbidden.
 *  2. Ownership: only `logos/<the requester's own id>/…` refs in the
 *     generated-clips bucket resolve; another member's logo is
 *     refused, foreign refs are refused, traversal is refused.
 *  3. The export is FREE, like the PNG download beside it: the route
 *     handler touches no charge rail, and the logo generation prices
 *     are unchanged (the delta is ZERO — see logo.test.ts for the
 *     price contract itself).
 */
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

import {
  inspectTracedSvg,
  resolveOwnedLogoRef,
  traceLogoRasterToSvg,
} from "../../../lib/logo-vectorize";

/* 64×64 PNG: white field, one red square — the smallest raster that
   must trace into distinct filled paths. */
const FIXTURE_PNG_B64 =
  "iVBORw0KGgoAAAANSUhEUgAAAEAAAABACAIAAAAlC+aJAAAAe0lEQVR4nO3asQmAQBAAQRX7sAz7Dy3DSt7MXEQGYSe+h1su/XmMMf3Zohd4qwCtAK0ArQCtAK0ArQBtffrg2LYv9rjt5/lo/vcXKEArQCtAK0ArQCtAK0ArQCtAK0ArQCtAK0ArQCtAm/svhBWgFaAVoBWgFaAVoBWgXfnRCXvRGwlEAAAAAElFTkSuQmCC";
const fixturePng = () => Buffer.from(FIXTURE_PNG_B64, "base64");

describe("traceLogoRasterToSvg — real vectors, never a raster embed", () => {
  it("traces a raster logo into an SVG of real <path> shapes", async () => {
    const svg = await traceLogoRasterToSvg(fixturePng());
    expect(svg).toContain("<svg");
    const inspection = inspectTracedSvg(svg);
    expect(inspection.ok).toBe(true);
    expect(inspection.pathCount).toBeGreaterThanOrEqual(2);
    /* the red square survives as its own filled path */
    expect(svg.toLowerCase()).toContain('fill="#c81e1e"');
  });

  it("the traced SVG contains NO <image> element and NO data: embed", async () => {
    const svg = await traceLogoRasterToSvg(fixturePng());
    expect(svg).not.toMatch(/<image[\s>]/i);
    expect(svg).not.toMatch(/data:/i);
    expect(svg.toLowerCase()).not.toContain("base64");
  });

  it("the traced SVG carries no library/provider name", async () => {
    const svg = await traceLogoRasterToSvg(fixturePng());
    expect(svg.toLowerCase()).not.toContain("vectorizer");
    expect(svg.toLowerCase()).not.toContain("vtracer");
  });

  it("inspectTracedSvg rejects an embedded-raster fake SVG", () => {
    const fake = `<svg xmlns="http://www.w3.org/2000/svg"><image href="data:image/png;base64,${FIXTURE_PNG_B64}"/></svg>`;
    const inspection = inspectTracedSvg(fake);
    expect(inspection.hasRasterEmbed).toBe(true);
    expect(inspection.ok).toBe(false);
  });

  it("inspectTracedSvg rejects an SVG with no shapes at all", () => {
    expect(inspectTracedSvg(`<svg xmlns="http://www.w3.org/2000/svg"></svg>`).ok).toBe(false);
  });

  it("an empty buffer is refused, not traced", async () => {
    await expect(traceLogoRasterToSvg(Buffer.alloc(0))).rejects.toThrow();
  });
});

describe("resolveOwnedLogoRef — ownership identical to the PNG download path", () => {
  const me = "user-1";
  const myFile = "logos/user-1/9f2c1a.png";

  it("accepts the storage path the generation response returns", () => {
    expect(resolveOwnedLogoRef(me, { path: myFile })).toEqual({
      ok: true,
      ref: { bucket: "generated-clips", objectPath: myFile },
    });
  });

  it("accepts an r2:// storage ref to my own logo", () => {
    expect(resolveOwnedLogoRef(me, { logoUrl: `r2://generated-clips/${myFile}` }).ok).toBe(true);
  });

  it("accepts a public URL whose tail is my own logo path", () => {
    const url = `https://media.example.com/generated-clips/${myFile}`;
    expect(resolveOwnedLogoRef(me, { logoUrl: url })).toEqual({
      ok: true,
      ref: { bucket: "generated-clips", objectPath: myFile },
    });
  });

  it("refuses another member's logo as not_owned (path and URL forms)", () => {
    expect(resolveOwnedLogoRef(me, { path: "logos/user-2/abc.png" })).toEqual({
      ok: false,
      reason: "not_owned",
    });
    expect(
      resolveOwnedLogoRef(me, { logoUrl: "https://media.example.com/generated-clips/logos/user-2/abc.png" }),
    ).toEqual({ ok: false, reason: "not_owned" });
  });

  it("refuses foreign URLs and non-logo refs as invalid", () => {
    expect(resolveOwnedLogoRef(me, { logoUrl: "https://evil.example.com/cat.png" }).ok).toBe(false);
    expect(resolveOwnedLogoRef(me, { logoUrl: `r2://video-exports/${myFile}` }).ok).toBe(false);
    expect(resolveOwnedLogoRef(me, {}).ok).toBe(false);
    expect(resolveOwnedLogoRef(me, { path: "clips/user-1/abc.mp4" }).ok).toBe(false);
  });

  it("refuses traversal and nested paths", () => {
    expect(resolveOwnedLogoRef(me, { path: "logos/user-1/../user-2/abc.png" }).ok).toBe(false);
    expect(resolveOwnedLogoRef(me, { path: "logos/user-1/sub/abc.png" }).ok).toBe(false);
    expect(resolveOwnedLogoRef(me, { path: "logos/user-1/abc.svg" }).ok).toBe(false);
  });
});

describe("the svg-export route — free, like the PNG download", () => {
  const logoRouteSrc = readFileSync(new URL("../logo.ts", import.meta.url), "utf8");
  const handlerStart = logoRouteSrc.indexOf('"/generate-logo/svg-export"');
  const handler = logoRouteSrc.slice(Math.max(0, handlerStart - 200));

  it("the route is registered behind requireAuth", () => {
    expect(handlerStart).toBeGreaterThan(-1);
    expect(handler).toContain("requireAuth");
  });

  it("the handler touches NO charge rail (credit-cost delta ZERO)", () => {
    const segment = logoRouteSrc.slice(handlerStart);
    expect(segment).not.toContain("chargeGenerationReserve(");
    expect(segment).not.toContain("settleGenerationCharge(");
    expect(segment).not.toContain("refundGenerationReserve(");
    expect(segment).not.toContain("getCreditBalance(");
  });

  it("the handler serves a real file download, not a JSON wrapper", () => {
    const segment = logoRouteSrc.slice(handlerStart);
    expect(segment).toContain("image/svg+xml");
    expect(segment).toContain("Content-Disposition");
    expect(segment).toContain("my-logo-traced.svg");
  });
});
