#!/usr/bin/env node
/* ─── Operator knowledge generator — Cloud Operator Phase 1 ────────────────
   Builds src/lib/operator-knowledge.json, the feature knowledge base the
   Thy Cheat Code chat (routes/chat.ts) answers from.

   EVERYTHING in the output is derived from the codebase's own sources of
   truth — nothing is hand-typed feature copy:

     routes/paths/components .. artifacts/bow-down-visuals/src/App.tsx
     access (public / locked) .. src/lib/public-routes.ts ROUTE_MATRIX
     display names + sections .. src/components/layout/app-sidebar.tsx
                                 (labels resolved through src/locales/en.json)
     desk modules + handoffs ... src/lib/desks.ts (Visual Vibes registry)
     page guides ............... src/guides/*.ts (route + pageName)
     descriptions .............. en.json page namespaces (prose fields only,
                                 with the namespace recorded as provenance);
                                 a deepening pass then covers features still
                                 description-less from other designated prose
                                 only — expanded en.json namespace fields,
                                 the page's own usePageTitle meta text,
                                 data/features.ts SITE_FEATURES taglines, and
                                 page-file DESCRIPTION constants. Page JSX
                                 strings are never quoted (see
                                 deepenDescription). A final reviewed-prose
                                 pass (REVIEWED_PROSE, Phase 1 completion)
                                 then replaces the thin extracted copy with
                                 hand-written full descriptions grounded in
                                 each feature's own code, marked as reviewed
                                 in the entry's descriptionSource.
     prices .................... src/lib/credit-costs.ts CREDIT_COSTS — the
                                 frontend registry that records server charges
                                 (cross-checked against server-side *_COST
                                 constants; disagreements print as warnings).
                                 Two reviewed link tables cover what the
                                 page scan cannot reach: FEATURE_PRICE_LINKS
                                 (registry rails behind multi-hop callers)
                                 and TIERED_PRICE_LINKS (duration-tiered
                                 rails, below). Docked surfaces — tabs,
                                 panels, and modes with no route of their
                                 own — are declared in DOCKED_FEATURES with
                                 their facts extracted the same way. Where
                                 an audit ever proves the registry misrecords
                                 a rail, SERVER_PRICE_OVERRIDES takes the
                                 price from the rail itself and generation
                                 verifies the override still holds (see the
                                 table — it stands empty since the Stack-25
                                 registry correction brought CREDIT_COSTS
                                 back into agreement with every rail).
     credit packs ................ src/routes/stripe-payments.ts PACK_MAP
     takeover offers ............. lib/db/src/schema/spotlight.ts
                                 SPOTLIGHT_OFFER + loading-screen.ts
                                 LOADING_SCREEN_OFFER — the exact objects
                                 GET /api/spotlight/offer and
                                 GET /api/loading-screen/offer serve
                                 (dollar-priced advertising placements;
                                 the only dollar prices in the base)
     route-file endpoints ...... ROUTE_FILE_FEATURE_LINKS — whole server
                                 route files harvested directly (their
                                 router.* registrations), so an endpoint
                                 family whose calling surface sits past
                                 the page scan's one hop is never invisible
                                 to the operator (the B-08 mechanism;
                                 its sole entry retired with the Export
                                 Doctor's removal — the table stands
                                 empty until the next such family).
     server-surface census ..... EVERY mounted server route file
                                 (routes/index.ts imports + mounts, each
                                 file's router.* registrations), emitted
                                 as kb.serverSurface: per family, its
                                 endpoint count, how many endpoints some
                                 feature carries, and the unseen remainder
                                 by name. A family with NO feature-visible
                                 endpoint must be classified in
                                 SERVER_FAMILY_CLASSIFICATIONS (surface +
                                 reason) or generation throws — the
                                 board-#36 widening (stack800 lane 9):
                                 the page scan alone left whole endpoint
                                 families (the generate/* tool rails, the
                                 live-* rails, …) invisible to the
                                 operator; the census names every family
                                 so none can go invisible silently again.
                                 The coverage test re-derives the census
                                 from the server sources independently.
     duration-tiered prices .... src/routes/generate/music-audio.ts
                                 SONG_PRICE_TIERS — the table the charging
                                 function creditCostForLength derives from;
                                 and src/lib/lip-sync-jobs.ts
                                 LIP_SYNC_PRICE_TIERS — the table
                                 lipSyncChargeForDurationSec derives from
                                 (300 VB ≤ 50s, 600 VB for 50–60s).
                                 The CREDIT_COSTS registry records only the
                                 first tier's flat figure for the endpoint,
                                 so the tiers ride the price entry as
                                 `tiers` (see TIERED_PRICE_LINKS).

   The only hand-kept data in THIS file is classification, mirroring how
   public-routes.ts keeps ROUTE_MATRIX: STAGE_RULES (which journey stage a
   route belongs to, for routes the sidebar doesn't list), EXCLUSIONS
   (every route / page file deliberately left out of the knowledge base,
   with the reason), the price link tables, and DOCKED_FEATURES (tab /
   panel / mode surfaces with no route of their own — identity, door,
   host, and fact sources; the prose-less members carry a reviewed
   literal description, marked as such in the entry's descriptionSource).
   The coverage test (src/lib/__tests__/
   operator-knowledge.test.ts) re-derives the route + page-file sets and
   fails if anything is neither in the knowledge base nor excluded here.

   Run:  node scripts/generate-operator-knowledge.mjs
   (from artifacts/api-server; re-run whenever features or prices change)
   ───────────────────────────────────────────────────────────────────────── */

import { readFileSync, writeFileSync, readdirSync, statSync, existsSync } from "node:fs";
import { execFileSync } from "node:child_process";
import path from "node:path";
import { fileURLToPath } from "node:url";

const SCRIPT_DIR = path.dirname(fileURLToPath(import.meta.url));
const API_DIR = path.resolve(SCRIPT_DIR, "..");
const REPO_ROOT = path.resolve(API_DIR, "..", "..");
const FE_SRC = path.join(REPO_ROOT, "artifacts", "bow-down-visuals", "src");
const API_SRC = path.join(API_DIR, "src");
const OUT_FILE = path.join(API_SRC, "lib", "operator-knowledge.json");

const read = (p) => readFileSync(p, "utf8");
const rel = (p) => path.relative(REPO_ROOT, p).split(path.sep).join("/");

/* ═══ Reviewed classification data ════════════════════════════════════════ */

/** Sidebar section titleKey → journey stage. */
const SECTION_STAGE = {
  "nav.myStudio": "studio",
  "nav.create": "create",
  "nav.branding": "brand",
  "nav.promote": "promote",
  "nav.social": "social",
  "nav.getPaid": "money",
};

/** The money journey, in order. Handoffs walk this chain. */
export const JOURNEY = ["create", "brand", "promote", "money"];

/** Canonical entry point per journey stage (used for next-step handoffs
    when a feature has no desk-level handoff of its own). */
const STAGE_ENTRY = {
  create: { label: "Create", path: "/create" },
  brand: { label: "Branding Kit", path: "/branding-kit" },
  promote: { label: "Promote", path: "/promote" },
  money: { label: "Monetization Coach", path: "/coach" },
};

/** Stage for routes the sidebar does not list, by first path segment.
    Reviewed by hand against the full route table — keep in sync. */
const SEGMENT_STAGE = {
  "": "studio",
  world: "world",
  admin: "admin",
  login: "account",
  signup: "account",
  "qr-login": "account",
  "reset-password": "account",
  "beta-access": "account",
  waitlist: "account",
  terms: "account",
  privacy: "account",
  "refund-policy": "account",
  copyright: "account",
  contact: "account",
  settings: "account",
  account: "account",
  pricing: "money",
  "creator-pricing": "money",
  credits: "money",
  "credit-history": "money",
  earnings: "money",
  coach: "money",
  "brand-deals": "money",
  distribute: "money",
  royalties: "money",
  memberships: "money",
  tips: "money",
  "get-paid": "money",
  create: "create",
  hub: "create",
  "my-projects": "create",
  "video-editor": "create",
  "audio-studio": "create",
  "thumbnail-studio": "create",
  "cover-art": "create",
  "caption-styler": "create",
  hooks: "create",
  books: "create",
  podcast: "create",
  "ai-audio": "create",
  songs: "create",
  song: "create",
  beats: "create",
  "beat-maker": "create",
  library: "studio",
  dashboard: "studio",
  "choose-artist": "studio",
  "artist-setup": "brand",
  "artist-vault": "brand",
  "branding-kit": "brand",
  "brand-kit": "brand",
  "link-in-bio": "brand",
  bio: "brand",
  "press-kit": "brand",
  promote: "promote",
  scheduler: "promote",
  "social-accounts": "promote",
  campaigns: "promote",
  ugc: "promote",
  home: "social",
  community: "social",
  groups: "social",
  messages: "social",
  explore: "social",
  friends: "social",
  collabs: "social",
  notifications: "social",
  live: "social",
  "go-live": "social",
  contests: "social",
  events: "social",
  arcade: "social",
  charts: "discover",
  shorts: "discover",
  templates: "discover",
  tools: "discover",
  for: "discover",
  genres: "discover",
  marketplace: "discover",
  shops: "discover",
  storefronts: "discover",
  shop: "discover",
  store: "discover",
  artist: "discover",
  track: "discover",
  watch: "discover",
  playlist: "discover",
  premiere: "discover",
  press: "discover",
  extension: "studio",
  download: "studio",
  guides: "studio",
  academy: "studio",
  review: "account",
  "sync-one-sheet": "account",
};

/** Routes / page files deliberately NOT in the knowledge base, each with
    the reason. The coverage test fails on anything unlisted here that is
    also missing from the knowledge base — no silent gaps. */
const EXCLUDED_ROUTES = {
  "*": "Catch-all 404 route — not a feature.",
};
const EXCLUDED_PAGE_FILES = {
  "artifacts/bow-down-visuals/src/pages/not-found.tsx":
    "The 404 page — rendered by the catch-all route (component={NotFound}); not a feature.",
  "artifacts/bow-down-visuals/src/pages/songs/albums-section.tsx":
    "Section component imported by the legacy songs page (pages/songs.tsx); not a route of its own.",
  "artifacts/bow-down-visuals/src/pages/songs/dj-set-prep.tsx":
    "Tab panel component (the DJ Sets tab) imported by the songs library page (pages/songs.tsx); not a route of its own.",
  // Every other unrouted page file is expected to be a legacy standalone
  // page whose same-name route now redirects into a tabbed host — the
  // generator derives that reason from the redirect itself (see assembly).
  // A file that matches neither this map nor a redirecting same-name route
  // is reported UNREVIEWED and fails the coverage test until classified.
};

/** The two paid takeover offers. They are NOT routed pages — they are
    advertising placements sold by inquiry — so no route-table row exists
    for the generator to discover. This table is CLASSIFICATION only
    (which constant backs which offer, where its inquiry door lives);
    every fact the knowledge entry states — name, dollar price, duration,
    surfaces, specs — is EXTRACTED from the *_OFFER constant in lib/db,
    the exact object the offer endpoint serves. The door is verified
    against the Charts page at generation time (the For Brands tab must
    still mount the offer's inquiry modal under its testid) and the route
    file must still serve the constant at the offer endpoint — if either
    stops being true the generator throws rather than emitting stale
    knowledge, and the coverage test pins the entries independently. */
const TAKEOVER_OFFERS = [
  {
    id: "spotlight-takeover",
    constant: "SPOTLIGHT_OFFER",
    schemaFile: "lib/db/src/schema/spotlight.ts",
    routeFile: "spotlight.ts",
    offerRoute: "/spotlight/offer",
    inquireRoute: "/spotlight/inquire",
    modal: "SpotlightModal",
    chartsTestid: "brand-takeover-spotlight",
    doorPath: "/charts",
    doorLabel: "Charts — For Brands tab",
    stage: "promote",
  },
  {
    id: "loading-screen-takeover",
    constant: "LOADING_SCREEN_OFFER",
    schemaFile: "lib/db/src/schema/loading-screen.ts",
    routeFile: "loading-screen.ts",
    offerRoute: "/loading-screen/offer",
    inquireRoute: "/loading-screen/inquire",
    modal: "LoadingScreenModal",
    chartsTestid: "brand-takeover-loading",
    doorPath: "/charts",
    doorLabel: "Charts — For Brands tab",
    stage: "promote",
  },
];
const TAKEOVER_CHARTS_FILE = "artifacts/bow-down-visuals/src/pages/discovery/charts.tsx";

/* ═══ Extractors ══════════════════════════════════════════════════════════ */

function walk(dir, exts, out = []) {
  for (const name of readdirSync(dir)) {
    const p = path.join(dir, name);
    if (statSync(p).isDirectory()) walk(p, exts, out);
    else if (exts.some((e) => name.endsWith(e))) out.push(p);
  }
  return out;
}

/** App.tsx: component→page-file imports and the route table. */
function extractApp() {
  const appPath = path.join(FE_SRC, "App.tsx");
  const src = read(appPath);
  const pageImport = new Map(); // component name -> repo-rel page file
  const importRe = /import\s+(?:\{\s*)?([A-Z][A-Za-z0-9]*)(?:\s*\})?\s+from\s+"(@\/pages\/[^"]+)"/g;
  let m;
  while ((m = importRe.exec(src))) {
    const file = m[2].replace("@/", "artifacts/bow-down-visuals/src/");
    pageImport.set(m[1], file);
  }
  /* Stack-28 regen note: the SEO slug components are lazy-loaded through
     a named-export adapter — import("…").then((m) => ({ default: m.X }))
     — which the plain form of this pattern missed, silently dropping
     component/pageFile for all 20 slug routes and orphaning the three
     seo page files as UNREVIEWED. The optional .then(…) arm covers it. */
  const lazyRe = /const\s+([A-Z][A-Za-z0-9]*)\s*=\s*(?:lazy|lazyWithRetry)\(\(\)\s*=>\s*import\("(@\/pages\/[^"]+)"\)(?:\.then\([\s\S]*?\))?\)/g;
  while ((m = lazyRe.exec(src))) {
    pageImport.set(m[1], m[2].replace("@/", "artifacts/bow-down-visuals/src/"));
  }

  /* Local wrapper components defined in App.tsx (e.g. BrandDealsRoute)
     render exactly one page component — resolve through them. */
  const wrapperMap = new Map();
  const wrapRe = /function\s+([A-Z][A-Za-z0-9]*)\s*\([^)]*\)\s*\{([\s\S]{0,1200}?)\n\}/g;
  while ((m = wrapRe.exec(src))) {
    const tags = [...m[2].matchAll(/<([A-Z][A-Za-z0-9]*)\b/g)].map((t) => t[1]);
    const target = tags.find((t) => pageImport.has(t));
    if (target) wrapperMap.set(m[1], target);
  }

  const routes = [];
  const routeRe = /<Route\b([\s\S]*?)(?:<\/Route>|\/>)/g;
  while ((m = routeRe.exec(src))) {
    const block = m[1];
    const pathM = block.match(/path="([^"]+)"/);
    const compAttrM = block.match(/component=\{([A-Za-z0-9]+)\}/);
    const redirectM = block.match(/(?:Redirect|CreateRedirect|QueryPreservingRedirect)[^>]*?to="([^"]+)"/);
    let component = null;
    if (compAttrM) component = compAttrM[1];
    else {
      const tags = [...block.matchAll(/<([A-Z][A-Za-z0-9]*)\b/g)].map((t) => t[1]);
      component = tags.find((t) => pageImport.has(t)) ?? tags.map((t) => wrapperMap.get(t)).find(Boolean) ?? null;
    }
    routes.push({
      path: pathM ? pathM[1] : "*",
      component,
      redirectTo: redirectM ? redirectM[1] : null,
    });
  }
  return { routes, pageImport };
}

/** public-routes.ts: ROUTE_MATRIX dispositions + the public allowlist. */
function extractRouteMatrix() {
  const src = read(path.join(FE_SRC, "lib", "public-routes.ts"));
  const matrix = new Map();
  const startIdx = src.indexOf("export const ROUTE_MATRIX");
  const bodyM = startIdx >= 0 ? src.slice(startIdx).match(/=\s*\[([\s\S]*?)\n\];/) : null;
  if (bodyM) {
    const entryRe = /\{\s*path:\s*"([^"]+)",\s*disposition:\s*"([^"]+)"(?:,\s*redirectTo:\s*"([^"]+)")?/g;
    let m;
    while ((m = entryRe.exec(bodyM[1]))) {
      matrix.set(m[1], { disposition: m[2], redirectTo: m[3] ?? null });
    }
  }
  return matrix;
}

/** app-sidebar.tsx SECTIONS: href -> { labelKey, section titleKey }. */
function extractSidebar(en) {
  const src = read(path.join(FE_SRC, "components", "layout", "app-sidebar.tsx"));
  const start = src.indexOf("const SECTIONS");
  const body = start >= 0 ? src.slice(start, src.indexOf("\n];", start)) : "";
  const byPath = new Map();
  let section = null;
  const lineRe = /titleKey:\s*"([^"]+)"|\{\s*href:\s*"([^"]+)",\s*labelKey:\s*"([^"]+)"/g;
  let m;
  while ((m = lineRe.exec(body))) {
    if (m[1]) section = m[1];
    else if (m[2] && section) {
      const label = en.nav?.[m[3].replace("nav.", "")];
      const base = m[2].split("?")[0];
      const existing = byPath.get(base);
      // First write wins; a queryless href beats a ?panel= deep link that
      // merely shares the base path (e.g. /create vs /create?panel=song).
      if (!existing || (existing.href.includes("?") && !m[2].includes("?"))) {
        byPath.set(base, {
          labelKey: m[3],
          name: typeof label === "string" ? label : null,
          section,
          href: m[2],
        });
      }
    }
  }
  return byPath;
}

/** lib/desks.ts: the Visual Vibes desk registry. */
function extractDesks() {
  const src = read(path.join(FE_SRC, "lib", "desks.ts"));
  const desks = [];
  const deskRe = /\{\s*key:\s*"(\w+)",\s*name:\s*"([^"]+)",\s*blurb:\s*"([^"]+)",\s*route:\s*"([^"]+)"/g;
  let m;
  while ((m = deskRe.exec(src))) {
    desks.push({ key: m[1], name: m[2], blurb: m[3], route: m[4], modules: [] });
  }
  const modRe = /m\("(\w+)",\s*"([^"]+)",\s*"([^"]+)",\s*"([^"]+)",\s*\[([^\]]*)\],\s*\[([^\]]*)\]\)/g;
  const kinds = (s) => [...s.matchAll(/"([^"]+)"/g)].map((x) => x[1]);
  while ((m = modRe.exec(src))) {
    const desk = desks.find((d) => d.key === m[1]);
    const mod = { key: m[2], label: m[3], route: m[4], accepts: kinds(m[5]), produces: kinds(m[6]) };
    if (desk) desk.modules.push(mod);
  }
  return desks;
}

/** src/guides/*.ts: page guides (route + pageName). */
function extractGuides() {
  const dir = path.join(FE_SRC, "guides");
  const guides = [];
  for (const file of readdirSync(dir)) {
    if (!file.endsWith(".ts") || file === "index.ts" || file === "types.ts") continue;
    const src = read(path.join(dir, file));
    const routeM = src.match(/route:\s*"([^"]+)"/);
    const nameM = src.match(/pageName:\s*"([^"]+)"/);
    const summaryM = src.match(/summary:\s*\n?\s*"([^"]{25,400})"/);
    if (routeM && nameM) {
      guides.push({ route: routeM[1], pageName: nameM[1], summary: summaryM ? summaryM[1] : null, file: `guides/${file}` });
    }
  }
  return guides;
}

