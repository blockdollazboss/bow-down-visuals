import { Router } from "express";
import { z } from "zod";
import { publicApiLimiter } from "../lib/rate-limit";
import { logger } from "../lib/logger";
import { buildChatSystemPrompt } from "../lib/ai-chat-assistant";
import {
  createAiRouter,
  createGeminiFlashLiteTier,
  createGptSolTier,
  createGroqTier,
  createLocalFaqTier,
  createOpenRouterFreeTier,
} from "../lib/ai-router";
import { isAdminEmail } from "../lib/admin";
import { resolveOptionalSession } from "../lib/optional-auth";
import { buildReplyDoors, processOperatorIntentTurn, processOperatorPreTurn, processOperatorReply } from "../lib/operator-chat";
import { arrivalChannelFromInput } from "../lib/operator-channel";
import {
  OPERATOR_KB,
  findFeatures,
  findInventedPrice,
  PRICE_FALLBACK_REPLY,
  type OperatorFeature,
} from "../lib/operator-knowledge";

const router = Router();

/* Contract with the website chat widget:
   POST /api/free-chat { message, history? } → 200 { reply }
   - message: string, 1–2000 chars
   - history: optional array of { role: "user" | "assistant", content: string }, max 6 turns
   - always FREE: no auth, no credit charge (pricing for chat is an owner
     decision; this route stays free until he rules otherwise)

   Brain (Cloud Operator): the system prompt is the SAME operator prompt
   /api/chat uses — persona + rules + grounding built per message from the
   generated feature knowledge base (lib/operator-knowledge.ts). There is
   no hand-typed fact sheet in this file anymore: the old hardcoded prompt
   quoted pre-x100 pack prices and stale claims, and the keyword-FAQ that
   backed it up carried the same era's facts. Both are deleted.

   Answer path (via the AI router, lib/ai-router.ts):
   1. Free-tier model providers, cheapest first — Groq, then Gemini
      Flash Lite, then OpenRouter free — each only if its API key env
      var is set. The reply passes through the shared no-invention
      price guard before it ships.
   2. Local fallback — a reply composed from the knowledge base itself
      (lib/operator-knowledge data, read at runtime), so it cannot drift
      from the operator's facts. No external calls.
   The paid model tier is never reachable from this route (no
   paidCreation flag is ever set here), and a member who reaches the
   daily free cap gets the router's plain exhaustion message instead
   of a silent paid upgrade. */

const historyItemSchema = z.object({
  role: z.enum(["user", "assistant"]),
  content: z.string().min(1).max(2000),
});

const chatSchema = z.object({
  message: z.string().min(1, "Message is required.").max(2000, "Message is too long (max 2000 characters)."),
  history: z.array(historyItemSchema).max(6, "Too many history turns (max 6).").optional().default([]),
  /* Channel fidelity — identical to /api/chat: the client may label
     its OWN arrival inputChannel: "voice" when the text came from
     the mic (this surface's drawer is the one with the mic seam).
     NOT an enum: any other value — including a forged
     "admin_command"/"automatic" — falls back to "chat_text" via
     arrivalChannelFromInput and never reaches an audit row. */
  inputChannel: z.unknown().optional(),
});

const GROQ_URL = "https://api.groq.com/openai/v1/chat/completions";
const REQUEST_TIMEOUT_MS = 45_000;

interface ChatMessage {
  role: string;
  content: string;
}

function extractReply(data: unknown): string {
  const choices = (data as { choices?: { message?: { content?: string } }[] })?.choices;
  const reply = choices?.[0]?.message?.content?.trim();
  if (!reply) {
    throw new Error("Empty reply from AI provider");
  }
  return reply;
}

