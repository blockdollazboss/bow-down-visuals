/**
 * AccountSettingsDesk — honest load standard (STACK-50 census
 * item 10). The World's home for the Settings page remainder:
 * thirteen cards, each on its 2D twin's own rails, held to the
 * twins' own honesty rules —
 *
 * - the change-email door is the join23 door behavior for behavior:
 *   the same format + same-as-current refusals in place, the save on
 *   supabase.auth.updateUser, the pending state read off
 *   user.new_email, refusals surfaced in plain words;
 * - every prefs board orders failed (error + retry) before its
 *   switches, and every optimistic toggle reverts on failure — the
 *   switch never claims a state the rail refused;
 * - push rides the push-client seam exactly like the card (support
 *   check → config → subscription), categories revert whole;
 * - sounds write through the signature-sound engine gate on load,
 *   on save and on revert, so a flipped-off kind's test goes silent;
 * - Discord + API keys treat 503 as "isn't switched on yet", keep a
 *   failed first load in its own error state, and never blank a
 *   loaded board on a later failed refresh (statusLoadedRef /
 *   loadedRef gates);
 * - secrets (fresh key, fresh signing secret) render in their
 *   shown-once blocks only, from the create answer itself;
 * - webhook delivery history: a failed read is its own error line,
 *   never "no deliveries yet";
 * - the Vault starts on the card's rail, polls on the card's 3s
 *   tick, stops at done/failed, and unmount stops the timer.
 */
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const read = (rel: string) => readFileSync(new URL(rel, import.meta.url), "utf8");
const src = read("./AccountSettingsDesk.tsx");
const panel = read("../StationPanel.tsx");
const seam = read("../../../lib/world/account-settings.ts");

const slice = (s: string, startMarker: string, endMarker: string) => {
  const a = s.indexOf(startMarker);
  const b = s.indexOf(endMarker, a);
  expect(a, startMarker).toBeGreaterThanOrEqual(0);
  expect(b, endMarker).toBeGreaterThan(a);
  return s.slice(a, b);
};

describe("the desk carries all thirteen remainder cards on their own testids", () => {
  it("every section renders under its world-settings testid", () => {
    for (const id of [
      "world-settings-email", "world-settings-sounds", "world-settings-push",
      "world-settings-month-wrapped", "world-settings-currency",
      "world-settings-viral-spike", "world-settings-second-life",
      "world-settings-feedback", "world-settings-group-digest",
      "world-settings-content-warnings", "world-settings-discord",
      "world-settings-developer", "world-settings-vault",
    ]) {
      expect(src, id).toContain(`testid="${id}"`);
    }
    expect(src).toContain('data-testid="world-account-settings-desk"');
  });

  it("every rail comes from the seam — no endpoint is re-typed in the desk", () => {
    for (const path of [
      "/api/sound-prefs", "/api/pitch-fix/feedback-prefs", "/api/viral-spike-prefs",
      "/api/month-wrapped/prefs", "/api/group-digest-prefs", "/api/second-life/prefs",
      "/api/discord/status", "/api/discord/webhook", "/api/api-keys",
      "/api/api-webhooks", "/api/account/vault",
    ]) {
      expect(seam, path).toContain(`"${path}"`);
      expect(src, path).not.toContain(`"${path}"`);
    }
  });
});

describe("EmailSection — the join23 door, behavior for behavior", () => {
  const email = slice(src, "function EmailSection", "/* ═══ Device notifications");

  it("saves through supabase.auth.updateUser with the new email only", () => {
    expect(email).toContain("await getSupabase().auth.updateUser({ email })");
    expect(email).toContain("setSentTo(email)");
  });

  it("the pending state reads off user.new_email, like the door", () => {
    expect(email).toContain("const pendingEmail = sentTo ?? user.new_email ?? null;");
    expect(email).toContain('data-testid="world-settings-email-pending"');
  });

  it("format and same-as-current refusals land in place before any save", () => {
    expect(email.indexOf("/^[^\\s@]+@[^\\s@]+\\.[^\\s@]+$/")).toBeLessThan(email.indexOf("getSupabase()"));
    expect(email).toContain("email.toLowerCase() === currentEmail.toLowerCase()");
    expect(email).toContain('data-testid="world-settings-email-error"');
    expect(email).toContain("setError(error.message)");
  });
});

