/**
 * Email List Builder (/email-list) — CSV export rides the authed
 * fetch (Stack 1700 email-export fix).
 *
 * The old export was a plain `<a href={.../export}>`: a browser
 * navigation sends cookies only, never the localStorage Bearer
 * token requireAuth demands — so the export answered 401 for every
 * signed-in user, every time (proven twice on live staging). The
 * export is now a button that calls the page's own authedFetch on
 * the same URL and downloads the response Blob from an object URL;
 * a non-OK answer lands on the page's shared error state, never as
 * a downloaded error JSON dressed as a CSV.
 *
 * The FE suite runs in node (no DOM), so these tests pin the wiring
 * in source, like the sibling honest-load pins — and the download
 * helper's own behaviour (header-carried filename, no download on
 * failure) is proven behaviourally in lib/authed-download.test.ts.
 */
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const read = (rel: string) => readFileSync(new URL(rel, import.meta.url), "utf8");
const page = read("./email-list.tsx");
const exportAt = page.indexOf("async function downloadCsv() {");
const downloadCsv = page.slice(exportAt, page.indexOf("const loadLists = useCallback", exportAt));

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

describe("the CSV export no longer navigates — it downloads through authedFetch", () => {
  it("no plain anchor to the export URL remains anywhere in the page", () => {
    expect(page).not.toContain("href={`/api/email-list/lists/${activeListId}/export`}");
  });

  it("the export is a button wired to downloadCsv, disabled while it runs", () => {
    expect(page).toContain("onClick={downloadCsv}");
    expect(page).toContain("disabled={exporting}");
    expect(page).toContain("const [exporting, setExporting] = useState(false);");
  });

  it("downloadCsv fetches the same export URL through authedFetch (Bearer attached by the fetch layer)", () => {
    expect(downloadCsv).toContain("await downloadAuthedFile(");
    expect(downloadCsv).toContain("authedFetch,");
    expect(downloadCsv).toContain("`/api/email-list/lists/${activeListId}/export`,");
  });

  it("the saved filename keeps the list handle, from the server header when present", () => {
    expect(downloadCsv).toContain("`${activeList.handle}-subscribers.csv`,");
  });

  it("a failed export lands on the shared error state, never as a downloaded file", () => {
    expect(downloadCsv).toContain('setError(plainErrorText(e, t("email-list.couldn_t_download_the_csv")));');
    expect(downloadCsv).toContain('t("email-list.couldn_t_download_the_csv")');
  });

  it("the failure copy resolves in en", () => {
    expect(flat(JSON.parse(read("../locales/en.json")))["email-list.couldn_t_download_the_csv"]).toBe(
      "Couldn't download the CSV.",
    );
  });
});

describe("the export never leaks the token into a URL", () => {
  it("downloadCsv builds no query param and touches no token itself", () => {
    expect(downloadCsv).not.toContain("?");
    expect(downloadCsv).not.toContain("getAccessToken");
    expect(downloadCsv).not.toContain("Authorization");
  });
});
