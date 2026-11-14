/**
 * POST /api/auto-clipper/resolve — the found-source confirmation feed.
 *
 * Fakes only: requireAuth is stubbed, the yt-dlp runner is injected.
 * Pins: 200 { source } with NO charge surface involved, creator-name →
 * latest VOD through the route, and honest error statuses (400 bad
 * body/host, 404 nothing found, 502 platform read failed).
 */
import { describe, it, expect, vi, beforeAll, afterAll } from "vitest";
import express from "express";
import type { AddressInfo } from "node:net";

vi.mock("../../../middlewares/require-auth", () => ({
  requireAuth: (req: any, _res: any, next: any) => {
    req.userId = "user-1";
    next();
  },
}));

import { createClipperResolveRouter } from "../clipper-resolve";
import type { YtDlpRunner } from "../../../lib/clipper-ingest";

let base = "";
let server: ReturnType<express.Express["listen"]>;

const fakeRunner: YtDlpRunner = async (args: string[]) => {
  const target = args[args.length - 1]!;
  if (target.includes("broken")) throw new Error("yt-dlp exploded");
  if (args.includes("--flat-playlist")) {
    if (target.includes("emptychannel")) return JSON.stringify({ entries: [] });
    return JSON.stringify({ entries: [{ id: "2222", url: "https://www.twitch.tv/videos/2222" }] });
  }
  return JSON.stringify({
    title: "Big Stream Night",
    uploader: "somechannel",
    duration: 7542,
    thumbnail: "https://static-cdn.jtvnw.net/thumb.jpg",
  });
};

async function postJson(path: string, body?: unknown) {
  const res = await fetch(`${base}${path}`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  return { status: res.status, json: (await res.json().catch(() => null)) as Record<string, any> | null };
}

beforeAll(async () => {
  const app = express();
  app.use(express.json());
  app.use(createClipperResolveRouter(fakeRunner));
  await new Promise<void>((resolve) => { server = app.listen(0, () => resolve()); });
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});

afterAll(async () => {
  await new Promise((r) => server.close(r));
});

describe("POST /api/auto-clipper/resolve", () => {
  it("answers 200 { source } for a Twitch VOD link — no charge fields anywhere", async () => {
    const r = await postJson("/auto-clipper/resolve", {
      kind: "twitch",
      query: "https://www.twitch.tv/videos/1234567890?t=9s",
    });
    expect(r.status).toBe(200);
    expect(r.json?.["source"]).toEqual({
      kind: "twitch",
      sourceUrl: "https://www.twitch.tv/videos/1234567890",
      title: "Big Stream Night",
      creatorName: "somechannel",
      durationSec: 7542,
      thumbnailUrl: "https://static-cdn.jtvnw.net/thumb.jpg",
    });
    expect(JSON.stringify(r.json)).not.toMatch(/credit|charge|bucs/i);
  });

  it("resolves a bare creator name to the latest VOD", async () => {
    const r = await postJson("/auto-clipper/resolve", { kind: "twitch", query: "somechannel" });
    expect(r.status).toBe(200);
    expect(r.json?.["source"]?.["sourceUrl"]).toBe("https://www.twitch.tv/videos/2222");
  });

  it("answers 400 for a bad body", async () => {
    expect((await postJson("/auto-clipper/resolve", { kind: "vimeo", query: "x" })).status).toBe(400);
    expect((await postJson("/auto-clipper/resolve", { kind: "twitch" })).status).toBe(400);
    expect((await postJson("/auto-clipper/resolve", {})).status).toBe(400);
  });

  it("answers 400 for a host that doesn't match the kind", async () => {
    const r = await postJson("/auto-clipper/resolve", {
      kind: "youtube",
      query: "https://www.twitch.tv/videos/123",
    });
    expect(r.status).toBe(400);
    expect(r.json?.["error"]).toBe("UNSUPPORTED_HOST");
  });

  it("answers 404 when the channel has no VODs", async () => {
    const r = await postJson("/auto-clipper/resolve", { kind: "twitch", query: "emptychannel" });
    expect(r.status).toBe(404);
    expect(r.json?.["error"]).toBe("NOT_FOUND");
  });

  it("answers 502 when the platform read fails", async () => {
    const r = await postJson("/auto-clipper/resolve", {
      kind: "twitch",
      query: "https://www.twitch.tv/brokenchannel",
    });
    expect(r.status).toBe(502);
    expect(r.json?.["error"]).toBe("RESOLUTION_FAILED");
  });
});
