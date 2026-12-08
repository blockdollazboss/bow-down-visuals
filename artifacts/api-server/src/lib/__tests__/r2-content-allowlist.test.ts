/**
 * r2-content-allowlist.test.ts — SOLVE-EVERYTHING Stack 2 (hole-hunt B1).
 *
 * Presigned uploads used to accept any content type and any key, so an
 * authenticated user could place an HTML/SVG payload on the public
 * media domain and have it served as active content. The allowlist in
 * lib/r2-client.ts (assertR2UploadAllowed, enforced inside both
 * presign functions) is what these tests pin.
 */
import { describe, it, expect } from "vitest";
import { assertR2UploadAllowed, R2UploadNotAllowedError } from "../r2-client";

describe("assertR2UploadAllowed — media uploads stay allowed", () => {
  it.each([
    ["user-1/clips/intro.mp4", "video/mp4"],
    ["user-1/audio/beat.mp3", "audio/mpeg"],
    ["user-1/img/cover.png", "image/png"],
    ["user-1/img/photo.jpg", "image/jpeg"],
    ["user-1/docs/contract.pdf", "application/pdf"],
    ["audio-stems/user-1/stem.wav", "audio/wav"],
    ["user-1/misc/blob.bin", "application/octet-stream"],
    ["user-1/img/anim.gif", "image/gif; charset=binary"],
  ])("allows %s as %s", (key, contentType) => {
    expect(() => assertR2UploadAllowed(key, contentType)).not.toThrow();
  });
});

describe("assertR2UploadAllowed — active content is refused", () => {
  it.each([
    ["user-1/x.html", "text/html"],
    ["user-1/x.htm", "text/html; charset=utf-8"],
    ["user-1/x.svg", "image/svg+xml"],
    ["user-1/x.xhtml", "application/xhtml+xml"],
    ["user-1/x.js", "text/javascript"],
    ["user-1/x.js", "application/javascript"],
    ["user-1/x.php", "application/x-httpd-php"],
    // Extension alone is enough: a lying content type must not smuggle
    // an active-content key past the check.
    ["user-1/evil.html", "image/png"],
    ["user-1/evil.svg", "application/octet-stream"],
    ["user-1/evil.js", "video/mp4"],
  ])("refuses %s as %s", (key, contentType) => {
    expect(() => assertR2UploadAllowed(key, contentType)).toThrow(
      R2UploadNotAllowedError,
    );
  });
});
