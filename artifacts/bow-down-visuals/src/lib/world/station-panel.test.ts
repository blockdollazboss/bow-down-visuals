/**
 * station-panel — the pure seam between a station and its panel.
 *
 * Registry v2 pins (NATIVE-PLAN §3.0):
 * (b) resolving ANY station yields guest-pitch / native / custom /
 *     stepthrough — never a page-component mount (the resolution
 *     union has no page variant, and these tests walk all 27);
 * (c) a native resolution's transfer href is the station's exact
 *     former website path (the full table lives in stations.test);
 * (d) customs + the step-through resolve exactly as they did in v1;
 * (e) members-only stations resolve to the guest pitch for guests,
 *     for every kind — and to their real surface for members.
 *
 * Kept working alongside: the editor step-through seeding
 * (newestEditorProjectId / editorStepthroughSearch). The legacy
 * page-target router table (panelRouteFor / PANEL_ROUTE_PATHS /
 * splitPanelPath) was deleted with the router at the plan's
 * Step 8 — the pins below prove no station can resolve to a page
 * mount, and the deleted names no longer exist to resolve to.
 */
import { describe, it, expect } from "vitest";
import {
  stationGuestBlocked,
  resolveStationPanel,
  TRANSFER_BUTTON_LABEL,
  newestEditorProjectId,
  editorShortSearch,
  editorStepthroughSearch,
} from "./station-panel";
import { duetEditorHref, shortSoundEditorHref, stitchEditorHref } from "../short-publish";
import { STATION_BY_ID, PALACE_STATIONS, creatorRoomStations } from "./stations";

describe("resolveStationPanel — registry v2 resolution (pins b, d, e)", () => {
  it("no station ever resolves to a page mount, for guests or members (pin b)", () => {
    for (const s of PALACE_STATIONS) {
      for (const isGuest of [false, true]) {
        const r = resolveStationPanel(s, isGuest);
        expect(["guest-pitch", "guest-tier", "native", "custom", "stepthrough"], `${s.id} guest=${isGuest}`).toContain(r.type);
        expect(r.type, s.id).not.toBe("page");
        expect(r.station).toBe(s);
      }
    }
  });

  it("every native station resolves native, with its pattern and exact transfer href (pins b, c)", () => {
    for (const s of PALACE_STATIONS) {
      if (s.panel.kind !== "native" || s.membersOnly) continue;
      const r = resolveStationPanel(s, false);
      expect(r.type, s.id).toBe("native");
      if (r.type === "native") {
        expect(r.pattern, s.id).toBe(s.panel.kind === "native" ? s.panel.pattern : null);
        expect(r.websitePath, s.id).toBe(s.websitePath);
        expect(r.websitePath.startsWith("/"), s.id).toBe(true);
      }
    }
    // Members at members-only native desks resolve native too.
    for (const s of PALACE_STATIONS) {
      if (s.panel.kind !== "native") continue;
      const r = resolveStationPanel(s, false);
      expect(r.type, s.id).toBe("native");
    }
  });

  it("the transfer hrefs are the exact former auto-open paths, deep links included (pin c)", () => {
    const href = (id: string) => {
      const r = resolveStationPanel(STATION_BY_ID.get(id)!, false);
      if (r.type !== "native") throw new Error(`${id} did not resolve native`);
      return r.websitePath;
    };
    expect(href("song-desk")).toBe("/create?panel=song");
    expect(href("branding-shop-desk")).toBe("/branding-kit?tab=shop");
    expect(href("branding-kit-desk")).toBe("/branding-kit");
    expect(href("post-office")).toBe("/messages");
    expect(href("get-paid-room")).toBe("/earnings");
  });

  it("customs resolve to their unchanged custom ids (pin d)", () => {
    const expected: Record<string, string> = {
      "kingdom-board": "kingdom-board",
      jukebox: "jukebox",
      "daily-drop": "treasury-daily",
      "shark-drops": "treasury-shark",
      "quest-board": "treasury-quests",
      "front-row-gallery": "front-row",
    };
    for (const [id, customId] of Object.entries(expected)) {
      const r = resolveStationPanel(STATION_BY_ID.get(id)!, false);
      expect(r.type, id).toBe("custom");
      if (r.type === "custom") expect(r.id, id).toBe(customId);
    }
  });

  it("custom resolutions carry the station's transfer target — websitePath is the footer switch (S50 W2-18)", () => {
    /* The creator-room store/music/screen doors name the host's
       /artist/<slug> page, so their custom resolutions carry it —
       the frame renders the standard TransferFooter for them. */
    for (const s of creatorRoomStations("creator:nova-reyes")) {
      const r = resolveStationPanel(s, false);
      expect(r.type, s.id).toBe("custom");
      if (r.type === "custom") expect(r.websitePath, s.id).toBe(s.websitePath);
    }
    const doors = new Map(creatorRoomStations("creator:nova-reyes").map((s) => [s.id, s]));
    for (const id of ["creator-store", "creator-music", "creator-screen"]) {
      const r = resolveStationPanel(doors.get(id)!, false);
      if (r.type === "custom") expect(r.websitePath, id).toBe("/artist/nova-reyes");
    }
    /* The Front Row and the born-pageless customs carry null —
       no target, no footer, exactly as before. */
    const frontRow = resolveStationPanel(doors.get("creator-front-row")!, false);
    if (frontRow.type === "custom") expect(frontRow.websitePath).toBeNull();
    const jukebox = resolveStationPanel(STATION_BY_ID.get("jukebox")!, false);
    if (jukebox.type === "custom") expect(jukebox.websitePath).toBeNull();
    /* The Beat Marketplace named its exact former page all along;
       its resolution now carries it to the same footer. */
    const beats = resolveStationPanel(STATION_BY_ID.get("beats-desk")!, false);
    if (beats.type === "custom") expect(beats.websitePath).toBe("/beats");
  });

  it("the editor resolves stepthrough with its path, unchanged (pin d)", () => {
    const r = resolveStationPanel(STATION_BY_ID.get("visual-vibes-editor")!, false);
    expect(r.type).toBe("stepthrough");
    if (r.type === "stepthrough") expect(r.path).toBe("/video-editor");
  });

  it("members-only stations produce the guest pitch for guests — every kind (pin e)", () => {
    for (const s of PALACE_STATIONS) {
      if (!s.membersOnly) continue;
      /* S50 W2-16 exception: a station carrying a bounded public
         tier (today only the Hook Desk's free-tools tier) resolves
         guests to that tier instead of the pitch — its own cap and
         sign-up door do the members-only talking. */
      expect(resolveStationPanel(s, true).type, s.id).toBe(s.guestTier ? "guest-tier" : "guest-pitch");
      // …and their real surface for members.
      expect(resolveStationPanel(s, false).type, s.id).not.toBe("guest-pitch");
      expect(resolveStationPanel(s, false).type, s.id).not.toBe("guest-tier");
    }
    // Named cases: a native desk, a custom rail, the step-through.
    expect(resolveStationPanel(STATION_BY_ID.get("post-office")!, true).type).toBe("guest-pitch");
    expect(resolveStationPanel(STATION_BY_ID.get("daily-drop")!, true).type).toBe("guest-pitch");
    expect(resolveStationPanel(STATION_BY_ID.get("visual-vibes-editor")!, true).type).toBe("guest-pitch");
  });

  it("open stations never pitch a guest (pin e)", () => {
    for (const s of PALACE_STATIONS) {
      if (s.membersOnly) continue;
      expect(resolveStationPanel(s, true).type, s.id).not.toBe("guest-pitch");
    }
    expect(resolveStationPanel(STATION_BY_ID.get("jukebox")!, true).type).toBe("custom");
    expect(resolveStationPanel(STATION_BY_ID.get("charts-desk")!, true).type).toBe("native");
  });

  it("the transfer button label is exact and uniform (owner ruling Q3)", () => {
    expect(TRANSFER_BUTTON_LABEL).toBe("Open on the website ↗");
  });
});

