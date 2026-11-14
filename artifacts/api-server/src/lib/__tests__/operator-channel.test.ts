/**
 * Channel fidelity — the executor / operator-chat derivation layer.
 *
 * Tested against the REAL executor + REAL operator-chat glue with a
 * FAKE registry (operator-executor.test.ts pattern), so Tier-3 and
 * Tier-4 tools exist to gate, and the shared fake db, so audit +
 * pending rows are asserted directly.
 *
 * The pins (operator build-order item ②):
 *  - Tier 4 executed by an admin writes channel "admin_command",
 *    derived from the tool's tier — whatever arrival the caller
 *    passed (chat_text OR voice) is overridden server-side
 *  - a Tier-4 REFUSAL for a non-admin is audited too, with the same
 *    derived channel (the attempt was an admin-command attempt), a
 *    null adminEmail, and zero handler runs
 *  - a kill-switch Tier-4 refusal also carries admin_command
 *  - non-Tier-4 actions keep their ARRIVAL channel — including when
 *    the caller is an admin (an admin typing is chat_text, an admin
 *    speaking is voice; admin status alone rewrites nothing)
 *  - a charged proposal stores its arrival channel on the pending
 *    row (voice in, voice stored; Tier 4 never creates a pending
 *    row at all — it is free, priceVb null)
 *  - the arrival mapping can only ever produce "voice" / "chat_text":
 *    forged "admin_command"/"automatic" and every non-string fall
 *    back to "chat_text"
 *  - through processOperatorReply (the marker turn both chat routes
 *    share): a Tier-4 marker from an admin arriving as chat_text is
 *    still audited admin_command
 */
import { describe, it, expect, vi, beforeEach } from "vitest";

const MEMBER = "00000000-0000-4000-8000-0000000000c1";
const ADMIN_EMAIL = "king@example.test";

const state = vi.hoisted(() => ({
  chargedRuns: 0,
  adminRuns: 0,
}));

const h = vi.hoisted(() => ({ fake: null as any }));

vi.mock("@workspace/db", async (importOriginal) => {
  const actual = await importOriginal<any>();
  const { createFakeDb } = await import("../../routes/__tests__/_reach-fake-db");
  const fake = createFakeDb({
    operatorActions: actual.operatorActionsTable,
    operatorPendingActions: actual.operatorPendingActionsTable,
  });
  h.fake = fake;
  return { ...actual, db: fake.db };
});

/* Fake registry: the executor's channel derivation is what is under
   test, so the tools are test doubles with the real registry's
   shape — including real Tier-4 ids' tier/price shape (tier 4,
   priceVb null, exactly as operator-tool-catalog carries them). */
vi.mock("../operator-tools", () => {
  const tools: Record<string, any> = {
    "credits.balance": {
      id: "credits.balance",
      tier: 0,
      name: "Check your Visual Bucs balance",
      blurb: "balance",
      priceVb: null,
      handler: async () => ({
        summary: "Checked Visual Bucs balance",
        replyText: "You have 1,234 Visual Bucs. 🦈",
      }),
    },
    "test.charged": {
      id: "test.charged",
      tier: 3,
      name: "Make the test thing",
      blurb: "charged",
      priceVb: 400,
      handler: async () => {
        state.chargedRuns += 1;
        return {
          summary: "Made the test thing",
          priceCharged: 400,
          replyText: "Done — the test thing is made.",
        };
      },
    },
    "world.kick": {
      id: "world.kick",
      tier: 4,
      name: "Remove a person from the World",
      blurb: "admin",
      priceVb: null,
      handler: async () => {
        state.adminRuns += 1;
        return { summary: "Removed a person from the hall", replyText: "Done." };
      },
    },
  };
  return { OPERATOR_TOOLS: Object.values(tools), getTool: (id: string) => tools[id] };
});

import { executeAction, proposeAction, effectiveOperatorChannel } from "../operator-executor";
import {
  arrivalChannelFromInput,
  channelForOperatorTool,
  processOperatorReply,
} from "../operator-chat";

