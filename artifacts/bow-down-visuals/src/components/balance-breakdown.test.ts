/**
 * balance-breakdown.test.ts — Lane V-bucs surface pins.
 *
 * The ruling: temporary Visual Bucs are shown separately, labelled
 * temporary, with how long they last. Pinned here:
 *  (a) the actual rendered English strings (real i18next instance over
 *      the real catalogs) — the history split lines and the dialog's
 *      "includes Y temporary Bucs — expires <date>" sub-line, with
 *      correct day plurals;
 *  (b) the wiring: /credit-history renders the breakdown from the
 *      endpoint's composition (profile-derived fallback), the spend
 *      dialog gains the sub-line only while a temporary part exists,
 *      and the sidebar keeps its single total with the temporary part
 *      named under it — and (stack700 remainder) the dashboard top-up
 *      chip, the World Packs desk, and the World Account desk name
 *      the same split (Permanent line + temporary-with-expiry line)
 *      from the same composition;
 *  (c) the locale honesty state: the new keys exist in en only — the
 *      other nine catalogs fall back to English for them until the
 *      translation wave lands (payment copy is never guessed).
 */
import { readFileSync } from "node:fs";
import { createInstance } from "i18next";
import { beforeAll, describe, expect, it } from "vitest";

const ALL = ["en", "es", "fr", "de", "it", "pt", "ar", "hi", "ja", "ko"] as const;

function load(locale: string): Record<string, unknown> {
  const raw = readFileSync(new URL(`../locales/${locale}.json`, import.meta.url), "utf8");
  return JSON.parse(raw) as Record<string, unknown>;
}

const resources: Record<string, { translation: Record<string, unknown> }> = {};
for (const l of ALL) resources[l] = { translation: load(l) };

/* The World desks' balance lines resolve through worldRemainder
   (unit 52's extraction) — the en values are asserted where the
   surface pins below used to find the literals in the sources. */
const REMAINDER = (load("en") as { worldRemainder: Record<string, string> }).worldRemainder;

const i18n = createInstance();
beforeAll(async () => {
  await i18n.init({
    resources,
    lng: "en",
    fallbackLng: "en",
    interpolation: { escapeValue: false },
  });
});

const read = (rel: string) => readFileSync(new URL(rel, import.meta.url), "utf8");

describe("rendered strings — the split and the expiry wording", () => {
  it("labels the two parts", () => {
    expect(i18n.t("balance.permanent_label")).toBe("Permanent");
    expect(i18n.t("balance.temporary_label")).toBe("Temporary");
    expect(i18n.t("balance.permanent_amount", { amount: "87,475" })).toBe("Permanent: 87,475");
    expect(i18n.t("balance.temporary_amount", { amount: "100" })).toBe("Temporary: 100");
  });

  it("names the soonest expiry with its amount, date, and days left (plural-aware)", () => {
    expect(
      i18n.t("balance.temporary_expires_days", { amount: "300", date: "Oct 30, 2026", days: 2 }),
    ).toBe("300 expire Oct 30, 2026 (in 2 days)");
    expect(
      i18n.t("balance.temporary_expires_day", { amount: "300", date: "Oct 29, 2026" }),
    ).toBe("300 expire Oct 29, 2026 (in 1 day)");
    expect(
      i18n.t("balance.temporary_expires_today", { amount: "300", date: "Oct 28, 2026" }),
    ).toBe("300 expire today, Oct 28, 2026");
  });

  it("renders the dialog sub-line: includes Y temporary Bucs — expires <date>", () => {
    expect(
      i18n.t("balance.includes_temporary_days", { amount: "100", date: "Oct 30, 2026", days: 2 }),
    ).toBe("Includes 100 temporary Bucs — expires Oct 30, 2026 (in 2 days)");
    expect(
      i18n.t("balance.includes_temporary_day", { amount: "100", date: "Oct 29, 2026" }),
    ).toBe("Includes 100 temporary Bucs — expires Oct 29, 2026 (in 1 day)");
    expect(i18n.t("balance.includes_temporary_no_expiry", { amount: "100" })).toBe(
      "Includes 100 temporary Bucs",
    );
  });

  it("counts later grants behind the soonest one, plural-aware", () => {
    expect(i18n.t("balance.temporary_more_grant", { count: 1, amount: "200" })).toBe(
      "+ 1 more temporary grant (200)",
    );
    expect(i18n.t("balance.temporary_more_grants", { count: 2, amount: "700" })).toBe(
      "+ 2 more temporary grants (700)",
    );
  });

  it("carries the spent-first note and the sidebar summary", () => {
    expect(i18n.t("balance.temporary_spent_first")).toContain("spent first");
    expect(
      i18n.t("balance.breakdown_summary", { permanent: "87,475", temporary: "100" }),
    ).toBe("Permanent: 87,475 · Temporary: 100");
  });
});

describe("locale honesty — new balance keys are English-only for now", () => {
  it("non-English catalogs fall back to English for the new keys", () => {
    for (const lng of ALL.filter((l) => l !== "en")) {
      expect(
        i18n.t("balance.includes_temporary_days", {
          amount: "100",
          date: "Oct 30, 2026",
          days: 2,
          lng,
        }),
        `${lng} should fall back to the English string`,
      ).toBe("Includes 100 temporary Bucs — expires Oct 30, 2026 (in 2 days)");
    }
  });
});

