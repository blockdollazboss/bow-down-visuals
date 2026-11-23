/**
 * W7-D05 + W7-D07 pins for POST /prepare-export-files:
 *  - D07: a traversal-shaped projectId must NOT steer the export
 *    directory — the dir is named from the server-generated prepareId
 *    UUID and sits directly under os.tmpdir(); projectId survives
 *    only as registry data.
 *  - D05: an ffprobe exec failure surfaces the house probe string in
 *    the member response — never the raw exec text (command line +
 *    internal temp path).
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
vi.mock("../../lib/safe-fetch", () => ({
  fetchPublicUrl: async (_url: string, init?: { method?: string }) => {
    if (init?.method === "HEAD") return new Response(null, { status: 200 });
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
    const json = (await res.json()) as { prepareId: string; exportDir: string };
    expect(dirname(json.exportDir)).toBe(tmpdir());
    expect(basename(json.exportDir)).toBe(`export-${json.prepareId}`);
    expect(json.exportDir).not.toContain("evil");
    /* projectId is preserved as data on the registry entry. */
    expect(getPreparedExport(json.prepareId)?.projectId).toBe(evil);
    if (existsSync(json.exportDir)) rmSync(json.exportDir, { recursive: true, force: true });
  });

  it("D05: an ffprobe failure answers the house probe string, never the raw exec text", async () => {
    const res = await fetch(`${base}/prepare-export-files`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ projectId: "proj-1", clips: [clip] }),
    });
    expect(res.status).toBe(200);
    const json = (await res.json()) as {
      exportDir: string;
      clips: { error: string | null; ffprobeValid: boolean }[];
    };
    expect(json.clips).toHaveLength(1);
    expect(json.clips[0]!.ffprobeValid).toBe(false);
    expect(json.clips[0]!.error).toContain("could not read the clip");
    expect(json.clips[0]!.error).not.toContain("Command failed");
    expect(json.clips[0]!.error).not.toContain("ffprobe -v");
    expect(json.clips[0]!.error).not.toContain(json.exportDir);
    if (existsSync(json.exportDir)) rmSync(json.exportDir, { recursive: true, force: true });
  });
});