function auditRows(): any[] {
  return h.fake.store("operatorActions").rows;
}
function lastAudit(): any {
  return auditRows()[auditRows().length - 1];
}
function pendingRows(): any[] {
  return h.fake.store("operatorPendingActions").rows;
}

beforeEach(() => {
  h.fake.clear();
  state.chargedRuns = 0;
  state.adminRuns = 0;
  delete process.env["OPERATOR_HANDS_ENABLED"];
  process.env["ADMIN_EMAILS"] = ADMIN_EMAIL;
});

describe("the arrival mapping — a client can label only its own arrival", () => {
  it('only the exact string "voice" maps to voice; everything else falls back to chat_text', () => {
    expect(arrivalChannelFromInput("voice")).toBe("voice");
    expect(arrivalChannelFromInput("chat_text")).toBe("chat_text");
    expect(arrivalChannelFromInput("admin_command")).toBe("chat_text");
    expect(arrivalChannelFromInput("automatic")).toBe("chat_text");
    expect(arrivalChannelFromInput(undefined)).toBe("chat_text");
    expect(arrivalChannelFromInput(null)).toBe("chat_text");
    expect(arrivalChannelFromInput(42)).toBe("chat_text");
    expect(arrivalChannelFromInput({ channel: "voice" })).toBe("chat_text");
    expect(arrivalChannelFromInput(["voice"])).toBe("chat_text");
    expect(arrivalChannelFromInput("Voice")).toBe("chat_text");
    expect(arrivalChannelFromInput(" voice ")).toBe("chat_text");
  });

  it("channelForOperatorTool / effectiveOperatorChannel derive admin_command from tier 4 only", () => {
    expect(channelForOperatorTool({ tier: 4 }, "chat_text")).toBe("admin_command");
    expect(channelForOperatorTool({ tier: 4 }, "voice")).toBe("admin_command");
    expect(channelForOperatorTool({ tier: 3 }, "voice")).toBe("voice");
    expect(channelForOperatorTool({ tier: 0 }, "chat_text")).toBe("chat_text");
    expect(channelForOperatorTool(null, "voice")).toBe("voice");
    expect(channelForOperatorTool(undefined, "chat_text")).toBe("chat_text");
    expect(effectiveOperatorChannel({ tier: 4 }, "chat_text")).toBe("admin_command");
    expect(effectiveOperatorChannel({ tier: 2 }, "voice")).toBe("voice");
  });
});

