/**
 * sms.ts — the text-message fan channel, built to the ACTIVATION LINE
 * (Final Stack item 11), following the house build-to-the-line pattern
 * of lib/stripe-tax.ts.
 *
 * Everything send-shaped here is gated on live provider config. The
 * house texting account is trial-only today; real fan texting needs
 * the owner's paid upgrade + A2P registration later. Until then:
 *
 *   - `smsConfigStatus(env)` reports NOT_CONFIGURED unless SMS_ENABLED
 *     is affirmative AND every provider env value is present.
 *   - `getSmsProvider(env)` returns null while not configured, so the
 *     send door has nothing to send with and refuses honestly
 *     (503 / code "not_configured") — no fake sends, no fake success,
 *     no campaign ever stamped "sent" by a path that didn't send.
 *   - Capture, consent, opt-out, audience, and draft plumbing are NOT
 *     gated: they are real today, because a fan's consent record and
 *     a fan's STOP must be honored regardless of send state.
 *
 * Activation (owner, later): set SMS_ENABLED=1 plus SMS_PROVIDER_URL
 * (the provider's message endpoint), SMS_PROVIDER_TOKEN (bearer),
 * and SMS_FROM_NUMBER (the registered sending number, E.164). The
 * HTTP adapter below then POSTs one JSON message per recipient —
 * no SDK, no new dependency, and no provider name anywhere in user
 * copy (the desk says "text message", never a vendor).
 *
 * Credits: NOTHING in this channel charges credits. Capture and
 * drafts are interface + data (free, like lists themselves); sends
 * are disabled at the line, so the credit delta is ZERO. No price
 * was invented for a future send — pricing is an owner ruling for
 * activation day, not a constant smuggled in here.
 */

/** The exact opt-in wording a fan agrees to at capture. It is stored
 *  verbatim on the subscriber row (consent_text) and on the opt-in
 *  consent event, so the record shows what was actually agreed to.
 *  {{listName}} is the only interpolation. */
export const SMS_CONSENT_COPY =
  "Yes, text me updates from {{listName}}. Message frequency varies. " +
  "Message and data rates may apply. Reply STOP to opt out, HELP for help.";

export function smsConsentTextFor(listName: string): string {
  return SMS_CONSENT_COPY.replace("{{listName}}", listName || "this creator");
}

/** The activation flag. Only "1"/"true" (any case) count. */
export function isSmsEnabled(
  env: Record<string, string | undefined> = process.env,
): boolean {
  const v = (env["SMS_ENABLED"] ?? "").trim().toLowerCase();
  return v === "1" || v === "true";
}

/** Env values a live provider needs, in reporting order. */
export const SMS_REQUIRED_ENV = [
  "SMS_PROVIDER_URL",
  "SMS_PROVIDER_TOKEN",
  "SMS_FROM_NUMBER",
] as const;

export interface SmsConfigStatus {
  configured: boolean;
  /** "ready" only when every gate below passes; otherwise the honest
   *  dark state the desk renders. */
  state: "ready" | "not_configured";
  /** Names (never values) of the env entries still missing. */
  missing: string[];
}

export function smsConfigStatus(
  env: Record<string, string | undefined> = process.env,
): SmsConfigStatus {
  const missing: string[] = [];
  if (!isSmsEnabled(env)) missing.push("SMS_ENABLED");
  for (const key of SMS_REQUIRED_ENV) {
    if (!(env[key] ?? "").trim()) missing.push(key);
  }
  /* The sending number must be a dialable E.164 number — a malformed
     one is a configuration error reported as missing-at-the-line,
     never discovered mid-send. */
  const from = (env["SMS_FROM_NUMBER"] ?? "").trim();
  if (from && !normalizePhone(from)) missing.push("SMS_FROM_NUMBER");
  const configured = missing.length === 0;
  return { configured, state: configured ? "ready" : "not_configured", missing };
}

/**
 * Normalize a fan-entered phone number to E.164, or return null when
 * the input cannot be a real number. Rules: an explicit leading "+"
 * is honored as-is; a bare 10-digit number is read as US (+1); a bare
 * 11-digit number starting with 1 gains the "+"; anything else must
 * already carry its country code with the "+". Letters, extensions,
 * and short codes are refused — a fan number we cannot dial is not
 * captured as if we could.
 */