describe("the Treasury — three customs, verified native (Lane 8)", () => {
  const treasury: Record<string, string> = {
    "daily-drop": "treasury-daily",
    "shark-drops": "treasury-shark",
    "quest-board": "treasury-quests",
    /* Stack-100 #61: the packs desk joins the Treasury customs. */
    "packs-desk": "treasury-packs",
  };

  it("every Treasury station resolves to its custom panel for members — never a page mount", () => {
    for (const [id, customId] of Object.entries(treasury)) {
      const s = STATION_BY_ID.get(id)!;
      expect(s.roomId, id).toBe("world:treasury");
      const r = resolveStationPanel(s, false);
      expect(r.type, id).toBe("custom");
      if (r.type === "custom") expect(r.id, id).toBe(customId);
    }
  });

  it("no Treasury panel path resolves to a page mount, for guests or members", () => {
    for (const id of Object.keys(treasury)) {
      const s = STATION_BY_ID.get(id)!;
      for (const isGuest of [false, true]) {
        const r = resolveStationPanel(s, isGuest);
        expect(["custom", "guest-pitch"], `${id} guest=${isGuest}`).toContain(r.type);
        expect(r.type, id).not.toBe("page");
        expect(r.type, id).not.toBe("native");
        expect(r.type, id).not.toBe("stepthrough");
      }
    }
  });

  it("the Treasury customs carry no transfer target — they never auto-opened a page (packs-desk excepted, B-05)", () => {
    for (const id of Object.keys(treasury)) {
      /* stack50-wave3 B-05: packs sell on /pricing, so packs-desk
         names it and the frame renders the standard transfer footer;
         the other Treasury customs have no standalone page and stay
         null by design. */
      if (id === "packs-desk") {
        expect(STATION_BY_ID.get(id)!.websitePath, id).toBe("/pricing");
      } else {
        expect(STATION_BY_ID.get(id)!.websitePath, id).toBeNull();
      }
      expect(STATION_BY_ID.get(id)!.membersOnly, id).toBe(true);
    }
  });

  it("guests at the Treasury get the pitch, members the panels (pin e, Treasury cut)", () => {
    for (const id of Object.keys(treasury)) {
      const s = STATION_BY_ID.get(id)!;
      expect(resolveStationPanel(s, true).type, id).toBe("guest-pitch");
      expect(resolveStationPanel(s, false).type, id).toBe("custom");
    }
  });
});

