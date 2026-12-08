import { fetchPublicUrl } from "../lib/safe-fetch";
import { Router, json } from "express";
import { requireAuth } from "../middlewares/require-auth";
import { publicApiLimiter } from "../lib/rate-limit";
import { db, booksTable, bookChaptersTable, bookPrintOrdersTable } from "@workspace/db";
import { eq, asc, desc, and } from "drizzle-orm";
import { z } from "zod";
import { getOpenAI, getTextModel } from "../lib/ai-clients";
import { chargeCredits, refundCredits, buildChargeIdempotencyKey, voidChargeIdempotencyKey } from "../lib/credits.js";
import {
  findStoredGenerationResult,
  storeGenerationResult,
} from "../lib/generation-stored-results";
import { generateEpub, generatePdf, generateCoverPdf, bookFilename, type BookExportData } from "../lib/book-export";
import { logger } from "../lib/logger";
import { r2Upload, r2PublicUrl } from "../lib/r2-client";
import { secretsEqual } from "../lib/secret-compare";
import {
  isLuluConfigured,
  getCoverDimensions,
  getPrintQuote,
  getShippingOptions,
  validateInterior,
  validateCover,
  createPrintOrder,
  getOrderStatus,
  getPrintJob,
  LULU_SKU_6X9_BW_PAPERBACK,
  LULU_SKU_6X9_COLOR_PAPERBACK,
  type ShippingAddressInput,
} from "../lib/lulu-print";

const IMAGE_MODEL = process.env["OPENAI_IMAGE_MODEL"] || "gpt-image-2.5-sunburst";

/* $1 USD = 200 Visual Bucs. Markup on Lulu cost — configurable. */
const USD_CENTS_TO_VB = 2;
const LULU_MARKUP = Number(process.env["LULU_MARKUP_MULTIPLIER"] ?? "1.5");

const router = Router();

/* Chapter bodies can be long — allow a roomy (but bounded) body. */
router.use(json({ limit: "2mb" }));

/* ── Schemas ── */

const CreateBookSchema = z.object({
  title: z.string().trim().min(1).max(200),
  subtitle: z.string().trim().max(200).optional().default(""),
  author_name: z.string().trim().max(200).optional().default(""),
  genre: z.string().trim().max(100).optional().default(""),
  description: z.string().trim().max(2000).optional().default(""),
  metadata: z.record(z.string(), z.unknown()).optional().default({}),
});

const UpdateBookSchema = CreateBookSchema.partial();

const CreateChapterSchema = z.object({
  title: z.string().trim().min(1).max(200),
  position: z.number().int().min(0).optional(),
});

const UpdateChapterSchema = z.object({
  title: z.string().trim().min(1).max(200).optional(),
  content: z.string().max(500_000).optional(),
  position: z.number().int().min(0).optional(),
  ai_notes: z.string().max(50_000).nullable().optional(),
});

const AiAssistSchema = z.object({
  bookId: z.string().uuid(),
  chapterId: z.string().uuid().optional(),
  action: z.enum(["continue", "rewrite", "expand", "outline", "title-ideas", "blurb"]),
  /* The text to work on (chapter content, or book description for outline/blurb). */
  text: z.string().max(100_000).optional().default(""),
  /* Extra instruction from the user, e.g. "make it funnier". */
  instruction: z.string().max(2000).optional().default(""),
  /* Client-supplied idempotency key — safe retries don't double-charge. */
  idempotencyKey: z.string().max(100).optional(),
});

/* ── Helpers ── */

function countWords(text: string): number {
  const words = text.trim().split(/\s+/).filter(Boolean);
  return text.trim() ? words.length : 0;
}

async function getOwnedBook(bookId: string, userId: string) {
  const rows = await db
    .select()
    .from(booksTable)
    .where(and(eq(booksTable.id, bookId), eq(booksTable.user_id, userId)))
    .limit(1);
  return rows[0] ?? null;
}

/* Express types req.params values as string | string[] — coerce. */
function param(req: { params: Record<string, string | string[]> }, name: string): string {
  const v = req.params[name];
  return Array.isArray(v) ? v[0] : v;
}

/* ── Book CRUD ── */

/* List the user's books. */
router.get("/books", requireAuth, async (req, res) => {
  try {
    const rows = await db
      .select()
      .from(booksTable)
      .where(eq(booksTable.user_id, req.userId!))
      .orderBy(desc(booksTable.updated_at));
    res.json({
      books: rows.map((b) => ({
        id: b.id,
        title: b.title,
        subtitle: b.subtitle,
        authorName: b.author_name,
        genre: b.genre,
        description: b.description,
        metadata: b.metadata ?? {},
        coverUrl: b.cover_url,
        createdAt: b.created_at,
        updatedAt: b.updated_at,
      })),
    });
  } catch (err) {
    logger.error({ err }, "[books] list books failed");
    res.status(500).json({ error: "Failed to list books" });
  }
});

/* Create a book project. */
router.post("/books", requireAuth, publicApiLimiter, async (req, res) => {
  const parsed = CreateBookSchema.safeParse(req.body ?? {});
  if (!parsed.success) {
    res.status(400).json({ error: "Invalid book data" });
    return;
  }
  try {
    const [row] = await db
      .insert(booksTable)
      .values({
        user_id: req.userId!,
        title: parsed.data.title,
        subtitle: parsed.data.subtitle || null,
        author_name: parsed.data.author_name || null,
        genre: parsed.data.genre || null,
        description: parsed.data.description || null,
        metadata: parsed.data.metadata,
      })
      .returning();
    res.json({
      book: {
        id: row.id,
        title: row.title,
        subtitle: row.subtitle,
        authorName: row.author_name,
        genre: row.genre,
        description: row.description,
        metadata: row.metadata ?? {},
        coverUrl: row.cover_url,
        createdAt: row.created_at,
        updatedAt: row.updated_at,
      },
    });
  } catch (err) {
    logger.error({ err }, "[books] create book failed");
    res.status(500).json({ error: "Failed to create book" });
  }
});

