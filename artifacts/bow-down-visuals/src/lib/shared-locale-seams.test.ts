/**
 * Stack 200 Lane E1, item E-2 — the shared-lib locale remainder.
 *
 * Pins for the six seams the census found rendering shared-lib
 * English on every surface regardless of locale: the publishing
 * labels + split validator (lib/publishing-splits), the split role
 * words (lib/distribution roleLabel), the royalties loader's
 * fallback errors (lib/royalties-load), the brand-kit color-role
 * words (lib/brand-kit), the server stream-pack theme names/blurbs
 * (lib/stream-pack + the World mirror in lib/world/business-desks)
 * and the features registry literals (src/data/features).
 *
 * The contract per seam: with NO strings/translator the English
 * output is byte-identical to the pre-seam literals (every other
 * consumer unchanged); with one, the catalog words win. The new
 * catalog keys resolve in en to exactly those literals and exist,
 * English-verbatim (UNREVIEWED house practice), in all 10 catalogs.
 * PUBLISHING_COPY is deliberately NOT among them — it is
 * server-owned money-adjacent copy and stays the English source.
 */
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import {
  PUBLISHING_COPY,
  publishingStateLabel,
  writerSplitValidationError,
  writerStatusLabel,
} from "./publishing-splits";
import { roleLabel } from "./distribution";
import { loadRoyaltySources } from "./royalties-load";
import { brandKitColorRoleLabel } from "./brand-kit";
import { streamPackThemeBlurb, streamPackThemeName } from "./stream-pack";
import { streamPackThemeLabel } from "./world/business-desks";
import {
  FEATURE_CATEGORIES,
  SITE_FEATURES,
  featureCategoryBlurb,
  featureCategoryLabel,
  featureName,
  featureTagline,
} from "../data/features";

const LOCALES = ["en", "es", "fr", "de", "it", "pt", "ar", "hi", "ja", "ko"] as const;

function loadCatalog(locale: string): Record<string, unknown> {
  const raw = readFileSync(new URL(`../locales/${locale}.json`, import.meta.url), "utf8");
  return JSON.parse(raw) as Record<string, unknown>;
}

function resolveKey(catalog: Record<string, unknown>, key: string): unknown {
  return key.split(".").reduce<unknown>((acc, part) => {
    if (acc && typeof acc === "object") return (acc as Record<string, unknown>)[part];
    return undefined;
  }, catalog);
}

const CATALOGS = Object.fromEntries(LOCALES.map((l) => [l, loadCatalog(l)]));

/** A translator backed by the real en catalog, i18next-shaped:
 *  resolves the key, else the caller's defaultValue. */
function enT(key: string, opts?: Record<string, unknown>): string {
  const v = resolveKey(CATALOGS.en, key);
  if (typeof v === "string") {
    return v.replace(/\{\{(\w+)\}\}/g, (_, name: string) => String(opts?.[name] ?? ""));
  }
  return String(opts?.defaultValue ?? key);
}

/* ─── publishing-splits ───────────────────────────────────────────── */