describe("newestEditorProjectId", () => {
  it("no projects → no deep link (the step-through opens fresh)", () => {
    expect(newestEditorProjectId([])).toBeNull();
  });
  it("picks the greatest created_at, whatever the list order", () => {
    expect(
      newestEditorProjectId([
        { id: "old", created_at: "2026-09-01T10:00:00Z" },
        { id: "newest", created_at: "2026-10-15T10:00:00Z" },
        { id: "mid", created_at: "2026-10-02T10:00:00Z" },
      ]),
    ).toBe("newest");
  });
  it("keeps list order on ties and unreadable stamps", () => {
    expect(
      newestEditorProjectId([
        { id: "first", created_at: "not-a-date" },
        { id: "second", created_at: null },
      ]),
    ).toBe("first");
  });
  it("skips rows without a usable id", () => {
    expect(
      newestEditorProjectId([
        { id: "", created_at: "2026-10-15T10:00:00Z" },
        { id: "real", created_at: "2026-09-01T10:00:00Z" },
      ]),
    ).toBe("real");
  });
});

describe("editorStepthroughSearch", () => {
  it("builds the ?project= deep link the editor reads", () => {
    expect(editorStepthroughSearch("proj-123")).toBe("project=proj-123");
  });
  it("escapes the id and stays empty without one", () => {
    expect(editorStepthroughSearch("a b/c")).toBe("project=a%20b%2Fc");
    expect(editorStepthroughSearch(null)).toBe("");
  });
  it("carries a Library preset seed as the editor's own param (join repair)", () => {
    expect(editorStepthroughSearch(null, { param: "fx", slug: "golden-hour" })).toBe("fx=golden-hour");
    expect(editorStepthroughSearch("proj-1", { param: "textstyle", slug: "bold-caps" })).toBe(
      "project=proj-1&textstyle=bold-caps",
    );
    expect(editorStepthroughSearch("proj-1", null)).toBe("project=proj-1");
  });
  it("carries a Shorts seed as the 2D deep link's own query (stack50 world-shorts)", () => {
    /* The seed is not a translation of the page's link — it is the
       link's own search half, from the same builders, so the two
       can never drift apart. */
    expect(editorShortSearch({ mode: "duet", id: "vid-1" })).toBe(duetEditorHref("vid-1").split("?")[1]);
    expect(editorShortSearch({ mode: "stitch", id: "vid-2" })).toBe(stitchEditorHref("vid-2").split("?")[1]);
    expect(editorShortSearch({ mode: "sound", id: "snd-1" })).toBe(shortSoundEditorHref("snd-1").split("?")[1]);
    expect(editorShortSearch({ mode: "duet", id: "vid-1" })).toBe("tab=repurpose&duet=video:vid-1");
    expect(editorShortSearch({ mode: "stitch", id: "vid-2" })).toBe("tab=repurpose&stitch=video:vid-2");
    expect(editorShortSearch({ mode: "sound", id: "snd-1" })).toBe("tab=repurpose&sound=short:snd-1");
    expect(editorStepthroughSearch(null, null, { mode: "duet", id: "vid-1" })).toBe(
      "tab=repurpose&duet=video:vid-1",
    );
    expect(editorStepthroughSearch("proj-1", null, { mode: "sound", id: "snd-1" })).toBe(
      "project=proj-1&tab=repurpose&sound=short:snd-1",
    );
  });
});

describe("the editor station's shape (the router that once excluded it is gone)", () => {
  it("the editor station is a step-through, never a panel route", () => {
    const editor = STATION_BY_ID.get("visual-vibes-editor")!;
    expect(editor.panel.kind).toBe("stepthrough");
    expect(resolveStationPanel(editor, false).type).toBe("stepthrough");
  });
});

describe("stationGuestBlocked", () => {
  it("blocks a guest at a members-only door (the editor)", () => {
    const editor = STATION_BY_ID.get("visual-vibes-editor")!;
    expect(stationGuestBlocked(editor, true)).toBe(true);
    expect(stationGuestBlocked(editor, false)).toBe(false);
  });
  it("never blocks an open door (the jukebox, the gallery)", () => {
    expect(stationGuestBlocked(STATION_BY_ID.get("jukebox")!, true)).toBe(false);
    expect(stationGuestBlocked(STATION_BY_ID.get("front-row-gallery")!, true)).toBe(false);
  });
});
