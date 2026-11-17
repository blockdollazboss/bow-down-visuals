/**
 * AI router — cheap-first provider routing for chat / operator traffic
 * (owner order, Nov 13, 2026: the site AI's running costs must never
 * eat the money customers pay — fixed prices, protected margins).
 *
 * ── The cascade ────────────────────────────────────────────────────
 * A chat/operator text request walks the tiers cheapest-first and the
 * first tier that answers wins:
 *
 *   1. Groq free            — the free chat's existing brain
 *                             (openai/gpt-oss-120b on Groq's free
 *                             tier), reached through the route's own
 *                             caller, injected as a tier adapter.
 *   2. Gemini Flash Lite    — gemini-3.5-flash-lite on the Gemini
 *                             free tier (500 requests/day proven
 *                             Nov 11, 2026). Unavailable when
 *                             GEMINI_API_KEY is not configured.
 *   3. OpenRouter free      — the free-model relief valve
 *                             (openrouter/free slug only; 50/day
 *                             free quota, soft-stopped at 45).
 *                             Unavailable when OPENROUTER_API_KEY
 *                             is not configured.
 *   4. GPT-6 Sol (PAID)     — via getTextModel()/getOpenAI(). Reached
 *                             ONLY when the request is explicitly
 *                             flagged paidCreation by a charging
 *                             route. Ordinary chat/operator traffic
 *                             can never reach it — there is no code
 *                             path from an unflagged request to this
 *                             tier (pinned by ai-router tests).
 *                             PAID-ENTRY MODE (paidOnly, the operator
 *                             /api/chat route): the request enters
 *                             HERE and nowhere else — free tiers, the
 *                             FAQ and the free daily cap are all
 *                             skipped, and a paid-tier failure is
 *                             returned to the caller with its error
 *                             attached, never flattened into a
 *                             free-tier answer (see AiRouteRequest).
 *   5. Local FAQ (terminal) — the free chat's knowledge-base reply,
 *                             composed locally from the operator
 *                             knowledge base. $0, no external call,
 *                             always available; it is the same last
 *                             resort the free chat has always had,
 *                             kept exactly where the route's pinned
 *                             contract puts it: the configured model
 *                             provider answers first when present
 *                             (see routes/__tests__/free-chat-
 *                             grounding.test.ts), the FAQ closes the
 *                             chain when every model tier is down,
 *                             unconfigured, or out of daily budget.
 *
 * ── Guardrails ─────────────────────────────────────────────────────
 * - PER-USER DAILY CAP: one identity (member id, or the caller's
 *   anonymous key) can route at most AI_ROUTER_DAILY_USER_CAP
 *   answered requests per UTC day through this router. The free
 *   chat's only pre-router cap was the shared 30/min/IP route
 *   limiter (publicApiLimiter — a flood wall, not a usage budget);
 *   the house per-user free-AI pace is freeAiLimiter's 30/hour, and
 *   300 ≈ that pace sustained over a heavy 10-hour chat day. It is
 *   also below the Gemini daily budget, so no single user can drain
 *   a whole tier alone. Admins are exempt (house law: ADMIN_EMAILS
 *   are exempt from policy limiters) — the route flags the request.
 * - PER-TIER DAILY BUDGETS: counters keyed by UTC day, matching the
 *   proven free quotas above. A tier at budget is skipped for the
 *   rest of the day; the walk moves on. Groq carries NO router
 *   budget (null) — its existing site behavior is unmetered behind
 *   the route limiter, unchanged.
 * - HONEST EXHAUSTION: when the per-user cap is hit, or every tier
 *   declines/fails and the local FAQ has no answer, the router
 *   returns a typed exhaustion result whose message says plainly
 *   the free AI is used up for today. It NEVER silently upgrades an
 *   unflagged request to the paid tier.
 * - COST LEDGER: every routed request writes one entry (shape
 *   below) — provider, model, estimated provider cost vs the VB
 *   charged — so margins can be audited per action. Free tiers
 *   record $0 (their true cost on the free plans). The paid tier's
 *   figure is an ESTIMATE from token counts at the model's baseline
 *   rate, flagged as such in the entry (costIsEstimate).
 *
 * ── Where the state lives ────────────────────────────────────────
 * The default store/sink are process-local, behind the same
 * fail-open store seam the email theme rotation uses
 * (lib/email-theme-rotation.ts): counters and the ledger ring live
 * in memory; a store/sink error never breaks or blocks a reply
 * (bookkeeping fails open — a counter read error reads as zero
 * usage, a write error is swallowed). On the in-memory default a
 * restart resets the day's counters — budgets re-open, never lock
 * anyone out. The DB-backed budget store + ledger sink landed as
 * the named follow-on (migration 0343, lib/ai-router-db.ts) and
 * are plugged into the set* seams below at server boot
 * (src/index.ts), so production counters survive restarts and the
 * ledger persists; tests keep the in-memory default.
 * Operator Phase 2 wiring also landed (paidOnly paid-entry mode):
 * routes/chat.ts routes through this module, so the budget store
 * and ledger sink plugged in through the set* seams see operator
 * traffic too, with no change to these seams.
 */

