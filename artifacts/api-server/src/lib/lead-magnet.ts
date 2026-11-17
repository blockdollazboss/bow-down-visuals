import { createHash } from "node:crypto";
import { ipKeyGenerator } from "express-rate-limit";

/**
 * lead-magnet.ts — the bounded free tier for the hook/title
 * analyzers (Final Stack item 12; goal free-lead-magnet-tools:
 * "free analyses are measured CAC, not a giveaway").
 *
 * The full analyzers are member tools: POST /api/analyze-hook
 * (75 Visual Bucs, AI-scored) and title-studio (100 Visual Bucs,
 * AI-generated). This module powers their PUBLIC front door:
 *
 *   - a small number of FREE instant checks for signed-out
 *     visitors — FREE_LEAD_MAGNET_DAILY_CAP (3) per visitor per
 *     UTC day, ONE shared pool across the free hook check and the
 *     free title check;
 *   - the checks are deterministic, on-device heuristics: no
 *     provider call, no credits, $0 to serve. They score the same
 *     axes the member hook analyzer scores (curiosity gap, pattern
 *     interrupt, clarity) from the text itself, and say plainly
 *     that the full AI analysis is a member tool;
 *   - at the cap the route answers 429 with an honest sign-up door
 *     (see routes/lead-magnet.ts) — the cap is the product.
 *
 * Counting is durable or it is not a cap: usage goes through the
 * LeadMagnetUsageStore seam. The default is an in-memory store;
 * at boot src/index.ts installs the DB-backed store
 * (lib/lead-magnet-db.ts, migration 0351) layered over the same
 * in-memory mirror, so the cap survives restarts and — if the
 * database is ever unavailable — still holds per-process. It never
 * degrades to unlimited.
 *
 * Visitor identity: a truncated SHA-256 of the request IP
 * (IPv6-normalized via express-rate-limit's ipKeyGenerator, the
 * house pattern in lib/rate-limit.ts). Raw IPs are never stored;
 * the hash is only ever a counter key.
 */

export const FREE_LEAD_MAGNET_DAILY_CAP =
  Number(process.env["LEAD_MAGNET_FREE_DAILY_CAP"]) || 3;

/** UTC day key (YYYY-MM-DD) — the same shape the AI router uses. */
export function leadMagnetDayKey(date: Date = new Date()): string {
  return date.toISOString().slice(0, 10);
}

/** "visitor:<hash>" counter key for a request IP. */
export function leadMagnetVisitorKey(ip: string | undefined | null): string {
  const normalized = ip ? ipKeyGenerator(ip) : "unknown";
  const hash = createHash("sha256").update(normalized, "utf8").digest("hex").slice(0, 32);
  return `visitor:${hash}`;
}

/* ------------------------------------------------------------------ */
/* Usage store seam                                                    */
/* ------------------------------------------------------------------ */

export interface LeadMagnetUsageStore {
  getCount(dayKey: string, visitorKey: string): Promise<number>;
  increment(dayKey: string, visitorKey: string): Promise<number>;
}

/** Process-local store: one Map per UTC day, pruned on day change. */
export class InMemoryLeadMagnetUsageStore implements LeadMagnetUsageStore {
  private currentDay: string | null = null;
  private counts = new Map<string, number>();

  private prune(dayKey: string): void {
    if (this.currentDay !== dayKey) {
      this.counts.clear();
      this.currentDay = dayKey;
    }
  }

  async getCount(dayKey: string, visitorKey: string): Promise<number> {
    this.prune(dayKey);
    return this.counts.get(`${dayKey}|${visitorKey}`) ?? 0;
  }

  async increment(dayKey: string, visitorKey: string): Promise<number> {
    this.prune(dayKey);
    const key = `${dayKey}|${visitorKey}`;
    const next = (this.counts.get(key) ?? 0) + 1;
    this.counts.set(key, next);
    return next;
  }
}

let usageStore: LeadMagnetUsageStore = new InMemoryLeadMagnetUsageStore();

export function setLeadMagnetUsageStore(store: LeadMagnetUsageStore): void {
  usageStore = store;
}

export function getLeadMagnetUsageStore(): LeadMagnetUsageStore {
  return usageStore;
}

/** Test hook: restore the in-memory default and drop the DB layer. */
export function resetLeadMagnetForTests(): void {
  usageStore = new InMemoryLeadMagnetUsageStore();
}