/** lib/credit-costs.ts CREDIT_COSTS: endpoint -> { cost, feature }. */
function extractCreditCosts() {
  const src = read(path.join(FE_SRC, "lib", "credit-costs.ts"));
  const entries = new Map();
  const re = /"(\/api\/[^"]+)":\s*\{\s*cost:\s*(\d+),\s*feature:\s*"([^"]+)"/g;
  let m;
  while ((m = re.exec(src))) entries.set(m[1], { cost: Number(m[2]), feature: m[3] });
  return entries;
}

/** routes/stripe-payments.ts PACK_MAP: credit packs. */
function extractPacks() {
  const src = read(path.join(API_SRC, "routes", "stripe-payments.ts"));
  const packs = [];
  const re = /"(\d+)":\s*\{\s*envKey:\s*"[^"]+",\s*credits:\s*(\d+),\s*label:\s*"([^"]+)"/g;
  let m;
  while ((m = re.exec(src))) {
    packs.push({ credits: Number(m[2]), label: m[3], source: "artifacts/api-server/src/routes/stripe-payments.ts PACK_MAP" });
  }
  return packs;
}

/** One *_OFFER constant object literal in a lib/db schema file: the exact
    object the matching GET /api/.../offer endpoint serves. Parses the
    literal's own fields — a field that stops parsing fails the whole
    generation loudly; the knowledge base never guesses an offer. */
function extractOfferConstant(src, constantName, fileLabel) {
  const start = src.indexOf(`export const ${constantName}`);
  if (start < 0) throw new Error(`takeover offers: ${constantName} not found in ${fileLabel}`);
  const open = src.indexOf("{", start);
  const close = src.indexOf("} as const;", start);
  if (open < 0 || close < 0 || close < open) {
    throw new Error(`takeover offers: ${constantName} in ${fileLabel} is not a plain object literal ending "} as const;"`);
  }
  const body = src.slice(open, close);
  const strField = (key) => body.match(new RegExp(`${key}:\\s*"([^"]+)"`))?.[1] ?? null;
  const numField = (key) => {
    const v = body.match(new RegExp(`${key}:\\s*(\\d+)`))?.[1];
    return v ? Number(v) : null;
  };
  const arrField = (key) => {
    const m = body.match(new RegExp(`${key}:\\s*\\[([\\s\\S]*?)\\]`));
    return m ? [...m[1].matchAll(/"([^"]*)"/g)].map((x) => x[1]) : null;
  };
  const offer = {
    name: strField("name"),
    priceDollars: numField("priceDollars"),
    durationDays: numField("durationDays"),
    surfaces: arrField("surfaces"),
    specs: arrField("specs"),
  };
  if (!offer.name || offer.priceDollars == null || offer.durationDays == null || !offer.surfaces?.length || !offer.specs?.length) {
    throw new Error(`takeover offers: ${constantName} in ${fileLabel} did not parse completely (${JSON.stringify(offer)})`);
  }
  return offer;
}

/** The two takeover offers, end to end: constant facts from lib/db, the
    serving route verified to carry that constant at the offer + inquiry
    endpoints, and the booking door verified against the Charts page
    (For Brands tab still mounting the inquiry modal). Any drift throws —
    a stale takeover entry is worse than a failed generation. */
function extractTakeoverOffers() {
  const chartsSrc = read(path.join(REPO_ROOT, TAKEOVER_CHARTS_FILE));
  return TAKEOVER_OFFERS.map((spec) => {
    const offer = extractOfferConstant(read(path.join(REPO_ROOT, spec.schemaFile)), spec.constant, spec.schemaFile);
    const routeSrc = read(path.join(API_SRC, "routes", spec.routeFile));
    for (const needle of [spec.constant, `"${spec.offerRoute}"`, `"${spec.inquireRoute}"`]) {
      if (!routeSrc.includes(needle)) {
        throw new Error(`takeover offers: routes/${spec.routeFile} no longer serves ${spec.constant} at ${spec.offerRoute} (missing ${needle})`);
      }
    }
    for (const needle of [`components/${spec.modal}`, `data-testid="${spec.chartsTestid}"`]) {
      if (!chartsSrc.includes(needle)) {
        throw new Error(`takeover offers: the ${spec.doorLabel} door no longer mounts ${spec.modal} (missing ${needle} in ${TAKEOVER_CHARTS_FILE})`);
      }
    }
    return { spec, offer };
  });
}

/** A duration-tier price table exported from a server route file —
    the exact table the charging function derives from. Parses the
    literal's own rows ({ maxLengthMs, cost }); anything unparseable,
    incomplete, or non-ascending fails the whole generation loudly —
    the knowledge base never guesses a tier. Returns the tiers as
    [{ upToSeconds, vb }] ascending by length. */
function extractPriceTiers(src, constantName, fileLabel) {
  const start = src.indexOf(`export const ${constantName}`);
  if (start < 0) throw new Error(`tiered prices: ${constantName} not found in ${fileLabel}`);
  const open = src.indexOf("[", start);
  const close = src.indexOf("] as const;", start);
  if (open < 0 || close < 0 || close < open) {
    throw new Error(`tiered prices: ${constantName} in ${fileLabel} is not a plain array literal ending "] as const;"`);
  }
  const body = src.slice(open, close);
  const tiers = [...body.matchAll(/\{\s*maxLengthMs:\s*([\d_]+),\s*cost:\s*([\d_]+)\s*\}/g)].map((m) => ({
    upToSeconds: Number(m[1].replace(/_/g, "")) / 1000,
    vb: Number(m[2].replace(/_/g, "")),
  }));
  if (tiers.length < 2) {
    throw new Error(`tiered prices: ${constantName} in ${fileLabel} parsed only ${tiers.length} tier(s) — expected the full duration table`);
  }
  for (let i = 1; i < tiers.length; i++) {
    if (tiers[i].upToSeconds <= tiers[i - 1].upToSeconds || tiers[i].vb <= tiers[i - 1].vb) {
      throw new Error(`tiered prices: ${constantName} in ${fileLabel} is not ascending in length and price`);
    }
  }
  return tiers;
}

/** Server-side *_COST / *_CREDITS constants (cross-check source). Three
    declaration forms are read: the plain literal (`= 400`), the
    env-overridable default (`= Number(process.env["X"]) || 400`), and
    the nullish-env form (`= Number(process.env["X"] ?? 1) || 1`) —
    the value extracted is the DEFAULT the code charges with no env
    override, which is what the registry records. A constant declared
    any other way parses to nothing, its cross-check reads "no value",
    and the coverage test fails loudly rather than letting the link
    pass silently. */
function extractServerCostConstants() {
  const found = [];
  for (const file of walk(API_SRC, [".ts"])) {
    if (file.includes("__tests__") || file.endsWith(".test.ts")) continue;
    const src = read(file);
    const re = /(?:export\s+)?const\s+([A-Z][A-Z0-9_]*(?:_COST|_CREDITS))\s*(?::\s*number)?\s*=\s*(?:Number\(process\.env\[["'][A-Z0-9_]+["']\](?:\s*\?\?\s*\d+)?\)\s*\|\|\s*)?(\d+)\b/g;
    let m;
    while ((m = re.exec(src))) found.push({ constant: m[1], value: Number(m[2]), file: rel(file) });
  }
  return found;
}

/** Every route one server route file registers: its router.get /
    post / put / patch / delete path literals, comments stripped (so
    doc examples never register as routes), route parameters
    normalized to :param like the page scan's literals. Returns the
    sorted, de-duplicated route paths (WITHOUT the /api prefix — the
    caller owns the mount). A file that registers nothing parses to
    an empty list and the harvest pass throws on it: a route file
    that silently changed shape must fail generation, not emit an
    emptied family. */
function extractRouteFileEndpoints(rawSrc) {
  const src = stripComments(rawSrc);
  const out = new Set();
  const re = /\brouter\.(?:get|post|put|patch|delete)\(\s*"([^"]+)"/g;
  let m;
  while ((m = re.exec(src))) {
    const p = m[1].replace(/\/+$/, "");
    if (p.length > 1) out.add(normParams(p));
  }
  return [...out].sort();
}

/** ─── Server-surface census (stack800 lane 9 — board #36) ────────────────
    Derives EVERY mounted API family from the server's own wiring:
    routes/index.ts imports + mounts (with their prefixes) and each
    route file's registrations on any *Router receiver in the file
    (routes/embed.ts registers its API twin as embedApiRouter; its page
    twin registers the same paths for the chrome-less pages, deduped by
    the path set). An endpoint is VISIBLE when some feature's endpoint
    list carries it (param names normalized away — the registry and
    the rails name parameters differently). Every family is emitted
    with its unseen remainder BY NAME; a family with nothing visible
    must carry a SERVER_FAMILY_CLASSIFICATIONS entry or this throws,
    and a classification whose family turned visible (or unmounted)
    throws as stale. The census is the operator's guarantee that no
    endpoint family is invisible: partial families still publish their
    unseen endpoints here even though their features carry the rest. */
function buildServerSurface(features) {
  /* Raw reads, no comment-stripping: a registration is a registration,
     and the coverage test re-derives the census with the same plain
     scan, so the two can never disagree about a commented-out line. */
  const indexSrc = read(path.join(API_SRC, "routes", "index.ts"));
  const imports = new Map();
  for (const m of indexSrc.matchAll(/import\s+(?:\{\s*)?([A-Za-z0-9_]+)(?:\s*\})?\s+from\s+"(\.\/[^"]+)"/g)) {
    imports.set(m[1], m[2]);
  }
  const visible = new Set();
  for (const f of features) {
    for (const e of f.endpoints) visible.add(normParams(e.split("?")[0]));
  }
  const regRe = /\b\w*[Rr]outer\.(?:get|post|put|patch|delete|all)\(\s*"([^"]+)"/g;
  const byFile = new Map();
  for (const m of indexSrc.matchAll(/router\.use\(\s*(?:"([^"]+)"\s*,\s*)?([A-Za-z0-9_]+)\s*\)/g)) {
    const prefix = m[1] ?? "";
    const varName = m[2];
    const relImport = imports.get(varName);
    if (!relImport) {
      throw new Error(`server census: routes/index.ts mounts ${varName}, which it never imports — the census cannot derive its family`);
    }
    const abs = path.join(API_SRC, "routes", `${relImport}.ts`);
    const file = rel(abs);
    const src = read(abs);
    const eps = byFile.get(file) ?? new Set();
    for (const r of src.matchAll(regRe)) {
      const p = `/api${prefix}${r[1]}`.replace(/\/{2,}/g, "/").replace(/\/+$/, "");
      if (p.length > 1) eps.add(p);
    }
    byFile.set(file, eps);
  }
  const files = [];
  for (const [file, epsSet] of [...byFile.entries()].sort((a, b) => a[0].localeCompare(b[0]))) {
    const endpoints = [...epsSet].sort();
    if (endpoints.length === 0) {
      throw new Error(`server census: ${file} is mounted in routes/index.ts but registers no routes the harvest can see — its shape changed; review the harvest instead of emitting an empty family`);
    }
    const unseen = endpoints.filter((e) => !visible.has(normParams(e)));
    const entry = { file, endpoints: endpoints.length, visible: endpoints.length - unseen.length, unseen };
    if (entry.visible === 0) {
      const classification = SERVER_FAMILY_CLASSIFICATIONS[file];
      if (!classification) {
        throw new Error(`server census: ${file} registers ${endpoints.length} endpoints, none visible in any feature, and has no SERVER_FAMILY_CLASSIFICATIONS entry — classify the family (surface + reason) so it is not invisible to the operator`);
      }
      entry.classification = classification;
    }
    files.push(entry);
  }
  for (const file of Object.keys(SERVER_FAMILY_CLASSIFICATIONS)) {
    const entry = files.find((f) => f.file === file);
    if (!entry || entry.visible > 0) {
      throw new Error(`server census: SERVER_FAMILY_CLASSIFICATIONS entry for ${file} is stale — the family is ${entry ? "now partly feature-visible" : "no longer mounted"}; remove the entry`);
    }
  }
  return { files };
}

/** data/seo-pages.ts: per-slug SEO pages carry a designed name + prose
    metaDescription for their exact path (/tools/*, /for/*, /genres/*). */
function extractSeoPages() {
  const file = path.join(FE_SRC, "data", "seo-pages.ts");
  const byPath = new Map();
  if (!existsSync(file)) return byPath;
  const src = read(file);
  const pathRe = /path:\s*"(\/[^"]+)"/g;
  let m;
  while ((m = pathRe.exec(src))) {
    const window = src.slice(m.index, m.index + 700);
    const name = window.match(/name:\s*"([^"]+)"/)?.[1];
    const desc = window.match(/metaDescription:\s*\n?\s*"([^"]{25,400})"/)?.[1];
    if (name || desc) byPath.set(m[1], { name: name ?? null, description: desc ?? null });
  }
  return byPath;
}

const PROSE_KEYS = new Set(["description", "pageDescription", "subheading", "subtitle", "tagline", "intro", "summary"]);
/** A page's own t("ns.key") strings, resolved through en.json — the page's
    own words about itself. Returns the longest prose-grade value. */
function descriptionFromPageText(text, en) {
  const keyRe = /\bt\(\s*"([a-zA-Z0-9_-]+(?:\.[a-zA-Z0-9_-]+)+)"/g;
  let best = null;
  let m;
  while ((m = keyRe.exec(text))) {
    const parts = m[1].split(".");
    if (!PROSE_KEYS.has(parts[parts.length - 1])) continue;
    let v = en;
    for (const p of parts) v = v?.[p];
    if (typeof v === "string" && v.length >= 25 && v.length <= 300 && !v.includes("{{") && !v.includes("http")) {
      /* Money figures are refused here too, not only in the deepening
         pass (join21): a page's longest prose string can be a section
         intro that quotes a fee or a price — the refund page's
         marketplace intro quotes the 5% fee — and a quoted figure in
         an operator description can drift from the code-extracted
         prices array. Refusing it falls through to the page's next
         prose candidate (its pageDescription). DESCRIPTION_MONEY_RE
         is defined below; this function is only called at generation
         time, after the whole module has loaded. */
      if (DESCRIPTION_MONEY_RE.test(v)) continue;
      if (!best || v.length > best.value.length) best = { value: v.trim(), key: m[1] };
    }
  }
  return best;
}

/* ─── Description deepening ──────────────────────────────────────────────
   Features the primary chain leaves description-less get one more pass
   over DESIGNATED prose only — text a page or registry explicitly wrote
   to describe the feature. Page JSX (error / loading / label strings) is
   never quoted: it is interface chrome, not a description, and quoting it
   as fact is how invented copy gets in. A feature with no designated
   source stays description-less, is reported by id in the run log, and
   is pinned by the coverage test's allowlist — never filled with
   plausible prose.

   Sources, in order:
     1. en.json namespaces over an expanded designated-field list. For
        tab-* entries the legacy slug's namespace goes first (a docked
        tab's own words), then the host path's namespace. Multi-segment
        paths get NO last-segment candidate: /store/dashboard must never
        inherit en.dashboard's command-center text.
        DESCRIPTION_NS_BLOCKLIST records reviewed misattributions
        (tab-guides is the Academy's legal-guides tab; en.guides is the
        standalone legal pages' namespace, so the tab falls through to
        its host's en.academy prose).
     2. The page's own usePageTitle(title, description) second argument —
        the hook writes it to the document meta description, so it IS the
        page's designated meta text. Only an argument yielding exactly
        one candidate (a plain literal, a no-interpolation template, or
        a single t() key resolved through en.json) is used; per-instance
        template text is stripped before counting, and an ambiguous
        argument refuses the page rather than guessing.
     3. data/features.ts SITE_FEATURES tagline for the exact route.
     4. A page-file const DESCRIPTION / META_DESCRIPTION literal.

   Every value must pass deepeningTextOk: 25–300 chars once normalized,
   no template braces, no URLs, and no money figure (digit or spelled
   out) — prices live only in the code-extracted prices array, and a
   prose figure can drift from it (en.randomizer's hero still quotes a
   pre-x100 "single Visual Buc" price; the filter refuses it and the
   tab falls through to its host desk's prose). */
const DEEPENING_PROSE_FIELDS = ["pageDescription", "description", "metaDescription", "pageSubtitle", "subheading", "subtitle", "tagline", "intro", "summary", "heroSubtitle", "heroSub", "heroDescription", "hero"];
const DESCRIPTION_NS_BLOCKLIST = { "tab-guides": ["guides"] };
const DESCRIPTION_MONEY_RE = /\d[\d,]*\s*(?:%|VB\b|Visual Bucs)|\$\s*\d|\d[\d,]*\s*credits?\b|\b(?:a\s+single|single|one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve)\s+Visual Bucs?\b/i;

/** The one validation gate every deepened description passes. Returns
    the whitespace-normalized value, or null when it is not safe prose. */
function deepeningTextOk(v) {
  if (typeof v !== "string") return null;
  const n = v.replace(/\s+/g, " ").trim();
  if (n.length < 25 || n.length > 300) return null;
  if (n.includes("{") || n.includes("}") || n.includes("http")) return null;
  if (DESCRIPTION_MONEY_RE.test(n)) return null;
  return n;
}

/** Split a call's argument list at its top-level commas. startIdx sits
    just after the opening paren. A mode stack (code / ' / " / template
    with ${} nesting) keeps commas and parens inside strings and
    per-instance templates from corrupting the split. */
function splitCallArgs(text, startIdx) {
  const args = [];
  let cur = "";
  let depth = 1; // paren depth; the call's own paren is 1
  const stack = ["code"];
  let braceDepth = 0; // {} depth inside the current template expression
  for (let i = startIdx; i < text.length; i++) {
    const ch = text[i], prev = text[i - 1];
    const mode = stack[stack.length - 1];
    if (mode === "'" || mode === '"') {
      cur += ch;
      if (ch === mode && prev !== "\\") stack.pop();
      continue;
    }
    if (mode === "`") {
      cur += ch;
      if (ch === "`" && prev !== "\\") { stack.pop(); continue; }
      if (ch === "$" && text[i + 1] === "{") { cur += "{"; i++; stack.push("code"); braceDepth = 0; continue; }
      continue;
    }
    /* code mode */
    if (ch === "'" || ch === '"' || ch === "`") { stack.push(ch); cur += ch; continue; }
    if (ch === "{") {
      if (stack.length > 1) braceDepth++;
      cur += ch; continue;
    }
    if (ch === "}") {
      if (stack.length > 1) {
        if (braceDepth === 0) { stack.pop(); cur += ch; continue; } // closes ${ — back to template
        braceDepth--;
      }
      cur += ch; continue;
    }
    if (stack.length === 1) {
      if (ch === "(" || ch === "[") { depth++; cur += ch; continue; }
      if (ch === ")" || ch === "]") {
        depth--;
        if (depth === 0) { args.push(cur); return args; }
        cur += ch; continue;
      }
      if (ch === "," && depth === 1) { args.push(cur); cur = ""; continue; }
    }
    cur += ch;
  }
  return args;
}

/** Remove template-literal spans from an argument's text. A template
    containing ${} is per-instance text — dropped entirely. A template
    without interpolation is a plain literal — kept as a candidate. */
function stripTemplateSpans(arg) {
  let out = "";
  const literals = [];
  let i = 0;
  while (i < arg.length) {
    if (arg[i] !== "`") { out += arg[i]; i++; continue; }
    let j = i + 1, depth = 0, content = "", interpolated = false, closed = false;
    const stack = ["`"];
    for (; j < arg.length; j++) {
      const ch = arg[j], prev = arg[j - 1];
      const mode = stack[stack.length - 1];
      if (mode === "'" || mode === '"') { content += ch; if (ch === mode && prev !== "\\") stack.pop(); continue; }
      if (mode === "`") {
        if (ch === "`" && prev !== "\\") {
          stack.pop();
          if (stack.length === 0) { closed = true; j++; break; }
          content += ch; continue;
        }
        if (ch === "$" && arg[j + 1] === "{") { interpolated = true; content += "${"; j++; stack.push("code"); depth = 0; continue; }
        content += ch; continue;
      }
      if (ch === "'" || ch === '"' || ch === "`") { stack.push(ch); content += ch; continue; }
      if (ch === "{") depth++;
      if (ch === "}") { if (depth === 0) { stack.pop(); content += ch; continue; } depth--; }
      content += ch;
    }
    if (closed && !interpolated) literals.push(content);
    out += " ";
    i = j;
  }
  return { text: out, literals };
}

/** A page's designated meta description: the second argument of its
    usePageTitle(title, description) call, when that argument designates
    exactly one text (see the deepening note above). */
function descriptionFromPageTitle(text, en) {
  let idx = 0;
  while ((idx = text.indexOf("usePageTitle(", idx)) >= 0) {
    const args = splitCallArgs(text, idx + "usePageTitle(".length);
    idx += "usePageTitle(".length;
    if (args.length < 2) continue;
    const { text: strippedArg, literals: tplLiterals } = stripTemplateSpans(args[1]);
    const candidates = [];
    const tRe = /\bt\(\s*"([^"]+)"/g;
    let m;
    while ((m = tRe.exec(strippedArg))) {
      let v = en;
      for (const p of m[1].split(".")) v = v?.[p];
      if (typeof v === "string") candidates.push(v);
    }
    const noT = strippedArg.replace(/\bt\(\s*"[^"]+"\s*\)/g, " ");
    const litRe = /"([^"\n]{1,400})"|'([^'\n]{1,400})'/g;
    while ((m = litRe.exec(noT))) candidates.push(m[1] ?? m[2]);
    for (const v of tplLiterals) candidates.push(v);
    if (candidates.length === 1) {
      const v = deepeningTextOk(candidates[0]);
      if (v) return v;
    }
    if (candidates.length > 1) return null; // ambiguous — refuse the page
  }
  return null;
}

/** data/features.ts SITE_FEATURES: the site's own feature registry
    carries a designed tagline per exact route. */
function extractSiteFeatureTaglines() {
  const file = path.join(FE_SRC, "data", "features.ts");
  const byRoute = new Map();
  if (!existsSync(file)) return byRoute;
  const src = read(file);
  for (const m of src.matchAll(/\{\s*key:\s*"([^"]+)",\s*name:\s*"([^"]+)",\s*tagline:\s*"([^"]+)",\s*route:\s*"([^"]+)"/g)) {
    byRoute.set(m[4], m[3]);
  }
  return byRoute;
}

/** A page file's own const DESCRIPTION / META_DESCRIPTION literal — the
    SEO index pages (src/pages/seo/*) designate their meta text this way.
    The const may hold the prose itself OR a key-shaped i18n literal the
    page renders through t(DESCRIPTION) (for-index.tsx / tools-index.tsx
    hold "seoForIndex.…" / "seoToolsIndex.…" keys since the locale
    pass): a key-shaped literal is resolved through en.json — the exact
    text the page serves — and an unresolvable key THROWS rather than
    letting the raw key ship as the feature's description (S1000-R5
    C01). Key-shaped = the whole literal is dot-joined identifier
    segments with no spaces; real prose never matches that shape. */
function descriptionFromMetaConst(text, en) {
  const m = text.match(/(?:^|\n)\s*const\s+(?:DESCRIPTION|META_DESCRIPTION)\s*=\s*\n?\s*"([^"]{25,300})"/);
  if (!m) return null;
  const raw = m[1];
  if (/^[A-Za-z][A-Za-z0-9_-]*(?:\.[A-Za-z0-9_-]+)+$/.test(raw)) {
    let v = en;
    for (const p of raw.split(".")) v = v?.[p];
    if (typeof v !== "string") {
      throw new Error(`description deepening: DESCRIPTION constant holds i18n key "${raw}", which does not resolve to a string in en.json — fix the key or the catalog; the raw key must never ship as a description`);
    }
    return deepeningTextOk(v);
  }
  return deepeningTextOk(raw);
}

/** One description-less feature → its deepened description, or null when
    no designated source survives the gate. */