import { getOpenAI, getTextModel } from "./ai-clients";
import { logger } from "./logger";

/* ─── Tier identities ─────────────────────────────────────────────── */

export type AiTierId =
  | "local-faq"
  | "groq"
  | "gemini-flash-lite"
  | "openrouter-free"
  | "gpt-6-sol";

export interface AiChatMessage {
  role: string;
  content: string;
}

/* ─── Constants (sources in the header comment) ───────────────────── */

/** Per-user daily cap on routed (answered) chat/operator requests. */
export const AI_ROUTER_DAILY_USER_CAP = 300;

/** Gemini free tier: gemini-3.5-flash-lite allows 500 requests/day. */
export const GEMINI_FLASH_LITE_MODEL = "gemini-3.5-flash-lite";
export const GEMINI_FLASH_LITE_DAILY_BUDGET = 500;

/** OpenRouter free tier: 50 free requests/day; soft stop at 45 so a
    little headroom always remains (bench-helper discipline). */
export const OPENROUTER_FREE_MODEL = "openrouter/free";
export const OPENROUTER_FREE_DAILY_QUOTA = 50;
export const OPENROUTER_FREE_DAILY_BUDGET = 45;

/** Groq free chat model — the same slug the free chat has always
    sent (routes/free-chat.ts); the router does not call Groq itself,
    the constant names the tier's model for the ledger. */
export const GROQ_FREE_CHAT_MODEL = "openai/gpt-oss-120b";

/** GPT-6 Sol baseline rate (lib/ai-clients.ts): $2 input / $10
    output per 1M tokens. Used ONLY to estimate the paid tier's
    provider cost for the ledger — never to charge anyone. */
export const GPT_SOL_INPUT_USD_PER_1M = 2;
export const GPT_SOL_OUTPUT_USD_PER_1M = 10;

/** The plain-words exhaustion message the chat surface shows. It
    carries no prices and no provider names, on purpose. */
export const AI_ROUTER_EXHAUSTION_MESSAGE =
  "The free AI is used up for today — Thy Cheat Code's free answers reset tomorrow. " +
  "For account problems, the Contact page (/contact) is the fastest door. 🦈";

const REQUEST_TIMEOUT_MS = 45_000;
const LEDGER_RING_CAPACITY = 500;

/* ─── Budget store (fail-open seam, rotation-store pattern) ───────── */

export interface AiRouterBudgetStore {
  /** Count recorded for (UTC day, counter key); 0 when absent. */
  getCount(dayKey: string, counterKey: string): Promise<number>;
  /** Add one to (UTC day, counter key); returns the new count. */
  increment(dayKey: string, counterKey: string): Promise<number>;
}

class InMemoryAiRouterBudgetStore implements AiRouterBudgetStore {
  private counts = new Map<string, number>();
  private currentDay: string | null = null;

  private prune(dayKey: string): void {
    if (this.currentDay !== dayKey) {
      this.counts.clear();
      this.currentDay = dayKey;
    }
  }