/* Get a book with its chapters. */
router.get("/books/:id", requireAuth, async (req, res) => {
  try {
    const book = await getOwnedBook(param(req, "id"), req.userId!);
    if (!book) {
      res.status(404).json({ error: "Book not found" });
      return;
    }
    const chapters = await db
      .select()
      .from(bookChaptersTable)
      .where(eq(bookChaptersTable.book_id, book.id))
      .orderBy(asc(bookChaptersTable.position));
    res.json({
      book: {
        id: book.id,
        title: book.title,
        subtitle: book.subtitle,
        authorName: book.author_name,
        genre: book.genre,
        description: book.description,
        metadata: book.metadata ?? {},
        coverUrl: book.cover_url,
        createdAt: book.created_at,
        updatedAt: book.updated_at,
      },
      chapters: chapters.map((c) => ({
        id: c.id,
        title: c.title,
        content: c.content,
        position: c.position,
        aiNotes: c.ai_notes,
        wordCount: c.word_count,
        updatedAt: c.updated_at,
      })),
    });
  } catch (err) {
    logger.error({ err }, "[books] load book failed");
    res.status(500).json({ error: "Failed to load book" });
  }
});

/* Update a book. */
router.put("/books/:id", requireAuth, publicApiLimiter, async (req, res) => {
  const parsed = UpdateBookSchema.safeParse(req.body ?? {});
  if (!parsed.success) {
    res.status(400).json({ error: "Invalid book data" });
    return;
  }
  try {
    const book = await getOwnedBook(param(req, "id"), req.userId!);
    if (!book) {
      res.status(404).json({ error: "Book not found" });
      return;
    }
    const patch: Record<string, unknown> = { updated_at: new Date() };
    if (parsed.data.title !== undefined) patch.title = parsed.data.title;
    if (parsed.data.subtitle !== undefined) patch.subtitle = parsed.data.subtitle || null;
    if (parsed.data.author_name !== undefined) patch.author_name = parsed.data.author_name || null;
    if (parsed.data.genre !== undefined) patch.genre = parsed.data.genre || null;
    if (parsed.data.description !== undefined) patch.description = parsed.data.description || null;
    if (parsed.data.metadata !== undefined) patch.metadata = parsed.data.metadata;
    await db.update(booksTable).set(patch).where(eq(booksTable.id, book.id));
    res.json({ ok: true });
  } catch (err) {
    logger.error({ err }, "[books] update book failed");
    res.status(500).json({ error: "Failed to update book" });
  }
});

/* Delete a book (chapters cascade). */
router.delete("/books/:id", requireAuth, publicApiLimiter, async (req, res) => {
  try {
    const book = await getOwnedBook(param(req, "id"), req.userId!);
    if (!book) {
      res.status(404).json({ error: "Book not found" });
      return;
    }
    await db.delete(booksTable).where(eq(booksTable.id, book.id));
    res.json({ ok: true });
  } catch (err) {
    logger.error({ err }, "[books] delete book failed");
    res.status(500).json({ error: "Failed to delete book" });
  }
});

/* ── Chapter CRUD ── */

/* Add a chapter. */
router.post("/books/:id/chapters", requireAuth, publicApiLimiter, async (req, res) => {
  const parsed = CreateChapterSchema.safeParse(req.body ?? {});
  if (!parsed.success) {
    res.status(400).json({ error: "Invalid chapter data" });
    return;
  }
  try {
    const book = await getOwnedBook(param(req, "id"), req.userId!);
    if (!book) {
      res.status(404).json({ error: "Book not found" });
      return;
    }
    const existing = await db
      .select({ position: bookChaptersTable.position })
      .from(bookChaptersTable)
      .where(eq(bookChaptersTable.book_id, book.id))
      .orderBy(desc(bookChaptersTable.position))
      .limit(1);
    const position = parsed.data.position ?? (existing[0] ? existing[0].position + 1 : 0);
    const [chapter] = await db
      .insert(bookChaptersTable)
      .values({
        book_id: book.id,
        user_id: req.userId!,
        title: parsed.data.title,
        content: "",
        position,
        word_count: 0,
      })
      .returning();
    await db.update(booksTable).set({ updated_at: new Date() }).where(eq(booksTable.id, book.id));
    res.json({ chapter });
  } catch (err) {
    logger.error({ err }, "[books] add chapter failed");
    res.status(500).json({ error: "Failed to add chapter" });
  }
});

