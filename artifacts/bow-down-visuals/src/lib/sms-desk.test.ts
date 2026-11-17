import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

/* ─── SMS desk honesty pins (Final Stack item 11) ───────────────────
   The desk sits at an activation line: live texting is off until the
   owner's provider upgrade + registration land. These pins keep the
   surface honest — the send button is disabled by the SERVER's
   configured state (never by a local guess), the not-configured
   banner renders, consent gates the add button, and no vendor name
   or fake-success copy can creep in. */

const read = (rel: string) => readFileSync(new URL(rel, import.meta.url), "utf8");
const desk = read("../components/SmsFanDesk.tsx");
const page = read("../pages/email-list.tsx");

describe("SmsFanDesk — activation-line honesty", () => {
  it("reads the channel state from the server status door", () => {
    expect(desk).toContain("/api/email-list/sms/status");
    expect(desk).toContain("status.configured");
  });

  it("disables Send while not configured, with the reason on its face", () => {
    expect(desk).toContain("disabled={!configured || sendingId === c.id}");
    expect(desk).toContain("smsDesk.sendDisabledNote");
    expect(desk).toContain("smsDesk.notConfiguredTitle");
    expect(desk).toContain("smsDesk.notConfiguredBody");
  });

  it("never sends from the composer — drafts are saved, sends happen per campaign", () => {
    expect(desk).toContain("sms-campaigns/${campaign.id}/send");
    expect(desk).toContain('method: "POST"');
  });

  it("gates the add-subscriber button on explicit consent", () => {
    expect(desk).toContain("disabled={!phone.trim() || !consent || adding}");
    expect(desk).toContain("consent: true");
    expect(desk).toContain("smsDesk.consentLabel");
  });

  it("carries no vendor name and no fake-success copy", () => {
    expect(desk.toLowerCase()).not.toContain("twilio");
    expect(desk).not.toContain("Message sent!");
    expect(desk).not.toContain("Text sent");
  });

  it("is docked as a tab in the Email List desk (CREATE → PROMOTE home), not a standalone page", () => {
    expect(page).toContain('import SmsFanDesk from "@/components/SmsFanDesk"');
    expect(page).toContain('"texts"');
    expect(page).toContain('{tab === "texts" && <SmsFanDesk />}');
  });
});