  async getCount(dayKey: string, counterKey: string): Promise<number> {
    this.prune(dayKey);
    return this.counts.get(`${dayKey}|${counterKey}`) ?? 0;
  }

  async increment(dayKey: string, counterKey: string): Promise<number> {
    this.prune(dayKey);
    const key = `${dayKey}|${counterKey}`;
    const next = (this.counts.get(key) ?? 0) + 1;
    this.counts.set(key, next);
    return next;
  }

  clear(): void {
    this.counts.clear();
    this.currentDay = null;
  }
}

const inMemoryBudgetStore = new InMemoryAiRouterBudgetStore();
let activeBudgetStore: AiRouterBudgetStore = inMemoryBudgetStore;

/** Plug in a durable budget store (lib/ai-router-db.ts, wired at
    boot). Null restores the in-memory default. */
export function setAiRouterBudgetStore(store: AiRouterBudgetStore | null): void {
  activeBudgetStore = store ?? inMemoryBudgetStore;
}

/** The store currently backing the budgets (exposed for tests). */
export function getAiRouterBudgetStore(): AiRouterBudgetStore {
  return activeBudgetStore;
}

/* The router resolves its store through these helpers at call time
   (an explicitly passed store wins; otherwise the module-level
   active store — so a durable store plugged in at boot via
   setAiRouterBudgetStore() reaches routers built at module load). */

/* ─── Cost ledger ─────────────────────────────────────────────────── */

export interface AiCostLedgerEntry {
  /** ISO timestamp of the routed request. */
  timestamp: string;
  /** Member id, or "anon" for guests. */
  userId: string;
  /** The calling surface's action name (e.g. "free-chat"). */
  action: string;
  /** The tier that answered, or "none" when nothing could. */
  tier: AiTierId | "none";
  /** Provider label (e.g. "groq", "knowledge-base", "none"). */
  provider: string;
  /** Model slug the tier ran ("" when nothing ran). */
  model: string;
  /** Estimated provider cost in USD for this one request. */
  estimatedProviderCostUsd: number;
  /** True when the figure is a token-count estimate (paid tier);
      false when it is the tier's true cost ($0 on the free plans). */
  costIsEstimate: boolean;
  /** Visual Bucs the caller charged for this request (0 = free). */
  vbCharged: number;
}

export interface AiCostLedgerSink {
  record(entry: AiCostLedgerEntry): void | Promise<void>;
}

const ledgerRing: AiCostLedgerEntry[] = [];

class DefaultAiCostLedgerSink implements AiCostLedgerSink {
  record(entry: AiCostLedgerEntry): void {
    ledgerRing.push(entry);
    if (ledgerRing.length > LEDGER_RING_CAPACITY) ledgerRing.shift();
    logger.info({ aiCostLedger: entry }, "[ai-router] cost ledger entry");
  }
}

const defaultLedgerSink = new DefaultAiCostLedgerSink();
let activeLedgerSink: AiCostLedgerSink = defaultLedgerSink;

/** Plug in a durable ledger sink (lib/ai-router-db.ts, wired at
    boot). Null restores the default (structured log + in-memory
    ring). */
export function setAiCostLedgerSink(sink: AiCostLedgerSink | null): void {
  activeLedgerSink = sink ?? defaultLedgerSink;
}

/** The sink currently receiving ledger entries (exposed for tests). */
export function getAiCostLedgerSink(): AiCostLedgerSink {
  return activeLedgerSink;
}

/** Recent entries from the default sink's in-memory ring, newest
    last. Empty when a custom sink has replaced the default. */
export function getRecentAiCostLedgerEntries(limit = 100): AiCostLedgerEntry[] {
  return ledgerRing.slice(-Math.max(0, limit));
}

/* (The ledger sink is likewise resolved at call time inside
   createAiRouter — explicit sink wins, else the active sink.) */

/* ─── Tier adapters ───────────────────────────────────────────────── */

export interface AiTierCompletion {
  reply: string;
  inputTokens?: number;
  outputTokens?: number;
}