/* Update a chapter. */
router.put("/books/:id/chapters/:chapterId", requireAuth, publicApiLimiter, async (req, res) => {
  const parsed = UpdateChapterSchema.safeParse(req.body ?? {});
  if (!parsed.success) {
    res.status(400).json({ error: "Invalid chapter data" });
    return;
  }
  try {
    const book = await getOwnedBook(param(req, "id"), req.userId!);
    if (!book) {
      res.status(404).json({ error: "Book not found" });
      return;
    }
    const rows = await db
      .select()
      .from(bookChaptersTable)
      .where(
        and(
          eq(bookChaptersTable.id, param(req, "chapterId")),
          eq(bookChaptersTable.book_id, book.id)
        )
      )
      .limit(1);
    if (!rows[0]) {
      res.status(404).json({ error: "Chapter not found" });
      return;
    }
    const patch: Record<string, unknown> = { updated_at: new Date() };
    if (parsed.data.title !== undefined) patch.title = parsed.data.title;
    if (parsed.data.position !== undefined) patch.position = parsed.data.position;
    if (parsed.data.ai_notes !== undefined) patch.ai_notes = parsed.data.ai_notes;
    if (parsed.data.content !== undefined) {
      patch.content = parsed.data.content;
      patch.word_count = countWords(parsed.data.content);
    }
    await db.update(bookChaptersTable).set(patch).where(eq(bookChaptersTable.id, rows[0].id));
    await db.update(booksTable).set({ updated_at: new Date() }).where(eq(booksTable.id, book.id));
    res.json({ ok: true, wordCount: patch.word_count ?? rows[0].word_count });
  } catch (err) {
    logger.error({ err }, "[books] update chapter failed");
    res.status(500).json({ error: "Failed to update chapter" });
  }
});

/* Delete a chapter. */
router.delete("/books/:id/chapters/:chapterId", requireAuth, publicApiLimiter, async (req, res) => {
  try {
    const book = await getOwnedBook(param(req, "id"), req.userId!);
    if (!book) {
      res.status(404).json({ error: "Book not found" });
      return;
    }
    await db
      .delete(bookChaptersTable)
      .where(
        and(
          eq(bookChaptersTable.id, param(req, "chapterId")),
          eq(bookChaptersTable.book_id, book.id)
        )
      );
    await db.update(booksTable).set({ updated_at: new Date() }).where(eq(booksTable.id, book.id));
    res.json({ ok: true });
  } catch (err) {
    logger.error({ err }, "[books] delete chapter failed");
    res.status(500).json({ error: "Failed to delete chapter" });
  }
});

/* ── AI writing assistance ──
   1 credit (100 Visual Bucs) per assist. Each action maps to a prompt. */

const ASSIST_SYSTEM = `You are Thy Books' ghostwriter — a bestselling book coach built into Bow Down Visuals.
Write in the author's voice, match the genre and tone, and never break character.
Return ONLY the requested writing. No preamble, no meta-commentary, no quotes around it.`;

function buildAssistPrompt(
  action: z.infer<typeof AiAssistSchema>["action"],
  text: string,
  instruction: string,
  book: { title: string; genre: string | null; description: string | null }
): string {
  const ctx = `Book: "${book.title}"${book.genre ? ` (${book.genre})` : ""}${
    book.description ? `\nPremise: ${book.description}` : ""
  }${instruction ? `\nAuthor instruction: ${instruction}` : ""}`;
  switch (action) {
    case "continue":
      return `${ctx}\n\nContinue writing from where this leaves off. Write 300-500 words that flow naturally from the last paragraph:\n\n${text.slice(-4000)}`;
    case "rewrite":
      return `${ctx}\n\nRewrite the following passage — same meaning and events, but stronger prose, better rhythm, more vivid:\n\n${text.slice(0, 8000)}`;
    case "expand":
      return `${ctx}\n\nExpand the following into a fuller scene — add sensory detail, interiority, and tension. 400-600 words:\n\n${text.slice(0, 6000)}`;
    case "outline":
      return `${ctx}\n\nWrite a chapter-by-chapter outline for this book. For each chapter give a title and 2-3 sentences on what happens. Aim for 10-15 chapters. Format as a numbered list.`;
    case "title-ideas":
      return `${ctx}\n\nSuggest 10 compelling book titles for this book. One per line, numbered. Make them marketable for the genre.`;
    case "blurb":
      return `${ctx}\n\nWrite a compelling back-cover blurb (150-200 words) that sells this book without spoiling the ending.`;
  }
}

router.post("/books/ai/assist", requireAuth, publicApiLimiter, async (req, res) => {
  const parsed = AiAssistSchema.safeParse(req.body ?? {});
  if (!parsed.success) {
    res.status(400).json({ error: "Invalid request" });
    return;
  }
  const { bookId, action, text, instruction } = parsed.data;
  /* Set once the charge lands; the provider call after it can fail and
     that failure must give the money back (D5 sweep G6). */
  let assistCharged = false;
  let assistIdempotencyKey: string | null = null;
  try {
    const book = await getOwnedBook(bookId, req.userId!);
    if (!book) {
      res.status(404).json({ error: "Book not found" });
      return;
    }
    /* Charge 1 credit (100 Visual Bucs) per AI assist — strict ledger + idempotency.
       The idempotency key is derived server-side when the client sends
       none (U1), so a retry of the same assist can't double-charge. */
    const idempotencyKey = buildChargeIdempotencyKey(
      "books_ai_assist",
      req.userId!,
      parsed.data.idempotencyKey ?? null,
      { bookId, action, text, instruction },
    );
    assistIdempotencyKey = idempotencyKey;
    try {
      await chargeCredits(
        req.userId!,
        100,
        { action: "books_ai_assist", projectId: bookId },
        { idempotencyKey, personalOnly: true },
      );
      assistCharged = true;
    } catch (err) {
      const message = err instanceof Error ? err.message : "Insufficient credits";
      res.status(402).json({ error: message });
      return;
    }
    const prompt = buildAssistPrompt(action, text, instruction, {
      title: book.title,
      genre: book.genre,
      description: book.description,
    });
    const completion = await getOpenAI().chat.completions.create({
      model: getTextModel(),
      messages: [
        { role: "system", content: ASSIST_SYSTEM },
        { role: "user", content: prompt },
      ],
      max_tokens: 2500,
    });
    const result = completion.choices[0]?.message?.content?.trim() ?? "";
    res.json({ ok: true, action, result });
  } catch (err) {
    if (assistCharged) {
      try {
        await refundCredits(req.userId!, 100, {
          action: "books_ai_assist — Refund (generation failed)",
          projectId: bookId,
        });
        /* Void the charge's key so a retry charges again instead of
           being suppressed as a replay and running free. */
        if (assistIdempotencyKey) await voidChargeIdempotencyKey(assistIdempotencyKey);
      } catch (refundErr) {
        console.error("[books] CRITICAL: AI assist refund failed — manual reconciliation required", refundErr);
      }
    }
    logger.error({ err }, "[books] AI assist failed");
    res.status(500).json({ error: "AI assist failed" });
  }
});

