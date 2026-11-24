/**
 * W7-D05 + W7-D07 pins for POST /prepare-export-files:
 *  - D07: a traversal-shaped projectId must NOT steer the export
 *    directory — the dir is named from the server-generated prepareId
 *    UUID and sits directly under os.tmpdir(); projectId survives
 *    only as registry data.
 *  - D05: an ffprobe exec failure surfaces the house probe string in
 *    the member response — never the raw exec text (command line +
 *    internal temp path).
 * W8-A02 pins (added with the A02 fix):
 *  - The member response carries NO server filesystem paths: no
 *    top-level exportDir, no per-entry localPath. (The W7 pins above
 *    originally read exportDir from the response; they now read it
 *    from the registry record, where it stays server-side — the
 *    D07/D05 intents are unchanged.)
 *  - A raw download-seam failure (fetch/stream prose) surfaces the
 *    house download sentence in the per-item error, never the raw
 *    text — for both the clip entry and the audio entry.
 * REAL router + REAL prepared-exports registry; only auth, the
 * SSRF-guarded fetch door, and storage URL refresh are mocked. The
 * clip download returns garbage bytes so the REAL ffprobe fails.
 */
import { describe, it, expect, vi, beforeAll, afterAll } from "vitest";
import express from "express";
import type { AddressInfo } from "node:net";
import { tmpdir } from "os";
import { join, dirname, basename } from "path";
import { existsSync, rmSync } from "fs";

vi.mock("../../middlewares/require-auth", () => ({
  requireAuth: (req: { userId?: string }, _res: unknown, next: () => void) => {
    req.userId = "user-1";
    next();
  },
}));
const fetchState = vi.hoisted(() => ({ mode: "garbage" as "garbage" | "throw" }));
vi.mock("../../lib/safe-fetch", () => ({
  fetchPublicUrl: async (_url: string, init?: { method?: string }) => {
    if (init?.method === "HEAD") return new Response(null, { status: 200 });
    if (fetchState.mode === "throw") {
      throw new Error("fetch failed: getaddrinfo ENOTFOUND cdn.test (raw network prose)");
    }
    return new Response(new Uint8Array(8192).fill(7), {
      status: 200,
      headers: { "Content-Type": "video/mp4" },
    });
  },
}));
vi.mock("../../lib/objectStorage", () => ({
  refreshSupabaseStorageUrl: async (url: string) => url,
}));

import prepareExportFilesRouter from "../generate/prepare-export-files";
import { getPreparedExport } from "../../lib/prepared-exports";

let base = "";
let server: ReturnType<express.Express["listen"]>;
beforeAll(async () => {
  const app = express();
  app.use(express.json());
  app.use((req, _res, next) => {
    (req as unknown as { log: unknown }).log = { info() {}, error() {}, warn() {} };
    next();
  });
  app.use(prepareExportFilesRouter);
  await new Promise<void>((resolve) => { server = app.listen(0, () => resolve()); });
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});
afterAll(async () => { await new Promise((r) => server.close(r)); });

const clip = {
  sceneNumber: 1,
  sceneTitle: "Opening",
  clipId: null,
  provider: null,
  approved: true,
  selected: true,
  urlFields: { "clip.url": "https://cdn.test/scene1.mp4" },
};

describe("POST /prepare-export-files (W7-D05/D07)", () => {
  it("D07: a traversal-shaped projectId yields an exportDir directly under os.tmpdir(), named from prepareId", async () => {
    const evil = "a/../../../evil";
    const res = await fetch(`${base}/prepare-export-files`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ projectId: evil, clips: [clip] }),
    });
    expect(res.status).toBe(200);
    const json = (await res.json()) as { prepareId: string; exportDir?: string };
    /* W8-A02: the response no longer carries the server path at all —
       the dir lives on the registry record, asserted here instead. */
    expect(json.exportDir).toBeUndefined();
    const entry = getPreparedExport(json.prepareId);
    expect(entry).toBeDefined();
    expect(dirname(entry!.exportDir)).toBe(tmpdir());
    expect(basename(entry!.exportDir)).toBe(`export-${json.prepareId}`);
    expect(entry!.exportDir).not.toContain("evil");
    /* projectId is preserved as data on the registry entry. */
    expect(entry?.projectId).toBe(evil);
    if (existsSync(entry!.exportDir)) rmSync(entry!.exportDir, { recursive: true, force: true });
  });

  it("D05: an ffprobe failure answers the house probe string, never the raw exec text", async () => {
    const res = await fetch(`${base}/prepare-export-files`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ projectId: "proj-1", clips: [clip] }),
    });
    expect(res.status).toBe(200);
    const json = (await res.json()) as {
      prepareId: string;
      clips: { error: string | null; ffprobeValid: boolean; localPath?: string }[];
    };
    expect(json.clips).toHaveLength(1);
    expect(json.clips[0]!.ffprobeValid).toBe(false);
    expect(json.clips[0]!.error).toContain("could not read the clip");
    expect(json.clips[0]!.error).not.toContain("Command failed");
    expect(json.clips[0]!.error).not.toContain("ffprobe -v");
    const entry = getPreparedExport(json.prepareId);
    expect(entry).toBeDefined();
    expect(json.clips[0]!.error).not.toContain(entry!.exportDir);
    /* W8-A02: no per-entry server path in the member response either. */
    expect(json.clips[0]!.localPath).toBeUndefined();
    if (existsSync(entry!.exportDir)) rmSync(entry!.exportDir, { recursive: true, force: true });
  });
});

describe("POST /prepare-export-files (W8-A02)", () => {
  it("A02: a raw download failure surfaces the house download sentence in clip + audio errors, never the raw prose", async () => {
    fetchState.mode = "throw";
    try {
      const res = await fetch(`${base}/prepare-export-files`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          projectId: "proj-dl",
          clips: [clip],
          audioUrl: "https://cdn.test/master.mp3",
        }),
      });
      expect(res.status).toBe(200);
      const json = (await res.json()) as {
        prepareId: string;
        clips: { error: string | null }[];
        audio: { error: string | null; localPath?: string } | null;
      };
      expect(json.clips[0]!.error).toBe(
        "Scene 1 clip download failed: Download failed. The clip URL may be expired or invalid. Re-generate this clip.",
      );
      expect(json.audio).not.toBeNull();
      expect(json.audio!.error).toBe(
        "Audio download failed. The audio URL may be expired or invalid.",
      );
      expect(json.audio!.localPath).toBeUndefined();
      const raw = JSON.stringify(json);
      expect(raw).not.toContain("getaddrinfo");
      expect(raw).not.toContain("raw network prose");
      const entry = getPreparedExport(json.prepareId);
      if (entry && existsSync(entry.exportDir)) rmSync(entry.exportDir, { recursive: true, force: true });
    } finally {
      fetchState.mode = "garbage";
    }
  });
});