export interface AiTierAdapter {
  id: AiTierId;
  /** Ledger provider label. */
  provider: string;
  /** Ledger model label. */
  model: string;
  /** Max routed answers per UTC day for this tier; null = the
      router does not meter this tier. */
  dailyBudget: number | null;
  /** Cheap synchronous availability check (e.g. API key present).
      An unavailable tier is skipped without being called. */
  available(): boolean;
  /** Answer the request, throw on provider failure, or return null
      to decline (the local FAQ declines when it has no answer). */
  complete(req: AiRouteRequest): Promise<AiTierCompletion | null>;
}

export interface AiRouteRequest {
  /** Caller's action name for the ledger (e.g. "free-chat"). */
  action: string;
  /** Member id when signed in; null/omitted for guests. */
  userId?: string | null;
  /** Daily-cap identity. Defaults to userId, else "anon". Callers
      with anonymous traffic should pass a per-visitor key (the free
      chat passes the request IP) so guests don't share one bucket. */
  userKey?: string;
  messages: AiChatMessage[];
  /** TRUE only when a charging route designates this request a paid
      creation action — the sole key that unlocks the GPT-6 Sol
      tier. Defaults to false; free chat/operator traffic never
      sets it. (A paidCreation request still walks the free tiers
      first — see paidOnly for the paid-surface entry mode.) */
  paidCreation?: boolean;
  /** Explicit PAID-ENTRY mode for paid surfaces (the operator
      /api/chat route): the request enters at the paid tier and is
      NEVER served by a free tier or the local FAQ. Semantics:
      - implies the paidCreation gate (the Sol tier is the ONLY
        tier consulted; modelTiers and faqTier are skipped even
        when the router was built with them);
      - the per-user daily cap is NOT applied — that cap protects
        the free tiers' quotas, and a paid surface was never
        subject to it (applying it would silently cap paid
        traffic at the free budget);
      - a successful answer does not bump the per-user counter
        (paid turns must not consume a member's free-chat cap);
      - on failure/unavailability the router still writes its
        ledger entry (tier "none") and returns the exhausted
        result CARRYING the tier's error (`error`), so the caller
        can apply its own failure semantics exactly (the operator
        route's charge-then-refund + 429/500 mapping) instead of
        the failure being flattened into a free-tier exhaustion
        reply. */
  paidOnly?: boolean;
  /** Visual Bucs charged for this request (ledger only). */
  vbCharged?: number;
  /** Output token ceiling handed to the model tiers. */
  maxOutputTokens?: number;
  /** House law: admins are exempt from policy caps. When true the
      per-user daily cap is not applied (budgets still apply — they
      protect the shared provider quotas, not the user). */
  bypassDailyCap?: boolean;
}

export type AiRouteResult =
  | {
      kind: "answer";
      reply: string;
      tier: AiTierId;
      provider: string;
      model: string;
      estimatedProviderCostUsd: number;
    }
  | {
      kind: "exhausted";
      exhausted: true;
      /** The exhausted scope: the free tiers as a whole. */
      tier: "free";
      message: string;
      /** Paid-entry mode only: the paid tier's failure (or an
          unavailability error), carried so the paid caller can
          run its own refund/status semantics on the real error.
          Absent on ordinary free-tier exhaustion. */
      error?: unknown;
    };

export interface AiRouter {
  route(req: AiRouteRequest): Promise<AiRouteResult>;
}

export interface AiRouterOptions {
  /** Free model tiers, walked in order (Groq, Gemini, OpenRouter
      in the free-chat wiring). */
  modelTiers: AiTierAdapter[];
  /** The paid tier. Consulted ONLY for paidCreation requests. */
  solTier?: AiTierAdapter | null;
  /** The terminal local tier, consulted after every model tier. */
  faqTier?: AiTierAdapter | null;
  store?: AiRouterBudgetStore;
  ledgerSink?: AiCostLedgerSink;
  userDailyCap?: number;
  now?: () => Date;
}

function utcDayKey(date: Date): string {
  return date.toISOString().slice(0, 10);
}

function estimateSolCostUsd(completion: AiTierCompletion): number {
  const input = completion.inputTokens ?? 0;
  const output = completion.outputTokens ?? 0;
  return (input / 1_000_000) * GPT_SOL_INPUT_USD_PER_1M +
    (output / 1_000_000) * GPT_SOL_OUTPUT_USD_PER_1M;
}