/* ── Export helpers ── */

async function getBookExportData(bookId: string, userId: string): Promise<BookExportData | null> {
  const book = await getOwnedBook(bookId, userId);
  if (!book) return null;
  const chapters = await db
    .select()
    .from(bookChaptersTable)
    .where(and(eq(bookChaptersTable.book_id, bookId), eq(bookChaptersTable.user_id, userId)))
    .orderBy(asc(bookChaptersTable.position));
  return {
    title: book.title,
    subtitle: book.subtitle,
    author_name: book.author_name,
    genre: book.genre,
    description: book.description,
    cover_url: book.cover_url,
    chapters: chapters.map((c) => ({ title: c.title, content: c.content, position: c.position })),
  };
}

/* ── EPUB export ── */

router.get("/books/:id/export/epub", requireAuth, async (req, res) => {
  try {
    const bookId = param(req, "id");
    const data = await getBookExportData(bookId, req.userId!);
    if (!data) {
      res.status(404).json({ error: "Book not found" });
      return;
    }
    if (data.chapters.length === 0) {
      res.status(400).json({ error: "Add at least one chapter before exporting." });
      return;
    }
    const epub = await generateEpub(data);
    res.setHeader("Content-Type", "application/epub+zip");
    res.setHeader("Content-Disposition", `attachment; filename="${bookFilename(data.title, "epub")}"`);
    res.setHeader("Content-Length", String(epub.length));
    res.send(epub);
  } catch (err) {
    logger.error({ err }, "[books] EPUB export failed");
    res.status(500).json({ error: "EPUB export failed" });
  }
});

/* ── PDF export (print-ready interior) ── */

router.get("/books/:id/export/pdf", requireAuth, async (req, res) => {
  try {
    const bookId = param(req, "id");
    const data = await getBookExportData(bookId, req.userId!);
    if (!data) {
      res.status(404).json({ error: "Book not found" });
      return;
    }
    if (data.chapters.length === 0) {
      res.status(400).json({ error: "Add at least one chapter before exporting." });
      return;
    }
    const { pdf } = await generatePdf(data);
    res.setHeader("Content-Type", "application/pdf");
    res.setHeader("Content-Disposition", `attachment; filename="${bookFilename(data.title, "pdf")}"`);
    res.setHeader("Content-Length", String(pdf.length));
    res.send(pdf);
  } catch (err) {
    logger.error({ err }, "[books] PDF export failed");
    res.status(500).json({ error: "PDF export failed" });
  }
});

/* ── Cover generation ── */

const CoverGenerateSchema = z.object({
  style: z.string().trim().max(200).optional().default(""),
  idempotencyKey: z.string().max(100).optional(),
});

