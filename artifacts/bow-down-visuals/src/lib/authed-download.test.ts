/**
 * authed-download — the Stack 1700 email-export fix's shared helper.
 *
 * Behavioural pins (the FE suite runs in node, no DOM, so the
 * browser bits — URL.createObjectURL and document — are stubbed):
 * the download goes through the caller's authed fetch with the URL
 * untouched (the Bearer header rides the fetch layer, never a query
 * param); the saved filename comes from the server's
 * Content-Disposition when present, else the fallback; and a non-OK
 * response throws with the server's plain words and triggers NO
 * download — an error JSON must never land as a fake CSV/SVG.
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  downloadAuthedFile,
  filenameFromContentDisposition,
  triggerBlobDownload,
} from "./authed-download";

function stubBrowser() {
  const anchor = { href: "", download: "", click: vi.fn(), remove: vi.fn() };
  const appendChild = vi.fn();
  const createObjectURL = vi.fn(() => "blob:fake-url");
  const revokeObjectURL = vi.fn();
  vi.stubGlobal("document", {
    createElement: vi.fn(() => anchor),
    body: { appendChild },
  });
  vi.stubGlobal("URL", { createObjectURL, revokeObjectURL });
  return { anchor, appendChild, createObjectURL, revokeObjectURL };
}

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("filenameFromContentDisposition", () => {
  it("takes the quoted filename from the header", () => {
    expect(
      filenameFromContentDisposition('attachment; filename="my-list-subscribers.csv"', "fallback.csv"),
    ).toBe("my-list-subscribers.csv");
  });

  it("takes an unquoted filename", () => {
    expect(filenameFromContentDisposition("attachment; filename=my-list.csv", "fallback.csv")).toBe(
      "my-list.csv",
    );
  });

  it("decodes an RFC 5987 filename*", () => {
    expect(
      filenameFromContentDisposition("attachment; filename*=UTF-8''my%20list.csv", "fallback.csv"),
    ).toBe("my list.csv");
  });

  it("falls back when the header is absent or carries no filename", () => {
    expect(filenameFromContentDisposition(null, "fallback.csv")).toBe("fallback.csv");
    expect(filenameFromContentDisposition("attachment", "fallback.csv")).toBe("fallback.csv");
    expect(filenameFromContentDisposition("attachment; filename=", "fallback.csv")).toBe("fallback.csv");
  });
});

describe("triggerBlobDownload", () => {
  it("object-URLs the blob, clicks an anchor with the filename, then revokes", () => {
    const { anchor, appendChild, createObjectURL, revokeObjectURL } = stubBrowser();
    const blob = new Blob(["a,b\n"], { type: "text/csv" });
    triggerBlobDownload(blob, "my-list-subscribers.csv");
    expect(createObjectURL).toHaveBeenCalledWith(blob);
    expect(anchor.href).toBe("blob:fake-url");
    expect(anchor.download).toBe("my-list-subscribers.csv");
    expect(appendChild).toHaveBeenCalledWith(anchor);
    expect(anchor.click).toHaveBeenCalledTimes(1);
    expect(anchor.remove).toHaveBeenCalledTimes(1);
    expect(revokeObjectURL).toHaveBeenCalledWith("blob:fake-url");
  });
});

describe("downloadAuthedFile", () => {
  const csv = "email,name\nfan@example.com,Fan\n";

  it("fetches the URL through the caller's authed fetch and saves the server's filename", async () => {
    const { anchor, createObjectURL, revokeObjectURL } = stubBrowser();
    const fetchAuthed = vi.fn(
      async () =>
        new Response(csv, {
          status: 200,
          headers: {
            "Content-Type": "text/csv",
            "Content-Disposition": 'attachment; filename="my-list-subscribers.csv"',
          },
        }),
    );
    const saved = await downloadAuthedFile(
      fetchAuthed,
      "/api/email-list/lists/list-1/export",
      "my-list-subscribers.csv",
      "Couldn't download the CSV.",
    );
    expect(fetchAuthed).toHaveBeenCalledWith("/api/email-list/lists/list-1/export");
    expect(fetchAuthed).toHaveBeenCalledTimes(1);
    expect(saved).toBe("my-list-subscribers.csv");
    expect(createObjectURL).toHaveBeenCalledTimes(1);
    expect(anchor.download).toBe("my-list-subscribers.csv");
    expect(anchor.click).toHaveBeenCalledTimes(1);
    expect(revokeObjectURL).toHaveBeenCalledWith("blob:fake-url");
  });

  it("falls back to the caller's filename when the server sends no Content-Disposition", async () => {
    const { anchor, createObjectURL } = stubBrowser();
    const fetchAuthed = vi.fn(async () => new Response("<svg/>", { status: 200 }));
    const saved = await downloadAuthedFile(
      fetchAuthed,
      "/api/milestones/m-1/card",
      "my-track-milestone-card.svg",
      "Couldn't download the milestone card.",
    );
    expect(saved).toBe("my-track-milestone-card.svg");
    expect(createObjectURL).toHaveBeenCalledTimes(1);
    expect(anchor.download).toBe("my-track-milestone-card.svg");
  });

  it("a 401 throws plain words (the server's Unauthorized maps to the sign-in line) and triggers no download", async () => {
    const { createObjectURL } = stubBrowser();
    const fetchAuthed = vi.fn(
      async () =>
        new Response(JSON.stringify({ error: "Unauthorized" }), {
          status: 401,
          headers: { "Content-Type": "application/json" },
        }),
    );
    await expect(
      downloadAuthedFile(fetchAuthed, "/api/email-list/lists/list-1/export", "x.csv", "Couldn't download the CSV."),
    ).rejects.toThrow("Please sign in to do that.");
    expect(createObjectURL).not.toHaveBeenCalled();
  });

  it("a 404 throws the server's words and triggers no download", async () => {
    const { anchor, createObjectURL } = stubBrowser();
    const fetchAuthed = vi.fn(
      async () =>
        new Response(JSON.stringify({ error: "List not found." }), {
          status: 404,
          headers: { "Content-Type": "application/json" },
        }),
    );
    await expect(
      downloadAuthedFile(fetchAuthed, "/api/email-list/lists/nope/export", "x.csv", "Couldn't download the CSV."),
    ).rejects.toThrow("List not found.");
    expect(createObjectURL).not.toHaveBeenCalled();
    expect(anchor.click).not.toHaveBeenCalled();
  });

  it("a non-JSON error body throws the caller's fallback and triggers no download", async () => {
    const { createObjectURL } = stubBrowser();
    const fetchAuthed = vi.fn(async () => new Response("", { status: 500 }));
    await expect(
      downloadAuthedFile(fetchAuthed, "/api/email-list/lists/list-1/export", "x.csv", "Couldn't download the CSV."),
    ).rejects.toThrow("Couldn't download the CSV.");
    expect(createObjectURL).not.toHaveBeenCalled();
  });
});
