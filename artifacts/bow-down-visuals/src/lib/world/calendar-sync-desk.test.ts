/**
 * calendar-sync-desk — the World Calendar Sync desk's pure logic
 * (Stack 50 wave 2, item W2-14: the store dashboard's two-way
 * Google Calendar sync for creator bookings, in-World). Pins:
 * (a) the endpoints are the 2D card's exact rails — status,
 *     disconnect, reconcile here; connect comes from the card's
 *     own lib/calendar-sync-card, never re-typed;
 * (b) the status parse is honest: only a real object narrows to
 *     a status; null / arrays / primitives are no status at all,
 *     so the desk reports a failed load instead of inventing one;
 * (c) the connect URL parse only ever yields an https URL out of
 *     a { url } object — the desk never navigates to a guess;
 * (d) the state model is the 2D card's own (imported, not
 *     re-derived): unconfigured never offers a connect endpoint —
 *     the honest NOT_CONFIGURED state when the Google OAuth env
 *     is unset.
 *
 * Source pins: the desk component rides those rails, renders the
 * unconfigured state with NO connect button, reuses the
 * calendarSync.* catalog copy (no new namespace), ShopStands
 * composes it at the Marketplace square beside StoreGrowthDesk,
 * and the SchedulerDesk (content scheduling — a different
 * feature) is untouched by this item.
 */
import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { calendarCardModel, calendarConnectEndpoint } from "../calendar-sync-card";
import {
  buildWorldCalendarConnectBody,
  CALENDAR_SYNC_DISCONNECT_ENDPOINT,
  CALENDAR_SYNC_RECONCILE_ENDPOINT,
  CALENDAR_SYNC_STATUS_ENDPOINT,
  parseCalendarConnectUrl,
  parseCalendarSyncStatus,
  WORLD_OAUTH_FROM,
} from "./calendar-sync-desk";

const read = (rel: string) =>
  readFileSync(fileURLToPath(new URL(rel, import.meta.url)), "utf8");
const deskSource = read("../../components/world/native/CalendarSyncDesk.tsx");
const shopStandsSource = read("../../components/world/native/ShopStands.tsx");

describe("calendar-sync-desk — the rails are the 2D card's own", () => {
  it("endpoint constants are the card's exact paths", () => {
    expect(CALENDAR_SYNC_STATUS_ENDPOINT).toBe("/api/calendar-sync/status");
    expect(CALENDAR_SYNC_DISCONNECT_ENDPOINT).toBe("/api/calendar-sync/disconnect");
    expect(CALENDAR_SYNC_RECONCILE_ENDPOINT).toBe("/api/calendar-sync/reconcile");
  });

  it("the component fetches status / disconnect / reconcile and the card's connect endpoint", () => {
    expect(deskSource).toContain("CALENDAR_SYNC_STATUS_ENDPOINT");
    expect(deskSource).toContain("CALENDAR_SYNC_DISCONNECT_ENDPOINT");
    expect(deskSource).toContain("CALENDAR_SYNC_RECONCILE_ENDPOINT");
    expect(deskSource).toContain("calendarConnectEndpoint(model)");
  });
});

describe("calendar-sync-desk — honest parsing", () => {
  it("a real status object narrows through", () => {
    const parsed = parseCalendarSyncStatus({ state: "connected", email: "a@b.c" });
    expect(parsed).toEqual({ state: "connected", email: "a@b.c" });
  });

  it("non-objects are no status at all", () => {
    expect(parseCalendarSyncStatus(null)).toBeNull();
    expect(parseCalendarSyncStatus(undefined)).toBeNull();
    expect(parseCalendarSyncStatus([])).toBeNull();
    expect(parseCalendarSyncStatus("connected")).toBeNull();
    expect(parseCalendarSyncStatus(42)).toBeNull();
  });

  it("the connect URL only comes out of a { url } https answer", () => {
    expect(parseCalendarConnectUrl({ url: "https://accounts.google.com/o/oauth2/v2/auth?x=1" }))
      .toBe("https://accounts.google.com/o/oauth2/v2/auth?x=1");
    expect(parseCalendarConnectUrl({})).toBeNull();
    expect(parseCalendarConnectUrl({ url: 42 })).toBeNull();
    expect(parseCalendarConnectUrl({ url: "javascript:alert(1)" })).toBeNull();
    expect(parseCalendarConnectUrl(null)).toBeNull();
  });
});