router.post("/books/:id/cover/generate", requireAuth, publicApiLimiter, async (req, res) => {
  const parsed = CoverGenerateSchema.safeParse(req.body ?? {});
  if (!parsed.success) {
    res.status(400).json({ error: "Invalid request" });
    return;
  }
  /* Set once the charge lands; every post-charge failure exit (provider
     throw, empty image, R2 upload throw, DB update throw) must give the
     money back (D5 sweep G3). */
  let coverCharged = false;
  let coverIdempotencyKey: string | null = null;
  const refundCoverCharge = async (bookId: string) => {
    if (!coverCharged) return;
    coverCharged = false;
    try {
      await refundCredits(req.userId!, 200, {
        action: "books_cover_generate — Refund (generation failed)",
        projectId: bookId,
      });
      /* Void the charge's key so a retry charges again instead of
         being suppressed as a replay and running free. */
      if (coverIdempotencyKey) await voidChargeIdempotencyKey(coverIdempotencyKey);
    } catch (refundErr) {
      console.error("[books] CRITICAL: cover refund failed — manual reconciliation required", refundErr);
    }
  };
  try {
    const bookId = param(req, "id");
    const book = await getOwnedBook(bookId, req.userId!);
    if (!book) {
      res.status(404).json({ error: "Book not found" });
      return;
    }
    /* Charge 2 credits (200 Visual Bucs) for cover generation — strict ledger + idempotency.
       The idempotency key is derived server-side when the client sends
       none (U1), so a retry of the same cover can't double-charge. */
    const idempotencyKey = buildChargeIdempotencyKey(
      "books_cover_generate",
      req.userId!,
      parsed.data.idempotencyKey ?? null,
      { bookId, style: parsed.data.style },
    );
    coverIdempotencyKey = idempotencyKey;
    try {
      await chargeCredits(
        req.userId!,
        200,
        { action: "books_cover_generate", projectId: bookId },
        { idempotencyKey, personalOnly: true },
      );
      coverCharged = true;
    } catch (err) {
      const message = err instanceof Error ? err.message : "Insufficient credits";
      res.status(402).json({ error: message });
      return;
    }

    const styleHint = parsed.data.style ? ` in ${parsed.data.style} style` : "";
    const prompt = `Professional book cover art for "${book.title}"${book.subtitle ? `: ${book.subtitle}` : ""} by ${book.author_name || "Unknown Author"}. Genre: ${book.genre || "general fiction"}. ${book.description ? `About the book: ${book.description.slice(0, 500)}. ` : ""}Striking, marketable cover design${styleHint}. No text on the cover — pure artwork, the title will be added separately. Vertical 2:3 book cover composition.`;

    const imageResp = await getOpenAI().images.generate({
      model: IMAGE_MODEL,
      prompt: prompt.slice(0, 4000),
      size: "1024x1536",
      quality: "high",
      n: 1,
    });
    const b64 = imageResp.data?.[0]?.b64_json;
    if (!b64) {
      await refundCoverCharge(bookId);
      res.status(500).json({ error: "Cover generation returned no image." });
      return;
    }

    /* Upload to R2 under the book's namespace. */
    const key = `book-covers/${req.userId}/${bookId}/${Date.now()}.png`;
    const coverUrl = await r2Upload(key, Buffer.from(b64, "base64"), "image/png");
    const publicUrl = r2PublicUrl(key);

    await db
      .update(booksTable)
      .set({ cover_url: publicUrl || coverUrl, updated_at: new Date() })
      .where(and(eq(booksTable.id, bookId), eq(booksTable.user_id, req.userId!)));

    res.json({ ok: true, cover_url: publicUrl || coverUrl });
  } catch (err) {
    await refundCoverCharge(param(req, "id"));
    logger.error({ err }, "[books] cover generation failed");
    res.status(500).json({ error: "Cover generation failed" });
  }
});

/* ── Print on demand (Lulu) ── */

const QuoteSchema = z.object({
  countryCode: z.string().trim().length(2).default("US"),
  stateCode: z.string().trim().max(10).optional(),
  postcode: z.string().trim().max(20).optional(),
  quantity: z.number().int().min(1).max(100).default(1),
  color: z.enum(["bw", "color"]).default("bw"),
});

const ShippingAddressSchema = z.object({
  name: z.string().trim().min(1).max(200),
  street1: z.string().trim().min(1).max(200),
  street2: z.string().trim().max(200).optional(),
  city: z.string().trim().min(1).max(100),
  state_code: z.string().trim().max(10).optional(),
  country_code: z.string().trim().length(2),
  postcode: z.string().trim().min(1).max(20),
  phone_number: z.string().trim().min(1).max(30),
});

const OrderSchema = z.object({
  shippingAddress: ShippingAddressSchema,
  shippingLevel: z.enum(["MAIL", "PRIORITY_MAIL", "GROUND", "EXPEDITED", "EXPRESS"]).default("MAIL"),
  quantity: z.number().int().min(1).max(100).default(1),
  color: z.enum(["bw", "color"]).default("bw"),
  contactEmail: z.string().trim().email(),
  idempotencyKey: z.string().max(100).optional(),
});

/* Build the print-ready PDFs and upload to R2. Returns URLs + page count. */
async function buildPrintFiles(
  bookId: string,
  userId: string,
  data: BookExportData,
  podPackageId: string
): Promise<{ interiorUrl: string; coverUrl: string; pageCount: number; spineWidthInches: number }> {
  const { pdf: interiorPdf, pageCount } = await generatePdf(data);
  /* Lulu needs a minimum page count for perfect binding — pad if needed. */
  const effectivePages = Math.max(32, pageCount);

  const dims = await getCoverDimensions(podPackageId, effectivePages);
  const spineWidthInches =
    typeof dims.spineWidth === "number" ? dims.spineWidth : typeof (dims as any)["spine_width"] === "number" ? (dims as any)["spine_width"] : 0.5;

  /* Fetch cover art if the book has one. */
  let coverArt: Buffer | null = null;
  if (data.cover_url) {
    try {
      const artRes = await fetchPublicUrl(data.cover_url);
      if (artRes.ok) coverArt = Buffer.from(await artRes.arrayBuffer());
    } catch {
      coverArt = null;
    }
  }

  const coverPdf = await generateCoverPdf({
    title: data.title,
    subtitle: data.subtitle,
    author_name: data.author_name,
    description: data.description,
    spineWidthInches,
    coverArt,
  });

  const ts = Date.now();
  const interiorKey = `book-print/${userId}/${bookId}/${ts}-interior.pdf`;
  const coverKey = `book-print/${userId}/${bookId}/${ts}-cover.pdf`;
  await r2Upload(interiorKey, interiorPdf, "application/pdf");
  await r2Upload(coverKey, coverPdf, "application/pdf");

  return {
    interiorUrl: r2PublicUrl(interiorKey),
    coverUrl: r2PublicUrl(coverKey),
    pageCount: effectivePages,
    spineWidthInches,
  };
}