function deepenDescription(entry, en, siteFeatureTaglines) {
  /* 1 — en.json namespaces, expanded designated fields. */
  const candidates = [];
  if (entry.id.startsWith("tab-")) {
    const legacy = entry.id.slice("tab-".length);
    const blocked = new Set(DESCRIPTION_NS_BLOCKLIST[entry.id] ?? []);
    for (const c of [camel(legacy), legacy, camel(legacy.split("-")[0])]) {
      if (!blocked.has(c) && !candidates.includes(c)) candidates.push(c);
    }
  }
  const slug = entry.path.replace(/^\//, "").split("?")[0];
  candidates.push(camel(slug.replace(/\//g, "-")));
  if (!slug.includes("/")) candidates.push(slug);
  for (const ns of [...new Set(candidates)]) {
    const obj = en[ns];
    if (!obj || typeof obj !== "object") continue;
    for (const field of DEEPENING_PROSE_FIELDS) {
      const v = deepeningTextOk(obj[field]);
      if (v) {
        return { description: v, descriptionSource: `artifacts/bow-down-visuals/src/locales/en.json "${ns}.${field}"`, kind: "namespace" };
      }
    }
  }
  /* 2–4 read the page's own file. */
  let pageText = "";
  if (entry.pageFile) {
    const abs = path.join(REPO_ROOT, entry.pageFile);
    if (existsSync(abs)) pageText = read(abs);
  }
  if (pageText) {
    const fromTitle = descriptionFromPageTitle(pageText, en);
    if (fromTitle) {
      return { description: fromTitle, descriptionSource: `${entry.pageFile} usePageTitle meta description`, kind: "pageTitle" };
    }
  }
  const tagline = deepeningTextOk(siteFeatureTaglines.get(entry.path));
  if (tagline) {
    return { description: tagline, descriptionSource: "artifacts/bow-down-visuals/src/data/features.ts SITE_FEATURES tagline", kind: "siteFeatures" };
  }
  if (pageText) {
    const fromConst = descriptionFromMetaConst(pageText, en);
    if (fromConst) {
      return { description: fromConst, descriptionSource: `${entry.pageFile} DESCRIPTION constant`, kind: "metaConst" };
    }
  }
  return null;
}

/** Strip comments so doc examples (e.g. the confirmedFetch JSDoc citing
    "/api/generate-song") never attribute endpoints to a file's importers. */
function stripComments(src) {
  return src
    .replace(/\/\*[\s\S]*?\*\//g, " ")
    .replace(/^\s*\*.*$/gm, " ")
    .replace(/^\s*\/\/.*$/gm, " ");
}

/** Scan one template literal whose opening backtick sits at `start`.
    Returns the literal's text with each top-level ${…} span replaced
    by ":param", or null when the literal never closes. The scan is
    string-aware and balanced — the same mode-stack discipline as
    splitCallArgs / stripTemplateSpans: quotes and nested templates
    inside a span are tracked as modes, and braces nest, so a span
    like ${encodeURIComponent(id)} (parentheses, a nested call) or
    ${getCreditCost("/api/social/facebook/publish")} (a nested string
    literal) is skipped whole instead of ending the literal early.
    Text inside spans is dropped (it is per-instance), never quoted. */
function scanTemplateLiteral(src, start) {
  let text = "";
  /* Frames: { t: "`" } template text · { t: "code", depth } inside a
     ${…} span (depth = {} nesting within the span) · { t: quote } a
     nested '…' / "…" string inside a span. */
  const stack = [{ t: "`" }];
  for (let i = start + 1; i < src.length; i++) {
    const ch = src[i];
    const frame = stack[stack.length - 1];
    if (frame.t === "'" || frame.t === '"') {
      if (ch === "\\") i++;
      else if (ch === frame.t) stack.pop();
      continue;
    }
    if (frame.t === "`") {
      const topLevel = stack.length === 1;
      if (ch === "\\") {
        if (topLevel) text += ch + (src[i + 1] ?? "");
        i++;
        continue;
      }
      if (ch === "`") {
        stack.pop();
        if (stack.length === 0) return text;
        continue;
      }
      if (ch === "$" && src[i + 1] === "{") {
        if (topLevel) text += ":param";
        stack.push({ t: "code", depth: 0 });
        i++;
        continue;
      }
      if (topLevel) text += ch;
      continue;
    }
    /* code frame — inside a ${…} span */
    if (ch === "'" || ch === '"' || ch === "`") { stack.push({ t: ch }); continue; }
    if (ch === "{") { frame.depth++; continue; }
    if (ch === "}") {
      if (frame.depth === 0) { stack.pop(); continue; } // closes the span — back to template text
      frame.depth--;
      continue;
    }
  }
  return null;
}

/** "/api/..." literals in a source file, normalized (${x} -> :param).
    Two passes over the comment-stripped source:
      1. The long-standing regex pass — quoted literals and template
         literals whose spans stay inside its character class. It
         also sees string literals NESTED inside template spans
         (getCreditCost("/api/social/facebook/publish") inside a
         blurb's ${…}), which must keep attributing — a span-eating
         pre-normalization of the source loses exactly those, so the
         regex always runs on the source as written.
      2. A balanced template pass for the literals pass 1 cannot see:
         a `/api/…` template whose ${…} span contains parentheses —
         above all ${encodeURIComponent(x)}, which is everywhere in
         this codebase — fails the regex's closing-quote requirement
         and was silently never captured (S1000-R5 C01: the
         product-offers for-item rail, the provenance path builder).
         scanTemplateLiteral walks each candidate template with the
         span kept balanced and string-aware; the normalized text
         must still fit the pass-1 character class or the literal is
         refused, exactly as the regex would refuse it. */
function apiLiterals(rawSrc) {
  const src = stripComments(rawSrc);
  const out = new Set();
  const re = /["'`](\/api\/[A-Za-z0-9_\-/?=&.:${}]+)["'`]/g;
  let m;
  while ((m = re.exec(src))) {
    let ep = m[1].replace(/\$\{[^}]+\}/g, ":param").split("?")[0].replace(/\/+$/, "");
    if (ep.length > 4) out.add(ep);
  }
  const tplRe = /`\/api\//g;
  while ((m = tplRe.exec(src))) {
    const text = scanTemplateLiteral(src, m.index);
    if (text === null) continue;
    if (!/^\/api\/[A-Za-z0-9_\-/?=&.:]+$/.test(text)) continue;
    const ep = text.split("?")[0].replace(/\/+$/, "");
    if (ep.length > 4) out.add(ep);
  }
  return out;
}

/** A page file's own source + its one-hop imports' sources.
    A file naming >40 distinct endpoints is a registry/directory, not a
    caller (lib/credit-costs.ts lists all 200) — its literals must not
    attribute prices to every page that imports it, so it is skipped. */
function pageSources(pageFileAbs) {
  const texts = [read(pageFileAbs)];
  const src = texts[0];
  /* Stack-28 regen note: one-hop sources arrive by static `from "…"`
     imports AND by dynamic `import("…")` — the editor's section panels
     were converted to lazy dynamic imports by the chunk-splitting work,
     and a from-only scan silently lost every endpoint those sections
     call (the video-editor entry dropped from 102 endpoints to 20).
     Both specifier forms are the same one hop. */
  const importRe = /(?:from\s+|import\s*\(\s*)"(@\/[^"]+|\.\.?\/[^"]+)"/g;
  let m;
  while ((m = importRe.exec(src))) {
    const spec = m[1];
    const base = spec.startsWith("@/")
      ? path.join(FE_SRC, spec.slice(2))
      : path.resolve(path.dirname(pageFileAbs), spec);
    for (const cand of [base + ".ts", base + ".tsx", path.join(base, "index.ts"), path.join(base, "index.tsx")]) {
      if (existsSync(cand)) {
        try {
          const text = read(cand);
          if (apiLiterals(text).size <= 40) texts.push(text);
        } catch { /* unreadable import — skip */ }
        break;
      }
    }
  }
  return texts;
}

function humanize(name) {
  return name
    .replace(/([a-z0-9])([A-Z])/g, "$1 $2")
    .replace(/([A-Z]+)([A-Z][a-z])/g, "$1 $2")
    .trim();
}
function humanizeSlug(slug) {
  return slug
    .split(/[-_]/)
    .filter(Boolean)
    .map((w) => w.charAt(0).toUpperCase() + w.slice(1))
    .join(" ");
}
function camel(slug) {
  return slug.replace(/-([a-z])/g, (_, c) => c.toUpperCase());
}

/** Route-parameter segments compare equal whatever their name: the
    registry writes "/api/artist-vaults/:id/voice/clone" while page
    sources normalize templates to ":param" — without this, a priced
    endpoint whose parameter is named differently in the two sources
    silently never attaches (the vault's voice-clone price did not
    reach any entry until this normalization landed). */
function normParams(p) {
  return p.split("/").map((s) => (s.startsWith(":") ? ":param" : s)).join("/");
}

/** Longest-prefix price lookup, mirroring getCreditCost() in credit-costs.ts. */
function priceFor(endpoint, creditCosts) {
  let best = null;
  let bestLen = -1;
  const ep = normParams(endpoint);
  for (const [key, value] of creditCosts) {
    const keyPath = normParams(key.split("?")[0]);
    if (ep === keyPath || ep.startsWith(keyPath + "/") || ep.startsWith(keyPath + ":")) {
      if (keyPath.length > bestLen) { best = { key, ...value }; bestLen = keyPath.length; }
    }
  }
  return best;
}

/* ═══ Assembly ════════════════════════════════════════════════════════════ */

const CREDIT_COSTS_SOURCE = "artifacts/bow-down-visuals/src/lib/credit-costs.ts CREDIT_COSTS";
/** Reviewed constant→endpoint links for the price cross-check tripwire.
    Values verified against the code when this generator was written. */
const SERVER_PRICE_LINKS = [
  { constant: "GEN45_CREDIT_COST", endpoint: "/api/generate-runway-clip" },
  { constant: "TEMPLATE_COST", endpoint: "/api/video-template/apply" },
  { constant: "REFRAME_COST", endpoint: "/api/auto-reframe" },
  { constant: "PUBLISH_COST", endpoint: "/api/bio-publish" },
  { constant: "ALBUM_PUBLISH_COST", endpoint: "/api/album-publish" },
  { constant: "WEBSITE_BUILD_CREDITS", endpoint: "/api/website-builder/generate" },
  { constant: "WEBSITE_EDIT_CREDITS", endpoint: "/api/website-builder/edit" },
  { constant: "PLAYLIST_PITCH_CREDIT_COST", endpoint: "/api/playlist-pitch/kit" },
  { constant: "EXPORT_CREDIT_COST", endpoint: "/api/export-final-video" },
  { constant: "QUALITY_EXPORT_COST", endpoint: "/api/export-quality" },
  /* Stack-25 accuracy audit links. These three rails were the audit's
     constant disagreements (the registry misrecorded all three) until
     the Stack-25 price-registry correction brought CREDIT_COSTS into
     agreement with the rails; they stay linked here as ordinary
     cross-checks, so any future drift between the displayed registry
     and the server charge trips the coverage test again. */
  { constant: "JEWELRY_STL_CREDIT_COST", endpoint: "/api/jewelry/export-stl" },
  { constant: "PRO_TOOLS_AI_CREDITS", endpoint: "/api/pro-tools/auto-grade" },
  { constant: "SAMPLE_PACK_10_CREDITS", endpoint: "/api/sample-pack/generate" },
  /* Stack-28 (A6-K1): the screensaver rail's constant agrees with the
     registry (400 == 400), so this cross-check is safe and keeps the
     pair pinned. CLEAN_RENDER_COST is deliberately NOT linked here:
     the registry records /api/wallpapers/render at 0 (the branded
     render is free) while the clean (unbranded) 400 rides the same
     endpoint as an override variant — a naive cross-check against
     the 0-cost registry entry would report a permanent false
     disagreement. The clean variant is represented explicitly on the
     wallpapers-desk entry instead (see its priceVariants). */
  { constant: "SCREENSAVER_RENDER_COST", endpoint: "/api/wallpapers/screensaver-render" },
  /* QC-200 fix #14: the spoken-reply rail's constant. The rail has
     charged 100 since the Oct 20, 2026 ruling, but the registry had
     no /api/chat/speak row at all — the price was quotable nowhere
     in the knowledge base and the operator denied the feature
     exists. The registry row + the spoken-replies docked entry now
     carry it; this link keeps registry and rail pinned together. */
  { constant: "CHAT_SPEAK_CREDITS", endpoint: "/api/chat/speak" },
];

/** Server-truth price overrides (mechanism from the Stack-25 accuracy
    audit). If a future audit proves the CREDIT_COSTS registry misrecords
    what a rail actually charges, an entry here makes the knowledge base
    follow the RAIL, never the registry: a `constant` override takes the
    price from the named server constant in the named file (the exact
    value the charge call deducts); a `free` override asserts the named
    handler in the named route file performs no credit charge at all.
    Generation THROWS if a constant cannot be extracted, if a free
    handler starts charging, or if the registry is corrected to agree
    with the rail (the override is then stale and must go).
    The table stands EMPTY: the audit's six overrides (jewelry STL,
    pro-tools auto-grade, sample-pack generate, jewelry estimate, music
    export, music preview-render) were retired in the Stack-25
    price-registry correction, which fixed CREDIT_COSTS itself to match
    the rails — the registry is once again the single price source, and
    the three constant rails stay cross-checked via SERVER_PRICE_LINKS
    above. */
const SERVER_PRICE_OVERRIDES = [];

/** Duration-tiered price rails. CLASSIFICATION only — which endpoint is
    priced by which exported table, and which feature entries front that
    rail without their page sources naming the endpoint. Every number is
    EXTRACTED: the tier rows come from the table the charging function
    derives from, the base figure from CREDIT_COSTS, and generation
    verifies the two agree at the first tier (and that the route file
    still serves the endpoint) — drift throws rather than emitting a
    flat price for a tiered rail. Two optional fields cover rails whose
    shape differs from the song rail's: `tableFile` when the tier table
    lives outside the route file (default: the route file), and
    `servesPath` when the registry key is a base path rather than the
    literal registered route (default: the endpoint minus "/api").
    attachToFeatureIds: "Make a Song" fronts this rail through HumToSong
    (which calls the rail's /extend path) — two component hops from the
    Create page, past the generator's one-hop endpoint scan — so the
    desk entry is linked here and verified to exist at generation time.
    Stack-50 Wave 2 cert-repair: the wave's registry row for the rail's
    own /extend path ("/api/generate-music-audio/extend", 400) made
    longest-prefix priceFor resolve every feature whose scan names only
    the /extend endpoint to the flat extend fact, silently stripping
    the tiered base fact those features carried before. The music
    desks/tabs below front the SAME rail through those shared
    components, so the tiered base fact attaches here explicitly;
    the extend fact still attaches from their scan as its own row. */
const TIERED_PRICE_LINKS = [
  {
    endpoint: "/api/generate-music-audio",
    tableConstant: "SONG_PRICE_TIERS",
    routeFile: "routes/generate/music-audio.ts",
    attachToFeatureIds: [
      "desk-song",
      "audio-studio",
      "desk-cleanup",
      "desk-generate-audio",
      "desk-master",
      "desk-sounds",
      "desk-stems",
      "desk-voiceover",
      "tab-beat-maker",
      "tab-mastering",
      "tab-podcast",
      "tab-samples",
      "tab-sfx",
      "tab-stems",
    ],
  },
  /* Lip sync (stack1400 duration tier): the registry keys the rail by
     its base paths ("/api/lip-sync" fronts POST /lip-sync/preview),
     while the tier table lives beside the charging function in
     lib/lip-sync-jobs.ts — hence tableFile + servesPath. Both registry
     keys (single clip + run-all per scene) charge from the same table,
     so both carry the tiers. attachToFeatureIds stands empty: every
     carrier already names one of the two endpoints in its page scan,
     so the tiers attach through pricesFor like the song tiers do. */
  {
    endpoint: "/api/lip-sync",
    tableConstant: "LIP_SYNC_PRICE_TIERS",
    routeFile: "routes/lip-sync.ts",
    tableFile: "lib/lip-sync-jobs.ts",
    servesPath: "/lip-sync/preview",
    attachToFeatureIds: [],
  },
  /* Audit #5 (stack1400): the legacy song-package rail
     (POST /api/generate-song) charges through the SAME tier
     function — it imports SONG_PRICE_TIERS / creditCostForLength
     from music-audio.ts instead of keeping a flat cost — so its
     knowledge entries carry the same tiers, extracted from the
     same table file (tableFile), while the serving check runs
     against its own route file. One song price story. */
  {
    endpoint: "/api/generate-song",
    tableConstant: "SONG_PRICE_TIERS",
    routeFile: "routes/generate/song.ts",
    tableFile: "routes/generate/music-audio.ts",
    attachToFeatureIds: [],
  },
  {
    endpoint: "/api/lip-sync/run-all",
    tableConstant: "LIP_SYNC_PRICE_TIERS",
    routeFile: "routes/lip-sync.ts",
    tableFile: "lib/lip-sync-jobs.ts",
    servesPath: "/lip-sync/run-all",
    attachToFeatureIds: [],
  },
];

/** Registry-priced rails whose charging endpoint no page source names
    within the generator's one-hop scan. CLASSIFICATION only — which
    registry endpoint belongs to which feature entries; every number
    is extracted from CREDIT_COSTS, and the server constants behind
    these rails are cross-checked separately (SERVER_PRICE_LINKS).
    The final-video export rail is the case in point: the editor
    reaches components/FinalVideoExport.tsx through a section
    component (two hops), so the 400 VB standard export, the 150 VB
    quality-controlled export (the rail the Pro Finishing formats —
    ProRes / DNxHR / FCPXML — ride), and the free size estimate
    attached to NO feature until this link landed. */
const FEATURE_PRICE_LINKS = [
  /* Stack50 money-rails registration: three podcast rails whose
     registry rows were added by the money-rails lane charge from
     components two hops below the Audio Studio page — Podcast
     Multiply from components/audio-studio/PodcastMultiplyPanel.tsx
     (inside PodcastStudio) and the intro / show-notes steps from
     components/GuestQuestions.tsx (also inside PodcastStudio) — so
     the one-hop page scan attributes none of them to the Podcast
     tab feature. Without these links the new registry prices would
     be invisible to the operator. */
  {
    endpoint: "/api/podcast/multiply",
    attachToFeatureIds: ["tab-podcast"],
  },
  {
    endpoint: "/api/podcast-intro",
    attachToFeatureIds: ["tab-podcast"],
  },
  {
    endpoint: "/api/show-notes",
    attachToFeatureIds: ["tab-podcast"],
  },
  /* Auto-Clipper scan (stack1600 step 4): the scan submit rides the
     page's shared lib/auto-clipper.ts helper (submitClipperScan)
     through the flow component — two hops below the page — so the
     one-hop page scan cannot attribute /api/auto-clipper/scans to
     the auto-clipper feature. The registry row records the 300 VB
     base; the rail's per-hour shape (300 first hour + 150 per
     additional started hour, lib/clipper-scan.ts) rides the
     registry feature label itself. */
  {
    endpoint: "/api/auto-clipper/scans",
    attachToFeatureIds: ["auto-clipper"],
  },
  /* Price-coherence backfill (2026-11-03 census): three rails whose
     registry rows were added by the census lane charge from surfaces
     the one-hop page scan does not attribute to their features — the
     memberships AI-perks panel, the Royalties tab's insights card, and
     the scheduler's best-time rail (a distinct endpoint from the
     Trends tab's /api/best-time). Without these links the new registry
     prices would be invisible to the operator. */
  {
    endpoint: "/api/memberships/ai-perks",
    attachToFeatureIds: ["memberships"],
  },
  /* Contract generation (Stack-300 crew 29): the contracts page calls
     /api/contracts/generate through the world contract-generator helper
     (lib/world/contract-generator.ts), two hops below the page, so the
     one-hop scan attributes only /api/contracts/analyze to the
     contracts feature and the generate rail's registry price (300 VB
     default, CONTRACT_GENERATION_CREDIT_COST-overridable) would be
     invisible to the operator. */
  {
    endpoint: "/api/contracts/generate",
    attachToFeatureIds: ["contracts"],
  },
  {
    endpoint: "/api/royalties/insights",
    attachToFeatureIds: ["tab-royalties"],
  },
  {
    endpoint: "/api/scheduler/best-time",
    attachToFeatureIds: ["scheduler"],
  },
  {
    endpoint: "/api/export-final-video",
    attachToFeatureIds: ["video-editor", "desk-lyric-video", "desk-promo-clips", "desk-repurpose", "desk-translate", "desk-upscale"],
  },
  {
    endpoint: "/api/export-quality",
    attachToFeatureIds: ["video-editor", "desk-lyric-video", "desk-promo-clips", "desk-repurpose", "desk-translate", "desk-upscale"],
  },
  {
    endpoint: "/api/export-quality/estimate",
    attachToFeatureIds: ["video-editor", "desk-lyric-video", "desk-promo-clips", "desk-repurpose", "desk-translate", "desk-upscale"],
  },
  /* The video-template apply rail: the editor page's own scan already
     finds it (the editor is where applying happens), but creators ask
     the price from the gallery — and the gallery page never calls the
     rail itself, it hands off into the editor. Without this link the
     gallery entry carried no price and its page copy read as free. */
  {
    endpoint: "/api/video-template/apply",
    attachToFeatureIds: ["templates-videos"],
  },
  /* Stack-200 editor lane (Lane D item A-03 remainder): the rest of
     the editor's own rails the one-hop scan cannot reach — the
     multi-ratio export (called from a section two hops down) and the
     lip-sync run-all orchestration (called from the Music Studio's
     LipSyncStudio, also two hops). Without these links
     the operator could not truthfully describe how the editor exports
     in other ratios or runs lip sync across scenes. */
  {
    endpoint: "/api/export-multi-ratio",
    attachToFeatureIds: ["video-editor"],
  },
  {
    endpoint: "/api/lip-sync/run-all",
    attachToFeatureIds: ["video-editor"],
  },
  /* Stack-900 KB triage (Lane K4): the editor's section-card rails the
     one-hop scan cannot reach. Every caller sits two or more hops below
     the editor page — the section components under
     components/editor/sections/* and components/video-editor/* (Auto
     Director, Color Grade, LUT import, Cinematic FX, Mask, Motion
     Track, Auto Chapters, Split Screen, Stock Library) and the
     editor's docked Music Studio under components/editor/music/*
     (AI Auto Mix, Song Structure Builder, Lyrics-to-Timeline,
     Ad-Lib Generator, and Generate Audio's voice clone). Without
     these links the operator could not quote any of these tools'
     registry prices — 15 priced rails were invisible in the KB. */
  {
    endpoint: "/api/auto-video-plan",
    attachToFeatureIds: ["video-editor"],
  },
  {
    endpoint: "/api/color-grade",
    attachToFeatureIds: ["video-editor"],
  },
  {
    endpoint: "/api/apply-lut",
    attachToFeatureIds: ["video-editor"],
  },
  {
    endpoint: "/api/cinematic-fx",
    attachToFeatureIds: ["video-editor"],
  },
  {
    endpoint: "/api/apply-mask",
    attachToFeatureIds: ["video-editor"],
  },
  {
    endpoint: "/api/motion-track/track",
    attachToFeatureIds: ["video-editor"],
  },
  {
    endpoint: "/api/motion-track/apply",
    attachToFeatureIds: ["video-editor"],
  },
  {
    endpoint: "/api/auto-chapters",
    attachToFeatureIds: ["video-editor"],
  },
  {
    endpoint: "/api/split-screen/apply",
    attachToFeatureIds: ["video-editor"],
  },
  {
    endpoint: "/api/stock/search",
    attachToFeatureIds: ["video-editor"],
  },
  {
    endpoint: "/api/mix-plan",
    attachToFeatureIds: ["video-editor"],
  },
  {
    endpoint: "/api/wave9a/structure/generate",
    attachToFeatureIds: ["video-editor"],
  },
  {
    endpoint: "/api/wave9a/lyrics/timing",
    attachToFeatureIds: ["video-editor"],
  },
  {
    endpoint: "/api/wave8/adlib/generate",
    attachToFeatureIds: ["video-editor"],
  },
  {
    endpoint: "/api/clone-voice",
    attachToFeatureIds: ["video-editor"],
  },
  /* Stack-900 KB triage (Lane K4): the Make a Song module's rails.
     The song panel on /create renders MakeSongModule from the legacy
     pages/make-song.tsx, whose tool components (InspoTab,
     SongReworkPanel, HarmonyGeneratorModal, SingingVoiceModal) sit
     two hops below pages/create.tsx — past the scan. The World song
     desks call the same rails natively; their prices ride the web
     surface here, per the standing parity pattern. Song Replace
     Section is also called by the editor Music Studio's Generate
     Audio, so it attaches to the editor too. */
  {
    endpoint: "/api/song-inspo/generate",
    attachToFeatureIds: ["desk-song"],
  },
  {
    endpoint: "/api/song-inspo/analyze",
    attachToFeatureIds: ["desk-song"],
  },
  {
    endpoint: "/api/song-remix",
    attachToFeatureIds: ["desk-song"],
  },
  {
    endpoint: "/api/song-replace-section",
    attachToFeatureIds: ["desk-song", "video-editor"],
  },
  {
    endpoint: "/api/generate-harmony",
    attachToFeatureIds: ["desk-song"],
  },
  {
    endpoint: "/api/singing-voice",
    attachToFeatureIds: ["desk-song"],
  },
  /* Stack-900 KB triage (Lane K4): the Make a Video module's rails.
     The Create video panel renders MakeVideoModule from the legacy
     pages/make-video.tsx; its Avatar Presenter panel (the
     Hedra rail, per-minute priced by the Nov 13 2026 ruling,
     dark until funded) and the
     Scene Studio's Character Director + Camera Move Planner sit two
     hops below pages/create.tsx — past the scan. */
  {
    endpoint: "/api/avatar-presenter",
    attachToFeatureIds: ["desk-video"],
  },
  {
    endpoint: "/api/wave9d/director/plan",
    attachToFeatureIds: ["desk-video"],
  },
  {
    endpoint: "/api/wave9d/camera/prompt",
    attachToFeatureIds: ["desk-video"],
  },
  /* Stack-900 KB triage (Lane K4): Audio Studio rails behind the
     tab modules. The studio page renders the legacy ai-audio module
     as its Generate Audio desk (Producer Tag Maker lives there) and
     the legacy podcast module as its Podcast tab (Guest Questions
     lives there) — both two hops below the scanned page. The stems
     instrumental variant is the KB's one SHADOWED price: the
     registry carries "/api/stems?mode=instrumental" at 300 VB
     beside "/api/stems" at 400, and priceFor strips the query
     before comparing, so the 300 VB mode price could never attach
     by scan (the full-path lookup in this links pass is exact, so
     the link carries it). Its fronts: the Audio Studio page itself
     and the stems tab/desk call the instrumental mode, and the
     editor Music Studio's Generate Audio generates instrumentals
     through it. */
  {
    endpoint: "/api/producer-tag",
    attachToFeatureIds: ["desk-generate-audio"],
  },
  {
    endpoint: "/api/guest-questions",
    attachToFeatureIds: ["tab-podcast"],
  },
  {
    endpoint: "/api/stems?mode=instrumental",
    attachToFeatureIds: ["audio-studio", "tab-stems", "desk-stems", "video-editor"],
  },
  /* Stack-900 KB triage (Lane K4): the scattered two-hop rails.
     Analytics Hub intelligence steps (Hook Lab, Content Calendar)
     sit under components/analytics-hub/intelligence/*; the Branding
     Shop's Product Photo Studio and Merch Drop Planner are imported
     by the legacy branding-shop module the Branding Kit shop tab
     renders (the World Merch Bench calls the planner natively; its
     price rides the web surface); the Caption Styler burn rail is
     called by the styler component the Hook Studio tab renders;
     the Highlight Cutter lives in the legacy repurpose module the
     editor's Repurpose desk renders; the royalty Split
     Calculator's PDF rail is called from the Money coach's tracker
     panel; and album publishing is called by the albums section of
     the songs module My Projects renders. All past the one-hop
     scan; all registry-priced; none quotable by the operator
     until now. */
  {
    endpoint: "/api/analyze-hook",
    attachToFeatureIds: ["analytics-hub"],
  },
  {
    endpoint: "/api/content-calendar",
    attachToFeatureIds: ["analytics-hub"],
  },
  {
    endpoint: "/api/generate-product-photo",
    attachToFeatureIds: ["tab-branding-shop"],
  },
  /* A-07 (owner ruling 2026-11-11): the lifestyle form of the same
     rail is now its own registry row, so it attaches to the same
     shop tab and the operator quotes the ratified 150 from the
     registry — the stems?mode=instrumental variant-link precedent
     above. The World Photo Desk keeps its priceVariants entry: the
     desk's variant is still extracted from the rail's own
     LIFESTYLE_CREDITS constant. */
  {
    endpoint: "/api/generate-product-photo?shotType=lifestyle",
    attachToFeatureIds: ["tab-branding-shop"],
  },
  {
    endpoint: "/api/wave8/merch-drop/plan",
    attachToFeatureIds: ["tab-branding-shop"],
  },
  {
    endpoint: "/api/wave8/caption-styler/burn",
    attachToFeatureIds: ["tab-caption-styler"],
  },
  {
    endpoint: "/api/wave8/highlights/cut",
    attachToFeatureIds: ["desk-repurpose"],
  },
  {
    endpoint: "/api/wave8/splits/pdf",
    attachToFeatureIds: ["coach"],
  },
  {
    endpoint: "/api/album-publish",
    attachToFeatureIds: ["tab-albums"],
  },
];

/** Unpriced sub-step endpoints of a priced rail — the poll and prepare
    steps a feature's flow calls but the registry never charges for, so
    FEATURE_PRICE_LINKS cannot carry them (it throws without a registry
    entry). CLASSIFICATION only: which feature entry's endpoint list
    names them. Stack-200 editor lane (A-03 remainder): the editor's
    export flow prepares files then polls the job — both steps were
    absent from the video-editor entry, so the operator's grounding
    skipped the middle of the export story entirely. */
const FEATURE_ENDPOINT_LINKS = [
  /* Auto-Clipper ingest sub-steps (stack1600 step 4 census): the
     step-1 resolve door and the step-5 chunked-upload doors are
     FREE, unpriced sub-steps of the scan flow, called from the
     page's shared helpers (lib/auto-clipper.ts resolveClipperSource
     and lib/clipper-upload.ts) past the page scan's one hop. One
     link per family makes each family feature-visible; the
     families' remaining upload doors ride the census as named
     endpoints of the same feature's rail family. */
  {
    endpoint: "/api/auto-clipper/resolve",
    attachToFeatureIds: ["auto-clipper"],
  },
  {
    endpoint: "/api/auto-clipper/uploads/init",
    attachToFeatureIds: ["auto-clipper"],
  },
  {
    endpoint: "/api/prepare-export-files",
    attachToFeatureIds: ["video-editor"],
  },
  {
    endpoint: "/api/export-video-job/:param",
    attachToFeatureIds: ["video-editor"],
  },
];

/** Whole-route-file harvest (B-08 mechanism, generator half).
    CLASSIFICATION only — which server route file belongs to which
    feature entry, and which path family inside that file is the
    feature's. The endpoints themselves are EXTRACTED from the file's
    own router.* registrations at generation time (see
    extractRouteFileEndpoints), never hand-listed, so a family can
    never silently thin the way a hand-kept list can.

    JOIN2 STATE: the table stands EMPTY. Its sole entry was the
    Export Doctor's route file (the original B-08 case), and the
    Export Doctor was removed from the product entirely
    (stack200/remove-expdoctor — a dev diagnostic that shipped by
    mistake; owner's removal ruling). The mechanism stays: the next
    endpoint family whose calling surface sits past the page scan
    gets an entry here instead of a hand list.

    STACK-200 JOIN12: that next family arrived — twice over.
    routes/ugc-ads.ts (the UGC Product Ads rail: persona + video
    generation, script, products, pin) and routes/ugc-briefs.ts
    (the UGC Briefs Board rail, incl. the C-25 escrow fund/verify/
    confirm steps) are called by the Hub's UgcAdsPanel and the
    World's UgcAdsStation / BrandOutreachPanel through the shared
    lib/ugc-ads.ts seam — two hops past the page scan. Both
    families were visible only incidentally, through the /charts
    page's import of the seam's money-note constant; when
    Stack-200 D6 keyed that note through the catalogs (hardening
    items 44–45) the import left the page and both families went
    invisible. The entries below attach them to the Hub feature —
    the panel's home surface. */
const ROUTE_FILE_FEATURE_LINKS = [
  {
    routeFile: "routes/ugc-ads.ts",
    routeImport: "./ugc-ads",
    routerVar: "ugcAdsRouter",
    pathPrefix: "/ugc-ads",
    attachToFeatureIds: ["tab-hub"],
  },
  {
    routeFile: "routes/ugc-briefs.ts",
    routeImport: "./ugc-briefs",
    routerVar: "ugcBriefsRouter",
    pathPrefix: "/ugc-briefs",
    attachToFeatureIds: ["tab-hub"],
  },
  /* FINAL STACK (Nov 17, 2026): the fan call-ins family
     (routes/live-callins.ts — request queue + host accept/decline/
     mute/remove + fan cancel/leave on the Video Calls Phase-2 rails)
     is called by the Go Live page's CallInQueuePanel and the live
     watch page's CallInPanel through the shared lib/go-live/callin-api
     seam — two hops past the page scan, so no feature carried any of
     its 10 endpoints and the server census threw on the unclassified
     family. The entry attaches the family to its two home surfaces.
     The declared prefix carries the harvest's normalized ":param"
     (not the route file's ":id") and runs to "call-in" so it covers
     call-ins + call-in-config while the reverse registry check can
     never claim the sibling /api/live-streams keys (guest invites,
     ingest key) that other route files serve. */
  {
    routeFile: "routes/live-callins.ts",
    routeImport: "./live-callins",
    routerVar: "liveCallInsRouter",
    pathPrefix: "/live-streams/:param/call-in",
    attachToFeatureIds: ["go-live", "live--id"],
  },
  /* FINAL STACK cert repair (Nov 17, 2026): the public free-tools
     family (routes/lead-magnet.ts — GET usage + POST hook-check /
     title-check, the bounded 3-a-day lead-magnet checks of lane 12)
     is called by the /free-tools page through a dynamic template
     (`/api/free-tools/${mode}-check`), which the page scan normalizes
     to a single ":param-check" literal — so the two real check
     endpoints never matched any feature and the census carried them
     only as an unseen remainder. The entry attaches the whole family
     to its one home surface. The prefix is the family's own segment;
     CREDIT_COSTS names no /api/free-tools key (the free tier charges
     nothing), so the reverse registry check cannot claim a sibling. */
  {
    routeFile: "routes/lead-magnet.ts",
    routeImport: "./lead-magnet",
    routerVar: "leadMagnetRouter",
    pathPrefix: "/free-tools",
    attachToFeatureIds: ["free-tools"],
  },
];

/** ─── Server-family classifications (stack800 lane 9 — board #36) ────────
    The server-surface census (buildServerSurface, below) derives every
    mounted route family from routes/index.ts + the route files
    themselves. A family whose endpoints NO feature carries is invisible
    to the operator unless it is classified HERE: the surface it belongs
    to and the reviewed reason it has no feature entry. Generation
    THROWS on a fully-invisible family with no entry, and on an entry
    whose family has become feature-visible or unmounted — the same
    no-silent-gaps discipline the route/page EXCLUSIONS keep. Reasons
    name the family's own facts (its endpoints, its calling surface);
    census membership is derived, never hand-listed. */
const SERVER_FAMILY_CLASSIFICATIONS = {
  /* The operator's own rails — Thy Cheat Code IS this surface. */
  "artifacts/api-server/src/routes/chat.ts": {
    surface: "operator",
    reason: "Thy Cheat Code's own chat rail (POST /api/chat + status) — the operator conversation itself; there is no page feature for it.",
  },
  /* chat-speak.ts is deliberately NOT classified here (QC-200 fix
     #14): the spoken-replies docked entry carries both of its
     endpoints, so the family is feature-visible — a classification
     on a visible family is stale and generation throws on it. */
  "artifacts/api-server/src/routes/chat-voice.ts": {
    surface: "operator",
    reason: "The operator chat's voice-in transcription fallback; part of the chat surface, no page of its own.",
  },
  "artifacts/api-server/src/routes/free-chat.ts": {
    surface: "operator",
    reason: "The signed-out free-chat rail — the operator's public front door; the conversation surface itself, not a page feature.",
  },
  /* Plumbing: probes, sinks, beacons, and delivery rails. */
  "artifacts/api-server/src/routes/health.ts": {
    surface: "plumbing",
    reason: "Ops probes only: the shallow /api/healthz liveness check and the gate-kept /api/healthz/deep dependency check (DB, storage, export queue) the uptime monitor alerts on — not a member surface.",
  },
  "artifacts/api-server/src/routes/client-errors.ts": {
    surface: "plumbing",
    reason: "Telemetry sink: the RouteErrorBoundary's crash self-reports land here; no member surface.",
  },
  "artifacts/api-server/src/routes/world-fixture-failure.ts": {
    surface: "plumbing",
    reason: "Telemetry beacon: the World's 3D-fixture load-failure reports land here; no member surface.",
  },
  "artifacts/api-server/src/routes/email-tracking.ts": {
    surface: "plumbing",
    reason: "Email open/click/unsubscribe tracking endpoints hit by mail clients; no member surface.",
  },
  "artifacts/api-server/src/routes/push.ts": {
    surface: "plumbing",
    reason: "Web-push plumbing: subscription registration and notification preferences behind the Settings card and the push sender; no page of its own.",
  },
  "artifacts/api-server/src/routes/job-notifications.ts": {
    surface: "plumbing",
    reason: "Generation-job notification delivery rail (pending poll + ack) behind the bell and device pings; no page of its own.",
  },
  "artifacts/api-server/src/routes/playlist.ts": {
    surface: "plumbing",
    reason: "The floating Bow Down Playlist widget's R2 track rail — a site-wide widget rather than a page feature; the playlist itself is hand-uploads only (owner ruling).",
  },
  /* routes/embed.ts carried a plumbing classification until Stack900
     C1: the Widgets Desk in Promote made the family partly
     feature-visible (the desk reads /api/embed/mine + the refcode
     rail), so the classification went stale by the census's own rule
     and was removed — the family now publishes with its remaining
     public embed/oEmbed endpoints named as its unseen remainder. */
  /* routes/provenance.ts carried a plumbing classification until
     S1000-R5 C01: the balanced template-span scan made the family
     partly feature-visible (lib/asset-library.ts builds
     /api/provenance/${kind}/${encodeURIComponent(id)}${suffix}), so
     the classification went stale by the census's own rule and was
     removed — the family now publishes with its unseen remainder
     named, same as embed.ts above. */
  /* Creator-tool rails: studio tools whose calling surfaces sit in the
     Visual Vibes editor, the Audio Studio, or docked desks — reached
     through shared client helpers past the page scan's one hop, so no
     feature entry carries them. The census carries each family by
     name; the reason names the tool. */
  "artifacts/api-server/src/routes/beat-samples.ts": {
    surface: "creator-tools",
    reason: "Beat Studio sample-library rail (create/list/delete + presigned upload) — a creator's durable uploaded sounds, called from Beat Studio through the shared lib/beat-sample-library helper past the page scan's one hop; no page of its own.",
  },
  /* The auto-clipper scan family (routes/generate/auto-clipper.ts)
     carried a creator-tools classification while it was banked ahead
     of its page (steps 2–3); step 4's /auto-clipper page + the
     FEATURE_PRICE_LINKS entry above now carry its endpoints, so the
     family is feature-visible and the classification is retired —
     a classification on a visible family is stale by the census law. */
  "artifacts/api-server/src/routes/generate/aspect-convert.ts": {
    surface: "creator-tools",
    reason: "Aspect-ratio converter rail (ratio list + convert) — an editor tool called through shared helpers; no page of its own.",
  },
  "artifacts/api-server/src/routes/generate/audio-ducking.ts": {
    surface: "creator-tools",
    reason: "Audio ducking rail — an editor/audio tool called through shared helpers; no page of its own.",
  },
  "artifacts/api-server/src/routes/generate/beat-sync.ts": {
    surface: "creator-tools",
    reason: "Beat-sync rail (+ info) — an editor tool called through shared helpers; no page of its own.",
  },
  "artifacts/api-server/src/routes/generate/bg-music.ts": {
    surface: "creator-tools",
    reason: "AI background-music rail (+ presets) — generates royalty-free video music inside the editor; no page of its own.",
  },
  "artifacts/api-server/src/routes/generate/bg-replacer.ts": {
    surface: "creator-tools",
    reason: "Video background-replacer rail — an editor tool called through shared helpers; no page of its own.",
  },
  "artifacts/api-server/src/routes/generate/bio-generator.ts": {
    surface: "creator-tools",
    reason: "Bio generator rail (generate-bio, 100 VB by owner ruling, + the platform list) — its callers sit on profile surfaces past the scan's one hop; no page of its own.",
  },
  "artifacts/api-server/src/routes/generate/broll-suggester.ts": {
    surface: "creator-tools",
    reason: "AI B-roll suggester rail — splits a script and suggests B-roll inside the editor; no page of its own.",
  },
  "artifacts/api-server/src/routes/generate/chapter-art.ts": {
    surface: "creator-tools",
    reason: "Chapter-art rail (+ styles) — an editor tool called through shared helpers; no page of its own.",
  },
  "artifacts/api-server/src/routes/generate/chapters.ts": {
    surface: "creator-tools",
    reason: "Video chapter-markers rail (ffmpeg silencedetect + transcription) — an editor tool; no page of its own.",
  },
  "artifacts/api-server/src/routes/generate/collage.ts": {
    surface: "creator-tools",
    reason: "Collage rail (+ layouts) — an editor tool called through shared helpers; no page of its own.",
  },
  "artifacts/api-server/src/routes/generate/ctr-predictor.ts": {
    surface: "creator-tools",
    reason: "Thumbnail CTR predictor rail (+ factors) — an AI scoring tool behind the thumbnail surfaces; no page of its own.",
  },
  "artifacts/api-server/src/routes/generate/desc-ab-test.ts": {
    surface: "creator-tools",
    reason: "Description A/B tester rail — AI-scores two description variants behind the publish surfaces; no page of its own.",
  },
  "artifacts/api-server/src/routes/generate/director-look.ts": {
    surface: "creator-tools",
    reason: "Director-look rail — an editor look tool called through shared helpers; no page of its own.",
  },
  "artifacts/api-server/src/routes/generate/end-screen.ts": {
    surface: "creator-tools",
    reason: "End-screen rail (+ info) — an editor tool called through shared helpers; no page of its own.",
  },
  "artifacts/api-server/src/routes/generate/gif-converter.ts": {
    surface: "creator-tools",
    reason: "Video-to-GIF converter rail — an editor tool called through shared helpers; no page of its own.",
  },
  "artifacts/api-server/src/routes/generate/hashtags.ts": {
    surface: "creator-tools",
    reason: "AI hashtag generator rail — behind the promote surfaces; no page of its own.",
  },
  "artifacts/api-server/src/routes/generate/improve-style.ts": {
    surface: "creator-tools",
    reason: "Style-improver rail — an AI assist behind the generation surfaces; no page of its own.",
  },
  "artifacts/api-server/src/routes/generate/intro-outro-ffmpeg.ts": {
    surface: "creator-tools",
    reason: "Intro/outro rail (+ styles) — an editor tool called through shared helpers; no page of its own.",
  },
  "artifacts/api-server/src/routes/generate/logo-animator.ts": {
    surface: "creator-tools",
    reason: "Logo animator rail (+ animations list) — a branding tool called through shared helpers; no page of its own.",
  },
  "artifacts/api-server/src/routes/generate/lyrics-generator.ts": {
    surface: "creator-tools",
    reason: "AI lyrics generator rail (100 VB per its header) — behind the song surfaces; no page of its own.",
  },
  /* Stack50 money-rails: podcast-intro.ts and podcast-multiplier.ts
     carried classifications here until the money-rails lane linked
     their priced endpoints to the Podcast tab feature
     (FEATURE_PRICE_LINKS) — both families are now partly
     feature-visible, so the census publishes them with their unseen
     remainders by name and the classifications came out (the census
     throws on a stale entry). */
  "artifacts/api-server/src/routes/generate/producer-tag-lifecycle.ts": {
    surface: "creator-tools",
    reason: "Producer-tag lifecycle rails (draft / approve / mine / settings) — the tag maker's ownership half; no page of its own.",
  },
  "artifacts/api-server/src/routes/generate/quote-finder.ts": {
    surface: "creator-tools",
    reason: "Podcast quotable-moment finder rail — behind the podcast surfaces; no page of its own.",
  },
  "artifacts/api-server/src/routes/generate/reaction-video.ts": {
    surface: "creator-tools",
    reason: "Reaction-video rail (+ options) — an editor tool called through shared helpers; no page of its own.",
  },
  "artifacts/api-server/src/routes/generate/reverse-video.ts": {
    surface: "creator-tools",
    reason: "Reverse-video rail — an editor tool called through shared helpers; no page of its own.",
  },
  "artifacts/api-server/src/routes/generate/scene-effects.ts": {
    surface: "creator-tools",
    reason: "Scene-effects rails (recipes + match) — an editor tool called through shared helpers; no page of its own.",
  },
  "artifacts/api-server/src/routes/generate/script-to-video.ts": {
    surface: "creator-tools",
    reason: "Script-to-video rail — a create tool called through shared helpers; no page of its own.",
  },
  /* Stack50 money-rails: show-notes.ts carried a classification here
     until the money-rails lane linked /api/show-notes to the Podcast
     tab feature (FEATURE_PRICE_LINKS) — the family is now
     feature-visible, so the census publishes it directly and the
     classification came out (the census throws on a stale entry). */
  "artifacts/api-server/src/routes/generate/silence-removal.ts": {
    surface: "creator-tools",
    reason: "Silence-removal rail (remove-silence) — an editor tool called through shared helpers; no page of its own.",
  },
  "artifacts/api-server/src/routes/generate/slideshow.ts": {
    surface: "creator-tools",
    reason: "Slideshow rail (+ transitions) — an editor tool called through shared helpers; no page of its own.",
  },
  "artifacts/api-server/src/routes/generate/social-analytics.ts": {
    surface: "creator-tools",
    reason: "Social analytics rails (analyze-post + trending-topics) — AI scoring behind the promote surfaces; no page of its own.",
  },
  "artifacts/api-server/src/routes/generate/storyboard.ts": {
    surface: "creator-tools",
    reason: "Storyboard generator rail (+ styles) — the generation half of storyboarding, behind the editor; no page of its own (the planner CRUD half is routes/storyboards.ts).",
  },
  "artifacts/api-server/src/routes/generate/testimonial.ts": {
    surface: "creator-tools",
    reason: "Testimonial-video rail (+ styles) — an editor tool called through shared helpers; no page of its own.",
  },
  "artifacts/api-server/src/routes/generate/text-animator.ts": {
    surface: "creator-tools",
    reason: "Animated-text rail (+ styles) — an editor tool called through shared helpers; no page of its own.",
  },
  "artifacts/api-server/src/routes/generate/thumb-bg.ts": {
    surface: "creator-tools",
    reason: "Thumbnail-background rail (+ styles) — behind the thumbnail surfaces; no page of its own.",
  },
  "artifacts/api-server/src/routes/generate/thumb-extract.ts": {
    surface: "creator-tools",
    reason: "Thumbnail-extraction rail — an editor tool called through shared helpers; no page of its own.",
  },
  "artifacts/api-server/src/routes/generate/thumbnail-text.ts": {
    surface: "creator-tools",
    reason: "Thumbnail-text optimizer rail (+ styles) — behind the thumbnail surfaces; no page of its own.",
  },
  "artifacts/api-server/src/routes/generate/transitions.ts": {
    surface: "creator-tools",
    reason: "Transitions rails (list + apply) — an editor tool called through shared helpers; no page of its own.",
  },
  "artifacts/api-server/src/routes/generate/video-dub.ts": {
    surface: "creator-tools",
    reason: "Video-dub rails (dub-video + languages) — the translator's rail behind the editor; no page of its own.",
  },
  "artifacts/api-server/src/routes/generate/video-merger.ts": {
    surface: "creator-tools",
    reason: "Video-merger rails (merge-videos + transitions) — an editor tool called through shared helpers; no page of its own.",
  },
  "artifacts/api-server/src/routes/generate/video-styles.ts": {
    surface: "creator-tools",
    reason: "Video-style rails (apply + list) — an editor tool called through shared helpers; no page of its own.",
  },
  "artifacts/api-server/src/routes/generate/video-titles.ts": {
    surface: "creator-tools",
    reason: "AI video-title generator rail (+ styles) — behind the publish surfaces; no page of its own.",
  },
  "artifacts/api-server/src/routes/generate/video-trim.ts": {
    surface: "creator-tools",
    reason: "Video-trim rail — an editor tool called through shared helpers; no page of its own.",
  },
  "artifacts/api-server/src/routes/generate/virtual-bg.ts": {
    surface: "creator-tools",
    reason: "Virtual-background rails (apply + list) — behind the live/editor background surfaces; no page of its own.",
  },
  "artifacts/api-server/src/routes/generate/voice-effects.ts": {
    surface: "creator-tools",
    reason: "Voice-effect rails (apply + list) — an audio tool called through shared helpers; no page of its own.",
  },
  "artifacts/api-server/src/routes/generate/voice-personas.ts": {
    surface: "creator-tools",
    reason: "Voice-persona rails (saveable vocal identities for song generation) — behind the song surfaces; no page of its own.",
  },
  "artifacts/api-server/src/routes/generate/voiceover-pro.ts": {
    surface: "creator-tools",
    reason: "Voiceover-pro rails (+ voices) — an audio tool called through shared helpers; no page of its own.",
  },
  "artifacts/api-server/src/routes/generate/volume-norm.ts": {
    surface: "creator-tools",
    reason: "Volume-normalize rail — an editor/audio tool called through shared helpers; no page of its own.",
  },
  "artifacts/api-server/src/routes/generate/watermark.ts": {
    surface: "creator-tools",
    reason: "Watermark rails (add + positions) — the member-facing watermark tool behind the editor (distinct from the house export watermark); no page of its own.",
  },
  "artifacts/api-server/src/routes/proxy-editing.ts": {
    surface: "creator-tools",
    reason: "Proxy-editing rails (generate / prefs / relink-check) — the editor's proxy-media machinery; no page of its own.",
  },
  "artifacts/api-server/src/routes/sound-fit.ts": {
    surface: "creator-tools",
    reason: "Sound-fit rails (coverage / fit / stack) — 'sounds that fit this' docked in CREATE (Audio Studio / Sound Library); no page of its own.",
  },
  "artifacts/api-server/src/routes/storyboards.ts": {
    surface: "creator-tools",
    reason: "Storyboard planner CRUD (boards + panels) — the member's video-plan store behind the editor's planning surface; no page of its own.",
  },
  /* routes/content-plans.ts carried a creator-tools classification
     until S1000-R5 C01: the balanced template-span scan made the
     family partly feature-visible, so the classification went stale
     by the census's own rule and was removed. */
  /* Live rails: the Go Live machinery — streams are run from the World
     and the /go-live surface through shared helpers past the scan's
     one hop, so no feature entry carries these families. */
  "artifacts/api-server/src/routes/live-battles.ts": {
    surface: "live",
    reason: "Live-battles rails (challenge / accept / start / tally / finalize) — the versus-battle machinery behind the live surfaces; no page of its own.",
  },
  "artifacts/api-server/src/routes/live-captions.ts": {
    surface: "live",
    reason: "Live-captions rails (languages / segments / settings) — the caption machinery behind the live surfaces; no page of its own.",
  },
  "artifacts/api-server/src/routes/live-chat.ts": {
    surface: "live",
    reason: "Live-chat rails (read / post / mute) — the stream chat behind the live surfaces; no page of its own.",
  },
  "artifacts/api-server/src/routes/live-highlights.ts": {
    surface: "live",
    reason: "Live-highlight proposals rail — behind the live surfaces; no page of its own.",
  },
  "artifacts/api-server/src/routes/live-moderators.ts": {
    surface: "live",
    reason: "Live-moderator rails (list / assign / my-role) — the channel-moderation machinery; the /go-live panel reads its own profile-gated contract, so no feature entry carries these endpoints.",
  },
  "artifacts/api-server/src/routes/live-prefs.ts": {
    surface: "live",
    reason: "Live-preferences rail — the streamer's saved live settings behind the live surfaces; no page of its own.",
  },
  "artifacts/api-server/src/routes/live-stage-manager.ts": {
    surface: "live",
    reason: "Stage Manager control rails (state / mute / unpin) — the live stage's control surface; no page of its own.",
  },
  "artifacts/api-server/src/routes/live-tips.ts": {
    surface: "live",
    reason: "Live-tips rail — tip reads behind the live surfaces (World stage tips ride the World rails); no page of its own.",
  },
  "artifacts/api-server/src/routes/live-widgets.ts": {
    surface: "live",
    reason: "Live-widget rails (widgets + tip-goal) — the on-stream widget machinery; no page of its own.",
  },
  /* routes/now-playing.ts carried a live classification until
     S1000-R5 C01: the balanced template-span scan made the family
     partly feature-visible, so the classification went stale by the
     census's own rule and was removed. */
  /* World rails. */
  "artifacts/api-server/src/routes/world-contests.ts": {
    surface: "world",
    reason: "World Contests + Winners' Circle rails — entered inside the World; the 2D winners pages carry their own reads, so no feature entry carries these endpoints.",
  },
  "artifacts/api-server/src/routes/world-court-season.ts": {
    surface: "world",
    reason: "World court-season rail (THE-GAME Ring 4) — read inside the World; no page of its own.",
  },
  "artifacts/api-server/src/routes/world-show-invites.ts": {
    surface: "world",
    reason: "World show-invite rails (invite / mine / accept / decline, Ring 3.8) — sent and answered inside the World's Kingdom Board show-invite panels; no page of its own.",
  },
  /* routes/the-crowns.ts carried a world classification until
     S1000-R5 C01: the balanced template-span scan made the family
     partly feature-visible, so the classification went stale by the
     census's own rule and was removed. */
  /* Social / community rails behind hub surfaces. */
  "artifacts/api-server/src/routes/co-posts.ts": {
    surface: "social",
    reason: "Co-post rails (invite / accept / decline / withdraw / mine) — collaborative posting behind the social surfaces, reached past the scan's one hop; no page of its own.",
  },
  "artifacts/api-server/src/routes/co-releases.ts": {
    surface: "social",
    reason: "Co-release rails (invite / accept / amend-split / attribution / withdraw) — collaborative releases with splits, behind the social surfaces; no page of its own.",
  },
  "artifacts/api-server/src/routes/comment-controls.ts": {
    surface: "social",
    reason: "Creator comment-control rails (held comments / comment settings / actions) — moderation behind the profile surfaces; no page of its own.",
  },
  "artifacts/api-server/src/routes/evergreen.ts": {
    surface: "social",
    reason: "Evergreen content-recycling rails (candidates / proposals / approve / settings) — behind the promote surfaces; no page of its own.",
  },
  "artifacts/api-server/src/routes/supporter-board.ts": {
    surface: "social",
    reason: "Supporter-board rails (by-slug board + opt-in/out + my settings) — the public supporter wall behind profile surfaces; no page of its own.",
  },
  "artifacts/api-server/src/routes/cover-fridays.ts": {
    surface: "social",
    reason: "Cover Fridays ritual read — behind the challenges surfaces; no page of its own.",
  },
  /* Money rails behind the dashboards. (The royalties family used to
     sit here; its insights rail became feature-visible through the
     2026-11-03 FEATURE_PRICE_LINKS entry, so the census now publishes
     the family's unseen remainder by name instead.) */
  "artifacts/api-server/src/routes/courses.ts": {
    surface: "money",
    reason: "Creator Courses rails (catalog / curriculum / learn / progress / mine) — courses are sold products run from creator storefronts and the learn surface; no standalone page feature carries the family.",
  },
  "artifacts/api-server/src/routes/performance-bookings.ts": {
    surface: "money",
    reason: "Performance-booking escrow rails (book / fund / respond / complete / release) — behind the bookings surfaces; no page of its own.",
  },
  "artifacts/api-server/src/routes/plain-deals.ts": {
    surface: "money",
    reason: "Plain-deals rails (draft / sign / amend / decline / withdraw) — plain-language deal contracts behind the brand-deals surfaces; no page of its own.",
  },
  "artifacts/api-server/src/routes/publishing-splits.ts": {
    surface: "money",
    reason: "Publishing-split rails (create / confirm / dispute / sheet) — songwriter split agreements behind the money surfaces; no page of its own.",
  },
  /* Profile-hosting's classification stood here until Stack-200
     M4 built the hosting door (census item A5): the family is now
     partly feature-visible through the door's surface, so the
     entry was removed at JOIN12 — a classification on a visible
     family is stale and generation throws on it. */
  /* Store rails. */
  /* routes/feature-verse.ts carried a store classification until
     S1000-R5 C01: the balanced template-span scan made the family
     partly feature-visible, so the classification went stale by the
     census's own rule and was removed. */
  "artifacts/api-server/src/routes/shopify-bridge.ts": {
    surface: "store",
    reason: "Shopify CSV bridge rails (import preview/commit, export customers/orders/products) — the Sell Everything storefront's migration door; no page of its own.",
  },
  "artifacts/api-server/src/routes/theme-kit.ts": {
    surface: "store",
    reason: "Theme-pack rails (creator packs / purchase / publish / kit manifests + downloads / look) — the theme-pack marketplace behind the branding surfaces; no page of its own.",
  },
};

/** Docked surfaces: real features that live as a tab, panel, or mode
    inside a host page and own no route of their own, so the route
    table never discovers them (the wave-3/4 surfaces are mostly
    these). CLASSIFICATION only — the surface's identity, its door,
    its host, and where its facts come from; facts themselves are
    extracted exactly like every other entry's:
      name ........ an en.json field (the surface's own label), or a
                    literal when the panel's heading is inline JSX
      description . en.json prose fields (gated by deepeningTextOk),
                    or a literal when the surface has NO designated
                    prose anywhere — its panel copy is inline JSX,
                    which the generator never quotes; the literal is
                    marked as reviewed classification in the entry's
                    descriptionSource, never dressed as extracted copy
      prices ...... pricesFor() over the entry's endpoints against
                    CREDIT_COSTS, like any route entry; every endpoint
                    in pricedEndpoints MUST yield a price or generation
                    throws — a docked surface's price fact cannot rot
      variants .... priceVariants: a second, override-form price the
                    same endpoint charges (e.g. clean vs branded),
                    extracted from the named server constant and
                    carried on the base price as `variants`, never as
                    a replacement for the registry's base price
    A missing host, a duplicate id, or an unusable description fails
    the whole generation — a stale docked entry is worse than none. */
const DOCKED_FEATURES = [
  {
    /* Funding goals (Stack-100 #3): one active goal on the creator's
       public tip page — a setting inside the Tip Jar desk plus the
       goal bar on /tips/:handle; no route of its own. Progress is
       derived server-side from real paid tips only (the tip_jar_tips
       rows the checkout rail marks paid) — tip intent never counts —
       so there is no Visual Bucs price to quote: pricedEndpoints
       stays empty (the order-bumps precedent). */
    id: "funding-goals",
    name: { text: "Funding Goals" },
    path: "/tips",
    hostPath: "/tips",
    stage: "money",
    description: {
      text: "Set one funding goal on your tip page — a target amount and what it's for, like a new microphone. The public page shows progress filled only by tips that actually completed payment, and celebrates when the goal is reached. Reached goals stay in your Tip Jar history.",
    },
    endpoints: ["/api/tips/goal", "/api/tips/settings", "/api/tips/page/:param", "/api/tips/dashboard"],
    pricedEndpoints: [],
  },
  {
    id: "tab-tutorials",
    name: { ns: "tutorials", field: "heading" },
    path: "/academy?tab=tutorials",
    hostPath: "/academy",
    description: { nsFields: [["tutorials", "sub"]] },
    endpoints: ["/api/tutorials", "/api/tutorials/:param/progress", "/api/tutorials/mine/progress"],
    pricedEndpoints: ["/api/tutorials"],
  },
  {
    id: "live-guests-backstage",
    name: { text: "Guests & Backstage" },
    path: "/go-live",
    hostPath: "/go-live",
    description: {
      text: "Bring guests onto your live stream without giving them an account: send a private invite link, they land in a backstage greenroom with its own chat, and you bring them on stage — or move them back — whenever you are ready. Invite links are shown once and can be revoked anytime.",
    },
    endpoints: ["/api/live-streams/:param/guest-invites", "/api/live-streams/:param/guests", "/api/live-streams/:param/backstage/messages", "/api/live-guest-invites/:param"],
    pricedEndpoints: ["/api/live-streams/:id/guest-invites"],
  },
  {
    id: "rtmp-ingest",
    name: { text: "Stream Key (RTMP Ingest)" },
    path: "/go-live",
    hostPath: "/go-live",
    description: {
      text: "Streaming from other software isn't open yet — it arrives with the launch setup. Until then the site won't hand out a stream key that can't connect; a key made earlier can still be revoked. Your built-in Go Live studio works today.",
    },
    endpoints: ["/api/live-streams/ingest-key", "/api/live-streams/ingest-key/regenerate", "/api/live-streams/ingest-key/reveal", "/api/live-streams/ingest-key/revoke"],
    pricedEndpoints: ["/api/live-streams/ingest-key"],
  },
  {
    id: "tab-dj-set-prep",
    name: { ns: "djSets", field: "title" },
    path: "/my-projects?tab=songs",
    hostPath: "/my-projects",
    description: { nsFields: [["djSets", "intro"], ["djSets", "freeNote"]] },
    endpoints: ["/api/dj/library", "/api/dj/analyze", "/api/dj/crates"],
    pricedEndpoints: ["/api/dj/analyze"],
  },
  {
    id: "mode-playlist-pitch",
    name: { text: "Playlist Pitch" },
    path: "/label-pitch?mode=playlists",
    hostPath: "/label-pitch",
    description: { nsFields: [["playlistPitch", "heroDescription"], ["playlistPitch", "deadlinesIntro"]] },
    endpoints: ["/api/playlist-pitch/kit", "/api/playlist-pitch/tracker", "/api/playlist-pitch/tracker/:param", "/api/playlist-pitch/deadlines", "/api/playlist-pitch/deadlines/:param", "/api/playlist-pitch/packet/:param", "/api/playlist-pitch/releases"],
    pricedEndpoints: ["/api/playlist-pitch/kit", "/api/playlist-pitch/tracker"],
  },
  {
    id: "paid-series",
    name: { text: "Paid Series" },
    path: "/store/buy/series/:id",
    pageFile: "artifacts/bow-down-visuals/src/pages/store-buy.tsx",
    stage: "money",
    access: "public",
    description: {
      text: "Sell a whole series as one unlock: price the series on its own page, and fans pay once to open every episode in it. Buyers watch from the series page the moment they unlock; anyone who has not paid sees a locked shelf. Setting a series up and pricing it costs nothing — the price is yours to set.",
    },
    endpoints: ["/api/store/item/:param/:param"],
    pricedEndpoints: [],
  },
  {
    id: "lead-magnets",
    name: { text: "Lead Magnets" },
    path: "/store/dashboard",
    hostPath: "/store/dashboard",
    description: {
      text: "Price a store product at zero and it becomes a lead magnet: instead of checking out, fans claim it with their email address, and the claim joins your audience list. It is the free-sample door into your store — set it up in the store dashboard on any digital product.",
    },
    endpoints: ["/api/storefront/claim"],
    pricedEndpoints: ["/api/storefront/claim"],
  },
  {
    /* Order bumps (Stack-100 #3, feature #13): a seller setting inside
       the store dashboard's Products tab plus a tick box on the
       product page — no route of its own. The rail charges real money
       through the storefront checkout at the seller-set product price
       (or a seller-set percent off it); there is no Visual Bucs price
       to quote, so pricedEndpoints stays empty — the paid-series
       precedent. */
    id: "order-bumps",
    name: { text: "Add-on Offers (Order Bumps)" },
    path: "/store/dashboard",
    hostPath: "/store/dashboard",
    stage: "money",
    description: {
      text: "Attach one of your other products as an add-on: buyers see a tick box and can add it to the same single checkout, at its listed price or a percent off you set, as its own line on the order. Works on store products, shop cart items, and digital tracks, videos, and series.",
    },
    endpoints: ["/api/storefront/products/:param/bump", "/api/storefront/checkout", "/api/shops/:param/products/:param/bump", "/api/storefronts/checkout", "/api/store/item/:param/:param/bump", "/api/store/checkout"],
    pricedEndpoints: [],
  },
  {
    id: "product-drops",
    name: { text: "Product Drops" },
    path: "/storefront/product/:id",
    hostPath: "/store/dashboard",
    description: {
      text: "Schedule any store product to drop at a future moment: until then its page is a countdown with an email capture (fans join your list), it cannot be bought early, and at the moment it goes live everyone on the list gets exactly one email. Set it up in the store dashboard.",
    },
    endpoints: ["/api/storefront/products/:param/drop", "/api/storefront/products/:param/drop/capture"],
    pricedEndpoints: [],
  },
  {
    /* Post-purchase upsell (Stack-100 #3, Wave 3): the SAME add-on
       designation as the order bump, offered once right after a
       purchase completes on the order-success moment and charged in
       one click off the saved payment method through its own
       PaymentIntent. Docked at the money stage with the store rail;
       real-money Stripe pricing at the seller-set product price, so
       pricedEndpoints stays empty (the order-bumps precedent). */
    id: "post-purchase-upsell",
    name: { text: "Post-Purchase One-Click Add-on" },
    path: "/store/dashboard",
    hostPath: "/store/dashboard",
    stage: "money",
    description: {
      text: "If a buyer skipped your add-on at checkout, it's offered once more right after they pay: one click charges the card they just used at your listed price or percent off, and it arrives as its own order. Same add-on setting as checkout bumps.",
    },
    endpoints: [
      "/api/storefront/verify",
      "/api/storefront/orders/:param/upsell",
      "/api/storefront/orders/:param/upsell/accept",
      "/api/storefront/orders/:param/upsell/decline",
    ],
    pricedEndpoints: [],
  },
  {
    id: "social-proof",
    name: { ns: "social-proof", field: "title" },
    path: "/settings",
    hostPath: "/settings",
    description: { nsFields: [["social-proof", "description"]] },
    endpoints: ["/api/social-proof/me", "/api/social-proof/refresh", "/api/social-proof/visibility"],
    pricedEndpoints: ["/api/social-proof/refresh"],
  },
  {
    id: "identity-sets",
    name: { ns: "artistVault", field: "identityTitle" },
    path: "/artist-vault",
    hostPath: "/artist-vault",
    description: { nsFields: [["artistVault", "identityBlurb"]] },
    endpoints: ["/api/artist-vaults/:param/identity-photos", "/api/artist-vaults/:param/identity-photos/:param"],
    pricedEndpoints: ["/api/artist-vaults/:id/identity-photos"],
  },
  {
    id: "pro-finishing-export",
    name: { text: "Pro Finishing Export" },
    path: "/video-editor",
    hostPath: "/video-editor",
    description: {
      text: "The editor's finishing door: export your final video in the pro finishing formats — ProRes and DNxHR in a MOV file, or an FCPXML timeline — with resolution, frame rate, and watermark control, instead of the standard web export.",
    },
    endpoints: ["/api/export-final-video", "/api/export-quality", "/api/export-quality/estimate"],
    pricedEndpoints: ["/api/export-final-video", "/api/export-quality", "/api/export-quality/estimate"],
  },
  {
    /* The Smart Reframe card docked in the editor's Export tab
       (Stack-20): no route of its own, and the editor page's one-hop
       endpoint scan never reaches the card's rail — without this entry
       the base had no reframe feature at all, and the 200 VB rail was
       invisible to the operator. Name + prose are the card's own
       en.json fields (videoEditor.subjectReframe), including its
       centre-crop honesty note. */
    id: "smart-reframe",
    name: { ns: "videoEditor", field: "subjectReframe.title" },
    path: "/video-editor",
    hostPath: "/video-editor",
    description: { nsFields: [["videoEditor", "subjectReframe.subtitle"], ["videoEditor", "subjectReframe.trackingNote"]] },
    endpoints: ["/api/auto-reframe"],
    pricedEndpoints: ["/api/auto-reframe"],
  },
  {
    /* Thy Cheat Code's morning brief: a panel inside the dashboard's
       command center, no route of its own. Its description rides the
       command namespace's own prose — including the fallback line the
       panel itself shows when the written narrative can't be produced
       (Stack-20: the brief then serves the real numbers digest,
       flagged, instead of failing). The endpoint charges nothing and
       has no registry row, so pricedEndpoints stays empty — the
       paid-series precedent. */
    id: "morning-brief",
    name: { ns: "command", field: "brief_label" },
    path: "/dashboard",
    hostPath: "/dashboard",
    description: { nsFields: [["command", "subtitle"], ["command", "brief_narrative_unavailable"], ["command", "brief_draft_note"]] },
    endpoints: ["/api/command/brief"],
    pricedEndpoints: [],
  },
  {
    /* Email automations: a section inside the Email List page, no
       route of its own. The intro is the surface's own prose and
       carries the whole truth — the three triggers (a purchase, an
       unfinished checkout, an ended membership), off until switched
       on, forward-only, unsubscribes never emailed. The rail charges
       nothing (no charge call exists on the automations path), so
       pricedEndpoints stays empty. */
    id: "email-automations",
    name: { ns: "email-list", field: "automations" },
    path: "/email-list",
    hostPath: "/email-list",
    description: { nsFields: [["email-list", "automations_intro"]] },
    endpoints: ["/api/email-list/lists/:param/automations/:param"],
    pricedEndpoints: [],
  },
  {
    /* One Fan Graph (Stack-29, feature #11): a tab inside the Email
       List desk, no route of its own. The name and description ride
       the desk's own en.json Fan Graph prose — the intro carries the
       whole truth: followers, subscribers, members and buyers merged
       into one record per fan, read-only, and only the signed-in
       creator's own fans. The endpoint charges nothing (a pure
       aggregation read — no charge call exists on the path), so
       pricedEndpoints stays empty — the email-automations precedent.
       The endpoint is concrete (no :param), so the chat door lands
       on the desk itself. */
    id: "fan-graph",
    name: { ns: "email-list", field: "fan_graph" },
    path: "/email-list",
    hostPath: "/email-list",
    description: { nsFields: [["email-list", "fan_graph_intro"], ["email-list", "fan_seg_intro"]] },
    endpoints: [
      "/api/email-list/fan-graph",
      /* Fan-graph phase 2 (Stack-100 #3 W3): saved segments over the
         same graph + one-click send through the existing desk. Same
         docked surface, same free read/send desk — no charge exists
         on these paths either, so pricedEndpoints stays empty. */
      "/api/email-list/fan-segments",
      "/api/email-list/fan-segments/:param",
      "/api/email-list/fan-segments/preview",
      "/api/email-list/fan-segments/send",
    ],
    pricedEndpoints: [],
  },
  {
    /* The playlist pitch packet: a panel inside the Playlist Pitch
       mode that builds itself from the release record — links
       included (the presave / smartlink is the record's real one,
       resolved by the canonical presave URL builder; Stack-20 made
       the packet read it instead of a stale copy). Its intro is the
       panel's own prose: real data only, gaps listed as missing,
       never made up. Building a packet charges nothing — the 200 VB
       rail on this mode is the pitch kit, a different endpoint. */
    id: "playlist-pitch-packet",
    name: { ns: "playlistPitch", field: "packetTitle" },
    path: "/label-pitch?mode=playlists",
    hostPath: "/label-pitch",
    description: { nsFields: [["playlistPitch", "packetIntro"]] },
    endpoints: ["/api/playlist-pitch/packet/:param"],
    pricedEndpoints: [],
  },
  {
    /* Wallpapers & Themes (Stack-28, A6-K1): a desk docked into
       /create as a panel and into the Branding Kit as a tab — no
       route of its own, so the route table never discovered it and
       the operator knew nothing about it: no entry, no price, no
       endpoint. Name is the desk's own en.json title; the description
       is a reviewed literal (the desk's prose is inline JSX plus its
       short en.json subtitle, neither of which carries the King's Set
       or the branded/clean truth). Prices ride the registry like any
       entry: the branded render is 0 (free) and the screensaver loop
       render is 400. The clean (unbranded) render is the SAME render
       endpoint at 400 via the rail's overrideCost charge — it is
       represented as a price VARIANT on the render price (sourced
       from the server's CLEAN_RENDER_COST constant, verified at
       generation time), never as a second registry price and never
       as a cross-check against the 0-cost branded entry. Generating
       art on the desk rides /api/generate-artist-image, whose
       registry price attaches through the endpoint list like any
       other entry's. Stack1400 (price-accuracy audit #6): the pack
       of 10 clean wallpapers (/api/wallpapers/pack-of-10, one flat
       500 charge for exactly ten renders) is a desk rail too, so it
       rides endpoints + pricedEndpoints here — without this the
       regen carried the 500 only on the aggregate Create/Branding
       entries that scan the desk as a panel, never on this entry. */
    id: "wallpapers-desk",
    name: { ns: "wallpapers", field: "title" },
    path: "/create?panel=wallpapers",
    hostPath: "/create",
    description: {
      text: "Wallpapers, lock screens, screensavers and matched theme packs for phones, tablets and computers — pick or generate art, render it at exact device pixels, and build a profile theme from its colors. Branded renders are free, and the King's Set starter pack is waiting on the desk.",
    },
    endpoints: ["/api/wallpapers/render", "/api/wallpapers/screensaver-render", "/api/wallpapers/pack-download", "/api/wallpapers/pack-of-10", "/api/generate-artist-image"],
    pricedEndpoints: ["/api/wallpapers/render", "/api/wallpapers/screensaver-render", "/api/wallpapers/pack-of-10"],
    priceVariants: [
      { endpoint: "/api/wallpapers/render", feature: "Wallpaper Render (clean — unbranded)", constant: "CLEAN_RENDER_COST" },
    ],
  },
  {
    /* World locks (Stack-28, A6-K3): the palace's lock rails live
       inside the World page's admin panel — no route of their own —
       so the operator's HANDS knew locks (the tier-4 world.* tools)
       while its KNOWLEDGE did not: no entry, none of the five lock
       endpoints, no way to explain a door lock vs a lock-out, its
       duration, or that the lock card a member sees is not a glitch.
       Name + description are reviewed literals (precedent:
       live-guests-backstage / rtmp-ingest — the panel's copy is
       inline JSX the generator never quotes). The rails charge
       nothing, so pricedEndpoints stays empty — the paid-series /
       morning-brief precedent. Durations in the description are the
       code's own: WORLD_LOCK_DEFAULT_MINUTES = 60 (1 hour) and
       WORLD_LOCK_MAX_MINUTES = 7 * 24 * 60 (7 days) in
       routes/world.ts, re-derived by the KB test. */
    id: "world-locks",
    name: { text: "World Locks" },
    path: "/world",
    hostPath: "/world",
    description: {
      text: "Palace admins can lock a room's door — the people inside stay, and nobody new joins — or lock one person out of a room for a time: 1 hour by default, up to 7 days. A lock is not a glitch: the World shows an honest card saying which lock it is and, for a person lock, how long is left.",
    },
    endpoints: ["/api/world/locks", "/api/world/locks/door/lock", "/api/world/locks/door/unlock", "/api/world/locks/person/lock", "/api/world/locks/person/unlock"],
    pricedEndpoints: [],
  },
  {
    /* Photo Desk (Stack 400 follow-on, world-photo-design lane):
       the Photo Studio family's in-World station — a palace
       station in the Create Wing (lib/world/stations.ts
       "photo-desk", members-only), not a route, so the route
       table cannot discover it and the page scan never reaches
       its benches: without this entry the operator knew the 2D
       Photo Studio but had never heard of the desk a member
       standing in the World is actually using. Name is the
       station's own name (its panel heading agrees); description
       is a reviewed literal (the desk's copy is inline JSX /
       locale defaultValues the generator never quotes). Every
       fact is the desk's own: six benches on the family's rails
       (lib/world/photo-desk.ts), one shared intake on the free
       upload door, prices from CREDIT_COSTS. The product-photo
       rail's lifestyle form rides priceVariants: the rail
       charges it from its own LIFESTYLE_CREDITS constant (150,
       owner-ratified Nov 7, 2026), extracted here against the
       registry's packshot base (100) — the wallpapers-desk
       variant precedent. (Since A-07, owner ruling 2026-11-11,
       the registry ALSO records the lifestyle form as its own
       row, carried by the Branding Shop tab via
       FEATURE_PRICE_LINKS; this desk's variant extraction is
       unchanged.) */
    id: "photo-desk",
    name: { text: "Photo Desk" },
    path: "/world",
    hostPath: "/world",
    access: "members",
    description: {
      text: "The Photo Studio inside the World, at the Photo Desk in the Create Wing: remove a background, swap in an AI backdrop, generate a background plate, enhance a photo, or make a headshot or product shot — packshot or lifestyle. Photos arrive through the free upload door.",
    },
    endpoints: ["/api/remove-background", "/api/photo-backdrop", "/api/photo-backdrop/status", "/api/bg-generate", "/api/bg-generate/status", "/api/photo-enhance", "/api/generate-headshot", "/api/generate-product-photo", "/api/ai-page-designer/upload"],
    pricedEndpoints: ["/api/remove-background", "/api/photo-backdrop", "/api/bg-generate", "/api/photo-enhance", "/api/generate-headshot", "/api/generate-product-photo"],
    priceVariants: [
      { endpoint: "/api/generate-product-photo", feature: "Product Photo (Lifestyle)", constant: "LIFESTYLE_CREDITS" },
    ],
  },
  {
    /* AI Page Designer bench (Stack 400 follow-on,
       world-photo-design lane): the /artist-setup designer's
       in-World bench, stacked under the creator-profile card
       on the My Studio board (the World's profile desk) — no
       route of its own, and the route table's /artist-setup
       entry describes the 2D page, not this bench. Name is the
       designer's own; description is a reviewed literal (the
       bench's copy is inline JSX / locale defaultValues).
       Facts are the bench's own (lib/world/
       page-designer-bench.ts): the theme, bio and banner rails
       at their registry prices, the free upload door, and
       every result applied on the profile's own PUT rail —
       the bench reads and writes /api/creator-profiles/me,
       so that endpoint rides the entry too (it carries no
       registry price and charges nothing). */
    id: "page-designer-bench",
    name: { text: "AI Page Designer" },
    path: "/world",
    hostPath: "/world",
    access: "members",
    description: {
      text: "The AI Page Designer inside the World, at the profile desk on the My Studio board: design your creator profile's theme, write its bio, and make its banner art, then apply each result straight to your profile — the profile setup designer, without leaving the World.",
    },
    endpoints: ["/api/ai-page-designer/theme", "/api/ai-page-designer/bio", "/api/ai-page-designer/banner", "/api/ai-page-designer/upload", "/api/creator-profiles/me"],
    pricedEndpoints: ["/api/ai-page-designer/theme", "/api/ai-page-designer/bio", "/api/ai-page-designer/banner"],
  },
  {
    /* Spoken replies (QC-200 fix #14): the operator's own voice-out
       surface — a toggle at the top of the Thy Cheat Code chat drawer
       plus a speak button on each of his replies (components/
       ThyCheatCodeChat.tsx + ChatSpeakButton.tsx, mounted from the
       App root on every page, so no route or page of its own; the
       Dashboard stands as host door, the morning-brief precedent for
       a surface that lives in the members' chrome). The rail
       (routes/chat-speak.ts) has charged 100 VB per spoken reply
       since the owner's Oct 20, 2026 ruling, yet the knowledge base
       carried NO entry for it: the feature index told the operator
       "if it is not listed here, it does not exist", so asked "can
       you read your reply out loud?" it denied the feature and
       offered Voiceover instead (Sitting C, Q159). Name is the
       drawer's own toggle wording ("Turn on spoken replies — hear
       Thy Cheat Code out loud"); description is a reviewed literal
       (the panel copy is inline JSX / component constants, never
       quoted), carrying the rail's honesty states: replays are free,
       a failed speak is refunded, and while the voice is still being
       cast (server voice env unset) the chat says so and charges
       nothing. The price itself rides pricedEndpoints from
       CREDIT_COSTS, cross-checked against CHAT_SPEAK_CREDITS in
       SERVER_PRICE_LINKS. Carrying both endpoints also makes the
       chat-speak route family fully feature-visible, retiring its
       SERVER_FAMILY_CLASSIFICATIONS entry below. */
    id: "spoken-replies",
    name: { text: "Spoken Replies" },
    path: "/dashboard",
    hostPath: "/dashboard",
    stage: "account",
    access: "members",
    description: {
      text: "Thy Cheat Code can read his chat replies aloud in his own voice, right inside this chat: turn on spoken replies at the top of the chat, then tap the speak button on a reply to hear it out loud. Replays are free and a failed speak is refunded; while his voice is still being cast, nothing is charged.",
    },
    endpoints: ["/api/chat/speak", "/api/chat/speak/status"],
    pricedEndpoints: ["/api/chat/speak"],
  },
];

/** en.json lookup for a docked spec field: a plain key, or a dotted
    path ("subjectReframe.title") into a nested namespace object —
    surfaces whose copy lives in a sub-namespace (the editor's cards)
    still extract from their own designated prose. */
function enField(en, ns, field) {
  let node = en[ns];
  for (const part of field.split(".")) {
    if (node === null || typeof node !== "object") return undefined;
    node = node[part];
  }
  return node;
}

function resolvePageFile(spec) {
  const base = path.join(REPO_ROOT, spec);
  for (const cand of [base + ".tsx", base + ".ts", path.join(base, "index.tsx"), path.join(base, "index.ts")]) {
    if (existsSync(cand)) return rel(cand);
  }
  return spec + ".tsx"; // unresolved — surfaces in the coverage report
}

function main() {
  const en = JSON.parse(read(path.join(FE_SRC, "locales", "en.json")));
  const { routes, pageImport } = extractApp();
  const matrix = extractRouteMatrix();
  const sidebar = extractSidebar(en);
  const desks = extractDesks();
  const guides = extractGuides();
  const creditCosts = extractCreditCosts();
  const seoPages = extractSeoPages();
  const packs = extractPacks();
  const serverConstants = extractServerCostConstants();

  /* Duration-tiered rails: extract each linked table and verify it
     against the registry and the serving route before anything is
     built on it (drift throws — see TIERED_PRICE_LINKS). */
  const tieredPrices = new Map(); // endpoint -> { tiers, tiersSource }
  for (const link of TIERED_PRICE_LINKS) {
    const fileLabel = `artifacts/api-server/src/${link.routeFile}`;
    const src = read(path.join(API_SRC, link.routeFile));
    const servesPath = link.servesPath ?? link.endpoint.replace("/api", "");
    if (!src.includes(`"${servesPath}"`)) {
      throw new Error(`tiered prices: ${fileLabel} no longer serves ${link.endpoint}`);
    }
    const tableFile = link.tableFile ?? link.routeFile;
    const tableLabel = `artifacts/api-server/src/${tableFile}`;
    /* A rail that imports its tier table from another rail's file
       (tableFile) keeps the shared-table claim checked, not trusted:
       the song rail must still import SONG_PRICE_TIERS /
       creditCostForLength from music-audio.ts. (Scoped to the song
       table at the stack1400 join: the lip-sync links' route file
       never names its table constant — its tiers live in
       lib/lip-sync-jobs.ts beside the charging function.) */
    if (link.tableFile && link.tableConstant === "SONG_PRICE_TIERS") {
      if (!src.includes(link.tableConstant) || !src.includes("creditCostForLength")) {
        throw new Error(`tiered prices: ${fileLabel} no longer imports ${link.tableConstant} / creditCostForLength from its shared table file (${tableLabel})`);
      }
    }
    const tableSrc = tableFile === link.routeFile ? src : read(path.join(API_SRC, tableFile));
    const tiers = extractPriceTiers(tableSrc, link.tableConstant, tableLabel);
    const registry = creditCosts.get(link.endpoint);
    if (!registry) throw new Error(`tiered prices: CREDIT_COSTS has no entry for ${link.endpoint} to attach tiers to`);
    if (registry.cost !== tiers[0].vb) {
      throw new Error(`tiered prices: CREDIT_COSTS ${link.endpoint}=${registry.cost} disagrees with ${link.tableConstant} first tier=${tiers[0].vb} (${tableLabel})`);
    }
    tieredPrices.set(link.endpoint, {
      tiers,
      tiersSource: `${tableLabel} ${link.tableConstant} — the table the charging function derives from`,
    });
  }

  /* Server-truth price overrides: verify each reviewed override against
     the joined code before anything is built on it — drift throws
     rather than emitting a price the rail does not charge. A constant
     override must extract from the named file and must still DISAGREE
     with the registry (agreement means the registry was fixed and the
     override is stale); a free override's handler slice must contain
     no credit charge. The table currently stands empty (see
     SERVER_PRICE_OVERRIDES) — this loop is the tripwire any future
     override entry is verified by. */
  const priceOverrides = new Map(); // endpoint -> { vb, source }
  for (const spec of SERVER_PRICE_OVERRIDES) {
    const fileLabel = `artifacts/api-server/src/${spec.file}`;
    const registry = creditCosts.get(spec.endpoint);
    if (!registry) throw new Error(`price overrides: CREDIT_COSTS has no entry for ${spec.endpoint} to override`);
    if (spec.constant) {
      const constant = serverConstants.find((c) => c.constant === spec.constant && c.file === fileLabel);
      if (!constant) throw new Error(`price overrides: ${spec.constant} not extractable from ${fileLabel}`);
      if (constant.value === registry.cost) {
        throw new Error(`price overrides: CREDIT_COSTS ${spec.endpoint}=${registry.cost} now agrees with ${spec.constant}=${constant.value} (${fileLabel}) — remove the stale override for ${spec.endpoint}`);
      }
      priceOverrides.set(spec.endpoint, {
        vb: constant.value,
        source: `${fileLabel} ${spec.constant} — server charge (CREDIT_COSTS registry entry is stale)`,
      });
    } else {
      const src = read(path.join(API_SRC, spec.file));
      const start = src.indexOf(`router.post("${spec.handler}"`);
      if (start < 0) throw new Error(`price overrides: ${fileLabel} no longer serves ${spec.handler}`);
      const rest = src.slice(start);
      const next = rest.slice(1).search(/\n\s*router\.(get|post|put|patch|delete)\(/);
      const slice = next < 0 ? rest : rest.slice(0, next + 1);
      if (/chargeCredits\s*\(|deductCredits\s*\(/.test(slice)) {
        throw new Error(`price overrides: ${spec.handler} in ${fileLabel} now charges credits — remove the free override for ${spec.endpoint} and record the real price`);
      }
      if (registry.cost === 0) {
        throw new Error(`price overrides: CREDIT_COSTS ${spec.endpoint}=0 now agrees the rail is free — remove the stale override for ${spec.endpoint}`);
      }
      priceOverrides.set(spec.endpoint, {
        vb: 0,
        source: `${fileLabel} ${spec.handler} handler — no credit charge (CREDIT_COSTS registry entry is stale)`,
      });
    }
  }

  const deskByRoute = new Map(); // full route (incl ?tab) -> { desk, module|null }
  for (const desk of desks) {
    deskByRoute.set(desk.route, { desk, module: null });
    for (const mod of desk.modules) deskByRoute.set(mod.route, { desk, module: mod });
  }
  const guideByRoute = new Map(guides.map((g) => [g.route, g]));

  const features = [];
  const excluded = [];
  const routedPageFiles = new Set();
  const redirectMap = new Map(); // legacy route path -> redirect target
  const warnings = [];

  const descriptionFor = (routePath) => {
    const slug = routePath.replace(/^\//, "");
    const candidates = [camel(slug.replace(/\//g, "-")), camel(slug.split("/").pop() ?? ""), slug.split("/").pop() ?? ""];
    for (const ns of candidates) {
      const obj = en[ns];
      if (!obj || typeof obj !== "object") continue;
      for (const field of ["pageDescription", "description", "subheading", "tagline"]) {
        const v = obj[field];
        if (typeof v === "string" && v.length >= 25 && v.length <= 300 && !v.includes("{{") && !v.includes("http")) {
          return { description: v.trim(), descriptionSource: `artifacts/bow-down-visuals/src/locales/en.json "${ns}.${field}"` };
        }
      }
    }
    return {};
  };

  const pricesFor = (endpoints) => {
    const byKey = new Map();
    for (const ep of endpoints) {
      const hit = priceFor(ep, creditCosts);
      if (hit && !byKey.has(hit.key)) {
        const tiered = tieredPrices.get(hit.key);
        const override = priceOverrides.get(hit.key);
        byKey.set(hit.key, {
          feature: hit.feature,
          vb: override ? override.vb : hit.cost,
          endpoint: hit.key,
          source: override ? override.source : CREDIT_COSTS_SOURCE,
          ...(tiered ? { tiers: tiered.tiers, tiersSource: tiered.tiersSource } : {}),
        });
      }
    }
    return [...byKey.values()].sort((a, b) => a.endpoint.localeCompare(b.endpoint));
  };

  const nextStepsFor = (entry, deskHit) => {
    const steps = [];
    // The journey step always survives the trim — it is the product's spine.
    const stageIdx = JOURNEY.indexOf(entry.stage);
    if (stageIdx >= 0 && stageIdx < JOURNEY.length - 1) {
      const next = STAGE_ENTRY[JOURNEY[stageIdx + 1]];
      steps.push({ label: next.label, path: next.path, source: "CREATE → BRAND → PROMOTE → MONEY journey" });
    }
    if (deskHit?.module) {
      const produces = new Set(deskHit.module.produces);
      for (const desk of desks) {
        for (const mod of desk.modules) {
          if (mod.route === deskHit.module.route) continue;
          if (mod.accepts.some((k) => produces.has(k)) && !steps.some((s) => s.path === mod.route)) {
            steps.push({ label: mod.label, path: mod.route, source: "lib/desks.ts handoff (produces/accepts)" });
          }
        }
      }
    }
    return steps.slice(0, 4);
  };

  for (const route of routes) {
    const matrixEntry = matrix.get(route.path);
    const disposition = matrixEntry?.disposition ?? (route.redirectTo ? "redirect" : null);
    if (route.path === "*") {
      excluded.push({ kind: "route", key: "*", reason: EXCLUDED_ROUTES["*"] });
      continue;
    }
    if (disposition === "redirect" || route.redirectTo) {
      const target = route.redirectTo ?? matrixEntry?.redirectTo ?? "?";
      redirectMap.set(route.path, target);
      excluded.push({
        kind: "route",
        key: route.path,
        reason: `Redirect to ${target} — the target carries the knowledge entry.`,
      });
      continue;
    }
    if (!matrixEntry) warnings.push(`route ${route.path} missing from ROUTE_MATRIX — access defaulted to members`);

    const pageFile = route.component ? resolvePageFile(pageImport.get(route.component)) : null;
    if (pageFile) routedPageFiles.add(pageFile);

    const basePath = route.path.split("?")[0];
    const side = sidebar.get(basePath);
    const deskHit = deskByRoute.get(route.path) ?? deskByRoute.get(basePath);
    const guide = guideByRoute.get(basePath);

    const seo = seoPages.get(basePath);
    let name, nameSource;
    if (side?.name) { name = side.name; nameSource = "app-sidebar.tsx nav label (en.json)"; }
    else if (seo?.name) { name = seo.name; nameSource = "data/seo-pages.ts name"; }
    else if (deskHit?.module) { name = deskHit.module.label; nameSource = "lib/desks.ts module label"; }
    else if (deskHit) { name = deskHit.desk.name; nameSource = "lib/desks.ts desk name"; }
    else if (guide) { name = guide.pageName; nameSource = "src/guides pageName"; }
    else if (route.component) { name = humanize(route.component); nameSource = "App.tsx component name"; }
    else { name = humanizeSlug(basePath.split("/").pop() ?? basePath); nameSource = "route slug"; }

    const firstSeg = basePath.replace(/^\//, "").split("/")[0] ?? "";
    const stage = side ? SECTION_STAGE[side.section] ?? "studio" : SEGMENT_STAGE[firstSeg] ?? "studio";

    let endpoints = [];
    let pageText = "";
    if (pageFile) {
      const abs = path.join(REPO_ROOT, pageFile);
      if (existsSync(abs)) {
        const texts = pageSources(abs);
        pageText = texts[0] ?? "";
        const eps = new Set();
        for (const text of texts) for (const ep of apiLiterals(text)) eps.add(ep);
        endpoints = [...eps].sort();
      }
    }

    const entry = {
      /* Feature ids derive from the path — with one composed exception
         (stack900 join, K4 flag): the members' Feed lives at /home,
         whose slug would collide with the public Home page's special
         "home" id for "/". The Feed's id is "feed" (its own name, its
         own page file) so every feature id is unique; consumers match
         on name + path as well, so nothing that keyed on the old
         duplicate loses its footing. */
      id: (basePath === "/" ? "home" : basePath === "/home" ? "feed" : basePath.replace(/^\//, "").replace(/[/:]/g, "-")) + (route.path.includes("?") ? "-" + route.path.split("?")[1].replace(/[^a-z0-9]+/gi, "-") : ""),
      name,
      nameSource,
      path: route.path,
      stage,
      access: disposition === "public" ? "public" : "members",
      pageFile,
      component: route.component,
      endpoints,
      prices: pricesFor(endpoints),
      ...(guide ? { guide: { pageName: guide.pageName, route: guide.route } } : {}),
      ...(deskHit?.module?.accepts?.length ? { inputs: deskHit.module.accepts } : {}),
    };
    if (seo?.description) {
      entry.description = seo.description;
      entry.descriptionSource = "data/seo-pages.ts metaDescription";
    }
    if (!entry.description && pageText) {
      const prose = descriptionFromPageText(pageText, en);
      if (prose) {
        entry.description = prose.value;
        entry.descriptionSource = `artifacts/bow-down-visuals/src/locales/en.json "${prose.key}" (page's own string)`;
      }
    }
    if (!entry.description && deskHit) {
      entry.description = deskHit.desk.blurb;
      entry.descriptionSource = "lib/desks.ts desk blurb";
    }
    if (!entry.description) Object.assign(entry, descriptionFor(basePath));
    entry.nextSteps = nextStepsFor(entry, deskHit);
    features.push(entry);
  }

  /* Desk modules docked inside a host page (e.g. /video-editor?tab=promo-clips)
     are real named features with their own deep-link paths — add any the
     route table doesn't carry on its own. */
  const featurePaths = new Set(features.map((f) => f.path));
  for (const desk of desks) {
    for (const mod of desk.modules) {
      if (featurePaths.has(mod.route)) continue;
      const hostPath = mod.route.split("?")[0];
      const host = features.find((f) => f.path === hostPath);
      const entry = {
        id: "desk-" + mod.key,
        name: mod.label,
        nameSource: "lib/desks.ts module label",
        path: mod.route,
        stage: "create",
        access: host?.access ?? "members",
        pageFile: host?.pageFile ?? null,
        component: host?.component ?? null,
        endpoints: host?.endpoints ?? [],
        prices: host?.prices ?? [],
        description: desk.blurb,
        descriptionSource: "lib/desks.ts desk blurb",
        ...(mod.accepts.length ? { inputs: mod.accepts } : {}),
        nextSteps: [],
      };
      entry.nextSteps = nextStepsFor(entry, { desk, module: mod });
      features.push(entry);
      featurePaths.add(mod.route);
    }
  }

  /* Deep-link features: a legacy route that redirects into a tab/panel of a
     host page names a real docked feature (Caption Styler lives at
     /hooks?tab=styler). Derive an entry for each redirect target the desk
     registry doesn't already carry. */
  for (const [legacyPath, target] of redirectMap) {
    if (!target.includes("?tab=") && !target.includes("?panel=")) continue;
    if (featurePaths.has(target)) continue;
    const host = features.find((f) => f.path === target.split("?")[0]);
    if (!host) continue;
    const entry = {
      id: "tab-" + legacyPath.replace(/^\//, "").replace(/[/:]/g, "-"),
      name: humanizeSlug(legacyPath.split("/").pop() ?? legacyPath),
      nameSource: "legacy route slug (App.tsx redirect)",
      path: target,
      stage: host.stage,
      access: host.access,
      pageFile: host.pageFile,
      component: host.component,
      endpoints: host.endpoints,
      prices: host.prices,
      nextSteps: host.nextSteps,
    };
    features.push(entry);
    featurePaths.add(target);
  }

  /* Page-file coverage: every file under src/pages is either routed or
     explicitly excluded with a reviewed reason. */
  const allPageFiles = walk(path.join(FE_SRC, "pages"), [".tsx"]).map((p) => rel(p)).sort();
  for (const file of allPageFiles) {
    if (routedPageFiles.has(file)) continue;
    let reason = EXCLUDED_PAGE_FILES[file];
    if (!reason) {
      const slugPath = "/" + file.replace(/^.*\/pages\//, "").replace(/\.tsx$/, "");
      const target = redirectMap.get(slugPath);
      if (target) {
        reason = `Legacy standalone page — route ${slugPath} now redirects to ${target}; the live feature is covered by the target's knowledge entry.`;
      }
    }
    excluded.push({ kind: "pageFile", key: file, reason: reason ?? "UNREVIEWED — not routed from App.tsx; review and record the reason in the generator." });
  }

  /* Guide pass (after every route is known): attach each page guide to the
     feature it teaches. Guide routes are often legacy paths that redirect
     into a host panel — resolve through the redirect map. A guide's summary
     is the most specific human-written description of that exact flow, so
     it outranks desk blurbs and locale prose. */
  for (const entry of features) {
    const guide =
      guideByRoute.get(entry.path) ??
      guides.find((g) => redirectMap.get(g.route) === entry.path) ??
      null;
    if (guide) {
      entry.guide = { pageName: guide.pageName, route: guide.route };
      if (guide.summary) {
        entry.description = guide.summary;
        entry.descriptionSource = `artifacts/bow-down-visuals/src/${guide.file} guide summary`;
      }
    }
  }

  /* Description deepening pass (after the guide pass, so guide summaries
     keep outranking everything and the counts below are exact final
     attributions): features every earlier pass left bare get one more
     chance from designated prose only — see deepenDescription. Whatever
     stays bare is reported by id in the run log and pinned by the
     coverage test's allowlist. */
  const siteFeatureTaglines = extractSiteFeatureTaglines();
  const deepeningCounts = { namespace: 0, pageTitle: 0, siteFeatures: 0, metaConst: 0 };
  for (const entry of features) {
    if (entry.description) continue;
    const hit = deepenDescription(entry, en, siteFeatureTaglines);
    if (hit) {
      entry.description = hit.description;
      entry.descriptionSource = hit.descriptionSource;
      deepeningCounts[hit.kind]++;
    }
  }

  /* Tiered-price attach pass: features that front a tiered rail without
     their page sources naming its endpoint (see TIERED_PRICE_LINKS)
     gain the rail's full price entry — registry label + base figure,
     tiers attached — so their facts quote the tiers, not just the
     first tier's flat figure. A missing attach target throws: the
     link was reviewed against a real feature and must not rot. */
  for (const link of TIERED_PRICE_LINKS) {
    const tiered = tieredPrices.get(link.endpoint);
    const registry = creditCosts.get(link.endpoint);
    for (const id of link.attachToFeatureIds) {
      const entry = features.find((f) => f.id === id);
      if (!entry) {
        throw new Error(`tiered prices: attach target feature "${id}" for ${link.endpoint} is not in the knowledge base`);
      }
      if (!entry.prices.some((p) => p.endpoint === link.endpoint)) {
        // Copy-on-write: desk entries share their host page's prices
        // array by reference — never mutate it through one entry.
        entry.prices = [...entry.prices];
        entry.prices.push({
          feature: registry.feature,
          vb: registry.cost,
          endpoint: link.endpoint,
          source: CREDIT_COSTS_SOURCE,
          tiers: tiered.tiers,
          tiersSource: tiered.tiersSource,
        });
        entry.prices.sort((a, b) => a.endpoint.localeCompare(b.endpoint));
      }
    }
  }

  /* Takeover offers: first-class knowledge entries although they are not
     routed pages. Their path is the booking door (the Charts page, whose
     For Brands tab presents both offers and opens the inquiry modals);
     their price is a DOLLAR price carried on `offer`, never in the VB
     `prices` array — the two moneys never mix in one field. */
  const takeoverOffers = extractTakeoverOffers();
  for (const { spec, offer } of takeoverOffers) {
    const entry = {
      id: spec.id,
      name: offer.name,
      nameSource: `${spec.schemaFile} ${spec.constant}.name — served verbatim by GET /api${spec.offerRoute}`,
      path: spec.doorPath,
      stage: spec.stage,
      access: "public",
      pageFile: TAKEOVER_CHARTS_FILE,
      component: null,
      endpoints: [`/api${spec.inquireRoute}`, `/api${spec.offerRoute}`].sort(),
      prices: [],
      offer: {
        priceDollars: offer.priceDollars,
        durationDays: offer.durationDays,
        surfaces: offer.surfaces,
        inquiryEndpoint: `/api${spec.inquireRoute}`,
        doorLabel: spec.doorLabel,
        source: `${spec.schemaFile} ${spec.constant} — served verbatim by GET /api${spec.offerRoute} (artifacts/api-server/src/routes/${spec.routeFile})`,
      },
      description: `Paid advertising placement for ${offer.durationDays} days — ${offer.surfaces.join(" · ")}. ${offer.specs.join(". ")}.`,
      descriptionSource: `${spec.schemaFile} ${spec.constant} (surfaces + specs)`,
      nextSteps: [],
    };
    entry.nextSteps = nextStepsFor(entry, null);
    features.push(entry);
  }

  /* Feature price links: registry-priced rails the one-hop page scan
     cannot reach (see FEATURE_PRICE_LINKS) attach to their reviewed
     feature entries — copy-on-write, exactly like the tiered pass,
     because sibling entries share their host page's prices array. */
  for (const link of FEATURE_PRICE_LINKS) {
    const registry = creditCosts.get(link.endpoint);
    if (!registry) {
      throw new Error(`feature price links: CREDIT_COSTS has no entry for ${link.endpoint} to attach`);
    }
    for (const id of link.attachToFeatureIds) {
      const entry = features.find((f) => f.id === id);
      if (!entry) {
        throw new Error(`feature price links: attach target feature "${id}" for ${link.endpoint} is not in the knowledge base`);
      }
      if (!entry.prices.some((p) => p.endpoint === link.endpoint)) {
        // A duration-tiered rail keeps its tiers on this path too —
        // an entry attached here must never quote the flat base alone
        // (the lip-sync run-all entry on the video editor is the case).
        const tiered = tieredPrices.get(link.endpoint);
        entry.prices = [...entry.prices];
        entry.prices.push({
          feature: registry.feature,
          vb: registry.cost,
          endpoint: link.endpoint,
          source: CREDIT_COSTS_SOURCE,
          ...(tiered ? { tiers: tiered.tiers, tiersSource: tiered.tiersSource } : {}),
        });
        entry.prices.sort((a, b) => a.endpoint.localeCompare(b.endpoint));
      }
    }
  }

  /* Feature endpoint links: every reviewed link above — priced rails
     (FEATURE_PRICE_LINKS) and unpriced sub-steps
     (FEATURE_ENDPOINT_LINKS) — also names its endpoint in the target
     entry's endpoint list. The price pass alone left the video-editor
     entry's prices describing rails its endpoint list never mentioned
     (Lane D item A-03: the entry's endpoints are the operator's map
     of what the editor actually calls). Copy-on-write, like the
     price pass; a missing attach target throws. */
  for (const link of [...FEATURE_PRICE_LINKS, ...FEATURE_ENDPOINT_LINKS]) {
    for (const id of link.attachToFeatureIds) {
      const entry = features.find((f) => f.id === id);
      if (!entry) {
        throw new Error(`feature endpoint links: attach target feature "${id}" for ${link.endpoint} is not in the knowledge base`);
      }
      if (!entry.endpoints.includes(link.endpoint)) {
        entry.endpoints = [...entry.endpoints, link.endpoint].sort((a, b) => a.localeCompare(b));
      }
    }
  }

  /* Route-file harvest pass (B-08 mechanism — see
     ROUTE_FILE_FEATURE_LINKS): every endpoint a reviewed server route
     file registers attaches to its feature entries, extracted from
     the file itself rather than hand-listed. Registry-priced routes
     attach with their registry price; unpriced sub-steps attach
     endpoint-only. Every verification failure throws — the family
     must never go invisible or stale silently again. */
  let routeFileEndpointCount = 0;
  const routesIndexSrc = read(path.join(API_SRC, "routes", "index.ts"));
  for (const link of ROUTE_FILE_FEATURE_LINKS) {
    const fileLabel = `artifacts/api-server/src/${link.routeFile}`;
    /* The served path is /api + route path ONLY while routes/index.ts
       mounts this router with no prefix of its own — verify the exact
       import + prefix-free use, like the takeover pass verifies its
       doors, instead of assuming the mount. */
    if (
      !routesIndexSrc.includes(`from "${link.routeImport}"`) ||
      !routesIndexSrc.includes(`router.use(${link.routerVar});`)
    ) {
      throw new Error(`route-file harvest: routes/index.ts no longer mounts ${link.routerVar} (from "${link.routeImport}") prefix-free — ${fileLabel} paths can no longer be prefixed with /api blindly`);
    }
    const harvested = extractRouteFileEndpoints(read(path.join(API_SRC, link.routeFile)));
    if (harvested.length === 0) {
      throw new Error(`route-file harvest: ${fileLabel} registered no routes — its shape changed; review the harvest instead of emitting an empty family`);
    }
    for (const p of harvested) {
      if (!p.startsWith(link.pathPrefix)) {
        throw new Error(`route-file harvest: ${fileLabel} registers ${p}, outside the declared family prefix ${link.pathPrefix} — review ROUTE_FILE_FEATURE_LINKS before this route joins the family`);
      }
    }
    const family = harvested.map((p) => `/api${p}`);
    /* Reverse check: the registry must never name a family endpoint
       the route file no longer serves (a stale free-price entry for
       a dead diagnostic step is still stale knowledge). */
    for (const key of creditCosts.keys()) {
      /* Param names differ between the registry and the route file
         (":id" vs the harvest's normalized ":param") — compare in
         the normalized form, the same doctrine as priceFor below. */
      if (key.startsWith(`/api${link.pathPrefix}`) && !family.includes(normParams(key))) {
        throw new Error(`route-file harvest: CREDIT_COSTS names ${key} but ${fileLabel} no longer serves it — remove the stale registry entry or restore the route`);
      }
    }
    routeFileEndpointCount += family.length;
    for (const id of link.attachToFeatureIds) {
      const entry = features.find((f) => f.id === id);
      if (!entry) {
        throw new Error(`route-file harvest: attach target feature "${id}" for ${fileLabel} is not in the knowledge base`);
      }
      /* Copy-on-write, like the price passes — sibling entries share
         their host page's endpoint / price arrays by reference. */
      entry.endpoints = [...entry.endpoints];
      entry.prices = [...entry.prices];
      for (const ep of family) {
        if (!entry.endpoints.includes(ep)) entry.endpoints.push(ep);
        /* priceFor (normalized longest-prefix), not a raw map get:
           the family's paths are ":param"-normalized while the
           registry names its own params (":id"). */
        const registry = priceFor(ep, creditCosts);
        if (registry && !entry.prices.some((p) => p.endpoint === ep)) {
          entry.prices.push({
            feature: registry.feature,
            vb: registry.cost,
            endpoint: ep,
            source: CREDIT_COSTS_SOURCE,
          });
        }
      }
      entry.endpoints.sort((a, b) => a.localeCompare(b));
      entry.prices.sort((a, b) => a.endpoint.localeCompare(b.endpoint));
    }
    console.log(`route-file harvest: ${fileLabel} — ${family.length} endpoints → ${link.attachToFeatureIds.join(", ")}`);
  }

  /* Docked surfaces (see DOCKED_FEATURES): first-class entries for
     the tab / panel / mode features the route table cannot discover.
     Host, name, and description resolve exactly like route entries —
     and every failure throws, so a docked entry can never go stale
     silently. */
  for (const spec of DOCKED_FEATURES) {
    if (features.some((f) => f.id === spec.id)) {
      throw new Error(`docked features: id "${spec.id}" already exists in the knowledge base`);
    }
    const host = spec.hostPath ? features.find((f) => f.path === spec.hostPath) : null;
    if (spec.hostPath && !host) {
      throw new Error(`docked features: host "${spec.hostPath}" for "${spec.id}" is not in the knowledge base`);
    }
    let name, nameSource;
    if (spec.name.ns) {
      const raw = enField(en, spec.name.ns, spec.name.field);
      if (typeof raw !== "string" || !raw.trim()) {
        throw new Error(`docked features: en.json "${spec.name.ns}.${spec.name.field}" (name for "${spec.id}") is missing`);
      }
      name = raw.replace(/^[^\p{L}\p{N}]+/u, "").trim();
      nameSource = `artifacts/bow-down-visuals/src/locales/en.json "${spec.name.ns}.${spec.name.field}"`;
    } else {
      name = spec.name.text;
      nameSource = "scripts/generate-operator-knowledge.mjs DOCKED_FEATURES (the surface's own panel heading)";
    }
    let description, descriptionSource;
    if (spec.description.nsFields) {
      const parts = spec.description.nsFields.map(([ns, field]) => {
        const v = enField(en, ns, field);
        if (typeof v !== "string") {
          throw new Error(`docked features: en.json "${ns}.${field}" (description for "${spec.id}") is missing`);
        }
        return v;
      });
      description = deepeningTextOk(parts.join(" "));
      descriptionSource = spec.description.nsFields
        .map(([ns, field]) => `artifacts/bow-down-visuals/src/locales/en.json "${ns}.${field}"`)
        .join(" + ");
    } else {
      description = deepeningTextOk(spec.description.text);
      descriptionSource = "scripts/generate-operator-knowledge.mjs DOCKED_FEATURES reviewed description (the surface's panel copy is inline JSX — no designated prose source exists to extract)";
    }
    if (!description) {
      throw new Error(`docked features: description for "${spec.id}" failed the prose gate (25–300 chars, no money figures)`);
    }
    const prices = pricesFor(spec.endpoints);
    for (const ep of spec.pricedEndpoints) {
      if (!prices.some((p) => p.endpoint === ep)) {
        throw new Error(`docked features: priced endpoint ${ep} for "${spec.id}" produced no price — is it in CREDIT_COSTS?`);
      }
    }
    /* Price variants (Stack-28, A6-K1): a variant is a second price
       the SAME endpoint charges for an override form of the job —
       the wallpapers render endpoint is free branded and 400 clean.
       The variant's figure is EXTRACTED from the named server
       constant (the exact value the rail charges for the variant),
       never hand-typed, and it must still DISAGREE with the
       registry's base price for the endpoint: agreement means the
       registry now records the variant itself and the variant entry
       is stale. The base price keeps the registry as its source —
       the two prices are different facts about one endpoint, and
       neither may overwrite the other. */
    for (const variant of spec.priceVariants ?? []) {
      const price = prices.find((p) => p.endpoint === variant.endpoint);
      if (!price) {
        throw new Error(`docked features: price variant endpoint ${variant.endpoint} for "${spec.id}" produced no base price — is it in CREDIT_COSTS?`);
      }
      const constant = serverConstants.find((c) => c.constant === variant.constant);
      if (!constant) {
        throw new Error(`docked features: price variant constant ${variant.constant} for "${spec.id}" is not extractable from the server sources`);
      }
      if (constant.value === price.vb) {
        throw new Error(`docked features: price variant ${variant.constant}=${constant.value} now agrees with the registry base for ${variant.endpoint} — remove the stale variant for "${spec.id}"`);
      }
      price.variants = [
        ...(price.variants ?? []),
        {
          feature: variant.feature,
          vb: constant.value,
          source: `${constant.file} ${variant.constant} — server charge for this variant of the endpoint (CREDIT_COSTS records the endpoint's base price)`,
        },
      ];
    }
    const entry = {
      id: spec.id,
      name,
      nameSource,
      path: spec.path,
      stage: spec.stage ?? host?.stage ?? "studio",
      access: spec.access ?? host?.access ?? "members",
      pageFile: spec.pageFile ?? host?.pageFile ?? null,
      component: null,
      endpoints: [...spec.endpoints].sort(),
      prices,
      description,
      descriptionSource,
      nextSteps: [],
    };
    entry.nextSteps = nextStepsFor(entry, null);
    features.push(entry);
  }


  /* ─── Reviewed prose pass (Phase 1 completion, Nov 13, 2026) ──────────
     The extraction passes above harvest the surfaces' own designated
     copy — page meta descriptions, locale subtitles, desk blurbs. That
     copy is written for search snippets and tab labels, so most entries
     landed as one thin line (median ~110 chars; only 14 entries were
     reviewed prose, the DOCKED_FEATURES literals). REVIEWED_PROSE is
     the completion pass: hand-written full descriptions for every entry
     the extraction left thin, each one written from the feature's own
     page / route / desk code (the writer read the surface before
     describing it — no invented capabilities, steps, or numbers) and
     applied OVER the extracted copy, marked as reviewed in the entry's
     descriptionSource — the same reviewed-literal precedent as
     DOCKED_FEATURES. Rules enforced here, so the table cannot rot:
       · every value must pass deepeningTextOk (25–300 chars once
         normalized, no template braces, no URLs, no money figure —
         prices live in the prices array only);
       · every value must be at least 150 chars — the full-prose floor;
       · a stale id (feature renamed or removed) throws.
     Entries whose text the knowledge test pins to their designated
     sources (the deepening exemplars and the content-pinned entries)
     are deliberately NOT in this table — they keep their extracted
     text, and the test's depth floor exempts exactly that set. */
const REVIEWED_PROSE = {
  "academy": "Creator Academy is the education hub for members who want to grow as content creators. Browse courses and tutorials on production, growth, monetization, and branding, build a personalized learning path from your goals, work through lessons, and ask the coach questions about a course.",
  "albums--slug": "Listen to albums and EPs made with Bow Down Visuals on a public page built for sharing. Visitors can play every track in the tracklist, share the whole album or a single song, and follow the invitation to build and publish their own.",
  "app": "Get the App explains how to put Bow Down Visuals on every device a creator uses. Follow step-by-step guides to download the Android app, add the browser extension, or install the web app on phone, tablet, and desktop, then sign in so your projects and account carry over.",
  "arcade": "Play the house games Shark King Endless Runner, Royal Skeet and Crownfall Run, including online Crownfall rooms. Scores save to your personal bests and the arcade leaderboards, and qualifying runs can earn Shark Drops you claim from the page.",
  "artist--slug": "A public creator profile and storefront that anyone can visit without signing in. Visitors see the creator's bio, music, videos, and other profile sections in one place, can follow their work and links, and can reach the creator's shop and sponsor options from the page.",
  "artist-setup": "Build your creator profile into a public page with your profile, catalog, store, and tip jar all in one place. Use the AI designer for the heavy lifting, or shape themes, colors, fonts, sections, and their order yourself before publishing.",
  "artist-vault": "The home base for saved artist profiles, where members store photos, style notes and locked voices for each act they create. Every song and video the AI makes then draws on the active profile to keep the artist consistent.",
  "audio-studio": "Clean up, split, and master your audio with every audio tool in one place. Members move between cleanup, stems, tuning, loudness, voiceover, podcast, and AI audio tabs, then hand finished tracks on toward video and branding work.",
  "auto-clipper": "Auto-Clipper turns streams and videos into short clips. Feed it a Twitch or YouTube link, an upload, or your broadcasts, and it scans the full source for moments worth clipping. Describe a moment in plain words to find it, then cut, reframe, caption and export — clips keep credit to their source.",
  "beta-access": "Request early access to Bow Down Visuals, the AI content creation studio for creators. Tell the team what kind of creator you are and what you want to make, join the beta list, and get founding perks, community, and a vote on what gets built.",
  "bio--slug": "A creator's public link-in-bio page, built with Bow Down Visuals. Fans find the creator's headline, bio, links, socials, and featured content in one place, and can share the page or drop a tip from it.",
  "books": "An AI book studio where members write, design and publish books chapter by chapter. Writing help can continue a draft, rewrite a passage or outline a chapter, and finished books can get an AI cover and a printed copy.",
  "branding-kit": "Branding Kit is the brand stage where creators build one matching identity for their channel. Generate logos, intros and outros, headshots, stream bundles, merch, jewelry, and wallpapers from the kit's tabs, so everything a creator publishes looks like it belongs together.",
  "browse": "A discovery page where members browse what creators are making on Bow Down Visuals, organized by creator lane. From here members can move on to the charts, genres and search to dig deeper into the community's work.",
  "c--slug": "This is the public profile behind a creator's tap-to-connect smart card. Anyone who taps or scans the card lands here to see the creator's name, photo, and links, save their contact details, and follow through to their profile, music, and shop.",
  "carousel-maker": "Design swipeable carousels for Instagram, TikTok, and LinkedIn, starting from templates for lists, tutorials, quotes, stories, and more. Write each slide, apply your saved brand, then export the finished set or schedule it to post.",
  "challenge--slug": "The public page for a single creator challenge, showing the theme, the entries and how the contest stands. Visitors can watch and vote for entries, share favorites to rally support, and see who takes the crown.",
  "challenge--slug-winners": "The Winners Page is the public Winners' Circle for a finished creator challenge. It introduces the creators who took home the challenge crowns and shows the winning songs and videos that earned them, so visitors can see the work that won and who made it.",
  "charts": "See the hottest tracks, videos, and creators on Bow Down Visuals right now. Browse the main charts alongside breaking creators, top earners, and creators brands want, filter by lane and time window, and follow the names that are rising.",
  "choose-artist": "Pick the artist you are creating for from your saved profiles, or set up a new profile in a couple of minutes. The chosen artist's look, sound, and brand are matched across the songs, videos, and visuals you make from there.",
  "coach": "The money end of the creator loop, showing members where they stand on monetization programs and what their niche pays. The coach turns that picture into a personal money plan with clear next moves to follow.",
  "collabs": "Browse creators by niche and audience, build your collab profile, and get an AI compatibility score before you reach out. Send and answer collab requests from your inbox, and use co-posts, co-releases, and feature verses to make the partnership real.",
  "collection--slug": "A fan's public collection page on Bow Down Visuals, showing the music and merch they have collected. Visitors can browse what the fan has gathered, and visit the page of the creators behind it from the same place.",
  "community": "An AI community manager for members, with a moderation queue, reply drafting, a sentiment dashboard and a superfan radar. It helps creators keep fan conversations healthy, on brand and moving without reading every comment alone.",
  "contact": "Get in touch with the Bow Down Visuals team for questions, feedback, or partnership inquiries. Send your name, email, and message from the form, and the team responds to every message at the address you gave.",
  "contests": "Run fan contests and giveaways for your audience, with entry tracking as entries come in and a verifiable random draw to pick the winner. The seed, entry list, and draw are published in an audit log so anyone can check the result was fair.",
  "contracts": "A contracts desk where members generate and manage agreements for brand deals, features and collaborations. Members can also run an existing contract through the analyzer to see its terms, risks and obligations in plain words.",
  "copyright": "Copyright gives creators guided help registering and protecting their music. Answer questions about fees, timelines, and disputes, fill in your work's details to get a filing draft and checklist prepared for you, and track each work as it moves toward filing.",
  "creator-domains": "Creator Domains lets members connect a custom domain they own to their creator page and storefront. Claim the domain, add the verification and connection records where it is registered, and check the status here until your own address points at your Bow Down Visuals site.",
  "creator-pricing": "The plans page where members compare creator tiers side by side, including ranks, credit rates, automation and control at each level. Members can choose, switch or gift a plan and check out without leaving the site.",
  "credit-history": "View your Visual Bucs balance and transaction history in one ledger. Check how your balance breaks down, review past purchases with their status, and follow every credit earned, spent, granted, or refunded across the studio.",
  "cursor-lab": "Preview and tune the site's custom cursor styles, from crowns and coins to sharks, rockets, and music notes. Try styles out in the test area, pick your favorite, and your choice is saved and follows you across the whole site.",
  "desk-caption-styler": "Upload a video and get animated word-by-word captions burned in, transcribed with word-level timing. Choose a caption style, position, and size, add optional auto-emoji, and download the finished video when the job completes.",
  "desk-cartoon": "Make cartoons in the Create studio: generate cartoon videos from a prompt, design cartoon character sheets, or cartoonize a photo you upload. Pick a style such as anime or comic book, set the format, and download the finished piece.",
  "desk-cleanup": "Upload a recording and strip out background noise, room hiss, and chatter with voice, music, and full denoise modes. Compare the original and cleaned versions side by side, then download the cleaned audio for your next release or episode.",
  "desk-cover-art": "Create cover art for your song: pick a vibe in one tap, set the mood and genre, and add your song title and artist name in a chosen style. Download the clean artwork, animate it as a canvas, or send it on toward release.",
  "desk-generate-audio": "Generate audio inside the Audio Studio: make beats, build sample packs, and create sound effects from a description. Arrange patterns, shape the sound with effects, and carry the result into your videos and releases.",
  "desk-hub-home": "The Creation Hub is the home of a creator's one active project on Bow Down Visuals. Every desk in the studio reads from and writes to that same project here, so a song, its artwork, and its video stay connected as the work moves toward branding and release.",
  "desk-lyric-video": "Build a lyric video in the Visual Vibes editor: pick a song from your library or upload the audio, paste in the lyrics, and align each line to its moment in the track. Check the timing, then render and download the finished video.",
  "desk-master": "Mix and master your tracks: upload one finished stereo mix for a release-ready master shaped by genre sound, intensity, and a loudness target. Or send in separate stems and get a balanced, polished full mixdown back.",
  "desk-promo-clips": "The promo clips desk in the video editor, where members feed in a release and AI builds teaser clips, captions, hashtags and a posting schedule. Campaigns can start from an existing project or be built fresh from a description.",
  "desk-repurpose": "Repurpose is the Visual Vibes desk for turning one finished video into fresh clips for other places. Bring an existing video or stream recording into the editor, find and cut its strongest moments, add captions, and export shorter versions shaped for posting elsewhere.",
  "desk-song": "Make a Song takes a creator from a rough vibe to a finished track. Describe the title idea, genre, mood, and subject, let AI write structured lyrics with verses, hooks, and a bridge, revise any section, then generate the full produced song in your artist's locked voice.",
  "desk-song-video": "Generate the song, the video, and the cover in one flow. Describe the track, pick a genre, mood, and video style, and the studio makes the full package, with section analysis, transcription, and editing tools to finish it before you share.",
  "desk-sounds": "Find sounds trending right now for short videos, filtered by niche, mood, and platform. Browse the starter collection, save favorites, and ask for an AI sound match that explains why a sound fits your idea and when to use its hook.",
  "desk-stems": "The stem splitter inside Audio Studio, where members separate a song into its parts, such as vocals and instrumental, for remixing and reworking. The split stems can feed straight into mixing and mastering.",
  "desk-thumbnail-abtest": "Thumbnail A/B Test is the Thumbnail Studio desk for choosing the still image most likely to earn the click. Put thumbnail variants side by side, let AI judge them and suggest improvements, apply the winning direction, and keep the result with the rest of your thumbnails.",
  "desk-thumbnail-generate": "Design scroll-stopping thumbnails with AI — platform-sized, style-matched to your artist, with bold text that pops in the feed. Pick the platform and art style, add short hook text, and compare the versions you generate before release day.",
  "desk-thumbnail-library": "Your library of thumbnails and stills that get the click: every thumbnail you generate is saved here with the project it belongs to. Reopen one to reuse or download it, put it into an A/B test, or jump back in to generate more.",
  "desk-translate": "Translate and dub your videos inside the editor: upload a video, pick target languages, and choose the dubbing voice. AI transcribes, translates, and dubs with a voice-matched voice, and subtitle files for every language come along ready to download.",
  "desk-upscale": "Upscale a video or image in the Visual Vibes editor: drop in your file, choose a higher target quality, and compare the before and after side by side. Download the sharper result, or send it on into the rest of your project.",
  "desk-video": "Turn your song into a full video: build an AI treatment and video plan, storyboard the scenes, and generate clips with your artist's face and look locked in. Finished clips flow into the video editor for promo cuts and lyric videos.",
  "desk-video-studio": "The Video Studio desk, where members turn a song, script or images into a finished video inside the Create workspace. Finished videos move on to the video editor for promo clips, translation and final polish.",
  "desk-voiceover": "Voiceover is the Audio Studio desk for studio-quality AI narration for your videos. Bring a script and generate spoken narration there, then carry the finished voice track into the video editor, promo clips, or a lyric video as the next step in the workflow.",
  "detector": "A media checker where members upload an image, video or audio file, or paste a link, for a forensic AI assessment. Each check returns a verdict, a confidence score and the exact signals behind the call.",
  "distribute": "Distribute Music is the release dashboard where creators plan releases and manage their catalog in one place. Build a release from songs in your library, complete its metadata, cover art, splits, and checklist, set up its pre-save page, and submit it toward streaming platforms.",
  "download": "Download Bow Down Visuals for Android and the Thy Cheat Code browser extension, with step-by-step install guides for each. Your account, credits, bonuses, and projects carry over, so the studio you use on the web travels with you.",
  "earnings": "Your money home on Bow Down Visuals: track what your songs, videos, beats, memberships, tips, brand deals, and shop sales earn, all in one picture. Every source sits in one ledger, and each one links to the desk that grows it.",
  "email-list": "Audience tools for members who want to own their fan list, with hosted signup pages, embeddable forms and subscriber management. Members can tag and segment subscribers, run campaigns and draft newsletters with AI help.",
  "events": "Events is the public listing for streams, drops, and premieres happening on Bow Down Visuals. Browse upcoming events by kind, open one for its details, and RSVP to save your place, or, as a creator, host your own event and put its ticket link in front of the audience.",
  "events--id": "See one event on Bow Down Visuals — streams, drops, and premieres — with its cover, host, and a countdown to the start. RSVP from the page, add it to your calendar, and follow the links to tickets or the live stream when it begins.",
  "explore": "Explore what is popping across Bow Down Visuals in one place: the hottest shorts, rising creators, loudest posts, upcoming events, and liveliest groups. Post in a group, drop a short, or host an event to earn your own spot on the page.",
  "extension": "The page for the Thy Cheat Code browser extension, which puts the studio in a popup while members browse the web. It explains what the extension does, from page analysis to right-click saving, and walks through installing it.",
  "features": "Features is one searchable list of every AI studio and tool in Bow Down Visuals. Members can search the full catalog, filter it by category, read what each feature does, and jump straight into the tool they want instead of hunting through menus for it.",
  "feed": "Your creator timeline on Bow Down Visuals: stories on top, a composer docked and ready, and posts in chronological order by default. Switch to the boosted view when you want it, catch new drops from creators you follow, and post your own updates.",
  "for-educators": "AI tools for educators and course creators: turn lessons into short clips, write hooks that make learning scroll-stopping, and promote courses without a marketing team. The page walks through cutting lectures down and building a launch campaign from material already taught.",
  "for-musicians": "AI tools for musicians, joined into one pipeline from idea to release day: generate songs, make music videos, and write the hooks and captions that promote them. Start at the track or at the promo, and each tool hands off to the next.",
  "for-podcasters": "A hub shaped for podcasters, showing how episodes become clips, captions and hooks without hiring an editor. Podcasters can see the workflow, the fitting tools and templates, and how each episode gets promoted.",
  "for-streamers": "This hub shows streamers how Bow Down Visuals turns a finished stream into more content. Run a recording through highlight detection, cut the strongest moments into vertical clips with captions, and package them with thumbnails and hooks for posting between streams.",
  "for-tiktokers": "AI tools for TikTok creators: scroll-stopping hooks, caption packs with hashtags, and clip templates that make daily posting sustainable. Work through picking an angle, generating opening lines, and pairing the matching caption before you post and repeat.",
  "for-youtubers": "AI tools built for channel creators: a thumbnail maker built for clicks, a hook generator written for retention, a clip cutter for short versions of long videos, and caption packs. Each output feeds the next, so a thumbnail style becomes a channel identity.",
  "genre--genre": "A page gathering everything in one music genre, including the creators, tracks and videos tagged with that style. Fans and members can listen, watch and discover new artists working in the sound they love.",
  "genres": "Genres is the discovery index for every genre hub on Bow Down Visuals. Each hub gathers the facts and signature sounds of a genre, the creators and drops tagged in that lane, and the AI pipeline for making that style, so visitors can explore a sound before they create in it.",
  "genres-country": "Create country music with AI: storytelling lyrics, acoustic warmth, and heartfelt ballads, from classic country to modern country-pop. Bring your own story and details, and the song pipeline builds scene-setting verses and singalong choruses around them, with visuals to follow.",
  "genres-edm": "Produce EDM with AI, from house and dubstep to techno and trance: tracks built with real dance structure, with intros that mix, builds that tighten, and drops that land hard. Pick the subgenre and the production follows it, ready for mastering and promo.",
  "genres-hip-hop": "A genre hub for making hip-hop with AI, covering hard-hitting beats, bar-for-bar lyrics and cinematic music videos across styles from boom bap to trap to drill. Creators pick a lane and start a track from here.",
  "genres-lofi": "The Lo-Fi hub explains how creators make lo-fi beats with AI on Bow Down Visuals. It covers the dusty drums, jazzy chords, vinyl texture, and cozy feel the Song Maker aims for, and points makers toward study playlists, streams, and relaxing background content.",
  "genres-pop": "Create pop music with AI: unforgettable hooks, polished production, and release-ready visuals, from dance-pop to bedroom pop. The hub explains how pop songs are built and leads into making the track, its video, and the promo for release day.",
  "genres-rnb": "Create R&B with AI, from classic soul to modern alternative styles: silky vocal runs, lush chords, and late-night grooves that sit back in the pocket. Pick the era you love and the song, video, and promo pipeline follows the feeling.",
  "genres-rock": "A genre hub for making rock with AI, built around driving riffs, anthemic choruses and live-band energy from garage rock to alt-rock to hard rock. Creators describe the era and energy, then build the song and video to match.",
  "genres-trap": "The Trap hub explains how creators produce trap with AI on Bow Down Visuals. It covers sliding bass, rapid hi-hats, half-time drums, and dark atmospheric melodies across trap's substyles, and leads into the Song Maker pipeline for building a full track in that sound.",
  "go-live": "Your stream dashboard: announce a stream to your community, schedule the next one, and review recent streams. Deeper tabs run the broadcast itself, with channels, song requests, guests, and battles, plus tools for finding shows to pitch.",
  "go-live-controller": "The Stream Controller is a phone-friendly remote for a creator's live studio. Pair this screen with the studio and drive scenes, transitions, microphone, camera, and recording from the phone while the stream runs, instead of reaching back to the main broadcast screen.",
  "group--slug": "A public page for a duo or group on Bow Down Visuals, under one shared group name. It credits every member with a link to their own creator page, shows the group's published split terms in the open, and sells through one shared store.",
  "groups": "Find your crew among fan crews and creator squads on Bow Down Visuals, or start a group of your own and set the vibe. Members join, talk, and build a movement together, with crew badges and upcoming events along the way.",
  "groups--slug": "The home page for one creator community group, with its member feed, discussion channels and membership. Members can post, join threads and follow the group, while owners manage the space and its tiers.",
  "hashtag--tag": "A hashtag page gathers everything posted under that tag on Bow Down Visuals in one feed. Visitors and members open it to browse the posts and videos creators filed under the hashtag and to discover related work and creators through a shared topic.",
  "home": "The front door to the AI studio for content creators, bringing songs, music videos, promo clips, branding and business tools into one place. Visitors can see how the studio works and step straight into creating.",
  "hooks": "Hook Studio helps your opening land in the first few seconds: generate scroll-stopping openers for your video, then get ready-to-post captions and tiered hashtags to match. Run the finished post through the virality pre-flight before you ship it.",
  "import": "Import your existing media into Bow Down Visuals and turn it into new content. Paste a link to your own video or audio, confirm you hold the rights to it, choose the format to save, and the finished file lands in your library ready to reuse.",
  "interview-prep": "Prep for interviews and press with AI coaching: the studio predicts the questions you are likely to get, including the uncomfortable ones, based on your artist profile and latest project. Practice your answers and get scored feedback until they are quotable.",
  "jewelry-shop": "The shop for the Bow Down Visuals jewelry line, presenting signature pieces made for creators. Members browse the collection, review each piece and reserve the items they want to wear or gift.",
  "join--handle": "A Join page is the personal invitation link a creator shares to bring new members to Bow Down Visuals. A visitor who opens it lands on a sign-up page tied to that creator's handle, creates an account, and starts creating in the AI studio for content creators.",
  "library": "Templates, presets, and fonts for creators, gathered in one library. Every item deep-links into the exact tool with it pre-loaded, and your recent picks, favorites, saved items, and purchases stay organized in their own tabs.",
  /* Final stack (Nov 17, 2026): the Link Game page's own extracted
     copy (the gameLink subtitle) runs 115 chars — under the full-prose
     floor — so the entry takes reviewed prose written from the page
     and routes/game.ts, like the auto-clipper entry before it. */
  "link-game": "Link Crownfall Run to your account: the game shows a short code, you type it here while signed in, and the game picks up the link on its own — no password ever goes into the game. Linked installs earn Visual Bucs from finished runs, and you can review or unlink installs any time in Settings.",
  "live--id": "The watch page for a single live stream, opening the live feed, chat and replay in one place. Viewers can join the broadcast, talk with the room and, where a stream is ticketed, get in from this page.",
  "live-guest--token": "A Live Guest page is where an invited guest joins a creator's live stream through their personal invite link. The guest enters a private backstage first, gets ready with camera, microphone, and backstage chat, and goes on air only when the host brings them on stage.",
  "live-shopping": "Sell products during your live streams: build a product catalog, pin items while you are live, and fire purchase alerts as fans buy. Checkout happens right on the platform, and a sales dashboard tracks revenue per stream.",
  "llc-guide": "Start your creator business right with a step-by-step LLC formation guide. Ask questions, generate a filing plan tailored to your state and craft, compare state fees, and work through the formation checklist while your progress saves.",
  "login": "Sign in to Bow Down Visuals with your email and password, or continue with a social sign-in, passkey, or QR option shown on the page. New creators can join from the same screen, confirm their email, and get straight back to creating.",
  "memberships": "A fan club desk where creators launch paid membership tiers with exclusive content, early access and behind-the-scenes perks. Creators design their tiers, track members as payments confirm and manage the club from one dashboard.",
  "messages": "Messages is the member inbox for chatting with creators, collaborators, and brands on Bow Down Visuals. Start and search conversations, handle message requests, share beats, covers, clips, and images in a thread, and reach a creator's profile, store, and tip option from the chat.",
  "movies": "Develop a movie or series concept with AI, or turn your streams into viral clips. Describe a raw idea and get a development package with a logline, characters, and structure, or point the clip detector at a past stream to find its best moments.",
  "my-music": "My Music is the library of drops you own on Bow Down Visuals: tracks, courses, packs, and other digital purchases land here and stay here. Re-download anything anytime with a fresh secure link when you want it again.",
  "my-projects": "A library of everything a member has made, including saved projects, auto-saved drafts, generated scene clips and generation history. Members can reopen work, recover drafts, download backups and pick up where they left off.",
  "overlay-alerts": "A transparent overlay page creators add as a browser source in their streaming software. When a tip lands, a fan follows or a member joins, a card pops onto the stream so the moment is celebrated live.",
  "overlay-goal": "The Overlay Goal page is a clean, stream-ready view of a creator's current tip goal. It shows the goal bar for the live stream and fills in real time as tips land, so the creator can place it on their broadcast and viewers can watch progress toward the target.",
  "party": "Play Party Trivia and Court Battle duels live with other creators in server-run rooms. Create a room and share its code, or join with one — fast answers score higher, categories rotate, and the winner takes the crown.",
  "photo-preset--slug": "A shared photo look from a Bow Down Visuals creator: preview the preset on this public page, then open it in the photo editor, add your own photo, and apply the same develop look from the preset packs to make it yours.",
  "pitch-fix": "A public board where members pitch what the site should build next and report what needs fixing. Submissions are reviewed before posting, the community can upvote pitches, and everyone can follow what ships.",
  "plan--slug": "A public content plan page shares the strategy behind a creator's next move. It presents the validated idea, the winning hook, the niche analysis, and the launch calendar in one readable page, so collaborators and fans can see what is coming and how it will roll out.",
  "playlist--id": "A playlist on Bow Down Visuals: play through a creator's set of videos and episodes in order, right in your browser. Audio and video mix freely, series group by season and episode, and listeners can follow, share, and comment along the way.",
  "post--id": "One post on Bow Down Visuals, shown on its own page with its replies and quotes gathered around it. Open a post from your timeline to read the full thread in context and add your own reply to the conversation.",
  "premiere--id": "The page for a scheduled first showing, where a finished video debuts at a set time with a countdown and live chat. Everyone watches in sync, and after it ends the page becomes the regular watch page for the video.",
  "presave--slug": "A Pre-save page lets fans save a creator's upcoming release before it drops. Visitors open the page for everything about the release in one place, connect their account, and save it to their own library so the music is waiting for them the moment it is released.",
  "press--handle": "A creator's official press kit — bio, photos, music, and booking info — on one public page bookers and press can open without signing in. Sections appear in the kit's saved order, with achievements, press quotes, and links out to the creator's profiles.",
  "privacy": "How Bow Down Visuals handles your data: what information is collected when you register and create, how it is used to run and personalize the platform, and when it is shared. It also covers cookies, data retention, and how to request deletion of your account data.",
  "promote": "The promotion desk where members turn finished content into campaigns, shoutouts and spotlight placements. Members pick what to push, set the tone and audience, and generate ready-to-post promo material.",
  "publish": "Publish is where members send finished work out from Bow Down Visuals to their connected platforms. Bring a creation or upload audio or video, add its title, artwork, description, and tags, choose where it goes, and post it or keep it as a draft from one screen.",
  "qr-login": "Sign in to Bow Down Visuals by scanning a QR code from a signed-in device. The page opened by the scan asks the signed-in member to approve or deny, and approving signs the waiting session in on the other device.",
  "referrals": "Grow Bow Down Visuals with your personal referral link: grab ready-made one-tap posts for the channels you already use, copy and share them, and recruit new creators. Track your recruits and climb the recruiter leaderboard as they join.",
  "refund-policy": "The public refund policy explaining how refunds work for credit packs, subscriptions and marketplace purchases. It sets out the time windows, what spent and unspent credit means, and how to ask support for a refund.",
  "remix": "Remix lets members take trending motions and styles and make them their own. Pick a motion or style that is moving now, apply it with your own character in the lead, and turn a passing trend into a fresh piece of content built around your act.",
  "reset-password": "Set a new password for your Bow Down Visuals account from the recovery link in your reset email. Enter and confirm the new password, and once it updates you are sent back to sign in and get back to creating.",
  "review--token": "Watch a shared cut and leave timestamped feedback on it: notes are tied to the exact second, and tapping a note jumps straight to that moment. Reviewers need no account, and the creator sees approvals and change requests in one place.",
  "saved": "A member's bookmark collection, gathering the posts, creators, sounds and videos they saved while browsing. Everything bookmarked sits one tap away, ready to revisit, use or share later.",
  "scenes": "Scenes is the directory of cities with a real creator scene on Bow Down Visuals. Each city page lists the creators who declared that city in their profile, their real shows, and the city's own chart, so members can find where the music around them is actually happening.",
  "scenes--slug": "One city's scene page: the creators who declared the city on their profiles, its real upcoming shows, and the city's own chart. Counts come from the same rails as the main charts, and visitors can open the creators, tracks, and videos behind them.",
  "scheduler": "Schedule video posts across your connected accounts from one calendar, including Instagram Reels, TikTok, and Facebook. The queue runs server-side, so posts fire on time even with the tab closed, and best-time tools help you pick the slot.",
  "search": "Discovery Search is the one search box for finding things across Bow Down Visuals. Members type a name or title and find creators, songs, videos, beats, playlists, and storefronts together, then open a result to listen, watch, follow, or shop from there.",
  "setlist": "Build your live show like a director: add songs from your library or by hand, set durations and energy, and drag them into an arc. The page times the total runtime, holds your stage notes, and can ask AI to place the opener, peaks, and closer.",
  "settings": "Manage your account in one place: your plan and billing, connected accounts, notifications, theme packs, your cursor, and content and privacy preferences. Developer access and the danger-zone controls for permanent changes live here too.",
  "shop--slug": "A creator's public shop storefront on Bow Down Visuals, open to anyone to browse. Visitors see the products that creator sells, add items to a cart, apply a discount or gift card code at checkout on the site, and receive purchases in their library after payment confirms.",
  "shorts": "Watch creator shorts on Bow Down Visuals in a full-screen vertical feed. Swipe through clips, react and comment, follow the sounds and challenges moving through them, and post your own short when the stage calls.",
  "showcase": "Browse real thumbnails, videos, and songs made by the Bow Down Visuals creator community. Get inspired by what other creators are publishing, then make your own and get featured in the showcase yourself.",
  "showcase--slug": "A page presenting one community creation made with Bow Down Visuals, whether a song or a video. Visitors can play the piece, appreciate the creator's work and follow the path to start creating their own.",
  "signup": "Signup is where a new creator creates a Bow Down Visuals account and starts creating. Enter a display or artist name, email, and password, agree to the terms, confirm the email link that arrives, and then sign in to open the studio and build a creator profile.",
  "social-proof": "A settings area where members connect accounts so verified audience numbers can show on their public profile. Only figures the platforms themselves report are displayed, each stamped with the date it was measured.",
  "sound--id": "Listen to one sound and use it in your next video. The page plays the sound, counts the videos already running it, shows those videos, and hands the sound straight to the editor so your own version can join them.",
  "splits--slug": "A royalty splits agreement on Bow Down Visuals, showing the agreed shares for everyone credited on a work, from the artist and featured performers to producers, writers, and collaborators. Everyone named can see exactly how the split was set.",
  "sponsors--id": "The detail page for one sponsorship deal, laying out the offer, deliverables and terms in one place. Brands and creators review applications here and fund the escrow on site so the deal can move forward.",
  "store-buy--kind--id": "Store Buy is the on-site checkout page for a single product, episode, series, or bundle in the store. Review what the purchase includes, pay securely without leaving Bow Down Visuals, and get the item delivered to your library for watching, listening, or downloading.",
  "store-success": "Order confirmed: the moment after a store purchase on Bow Down Visuals. The page verifies the order, shows your purchase details and next steps, and hands you the download, your library, the creator's profile, and a way to share the drop.",
  "storefront-product--id": "Buy directly from a creator on Bow Down Visuals: this product page covers digital drops, courses, gift cards, and bookable one-to-one sessions, with reviews and a wishlist. Pay on the page and your purchase lands in your library.",
  "storefronts": "A public directory of creator shops on Bow Down Visuals, where every creator runs a storefront for merch, music and digital drops. Visitors can search shops and creators, then step into any store to browse and buy.",
  "storefronts-builder": "Storefront Builder is the guided wizard creators use to build their shop on Bow Down Visuals. Work through naming the shop and writing its description, arranging products, and connecting a domain, then launch a storefront that looks unmistakably like your own corner of the site.",
  "sync-one-sheet--token": "A sync licensing one-sheet for an independent song, opened from a share link with no sign-in. Supervisors see the pitch at a glance — logline, mood, tempo and key, comparable artists, placement ideas, and whether stems or an instrumental are available — plus how to reach the creator.",
  "tab-albums": "All your songs, videos, and creative projects live in My Projects, and this view gathers the songs you have made. Open a project to keep working on it, check its progress, export the result, or share it for review.",
  "tab-analytics": "See live stats from every platform you connect, pulled into one hub covering followers, posts, and top content. Then ask the AI what is working, what to make next, and when to post it for the best chance to grow.",
  "tab-branding-shop": "The Branding Shop turns a creator's brand into merch fans can buy. AI designs the logo and product mockups, the creator sells the products from the shop, and fulfillment partners make and ship each order straight to fans, so the creator never handles inventory.",
  "tab-caption-styler": "A caption styling tool that transcribes a member's video and burns bold animated captions into it with word-level timing. Members pick a caption style, preview the result and export a clip ready to post.",
  "tab-comment-replies": "Comment Replies helps creators answer fans without starting from a blank box. Paste fan comments, pick a tone and add notes about your voice, and get on-brand reply drafts in your style that you can edit freely and copy back wherever the conversation is happening.",
  "tab-content-calendar": "A content calendar where members schedule video posts across their social platforms in advance. The queue runs server-side, so scheduled posts still go out even when the member's tab is closed.",
  "tab-discord-bot": "Wire up the Live Companion Bot for your Discord server: install the bot, point it at your announcements channel, and set who it alerts when you go live. It handles stream announcements, watch parties, and the site's live badge for your community.",
  "tab-gamers": "The gamers hub inside the stream dashboard, where gaming creators develop content ideas such as clickable stream titles and clip concepts. It sits alongside the announcement and scheduling tools that hype the community around each broadcast.",
  "tab-generations": "Generations is the history view inside My Projects, listing a member's AI generations newest first. Revisit songs, videos, and other generated work from here, see what each run produced, and pick past work back up instead of searching through the separate tools that made it.",
  "tab-hub": "The starting hub for creating, where members launch a song with video, a song on its own, a video, or the guided Creation Hub. Every project started here feeds the wider studio and can move on to branding when it is ready.",
  "tab-intros-outros": "Generate matching video intros and outros for your channel from your channel name, tagline, and logo. Finished stings are saved to your project and ready to drop straight into the video editor, so every video opens and closes on brand.",
  "tab-jewelry": "Design custom jewelry with AI guidance: choose metals, stones, and styles, talk through your idea in a consult, and get an estimate and a preview of your piece. Finished designs can be exported as a file ready for making.",
  "tab-locations": "Manage your video shoot locations for the Visual Vibes editor. Save places with a name and a photo — throne rooms, stages, streets, skies — then pick them visually when you build scenes or cover art instead of typing descriptions from scratch.",
  "tab-logo-maker": "The logo maker inside the Branding Kit, where members enter a brand name and style direction and generate professional logo marks for their channel. Finished logos anchor the rest of the member's visual identity.",
  "tab-mastering": "The quick mastering desk inside Audio Studio, where members upload a track and get an express, release-ready master. Polished audio can then flow into the video editor for promo clips and lyric videos.",
  "tab-merch": "Design and sell your own branded merch from the Branding Kit shop, with AI-designed logos and product mockups. Pick products, colors, and sizes, plan the drop, check out on the page, and track orders while makers ship directly to buyers.",
  "tab-my-clips": "Your generated promo clips library, inside your projects. Revisit every clip you have made, check the project and scene it came from, and publish it to your profile or showcase, share it for review, or clear out the ones you no longer need.",
  "tab-podcast": "The Podcast tab in Audio Studio is where members record, edit, and produce a podcast in one place. Work on episodes and dialogue, edit transcripts, and use the publish panel to prepare a finished show, with cleanup and mastering tools alongside in the same studio.",
  "tab-royalties": "Royalties is the dashboard where creators track what their catalog earns across platforms. Import distributor reports, watch totals and entries build up by song, platform, and period, record expected payouts, and get AI earnings insights drawn from your own imported numbers.",
  "tab-samples": "The samples desk inside Audio Studio, where members generate sample packs and find sounds for their tracks. Finished audio can move on to the video editor for promo clips and lyric videos, or into branding work.",
  "tab-sfx": "The SFX tool turns a written description into a generated sound effect for creators to use in songs and videos. Describe impacts, whooshes, risers, interface sounds, ambient beds, or foley, generate the sound, and keep it in your library to download or bundle into a pack.",
  "tab-stems": "Split any song into its separate parts, including vocals, drums, bass, and melody, or pull out just the instrumental or the vocal on its own. Use the separated stems for remixes, practice, backing tracks, and new productions.",
  "tab-stream-pack": "Generate a matching stream pack for your channel: overlays, alerts, panels, and screens in one chosen theme, with your channel name baked in. Save the pack to your library and drop the assets into your live stream setup.",
  "tab-virality-check": "A pre-flight scorecard members run before posting, grading hook strength, caption, hashtags and best posting time. It returns an honest readiness score with concrete fixes to strengthen the weakest parts of the post.",
  "team": "Run your crew as one team: a shared credit pool and shared vaults, with invites that anyone can accept at any rank to join. Fund the pool, manage members and roles, and choose whether spending falls back to personal balances when the pool runs low.",
  "templates-captions": "A library of caption packs for launches, promos and everyday posts that members can browse freely. Picking a pack opens AI caption generation, so members leave with ready-to-post words for their content.",
  "templates-hooks": "Hook Templates is a free gallery of opening ideas for short vertical videos. Browse proven hook templates, open any one of them, and generate scroll-stopping hooks with AI for your own clip, so a video starts with a strong first moment instead of a weak one.",
  "templates-thumbnails": "Browse and manage your generated thumbnails in one library. Open any thumbnail full size, download it for your next post, jump back into the maker for a new one, or remove old versions from the library while the file itself stays kept.",
  "terms": "The terms governing your use of Bow Down Visuals, covering accounts, subscriptions and billing, acceptable use, and ownership of the content you create with the tools. It also explains referral rewards, liability limits, and how changes to the terms take effect.",
  "thumbnail-studio": "A studio for video thumbnails where members generate scroll-stopping designs, test variants against each other with AI and browse their thumbnail library. Winning thumbnails are ready to attach to the next upload.",
  "tips": "A tip page desk where creators give fans a dedicated place to support them. Creators set up the page, share the link and set an optional goal, and every tip received shows up here in one feed.",
  "tips--handle": "A creator's tip page is the shared link fans use to tip that creator on Bow Down Visuals. A visitor opens the link, picks an amount, adds their support, and completes checkout, with the tip recorded for the creator whose handle the page carries.",
  "tools-ai-caption-generator": "Write better captions with AI from ready-made caption packs for releases, launches, tours, merch drops, and more. Add your own details, tune the tone until it sounds like you, and post with the hashtag set that ships with every pack.",
  "tools-ai-clip-maker": "Repurpose a long video into short vertical clips with AI: the maker finds the strongest moments, cuts and reframes them for vertical feeds, and adds captions in one flow. Streamers, podcasters, and vloggers each get cutting built for their kind of footage.",
  "tools-ai-hook-generator": "A tool page for generating scroll-stopping opening hooks for videos with AI. Creators pick a template style, such as a music promo or tutorial, and get a set of ready-to-use hooks in seconds.",
  "tools-ai-music-video-maker": "The AI Music Video Maker page explains how a song becomes a release-ready music video on Bow Down Visuals. Generate cinematic clips from text or images, or start from a template, cut lyric lines to the beat, assemble the edit, and export it in the shape each platform needs.",
  "tools-ai-song-maker": "Create original songs with AI: lyrics, melodies, and full production in any genre. Start from a one-line idea or bring your own lyrics, regenerate sections until the chorus lands, then master the track and add its cover and video in the same flow.",
  "tools-ai-thumbnail-maker": "Generate scroll-stopping thumbnails with AI: pick a proven template style, describe your video, and get a bold, high-contrast thumbnail built to earn the click. Styles cover many creator niches, and compositions stay legible on small screens.",
  "tour": "A tour planner where members map their show dates, let AI work out a smarter route and budget the whole run. Each city gets its own plan, so members can build the show and promote every stop like a headliner.",
  "track--id": "A track page is where anyone can stream a creator's audio on Bow Down Visuals. Press play to listen, see the track's stats, like, repost, share, and comment on it, add it to a playlist, explore more from the same creator, and buy the download where the creator offers one.",
  "trending": "The hashtags moving right now across posts and videos on Bow Down Visuals. Each topic shows how much posting and video activity sits behind it and links to its own hashtag page, and a trend radar panel watches what is heating up beyond the house.",
  "unlock--slug": "Unlock exclusive content from a creator on Bow Down Visuals: complete the gate's step, such as following the creator or sharing the page, and the hidden content is revealed only after it is verified. Sign in, do the step, and tap to unlock.",
  "vertical--vertical": "A lane page made for one kind of creator, gathering the top audio, top videos and leading creators in that craft. It shows the tools and workflows Bow Down Visuals shapes around that kind of work.",
  "video-editor": "Visual Vibes is the full timeline video editor that runs in the browser. Arrange clips and scenes, trim and fine-tune in the inspector, add captions, transitions, effects, and branding, preview the cut as it will export, and render the finished video ready to publish.",
  "watch--id": "A watch page is where anyone can view a creator's video on Bow Down Visuals. Play the video, see its views and likes, read and join the comments, share it, tip the creator from the page, and keep watching with the up-next queue and more work from the same creator.",
  "winners": "The Winners' Circle: meet the creators taking home Bow Down Visuals challenge crowns, and see the winning work that earned them. Every winner card is shareable, winning entries can be turned into a reel, and the next open challenge is one tap away.",
};
  const REVIEWED_PROSE_SOURCE = "scripts/generate-operator-knowledge.mjs REVIEWED_PROSE reviewed description (hand-written from the feature's own page and route code — supersedes the extracted page copy)";
  let reviewedProseCount = 0;
  for (const [id, text] of Object.entries(REVIEWED_PROSE)) {
    const entry = features.find((f) => f.id === id);
    if (!entry) {
      throw new Error(`reviewed prose: feature "${id}" is not in the knowledge base`);
    }
    const v = deepeningTextOk(text);
    if (!v || v.length < 150) {
      throw new Error(`reviewed prose: "${id}" fails the prose gate (25–300 chars, no money figure) or the 150-char full-prose floor`);
    }
    entry.description = v;
    entry.descriptionSource = REVIEWED_PROSE_SOURCE;
    reviewedProseCount++;
  }

  /* Price cross-check tripwire: registry vs server constants. */
  const crossChecks = SERVER_PRICE_LINKS.map((link) => {
    const constant = serverConstants.find((c) => c.constant === link.constant);
    const registry = creditCosts.get(link.endpoint);
    return {
      ...link,
      serverValue: constant?.value ?? null,
      serverSource: constant?.file ?? null,
      registryValue: registry?.cost ?? null,
      agree: constant && registry ? constant.value === registry.cost : null,
    };
  });
  for (const c of crossChecks) {
    if (c.agree === false) warnings.push(`PRICE DISAGREEMENT ${c.constant}=${c.serverValue} (${c.serverSource}) vs CREDIT_COSTS ${c.endpoint}=${c.registryValue}`);
  }

  let baseCommit = "unknown";
  try { baseCommit = execFileSync("git", ["-C", REPO_ROOT, "rev-parse", "HEAD"], { encoding: "utf8" }).trim(); } catch { /* not a git tree */ }

  const indexHtml = read(path.join(REPO_ROOT, "artifacts", "bow-down-visuals", "index.html"));
  const site = {
    name: "Bow Down Visuals",
    title: indexHtml.match(/property="og:title" content="([^"]+)"/)?.[1] ?? null,
    description: indexHtml.match(/name="description" content="([^"]+)"/)?.[1] ?? null,
    source: "artifacts/bow-down-visuals/index.html (og:title / meta description)",
  };

  /* Server-surface census (stack800 lane 9): every mounted route
     family, derived after all feature endpoint attachments settle. */
  const serverSurface = buildServerSurface(features);
  const serverEndpointsTotal = serverSurface.files.reduce((n, f) => n + f.endpoints, 0);
  const serverEndpointsVisible = serverSurface.files.reduce((n, f) => n + f.visible, 0);

  const kb = {
    generatedBy: "artifacts/api-server/scripts/generate-operator-knowledge.mjs",
    baseCommit,
    site,
    generatedAt: new Date().toISOString().slice(0, 10),
    counts: {
      routesInApp: routes.length,
      pageFiles: allPageFiles.length,
      features: features.length,
      excludedRoutes: excluded.filter((e) => e.kind === "route").length,
      excludedPageFiles: excluded.filter((e) => e.kind === "pageFile").length,
      pricedActions: creditCosts.size,
      routeFileEndpoints: routeFileEndpointCount,
      guides: guides.length,
      desks: desks.length,
      takeoverOffers: takeoverOffers.length,
      withDescriptions: features.filter((f) => f.description).length,
      withoutDescriptions: features.filter((f) => !f.description).length,
      serverRouteFiles: serverSurface.files.length,
      serverEndpoints: serverEndpointsTotal,
      serverEndpointsVisible,
      serverFilesClassified: serverSurface.files.filter((f) => f.classification).length,
    },
    packs,
    crossChecks,
    features: features.sort((a, b) => a.path.localeCompare(b.path)),
    excluded,
    serverSurface,
  };
  writeFileSync(OUT_FILE, JSON.stringify(kb, null, 2) + "\n");

  console.log(`operator knowledge → ${rel(OUT_FILE)}`);
  console.log(`routes in App.tsx: ${routes.length} · page files: ${allPageFiles.length}`);
  console.log(`features: ${features.length} · excluded routes: ${kb.counts.excludedRoutes} · excluded page files: ${kb.counts.excludedPageFiles}`);
  console.log(`server census: ${kb.counts.serverRouteFiles} route files · ${kb.counts.serverEndpoints} endpoints · ${kb.counts.serverEndpointsVisible} feature-visible · ${kb.counts.serverFilesClassified} families classified (none invisible)`);
  console.log(`priced actions in CREDIT_COSTS: ${creditCosts.size} · packs: ${packs.length} · guides: ${guides.length}`);
  console.log(`reviewed prose: ${reviewedProseCount} entries at the full-prose floor (REVIEWED_PROSE)`);
  for (const [endpoint, t] of tieredPrices) {
    console.log(`tiered price: ${endpoint} — ${t.tiers.map((x) => `≤${x.upToSeconds}s ${x.vb} VB`).join(" · ")} (from ${t.tiersSource})`);
  }
  for (const { spec, offer } of takeoverOffers) {
    console.log(`takeover offer: ${offer.name} — $${offer.priceDollars} / ${offer.durationDays} days (from ${spec.schemaFile} ${spec.constant}, door ${spec.doorLabel} ${spec.doorPath})`);
  }
  const stages = {};
  for (const f of features) stages[f.stage] = (stages[f.stage] ?? 0) + 1;
  console.log("stages:", stages);
  const unreviewed = excluded.filter((e) => e.reason.includes("UNREVIEWED"));
  if (unreviewed.length) {
    console.log(`\nUNREVIEWED page-file exclusions (${unreviewed.length}):`);
    for (const e of unreviewed) console.log("  " + e.key);
  }
  const deepenedTotal = Object.values(deepeningCounts).reduce((a, b) => a + b, 0);
  console.log(`description deepening: +${deepenedTotal} (namespace ${deepeningCounts.namespace} · page-title meta ${deepeningCounts.pageTitle} · SITE_FEATURES ${deepeningCounts.siteFeatures} · DESCRIPTION const ${deepeningCounts.metaConst})`);
  const noDesc = features.filter((f) => !f.description);
  console.log(`features without a sourced description: ${noDesc.length}`);
  for (const f of noDesc) console.log(`  still description-less: ${f.id} (${f.path})`);
  const noPrice = features.filter((f) => f.prices.length === 0);
  console.log(`features without attached prices: ${noPrice.length} (of ${features.length})`);
  if (warnings.length) { console.log("\nWARNINGS:"); for (const w of warnings) console.log("  " + w); }
}

main();
