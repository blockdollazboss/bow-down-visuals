/**
 * calendar-sync-card — the FE state mapping for the creator Calendar
 * connect card (Google-only v1). Pins the honesty contract: an
 * unconfigured site NEVER yields a connect endpoint, an unknown
 * payload NEVER renders as connected, and the connected state carries
 * the Google email the card shows.
 */
import { describe, it, expect } from "vitest";
import {
  calendarCardModel,
  calendarConnectEndpoint,
} from "./calendar-sync-card";

describe("calendarCardModel", () => {
  it("unconfigured: no connect, no disconnect — 'not available yet' only", () => {
    const m = calendarCardModel({ state: "unconfigured", configured: false });
    expect(m.state).toBe("unconfigured");
    expect(m.canConnect).toBe(false);
    expect(m.canDisconnect).toBe(false);
    expect(calendarConnectEndpoint(m)).toBeNull();
  });

  it("disconnected: connect is offered at the real endpoint", () => {
    const m = calendarCardModel({ state: "disconnected", configured: true });
    expect(m.canConnect).toBe(true);
    expect(calendarConnectEndpoint(m)).toBe("/api/calendar-sync/connect");
  });

  it("connected: carries the email, offers disconnect, no connect button", () => {
    const m = calendarCardModel({
      state: "connected", configured: true, email: "creator@gmail.com",
      lastSyncAt: "2026-11-17T10:00:00.000Z",
    });
    expect(m.state).toBe("connected");
    expect(m.email).toBe("creator@gmail.com");
    expect(m.lastSyncAt).toBe("2026-11-17T10:00:00.000Z");
    expect(m.canConnect).toBe(false);
    expect(m.canDisconnect).toBe(true);
    expect(calendarConnectEndpoint(m)).toBeNull();
  });

  it("error: the failure stays visible and reconnect is offered", () => {
    const m = calendarCardModel({ state: "error", configured: true, email: "creator@gmail.com", lastError: "Google said no" });
    expect(m.state).toBe("error");
    expect(m.lastError).toBe("Google said no");
    expect(m.canConnect).toBe(true);
    expect(m.canDisconnect).toBe(true);
  });

  it("v2 reconcileMode: 'webhook' only when the API says so — anything else is the poll", () => {
    expect(calendarCardModel({ state: "connected", configured: true, reconcileMode: "webhook" }).reconcileMode).toBe("webhook");
    expect(calendarCardModel({ state: "connected", configured: true, reconcileMode: "poll" }).reconcileMode).toBe("poll");
    expect(calendarCardModel({ state: "connected", configured: true }).reconcileMode).toBe("poll");
    expect(calendarCardModel({ state: "connected", configured: true, reconcileMode: "instant" }).reconcileMode).toBe("poll");
  });

  it("garbage payloads map to error — never to a fake connected", () => {
    for (const bad of [null, undefined, {}, { state: "synced" }, { state: 42 }]) {
      expect(calendarCardModel(bad as never).state).toBe("error");
    }
  });
});
