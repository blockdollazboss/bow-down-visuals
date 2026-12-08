import { Router, type Request } from "express";
import { z } from "zod";
import { publicApiLimiter } from "../lib/rate-limit";
import { getSupabaseAdmin } from "../lib/supabase-admin";
import {
  FREE_LEAD_MAGNET_DAILY_CAP,
  analyzeFreeHook,
  analyzeFreeTitle,
  getLeadMagnetUsageStore,
  leadMagnetDayKey,
  leadMagnetVisitorKey,
} from "../lib/lead-magnet";

const router = Router();

/* ─── Public free lead-magnet checks (Final Stack item 12) ───────
   The acquisition front door for the member hook/title analyzers.
   Signed-out visitors get FREE_LEAD_MAGNET_DAILY_CAP (3) free
   instant checks per UTC day — one shared pool across both tools,
   counted durably per visitor (migration 0351) — then an honest
   sign-up door (429 free_cap_reached with the doors in the body).
   A signed-in member (valid Supabase JWT) is never treated as a
   capped guest (Stack 3, Dec 6 list item 2): their checks count
   against their own member pool, and at the cap the 429 routes
   them to the member path (/analytics-hub) instead of the
   sign-up door.
   The checks are deterministic heuristics (lib/lead-magnet.ts):
   no provider call, no credits, $0 to serve. Member pricing is
   untouched: /api/analyze-hook stays 75 Visual Bucs behind
   requireAuth, title-studio stays 100. Nothing here imports the
   credits lib at all — the free tier cannot charge anyone.
   publicApiLimiter (30/min/IP) rides along as the flood backstop;
   the daily cap is the real wall. */

const SIGNUP_PATH = "/signup?next=/analytics-hub";
const LOGIN_PATH = "/login?next=/analytics-hub";
/** Where a signed-in member belongs: the full member analyzers. */
const MEMBER_PATH = "/analytics-hub";

/* Optional member identity (SOLVE-EVERYTHING Stack 3, Dec 6 list
   item 2): these doors are public, but a signed-in member who sends
   their Supabase JWT is NOT a guest. A member's free checks count
   against their OWN pool (keyed by user id, never the shared IP
   hash — a guest on the same network can no longer cap a member),
   and at the cap a member is routed to the MEMBER path (the full
   analyzers), never shown the sign-up door meant for guests. No or
   invalid token simply means guest — this is an optional door, the
   JWT is verified against Supabase exactly like qr-login's. */
async function optionalMemberId(req: Request): Promise<string | null> {
  const authHeader = req.headers.authorization;
  if (!authHeader?.startsWith("Bearer ")) return null;
  const jwt = authHeader.slice("Bearer ".length).trim();
  if (!jwt) return null;
  try {
    const admin = getSupabaseAdmin();
    const { data, error } = await admin.auth.getUser(jwt);
    if (error || !data?.user) return null;
    return data.user.id;
  } catch {
    return null;
  }
}

async function visitorOf(
  req: Request,
): Promise<{ dayKey: string; visitorKey: string; memberId: string | null }> {
  const memberId = await optionalMemberId(req);
  return {
    dayKey: leadMagnetDayKey(),
    visitorKey: memberId ? `member:${memberId}` : leadMagnetVisitorKey(req.ip),
    memberId,
  };
}

async function freeState(
  req: Request,
): Promise<{ used: number; cap: number; remaining: number; memberId: string | null }> {
  const { dayKey, visitorKey, memberId } = await visitorOf(req);
  const used = await getLeadMagnetUsageStore().getCount(dayKey, visitorKey);
  return {
    used,
    cap: FREE_LEAD_MAGNET_DAILY_CAP,
    remaining: Math.max(0, FREE_LEAD_MAGNET_DAILY_CAP - used),
    memberId,
  };
}

function capReachedBody(state: { used: number; cap: number; remaining: number }) {
  return {
    error: "free_cap_reached",
    message:
      `You've used today's ${state.cap} free checks. Create a free account to keep going — ` +
      `members get the full AI hook and title analysis, and your free checks reset tomorrow.`,
    free: state,
    signupPath: SIGNUP_PATH,
    loginPath: LOGIN_PATH,
  };
}

/** The cap answer for a signed-in member: same 429 + error code (the
 *  free pool IS spent), but the door is the member path — no sign-up
 *  pitch for someone who already has an account. */