describe("E-2 publishing seam — defaults are the pre-seam English, byte for byte", () => {
  it("state + writer labels", () => {
    expect(publishingStateLabel("confirmed")).toBe("All writers confirmed");
    expect(publishingStateLabel("awaiting_confirmations")).toBe("Awaiting writer confirmations");
    expect(publishingStateLabel("disputed")).toBe("Disputed — flagged for review (shares unchanged)");
    expect(publishingStateLabel("registered")).toBe("Registered");
    expect(publishingStateLabel("anything-else")).toBe("anything-else");
    expect(writerStatusLabel("confirmed")).toBe("Confirmed");
    expect(writerStatusLabel("disputed")).toBe("Disputed");
    expect(writerStatusLabel("pending")).toBe("Awaiting confirmation");
    expect(writerStatusLabel("unlinked")).toBe("Not on Bow Down Visuals");
    expect(writerStatusLabel("mystery")).toBe("mystery");
  });

  it("validator messages", () => {
    expect(writerSplitValidationError([])).toBe("Add at least one songwriter.");
    expect(writerSplitValidationError([{ name: "A", sharePct: 30 }])).toBe(
      "Songwriter shares must total 100% — yours total 30.00%.",
    );
    expect(writerSplitValidationError([{ name: "", sharePct: 100 }])).toBe("Each songwriter needs a name.");
    expect(writerSplitValidationError([{ name: "A", sharePct: 100.001 }])).toBe(
      "Each songwriter's share must be more than 0% and no more than 100%.",
    );
    expect(writerSplitValidationError([{ name: "A", sharePct: 33.333 }, { name: "B", sharePct: 66.667 }])).toBe(
      "Shares can have at most two decimal places.",
    );
    expect(writerSplitValidationError([{ name: "A", sharePct: 50 }, { name: "B", sharePct: 50 }])).toBeNull();
  });

  it("a strings table replaces every word", () => {
    const table = {
      stateConfirmed: "S-CONFIRMED",
      validationTotalMismatch: (total: string) => `S-TOTAL-${total}`,
    };
    expect(publishingStateLabel("confirmed", table)).toBe("S-CONFIRMED");
    expect(publishingStateLabel("registered", table)).toBe("Registered");
    expect(writerSplitValidationError([{ name: "A", sharePct: 30 }], table)).toBe("S-TOTAL-30.00");
  });

  it("PUBLISHING_COPY stays the server-owned English, untouched by the seam", () => {
    expect(PUBLISHING_COPY.collectionNotice).toBe(
      "Registered — collection activates when publishing administration is connected.",
    );
    expect(PUBLISHING_COPY.registryOnly).toContain("It does not collect or pay royalties");
    expect(resolveKey(CATALOGS.en, "publishingSplits.stateConfirmed")).toBe("All writers confirmed");
  });
});

/* ─── distribution roleLabel ──────────────────────────────────────── */

describe("E-2 roleLabel seam", () => {
  it("defaults: the four rail roles map, everything else keeps the caller's word", () => {
    expect(roleLabel("artist")).toBe("Artist");
    expect(roleLabel("Producer")).toBe("Producer");
    expect(roleLabel("writer")).toBe("Writer");
    expect(roleLabel("featured")).toBe("Featured");
    expect(roleLabel("songwriter")).toBe("songwriter");
    expect(roleLabel("manager")).toBe("manager");
    expect(roleLabel("")).toBe("Collaborator");
    expect(roleLabel(null)).toBe("Collaborator");
  });

  it("a strings table supplies the words, including the empty-role fallback", () => {
    expect(roleLabel("artist", { artist: "Artiste" })).toBe("Artiste");
    expect(roleLabel("", { collaborator: "Collab" })).toBe("Collab");
    expect(roleLabel("manager", { artist: "Artiste" })).toBe("manager");
  });
});

/* ─── royalties-load fallbacks ────────────────────────────────────── */

const failGet = (status: number, data: unknown = {}) =>
  async () => ({ res: { ok: false, status }, data }) as never;

describe("E-2 royalties loader seam", () => {
  it("default failure words are byte-identical to the pre-seam literals", async () => {
    const r = await loadRoyaltySources(failGet(503));
    expect(r.summaryError).toBe("Couldn't load your royalty summary (503).");
    expect(r.platformsError).toBe("Couldn't load your platform connections (503).");
    expect(r.payoutsError).toBe("Couldn't load your payouts (503).");
  });

  it("a server-sent error message still wins over the strings table", async () => {
    const r = await loadRoyaltySources(failGet(500, { error: "Royalty rail is down." }), {
      summaryFailed: (s) => `T-SUMMARY-${s}`,
    });
    expect(r.summaryError).toBe("Royalty rail is down.");
  });

  it("the strings table supplies the composed + plain fallback words", async () => {
    const table = {
      summaryFailed: (s: string) => `T-SUMMARY-${s}`,
      summaryFallback: "T-SUMMARY-PLAIN",
    };
    const composed = await loadRoyaltySources(failGet(500), table);
    expect(composed.summaryError).toBe("T-SUMMARY-500");
    const thrown = await loadRoyaltySources((async () => {
      throw new Error("");
    }) as never, table);
    expect(thrown.summaryError).toBe("T-SUMMARY-PLAIN");
  });
});