describe("PushSection — the card's seam order and whole-map revert", () => {
  const push = slice(src, "function PushSection", "/* ═══ Signature sounds");

  it("checks support, then config, then the device subscription", () => {
    expect(push.indexOf("pushSupport()")).toBeLessThan(push.indexOf("fetchPushConfig(deps)"));
    expect(push.indexOf("fetchPushConfig(deps)")).toBeLessThan(push.indexOf("hasPushSubscription()"));
    expect(push).toContain('setMaster("not-configured")');
  });

  it("the master rides subscribe/unsubscribe; categories revert the whole map", () => {
    expect(push).toContain("await subscribeToPush(deps)");
    expect(push).toContain("await unsubscribeFromPush(deps)");
    expect(push).toContain("setPrefs(await updatePushPreferences(deps, { [key]: next }))");
    expect(push).toContain("setPrefs(previous);");
  });

  it("honest master states render words, never a dead switch", () => {
    expect(push).toContain('data-testid="world-settings-push-state"');
    expect(push).toContain("settings.pushNotConfigured");
    expect(push).toContain("settings.pushDenied");
  });
});

describe("SoundSection — the engine gate hears every write", () => {
  const sound = slice(src, "function SoundSection", "/* ═══ One-switch cards");

  it("load, save and revert all push through signatureSounds.setPrefs", () => {
    expect(sound.match(/signatureSounds\.setPrefs\(/g)?.length).toBeGreaterThanOrEqual(4);
    expect(sound).toContain("setPrefs({ ...prefs, [key]: prev }); // revert on failure");
  });

  it("the test buttons play through the same gate", () => {
    expect(sound).toContain("playSignatureSound(row.testKind)");
  });

  it("failed load is an error row with retry before any switch renders", () => {
    expect(sound.indexOf("loadError ? (")).toBeLessThan(sound.indexOf("world-settings-sounds-master"));
  });
});

describe("EnabledToggleSection — one-switch cards revert and never fake on", () => {
  const tog = slice(src, "function EnabledToggleSection", "/* ═══ Second Life");

  it("a failed load is the error row; the switch waits for a real value", () => {
    expect(tog).toContain("disabled={enabled === null || saving}");
    expect(tog.indexOf("loadError ? (")).toBeLessThan(tog.indexOf("SwitchRow"));
  });

  it("a failed save puts the previous value back", () => {
    expect(tog).toContain("setEnabled(prev); // revert on failure");
    expect(tog).toContain("setEnabled(d.enabled ?? nextValue);");
  });
});

describe("SecondLifeSection — decisions complete in-World", () => {
  const life = slice(src, "function SecondLifeSection", "/* ═══ Price display currency");

  it("watch toggle is optimistic with revert; prefs and queue load together", () => {
    expect(life).toContain("setPrefs({ watch_enabled: prev }); // revert on failure");
    expect(life).toContain("Promise.all(["));
    expect(life).toContain("SECOND_LIFE_REVIVALS_PATH");
  });

  it("approve unlocks the plan in place; dismiss removes the row", () => {
    expect(life).toContain("setApprovedIds((s) => new Set(s).add(revival.id));");
    expect(life).toContain("setRevivals((rows) => (rows ?? []).filter((r) => r.id !== revival.id));");
    expect(life).toContain("secondLifeDecisionPath(revival.id)");
    expect(life).toContain("href={step.createLink}");
  });
});

describe("GroupDigestSection + ContentWarningSection — revert rules hold", () => {
  it("digest saves revert the whole board on failure", () => {
    const digest = slice(src, "function GroupDigestSection", "/* ═══ Content warnings");
    expect(digest).toContain("setPrefs(prev); // revert on failure");
    expect(digest).toContain("pickGroupDigestPrefs(d, optimistic)");
  });

  it("content warnings ride the social-api helpers and revert the list", () => {
    const cw = slice(src, "function ContentWarningSection", "/* ═══ Discord webhook");
    expect(cw).toContain("getContentWarningPreferences(getAccessToken)");
    expect(cw).toContain("setContentWarningPreferences(getAccessToken, nextList)");
    expect(cw).toContain("setHidden(prev);");
    expect(cw).toContain("CONTENT_WARNING_DISPLAY_NAMES[label]");
  });
});

describe("DiscordSection — 503 is honest, a loaded board never blanks", () => {
  const discord = slice(src, "function DiscordSection", "/* ═══ Developer — API keys");

  it("503 renders the not-switched-on state, not the error card", () => {
    expect(discord).toContain("if (res.status === 503) {");
    expect(discord).toContain('data-testid="world-settings-discord-unavailable"');
  });

  it("the first-load gate: later failed refreshes keep the loaded board", () => {
    expect(discord).toContain("if (!statusLoadedRef.current) setLoadError(true);");
    expect(discord).toContain("statusLoadedRef.current = true;");
  });

  it("save posts the card's body shape; a failed disconnect speaks up", () => {
    expect(discord).toContain("body.webhook_url = url.trim();");
    expect(discord).toContain("mention_everyone: mentionEveryone");
    expect(discord).toContain("Couldn't disconnect — Discord announcements are still on — try again.");
    expect(discord).toContain("if (!res.ok) throw new Error(apiErrorMessage(data, \"Couldn't save.\"));");
  });
});

