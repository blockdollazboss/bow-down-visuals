import { Router, type Request } from "express";
import { z } from "zod";
import { publicApiLimiter } from "../lib/rate-limit";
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
   The checks are deterministic heuristics (lib/lead-magnet.ts):
   no provider call, no credits, $0 to serve. Member pricing is
   untouched: /api/analyze-hook stays 75 Visual Bucs behind
   requireAuth, title-studio stays 100. Nothing here imports the
   credits lib at all — the free tier cannot charge anyone.
   publicApiLimiter (30/min/IP) rides along as the flood backstop;
   the daily cap is the real wall. */

const SIGNUP_PATH = "/signup?next=/analytics-hub";
const LOGIN_PATH = "/login?next=/analytics-hub";

function visitorOf(req: Request): { dayKey: string; visitorKey: string } {
  return { dayKey: leadMagnetDayKey(), visitorKey: leadMagnetVisitorKey(req.ip) };
}

async function freeState(req: Request): Promise<{ used: number; cap: number; remaining: number }> {
  const { dayKey, visitorKey } = visitorOf(req);
  const used = await getLeadMagnetUsageStore().getCount(dayKey, visitorKey);
  return {
    used,
    cap: FREE_LEAD_MAGNET_DAILY_CAP,
    remaining: Math.max(0, FREE_LEAD_MAGNET_DAILY_CAP - used),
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

/** Today's free-check state for this visitor — spends nothing. */
router.get("/free-tools/usage", publicApiLimiter, async (req, res) => {
  const state = await freeState(req);
  res.json({ free: state, signupPath: SIGNUP_PATH, loginPath: LOGIN_PATH });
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
  const state = await freeState(req);
  if (state.remaining <= 0) {
    res.status(429).json(capReachedBody(state));
    return null;
  }
  const { dayKey, visitorKey } = visitorOf(req);
  const used = await getLeadMagnetUsageStore().increment(dayKey, visitorKey);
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