export function createAiRouter(options: AiRouterOptions): AiRouter {
  const now = options.now ?? (() => new Date());
  const userDailyCap = options.userDailyCap ?? AI_ROUTER_DAILY_USER_CAP;
  const storeFor = (): AiRouterBudgetStore => options.store ?? activeBudgetStore;
  const sinkFor = (): AiCostLedgerSink => options.ledgerSink ?? activeLedgerSink;

  async function readCount(dayKey: string, counterKey: string): Promise<number> {
    try {
      const n = await storeFor().getCount(dayKey, counterKey);
      return Number.isFinite(n) && n > 0 ? Math.floor(n) : 0;
    } catch {
      /* fail-open: bookkeeping errors read as zero usage */
      return 0;
    }
  }

  async function bumpCount(dayKey: string, counterKey: string): Promise<void> {
    try {
      await storeFor().increment(dayKey, counterKey);
    } catch {
      /* fail-open: a lost count never breaks a reply */
    }
  }

  async function writeLedger(entry: AiCostLedgerEntry): Promise<void> {
    try {
      await sinkFor().record(entry);
    } catch {
      /* fail-open: ledger bookkeeping never breaks a reply */
    }
  }

  async function tryTier(
    tier: AiTierAdapter,
    req: AiRouteRequest,
    dayKey: string,
    userCounterKey: string,
  ): Promise<AiRouteResult | null> {
    if (!tier.available()) return null;
    if (tier.dailyBudget !== null) {
      const spent = await readCount(dayKey, `tier:${tier.id}`);
      if (spent >= tier.dailyBudget) {
        logger.info(
          { tier: tier.id, spent, budget: tier.dailyBudget },
          "[ai-router] tier daily budget reached — skipping for today",
        );
        return null;
      }
    }
    let completion: AiTierCompletion | null;
    try {
      completion = await tier.complete(req);
    } catch (err) {
      logger.warn({ err, tier: tier.id }, "[ai-router] tier failed — walking to the next tier");
      return null;
    }
    if (!completion || !completion.reply) return null;

    if (tier.dailyBudget !== null) {
      await bumpCount(dayKey, `tier:${tier.id}`);
    }
    await bumpCount(dayKey, userCounterKey);

    const isPaidTier = tier.id === "gpt-6-sol";
    const estimatedProviderCostUsd = isPaidTier ? estimateSolCostUsd(completion) : 0;
    await writeLedger({
      timestamp: now().toISOString(),
      userId: req.userId ?? "anon",
      action: req.action,
      tier: tier.id,
      provider: tier.provider,
      model: tier.model,
      estimatedProviderCostUsd,
      costIsEstimate: isPaidTier,
      vbCharged: req.vbCharged ?? 0,
    });
    return {
      kind: "answer",
      reply: completion.reply,
      tier: tier.id,
      provider: tier.provider,
      model: tier.model,
      estimatedProviderCostUsd,
    };
  }

  /* Paid-entry mode (req.paidOnly): the Sol tier is the only tier
     consulted. Unlike tryTier, a failure is NOT flattened into the
     walk — the exhausted result carries the real error back to the
     caller (see the paidOnly doc on AiRouteRequest). The ledger
     still sees every paid-entry request exactly once: the paid
     tier's entry on success, a tier-"none" entry on failure. The
     per-user counter is never bumped here. */
  async function routePaidOnly(req: AiRouteRequest, dayKey: string): Promise<AiRouteResult> {
    const fail = async (error: unknown): Promise<AiRouteResult> => {
      await writeLedger({
        timestamp: now().toISOString(),
        userId: req.userId ?? "anon",
        action: req.action,
        tier: "none",
        provider: "none",
        model: "",
        estimatedProviderCostUsd: 0,
        costIsEstimate: false,
        vbCharged: req.vbCharged ?? 0,
      });
      return {
        kind: "exhausted",
        exhausted: true,
        tier: "free",
        message: AI_ROUTER_EXHAUSTION_MESSAGE,
        error,
      };
    };

    const tier = options.solTier;
    if (!tier) return fail(new Error("paidOnly request but no paid tier is configured"));
    if (!tier.available()) return fail(new Error(`Paid tier ${tier.id} is unavailable`));
    if (tier.dailyBudget !== null) {
      const spent = await readCount(dayKey, `tier:${tier.id}`);
      if (spent >= tier.dailyBudget) {
        return fail(new Error(`Paid tier ${tier.id} daily budget reached`));
      }
    }
    let completion: AiTierCompletion | null;
    try {
      completion = await tier.complete(req);
    } catch (err) {
      return fail(err);
    }
    if (!completion || !completion.reply) {
      return fail(new Error(`Paid tier ${tier.id} returned no reply`));
    }
    if (tier.dailyBudget !== null) {
      await bumpCount(dayKey, `tier:${tier.id}`);
    }
    const isPaidTier = tier.id === "gpt-6-sol";
    const estimatedProviderCostUsd = isPaidTier ? estimateSolCostUsd(completion) : 0;
    await writeLedger({
      timestamp: now().toISOString(),
      userId: req.userId ?? "anon",
      action: req.action,
      tier: tier.id,
      provider: tier.provider,
      model: tier.model,
      estimatedProviderCostUsd,
      costIsEstimate: isPaidTier,
      vbCharged: req.vbCharged ?? 0,
    });
    return {
      kind: "answer",
      reply: completion.reply,
      tier: tier.id,
      provider: tier.provider,
      model: tier.model,
      estimatedProviderCostUsd,
    };
  }

  return {
    async route(req: AiRouteRequest): Promise<AiRouteResult> {
      const dayKey = utcDayKey(now());

      /* Paid-entry mode short-circuits the whole cascade before
         the daily cap and the free tiers are even considered. */
      if (req.paidOnly) return routePaidOnly(req, dayKey);
      const userKey = req.userKey ?? req.userId ?? "anon";
      const userCounterKey = `user:${userKey}`;

      /* Per-user daily cap — checked before any tier is touched, so
         a capped user costs nothing at all. The exhaustion is
         ledgered like every other routed request. */
      if (!req.bypassDailyCap) {
        const used = await readCount(dayKey, userCounterKey);
        if (used >= userDailyCap) {
          await writeLedger({
            timestamp: now().toISOString(),
            userId: req.userId ?? "anon",
            action: req.action,
            tier: "none",
            provider: "none",
            model: "",
            estimatedProviderCostUsd: 0,
            costIsEstimate: false,
            vbCharged: req.vbCharged ?? 0,
          });
          return {
            kind: "exhausted",
            exhausted: true,
            tier: "free",
            message: AI_ROUTER_EXHAUSTION_MESSAGE,
          };
        }
      }

      for (const tier of options.modelTiers) {
        const answered = await tryTier(tier, req, dayKey, userCounterKey);
        if (answered) return answered;
      }

      /* The paid tier sits behind exactly one gate: the caller's
         explicit paidCreation flag. Nothing about the free tiers'
         state can open it — exhaustion falls through to the local
         FAQ / the honest exhaustion result instead. */
      if (req.paidCreation && options.solTier) {
        const answered = await tryTier(options.solTier, req, dayKey, userCounterKey);
        if (answered) return answered;
      }

      if (options.faqTier) {
        const answered = await tryTier(options.faqTier, req, dayKey, userCounterKey);
        if (answered) return answered;
      }

      await writeLedger({
        timestamp: now().toISOString(),
        userId: req.userId ?? "anon",
        action: req.action,
        tier: "none",
        provider: "none",
        model: "",
        estimatedProviderCostUsd: 0,
        costIsEstimate: false,
        vbCharged: req.vbCharged ?? 0,
      });
      return {
        kind: "exhausted",
        exhausted: true,
        tier: "free",
        message: AI_ROUTER_EXHAUSTION_MESSAGE,
      };
    },
  };
}

