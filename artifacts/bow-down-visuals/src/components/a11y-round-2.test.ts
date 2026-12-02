/**
 * Round-2 accessibility pins (stack900, lane K3) — the whole 2D site,
 * following lane05's source-scanner pattern (a11y-editor-panels.test.ts).
 * World files are out of scope (their panels have their own nav family).
 *
 * Classes pinned:
 *  1. dialogs wired to the house focus contract (useModalA11y) and the
 *     keyboard-operable custom surfaces fixed this round;
 *  2. no icon-only button without an accessible name;
 *  3. no form field without a label association (placeholder-only is
 *     not a label) — with the acquittals encoded below;
 *  4. the global :focus-visible outline stays UNLAYERED (so Tailwind's
 *     layered outline-none can never suppress it) and no !-important or
 *     inline outline suppression exists in the tree;
 *  5. no toggle-shaped button without an aria state attribute.
 *     Stack50 W4 C4-10: the class-5 scanner is extended — it sees
 *     shadcn <Button>, follows one level of same-file handler
 *     indirection, and follows onToggle/open/expanded prop pairs;
 *     genuine non-disclosures sit on its explicit acquittal list.
 *
 * Acquittals (evidence in ~/workspace/stack900-a11y-round-2-report.md):
 *  - display:none file inputs are ref-triggered by named visible
 *    controls; they are absent from the a11y tree by construction.
 *  - ui/input + ui/textarea forward {...props}; callers name them.
 *  - an <input> inside pages/email-list.tsx's generated embed-snippet
 *    STRING is text, not a rendered control (string-literal style="…"
 *    attribute — JSX style is always an expression).
 *  - a button whose only child is an <img alt="…"> is named by the alt.
 *  - controls inside a display:none container are not rendered.
 */
import { describe, it, expect } from "vitest";
import * as fs from "node:fs";
import * as path from "node:path";

const SRC = path.resolve(__dirname, "..");
const WORLD = (rel: string) =>
  rel.startsWith("pages/world") || rel.startsWith("components/world");

function allSources(): { rel: string; src: string }[] {
  const out: { rel: string; src: string }[] = [];
  const walk = (dir: string) => {
    for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
      const p = path.join(dir, e.name);
      if (e.isDirectory()) walk(p);
      else if (e.name.endsWith(".tsx") && !e.name.includes(".test.")) {
        const rel = path.relative(SRC, p).split(path.sep).join("/");
        if (!WORLD(rel)) out.push({ rel, src: fs.readFileSync(p, "utf8") });
      }
    }
  };
  walk(SRC);
  return out;
}
const read = (rel: string) => fs.readFileSync(path.join(SRC, rel), "utf8");
/* Wave 9 keyed two htmlFor values (store-dashboard preorder-release
   labels): htmlFor={t("storeDashboard.storePreorderRelease")} resolves
   in every catalog to the input's literal id, so the label association
   still holds at runtime — but the scanner below only reads literal
   htmlFor forms. Resolve keyed htmlFor through the en catalog so the
   sweep keeps proving the association instead of going blind to it. */
function flatCatalog(o: unknown, p = "", out: Record<string, string> = {}): Record<string, string> {
  if (o && typeof o === "object" && !Array.isArray(o)) {
    for (const [k, v] of Object.entries(o as Record<string, unknown>)) {
      const key = p ? `${p}.${k}` : k;
      if (v && typeof v === "object" && !Array.isArray(v)) flatCatalog(v, key, out);
      else out[key] = v as string;
    }
  }
  return out;
}
const EN_FLAT = flatCatalog(JSON.parse(read("locales/en.json")));

