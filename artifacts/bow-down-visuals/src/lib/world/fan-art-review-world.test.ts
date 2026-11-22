/**
 * fan-art-review-world — the Fan Art review queue, in-World
 * (Stack 50 Wave 6, item B6-02). On 2D the queue lives only in
 * artist setup (src/pages/artist-setup.tsx) as the self-contained
 * FanArtReviewDesk; a World-first creator never saw fan
 * submissions waiting on them. The fix is the B5-06 pattern: mount
 * the 2D component whole — no re-implementation — in the World
 * creator-profile desk surface (the My Studio board's stack,
 * directly beside MyProfileDesk, the profile desk it sits beside
 * on 2D). Pins:
 * (a) the host lazy-loads the real component and stacks it in the
 *     my-studio board right after the profile desk;
 * (b) the mounted component is the queue itself: it reads and
 *     decides through lib/profile-website's free rails, keeps its
 *     honest load states (404 = no profile yet → honest empty;
 *     any other failure → error + retry), and carries no charge —
 *     no CreditConfirm stands on a free rail;
 * (c) the seam rails are the server's exact paths.
 */
import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

const read = (rel: string) =>
  readFileSync(fileURLToPath(new URL(rel, import.meta.url)), "utf8");
const panelSrc = read("../../components/world/StationPanel.tsx");
const deskSrc = read("../../components/artist/FanArtReviewDesk.tsx");
const seamSrc = read("../profile-website.ts");

describe("fan art review in-World (B6-02) — the 2D desk, mounted whole", () => {
  it("the host lazy-loads the real FanArtReviewDesk component", () => {
    expect(panelSrc).toContain(
      'const FanArtReviewDesk = lazy(() => import("@/components/artist/FanArtReviewDesk"));',
    );
    expect(panelSrc).toContain("<FanArtReviewDesk />");
    expect(panelSrc).toContain('resetKey={`${station.id}:fan-art-review`}');
  });

  it("it stacks in the My Studio board directly beside the profile desk", () => {
    const profileAt = panelSrc.indexOf("<MyProfileDesk isLight={isLight} />");
    const fanArtAt = panelSrc.indexOf("<FanArtReviewDesk />");
    const chooseArtistAt = panelSrc.indexOf("<ChooseArtistDesk isLight={isLight} />");
    expect(profileAt).toBeGreaterThan(-1);
    expect(fanArtAt).toBeGreaterThan(profileAt);
    expect(chooseArtistAt).toBeGreaterThan(fanArtAt);
    /* The board it stacks in is the my-studio board. */
    const boardAt = panelSrc.indexOf('station.id === "my-studio"');
    expect(boardAt).toBeGreaterThan(-1);
    expect(boardAt).toBeLessThan(fanArtAt);
  });

  it("the mounted desk is the queue itself — decisions ride the profile-website seam", () => {
    expect(deskSrc).toContain('data-testid="fan-art-review-desk"');
    expect(deskSrc).toContain("fetchFanArtQueue");
    expect(deskSrc).toContain("reviewFanArtPiece");
    expect(deskSrc).toContain('from "@/lib/profile-website"');
    expect(deskSrc).toContain("fanArtActionsFor");
  });

  it("the seam rails are the server's exact paths — queue read + per-piece decision", () => {
    expect(seamSrc).toContain('fetch("/api/creator-profiles/me/fan-art")');
    expect(seamSrc).toContain("`/api/creator-profiles/me/fan-art/${encodeURIComponent(pieceId)}`");
    expect(seamSrc).toContain('method: "PATCH"');
    expect(seamSrc).toContain("body: JSON.stringify({ action })");
  });

  it("the desk keeps its honest load states in-World — no fake-empty queue", () => {
    /* 404 = no creator profile yet → honest empty; anything else
       is the error state with its retry. */
    expect(deskSrc).toContain("status === 404");
    expect(deskSrc).toContain("setError(true)");
    expect(deskSrc).toContain("setRetryNonce((n) => n + 1)");
    expect(deskSrc).toContain("Your fan art queue couldn't load right now.");
  });

  it("reviewing is a free rail — no charge, no CreditConfirm anywhere in the flow", () => {
    expect(deskSrc).not.toContain("confirmedFetch");
    expect(deskSrc).not.toContain("useConfirmedApi");
    expect(deskSrc).not.toContain("CreditConfirm");
  });
});
