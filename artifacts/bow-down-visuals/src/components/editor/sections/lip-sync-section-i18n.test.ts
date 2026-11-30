/**
 * LipSyncSection i18n keying (Stack-50 Wave 6, C6-04 — classify, then key).
 * Extended in Stack-50 Wave 9, W9-C08 (+39 keys; count 263 → 302).
 *
 * The editor's largest section (4,358 lines) mixed member-facing copy
 * with provider/debug surface text. Phase 1 classification:
 *
 * - KEYED into `lipSyncSection.*` (302 keys; en source; the 9 non-en catalogs
 *   carry the English text verbatim, UNREVIEWED, per the house pattern —
 *   no agent translation): the member workflow — enable/starters chrome,
 *   provider-off guidance and Demo Mode flow, audio-source actions,
 *   scene picker, settings, the Auto Lip Sync actions and messages,
 *   every member-facing error (apply/job/backend, via the hook in the
 *   component and via i18n.t in the module-level backend helper — the
 *   same i18n.t route the pre-existing lipSync.refundNote already used),
 *   the Smart Doctor's diagnosis labels and fix guidance, the Apply
 *   confirm dialog and job actions, the result card and timing tools,
 *   the all-clips summary and the preview modal.
 * - STAYS ENGLISH, NOT KEYED (provider/debug class): every StatusRow
 *   diagnostic readout (provider status, route test, account check,
 *   health, input check incl. "URLs & Provider" / "Lip Sync Payload",
 *   audio-segment / timing-validation / job-safety / save-status /
 *   snapshot / button-debug tables, Doctor detail rows incl. FFmpeg
 *   filters), the check-job result panel, the Apply Debug card, the
 *   scene-test step echoes and debug panel, and the LipSyncNetworkError
 *   debug payload (nextStep strings render only in the debug card).
 * - NOT KEYED (data, not copy): LIP_SYNC_PRESETS name/tagline/description
 *   (lib defs, the captions-def class), the spend-confirm feature label
 *   built for the credit dialog, scene-name fallbacks feeding diagnostic
 *   rows, and provider/status values returned by the server.
 *
 * Money adjacency: charge/refund copy (starters note, paid-job confirm,
 * over-limit warning, demo no-charge note, timing safety note) is keyed
 * VERBATIM only — never reworded, never agent-translated.
 *
 * The FE suite runs in node (no DOM), so these tests pin the wiring in
 * source + catalog.
 */
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const read = (rel: string) => readFileSync(new URL(rel, import.meta.url), "utf8");
const src = read("./LipSyncSection.tsx");

const LOCALES = ["en", "ar", "de", "es", "fr", "hi", "it", "ja", "ko", "pt"] as const;
type Catalog = { lipSyncSection?: Record<string, string> };
const CATS: Record<string, Record<string, string>> = {};
for (const loc of LOCALES) {
  const cat = JSON.parse(read(`../../../locales/${loc}.json`)) as Catalog;
  CATS[loc] = cat.lipSyncSection ?? {};
}

describe("LipSyncSection is wired to the lipSyncSection namespace", () => {
  it("imports and calls useTranslation, and the backend helper keys via i18n.t", () => {
    expect(src).toContain('import { useTranslation } from "react-i18next";');
    expect(src).toContain("const { t } = useTranslation();");
    expect(src).toContain('i18n.t("lipSyncSection.errJobFailed")');
  });

  it("reuses the existing lipSync.refundNote for the refund verdict instead of duplicating it", () => {
    expect(src).toContain('i18n.t("lipSync.refundNote", { credits })');
  });

  it("no bare hardcoded copy remains from the keyed member surface (spot pins)", () => {
    for (const literal of [
      'title="Lip Sync"',
      'label="Enable Lip Sync"',
      'subtitle="Pick a starting setup',
      "Demo Mode Active — simulations only",
      'title="Lip Sync Settings"',
      'label="Preserve Face Identity"',
      'label="Preserve Artist Look"',
      '"Lip Sync is not connected on this site yet — real lip sync is unavailable right now. Demo mode still works."',
      '"We couldn\'t check that job — please try again."',
      'label="Mouth too early"',
      'title="Lip Sync Audio Source"',
      'title="Select Clip / Scene"',
    ]) {
      expect(src.includes(literal), literal).toBe(false);
    }
  });

  it("provider/debug readouts stay English by classification (spot pins)", () => {
    for (const literal of [
      "Lip Sync Payload",
      "URLs &amp; Provider",
      'title="Lip Sync Account Check"',
      'label="engine"',
      'value="Premium engine"',
      'label="lip sync job ID"',
      "Copy Lip Sync Job ID",
      "Validate Lip Sync Payload",
    ]) {
      expect(src.includes(literal), literal).toBe(true);
    }
  });

  it("money copy is keyed verbatim — figures and price claims untouched", () => {
    expect(CATS.en!.startersNote).toBe(
      "Choosing a starter is free and never starts a job — it only fills in the settings below. When you apply lip sync to a clip, generation is charged as usual.",
    );
    expect(CATS.en!.paidConfirmSub).toBe("This will submit a new paid lip sync job and may use Visual Bucs.");
    expect(CATS.en!.overLimitWarning).toBe(
      "Audio segment is {{seconds}}s — over the {{limit}}s limit for one job. Trim this scene or split it in two.",
    );
    expect(CATS.en!.demoNoChargeNote).toBe("Demo mode — no real API call. No Visual Bucs charged.");
    expect(CATS.en!.autoTimingSafetyNote).toBe("Fixes playback timing only · No new job — no Visual Bucs used");
  });
});

describe("lipSyncSection catalog parity across all 10 catalogs", () => {
  it("en carries the full namespace (302 keys)", () => {
    expect(Object.keys(CATS.en!).length).toBe(302);
  });

  it("every catalog carries the same key set, non-empty, English-verbatim UNREVIEWED", () => {
    const enKeys = Object.keys(CATS.en!).sort();
    for (const loc of LOCALES) {
      expect(Object.keys(CATS[loc]!).sort(), loc).toEqual(enKeys);
      for (const k of enKeys) {
        expect(typeof CATS[loc]![k] === "string" && CATS[loc]![k]!.length > 0, `${loc}: ${k}`).toBe(true);
        expect(CATS[loc]![k], `${loc}: ${k}`).toBe(CATS.en![k]);
      }
    }
  });

  it("every literal lipSyncSection key in the component resolves in en", () => {
    // House-form regex: the Wave 6 `[A-Za-z0-9]+` truncated snake_case keys
    // (W9-C08 added 39 of them) — `sign` from `sign_in_again...` never
    // resolves. Count is the distinct full keys.
    const refs = new Set([...src.matchAll(/lipSyncSection\.([A-Za-z0-9_]+(?:\.[A-Za-z0-9_-]+)*)["'`]/g)].map((m) => m[1]!));
    expect(refs.size).toBe(302);
    for (const r of refs) expect(typeof CATS.en![r] === "string" || Object.keys(CATS.en!).some((k) => k.startsWith(r + ".")), r).toBe(true);
  });

  it("no plural-suffixed (_one/_other) families were introduced — count messages select their full key literally", () => {
    for (const k of Object.keys(CATS.en!)) {
      expect(k.endsWith("_one") || k.endsWith("_other"), k).toBe(false);
    }
  });
});