/* POST /api/books/:id/print/quote — print cost + shipping estimate. */
router.post("/books/:id/print/quote", requireAuth, publicApiLimiter, async (req, res) => {
  const parsed = QuoteSchema.safeParse(req.body ?? {});
  if (!parsed.success) {
    res.status(400).json({ error: "Invalid request" });
    return;
  }
  if (!isLuluConfigured()) {
    res.status(501).json({ error: "Print-on-demand is not configured yet." });
    return;
  }
  try {
    const bookId = param(req, "id");
    const data = await getBookExportData(bookId, req.userId!);
    if (!data || data.chapters.length === 0) {
      res.status(400).json({ error: "Add at least one chapter before printing." });
      return;
    }
    const podPackageId = parsed.data.color === "color" ? LULU_SKU_6X9_COLOR_PAPERBACK : LULU_SKU_6X9_BW_PAPERBACK;

    /* Page count from the real interior PDF. */
    const { pageCount } = await generatePdf(data);
    const effectivePages = Math.max(32, pageCount);

    const [quote, shippingOptions, dims] = await Promise.all([
      getPrintQuote([{ pod_package_id: podPackageId, page_count: effectivePages, quantity: parsed.data.quantity }]),
      getShippingOptions({
        countryCode: parsed.data.countryCode,
        stateCode: parsed.data.stateCode,
        postcode: parsed.data.postcode,
      }),
      getCoverDimensions(podPackageId, effectivePages),
    ]);

    /* Normalize the quote into something the frontend can display. */
    const lineItem = quote?.line_items?.[0] ?? quote?.[0] ?? {};
    const printCostUsd = Number(lineItem.total_cost_excl_tax ?? lineItem.cost_excl_tax ?? 0);

    res.json({
      ok: true,
      podPackageId,
      pageCount: effectivePages,
      quantity: parsed.data.quantity,
      printCostUsd,
      currency: lineItem.currency ?? "USD",
      shippingOptions: (shippingOptions as any[]).map((s: any) => ({
        id: s.id ?? s.level ?? s.shipping_level,
        label: s.label ?? s.description ?? s.id,
        costUsd: Number(s.cost_excl_tax ?? s.cost ?? 0),
        currency: s.currency ?? "USD",
        deliveryEstimate: s.delivery_time ?? s.estimated_delivery ?? null,
      })),
      coverDimensions: dims,
      /* Visual Bucs price (print cost × markup). Shipping added at order time. */
      priceVb: Math.ceil(printCostUsd * 100 * USD_CENTS_TO_VB * LULU_MARKUP),
      markup: LULU_MARKUP,
    });
  } catch (err) {
    logger.error({ err }, "[books] print quote failed");
    res.status(500).json({ error: "Quote failed" });
  }
});