/* ------------------------------------------------------------------ */
/* Free hook check — deterministic scoring of an opening transcript.   */
/* Mirrors the member analyzer's axes so the free taste and the paid   */
/* tool speak the same language. Scores are 1–10, house clamp style.   */
/* ------------------------------------------------------------------ */

export interface FreeHookAnalysis {
  curiosityGap: number;
  patternInterrupt: number;
  clarity: number;
  overallScore: number;
  verdict: string;
  weaknesses: string[];
  tips: string[];
}

const QUESTION_WORDS = /\b(how|why|what|when|who|which|secret|truth|mistake|never|nobody|everyone|stop|wait)\b/i;
const NUMBER_RE = /\d/;
const SECOND_PERSON_RE = /\b(you|your|you're|you've)\b/i;
const FIRST_SENTENCE_RE = /^[^.!?]+[.!?]?/;

function clamp10(n: number): number {
  return Math.min(10, Math.max(1, Math.round(n)));
}

export function analyzeFreeHook(transcript: string, platform: string): FreeHookAnalysis {
  const text = transcript.trim();
  const words = text.split(/\s+/).filter(Boolean);
  const wordCount = words.length;
  const firstSentence = (text.match(FIRST_SENTENCE_RE)?.[0] ?? text).trim();
  const firstWords = firstSentence.split(/\s+/).filter(Boolean).length;
  const hasQuestion = /\?/.test(firstSentence) || QUESTION_WORDS.test(firstSentence);
  const hasNumber = NUMBER_RE.test(firstSentence);
  const hasSecondPerson = SECOND_PERSON_RE.test(firstSentence);
  const hasEllipsisOrTease = /(\.\.\.|—|but then|until|before you|watch)/i.test(firstSentence);
  const startsWithFiller = /^(hey|hi|hello|so|okay|ok|um|uh|welcome|guys)\b/i.test(firstSentence);

  let curiosity = 3;
  if (hasQuestion) curiosity += 3;
  if (hasEllipsisOrTease) curiosity += 2;
  if (hasNumber) curiosity += 1;
  if (firstWords <= 12) curiosity += 1;

  let interrupt = 3;
  if (hasNumber) interrupt += 2;
  if (/\!/.test(firstSentence)) interrupt += 1;
  if (hasSecondPerson) interrupt += 2;
  if (/\b(stop|wait|never|nobody|everyone|truth|secret|mistake)\b/i.test(firstSentence)) interrupt += 2;
  if (startsWithFiller) interrupt -= 2;

  let clarityScore = 4;
  if (firstWords >= 4 && firstWords <= 16) clarityScore += 3;
  if (hasSecondPerson) clarityScore += 1;
  if (wordCount >= 20) clarityScore += 1;
  if (startsWithFiller) clarityScore -= 1;
  if (firstWords > 24) clarityScore -= 2;

  const curiosityGap = clamp10(curiosity);
  const patternInterrupt = clamp10(interrupt);
  const clarity = clamp10(clarityScore);
  const overallScore = clamp10((curiosityGap + patternInterrupt + clarity) / 3);

  const weaknesses: string[] = [];
  if (!hasQuestion) weaknesses.push("The opening never opens a question the viewer has to keep watching to answer.");
  if (startsWithFiller) weaknesses.push("It starts with filler (“hey guys” energy) instead of the strongest line — the first two seconds are the whole ad for the rest.");
  if (!hasSecondPerson) weaknesses.push("It never speaks to the viewer directly — “you” language turns a monologue into a conversation.");
  if (firstWords > 24) weaknesses.push("The first sentence runs long; the point lands after most viewers have already scrolled.");
  if (!hasNumber && !hasEllipsisOrTease) weaknesses.push("Nothing specific to grab onto — a number, a result, or an unfinished thought would give the scroll a reason to stop.");
  if (weaknesses.length === 0) weaknesses.push("No big leaks in the basics — the remaining gains are in wording and delivery, which is what the full analysis digs into.");

  const tips: string[] = [];
  if (!hasQuestion) tips.push("Try leading with the question your video answers — asked out loud, not answered yet.");
  if (!hasNumber) tips.push("If you have a number (days, dollars, attempts, results), put it in the first sentence.");
  tips.push("Read the first sentence out loud: if it takes more than one breath, cut it in half.");
  if (platform === "youtube") tips.push("On YouTube the hook and the title have to promise the same thing — check yours match.");

  const verdict =
    overallScore >= 8
      ? "Strong opening — this hook earns the next 30 seconds."
      : overallScore >= 5
        ? "Workable opening with clear leaks to fix before you post."
        : "This opening is leaking viewers — the first sentence needs a rebuild.";

  return {
    curiosityGap,
    patternInterrupt,
    clarity,
    overallScore,
    verdict,
    weaknesses: weaknesses.slice(0, 4),
    tips: tips.slice(0, 3),
  };
}

