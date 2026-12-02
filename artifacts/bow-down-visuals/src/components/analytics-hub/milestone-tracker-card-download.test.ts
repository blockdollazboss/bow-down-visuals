/**
 * MilestoneTracker — milestone-card download rides the authed fetch
 * (Stack 1700, second instance of the email-export defect).
 *
 * The card endpoint GET /api/milestones/:id/card sits behind
 * requireAuth, and the old plain `<a href={.../card} target="_blank">`
 * was a browser navigation — cookies only, never the localStorage
 * Bearer token — so the card answered 401 for every signed-in user,
 * the same shape as the email-list CSV export. The card is now a
 * button that calls this component's own authFetch on the same URL
 * and downloads the SVG Blob from an object URL; a non-OK answer
 * lands on the component's error banner, never as a downloaded
 * error JSON dressed as an SVG.
 *
 * The FE suite runs in node (no DOM), so these tests pin the wiring
 * in source, like the sibling honest-load pins — and the download
 * helper's own behaviour (header-carried filename, no download on
 * failure) is proven behaviourally in lib/authed-download.test.ts.
 */
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const read = (rel: string) => readFileSync(new URL(rel, import.meta.url), "utf8");
const src = read("./MilestoneTracker.tsx");
const cardAt = src.indexOf("async function downloadCard(m: Milestone) {");
const downloadCard = src.slice(cardAt, src.indexOf("async function logMilestone()", cardAt));

function flat(o: unknown, p = "", out: Record<string, string> = {}): Record<string, string> {
  if (o && typeof o === "object" && !Array.isArray(o)) {
    for (const [k, v] of Object.entries(o as Record<string, unknown>)) {
      const key = p ? `${p}.${k}` : k;
      if (v && typeof v === "object" && !Array.isArray(v)) flat(v, key, out);
      else out[key] = v as string;
    }
  }
  return out;
}

describe("the milestone card no longer navigates — it downloads through authFetch", () => {
  it("no plain anchor to the card URL remains anywhere in the component", () => {
    expect(src).not.toContain("href={`/api/milestones/${m.id}/card`}");
  });

  it("the card is a button wired to downloadCard, disabled while its card downloads", () => {
    expect(src).toContain("onClick={() => downloadCard(m)}");
    expect(src).toContain("disabled={downloadingCardId === m.id}");
    expect(src).toContain("const [downloadingCardId, setDownloadingCardId] = useState<string | null>(null);");
  });

  it("downloadCard fetches the same card URL through authFetch (Bearer attached by the fetch layer)", () => {
    expect(downloadCard).toContain("await downloadAuthedFile(");
    expect(downloadCard).toContain("authFetch,");
    expect(downloadCard).toContain("`/api/milestones/${m.id}/card`,");
  });

  it("the saved filename is the slugged track title, an SVG", () => {
    expect(downloadCard).toContain("`${slug}-milestone-card.svg`,");
  });

  it("a failed card download lands on the error banner, never as a downloaded file", () => {
    expect(downloadCard).toContain('setError(plainErrorText(e, t("milestones.cardDownloadFailed")));');
    expect(downloadCard).toContain('t("milestones.cardDownloadFailed")');
  });

  it("the failure copy resolves in en", () => {
    expect(flat(JSON.parse(read("../../locales/en.json")))["milestones.cardDownloadFailed"]).toBe(
      "Couldn't download the milestone card.",
    );
  });
});

describe("the card download never leaks the token into a URL", () => {
  it("downloadCard builds no query param and touches no token itself", () => {
    expect(downloadCard).not.toContain("?");
    expect(downloadCard).not.toContain("getAccessToken");
    expect(downloadCard).not.toContain("Authorization");
  });
});
