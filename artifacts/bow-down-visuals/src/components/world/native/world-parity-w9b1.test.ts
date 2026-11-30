/**
 * Source-contract pins for Stack 50 Wave 9 Lane B1 (live surfaces):
 * the seven 2D live surfaces that never crossed over are mounted
 * in-World, whole, into the Live desks — creator halves in
 * LiveStudioDesk / LiveBackstageDesk, viewer halves in
 * LiveWatchDesk — and every rail rides inside the mounted
 * component, the same treatment as 2D. No charge path is added:
 * battles, call-ins, captions, summary, reach, broadcast, and the
 * mod console are all free reads/writes on their own rails. If a
 * future edit unmounts a dock or forks a rail, this file turns red
 * before the World drifts from the pages.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

const FE = join(__dirname, "..", "..", "..");

function read(rel: string): string {
  return readFileSync(join(FE, rel), "utf8");
}

const liveDesk = read("components/world/native/LiveDesk.tsx");

describe("W9-B01 — Live Battles + crown strip docked in the Live desks", () => {
  it("mounts the 2D panel whole on both halves, crown strip with the viewer half", () => {
    expect(liveDesk).toContain(
      'import LiveBattlesPanel, { LiveBattleCrownStrip } from "@/components/live/LiveBattlesPanel";',
    );
    expect(liveDesk).toContain('data-testid="world-live-battles-creator"');
    expect(liveDesk).toContain("<LiveBattlesPanel showMine />");
    expect(liveDesk).toContain('data-testid="world-live-watch-battles"');
    expect(liveDesk).toContain("<LiveBattleCrownStrip />");
    expect(liveDesk).toContain("<LiveBattlesPanel streamId={streamId} />");
  });

  it("the battle rails ride inside the component (never forked)", () => {
    const lib = read("lib/live-battles.ts");
    expect(lib).toContain('"/api/live-battles"');
    expect(lib).toContain('"/api/live-battles/mine"');
    expect(lib).toContain('"/api/live-battles/crown"');
    const panel = read("components/live/LiveBattlesPanel.tsx");
    expect(panel).toContain("liveBattleByStreamPath");
    expect(panel).toContain("LiveBattleCrownStrip");
  });
});

describe("W9-B02 — Fan Call-Ins docked in the Live desks", () => {
  it("mounts the host queue beside Guests & backstage and the viewer request in the watch desk", () => {
    expect(liveDesk).toContain(
      'import CallInQueuePanel from "@/components/go-live/CallInQueuePanel";',
    );
    expect(liveDesk).toContain(
      'import CallInPanel from "@/components/live/CallInPanel";',
    );
    expect(liveDesk).toContain('data-testid="world-live-callin-queue"');
    expect(liveDesk).toContain("<CallInQueuePanel />");
    expect(liveDesk).toContain('data-testid="world-live-watch-callin"');
    expect(liveDesk).toContain('<CallInPanel streamId={streamId} isLive={isLive} />');
  });

  it("the call-in rails ride inside the components (never forked)", () => {
    const api = read("lib/go-live/callin-api.ts");
    expect(api).toContain("/call-ins");
    expect(api).toContain("/call-ins/mine");
    expect(api).toContain("/cancel");
    expect(api).toContain("/leave");
  });
});

describe("W9-B03 — Live Captions Bar docked in LiveWatchDesk", () => {
  it("mounts the 2D captions bar whole, by the player", () => {
    expect(liveDesk).toContain(
      'import LiveCaptionsBar from "@/components/live/LiveCaptionsBar";',
    );
    expect(liveDesk).toContain('data-testid="world-live-watch-captions"');
    expect(liveDesk).toContain("<LiveCaptionsBar streamId={streamId} />");
  });

  it("the captions rail rides inside the component (never forked)", () => {
    const client = read("lib/live-captions-client.ts");
    expect(client).toContain("/api/live-captions/languages");
    const bar = read("components/live/LiveCaptionsBar.tsx");
    expect(bar).toContain("live-captions-bar");
  });
});

describe("W9-B04 — Post-stream Summary Card docked in LiveWatchDesk", () => {
  it("mounts the 2D summary card whole, on ended streams only", () => {
    expect(liveDesk).toContain(
      'import StreamSummaryCard from "@/components/live/StreamSummaryCard";',
    );
    expect(liveDesk).toContain('data-testid="world-live-watch-summary"');
    expect(liveDesk).toContain("{stream && !isLive && (");
    expect(liveDesk).toContain("<StreamSummaryCard streamId={streamId} />");
  });

  it("the summary rail rides inside the component, owner-only by the API", () => {
    const card = read("components/live/StreamSummaryCard.tsx");
    expect(card).toContain("`/api/live/${streamId}/summary`");
    expect(card).toContain("res.status === 403");
  });
});

describe("W9-B05 — ReachWatch viewer side docked in LiveWatchDesk", () => {
  it("mounts the 2D Reach panel whole with the watch page's exact props", () => {
    expect(liveDesk).toContain(
      'import ReachWatchPanel from "@/components/reach/ReachWatchPanel";',
    );
    expect(liveDesk).toContain('data-testid="world-live-watch-reach"');
    expect(liveDesk).toContain(
      '<ReachWatchPanel streamId={streamId} profileId={creator?.id ?? null} isLive={isLive} isOwner={false} />',
    );
  });

  it("the live-list, raid, and redeem rails ride inside the component", () => {
    const panel = read("components/reach/ReachWatchPanel.tsx");
    expect(panel).toContain('"/api/live-streams/live"');
    expect(panel).toContain("reachApi.watchHeartbeat");
    expect(panel).toContain("raid");
    expect(panel).toContain("redeem");
  });
});

describe("W9-B06 — Broadcast Channels + inbox docked in the Live studio desk", () => {
  it("mounts the 2D channels panel whole beside BroadcastStudio", () => {
    expect(liveDesk).toContain(
      'import BroadcastChannelsPanel from "@/components/go-live/BroadcastChannelsPanel";',
    );
    expect(liveDesk).toContain('data-testid="world-live-broadcast-channels"');
    expect(liveDesk).toContain("<BroadcastChannelsPanel />");
  });

  it("the broadcast rails ride inside the component (never forked)", () => {
    const api = read("lib/reach-api.ts");
    expect(api).toContain("broadcastChannels");
    expect(api).toContain('"/api/reach/broadcast/channels"');
    expect(api).toContain("joinBroadcast");
    expect(api).toContain("postBroadcast");
    expect(api).toContain("broadcastInbox");
  });
});

describe("W9-B11 — Mod Console docked in the Live studio desk", () => {
  it("mounts the 2D mod console whole beside the stream controls", () => {
    expect(liveDesk).toContain(
      'import { ModConsolePanel } from "@/components/trust/TrustPanels";',
    );
    expect(liveDesk).toContain('data-testid="world-live-mod-console"');
    expect(liveDesk).toContain("<ModConsolePanel />");
  });

  it("the mod-console rails ride inside the component (never forked)", () => {
    const trust = read("components/trust/TrustPanels.tsx");
    expect(trust).toContain("`/api/mod-console?profileId=${profileId}`");
    expect(trust).toContain('"/api/mod-console/automod"');
  });
});
