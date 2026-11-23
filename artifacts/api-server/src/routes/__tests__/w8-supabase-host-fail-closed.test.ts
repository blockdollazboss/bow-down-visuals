/**
 * w8-supabase-host-fail-closed.test.ts — W8-D03 pin.
 *
 * sample-pack/zip and transcribe pin caller URLs to the project's
 * Supabase host, but the pin used to be conditional: an unset
 * SUPABASE_URL disabled it entirely (sample-pack then zipped and
 * RETURNED any https:// target's bytes — a full read-SSRF), and a
 * malformed one made transcribe log a warning and skip the check.
 * Both routes now fail closed and fetch through the house SSRF
 * guard (lib/safe-fetch) so a storage-host URL cannot redirect the
 * fetch elsewhere. This pin holds those three properties per file.
 */
import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

const SRC = fileURLToPath(new URL("../../", import.meta.url));
const read = (rel: string) => readFileSync(SRC + rel, "utf8");

describe("W8-D03 Supabase-host allowlist fails closed", () => {
  it("sample-pack/zip refuses when SUPABASE_URL is unset or malformed", () => {
    const source = read("routes/generate/sample-pack.ts");
    // The old fail-open conditional is gone.
    expect(source).not.toContain("supabaseHost && host !== supabaseHost");
    // Fail-closed refusal on a missing/unparseable storage host.
    expect(source).toContain("if (!supabaseHost) {");
    expect(source).toContain('if (host !== supabaseHost) {');
    // Downloads go through the guard (redirect hops re-validated).
    expect(source).toContain("await fetchPublicUrl(u, {");
    expect(source).not.toContain("await fetch(u, {");
  });

  it("transcribe refuses when SUPABASE_URL is unset or malformed", () => {
    const source = read("routes/transcribe.ts");
    // The old warn-and-skip leg is gone.
    expect(source).not.toContain("skipping SSRF host check");
    // Fail-closed: unverifiable host OR mismatch → same house refusal.
    expect(source).toContain("if (!allowedHost || parsedUrl.hostname !== allowedHost) {");
    // HEAD + download go through the guard.
    expect(source).toContain("await fetchPublicUrl(audioUrl, {");
    expect(source).not.toContain("await fetch(audioUrl, {");
  });
});