/* POST /api/books/:id/print/order — charge VB, submit the print job to Lulu. */
router.post("/books/:id/print/order", requireAuth, publicApiLimiter, async (req, res) => {
  const parsed = OrderSchema.safeParse(req.body ?? {});
  if (!parsed.success) {
    res.status(400).json({ error: "Invalid request — check the shipping address." });
    return;
  }
  if (!isLuluConfigured()) {
    res.status(501).json({ error: "Print-on-demand is not configured yet." });
    return;
  }
  try {
    const bookId = param(req, "id");
    const podPackageId = parsed.data.color === "color" ? LULU_SKU_6X9_COLOR_PAPERBACK : LULU_SKU_6X9_BW_PAPERBACK;
    const { quantity, shippingLevel, contactEmail } = parsed.data;
    const shippingAddress = parsed.data.shippingAddress as ShippingAddressInput;

    /* Charge idempotency (D-04): the key is built with
       buildChargeIdempotencyKey like this file's other two charge
       sites — a client-supplied per-attempt key wins, otherwise the
       key is derived from the FULL order intent (book, format,
       quantity, shipping level, address, email). The old fallback
       `lulu-order:<book>:<sku>:<qty>` was constant forever, so every
       repeat order of the same book/format/quantity replayed the
       first charge and printed FREE while a new Lulu job was still
       submitted. A genuinely new order (new attempt key from the
       client, or any intent change) charges full price. */
    const chargeKey = buildChargeIdempotencyKey(
      "books_lulu_order",
      req.userId!,
      parsed.data.idempotencyKey ?? null,
      { bookId, podPackageId, quantity, shippingLevel, shippingAddress, contactEmail },
    );

    /* Replay binding: a submission whose charge already landed and
       whose order was recorded is answered with THAT order — no
       second charge and no duplicate Lulu job. The stored body is
       written only after the order row exists (below), so a hit
       here always names a real, paid order. Fail-open inside the
       helper: a missing storage table degrades to the fresh path,
       where the ledger key still suppresses a second charge. */
    const storedOrder = await findStoredGenerationResult("books-lulu-order", chargeKey, req.userId!);
    if (storedOrder) {
      res.json({ ...storedOrder, replayed: true });
      return;
    }

    const data = await getBookExportData(bookId, req.userId!);
    if (!data || data.chapters.length === 0) {
      res.status(400).json({ error: "Add at least one chapter before printing." });
      return;
    }

    /* Build + upload the print files. */
    const files = await buildPrintFiles(bookId, req.userId!, data, podPackageId);

    /* Validate with Lulu before charging. */
    try {
      await validateInterior(files.interiorUrl);
      await validateCover(files.coverUrl, files.pageCount);
    } catch (vErr) {
      /* Provider detail stays in the server log — buyers get house copy. */
      logger.error({ err: vErr, bookId }, "[books] print file validation failed");
      res.status(400).json({
        error: "Your print files didn't pass validation — check the book and try again.",
      });
      return;
    }

    /* Fresh quote for the final charge. */
    const quote = await getPrintQuote([
      { pod_package_id: podPackageId, page_count: files.pageCount, quantity },
    ]);
    const lineItem = quote?.line_items?.[0] ?? quote?.[0] ?? {};
    const printCostUsd = Number(lineItem.total_cost_excl_tax ?? lineItem.cost_excl_tax ?? 0);

    const shippingOptions = await getShippingOptions({
      countryCode: shippingAddress.country_code,
      stateCode: shippingAddress.state_code,
      postcode: shippingAddress.postcode,
    });
    const chosenShipping = (shippingOptions as any[]).find(
      (s: any) => (s.id ?? s.level ?? s.shipping_level) === shippingLevel
    );
    const shippingUsd = chosenShipping ? Number(chosenShipping.cost_excl_tax ?? chosenShipping.cost ?? 0) : 0;

    const totalUsd = printCostUsd + shippingUsd;
    const priceVb = Math.ceil(totalUsd * 100 * USD_CENTS_TO_VB * LULU_MARKUP);

    /* Charge Visual Bucs — strict ledger + idempotency (P0-23: this is a
       real-money Lulu order; a retried request must not double-charge).
       The key is the D-04 key built above: per-attempt when the client
       sends one, otherwise derived from the full order intent — never
       the old constant book/sku/quantity fallback. */
    try {
      await chargeCredits(
        req.userId!,
        priceVb,
        { action: "books_lulu_order", projectId: bookId },
        {
          idempotencyKey: chargeKey,
          personalOnly: true,
        },
      );
    } catch (err) {
      res.status(402).json({ error: err instanceof Error ? err.message : "Insufficient Visual Bucs" });
      return;
    }

    /* Submit to Lulu. */
    const externalId = `bdv-book-${bookId}-${Date.now()}`;
    let luluJob: any;
    try {
      luluJob = await createPrintOrder({
        contactEmail,
        externalId,
        title: data.title,
        quantity,
        podPackageId,
        coverUrl: files.coverUrl,
        interiorUrl: files.interiorUrl,
        shippingAddress,
        shippingLevel,
      });
    } catch (orderErr) {
      /* Lulu rejected it — refund the VB and void the charge key so a
         retry charges fresh instead of being suppressed as a replay
         and printing free. */
      try {
        await refundCredits(req.userId!, priceVb, {
          action: "books_lulu_order — Refund (print order failed)",
          projectId: bookId,
        });
        await voidChargeIdempotencyKey(chargeKey);
      } catch { /* best effort */ }
      /* Provider detail stays in the server log — buyers get house copy. */
      logger.error({ err: orderErr, bookId }, "[books] print order rejected by provider — Visual Bucs refunded");
      res.status(502).json({
        error: "Your print order couldn't be placed — your Visual Bucs were refunded. Please try again.",
      });
      return;
    }

    /* Record the order. */
    const [order] = await db
      .insert(bookPrintOrdersTable)
      .values({
        book_id: bookId,
        user_id: req.userId!,
        lulu_print_job_id: String(luluJob.id ?? luluJob.print_job_id ?? ""),
        external_id: externalId,
        status: "submitted",
        pod_package_id: podPackageId,
        quantity,
        page_count: files.pageCount,
        quote: { printCostUsd, shippingUsd, totalUsd, priceVb, markup: LULU_MARKUP },
        shipping_address: shippingAddress as unknown as Record<string, unknown>,
        shipping_level: shippingLevel,
        contact_email: contactEmail,
        interior_pdf_url: files.interiorUrl,
        cover_pdf_url: files.coverUrl,
        amount_cents: Math.round(totalUsd * 100),
        payment_method: "visual_bucs",
      })
      .returning();

    const body: Record<string, unknown> = {
      ok: true,
      orderId: order.id,
      luluPrintJobId: order.lulu_print_job_id,
      status: order.status,
      priceVb,
      totalUsd,
    };
    /* Bind this charge key to the order just recorded: a replayed
       submission is answered from this body (the pre-check above)
       instead of submitting a duplicate Lulu job. Stored BEFORE
       answering; fail-open inside the helper. */
    await storeGenerationResult("books-lulu-order", chargeKey, req.userId!, body);
    res.json(body);
  } catch (err) {
    logger.error({ err }, "[books] print order failed");
    res.status(500).json({ error: "Print order failed" });
  }
});

/* GET /api/books/print/orders — list the user's print orders. */
router.get("/books/print/orders", requireAuth, async (req, res) => {
  try {
    const rows = await db
      .select()
      .from(bookPrintOrdersTable)
      .where(eq(bookPrintOrdersTable.user_id, req.userId!))
      .orderBy(desc(bookPrintOrdersTable.created_at));
    res.json({
      orders: rows.map((o) => ({
        id: o.id,
        bookId: o.book_id,
        luluPrintJobId: o.lulu_print_job_id,
        status: o.status,
        quantity: o.quantity,
        pageCount: o.page_count,
        amountCents: o.amount_cents,
        tracking: o.tracking ?? {},
        error: o.error,
        createdAt: o.created_at,
        updatedAt: o.updated_at,
      })),
    });
  } catch (err) {
    res.status(500).json({ error: "Failed to list print orders" });
  }
});