function stripBlockComments(src: string): string {
  // String-aware: a naive regex stripper eats `accept="audio/*…"`
  // attribute values as comment starts and corrupts the scan.
  let out = "";
  let i = 0;
  let quote: string | null = null;
  while (i < src.length) {
    const c = src[i];
    if (quote) {
      out += c;
      if (c === "\\") {
        out += src[i + 1] ?? "";
        i += 2;
        continue;
      }
      if (c === quote) quote = null;
      i++;
      continue;
    }
    if (c === '"' || c === "'" || c === "`") {
      quote = c;
      out += c;
      i++;
      continue;
    }
    if (c === "/" && src[i + 1] === "*") {
      const end = src.indexOf("*/", i + 2);
      i = end === -1 ? src.length : end + 2;
      continue;
    }
    if (c === "/" && src[i + 1] === "/") {
      const end = src.indexOf("\n", i + 2);
      i = end === -1 ? src.length : end;
      continue;
    }
    out += c;
    i++;
  }
  return out;
}
function tagEnd(s: string, i: number): number {
  let depth = 0;
  let quote: string | null = null;
  while (i < s.length) {
    const c = s[i];
    if (quote) {
      if (c === quote) quote = null;
    } else if (c === '"' || c === "'" || c === "`") quote = c;
    else if (c === "{") depth++;
    else if (c === "}") depth--;
    else if (c === ">" && depth === 0) break;
    i++;
  }
  return i;
}
function elementEnd(s: string, from: number, tag: string): number {
  let depth = 1;
  const re = new RegExp(`<${tag}\\b|</${tag}>`, "g");
  re.lastIndex = from;
  let m: RegExpExecArray | null;
  while ((m = re.exec(s))) {
    if (m[0].startsWith("</")) {
      depth--;
      if (depth === 0) return m.index + m[0].length;
    } else {
      const e = tagEnd(s, m.index + m[0].length);
      if (s[e - 1] !== "/") depth++;
      re.lastIndex = e + 1;
    }
  }
  return s.length;
}

/* ── class 3 scanner ─────────────────────────────────────────────── */
function unlabelledControls(rawSrc: string): string[] {
  const s = stripBlockComments(rawSrc);
  const wraps: [number, number][] = [];
  for (const m of s.matchAll(/<label\b[^>]*>/g)) {
    const end = s.indexOf("</label>", m.index + m[0].length);
    if (end !== -1) wraps.push([m.index, end]);
  }
  const normId = (x: string) => x.replace(/[`$\\{}]/g, "").replace(/\s+/g, "");
  const htmlFors = new Set(
    [...s.matchAll(/htmlFor=(?:"([^"]+)"|\{`([^`]+)`\}|\{"([^"]+)"\})/g)].map((m) =>
      normId(m[1] ?? m[2] ?? m[3] ?? ""),
    ),
  );
  /* Keyed htmlFor (Wave 9): htmlFor={t("ns.key")} / htmlFor={i18n.t("ns.key")}
     — the resolved catalog value IS the id (verbatim in all 10 catalogs
     for the two keyed sites). Resolve it so the association still counts. */
  for (const m of s.matchAll(/htmlFor=\{(?:i18n\.)?t\("([^"]+)"[^)]*\)/g)) {
    const resolved = EN_FLAT[m[1] ?? ""];
    if (typeof resolved === "string" && resolved.trim() !== "") htmlFors.add(normId(resolved));
  }
  // Field-lending counts only for the editor's real Field component.
  const importsEditorField = /import\s*\{[^}]*\bField\b[^}]*\}\s*from\s*"[^"]*controls"/.test(s);
  const fieldSpans: [number, number][] = [];
  if (importsEditorField) {
    const stack: number[] = [];
    for (const m of s.matchAll(/<Field\b|<\/Field>/g)) {
      if (m[0].startsWith("</")) {
        const start = stack.pop();
        if (start !== undefined) fieldSpans.push([start, m.index + m[0].length]);
      } else stack.push(m.index);
    }
  }
  const bad: string[] = [];
  for (const m of s.matchAll(/<(input|select|textarea)\b/g)) {
    const end = tagEnd(s, m.index + m[0].length);
    const tag = s.slice(m.index, end + 1);
    if (/aria-label|aria-labelledby|aria-hidden/.test(tag)) continue;
    if (tag.includes('type="hidden"')) continue;
    if (/\{\.\.\./.test(tag)) continue; // spread primitive forwards props
    if (/type="file"/.test(tag) && /className="[^"]*\bhidden\b/.test(tag)) continue;
    if (/\bstyle="/.test(tag)) continue; // embed-snippet string text, not JSX
    const idm = /\bid=(?:"([^"]+)"|\{`([^`]+)`\}|\{"([^"]+)"\})/.exec(tag);
    if (idm && htmlFors.has(normId(idm[1] ?? idm[2] ?? idm[3] ?? ""))) continue;
    if (wraps.some(([a, b]) => a <= m.index && m.index <= b)) continue;
    const elEnd = tag.endsWith("/>") ? end + 1 : elementEnd(s, end + 1, m[1]);
    const lent = fieldSpans.some(([a, b]) => {
      if (!(a <= m.index && elEnd <= b)) return false;
      const openEnd = tagEnd(s, a + "<Field".length);
      return (
        !/\S/.test(s.slice(openEnd + 1, m.index)) &&
        !/\S/.test(s.slice(elEnd, b - "</Field>".length))
      );
    });
    if (lent) continue;
    bad.push(tag.replace(/\s+/g, " ").slice(0, 110));
  }
  return bad;
}