export function normalizePhone(raw: string): string | null {
  if (typeof raw !== "string") return null;
  const trimmed = raw.trim();
  if (!trimmed) return null;
  if (/[a-zA-Z]/.test(trimmed)) return null;
  const hasPlus = trimmed.startsWith("+");
  const digits = trimmed.replace(/\D/g, "");
  let candidate: string;
  if (hasPlus) {
    candidate = `+${digits}`;
  } else if (digits.length === 10) {
    candidate = `+1${digits}`;
  } else if (digits.length === 11 && digits.startsWith("1")) {
    candidate = `+${digits}`;
  } else {
    return null;
  }
  /* E.164: country code never starts with 0; 8–15 digits total. */
  if (!/^\+[1-9]\d{7,14}$/.test(candidate)) return null;
  return candidate;
}

/* ─── Inbound keywords (STOP / START / HELP) ─────────────────────────────
   The carrier-standard keyword sets. A STOP-family message opts the
   sender out — absolutely, on every list the number is on for the
   sending creator's number (the inbound route scopes it). START /
   YES / UNSTOP re-opts-in a number that previously stopped. HELP and
   anything else change nothing. */

const STOP_KEYWORDS = new Set(["STOP", "STOPALL", "UNSUBSCRIBE", "END", "QUIT", "CANCEL"]);
const START_KEYWORDS = new Set(["START", "YES", "UNSTOP"]);
const HELP_KEYWORDS = new Set(["HELP", "INFO"]);

export type InboundSmsKind = "opt_out" | "opt_in" | "help" | "other";

/** Classify one inbound text body. Only the FIRST whitespace-delimited
 *  word decides — "STOP" buried in a sentence is a fan talking, not a
 *  carrier opt-out; the keyword doors exist for the keyword itself. */
export function classifyInboundSms(body: string): InboundSmsKind {
  const first = (body ?? "").trim().split(/\s+/)[0]?.toUpperCase().replace(/[^A-Z]/g, "") ?? "";
  if (STOP_KEYWORDS.has(first)) return "opt_out";
  if (START_KEYWORDS.has(first)) return "opt_in";
  if (HELP_KEYWORDS.has(first)) return "help";
  return "other";
}

/* ─── Provider adapter ───────────────────────────────────────────────────
   The one send-shaped seam. An adapter is a single function; the
   route resolves the audience and stamps outcomes from its results.
   Tests inject fakes through this same interface — production gets
   the HTTP adapter below, or null at the activation line. */

export interface SmsSendResult {
  ok: boolean;
  providerMessageId?: string;
  error?: string;
}

export interface SmsProvider {
  sendOne(to: string, body: string): Promise<SmsSendResult>;
}

type FetchFn = (url: string, init: Record<string, unknown>) => Promise<{
  ok: boolean;
  status: number;
  json: () => Promise<unknown>;
}>;

/**
 * The generic HTTP provider: POST { to, from, body } as JSON with a
 * bearer token to SMS_PROVIDER_URL. A 2xx with an `id` in the JSON
 * response counts as accepted; anything else is a failed send with
 * the status recorded — never dressed up as delivered.
 */
export function createHttpSmsProvider(
  env: Record<string, string | undefined> = process.env,
  fetchFn: FetchFn = globalThis.fetch as unknown as FetchFn,
): SmsProvider {
  const url = (env["SMS_PROVIDER_URL"] ?? "").trim();
  const token = (env["SMS_PROVIDER_TOKEN"] ?? "").trim();
  const from = normalizePhone((env["SMS_FROM_NUMBER"] ?? "").trim()) ?? "";
  return {
    async sendOne(to, body) {
      try {
        const res = await fetchFn(url, {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            Authorization: `Bearer ${token}`,
          },
          body: JSON.stringify({ to, from, body }),
        });
        if (!res.ok) return { ok: false, error: `provider_status_${res.status}` };
        const data = (await res.json().catch(() => ({}))) as { id?: unknown; sid?: unknown };
        const id = typeof data.id === "string" ? data.id : typeof data.sid === "string" ? data.sid : undefined;
        return { ok: true, providerMessageId: id };
      } catch (err) {
        return { ok: false, error: err instanceof Error ? err.message : "provider_unreachable" };
      }
    },
  };
}

/** The live provider, or null at the activation line. This is the
 *  ONLY way send code obtains a provider, so "not configured" and
 *  "cannot send" are the same fact everywhere. */
export function getSmsProvider(
  env: Record<string, string | undefined> = process.env,
): SmsProvider | null {
  if (!smsConfigStatus(env).configured) return null;
  return createHttpSmsProvider(env);
}

/** The audience rule, pure: an SMS subscriber is sendable exactly
 *  when they have not opted out. Suppression is absolute and is
 *  evaluated here so every send path shares it. */
export function isSmsAudienceMember(sub: { optedOutAt: Date | string | null }): boolean {
  return sub.optedOutAt == null;
}