describe("surface wiring", () => {
  it("/credit-history renders the breakdown from the endpoint composition, profile fallback", () => {
    const page = read("../pages/credit-history.tsx");
    expect(page).toContain("BalanceBreakdown");
    expect(page).toContain("if (histData.balance) setServerBalance(histData.balance);");
    expect(page).toContain("profile?.balance_composition");
    expect(page).toContain("balanceComposition(profile)");
  });

  it("the spend dialog gains the temporary sub-line only while a temporary part exists", () => {
    const dialog = read("../contexts/CreditConfirmContext.tsx");
    expect(dialog).toContain("TemporaryBucsNote");
    expect(dialog).toContain('mode="includes"');
    expect(dialog).toContain("composition.temporaryCredits > 0");
    /* The single total and After math are untouched in substance: the
       total is still the one folded profile.credits and After is still
       total − cost. QC fix #2 changed the READ, not the math — the old
       `profile?.credits ?? 0` line treated an unloaded/failed balance
       as a proven 0 (the false-insufficiency defect), so the total now
       flows through the proven-balance gate (provenBalance) and the
       After math renders only on a proven total. */
    expect(dialog).toContain("balanceReadFromAuth");
    expect(dialog).toContain("(provenBalance - request.cost).toLocaleString");
  });

  it("the sidebar keeps its total and names the temporary part under it", () => {
    const sidebar = read("./layout/app-sidebar.tsx");
    expect(sidebar).toContain("TemporaryBucsNote");
    expect(sidebar).toContain('mode="label"');
    expect(sidebar).toContain("balanceComp.temporaryCredits > 0");
    expect(sidebar).toContain('t("balance.breakdown_summary"');
    /* The single total still renders in both sidebar spots — the number
       is the same toLocaleString call; only the word "left" is keyed now. */
    expect(sidebar).toContain('{profile.credits.toLocaleString("en-US")} {t("appSidebar.left")}');
    expect(i18n.t("appSidebar.left")).toBe("left");
  });

  it("the World's Studio board names the temporary part under its balance strip", () => {
    const board = read("./world/native/boards/StudioBoard.tsx");
    expect(board).toContain("TemporaryBucsNote");
    expect(board).toContain('mode="label"');
    expect(board).toContain("profile.balance_composition ?? balanceComposition(profile)");
  });

  it("the dashboard top-up chip names the split under the stat row while a temporary part exists", () => {
    const page = read("../pages/dashboard.tsx");
    expect(page).toContain("TemporaryBucsNote");
    expect(page).toContain('data-testid="dashboard-balance-split"');
    expect(page).toContain("profile.balance_composition ?? balanceComposition(profile)");
    expect(page).toContain('t("balance.permanent_amount"');
    expect(page).toContain("balanceComp.temporaryCredits > 0");
    /* The chip's single total is untouched. */
    expect(page).toContain("{formatVB(balance)}");
  });

  it("the World's Packs desk names the split under its balance line", () => {
    const desk = read("./world/native/PacksDesk.tsx");
    expect(desk).toContain("TemporaryBucsNote");
    expect(desk).toContain('data-testid="world-packs-balance-split"');
    expect(desk).toContain("profile.balance_composition ?? balanceComposition(profile)");
    expect(desk).toContain('t("balance.permanent_amount"');
    expect(desk).toContain("composition.temporaryCredits > 0");
    /* The desk's single total still renders — through the remainder
       sweep's key since unit 52 (en line pinned here verbatim); the
       amount now formats in the walker's language. */
    expect(desk).toContain('t("worldRemainder.pakBalance", { amount: balance.toLocaleString(i18n.language) })');
    expect(REMAINDER.pakBalance).toBe("Your balance: {{amount}} Visual Bucs");
  });

  it("the World's Account desk names the split inside its Visual Bucs field", () => {
    const desk = read("./world/native/TailDesks.tsx");
    expect(desk).toContain("TemporaryBucsNote");
    expect(desk).toContain('data-testid="world-account-balance-split"');
    expect(desk).toContain("profile.balance_composition ?? balanceComposition(profile)");
    expect(desk).toContain('t("balance.permanent_amount"');
    expect(desk).toContain("balanceComp.temporaryCredits > 0");
    /* The field's single total still renders — the label resolves
       through the remainder sweep's key since unit 52, and the total
       formats in the walker's language. */
    expect(desk).toContain('label: t("worldRemainder.taiFieldVisualBucs")');
    expect(REMAINDER.taiFieldVisualBucs).toBe("Visual Bucs");
    expect(desk).toContain("profile.credits.toLocaleString(i18n.language)");
  });

  it("AuthContext composes the split before the spendable fold", () => {
    const auth = read("../contexts/AuthContext.tsx");
    const composed = auth.indexOf("data.balance_composition = balanceComposition(data);");
    const folded = auth.indexOf("data.credits = spendableCredits(data);");
    expect(composed).toBeGreaterThan(-1);
    expect(folded).toBeGreaterThan(composed);
  });
});