describe("DeveloperSection — secrets shown once, the cap in the server's words", () => {
  const dev = slice(src, "function DeveloperSection", "/* ─── API webhooks");

  it("503 is the not-switched-on state; the loadedRef gate guards the error state", () => {
    expect(dev).toContain("if (res.status === 503) {");
    expect(dev).toContain('data-testid="world-settings-developer-unavailable"');
    expect(dev).toContain("if (!loadedRef.current) setLoadError(true);");
  });

  it("the fresh key renders only from the create answer, with its copy + hide controls", () => {
    expect(dev).toContain("setFreshKey(data.plaintext ?? null);");
    expect(dev).toContain('data-testid="world-settings-developer-fresh"');
    expect(dev).toContain("Copy this key now — it is shown only once.");
    expect(dev).toContain("navigator.clipboard.writeText(freshKey)");
  });

  it("the cap refusal surfaces the server's own words via apiErrorMessage", () => {
    expect(dev).toContain("if (!res.ok) throw new Error(apiErrorMessage(data, \"create failed\"));");
    expect(dev).toContain("activeKeyCountOf(load)");
    expect(dev).toContain("activeKeyLimitOf(load)");
  });

  it("revoke rides the per-key DELETE rail", () => {
    expect(dev).toContain("fetch(apiKeyPath(id), { method: \"DELETE\"");
  });
});

describe("DeveloperWebhooks — independent load, honest history", () => {
  const hooks = slice(src, "function DeveloperWebhooks", "/* ═══ The Vault");

  it("a failed hooks load is its own plain state, never the keys board's problem", () => {
    expect(hooks).toContain('data-testid="world-settings-webhooks-unavailable"');
    expect(hooks).toContain("setUnavailable(true);");
  });

  it("the fresh secret renders only from the create answer", () => {
    expect(hooks).toContain("setFreshSecret(data.secret ?? null);");
    expect(hooks).toContain("Copy this signing secret now — it is shown only once.");
  });

  it("a failed delivery read is an error line BEFORE the empty state can render", () => {
    expect(hooks.indexOf("deliveriesFailed ? (")).toBeLessThan(hooks.indexOf("deliveries.length === 0 ? ("));
    expect(hooks).toContain('data-testid="world-settings-webhooks-deliveries-error"');
    expect(hooks).toContain('t("webhookDeliveries.loadError")');
  });

  it("pause/resume/delete ride the per-hook rails", () => {
    expect(hooks).toContain("fetch(apiWebhookPath(id), {");
    expect(hooks).toContain('body: JSON.stringify({ status })');
    expect(hooks).toContain("method: \"DELETE\"");
    expect(hooks).toContain("webhookDeliveriesPath(id)");
  });
});

describe("VaultSection — start, poll on the card's tick, stop at the end", () => {
  const vault = slice(src, "function VaultSection", "/* ═══ The desk");

  it("starts on the POST rail and polls the job path every 3 seconds", () => {
    expect(vault).toContain("const VAULT_POLL_MS = 3000;");
    expect(vault).toContain("authedFetch(VAULT_PATH, { method: \"POST\" })");
    expect(vault).toContain("authedFetch(vaultJobPath(jobId))");
    expect(vault).toContain("if (next.state === \"queued\" || next.state === \"active\") startPolling(next.jobId);");
  });

  it("polling stops at done/failed and on unmount", () => {
    expect(vault).toContain("if (next.state === \"done\" || next.state === \"failed\") stopPolling();");
    expect(vault).toContain("useEffect(() => stopPolling, []);");
  });

  it("the download renders only from a ready view with a link", () => {
    expect(vault).toContain('data-testid="world-settings-vault-download"');
    expect(vault).toContain("t(\"settings.vaultLinkPending\")");
    expect(vault).toContain("formatVaultBytes(view.result.sizeBytes)");
  });
});

describe("StationPanel wiring — stacked at My Studio under the Account Desk", () => {
  it("lazy-imports the desk and doors it after AccountDesk, before Social Proof", () => {
    expect(panel).toContain('const AccountSettingsDesk = lazy(() => import("@/components/world/native/AccountSettingsDesk")');
    expect(panel.indexOf("<AccountDesk isLight={isLight} />")).toBeLessThan(
      panel.indexOf("<AccountSettingsDesk isLight={isLight} />"),
    );
    expect(panel.indexOf("<AccountSettingsDesk isLight={isLight} />")).toBeLessThan(
      panel.indexOf("<SocialProofDesk isLight={isLight} />"),
    );
    expect(panel).toContain('resetKey={`${station.id}:account-settings`}');
  });
});