/* ─── brand-kit color roles ───────────────────────────────────────── */

describe("E-2 brand-kit color-role seam", () => {
  it("defaults are the display words the panel's CSS capitalize used to fake", () => {
    expect(brandKitColorRoleLabel("primary")).toBe("Primary");
    expect(brandKitColorRoleLabel("secondary")).toBe("Secondary");
    expect(brandKitColorRoleLabel("accent")).toBe("Accent");
    expect(brandKitColorRoleLabel("neutral")).toBe("Neutral");
    expect(brandKitColorRoleLabel("background")).toBe("Background");
    expect(brandKitColorRoleLabel("custom-role")).toBe("custom-role");
  });

  it("a strings table supplies the words", () => {
    expect(brandKitColorRoleLabel("primary", { primary: "Primaire" })).toBe("Primaire");
    expect(brandKitColorRoleLabel("accent", { primary: "Primaire" })).toBe("Accent");
  });
});

/* ─── stream-pack themes ──────────────────────────────────────────── */

describe("E-2 stream-pack theme seam", () => {
  it("without a translator the served/mirror strings render as-is", () => {
    expect(streamPackThemeName({ id: "gold-luxury", name: "Gold Luxury" })).toBe("Gold Luxury");
    expect(streamPackThemeBlurb({ id: "gold-luxury", blurb: "Black & gold." })).toBe("Black & gold.");
    expect(streamPackThemeLabel("neon-cyber")).toBe("Neon Cyber");
    expect(streamPackThemeLabel("nope")).toBeNull();
    expect(streamPackThemeLabel(null)).toBeNull();
  });

  it("with the catalog translator the catalog words win, keyed by theme id", () => {
    expect(streamPackThemeName({ id: "gold-luxury", name: "IGNORED" }, enT)).toBe("Gold Luxury");
    expect(streamPackThemeBlurb({ id: "arctic-frost", blurb: "IGNORED" }, enT)).toBe(
      "Ice blue & white. Clean and sharp.",
    );
    expect(streamPackThemeLabel("violet-noir", enT)).toBe("Violet Noir");
    const probe = (key: string) => key;
    expect(streamPackThemeName({ id: "x", name: "N" }, probe)).toBe("streamPack.theme.x.name");
  });

  it("the en catalog's theme words equal the SERVER catalog's, id by id", () => {
    const serverSrc = readFileSync(
      new URL("../../../api-server/src/routes/generate/stream-pack.ts", import.meta.url),
      "utf8",
    );
    const entries = [...serverSrc.matchAll(/id: "([\w-]+)",\s*\n\s*name: "([^"]+)",\s*\n\s*blurb: "([^"]+)"/g)];
    expect(entries.length).toBe(12);
    for (const [, id, name, blurb] of entries) {
      expect(resolveKey(CATALOGS.en, `streamPack.theme.${id}.name`)).toBe(name);
      expect(resolveKey(CATALOGS.en, `streamPack.theme.${id}.blurb`)).toBe(blurb);
    }
  });
});

/* ─── features registry ───────────────────────────────────────────── */