/* GET /api/books/print/orders/:orderId/status — refresh from Lulu. */
router.get("/books/print/orders/:orderId/status", requireAuth, async (req, res) => {
  try {
    const orderId = param(req, "orderId");
    const rows = await db
      .select()
      .from(bookPrintOrdersTable)
      .where(and(eq(bookPrintOrdersTable.id, orderId), eq(bookPrintOrdersTable.user_id, req.userId!)))
      .limit(1);
    const order = rows[0];
    if (!order) {
      res.status(404).json({ error: "Order not found" });
      return;
    }
    if (!order.lulu_print_job_id || !isLuluConfigured()) {
      res.json({ ok: true, status: order.status, tracking: order.tracking ?? {} });
      return;
    }
    const status = await getOrderStatus(order.lulu_print_job_id);
    const jobStatus = status?.status ?? status?.name ?? order.status;
    const tracking = {
      status: jobStatus,
      trackingId: status?.tracking_id ?? status?.trackingId ?? null,
      trackingUrl: status?.tracking_url ?? status?.trackingUrl ?? null,
      estimatedDelivery: status?.estimated_delivery ?? null,
      raw: status,
    };
    await db
      .update(bookPrintOrdersTable)
      .set({ status: String(jobStatus).toLowerCase(), tracking: tracking as unknown as Record<string, unknown>, updated_at: new Date() })
      .where(eq(bookPrintOrdersTable.id, orderId));
    res.json({ ok: true, status: jobStatus, tracking });
  } catch (err) {
    logger.error({ err }, "[books] print order status check failed");
    res.status(500).json({ error: "Status check failed" });
  }
});

/* POST /api/books/print/orders/:orderId/cancel — cancel before production. */
router.post("/books/print/orders/:orderId/cancel", requireAuth, publicApiLimiter, async (req, res) => {
  try {
    const orderId = param(req, "orderId");
    const rows = await db
      .select()
      .from(bookPrintOrdersTable)
      .where(and(eq(bookPrintOrdersTable.id, orderId), eq(bookPrintOrdersTable.user_id, req.userId!)))
      .limit(1);
    const order = rows[0];
    if (!order) {
      res.status(404).json({ error: "Order not found" });
      return;
    }
    if (!order.lulu_print_job_id || !isLuluConfigured()) {
      res.status(400).json({ error: "Nothing to cancel." });
      return;
    }
    const { cancelPrintOrder } = await import("../lib/lulu-print");
    await cancelPrintOrder(order.lulu_print_job_id);
    await db
      .update(bookPrintOrdersTable)
      .set({ status: "canceled", updated_at: new Date() })
      .where(eq(bookPrintOrdersTable.id, orderId));
    res.json({ ok: true, status: "canceled" });
  } catch (err) {
    logger.error({ err }, "[books] print order cancel failed");
    res.status(500).json({ error: "Cancel failed" });
  }
});

/* The known Lulu print-job status vocabulary (D-02). Only these
   statuses may be written by the webhook, normalized to the same
   lowercase form the status-refresh route above stores. Anything
   else a caller invents is rejected, never persisted. */
export const LULU_WEBHOOK_STATUS_MAP: Record<string, string> = {
  created: "created",
  in_production: "in_production",
  shipped: "shipped",
  delivered: "delivered",
  canceled: "canceled",
  rejected: "rejected",
};

/* POST /api/books/print/webhook — Lulu status webhooks.
   Auth (D-02): Lulu is configured with the shared secret in the env
   var LULU_WEBHOOK_SECRET, presented ONLY as the
   x-lulu-webhook-secret header (Stack 2 removed the ?secret= query
   shape — secrets in URLs leak into logs and history).
   Fail-closed like the sibling webhooks: when LULU_WEBHOOK_SECRET
   is unset the endpoint answers 503 webhook_not_configured and
   processes nothing; a missing/mismatched secret is 401. The
   caller's status must be in LULU_WEBHOOK_STATUS_MAP, and the raw
   body is never stored — tracking keeps only the mapped status and
   the receipt time. */
router.post("/books/print/webhook", async (req, res) => {
  const expected = process.env["LULU_WEBHOOK_SECRET"];
  if (!expected) {
    res.status(503).json({ error: "webhook_not_configured" });
    return;
  }
  /* SOLVE-EVERYTHING Stack 2 (hole-hunt): the secret travels ONLY in
     the documented x-lulu-webhook-secret header, compared in constant
     time. The old ?secret= query acceptance is gone — secrets in URLs
     land in access logs, proxies and browser history. */
  const got = req.headers["x-lulu-webhook-secret"] as string | undefined;
  if (!got || !secretsEqual(got, expected)) {
    res.status(401).json({ error: "Invalid webhook secret." });
    return;
  }
  try {
    const body = req.body as any;
    /* Lulu posts { print_job_id, status, ... } — shapes vary, be lenient. */
    const luluJobId = String(body?.print_job_id ?? body?.printJobId ?? body?.id ?? "");
    const rawStatus = String(body?.status ?? body?.name ?? "").toLowerCase();
    if (!luluJobId) {
      res.status(400).json({ error: "Missing print_job_id" });
      return;
    }
    const status = LULU_WEBHOOK_STATUS_MAP[rawStatus];
    if (!status) {
      res.status(400).json({ error: "Unknown status" });
      return;
    }
    const rows = await db
      .select()
      .from(bookPrintOrdersTable)
      .where(eq(bookPrintOrdersTable.lulu_print_job_id, luluJobId))
      .limit(1);
    if (rows[0]) {
      await db
        .update(bookPrintOrdersTable)
        .set({
          status,
          tracking: {
            ...((rows[0].tracking as object) ?? {}),
            lastWebhook: { status, at: new Date().toISOString() },
          },
          updated_at: new Date(),
        })
        .where(eq(bookPrintOrdersTable.id, rows[0].id));
    }
    res.json({ ok: true });
  } catch (err) {
    res.status(500).json({ error: "Webhook failed" });
  }
});

export default router;