/* ── class 2 scanner ─────────────────────────────────────────────── */
function hasRenderableText(inner: string): boolean {
  const text = inner.replace(/<[^>]*>/g, " ");
  if (/[A-Za-z0-9]/.test(text)) return true;
  for (const m of inner.matchAll(/\{([^{}]*)\}/g)) {
    if (/[A-Za-z_$][\w$.[\]'"]*/.test(m[1])) return true;
  }
  return false;
}
function unnamedButtons(rawSrc: string): string[] {
  const s = stripBlockComments(rawSrc);
  const hiddenSpans: [number, number][] = [];
  for (const m of s.matchAll(/<div\b/g)) {
    const e = tagEnd(s, m.index + m[0].length);
    if (/className="[^"]*\bhidden\b/.test(s.slice(m.index, e + 1))) {
      hiddenSpans.push([m.index, elementEnd(s, e + 1, "div")]);
    }
  }
  const bad: string[] = [];
  const check = (start: number, tag: string, inner: string) => {
    if (/aria-label|aria-labelledby/.test(tag)) return;
    if (hasRenderableText(inner)) return;
    if (/<img[^>]*\balt=\{?("[^"]+"|[A-Za-z_$])/.test(inner)) return; // named by img alt
    if (hiddenSpans.some(([a, b]) => a <= start && start <= b)) return;
    bad.push(tag.replace(/\s+/g, " ").slice(0, 110));
  };
  for (const m of s.matchAll(/<button\b/g)) {
    const end = tagEnd(s, m.index + m[0].length);
    const tag = s.slice(m.index, end + 1);
    if (tag.endsWith("/>")) continue;
    check(m.index, tag, s.slice(end + 1, elementEnd(s, end + 1, "button")));
  }
  for (const m of s.matchAll(/role="button"/g)) {
    const start = s.lastIndexOf("<", m.index);
    const tagName = /^<([A-Za-z][\w.]*)/.exec(s.slice(start, start + 40))?.[1] ?? "";
    if (tagName === "button" || !tagName) continue;
    const end = tagEnd(s, start + 1);
    const tag = s.slice(start, end + 1);
    if (tag.endsWith("/>")) {
      check(start, tag, "");
    } else {
      check(start, tag, s.slice(end + 1, elementEnd(s, end + 1, tagName)));
    }
  }
  return bad;
}

/* ── class 5 scanner (extended, Stack50 W4 C4-10) ──────────────────
 * Two toggle shapes, both proven against the tree:
 *  flip       — a setter called with a boolean negation
 *               (setX(!x), setX((p) => !p), toggleX(!x));
 *  disclosure — a setter called with an identity ternary
 *               (setX(cur === id ? null : id)) — accordion/panel shape.
 * Selection setters (setX(value)) and list mutators (setX(prev =>
 * prev.filter(...))) are NOT toggles and stay out of scope.
 *
 * The original scanner only saw a flip written inline in a raw
 * <button>'s own onClick — three blind spots let C4-06…C4-09 ship
 * stateless (census C4-10). The extended scanner also:
 *  (a) treats shadcn <Button> as a button tag;
 *  (b) follows one level of indirection: an onClick that calls a
 *      handler DEFINED IN THE SAME FILE whose own body flips state.
 *      The handler test is stricter than the inline one — the flip
 *      argument is bounded to the call's own parentheses, the flip
 *      shapes are anchored, and the disclosure ternary must compare
 *      the setter's OWN state var (setX(x === id ? …)), so selection
 *      ternaries (setMsg(mode === "x" ? …)), value coercions
 *      (setX(!!value)) and busy-flag writes inside action handlers
 *      whose argument merely CONTAINS a "(!" later in the body are
 *      not flips;
 *  (c) follows prop-drilled toggles: a button with onClick={onToggle}
 *      inside a component that receives onToggle together with an
 *      open/expanded prop (the FinalVideoExport shape, C4-07).
 * A flagged button is an offender unless it sits on the explicit
 * CLASS5_ACQUITTALS list (file + handler + why it is genuinely not a
 * disclosure); the sweep also fails on a stale acquittal whose flag
 * no longer exists, so the list cannot silently rot. */
function braceEnd(s: string, i: number): number {
  let depth = 0;
  let quote: string | null = null;
  while (i < s.length) {
    const c = s[i];
    if (quote) {
      if (c === "\\") { i += 2; continue; }
      if (c === quote) quote = null;
    } else if (c === '"' || c === "'" || c === "`") quote = c;
    else if (c === "{") depth++;
    else if (c === "}") { depth--; if (depth === 0) return i; }
    i++;
  }
  return s.length;
}
function parenArg(text: string, openIdx: number): string {
  let depth = 0;
  let quote: string | null = null;
  for (let i = openIdx; i < text.length; i++) {
    const c = text[i];
    if (quote) {
      if (c === "\\") i++;
      else if (c === quote) quote = null;
      continue;
    }
    if (c === '"' || c === "'" || c === "`") { quote = c; continue; }
    if (c === "(") depth++;
    else if (c === ")") { depth--; if (depth === 0) return text.slice(openIdx, i + 1); }
  }
  return text.slice(openIdx, openIdx + 120);
}
const FLIP_ARG_ANCHORED = /^\(\s*(!\s*[A-Za-z_$][\w$]*\s*\)|\(?\s*\w+\s*\)?\s*=>\s*!|prev\s*=>\s*!)/;
const DISCLOSURE_ARG = /\(\s*\w+\s*(===|!==)\s*[^)]*\?/;
function isFlipText(text: string): boolean {
  for (const m of text.matchAll(/(set[A-Z]\w*|toggle\w*)\s*\(/g)) {
    const argText = parenArg(text, m.index + m[0].length - 1);
    if (FLIP_ARG_ANCHORED.test(argText) || DISCLOSURE_ARG.test(argText)) return true;
  }
  return false;
}
function isHandlerFlipText(text: string): boolean {
  for (const m of text.matchAll(/(set[A-Z]\w*|toggle\w*)\s*\(/g)) {
    const argText = parenArg(text, m.index + m[0].length - 1);
    if (FLIP_ARG_ANCHORED.test(argText)) return true;
    if (m[1].startsWith("set")) {
      const varName = m[1].slice(3, 4).toLowerCase() + m[1].slice(4);
      if (new RegExp(`^\\(\\s*${varName}\\s*(===|!==)`).test(argText)) return true;
    }
  }
  return false;
}
function flipHandlers(s: string): Set<string> {
  const names = new Set<string>();
  for (const m of s.matchAll(/(?:async\s+)?function\s+([A-Za-z_$][\w$]*)\s*\(/g)) {
    const name = m[1];
    if (!name) continue;
    const brace = s.indexOf("{", m.index + m[0].length);
    if (brace === -1) continue;
    const sig = s.slice(m.index, brace);
    if (sig.includes(";")) continue;
    const body = s.slice(brace, braceEnd(s, brace) + 1);
    if (isHandlerFlipText(body)) names.add(name);
  }
  for (const m of s.matchAll(/const\s+([A-Za-z_$][\w$]*)\s*=\s*(?:async\s*)?\(/g)) {
    const name = m[1];
    if (!name) continue;
    const arrow = s.indexOf("=>", m.index + m[0].length);
    if (arrow === -1) continue;
    const between = s.slice(m.index, arrow);
    if (between.includes(";")) continue;
    let j = arrow + 2;
    while (j < s.length && /\s/.test(s[j])) j++;
    let body: string;
    if (s[j] === "{") body = s.slice(j, braceEnd(s, j) + 1);
    else {
      const nl = s.indexOf("\n", j);
      body = s.slice(j, nl === -1 ? s.length : nl);
    }
    if (isHandlerFlipText(body)) names.add(name);
  }
  return names;
}
function onToggleSpans(s: string): [number, number][] {
  const spans: [number, number][] = [];
  for (const m of s.matchAll(/(?:function\s+[A-Za-z_$][\w$]*\s*\(|const\s+[A-Za-z_$][\w$]*\s*=\s*\()/g)) {
    const paren = s.indexOf("(", m.index);
    const dStart = s.indexOf("{", paren);
    if (dStart === -1) continue;
    const dEnd = braceEnd(s, dStart);
    const props = s.slice(dStart, dEnd + 1);
    if (!/\bonToggle\b/.test(props) || !/(\bopen\b|\bexpanded\b)/.test(props)) continue;
    const closeParen = s.indexOf(")", dEnd);
    if (closeParen === -1) continue;
    const bStart = s.indexOf("{", closeParen);
    if (bStart === -1) continue;
    spans.push([m.index, braceEnd(s, bStart)]);
  }
  return spans;
}
interface ToggleFlag { tag: string; via: string }
function togglesWithoutState(rawSrc: string): ToggleFlag[] {
  const s = stripBlockComments(rawSrc);
  const bad: ToggleFlag[] = [];
  const handlers = flipHandlers(s);
  const otSpans = onToggleSpans(s);
  for (const m of s.matchAll(/<(button|Button)\b/g)) {
    const end = tagEnd(s, m.index + m[0].length);
    const tag = s.slice(m.index, end + 1);
    if (/aria-expanded|aria-pressed|aria-checked|aria-selected|role=/.test(tag)) continue;
    const ocAt = tag.indexOf("onClick={");
    if (ocAt === -1) continue;
    const exprStart = m.index + ocAt + "onClick=".length;
    const expr = s.slice(exprStart, braceEnd(s, exprStart) + 1);
    let via: string | null = null;
    if (isFlipText(expr)) via = "direct";
    if (!via) {
      for (const h of handlers) {
        if (new RegExp(`\\b${h}\\b`).test(expr)) { via = `handler:${h}`; break; }
      }
    }
    if (!via && /^\{\s*(props\.)?onToggle\s*\}$/.test(expr.trim())) {
      if (otSpans.some(([a, b]) => a <= m.index && m.index <= b)) via = "onToggle-prop";
    }
    if (via) bad.push({ tag: tag.replace(/\s+/g, " ").slice(0, 110), via });
  }
  return bad;
}
/* Explicit class-5 acquittals (C4-10): controls the extended scanner
 * flags whose handler flips state, but which are genuinely NOT
 * disclosures — no region is shown or hidden by the button. Social
 * actions swap their own label/title with the server state; run /
 * load / export actions flip only busy/phase flags on the way to
 * doing their one job. Each entry must keep matching a live flag or
 * the sweep fails (no stale acquittals). */
const CLASS5_ACQUITTALS: { rel: string; via: string; reason: string }[] = [
  { rel: "components/audio/DeverbPanel.tsx", via: "handler:startDeverb", reason: "Run button — starts the deverb job; its flips are job-phase flags and it shows/hides no region." },
  { rel: "components/discovery/cards.tsx", via: "handler:handleRepost", reason: "Social row action — repost/undo against the server; its title swaps with the state. Not a disclosure." },
  { rel: "components/player/MediaActions.tsx", via: "handler:handleLike", reason: "Social action — like/unlike against the server; its title swaps Like/Unlike. Not a disclosure." },
  { rel: "components/player/MediaActions.tsx", via: "handler:handleRepost", reason: "Social action — repost/undo against the server; its title swaps with the state. Not a disclosure." },
  { rel: "components/social/PostCard.tsx", via: "handler:toggleSave", reason: "Social action — save/unsave against the server; the bookmark icon fills when saved. Not a disclosure." },
  { rel: "pages/artist-vault.tsx", via: "handler:loadSongs", reason: "Load action — fetches the song list; its flips are loading flags only." },
  { rel: "pages/audio-studio.tsx", via: "handler:exportStemMidi", reason: "Export action — generates a MIDI download; its flips are busy flags only." },
  /* REMOVED (Wave 9 cert): pages/memberships.tsx handler:load was a
     scanner artifact, not a disclosure — load()'s body slice bled to
     end-of-file under the scanner's quote tracking and swallowed the
     setPausePickId(pausePickId === m.id ? …) flip 518 lines down, so the
     two retry buttons flagged as handler:load. W9-C05 keying changed the
     quote-desync pattern, load()'s body now slices true (1,312 chars,
     no flip in it), the buttons flag nothing, and the acquittal went
     stale by the test's own no-stale-acquittals guard. The buttons are
     still plain retry/load actions (onClick={() => void load()}); if a
     real toggle-shaped button ever appears here the sweep flags it. */
  { rel: "pages/shorts.tsx", via: "handler:doLike", reason: "Social action — like/unlike against the server. Not a disclosure." },
  { rel: "pages/shorts.tsx", via: "handler:toggleFollow", reason: "Social action — follow/unfollow against the server; its label swaps Follow/Following. Not a disclosure." },
  { rel: "pages/songs.tsx", via: "handler:exportMidi", reason: "Export action — generates a MIDI download; its flips are busy flags only." },
  { rel: "pages/stream/playlist.tsx", via: "handler:handleFollow", reason: "Social action — follow/unfollow against the server; its title swaps with the state. Not a disclosure." },
];


describe("round 2 — class 3: every form field has an accessible name", () => {
  it("no unlabelled input/select/textarea anywhere on the 2D site", {
    timeout: 60_000,
  }, () => {
    const offenders: string[] = [];
    for (const { rel, src } of allSources()) {
      for (const tag of unlabelledControls(src)) offenders.push(`${rel}: ${tag}`);
    }
    expect(offenders).toEqual([]);
  });
});

describe("round 2 — class 2: every button has an accessible name", () => {
  it("no unnamed button or role=button anywhere on the 2D site", {
    timeout: 60_000,
  }, () => {
    const offenders: string[] = [];
    for (const { rel, src } of allSources()) {
      for (const tag of unnamedButtons(src)) offenders.push(`${rel}: ${tag}`);
    }
    expect(offenders).toEqual([]);
  });
});

describe("round 2 — class 5: toggles expose their state", () => {
  it("no toggle-shaped button without aria-pressed/expanded/checked/selected", {
    timeout: 60_000,
  }, () => {
    const offenders: string[] = [];
    const acquittedUsed = new Set<string>();
    for (const { rel, src } of allSources()) {
      for (const flag of togglesWithoutState(src)) {
        const acq = CLASS5_ACQUITTALS.find((a) => a.rel === rel && a.via === flag.via);
        if (acq) {
          acquittedUsed.add(`${acq.rel}::${acq.via}`);
          continue;
        }
        offenders.push(`${rel}: ${flag.tag}`);
      }
    }
    expect(offenders).toEqual([]);
    /* No stale acquittals: every entry must still match a live flag. */
    expect(
      CLASS5_ACQUITTALS.filter((a) => !acquittedUsed.has(`${a.rel}::${a.via}`)).map(
        (a) => `${a.rel}::${a.via} — ${a.reason}`,
      ),
    ).toEqual([]);
  });
});

describe("round 2 — class 4: keyboard focus can never be suppressed", () => {
  const css = read("index.css");
  it("the global :focus-visible gold outline lives OUTSIDE any @layer", () => {
    const withoutLayers = css.replace(/@layer[^{]*\{(?:[^{}]|\{[^{}]*\})*\}/g, "");
    expect(withoutLayers).toContain(":focus-visible");
    expect(withoutLayers).toMatch(/:focus-visible\s*\{[^}]*outline:\s*2px solid/);
  });
  it("no !-important outline utility or inline outline suppression in the tree", {
    timeout: 60_000,
  }, () => {
    const offenders: string[] = [];
    for (const { rel, src } of allSources()) {
      // !-important outline utilities or inline style={{ outline: "none" }}
      if (/!outline-|outline-[\w[\]]*!|outline\s*:\s*["']none["']/.test(src)) offenders.push(rel);
    }
    expect(offenders).toEqual([]);
  });
});

describe("round 2 — Stack 1000 R2-A01/A02/A03: the three census items, pinned", () => {
  it("R2-A01: the AI-audio sample play/pause button names its sample", () => {
    const src = read("components/audio-studio/AiAudio.tsx");
    expect(src).toContain(`onClick={() => togglePlay(s)}
                        aria-label={`);
    expect(src).toContain('t("samples.playSample", { defaultValue: "Play {{name}}", name: s.name })');
    expect(src).toContain('t("samples.pauseSample", { defaultValue: "Pause {{name}}", name: s.name })');
  });

  it("R2-A02: the pricing switcher is navigation, not tabs", () => {
    const src = read("components/PricingSwitcher.tsx");
    expect(src).not.toContain('role="tablist"');
    expect(src).not.toContain('role="tab"');
    expect(src).not.toContain("aria-selected");
    expect(src).toContain("<nav");
    expect(src).toContain('aria-label="Pricing"');
    expect(src).toContain('aria-current={active === "credits" ? "page" : undefined}');
    expect(src).toContain('aria-current={active === "plans" ? "page" : undefined}');
  });

  it("R2-A03: both authed-download failure banners are live regions", () => {
    expect(read("pages/email-list.tsx")).toContain(
      '<div role="alert" className="mx-auto mt-6 flex max-w-2xl items-start gap-3 rounded-xl border border-red-500/30 bg-red-500/10 p-4 text-sm text-red-200">',
    );
    expect(read("components/analytics-hub/MilestoneTracker.tsx")).toContain(
      '<div role="alert" className="mt-4 flex items-start gap-3 rounded-2xl border border-red-500/30 bg-red-500/10 p-4 text-sm text-red-200">',
    );
  });
});

describe("round 2 — class 1: the dialog focus contract", () => {
  const hook = read("hooks/use-modal-a11y.ts");
  it("useModalA11y is stack-aware (one Escape closes one dialog)", () => {
    expect(hook).toContain("openStack");
  });
  const wired = [
    "pages/shop.tsx",
    "components/AwayDigestModal.tsx",
    "components/DailyBonusModal.tsx",
    "components/ExtensionPromoModal.tsx",
    "components/DiscordAnnounceModal.tsx",
    "components/FacebookPostModal.tsx",
    "components/InstagramPostModal.tsx",
    "components/TikTokPostModal.tsx",
    "components/XPostModal.tsx",
    "components/GenerateArtistImageModal.tsx",
    "components/HelpPanel.tsx",
    "components/MysteryCrate.tsx",
    "components/QRCode.tsx",
    "components/QRLogin.tsx",
    "components/ShareForReview.tsx",
    "components/TemplatePicker.tsx",
    "components/LoadingScreenModal.tsx",
    "components/SpotlightModal.tsx",
    "components/player/AddToPlaylist.tsx",
    "components/social/ReportButton.tsx",
    "components/song/CoverSongModal.tsx",
    "components/song/HarmonyGeneratorModal.tsx",
    "components/song/SingingVoiceModal.tsx",
    "components/song/VocalPolishModal.tsx",
    "components/song/LrcExportModal.tsx",
    "components/wave8/SponsorPipeline.tsx",
    "contexts/CreditConfirmContext.tsx",
    "components/ShareMenu.tsx",
    "components/OnboardingTour.tsx",
    "components/PhotoLightbox.tsx",
    "components/cheat-code-easter-egg.tsx",
    "components/milestones/BragModal.tsx",
    "components/retention/LevelUpModal.tsx",
    "components/retention/SharkDropModal.tsx",
    "components/social/StoryViewer.tsx",
    "components/TeleprompterPlayer.tsx",
    "components/cheat-code-jackpot.tsx",
  ];
  it.each(wired)("%s routes its dialog through useModalA11y", (rel) => {
    expect(read(rel)).toContain("useModalA11y");
  });
  it("the custom surfaces fixed this round are keyboard-operable", () => {
    expect(read("components/player/StreamingPlayerBar.tsx")).toContain('role="slider"');
    expect(read("components/player/StreamingPlayerBar.tsx")).toContain("onKeyDown");
    expect(read("components/player-upgrades/DuelCover.tsx")).toContain("onKeyDown");
    expect(read("components/audio/DeverbPanel.tsx")).toContain('role="button"');
    expect(read("components/audio/LufsPanel.tsx")).toContain('role="button"');
    expect(read("components/audio/VocalTunePanel.tsx")).toContain('role="button"');
    expect(read("components/SongSegmentPicker.tsx")).toContain('role: "slider"');
    expect(read("components/discovery/NotificationsBell.tsx")).toContain('role="button"');
  });
});
