/* ─── free-tools-guest.ts — the Hook Desk's GUEST tier (S50 W2-16) ──
   The 2D /free-tools page is the bounded public tier of the hook and
   title analyzers: 3 free instant checks per visitor per day, counted
   DURABLY on the server, then an honest sign-up door. In the palace
   the hook analyzer sits behind the members-only Hook Desk, so a
   guest at that door used to get only the guest pitch and could
   never reach the free tier the website offers everyone.

   This seam gives the Hook Desk the SAME tier — not a second one.
   It rides the exact server rail the 2D page rides
   (artifacts/api-server/src/routes/lead-magnet.ts):

     GET  /api/free-tools/usage        → { free, signupPath, loginPath }
     POST /api/free-tools/hook-check   { transcript, platform }
     POST /api/free-tools/title-check  { title, platform }

   The daily cap (FREE_LEAD_MAGNET_DAILY_CAP = 3, one shared pool
   across both checks, per visitor per UTC day, migration 0351) is
   counted by that rail and ONLY by that rail — a check run in-world
   spends from the same pool a check on /free-tools spends from, and
   the 429 `free_cap_reached` answer carries the same sign-up door
   paths the page shows. No counter is invented here, no credits are
   touched, and member pricing (75 VB hook analysis, 100 VB title
   studio, behind sign-in) is unchanged. */

export const FREE_TOOLS_USAGE_PATH = "/api/free-tools/usage";

export type FreeToolsMode = "hook" | "title";

export function freeToolsCheckPath(mode: FreeToolsMode): string {
  return mode === "hook" ? "/api/free-tools/hook-check" : "/api/free-tools/title-check";
}

/** The route's own platform enums (lead-magnet.ts zod schemas). */
export const FREE_HOOK_PLATFORMS = ["tiktok", "instagram", "youtube", "x"] as const;
export const FREE_TITLE_PLATFORMS = ["youtube", "tiktok", "instagram"] as const;

export function freeToolsPlatforms(mode: FreeToolsMode): readonly string[] {
  return mode === "hook" ? FREE_HOOK_PLATFORMS : FREE_TITLE_PLATFORMS;
}

/** The request body the rail's zod schemas accept — the same shape
 *  the 2D page posts (hook sends `transcript`, title sends `title`). */
export function buildFreeCheckPayload(
  mode: FreeToolsMode,
  text: string,
  platform: string,
): { transcript: string; platform: string } | { title: string; platform: string } {
  return mode === "hook" ? { transcript: text, platform } : { title: text, platform };
}

/* ─── Wire shapes ─────────────────────────────────────────────────── */

export interface FreeToolsState {
  used: number;
  cap: number;
  remaining: number;
}

export interface FreeToolsDoors {
  signupPath: string;
  loginPath: string;
}

/** The rail's own door paths (lead-magnet.ts SIGNUP_PATH/LOGIN_PATH)
 *  — the fallbacks used until the rail's answer lands. */
export const FREE_TOOLS_DOORS_FALLBACK: FreeToolsDoors = {
  signupPath: "/signup?next=/analytics-hub",
  loginPath: "/login?next=/analytics-hub",
};

function numOr(v: unknown, fallback: number): number {
  return typeof v === "number" && Number.isFinite(v) ? v : fallback;
}

/** Parse a `{ free: { used, cap, remaining } }` state off any of the
 *  rail's answers (usage, a check result, or the 429 body). Null
 *  when the wire carries no usable state — the caller keeps the
 *  honest hidden chip, exactly like the 2D page. */
export function parseFreeToolsState(data: unknown): FreeToolsState | null {
  const free = (data as { free?: unknown } | null)?.free;
  if (!free || typeof free !== "object") return null;
  const f = free as { used?: unknown; cap?: unknown; remaining?: unknown };
  if (typeof f.cap !== "number" || typeof f.remaining !== "number") return null;
  return { used: numOr(f.used, 0), cap: f.cap, remaining: f.remaining };
}

/** The sign-up door paths off the rail's answer, with the rail's own
 *  constants as the fallback when a field is absent. */
export function parseFreeToolsDoors(data: unknown): FreeToolsDoors {
  const d = (data ?? {}) as { signupPath?: unknown; loginPath?: unknown };
  return {
    signupPath:
      typeof d.signupPath === "string" && d.signupPath ? d.signupPath : FREE_TOOLS_DOORS_FALLBACK.signupPath,
    loginPath:
      typeof d.loginPath === "string" && d.loginPath ? d.loginPath : FREE_TOOLS_DOORS_FALLBACK.loginPath,
  };
}

/* ─── Check results ───────────────────────────────────────────────── */

export interface FreeCheckAnalysis {
  /** Axis scores keyed by the analyzer's own field names — the
   *  component picks the three its mode shows (the 2D page's rule). */
  scores: Record<string, number>;
  overallScore: number;
  verdict: string;
  weaknesses: string[];
  tips: string[];
}

export type FreeCheckOutcome =
  | { kind: "ok"; free: FreeToolsState | null; doors: FreeToolsDoors; analysis: FreeCheckAnalysis }
  | { kind: "capped"; free: FreeToolsState | null; doors: FreeToolsDoors }
  | { kind: "invalid" }
  | { kind: "failed" };

const SCORE_FIELDS = ["curiosityGap", "patternInterrupt", "clarity", "curiosity", "specificity"] as const;

/** Read one check response the way the 2D page reads it: a 429 with
 *  `error: "free_cap_reached"` is the cap door (never an error), a
 *  400 is the "give it a little more" line, anything else without an
 *  `analysis` is a plain failure. */
export function parseFreeCheckOutcome(status: number, data: unknown): FreeCheckOutcome {
  const d = (data ?? {}) as { error?: unknown; analysis?: unknown };
  if (status === 429 && d.error === "free_cap_reached") {
    return { kind: "capped", free: parseFreeToolsState(data), doors: parseFreeToolsDoors(data) };
  }
  if (status === 400) return { kind: "invalid" };
  if (status < 200 || status >= 300 || !d.analysis || typeof d.analysis !== "object") {
    return { kind: "failed" };
  }
  const a = d.analysis as Record<string, unknown>;
  const arr = (v: unknown) => (Array.isArray(v) ? v.filter((s): s is string => typeof s === "string") : []);
  const scores: Record<string, number> = {};
  for (const f of SCORE_FIELDS) scores[f] = numOr(a[f], 0);
  return {
    kind: "ok",
    free: parseFreeToolsState(data),
    doors: parseFreeToolsDoors(data),
    analysis: {
      scores,
      overallScore: numOr(a.overallScore, 0),
      verdict: typeof a.verdict === "string" ? a.verdict : "",
      weaknesses: arr(a.weaknesses),
      tips: arr(a.tips),
    },
  };
}
