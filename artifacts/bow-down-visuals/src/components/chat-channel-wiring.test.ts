/**
 * chat-channel-wiring.test.ts — source pins for channel fidelity in
 * the Thy Cheat Code chat drawer (operator build-order item ②).
 *
 * The contract pinned here:
 *  (a) the drawer can label its OWN arrival as voice: send() includes
 *      inputChannel: "voice" in the /api/free-chat body ONLY when the
 *      mic flag was set for that send, and the flag is consumed
 *      (cleared) by that send so it can never leak onto a typed one;
 *  (b) the flag is set in exactly ONE place — handleVoiceFinal, the
 *      handler ChatVoiceButton's onTranscript feeds. Both mic
 *      transports (browser Web Speech AND the server transcription
 *      fallback in lib/chat-voice) converge on that handler, so both
 *      are covered by the single set; no typed, quick-prompt,
 *      surprise, or event-bus path sets it;
 *  (c) the client never sends any other channel value — the strings
 *      "admin_command" and "automatic" appear nowhere in the drawer:
 *      those channels are derived server-side (admin tier) or
 *      written by the duties, never claimed by a client.
 */
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const chat = readFileSync(new URL("./ThyCheatCodeChat.tsx", import.meta.url), "utf8");

describe("chat channel wiring — the mic labels its own arrival, nothing else does", () => {
  it("send() carries inputChannel only when the mic flag is set, and consumes the flag", () => {
    expect(chat).toContain('const inputChannel = voiceArrivalRef.current ? "voice" : undefined;');
    expect(chat).toContain("voiceArrivalRef.current = false;");
    expect(chat).toContain("...(inputChannel ? { inputChannel } : {})");
    /* still exactly one chat request, to the free-chat surface */
    expect(chat.split('fetch("/api/free-chat"').length - 1).toBe(1);
  });

  it("the flag is set only in handleVoiceFinal — the one handler both mic transports converge on", () => {
    expect(chat.split("voiceArrivalRef.current = true;").length - 1).toBe(1);
    const finalHandler = chat.slice(
      chat.indexOf("const handleVoiceFinal"),
      chat.indexOf("/* Event bus:"),
    );
    expect(finalHandler).toContain("voiceArrivalRef.current = true;");
    expect(finalHandler).toContain("send(text)");
    expect(chat).toContain("onTranscript={handleVoiceFinal}");
    /* a transcript that waits in the box (reply loading) does NOT
       set the flag — the member's later tap is their own send */
    expect(finalHandler.indexOf("if (loading)")).toBeLessThan(
      finalHandler.indexOf("voiceArrivalRef.current = true;"),
    );
  });

  it("the client never claims admin_command or automatic", () => {
    expect(chat).not.toContain('"admin_command"');
    expect(chat).not.toContain('"automatic"');
    /* the only channel value the drawer can ever send is "voice" */
    expect(chat).toContain('? "voice" : undefined');
  });
});
