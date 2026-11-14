/* ─── Cloud Operator — channel fidelity, the shared definitions ──────
   Dependency-light on purpose (a type-only import): both chat routes,
   the operator-chat layer and the executor all take their channel
   truth from HERE, so there is exactly one mapping and one
   derivation — and suites that hand-mock the heavier operator
   modules still load the real channel logic.

   ARRIVAL: a chat request may label its OWN arrival with
   inputChannel: "voice" (the frontend sets it only when the message
   text came from the mic — browser Web Speech or the chat-voice
   server-transcription fallback, which converge on the same mic
   handler). That is ALL the field can ever do: the only value that
   maps through is the exact string "voice"; anything absent, invalid
   or forged ("admin_command", "automatic", a number, …) falls back
   to "chat_text". A client can never mint "admin_command" or
   "automatic" from the request body.

   ADMIN COMMANDS: that label is derived from the tool's TIER,
   server-side, where the tool def is known — Tier 4 (the admin
   World verbs) is an admin command by definition, executed or
   refused, whatever arrival the caller passed. Every other tier
   keeps its arrival channel: an admin typing a song request is
   chat_text, an admin speaking one is voice. "automatic" is never
   produced here — it is the duties' channel, written by
   lib/operator-duties.ts on its own rows, untouched. */

import type { OperatorChannel } from "@workspace/db";

/** Map a request's raw inputChannel value to the arrival channel.
    Only the exact string "voice" maps to "voice". */
export function arrivalChannelFromInput(inputChannel: unknown): OperatorChannel {
  return inputChannel === "voice" ? "voice" : "chat_text";
}

/** The channel an action for a tool of this tier must be audited
    under: Tier 4 → "admin_command"; any other tier → the arrival. */
export function effectiveOperatorChannel(
  tool: { tier: number } | null | undefined,
  arrival: OperatorChannel,
): OperatorChannel {
  return tool?.tier === 4 ? "admin_command" : arrival;
}