describe("E-2 features registry seam", () => {
  it("without a translator the registry literals render as-is", () => {
    const f = SITE_FEATURES[0]!;
    expect(featureName(f)).toBe(f.name);
    expect(featureTagline(f)).toBe(f.tagline);
    const c = FEATURE_CATEGORIES[0]!;
    expect(featureCategoryLabel(c)).toBe(c.label);
    expect(featureCategoryBlurb(c)).toBe(c.blurb);
  });

  it("the en catalog mirrors every registry literal, key by key", () => {
    expect(SITE_FEATURES.length).toBeGreaterThan(40);
    for (const f of SITE_FEATURES) {
      expect(resolveKey(CATALOGS.en, `features.registry.${f.key}.name`)).toBe(f.name);
      expect(resolveKey(CATALOGS.en, `features.registry.${f.key}.tagline`)).toBe(f.tagline);
      expect(featureName(f, enT)).toBe(f.name);
      expect(featureTagline(f, enT)).toBe(f.tagline);
    }
    for (const c of FEATURE_CATEGORIES) {
      expect(resolveKey(CATALOGS.en, `features.category.${c.key}.label`)).toBe(c.label);
      expect(resolveKey(CATALOGS.en, `features.category.${c.key}.blurb`)).toBe(c.blurb);
      expect(featureCategoryLabel(c, enT)).toBe(c.label);
      expect(featureCategoryBlurb(c, enT)).toBe(c.blurb);
    }
  });
});

/* ─── catalog presence: every new key, all 10 catalogs ────────────── */

describe("E-2 catalog presence — the new keys exist in all 10 catalogs, English-verbatim", () => {
  const newKeys: string[] = [
    ...[
      "stateConfirmed", "stateAwaitingConfirmations", "stateDisputed", "stateRegistered",
      "writerConfirmed", "writerDisputed", "writerPending", "writerUnlinked",
      "validationEmpty", "validationTooMany", "validationNameRequired", "validationShareNotNumber",
      "validationShareRange", "validationShareDecimals", "validationDuplicateAccount", "validationTotalMismatch",
    ].map((k) => `publishingSplits.${k}`),
    ...["roleArtist", "roleProducer", "roleWriter", "roleFeatured", "roleCollaborator"].map(
      (k) => `distribution.${k}`,
    ),
    ...[
      "loadSummaryFailed", "loadPlatformsFailed", "loadPayoutsFailed",
      "loadSummaryFallback", "loadPlatformsFallback", "loadPayoutsFallback",
    ].map((k) => `royalties.${k}`),
    ...["primary", "secondary", "accent", "neutral", "background"].map((k) => `brandingKit.colorRole.${k}`),
    ...["gold-luxury", "neon-cyber", "crimson-royal", "emerald-empire", "violet-noir", "arctic-frost", "desert-dune", "midnight-jazz", "rose-velvet", "obsidian-chrome"].flatMap(
      (id) => [`streamPack.theme.${id}.name`, `streamPack.theme.${id}.blurb`],
    ),
    "streamPack.catalogError",
    ...SITE_FEATURES.flatMap((f) => [`features.registry.${f.key}.name`, `features.registry.${f.key}.tagline`]),
    ...FEATURE_CATEGORIES.flatMap((c) => [`features.category.${c.key}.label`, `features.category.${c.key}.blurb`]),
  ];

  /* REVIEWED exemptions (Stack-50 Wave-4 C4-01) — SHRINK-ONLY in the
     PLACEHOLDER_KEYS sense: the blanket identical-to-en expectation
     shrinks by exactly the keys whose REVIEWED translations have
     landed (review method recorded in the C4-01 value pin below and
     in that commit's message). A key may join this list ONLY in the
     same commit that lands its reviewed translation in all 9 non-en
     catalogs and removes it from the W2 legit-identical allowlists;
     un-reviewed keys stay pinned identical to en. */
  const REVIEWED_EXEMPTIONS: string[] = [
    "features.registry.remix.name",
    "features.registry.remix.tagline",
  ];

  it("all present and non-empty everywhere, identical to en until reviewed translations land", () => {
    expect(newKeys.length).toBe(16 + 5 + 6 + 5 + 20 + 1 + SITE_FEATURES.length * 2 + FEATURE_CATEGORIES.length * 2);
    for (const key of newKeys) {
      const enValue = resolveKey(CATALOGS.en, key);
      expect(typeof enValue, `en ${key}`).toBe("string");
      expect((enValue as string).length, `en ${key}`).toBeGreaterThan(0);
      for (const locale of LOCALES) {
        const value = resolveKey(CATALOGS[locale], key);
        if (locale !== "en" && REVIEWED_EXEMPTIONS.includes(key)) {
          // Reviewed translation landed: present, non-empty, and a
          // real translation (no longer byte-identical to en).
          expect(typeof value, `${locale} ${key}`).toBe("string");
          expect((value as string).length, `${locale} ${key}`).toBeGreaterThan(0);
          expect(value, `${locale} ${key} reviewed`).not.toBe(enValue);
        } else {
          expect(value, `${locale} ${key}`).toBe(enValue);
        }
      }
    }
  });
});

