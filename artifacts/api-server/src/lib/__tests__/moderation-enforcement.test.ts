/**
 * Unit pins for the ladder's derivation + refusal copy
 * (lib/moderation-enforcement.ts). The state is DERIVED from the
 * append-only record, so the derivation is where the ladder's
 * meaning lives: counts, the standing pause, expiry by timestamp,
 * lift/reopen as the restore half, closure outranking a pause.
 * The refusal copy is the member-facing surface of a pause, so its
 * content is pinned too: it names the pause and its end date, and
 * says plainly that the rest of the account still works.
 */
import { describe, it, expect } from "vitest";
import type { ModerationActionRow } from "@workspace/db";
import {
  deriveModerationState,
  refusalForState,
  pauseRefusalMessage,
  CLOSED_REFUSAL_MESSAGE,
  formatPauseEnd,
} from "../moderation-enforcement";

const NOW = new Date("2026-11-14T12:00:00Z");
let seq = 0;
function row(action: string, over: Partial<ModerationActionRow> = {}): ModerationActionRow {
  seq += 1;
  return {
    id: `00000000-0000-4000-8000-${String(seq).padStart(12, "0")}`,
    subjectUserId: "11111111-1111-4111-8111-111111111111",
    reportId: null,
    action,
    note: null,
    adminEmail: "king@example.test",
    adminUserId: null,
    pauseEndsAt: null,
    createdAt: new Date(NOW.getTime() + seq * 1000),
    ...over,
  } as ModerationActionRow;
}

const inDays = (d: number) => new Date(NOW.getTime() + d * 24 * 3600 * 1000);

describe("deriveModerationState", () => {
  it("no record is an empty ladder", () => {
    expect(deriveModerationState([], NOW)).toEqual({
      warnings: 0, pauses: 0, activePauseEndsAt: null, closed: false,
    });
  });

  it("counts warnings and pauses across the whole record", () => {
    const state = deriveModerationState([
      row("warn"),
      row("warn"),
      row("pause_7d", { pauseEndsAt: inDays(7) }),
      row("lift_pause"),
      row("pause_30d", { pauseEndsAt: inDays(30) }),
    ], NOW);
    expect(state.warnings).toBe(2);
    expect(state.pauses).toBe(2);
    expect(state.activePauseEndsAt).toEqual(inDays(30));
  });

  it("rows are read in createdAt order, not array order", () => {
    /* The timestamps are stated explicitly: the row() helper stamps
       createdAt from a shared sequence in CONSTRUCTION order, which
       would make the first-built row the earlier one — the opposite
       of what this test's names claim. */
    const later = row("lift_pause", { createdAt: inDays(1) });
    const earlier = row("pause_7d", { pauseEndsAt: inDays(7), createdAt: NOW });
    /* Hand them over newest-first: the derivation must still see
       pause → lift, i.e. no standing pause. */
    const state = deriveModerationState([later, earlier], NOW);
    expect(state.activePauseEndsAt).toBeNull();
    expect(state.pauses).toBe(1);
  });

  it("a pause whose end has passed no longer binds (automatic expiry)", () => {
    const state = deriveModerationState([
      row("pause_7d", { pauseEndsAt: inDays(-1) }),
    ], NOW);
    expect(state.pauses).toBe(1);
    expect(state.activePauseEndsAt).toBeNull();
  });

  it("closure binds until a reopen; a reopen does not resurrect an old pause", () => {
    const closedState = deriveModerationState([
      row("pause_30d", { pauseEndsAt: inDays(30) }),
      row("close_account"),
    ], NOW);
    expect(closedState.closed).toBe(true);
    expect(closedState.activePauseEndsAt).toBeNull();

    const reopened = deriveModerationState([
      row("pause_30d", { pauseEndsAt: inDays(30) }),
      row("close_account"),
      row("reopen_account"),
    ], NOW);
    expect(reopened.closed).toBe(false);
    expect(reopened.activePauseEndsAt).toBeNull();
  });
});

describe("the refusal copy", () => {
  it("a pause refusal names the pause, its end date, and what still works", () => {
    const msg = pauseRefusalMessage(new Date("2026-11-21T12:00:00Z"));
    expect(msg).toContain("paused from posting until November 21, 2026");
    expect(msg).toContain("Moderation and Takedown Rules");
    expect(msg).toContain("the pause is on posting only");
  });

  it("formatPauseEnd renders the long US date", () => {
    expect(formatPauseEnd(new Date("2026-11-21T12:00:00Z"))).toBe("November 21, 2026");
  });

  it("closure outranks a standing pause, and its copy carries the published appeal path", () => {
    const refusal = refusalForState({
      warnings: 1, pauses: 1, activePauseEndsAt: inDays(3), closed: true,
    });
    expect(refusal?.code).toBe("account_closed");
    expect(refusal?.message).toBe(CLOSED_REFUSAL_MESSAGE);
    expect(CLOSED_REFUSAL_MESSAGE).toContain("appeals@bowdownvisuals.com");
    expect(CLOSED_REFUSAL_MESSAGE).toContain("14 days");
  });

  it("a clean state refuses nothing", () => {
    expect(refusalForState({ warnings: 0, pauses: 0, activePauseEndsAt: null, closed: false })).toBeNull();
  });
});
