/**
 * By-id scope census (pre-launch Item 4 — data isolation backstop).
 *
 * THE DEFECT CLASS THIS PINS: a by-id route (`/things/:id`) that reads or
 * mutates a row by id WITHOUT scoping to the caller — the cross-user
 * leak that has no database-level backstop on the Neon store (zero RLS
 * in lib/db/migrations by design) and only a partial one on Supabase
 * (see supabase/migrations/0066 + 0067). Lane 2's audit sampled the
 * pattern; this census makes it exhaustive and permanent: EVERY by-id
 * registration in the tree must classify as exactly one of —
 *
 *   (a) ADMIN-GUARDED   — the registration carries requireAdmin;
 *   (b) USER-SCOPED     — the handler, or a same-file handler/helper it
 *                         delegates to (the tree's dominant shapes:
 *                         ownList(req, id), ownedStream(req), actor(req),
 *                         requireOwnedProfile(...), participant checks),
 *                         carries a caller-scope token (req.userId /
 *                         user_id / userId / own* / owned* / actor( /
 *                         participant / owner / invitee columns);
 *   (c) RELAY-GATED     — a shared-secret relay token instead of a user;
 *   (d) PUBLIC-BY-DESIGN — enumerated in PUBLIC_BY_DESIGN below, each
 *                         with its reason (share slug, capability token,
 *                         public page data);
 *   (e) FINDING         — enumerated in FINDINGS below with the gap
 *                         stated. A finding is NAMED, never hidden: the
 *                         test passes with it listed, and fails the day
 *                         a NEW unscoped route appears outside the list.
 *
 * Method: static source census in the house style of
 * lib/__tests__/baseline-tables.test.ts — route files are read from
 * disk, registrations parsed, and each handler resolved through up to
 * two levels of same-file delegation (inline body → named handler →
 * helper it calls), because this tree registers shared handlers by
 * name (e.g. router.post("/album-publish/:id", requireAuth,
 * publishAlbumHandler)). Stale exceptions fail too: an enumerated key
 * that no longer matches a live registration breaks the suite, so the
 * lists cannot rot into fiction.
 */
import { describe, it, expect } from "vitest";
import * as fs from "node:fs";
import * as path from "node:path";

const routesDir = path.join(__dirname, "..");

function walk(dir: string): string[] {
  const out: string[] = [];
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) {
      if (e.name !== "__tests__") out.push(...walk(p));
    } else if (e.name.endsWith(".ts")) out.push(p);
  }
  return out;
}

