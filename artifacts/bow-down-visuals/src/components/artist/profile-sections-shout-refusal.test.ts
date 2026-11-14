/**
 * Shout Wall — a refused shout must SAY why (moderation-enforcement
 * 4/4, Nov 14, 2026).
 *
 * THE GAP THIS PINS SHUT: every other posting seam surfaces the
 * API's refusal — a moderation pause answers 403 with member-facing
 * copy naming the pause and its end date, and the composers render
 * it through plainErrorText. The Shout Wall's send() caught
 * everything into a bare comment ("auth wall or error — leave the
 * draft in place"), so a paused member's shout silently did
 * nothing: no post, no words, no idea why.
 *
 * THE PIN: the wall now keeps the draft (nothing written is lost)
 * AND lands the refusal in a sendError state rendered as an alert
 * under the composer, translated by plainErrorText — which passes
 * the server's plain sentence through verbatim and never renders a
 * raw code. If the catch goes silent again, this fails.
 *
 * The FE suite runs in node (no DOM), so these tests pin the
 * machine in source — the house pattern for this file's family.
 */
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const src = readFileSync(new URL("./profile-sections.tsx", import.meta.url), "utf8");

describe("the Shout Wall surfaces a refused send", () => {
  it("the send catch lands the refusal in sendError via plainErrorText — never a silent catch", () => {
    expect(src).toContain("const [sendError, setSendError] = useState<string | null>(null);");
    expect(src).toContain(
      'setSendError(plainErrorText(e, "Couldn\'t post that shout — your words are still here; try again."));',
    );
    expect(src).not.toContain("catch { /* auth wall or error — leave the draft in place */ }");
  });

  it("a fresh send clears the old refusal before trying again", () => {
    expect(src).toContain("setSendError(null);");
  });

  it("the refusal renders as an alert under the composer for a signed-in member", () => {
    expect(src).toContain("{!preview && user && sendError && (");
    expect(src).toContain('role="alert"');
    expect(src).toContain("{sendError}");
  });
});
