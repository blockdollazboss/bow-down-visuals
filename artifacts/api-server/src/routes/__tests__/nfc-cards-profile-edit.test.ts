/**
 * nfc-cards-profile-edit.test.ts — PUT /api/nfc-cards/profile/:slug
 * column-name mapping.
 *
 * The defect: the handler spread the parsed camelCase zod body
 * (displayName, avatarUrl, isActive, ...) straight into the PostgREST
 * .update() on nfc_profiles, whose columns are snake_case
 * (display_name, avatar_url, is_active — lib/db/src/schema/nfc-cards.ts
 * and supabase/migrations/0057_nfc_tables.sql agree). PostgREST
 * rejects an update naming a column that does not exist, so every
 * profile edit carrying one of those keys failed against the real
 * store with "Update failed".
 *
 * The fix maps the public camelCase shape to the table's snake_case
 * columns explicitly at the route (PROFILE_UPDATE_COLUMNS /
 * toProfileUpdateRow in routes/nfc-cards.ts). The public API shape is
 * unchanged.
 *
 * WHAT THE HARNESS PROVES: the fake below models the PostgREST rule
 * that matters — an .update() patch containing a key that is not a
 * real column of nfc_profiles comes back as a PGRST204 error and
 * applies nothing. Against the pre-fix handler the full-edit test
 * fails (500 + the recorded patch carries camelCase keys); against
 * the fixed handler the recorded patch is exactly the snake_case
 * column set and the row actually changes.
 */
import { describe, it, expect, vi, beforeEach, beforeAll, afterAll } from "vitest";
import express from "express";
import type { AddressInfo } from "node:net";

type Row = Record<string, unknown>;

/* The real nfc_profiles columns (schema + 0057 port). */
const NFC_PROFILE_COLUMNS = new Set([
  "id",
  "slug",
  "user_id",
  "display_name",
  "title",
  "bio",
  "avatar_url",
  "links",
  "theme",
  "tap_count",
  "is_active",
  "created_at",
  "updated_at",
]);

const h = vi.hoisted(() => ({
  state: {
    profiles: new Map<string, Row>(),
    /** Every .update() patch handed to PostgREST, in order. */
    updatePatches: [] as Row[],
  },
}));

function project(row: Row, cols: string): Row {
  if (cols.trim() === "*") return { ...row };
  const out: Row = {};
  for (const c of cols.split(",").map((s) => s.trim())) out[c] = row[c] ?? null;
  return out;
}

function makeFakeSupabase() {
  const store = h.state.profiles;
  return {
    from: (_table: string) => ({
      select: (cols: string) => {
        const filters: Array<[string, unknown]> = [];
        const chain: Row = {
          eq: (col: string, val: unknown) => {
            filters.push([col, val]);
            return chain;
          },
          maybeSingle: () => {
            const matched = [...store.values()].find((row) =>
              filters.every(([c, v]) => row[c] === v),
            );
            return Promise.resolve({
              data: matched ? project(matched, cols) : null,
              error: null,
            });
          },
        };
        return chain;
      },
      update: (patch: Row) => {
        h.state.updatePatches.push({ ...patch });
        const filters: Array<[string, unknown]> = [];
        const run = () => {
          // PostgREST: an unknown column in the patch fails the
          // whole update and applies nothing.
          const bad = Object.keys(patch).find((k) => !NFC_PROFILE_COLUMNS.has(k));
          if (bad) {
            return {
              data: null,
              error: {
                code: "PGRST204",
                message: `Could not find the '${bad}' column of 'nfc_profiles' in the schema cache`,
              },
            };
          }
          let updated: Row | undefined;
          for (const row of store.values()) {
            if (filters.every(([c, v]) => row[c] === v)) {
              Object.assign(row, patch);
              updated = row;
            }
          }
          return { row: updated, error: null as Row | null };
        };
        const chain: Row = {
          eq: (col: string, val: unknown) => {
            filters.push([col, val]);
            return chain;
          },
          select: (cols: string) => ({
            single: () => {
              const { row, error } = run();
              if (error) return Promise.resolve({ data: null, error });
              if (!row) {
                return Promise.resolve({
                  data: null,
                  error: { code: "PGRST116", message: "no rows" },
                });
              }
              return Promise.resolve({ data: project(row, cols), error: null });
            },
          }),
          then: (onF: (v: unknown) => unknown, onR?: (e: unknown) => unknown) =>
            Promise.resolve()
              .then(() => {
                const { error } = run();
                return { data: null, error };
              })
              .then(onF, onR),
        };
        return chain;
      },
    }),
  };
}

vi.mock("../../middlewares/require-auth", () => ({
  requireAuth: (req: any, _res: any, next: any) => {
    req.userId = req.headers["x-test-user"] ?? "test-user";
    next();
  },
}));