/* ─── Fetch plumbing (same discipline as the free chat's caller) ──── */

async function postJsonForRouter(
  url: string,
  headers: Record<string, string>,
  body: unknown,
  fetchImpl: typeof fetch,
): Promise<unknown> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS);
  try {
    const res = await fetchImpl(url, {
      method: "POST",
      headers,
      signal: controller.signal,
      body: JSON.stringify(body),
    });
    if (!res.ok) {
      const text = await res.text().catch(() => "");
      const err = new Error(`AI provider error ${res.status}: ${text.slice(0, 200)}`);
      (err as NodeJS.ErrnoException & { status?: number }).status = res.status;
      throw err;
    }
    return await res.json();
  } finally {
    clearTimeout(timer);
  }
}

function extractOpenAiShapedReply(data: unknown): string {
  const choices = (data as { choices?: { message?: { content?: string } }[] })?.choices;
  const reply = choices?.[0]?.message?.content?.trim();
  if (!reply) {
    throw new Error("Empty reply from AI provider");
  }
  return reply;
}

/* ─── Tier factories ──────────────────────────────────────────────── */

/** Local FAQ tier — wraps the caller's existing knowledge-base
    answerer (the free chat passes its own; nothing is duplicated
    here). The answerer returns null when it has no answer. */
export function createLocalFaqTier(
  answer: (messages: AiChatMessage[]) => string | null | Promise<string | null>,
): AiTierAdapter {
  return {
    id: "local-faq",
    provider: "knowledge-base",
    model: "operator-kb",
    dailyBudget: null,
    available: () => true,
    async complete(req: AiRouteRequest) {
      const reply = await answer(req.messages);
      if (!reply) return null;
      return { reply };
    },
  };
}