/* ------------------------------------------------------------------ */
/* Free title check — deterministic scoring of a single title.         */
/* ------------------------------------------------------------------ */

export interface FreeTitleAnalysis {
  curiosity: number;
  clarity: number;
  specificity: number;
  overallScore: number;
  verdict: string;
  weaknesses: string[];
  tips: string[];
}

export function analyzeFreeTitle(title: string, platform: string): FreeTitleAnalysis {
  const text = title.trim();
  const chars = text.length;
  const words = text.split(/\s+/).filter(Boolean);
  const hasNumber = NUMBER_RE.test(text);
  const hasQuestion = /\?/.test(text) || QUESTION_WORDS.test(text);
  const hasSecondPerson = SECOND_PERSON_RE.test(text);
  const hasBracket = /[([].+[)\]]/.test(text);
  const allCapsWords = words.filter((w) => w.length > 2 && w === w.toUpperCase()).length;
  const idealMax = platform === "tiktok" || platform === "instagram" ? 60 : 70;

  let curiosity = 3;
  if (hasQuestion) curiosity += 3;
  if (hasNumber) curiosity += 2;
  if (hasBracket) curiosity += 1;
  if (hasSecondPerson) curiosity += 1;

  let clarityScore = 4;
  if (chars >= 20 && chars <= idealMax) clarityScore += 3;
  if (chars > idealMax) clarityScore -= 2;
  if (chars < 12) clarityScore -= 2;
  if (words.length >= 4) clarityScore += 1;

  let specificity = 3;
  if (hasNumber) specificity += 3;
  if (hasSecondPerson) specificity += 1;
  if (/\b(my|i|we)\b/i.test(text)) specificity += 1;
  if (allCapsWords > 2) specificity -= 1;

  const curiosityScore = clamp10(curiosity);
  const clarity = clamp10(clarityScore);
  const specificityScore = clamp10(specificity);
  const overallScore = clamp10((curiosityScore + clarity + specificityScore) / 3);

  const weaknesses: string[] = [];
  if (!hasNumber) weaknesses.push("No number — specific numbers (“3 mistakes”, “30 days”) out-click vague promises.");
  if (!hasQuestion) weaknesses.push("It states a topic instead of opening a gap — the viewer should feel a question the video answers.");
  if (chars > idealMax) weaknesses.push(`At ${chars} characters it will get cut off where it matters — ${platform === "youtube" ? "YouTube" : "the feed"} shows roughly the first ${idealMax}.`);
  if (chars < 12) weaknesses.push("Very short titles read as low-effort in a feed full of promises — give the click a reason.");
  if (allCapsWords > 2) weaknesses.push("Too much ALL CAPS — one shouted word lands, a shouted title gets skipped.");
  if (weaknesses.length === 0) weaknesses.push("The basics are covered — the remaining gains are in sharper wording, which is what the full title studio generates options for.");

  const tips: string[] = [];
  if (!hasSecondPerson) tips.push("Try a “you” version — titles that talk to the viewer out-click titles that talk about the video.");
  tips.push("Write five versions and keep the one a stranger would repeat to a friend.");
  if (platform !== "youtube") tips.push("Keep the strongest two or three words first — feeds crop from the right.");

  const verdict =
    overallScore >= 8
      ? "Click-ready — this title earns its place in the feed."
      : overallScore >= 5
        ? "Decent title with clear upgrades available before you post."
        : "This title is doing too little — it needs a sharper promise.";

  return {
    curiosity: curiosityScore,
    clarity,
    specificity: specificityScore,
    overallScore,
    verdict,
    weaknesses: weaknesses.slice(0, 4),
    tips: tips.slice(0, 3),
  };
}