/* ─── C4-01 REVIEWED value pins (Stack-50 Wave 4) ───────────────────
   The Tier-1 reviewed locale pass: the Wave-3 lane drafts for these
   five keys were reviewed value-by-value against the en meaning
   (reviewer: the landing lane, method per catalog in the C4-01
   commit message; the es remix tagline's Spanglish verb, the ja
   nav.linkGame fragment and the ko remix tagline's calque were
   corrected, the remaining drafts confirmed). These pins record the
   reviewed values byte-for-byte so a future lane does not re-draft
   or silently "fix" them back: changing one of these values is a
   new review, not an edit. */
describe("C4-01 reviewed values — remix registry pair + nav trio are REVIEWED", () => {
  const REVIEWED_VALUES: Record<string, Record<string, string>> = {
    ar: {
      "features.registry.remix.name": "اتجاهات الريمكس",
      "features.registry.remix.tagline": "أعد مزج الحركات والأنماط الرائجة مع شخصيتك",
      "nav.remix": "اتجاهات الريمكس",
      "nav.freeTools": "أدوات مجانية",
      "nav.linkGame": "ربط Crownfall Run",
    },
    de: {
      "features.registry.remix.name": "Remix-Trends",
      "features.registry.remix.tagline": "Remixe angesagte Bewegungen und Styles mit deiner Figur",
      "nav.remix": "Remix-Trends",
      "nav.freeTools": "Kostenlose Tools",
      "nav.linkGame": "Crownfall Run verknüpfen",
    },
    es: {
      "features.registry.remix.name": "Tendencias Remix",
      "features.registry.remix.tagline": "Remezcla los movimientos y estilos en tendencia con tu personaje",
      "nav.remix": "Tendencias Remix",
      "nav.freeTools": "Herramientas Gratuitas",
      "nav.linkGame": "Vincular Crownfall Run",
    },
    fr: {
      "features.registry.remix.name": "Tendances Remix",
      "features.registry.remix.tagline": "Remixez les mouvements et styles tendance avec votre personnage",
      "nav.remix": "Tendances Remix",
      "nav.freeTools": "Outils Gratuits",
      "nav.linkGame": "Lier Crownfall Run",
    },
    hi: {
      "features.registry.remix.name": "रीमिक्स ट्रेंड्स",
      "features.registry.remix.tagline": "अपने किरदार के साथ ट्रेंडिंग मोशन और स्टाइल को रीमिक्स करें",
      "nav.remix": "रीमिक्स ट्रेंड्स",
      "nav.freeTools": "मुफ़्त टूल्स",
      "nav.linkGame": "Crownfall Run लिंक करें",
    },
    it: {
      "features.registry.remix.name": "Tendenze Remix",
      "features.registry.remix.tagline": "Remixa movimenti e stili di tendenza con il tuo personaggio",
      "nav.remix": "Tendenze Remix",
      "nav.freeTools": "Strumenti Gratuiti",
      "nav.linkGame": "Collega Crownfall Run",
    },
    ja: {
      "features.registry.remix.name": "リミックストレンド",
      "features.registry.remix.tagline": "トレンドのモーションとスタイルをあなたのキャラクターでリミックス",
      "nav.remix": "リミックストレンド",
      "nav.freeTools": "無料ツール",
      "nav.linkGame": "Crownfall Runをリンクする",
    },
    ko: {
      "features.registry.remix.name": "리믹스 트렌드",
      "features.registry.remix.tagline": "유행 중인 모션과 스타일을 내 캐릭터로 리믹스하세요",
      "nav.remix": "리믹스 트렌드",
      "nav.freeTools": "무료 도구",
      "nav.linkGame": "Crownfall Run 연결하기",
    },
    pt: {
      "features.registry.remix.name": "Tendências Remix",
      "features.registry.remix.tagline": "Remixe movimentos e estilos em alta com seu personagem",
      "nav.remix": "Tendências Remix",
      "nav.freeTools": "Ferramentas Gratuitas",
      "nav.linkGame": "Vincular Crownfall Run",
    },
  };

  it("every non-en catalog carries exactly the reviewed value for all five keys", () => {
    for (const [locale, pins] of Object.entries(REVIEWED_VALUES)) {
      for (const [key, reviewed] of Object.entries(pins)) {
        expect(resolveKey(CATALOGS[locale], key), `${locale} ${key}`).toBe(reviewed);
      }
    }
  });

  it("the en source of the five keys is unchanged", () => {
    expect(resolveKey(CATALOGS.en, "features.registry.remix.name")).toBe("Remix Trends");
    expect(resolveKey(CATALOGS.en, "features.registry.remix.tagline")).toBe(
      "Remix trending motions & styles with your character",
    );
    expect(resolveKey(CATALOGS.en, "nav.remix")).toBe("Remix Trends");
    expect(resolveKey(CATALOGS.en, "nav.freeTools")).toBe("Free Tools");
    expect(resolveKey(CATALOGS.en, "nav.linkGame")).toBe("Link Crownfall Run");
  });
});