describe("Tier 4 — admin_command is derived from the tier, server-side", () => {
  it("an admin's Tier-4 execution writes admin_command even when the arrival was chat_text", async () => {
    const out = await executeAction({
      userId: MEMBER, userEmail: ADMIN_EMAIL, toolId: "world.kick",
      args: { target: "Marcus" }, channel: "chat_text",
    });
    expect(out.status).toBe("done");
    expect(state.adminRuns).toBe(1);
    expect(lastAudit()).toMatchObject({
      toolId: "world.kick", tier: 4, result: "done",
      channel: "admin_command", adminEmail: ADMIN_EMAIL,
    });
  });

  it("an admin's Tier-4 execution writes admin_command even when the arrival was voice", async () => {
    const out = await executeAction({
      userId: MEMBER, userEmail: ADMIN_EMAIL, toolId: "world.kick",
      args: { target: "Marcus" }, channel: "voice",
    });
    expect(out.status).toBe("done");
    expect(lastAudit().channel).toBe("admin_command");
  });

  it("a Tier-4 refusal for a non-admin is audited with the derived channel, no admin email, and zero runs", async () => {
    const out = await executeAction({
      userId: MEMBER, userEmail: "member@example.test", toolId: "world.kick",
      args: { target: "Marcus" }, channel: "chat_text",
    });
    expect(out.status).toBe("refused");
    expect(out.reason).toBe("not_admin");
    expect(state.adminRuns).toBe(0);
    expect(lastAudit()).toMatchObject({
      toolId: "world.kick", tier: 4, result: "refused", resultReason: "not_admin",
      channel: "admin_command", adminEmail: null, target: "Marcus",
    });
  });

  it("a kill-switch Tier-4 refusal also carries admin_command", async () => {
    process.env["OPERATOR_HANDS_ENABLED"] = "0";
    const out = await executeAction({
      userId: MEMBER, userEmail: ADMIN_EMAIL, toolId: "world.kick",
      args: { target: "Marcus" }, channel: "voice",
    });
    expect(out.status).toBe("refused");
    expect(out.reason).toBe("hands_disabled");
    expect(lastAudit()).toMatchObject({ result: "refused", resultReason: "hands_disabled", channel: "admin_command" });
  });

  it("through the shared marker turn: an admin's typed Tier-4 marker is audited admin_command", async () => {
    const turn = await processOperatorReply({
      userId: MEMBER, userEmail: ADMIN_EMAIL, channel: "chat_text",
      modelReply: 'Done. [[DO:world.kick {"target":"Marcus"}]]',
    });
    expect(turn?.action).toMatchObject({ toolId: "world.kick", status: "done" });
    expect(lastAudit().channel).toBe("admin_command");

    const memberTurn = await processOperatorReply({
      userId: MEMBER, userEmail: "member@example.test", channel: "voice",
      modelReply: 'Right away. [[DO:world.kick {"target":"Marcus"}]]',
    });
    expect(memberTurn?.action).toMatchObject({ toolId: "world.kick", status: "refused", reason: "not_admin" });
    expect(lastAudit()).toMatchObject({ result: "refused", resultReason: "not_admin", channel: "admin_command" });
    expect(state.adminRuns).toBe(1);
  });

  it("Tier 4 never creates a pending confirmation — it is free, so proposeAction refuses it as not_charged", async () => {
    const proposal = await proposeAction({
      userId: MEMBER, toolId: "world.kick", args: { target: "Marcus" }, channel: "chat_text",
    });
    expect(proposal).toEqual({ status: "refused", reason: "not_charged" });
    expect(pendingRows()).toHaveLength(0);
  });
});

describe("non-Tier-4 actions keep their arrival channel — admin or not", () => {
  it("a free read arriving as voice audits voice; arriving typed audits chat_text", async () => {
    const spoken = await executeAction({ userId: MEMBER, toolId: "credits.balance", channel: "voice" });
    expect(spoken.status).toBe("done");
    expect(lastAudit().channel).toBe("voice");

    const typed = await executeAction({ userId: MEMBER, toolId: "credits.balance", channel: "chat_text" });
    expect(typed.status).toBe("done");
    expect(lastAudit().channel).toBe("chat_text");
  });

  it("an ADMIN executing a Tier-3 action keeps the arrival channel (typing = chat_text, speaking = voice)", async () => {
    for (const arrival of ["chat_text", "voice"] as const) {
      const proposal = await proposeAction({
        userId: MEMBER, toolId: "test.charged", args: {}, channel: arrival,
      });
      if (proposal.status !== "proposed") throw new Error("unreachable");
      /* The pending row stores the arrival channel unchanged. */
      expect(pendingRows()[pendingRows().length - 1].channel).toBe(arrival);
      const out = await executeAction({
        userId: MEMBER, userEmail: ADMIN_EMAIL, toolId: "test.charged",
        args: {}, channel: arrival, pendingId: proposal.pendingId,
      });
      expect(out.status).toBe("done");
      expect(lastAudit()).toMatchObject({ toolId: "test.charged", tier: 3, channel: arrival });
    }
    expect(state.chargedRuns).toBe(2);
  });

  it("a voice proposal stores channel voice on the pending row", async () => {
    const proposal = await proposeAction({
      userId: MEMBER, toolId: "test.charged", args: {}, channel: "voice",
    });
    expect(proposal.status).toBe("proposed");
    expect(pendingRows()).toHaveLength(1);
    expect(pendingRows()[0]).toMatchObject({ toolId: "test.charged", channel: "voice", status: "pending" });
  });
});