vi.mock("../admin", () => ({
  requireAdmin: (_req: any, _res: any, next: any) => next(),
}));

vi.mock("../../lib/mirrorMedia", () => ({
  mirrorExternalMediaUrl: async () => null,
}));

vi.mock("../../lib/objectStorage", () => ({
  refreshSupabaseStorageUrl: async (u: string) => u,
}));

vi.mock("../../lib/supabase-admin", () => ({
  getSupabaseAdmin: () => makeFakeSupabase(),
}));

import nfcCardsRouter from "../nfc-cards";

const SLUG = "king-card-abc123";
const PROFILE_ID = "00000000-0000-4000-8000-000000000001";

function seedProfile(over: Row = {}) {
  h.state.profiles.set(PROFILE_ID, {
    id: PROFILE_ID,
    slug: SLUG,
    user_id: "test-user",
    display_name: "King",
    title: "Creator",
    bio: "old bio",
    avatar_url: null,
    links: [],
    theme: "gold-black",
    tap_count: 7,
    is_active: true,
    ...over,
  });
}

function stored(): Row {
  return h.state.profiles.get(PROFILE_ID)!;
}

let base = "";
let server: ReturnType<express.Express["listen"]>;
beforeAll(async () => {
  const app = express();
  app.use(express.json());
  app.use(nfcCardsRouter);
  await new Promise<void>((resolve) => {
    server = app.listen(0, () => resolve());
  });
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});
afterAll(async () => {
  await new Promise<void>((resolve) => server.close(() => resolve()));
});

beforeEach(() => {
  h.state.profiles.clear();
  h.state.updatePatches = [];
  seedProfile();
});

async function putProfile(body: Row, user?: string) {
  const res = await fetch(`${base}/nfc-cards/profile/${SLUG}`, {
    method: "PUT",
    headers: {
      "content-type": "application/json",
      ...(user ? { "x-test-user": user } : {}),
    },
    body: JSON.stringify(body),
  });
  return { status: res.status, json: (await res.json()) as Row };
}

describe("PUT /nfc-cards/profile/:slug — column mapping", () => {
  it("sends exactly the snake_case columns for a full edit and applies it", async () => {
    const { status, json } = await putProfile({
      displayName: "King Shark",
      title: "Host",
      bio: "new bio",
      avatarUrl: "https://example.com/avatar.png",
      links: [{ label: "Site", url: "https://bowdownvisuals.com" }],
      isActive: false,
    });
    expect(status).toBe(200);
    expect(json["ok"]).toBe(true);

    expect(h.state.updatePatches).toHaveLength(1);
    expect(Object.keys(h.state.updatePatches[0]!).sort()).toEqual(
      [
        "avatar_url",
        "bio",
        "display_name",
        "is_active",
        "links",
        "title",
        "updated_at",
      ].sort(),
    );

    expect(stored()["display_name"]).toBe("King Shark");
    expect(stored()["title"]).toBe("Host");
    expect(stored()["bio"]).toBe("new bio");
    expect(stored()["avatar_url"]).toBe("https://example.com/avatar.png");
    expect(stored()["links"]).toEqual([
      { label: "Site", url: "https://bowdownvisuals.com" },
    ]);
    expect(stored()["is_active"]).toBe(false);
    // Untouched columns stay untouched.
    expect(stored()["tap_count"]).toBe(7);
    expect(stored()["theme"]).toBe("gold-black");

    const profile = json["profile"] as Row;
    expect(profile["display_name"]).toBe("King Shark");
    expect(profile["avatar_url"]).toBe("https://example.com/avatar.png");
  });

  it("maps a partial edit to only the given columns", async () => {
    const { status } = await putProfile({ bio: "just a bio" });
    expect(status).toBe(200);
    expect(h.state.updatePatches).toHaveLength(1);
    expect(Object.keys(h.state.updatePatches[0]!).sort()).toEqual(
      ["bio", "updated_at"].sort(),
    );
    expect(stored()["bio"]).toBe("just a bio");
    expect(stored()["display_name"]).toBe("King");
  });

  it("clears the avatar when avatarUrl is null (avatar_url: null, not a dropped key)", async () => {
    seedProfile({ avatar_url: "https://example.com/old.png" });
    const { status } = await putProfile({ avatarUrl: null });
    expect(status).toBe(200);
    expect(h.state.updatePatches[0]).toMatchObject({ avatar_url: null });
    expect(stored()["avatar_url"]).toBeNull();
  });

  it("refuses a non-owner without touching the store", async () => {
    const { status } = await putProfile({ displayName: "Nope" }, "someone-else");
    expect(status).toBe(404);
    expect(h.state.updatePatches).toHaveLength(0);
    expect(stored()["display_name"]).toBe("King");
  });
});
