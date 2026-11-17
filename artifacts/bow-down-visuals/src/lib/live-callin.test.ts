/**
 * Client-brain tests for fan call-ins (Video Calls Phase 2):
 * the server-event parser, the fan view-state derivation (every
 * honest state the watch surface can show), the WS URL, and the
 * host queue ordering. Pure — no camera, no socket, no DOM.
 */
import { describe, it, expect } from "vitest";
import {
  parseCallInServerEvent, buildCallInWsUrl, fanCallInView, sortCallInQueue,
  type CallInEntry,
} from "./live-callin";

const HOST = "11111111-1111-4111-8111-111111111111";
const FAN = "22222222-2222-4222-8222-222222222222";

function entry(over: Partial<CallInEntry> = {}): CallInEntry {
  return {
    id: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
    streamId: "44444444-4444-4444-8444-444444444444",
    hostUserId: HOST, fanUserId: FAN, fanName: "Fan One",
    status: "waiting", muted: false,
    createdAt: "2026-11-17T00:00:00.000Z", decidedAt: null, endedAt: null,
    ...over,
  };
}

describe("parseCallInServerEvent", () => {
  it("parses lifecycle events carrying a valid entry", () => {
    const e = parseCallInServerEvent(JSON.stringify({ type: "callin.accepted", request: entry({ status: "accepted" }) }));
    expect(e?.type).toBe("callin.accepted");
    if (e?.type === "callin.accepted") expect(e.request.status).toBe("accepted");
  });
  it("parses the host queue snapshot and drops malformed entries", () => {
    const e = parseCallInServerEvent(JSON.stringify({
      type: "callin.queue", streamId: "s", requests: [entry(), { bogus: true }],
    }));
    expect(e?.type).toBe("callin.queue");
    if (e?.type === "callin.queue") expect(e.requests).toHaveLength(1);
  });
  it("parses signal frames under the Phase-1 shape; rejects junk", () => {
    const ok = parseCallInServerEvent(JSON.stringify({
      type: "callin.signal", callId: "x", fromUserId: FAN, data: { kind: "offer", sdp: "v=0" },
    }));
    expect(ok?.type).toBe("callin.signal");
    expect(parseCallInServerEvent("not json")).toBeNull();
    expect(parseCallInServerEvent(JSON.stringify({ type: "callin.accepted", request: { id: 1 } }))).toBeNull();
    expect(parseCallInServerEvent(JSON.stringify({
      type: "callin.signal", callId: "x", fromUserId: FAN, data: { kind: "offer" },
    }))).toBeNull();
    expect(parseCallInServerEvent(JSON.stringify({ type: "something.else" }))).toBeNull();
  });
});

describe("buildCallInWsUrl", () => {
  it("builds a same-origin ws/wss URL for the stream's call-in door", () => {
    const url = buildCallInWsUrl({ protocol: "https:", host: "example.com" }, "stream-1", "tok en");
    expect(url).toBe("wss://example.com/api/live/stream-1/call-ins/ws?token=tok+en");
    expect(buildCallInWsUrl({ protocol: "http:", host: "h" }, "s", "t")).toContain("ws://h/");
  });
});

describe("fanCallInView — the watch surface's honest states", () => {
  const base = {
    isLive: true, isHost: false, signedIn: true,
    sending: false, failed: false, active: null, latest: null,
  };
  it("hidden when not live or when the viewer is the host", () => {
    expect(fanCallInView({ ...base, isLive: false })).toBe("hidden");
    expect(fanCallInView({ ...base, isHost: true })).toBe("hidden");
  });
  it("guests get the sign-in state — members only", () => {
    expect(fanCallInView({ ...base, signedIn: false })).toBe("sign-in");
  });
  it("idle → sending → waiting → on-air follow the server's entry", () => {
    expect(fanCallInView(base)).toBe("idle");
    expect(fanCallInView({ ...base, sending: true })).toBe("sending");
    const waiting = entry();
    expect(fanCallInView({ ...base, active: waiting, latest: waiting })).toBe("waiting");
    const onAir = entry({ status: "accepted" });
    expect(fanCallInView({ ...base, active: onAir, latest: onAir })).toBe("on-air");
  });
  it("settled outcomes render honestly until the fan asks again", () => {
    for (const [status, view] of [
      ["declined", "declined"], ["removed", "removed"], ["cancelled", "cancelled"],
      ["expired", "expired"], ["left", "left"],
    ] as const) {
      const latest = entry({ status });
      expect(fanCallInView({ ...base, latest })).toBe(view);
    }
    expect(fanCallInView({ ...base, failed: true })).toBe("error");
  });
  it("an active entry always wins over a settled older one", () => {
    const old = entry({ status: "declined" });
    const fresh = entry({ status: "waiting", id: "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb" });
    expect(fanCallInView({ ...base, active: fresh, latest: old })).toBe("waiting");
  });
});

describe("sortCallInQueue — waiting first, oldest first", () => {
  it("orders waiting (by request time), then on-air, then settled", () => {
    const a = entry({ id: "a", status: "accepted", createdAt: "2026-11-17T00:00:03.000Z" });
    const b = entry({ id: "b", status: "waiting", createdAt: "2026-11-17T00:00:02.000Z" });
    const c = entry({ id: "c", status: "waiting", createdAt: "2026-11-17T00:00:01.000Z" });
    const d = entry({ id: "d", status: "declined", createdAt: "2026-11-17T00:00:00.000Z" });
    expect(sortCallInQueue([a, b, c, d]).map((e) => e.id)).toEqual(["c", "b", "a", "d"]);
  });
});