/** Groq tier — wraps the caller's existing Groq caller (the free
    chat's raw-fetch implementation stays the single Groq call site)
    plus its key-presence check. Unmetered: Groq's existing site
    behavior sits behind the route limiter, unchanged. */
export function createGroqTier(deps: {
  isConfigured: () => boolean;
  complete: (messages: AiChatMessage[]) => Promise<string>;
}): AiTierAdapter {
  return {
    id: "groq",
    provider: "groq",
    model: GROQ_FREE_CHAT_MODEL,
    dailyBudget: null,
    available: () => deps.isConfigured(),
    async complete(req: AiRouteRequest) {
      const reply = await deps.complete(req.messages);
      return { reply };
    },
  };
}

/** Gemini Flash Lite tier — Gemini API generateContent over the
    free tier. Reads GEMINI_API_KEY at call time; no key = the tier
    reports unavailable and the walk moves on. Sends no sampling
    settings — provider defaults only. */
export function createGeminiFlashLiteTier(deps?: {
  fetchImpl?: typeof fetch;
  apiKey?: () => string | undefined;
}): AiTierAdapter {
  const fetchImpl = deps?.fetchImpl ?? fetch;
  const readKey = deps?.apiKey ?? (() => process.env["GEMINI_API_KEY"]);
  return {
    id: "gemini-flash-lite",
    provider: "gemini",
    model: GEMINI_FLASH_LITE_MODEL,
    dailyBudget: GEMINI_FLASH_LITE_DAILY_BUDGET,
    available: () => Boolean(readKey()),
    async complete(req: AiRouteRequest) {
      const apiKey = readKey();
      if (!apiKey) throw new Error("GEMINI_API_KEY not set");
      const systemText = req.messages
        .filter((m) => m.role === "system")
        .map((m) => m.content)
        .join("\n\n");
      const contents = req.messages
        .filter((m) => m.role !== "system")
        .map((m) => ({
          role: m.role === "assistant" ? "model" : "user",
          parts: [{ text: m.content }],
        }));
      if (contents.length === 0) {
        throw new Error("No conversational turns for Gemini");
      }
      const body: Record<string, unknown> = {
        contents,
        generationConfig: { maxOutputTokens: req.maxOutputTokens ?? 500 },
      };
      if (systemText) {
        body["systemInstruction"] = { parts: [{ text: systemText }] };
      }
      const data = (await postJsonForRouter(
        `https://generativelanguage.googleapis.com/v1beta/models/${GEMINI_FLASH_LITE_MODEL}:generateContent`,
        { "Content-Type": "application/json", "x-goog-api-key": apiKey },
        body,
        fetchImpl,
      )) as {
        candidates?: { content?: { parts?: { text?: string }[] } }[];
        usageMetadata?: { promptTokenCount?: number; candidatesTokenCount?: number };
      };
      const parts = data.candidates?.[0]?.content?.parts ?? [];
      const reply = parts.map((p) => p.text ?? "").join("").trim();
      if (!reply) {
        throw new Error("Empty reply from AI provider");
      }
      return {
        reply,
        inputTokens: data.usageMetadata?.promptTokenCount,
        outputTokens: data.usageMetadata?.candidatesTokenCount,
      };
    },
  };
}

