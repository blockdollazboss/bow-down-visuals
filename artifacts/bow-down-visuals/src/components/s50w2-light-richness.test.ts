import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

/* ─── W2-27 — ivory/gold richness pass for four flat-in-light panels ──
   SmsFanDesk, CalendarSyncCard, MadeToOrderOrders (buyer + seller) and
   MadeToOrderReserve survived light theme via the index.css remap
   tables but read flat next to their isLight-branched siblings. They
   now branch on useIsLightTheme with the house palette
   (border-[#C9A84C]…, bg-[#F7ECD2] / bg-[#FCF7EA], ink #2A1E07, muted
   #6B5B36). These pins hold BOTH sides: the light branch exists, and
   the dark class strings stay byte-identical (dark rendering must not
   move a pixel). */

const read = (rel: string) => readFileSync(new URL(rel, import.meta.url), "utf8");
const sms = read("./SmsFanDesk.tsx");
const cal = read("./storefront/CalendarSyncCard.tsx");
const orders = read("./MadeToOrderOrders.tsx");
const reserve = read("./MadeToOrderReserve.tsx");

const HOOK_IMPORT = 'import { useIsLightTheme } from "@/hooks/use-is-light-theme"';
const HOOK_CALL = "const isLight = useIsLightTheme();";

describe("W2-27 — every panel branches on the house light hook", () => {
  it("all four files import and call useIsLightTheme", () => {
    for (const src of [sms, cal, orders, reserve]) {
      expect(src).toContain(HOOK_IMPORT);
      expect(src).toContain(HOOK_CALL);
    }
    /* MadeToOrderOrders hosts TWO panels — each calls the hook itself. */
    expect(orders.split(HOOK_CALL).length - 1).toBe(2);
  });
});

describe("W2-27 — SmsFanDesk (sibling: email-list branched surfaces)", () => {
  it("cards and inputs take the #F7ECD2 / #C9A84C light branch", () => {
    expect(sms).toContain('"rounded-2xl border border-[#C9A84C]/50 bg-[#F7ECD2] p-5"');
    expect(sms).toContain("border-[#C9A84C]/40 bg-white/60");
    expect(sms).toContain('isLight ? "border-[#C9A84C]/40 bg-white/50" : "border-white/10 bg-black/40"');
  });

  /* S1000-R2 A22/A23: the dark placeholder step in these pins was lifted
     /25 → /50 (SmsFanDesk) and /30 → /50 (Orders/Reserve) for WCAG AA;
     the pins still assert the dark strings are byte-identical to the
     (new) shipped consts — only the step value changed, nothing else. */
  it("dark card/input strings are byte-identical to the pre-branch consts", () => {
    expect(sms).toContain('"rounded-2xl border border-white/10 bg-white/[0.03] p-5 backdrop-blur"');
    expect(sms).toContain(
      '"w-full rounded-xl border border-white/10 bg-black/60 px-4 py-3 text-sm text-white placeholder:text-white/50 outline-none transition focus:border-primary/60 focus:ring-1 focus:ring-primary/40"',
    );
  });
});

describe("W2-27 — CalendarSyncCard (sibling: store-dashboard branched cards)", () => {
  it("the card shell and inner box take the ivory/gold branch", () => {
    expect(cal).toContain('isLight ? "border-[#C9A84C]/50 bg-[#F7ECD2]" : "border-white/10 bg-white/[0.03]"');
    expect(cal).toContain('isLight ? "border-[#C9A84C]/40 bg-white/50" : "border-white/10 bg-black/20"');
    expect(cal).toContain('isLight ? "text-[#2A1E07]" : "text-white"');
    expect(cal).toContain('isLight ? "text-[#6B5B36]" : "text-white/60"');
  });

  it("dark shell classes are unchanged", () => {
    expect(cal).toContain('"border-white/10 bg-white/[0.03]"');
    expect(cal).toContain('"border-white/15 text-white/80 hover:bg-white/5"');
  });
});

describe("W2-27 — MadeToOrderOrders (sibling: Library Purchases rows)", () => {
  it("rows, inputs and outline buttons take the #FCF7EA branch", () => {
    expect(orders).toContain('"rounded-xl border border-[#C9A84C]/40 bg-[#FCF7EA] p-4"');
    expect(orders).toContain("border-[#C9A84C]/40 bg-white/60");
    expect(orders).toContain("border-[#C9A84C]/40 px-3 py-1.5 text-xs font-semibold text-[#6B5B36] hover:bg-white/50");
  });

  it("dark row/input/button strings are byte-identical", () => {
    expect(orders).toContain('"rounded-xl border border-white/10 bg-white/[0.03] p-4"');
    expect(orders).toContain(
      '"w-full rounded-lg border border-white/15 bg-black/30 px-3 py-2 text-xs text-white placeholder:text-white/50"',
    );
    expect(orders).toContain(
      '"rounded-lg border border-white/15 px-3 py-1.5 text-xs font-semibold text-white/70 hover:bg-white/5 disabled:opacity-50"',
    );
  });
});

describe("W2-27 — MadeToOrderReserve (docked on shop product surfaces)", () => {
  it("container, fields and the reserved banner take the ivory/gold branch", () => {
    expect(reserve).toContain('isLight ? "border-[#C9A84C]/40 bg-[#FCF7EA]" : "border-white/10 bg-white/[0.03]"');
    expect(reserve).toContain('isLight ? "border-[#C9A84C]/50 bg-[#F7ECD2] text-[#7A5A12]" : "border-amber-300/25 bg-amber-400/10 text-amber-100"');
    expect(reserve).toContain("border-[#C9A84C]/40 bg-white/60 text-[#2A1E07]");
  });

  it("dark container/field/banner strings are byte-identical", () => {
    expect(reserve).toContain('"border-amber-300/25 bg-amber-400/10 text-amber-100"');
    expect(reserve).toContain('"border-white/15 bg-black/30 text-white placeholder:text-white/50"');
  });
});
