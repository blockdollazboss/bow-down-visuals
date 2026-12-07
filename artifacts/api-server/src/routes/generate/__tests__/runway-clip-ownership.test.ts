/**
 * Runway-clip poll ownership pins (launch-prep, Dec 7 — the Dec 6
 * security audit finding): GET /generate-runway-clip/:taskId used to
 * hand the finished clip's preview URL to ANY signed-in member who
 * knew a task id — the ownership check gated only the charge confirm,
 * never the delivery. The poll now resolves the task's owner from the
 * pending map / durable reserve row and answers a non-owner exactly
 * like an unknown task:
 *  - a non-owner poll is refused with the unknown-task shape, carries
 *    no URL, never reaches the provider, and does NOT consume or
 *    refund the owner's task (the owner can still collect it after);
 *  - the owner's own poll goes through and delivers the clip URL;
 *  - the Veo branch (veo-<uuid> ids) enforces the same gate.
 */
import { describe, it, expect, vi, beforeAll, afterAll, beforeEach } from "vitest";
import express from "express";
import type { AddressInfo } from "node:net";

const h = vi.hoisted(() => ({
  retrieveCalls: [] as string[],
  veoPollCalls: 0,
  taskSeq: 0,
}));

vi.mock("../../../middlewares/require-auth", () => ({
  requireAuth: (req: any, _res: any, next: any) => {
    req.userId = req.headers["x-test-user"] ?? "user-owner";
    req.userCredits = 100_000;
    next();
  },
}));

vi.mock("../../../lib/credits", () => ({
  chargeCredits: vi.fn(async () => 4242),
  chargeCreditsAtomic: vi.fn(async () => 4242),
  refundCredits: vi.fn(async () => {}),
  OutOfCreditsError: class OutOfCreditsError extends Error {},
  LedgerWriteError: class LedgerWriteError extends Error {},
}));

vi.mock("../../../lib/objectStorage", () => ({
  uploadMediaToSupabaseStorage: vi.fn(async () => "clips/test.mp4"),
  uploadFileStreamToSupabaseStorage: vi.fn(async () => "clips/test.mp4"),
  SUPABASE_CLIPS_BUCKET: "clips",
  refreshSupabaseStorageUrl: async (ref: string) => `https://minted.test/${ref}`,
  parseSupabaseStorageRef: () => null,
}));

vi.mock("../../../lib/supabase-admin", () => ({
  getSupabaseAdmin: () => ({}),
}));

vi.mock("../../../lib/rail-core", () => ({
  invokeRailHandler: vi.fn(async () => ({ status: 200, body: {} })),
}));

vi.mock("../../../lib/clip-charge-obligations", () => ({
  recordClipCharge: vi.fn(async () => {}),
}));

vi.mock("../../../lib/veo-client", () => ({
  submitVeoVideo: vi.fn(async () => "operations/test-op"),
  pollVeoOperation: vi.fn(async () => {
    h.veoPollCalls += 1;
    return { done: false };
  }),
  downloadVeoVideoToFile: vi.fn(async () => {}),
}));

vi.mock("../pre-production", () => ({
  getLockedPack: vi.fn(async () => {
    throw new Error("no pack in this test");
  }),
}));

vi.mock("@runwayml/sdk", () => ({
  default: class FakeRunway {
    imageToVideo = {
      create: async () => ({ id: `task-${++h.taskSeq}` }),
    };
    textToVideo = {
      create: async () => ({ id: `task-${++h.taskSeq}` }),
    };
    tasks = {
      retrieve: async (id: string) => {
        h.retrieveCalls.push(id);
        return { status: "SUCCEEDED", output: ["https://provider.test/finished-clip.mp4"] };
      },
    };
  },
}));

import runwayClipRouter from "../runway-clip";

let server: any;
let baseUrl: string;

beforeAll(async () => {
  process.env["RUNWAYML_API_SECRET"] = "test-secret";
  const app = express();
  app.use(express.json());
  app.use((req: any, _res: any, next: any) => {
    req.log = { error: () => {}, info: () => {}, warn: () => {} };
    next();
  });
  app.use(runwayClipRouter);
  server = app.listen(0, "127.0.0.1");
  await new Promise<void>((r) => server.on("listening", r));
  baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});
afterAll(async () => {
  await new Promise<void>((r) => server.close(() => r()));
});
beforeEach(() => {
  h.retrieveCalls.length = 0;
  h.veoPollCalls = 0;
});

const PROMPT = "A singer performs on a rooftop stage at night, dramatic spotlight";

async function submit(user: string, body: Record<string, unknown>) {
  const res = await fetch(`${baseUrl}/generate-runway-clip`, {
    method: "POST",
    headers: { "Content-Type": "application/json", "x-test-user": user },
    body: JSON.stringify(body),
  });
  return { status: res.status, json: (await res.json()) as any };
}

async function poll(user: string, taskId: string) {
  const res = await fetch(`${baseUrl}/generate-runway-clip/${taskId}`, {
    headers: { "x-test-user": user },
  });
  return { status: res.status, json: (await res.json()) as any };
}

describe("GET /generate-runway-clip/:taskId ownership", () => {
  it("refuses a non-owner like an unknown task — no URL, no provider call, task not consumed", async () => {
    const sub = await submit("user-owner", { promptText: PROMPT });
    expect(sub.status).toBe(200);
    const taskId = sub.json.taskId as string;
    expect(taskId).toBeTruthy();

    const stranger = await poll("user-stranger", taskId);
    expect(stranger.json).toEqual({ status: "failed", error: "Unknown or expired clip task." });
    expect(stranger.json.url).toBeUndefined();
    /* The gate fires before the provider is ever called. */
    expect(h.retrieveCalls).toEqual([]);

    /* The stranger's attempt did not consume or refund the task:
       the owner still collects the finished clip afterwards. */
    const owner = await poll("user-owner", taskId);
    expect(owner.json.status).toBe("succeeded");
    expect(owner.json.url).toBe("https://provider.test/finished-clip.mp4");
  });

  it("delivers to the owner on the first poll", async () => {
    const sub = await submit("user-owner", { promptText: PROMPT });
    expect(sub.status).toBe(200);
    const owner = await poll("user-owner", sub.json.taskId as string);
    expect(owner.json.status).toBe("succeeded");
    expect(owner.json.url).toBe("https://provider.test/finished-clip.mp4");
  });

  it("enforces the same gate on Veo tasks (veo-<uuid> ids)", async () => {
    const sub = await submit("user-owner", { promptText: PROMPT, model: "veo3_1" });
    expect(sub.status).toBe(200);
    const taskId = sub.json.taskId as string;
    expect(taskId.startsWith("veo-")).toBe(true);

    const stranger = await poll("user-stranger", taskId);
    expect(stranger.json).toEqual({ status: "failed", error: "Unknown or expired clip task." });
    expect(stranger.json.url).toBeUndefined();
    /* The stranger's poll never reached the Veo provider either. */
    expect(h.veoPollCalls).toBe(0);

    const owner = await poll("user-owner", taskId);
    expect(owner.json.status).toBe("processing");
    expect(h.veoPollCalls).toBe(1);
  });
});