describe("calendar-sync-desk — the shared state model keeps NOT_CONFIGURED honest", () => {
  it("unconfigured offers no connect endpoint (the card model, imported)", () => {
    const model = calendarCardModel({ state: "unconfigured", configured: false });
    expect(model.state).toBe("unconfigured");
    expect(calendarConnectEndpoint(model)).toBeNull();
  });

  it("the desk renders the unconfigured state and gates the connect button on the endpoint", () => {
    expect(deskSource).toContain('data-testid="world-calendar-sync-unconfigured"');
    expect(deskSource).toContain("calendarSync.notAvailableTitle");
    expect(deskSource).toContain("calendarSync.notAvailableBody");
    expect(deskSource).toContain("{connectEndpoint && (");
    expect(deskSource).toContain('data-testid="world-calendar-sync-connect"');
  });

  it("the desk reuses the calendarSync.* catalog copy — no parallel wording", () => {
    for (const key of [
      "calendarSync.title", "calendarSync.blurb", "calendarSync.googleOnly",
      "calendarSync.webhookNote", "calendarSync.pollNote", "calendarSync.loading",
      "calendarSync.loadFailed", "calendarSync.connectedAs", "calendarSync.disconnectedNote",
      "calendarSync.errorTitle", "calendarSync.lastSync", "calendarSync.disconnect",
      "calendarSync.syncNow",
    ]) {
      expect(deskSource, key).toContain(key);
    }
  });

  it("webhook v2 reads as webhook only when the model says so", () => {
    expect(calendarCardModel({ state: "connected", reconcileMode: "webhook" }).reconcileMode).toBe("webhook");
    expect(calendarCardModel({ state: "connected" }).reconcileMode).toBe("poll");
    expect(deskSource).toContain('model.reconcileMode === "webhook"');
  });
});

describe("calendar-sync-desk — B-13 OAuth return-to-World", () => {
  it("the connect body carries only the World origin marker", () => {
    expect(WORLD_OAUTH_FROM).toBe("world");
    expect(buildWorldCalendarConnectBody()).toEqual({ from: "world" });
  });

  it("the desk POSTs the marker body to the card's connect endpoint", () => {
    expect(deskSource).toContain("buildWorldCalendarConnectBody()");
    expect(deskSource).toContain("body: JSON.stringify(buildWorldCalendarConnectBody())");
  });

  it("the 2D card sends no marker — its /store/dashboard return is untouched", () => {
    const cardSource = read("../../components/storefront/CalendarSyncCard.tsx");
    expect(cardSource).not.toContain("buildWorldCalendarConnectBody");
    expect(cardSource).not.toContain('from: "world"');
    expect(cardSource).not.toContain("?from=world");
  });
});

describe("calendar-sync-desk — placement", () => {
  it("ShopStands composes the desk at the square, members only, beside StoreGrowthDesk", () => {
    expect(shopStandsSource).toContain('import { CalendarSyncDesk } from "./CalendarSyncDesk";');
    expect(shopStandsSource).toContain("{!isGuest && <CalendarSyncDesk isLight={isLight} isGuest={isGuest} />}");
    const growthAt = shopStandsSource.indexOf("<StoreGrowthDesk");
    const calendarAt = shopStandsSource.indexOf("<CalendarSyncDesk");
    expect(growthAt).toBeGreaterThan(-1);
    expect(calendarAt).toBeGreaterThan(growthAt);
  });

  it("the desk self-gates guests out", () => {
    expect(deskSource).toContain("if (isGuest) return null;");
  });
});
