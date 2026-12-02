/**
 * authed-download.ts — the authed file-download pattern (Stack 1700
 * email-export fix).
 *
 * requireAuth accepts ONLY an `Authorization: Bearer <token>` header.
 * A plain `<a href="/api/...">` is a browser navigation: it sends
 * cookies only, never the localStorage Bearer token — so every
 * authed download reached requireAuth header-less and answered 401,
 * for every signed-in user, every time (proven twice on live staging).
 *
 * The fix is frontend-only and rides the page's own authed fetch:
 * fetch the URL with the Bearer header attached, read the body as a
 * Blob, and trigger the download from an object URL (the house
 * pattern, e.g. FinalVideoExport / GuestQuestions). The token NEVER
 * goes in a query param or URL (it would land in logs/history) and
 * requireAuth is untouched.
 *
 * A non-OK response NEVER becomes a downloaded file: the error is
 * thrown with the server's own plain words (via apiErrorMessage) so
 * the caller can surface it through the page's error state instead
 * of handing the user an error JSON dressed as a CSV/SVG.
 */
import { apiErrorMessage } from "./api-error";

/** Filename from a `Content-Disposition: attachment; filename="x.csv"` header; the fallback when absent or unparseable. */
export function filenameFromContentDisposition(header: string | null, fallback: string): string {
  if (!header) return fallback;
  for (const part of header.split(";")) {
    const trimmed = part.trim();
    const match = /^filename\*?=([^]+)$/i.exec(trimmed);
    if (!match) continue;
    let value = match[1]!.trim();
    if (value.toLowerCase().startsWith("utf-8''")) {
      try {
        value = decodeURIComponent(value.slice(7));
      } catch {
        return fallback;
      }
    }
    value = value.replace(/^"(.*)"$/, "$1").replace(/^'(.*)'$/, "$1");
    if (value) return value;
  }
  return fallback;
}

/** The house blob-download trigger: object URL + a programmatic anchor click, revoked once the download starts. */
export function triggerBlobDownload(blob: Blob, filename: string): void {
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  URL.revokeObjectURL(url);
}

/**
 * Download a requireAuth-guarded file through the caller's own authed
 * fetch (which attaches the Bearer header) — `fetchAuthed` is the
 * page's existing authedFetch/authFetch, passed in, never rebuilt
 * here. Returns the filename the download was saved as. Throws on a
 * non-OK response with the server's plain error words; no file is
 * triggered in that case.
 */
export async function downloadAuthedFile(
  fetchAuthed: (url: string) => Promise<Response>,
  url: string,
  fallbackFilename: string,
  fallbackMessage: string,
): Promise<string> {
  const res = await fetchAuthed(url);
  if (!res.ok) {
    const data = await res.json().catch(() => ({}));
    throw new Error(apiErrorMessage(data, fallbackMessage));
  }
  const blob = await res.blob();
  const filename = filenameFromContentDisposition(res.headers.get("content-disposition"), fallbackFilename);
  triggerBlobDownload(blob, filename);
  return filename;
}