async function postJson(url: string, headers: Record<string, string>, body: unknown): Promise<unknown> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS);

  try {
    const res = await fetch(url, {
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

async function callGroq(messages: ChatMessage[]): Promise<string> {
  const apiKey = process.env["GROQ_API_KEY"];
  if (!apiKey) {
    throw new Error("GROQ_API_KEY not set");
  }
  const data = await postJson(
    GROQ_URL,
    { "Content-Type": "application/json", Authorization: `Bearer ${apiKey}` },
    {
      model: "openai/gpt-oss-120b",
      messages,
      max_tokens: 500,
      temperature: 0.7,
    }
  );
  return extractReply(data);
}

/* ─── Local fallback, composed from the operator knowledge base ──────────
   Every fact below — names, paths, descriptions, prices, pack sizes — is
   read from the generated KB at runtime. Nothing is hand-typed, so this
   fallback stays exactly as current as the operator's own knowledge. */

function describeFeature(f: OperatorFeature): string {
  const sentences: string[] = [`${f.name} — ${f.path}`];
  if (f.description) sentences.push(f.description);
  if (f.prices.length > 0) {
    /* Same eviction guard as the operator's fact renderer
       (lib/operator-knowledge.ts): the six-price window must never
       evict a length-tiered price — registering new rails ahead of
       the song facts pushed Generate Song out of this window and the
       fallback stopped naming the song price at all (stack50
       money-rails). Tiered facts beyond the window are appended in
       their recorded order; the window still bounds the flat facts. */
    const capped = f.prices.slice(0, 6);
    const tieredBeyondCap = f.prices.slice(6).filter((p) => p.tiers?.length);
    const prices = [...capped, ...tieredBeyondCap]
      .map((p) => (p.vb === 0 ? `${p.feature}: free` : `${p.feature}: ${p.vb.toLocaleString("en-US")} Visual Bucs`));
    sentences.push(`Prices: ${prices.join("; ")}.`);
  }
  if (f.offer) {
    sentences.push(
      `Price: $${f.offer.priceDollars.toLocaleString("en-US")} for ${f.offer.durationDays} days — a paid advertising placement in dollars (not Visual Bucs), booked by inquiry at ${f.offer.doorLabel} (${f.path}).`,
    );
  }
  if (f.guide) {
    sentences.push(`Open the page and tap "Walk me through it" for a step-by-step guide.`);
  }
  if (f.nextSteps.length > 0) {
    sentences.push(`Next step after that: ${f.nextSteps[0].label} (${f.nextSteps[0].path}).`);
  }
  return sentences.join(" ");
}

function packFacts(): string {
  return `Visual Buc packs come in ${OPERATOR_KB.packs.map((p) => p.label).join(", ")} — dollar prices are set at checkout on the Pricing page (/pricing).`;
}

function getKnowledgeReply(userMessage: string): string {
  const matches = findFeatures(userMessage);
  const asksAboutPacks = /\b(packs?|pricing|credits?|visual bucs?|bucs?)\b/i.test(userMessage);

  if (matches.length > 0) {
    const parts = matches.slice(0, 2).map(describeFeature);
    if (asksAboutPacks) parts.push(packFacts());
    return parts.join("\n");
  }
  if (asksAboutPacks) {
    return `${packFacts()} Every tool's exact price in Visual Bucs is on its page before you spend anything — ask me about a specific tool and I'll give you its price.`;
  }
  return "I don't have that one — I'm Thy Cheat Code, and I can help with anything that IS on Bow Down Visuals: making songs and videos, branding, promoting your work, and getting paid. Ask me about a tool, what it costs, or how to get started. For account problems, the Contact page (/contact) is the fastest door. 🦈";
}

/* Provider selection runs through the AI router (lib/ai-router.ts):
   Groq first — the same call this route has always made, through
   callGroq above — then the Gemini Flash Lite and OpenRouter free
   tiers when their keys are configured, and the knowledge-base reply
   as the terminal local tier, exactly where it has always sat. The
   GPT-6 Sol tier is assembled but never unlocked here: this route
   never sets paidCreation, so free chat cannot drift onto a paid
   call, and when a user's daily free cap is reached the router's
   plain exhaustion message becomes the reply. */
const chatRouter = createAiRouter({
  modelTiers: [
    createGroqTier({
      isConfigured: () => Boolean(process.env["GROQ_API_KEY"]),
      complete: (messages) => callGroq(messages),
    }),
    createGeminiFlashLiteTier(),
    createOpenRouterFreeTier(),
  ],
  solTier: createGptSolTier(),
  faqTier: createLocalFaqTier((messages) => {
    const lastUserMsg = [...messages].reverse().find((m) => m.role === "user")?.content ?? "";
    return getKnowledgeReply(lastUserMsg);
  }),
});

/** Route the conversation through the AI router. Returns the RAW
    reply: the handler runs the Phase 2 action protocol over it first
    (a marker turn ships the executor's code-composed outcome, not
    model text), and only then applies the shared no-invention price
    guard to model-authored text — the same treatment /api/chat gets
    (Cloud Operator Phase 1). */
async function getChatReply(
  messages: ChatMessage[],
  identity: { userId?: string | null; userKey: string; bypassDailyCap?: boolean },
): Promise<{ reply: string; provider: string }> {
  const routed = await chatRouter.route({
    action: "free-chat",
    userId: identity.userId ?? null,
    userKey: identity.userKey,
    messages,
    vbCharged: 0,
    bypassDailyCap: identity.bypassDailyCap,
  });
  if (routed.kind === "exhausted") {
    logger.warn(
      { userKey: identity.userKey },
      "[chat] free AI exhausted for this user — honest exhaustion reply, no paid upgrade",
    );
    return { reply: routed.message, provider: "exhausted" };
  }
  return { reply: routed.reply, provider: routed.provider };
}

router.post("/free-chat", publicApiLimiter, async (req, res) => {
  const parsed = chatSchema.safeParse(req.body ?? {});
  if (!parsed.success) {
    res.status(400).json({
      error: "Invalid chat request.",
      details: parsed.error.issues.map((i) => ({ field: i.path.join("."), message: i.message })),
    });
    return;
  }

  const { message, history } = parsed.data;
  /* The arrival channel for every operator turn in this request,
     validated server-side (see the schema note): "voice" only for a
     mic-labelled message, else "chat_text". Tier-4 admin_command is
     derived later, in the shared operator layer, from the tool's
     tier — never from here. */
  const channel = arrivalChannelFromInput(parsed.data.inputChannel);

  /* Tier 1 doors (Phase 2 Lane C): computed once from the member's own
     message by the shared chat implementation — the same doors /api/chat
     attaches, never a per-route variation. */
  const doors = buildReplyDoors(message.trim());
  const doorPayload = doors.length ? { doors } : {};

  /* Still free, still no gate — but a signed-in member's session
     resolves when one rides along, so the operator's hands (Phase 2)
     can act as them. Guests stay guests; nothing here can 401. */
  await resolveOptionalSession(req);

  try {
    /* A live pending confirmation gets first claim (yes runs it, no
       drops it) — same shared protocol as /api/chat. */
    const preTurn = await processOperatorPreTurn({
      userId: req.userId,
      userEmail: req.userEmail,
      channel,
      message: message.trim(),
    }).catch((err) => {
      logger.error({ err }, "[chat] operator pre-turn failed — falling through to the model");
      return null;
    });
    if (preTurn) {
      res.json({ reply: preTurn.replyText, action: preTurn.action, ...doorPayload });
      return;
    }

    /* Deterministic intent (payfix operator-hands): a clear charged
       request or the capability question is handled in code BEFORE the
       model — this is what keeps the operator's hands alive on the
       knowledge-base fallback path, which cannot emit a marker. */
    const intentTurn = await processOperatorIntentTurn({
      userId: req.userId,
      userEmail: req.userEmail,
      channel,
      message: message.trim(),
    }).catch((err) => {
      logger.error({ err }, "[chat] operator intent turn failed — falling through to the model");
      return null;
    });
    if (intentTurn) {
      res.json({ reply: intentTurn.replyText, action: intentTurn.action, ...doorPayload });
      return;
    }

    const messages: { role: string; content: string }[] = [
      { role: "system", content: buildChatSystemPrompt(message) },
      ...history.map((h) => ({ role: h.role, content: h.content })),
      { role: "user", content: message.trim() },
    ];

    const { reply: rawReply, provider } = await getChatReply(messages, {
      userId: req.userId ?? null,
      userKey: req.userId ?? `ip:${req.ip ?? "unknown"}`,
      bypassDailyCap: isAdminEmail(req.userEmail),
    });

    /* An action marker hands the turn to the executor — its outcome
       text is code-composed from rail results, so the price guard
       below guards model text only, exactly as on /api/chat. */
    const actionTurn = await processOperatorReply({
      userId: req.userId,
      userEmail: req.userEmail,
      channel,
      modelReply: rawReply,
    }).catch((err) => {
      logger.error({ err }, "[chat] operator action turn failed — answering without hands");
      return null;
    });
    if (actionTurn) {
      logger.info({ provider }, "[chat] reply generated");
      res.json({ reply: actionTurn.replyText, action: actionTurn.action, ...doorPayload });
      return;
    }

    let reply = rawReply;
    const invented = findInventedPrice(reply);
    if (invented !== null) {
      logger.warn(
        { invented, provider },
        "[chat] free-chat reply quoted a price outside the knowledge base — replaced",
      );
      reply = PRICE_FALLBACK_REPLY;
    }

    logger.info({ provider }, "[chat] reply generated");
    res.json({ reply, ...doorPayload });
  } catch (err: unknown) {
    logger.error({ err }, "[chat] failed to get chatbot reply");
    if (err instanceof Error && err.name === "AbortError") {
      res.status(504).json({ error: "The assistant took too long to respond. Please try again." });
      return;
    }
    res.status(502).json({ error: "The assistant is temporarily unavailable. Please try again later." });
  }
});

export default router;