const SCOPE_RE =
  /req\.userId|user_id|userId|\bown\w*\(|\bowned\w*\(|\bactor\(|participant|isOwner|requireOwner|requireOwned\w*\(|hostUserId|creatorId|authorId|invitee|recipientId/;

function bodyOf(src: string, name: string): string {
  const re = new RegExp(
    `(?:async\\s+function|function|const|let)\\s+${name}\\b`,
  );
  const m = re.exec(src);
  if (!m) return "";
  return src.slice(m.index, m.index + 6000);
}

function scopedDeep(src: string, window: string, depth: number): boolean {
  if (SCOPE_RE.test(window)) return true;
  if (depth <= 0) return false;
  const ids = new Set<string>();
  // Called identifiers: name(...)
  for (const m of window.matchAll(/\b([A-Za-z_]\w*)\s*\(/g)) ids.add(m[1]!);
  // Bare handler identifiers passed by reference: ..., publishAlbumHandler)
  for (const m of window.matchAll(/,\s*([A-Za-z_]\w*)\s*\)?\s*;?\s*$/gm))
    ids.add(m[1]!);
  for (const id of ids) {
    const b = bodyOf(src, id);
    if (b && scopedDeep(src, b, depth - 1)) return true;
  }
  return false;
}

type Row = {
  key: string;
  admin: boolean;
  relay: boolean;
  scoped: boolean;
};

function census(): { total: number; byId: Row[] } {
  const regRe = /\b(?:router|app)\.(get|post|put|patch|delete)\(\s*"([^"]+)"/g;
  let total = 0;
  const byId: Row[] = [];
  for (const f of walk(routesDir).sort()) {
    const src = fs.readFileSync(f, "utf8");
    const rel = path.relative(routesDir, f);
    const regs = [...src.matchAll(regRe)];
    regs.forEach((m, i) => {
      total++;
      const p = m[2]!;
      if (!p.includes(":")) return;
      const start = m.index!;
      const end = i + 1 < regs.length ? regs[i + 1]!.index! : src.length;
      const window = src.slice(start, Math.min(end, start + 8000));
      const argsWindow = src.slice(start, Math.min(end, start + 500));
      byId.push({
        key: `${m[1]!.toUpperCase()} ${p} [${rel}]`,
        admin: /requireAdmin/.test(argsWindow),
        relay: /requireRelayToken/.test(argsWindow),
        scoped: scopedDeep(src, window, 2),
      });
    });
  }
  return { total, byId };
}

/** (d) Public-by-design / capability-credential routes, with reasons. */
const PUBLIC_BY_DESIGN: Record<string, string> = {
  "GET /affiliates/resolve/:code [affiliates.ts]":
    "Public share-link resolution — the affiliate code is the shareable link target (file header marks the route public).",
  "GET /content-plans/p/:slug [content-plans.ts]":
    "Public plan detail by share slug; increments a view counter only.",
  "GET /o/:token [email-tracking.ts]":
    "Email open pixel — the per-delivery token IS the credential (capability URL).",
  "GET /c/:token [email-tracking.ts]":
    "Email click redirect — per-delivery capability token.",
  "GET /u/:token [email-tracking.ts]":
    "Email unsubscribe page — per-delivery capability token.",
  "POST /u/:token [email-tracking.ts]":
    "Email unsubscribe action — per-delivery capability token.",
  "GET /lut/presets/:file [lut.ts]":
    "Static LUT preset file serving — no user data.",
  "GET /sounds/:id [shorts.ts]":
    "Public sound-page metadata for the shared sounds library.",
  "GET /party/rooms/:code [party.ts]":
    "Authenticated, but the room code IS the join credential (capability-by-code); returns room info only, no member data.",
};

/** (c) is detected mechanically; this entry documents the one instance. */
const RELAY_GATED: Record<string, string> = {
  "POST /job-notifications/:id/ack [job-notifications.ts]":
    "Shared-secret relay token (requireRelayToken), not a user session — Lane 2 Item 4 verified.",
};

/**
 * (e) FINDINGS — genuinely unscoped by-id routes, named with the gap.
 * The route is NOT fixed here (out of this lane's scope); the entry
 * exists so the gap is on paper and any NEW gap fails the suite.
 */
const FINDINGS: Record<string, string> = {
  "GET /generate-runway-clip/:taskId [generate/runway-clip.ts]":
    "FINDING (low-medium): pollRunwayClipHandler owner-gates the charge confirm (resolved.userId === req.userId; a mismatch skips the confirm) but returns the finished clip's storage ref/preview URL with no ownership check — any authenticated user who learns another user's taskId can poll it and receive the clip URL. No charge impact; provider task ids are unguessable. Fix owed by a route lane.",
};

describe("by-id scope census — every by-id route is scoped, guarded, or named", () => {
  const { total, byId } = census();

  it("the census actually enumerates the tree (floors, so it cannot silently shrink)", () => {
    expect(total).toBeGreaterThanOrEqual(2000);
    expect(byId.length).toBeGreaterThanOrEqual(800);
  });

  it("every by-id route classifies as admin, relay, user-scoped, public-by-design, or a named finding", () => {
    const unclassified = byId
      .filter(
        (r) =>
          !r.admin &&
          !r.relay &&
          !r.scoped &&
          !(r.key in PUBLIC_BY_DESIGN) &&
          !(r.key in FINDINGS),
      )
      .map((r) => r.key);
    expect(unclassified).toEqual([]);
  });

  it("no stale exceptions: every enumerated key is a live registration", () => {
    const keys = new Set(byId.map((r) => r.key));
    for (const k of Object.keys(PUBLIC_BY_DESIGN)) expect(keys.has(k), k).toBe(true);
    for (const k of Object.keys(RELAY_GATED)) expect(keys.has(k), k).toBe(true);
    for (const k of Object.keys(FINDINGS)) expect(keys.has(k), k).toBe(true);
  });

  it("the relay-gated instance really carries its relay gate", () => {
    for (const k of Object.keys(RELAY_GATED)) {
      const row = byId.find((r) => r.key === k);
      expect(row?.relay, k).toBe(true);
    }
  });

  it("public-by-design entries are not accidentally also scoped/guarded (lists stay honest)", () => {
    for (const k of Object.keys(PUBLIC_BY_DESIGN)) {
      const row = byId.find((r) => r.key === k);
      expect(row, k).toBeDefined();
      expect(row!.admin, k).toBe(false);
      expect(row!.scoped, k).toBe(false);
    }
  });
});