/** OpenRouter free tier — the relief valve. Only the free-router
    slug is ever sent (never a paid model), per the connector's
    standing rule. Reads OPENROUTER_API_KEY at call time; no key =
    unavailable. Budget is the 45/day soft stop under the 50/day
    free quota. */
export function createOpenRouterFreeTier(deps?: {
  fetchImpl?: typeof fetch;
  apiKey?: () => string | undefined;
}): AiTierAdapter {
  const fetchImpl = deps?.fetchImpl ?? fetch;
  const readKey = deps?.apiKey ?? (() => process.env["OPENROUTER_API_KEY"]);
  return {
    id: "openrouter-free",
    provider: "openrouter",
    model: OPENROUTER_FREE_MODEL,
    dailyBudget: OPENROUTER_FREE_DAILY_BUDGET,
    available: () => Boolean(readKey()),
    async complete(req: AiRouteRequest) {
      const apiKey = readKey();
      if (!apiKey) throw new Error("OPENROUTER_API_KEY not set");
      const data = await postJsonForRouter(
        "https://openrouter.ai/api/v1/chat/completions",
        { "Content-Type": "application/json", Authorization: `Bearer ${apiKey}` },
        {
          model: OPENROUTER_FREE_MODEL,
          messages: req.messages.map((m) => ({ role: m.role, content: m.content })),
          max_tokens: req.maxOutputTokens ?? 500,
        },
        fetchImpl,
      );
      return { reply: extractOpenAiShapedReply(data) };
    },
  };
}

/** GPT-6 Sol tier — the ONLY paid tier, reached solely behind the
    paidCreation flag. Substantive-route discipline (C-48): the
    model keeps its default reasoning — no low-effort pin here.
    The completion is injectable so tests never call the provider. */
export function createGptSolTier(deps?: {
  complete?: (req: AiRouteRequest) => Promise<AiTierCompletion>;
  /** Override the key-presence availability check. The operator
      route passes () => true: its caller (getOpenAI) is itself the
      lazy gate that throws a clear error when the key is missing,
      and that error must reach the route's refund/status handling
      rather than being pre-empted by an availability skip. */
  available?: () => boolean;
}): AiTierAdapter {
  return {
    id: "gpt-6-sol",
    provider: "openai",
    model: getTextModel(),
    dailyBudget: null,
    available: deps?.available ?? (() => Boolean(process.env["OPENAI_API_KEY"])),
    async complete(req: AiRouteRequest) {
      if (deps?.complete) return deps.complete(req);
      const completion = await getOpenAI().chat.completions.create({
        model: getTextModel(),
        messages: req.messages.map((m) => ({
          role: m.role as "system" | "user" | "assistant",
          content: m.content,
        })),
        max_completion_tokens: req.maxOutputTokens ?? 500,
      });
      const reply = completion.choices[0]?.message?.content?.trim();
      if (!reply) {
        throw new Error("Empty reply from AI provider");
      }
      return {
        reply,
        inputTokens: completion.usage?.prompt_tokens,
        outputTokens: completion.usage?.completion_tokens,
      };
    },
  };
}

/** Test seam: restore the in-memory defaults for budgets + ledger. */
export function resetAiRouterForTests(): void {
  inMemoryBudgetStore.clear();
  activeBudgetStore = inMemoryBudgetStore;
  activeLedgerSink = defaultLedgerSink;
  ledgerRing.length = 0;
}