/* ─── consumer wiring pins ────────────────────────────────────────── */

describe("E-2 consumer wiring — the surfaces pass their catalog words into the seams", () => {
  const read = (rel: string) => readFileSync(new URL(rel, import.meta.url), "utf8");

  it("the publishing + splits surfaces build the strings tables", () => {
    const panel = read("../components/coach/PublishingSplitsPanel.tsx");
    expect(panel).toContain('t("publishingSplits.stateConfirmed")');
    expect(panel).toContain("publishingStateLabel(item.state, publishingStrings)");
    expect(panel).toContain("writerStatusLabel(w.confirmation_status, publishingStrings)");
    const world = read("../components/world/native/CoachMoneySubViews.tsx");
    expect(world).toContain("publishingStringsFrom(t)");
    expect(world).toContain("roleStringsFrom(t)");
    expect(world).toContain("royaltiesLoadStringsFrom(t)");
  });

  it("the role surfaces pass roleStrings into roleLabel", () => {
    for (const rel of [
      "../components/coach/SplitsOverview.tsx",
      "../components/world/native/ReleaseDesk.tsx",
      "../pages/distribute.tsx",
      "../pages/splits-agreement.tsx",
    ]) {
      const src = read(rel);
      expect(src, rel).toContain('t("distribution.roleArtist")');
      expect(src, rel).toMatch(/roleLabel\([\s\S]{0,40}roleStrings\)/);
    }
    const tracker = read("../components/coach/RoyaltyTrackerPanel.tsx");
    expect(tracker).toContain('t("royalties.loadSummaryFailed"');
  });

  it("brand-kit, stream-pack and features surfaces resolve through the helpers", () => {
    expect(read("../components/branding/BrandKitPanel.tsx")).toContain("brandKitColorRoleLabel(r, brandKitRoleStrings)");
    const page = read("../pages/stream-pack.tsx");
    expect(page).toContain("streamPackThemeName(theme, t)");
    expect(page).toContain("streamPackThemeBlurb(theme, t)");
    expect(read("../components/world/native/BusinessDesks.tsx")).toContain("streamPackThemeLabel(asset.themeId, t)");
    const features = read("../pages/features.tsx");
    expect(features).toContain("featureName(f, t)");
    expect(features).toContain("featureTagline(f, t)");
    expect(features).toContain("featureCategoryLabel(cat, t)");
    expect(read("../pages/promote.tsx")).toContain("featureName(f, t)");
  });
});