function memberCapReachedBody(state: { used: number; cap: number; remaining: number }) {
  return {
    error: "free_cap_reached",
    member: true,
    message:
      `You've used today's ${state.cap} free checks — but you're signed in, so you don't need them: ` +
      `the full AI hook and title analysis is in your member tools.`,
    free: state,
    memberPath: MEMBER_PATH,
    fullTool: { label: "Full AI hook and title analysis", path: MEMBER_PATH },
  };
}

/** Today's free-check state for this visitor — spends nothing. */
router.get("/free-tools/usage", publicApiLimiter, async (req, res) => {
  const state = await freeState(req);
  const { memberId, ...free } = state;
  res.json({
    free,
    signupPath: SIGNUP_PATH,
    loginPath: LOGIN_PATH,
    ...(memberId ? { member: true, memberPath: MEMBER_PATH } : {}),
  });
});

const hookCheckSchema = z.object({
  transcript: z.string().trim().min(10).max(3000),
  platform: z.enum(["tiktok", "instagram", "youtube", "x"]).optional().default("tiktok"),
  niche: z.string().trim().max(100).optional().default(""),
});

const titleCheckSchema = z.object({
  title: z.string().trim().min(3).max(200),
  platform: z.enum(["tiktok", "instagram", "youtube"]).optional().default("youtube"),
});

async function spendOneFreeCheck(
  req: Request,
  res: import("express").Response,
): Promise<{ used: number; cap: number; remaining: number } | null> {
  const identity = await visitorOf(req);
  const used0 = await getLeadMagnetUsageStore().getCount(identity.dayKey, identity.visitorKey);
  const state = {
    used: used0,
    cap: FREE_LEAD_MAGNET_DAILY_CAP,
    remaining: Math.max(0, FREE_LEAD_MAGNET_DAILY_CAP - used0),
  };
  if (state.remaining <= 0) {
    res
      .status(429)
      .json(identity.memberId ? memberCapReachedBody(state) : capReachedBody(state));
    return null;
  }
  const used = await getLeadMagnetUsageStore().increment(identity.dayKey, identity.visitorKey);
  const after = {
    used,
    cap: FREE_LEAD_MAGNET_DAILY_CAP,
    remaining: Math.max(0, FREE_LEAD_MAGNET_DAILY_CAP - used),
  };
  // A racing visitor can push two parallel checks past the pre-check;
  // the increment is the authority — if it lands over the cap, this
  // check still answers (it was spent honestly) but the NEXT one is
  // refused. The pool can overshoot by at most the in-flight count.
  return after;
}

router.post("/free-tools/hook-check", publicApiLimiter, async (req, res) => {
  const parsed = hookCheckSchema.safeParse(req.body ?? {});
  if (!parsed.success) {
    res.status(400).json({
      error: "Invalid request.",
      details: parsed.error.issues.map((i) => ({ field: i.path.join("."), message: i.message })),
    });
    return;
  }
  const free = await spendOneFreeCheck(req, res);
  if (!free) return;
  const analysis = analyzeFreeHook(parsed.data.transcript, parsed.data.platform);
  res.json({
    kind: "hook",
    analysis,
    platform: parsed.data.platform,
    free,
    fullTool: {
      label: "Full AI hook analysis",
      path: "/analytics-hub",
      signupPath: SIGNUP_PATH,
      loginPath: LOGIN_PATH,
    },
  });
});

router.post("/free-tools/title-check", publicApiLimiter, async (req, res) => {
  const parsed = titleCheckSchema.safeParse(req.body ?? {});
  if (!parsed.success) {
    res.status(400).json({
      error: "Invalid request.",
      details: parsed.error.issues.map((i) => ({ field: i.path.join("."), message: i.message })),
    });
    return;
  }
  const free = await spendOneFreeCheck(req, res);
  if (!free) return;
  const analysis = analyzeFreeTitle(parsed.data.title, parsed.data.platform);
  res.json({
    kind: "title",
    analysis,
    platform: parsed.data.platform,
    free,
    fullTool: {
      label: "Full AI title studio",
      path: "/hooks?tab=titles",
      signupPath: SIGNUP_PATH,
      loginPath: LOGIN_PATH,
    },
  });
});

export default router;
