import { execFile } from "child_process";
import { promisify } from "util";
import {
  getAutoClipperScan,
  type AutoClipperSourceKind,
} from "./clipper-scan";
import type { AutoClipperScanCredit } from "@workspace/db";

const execFileAsync = promisify(execFile);

/* ─── Source credit carriage (Auto-Clipper step 6, scope §5 shape 1) ──
   Attribution by default: every clip cut from an EXTERNAL source (a
   Twitch / YouTube scan) carries its source creator — the name +
   canonical source link captured at resolve time and stored on the
   scan's own record (migration 0340's credit block) — end-to-end:

     scan record ──(cut request carries the scan id only)──▶ the cut
     job is stamped server-side from the scan record, the stamped
     credit rides the cut file's container metadata, the finished
     clip's surfaces render it, the export rail stamps it into the
     exported file's metadata, and the Shorts post copy is pre-filled
     with it (the FE seam, lib/auto-clipper.ts, mirrors the line).

   Trust rule: the credit ALWAYS comes from the server's own scan
   record, read owner-scoped at cut time. A client-supplied creator
   name is never read anywhere on this path — the cut request names
   the scan, the server names the creator.

   Honesty rules:
   - a member's OWN sources (an upload, their own Bow Down
     broadcast) carry NO source credit (null) — nothing is stamped,
     rendered, or pre-filled for them;
   - an external scan whose metadata couldn't be captured stamps the
     credit as UNKNOWN (external: true, creatorName: null) — the
     surfaces render "Source unknown" plainly rather than guessing
     a name, and no credit line is ever synthesized for it;
   - the source credit is SEPARATE from the opt-in "Made with Bow
     Down Visuals" tag (lib/attribution.ts), which stays exactly as
     it is — this module never touches that tag. */

/** The credit block as captured on the scan record (0340). */
export type SourceCredit = AutoClipperScanCredit;

/** The credit as stamped onto a cut job / clip: the scan's credit
 *  plus whether the source was external at all. `external: false`
 *  never occurs in a stamped value — own sources stamp null. */
export interface StampedSourceCredit {
  creatorName: string | null;
  sourceUrl: string | null;
  external: boolean;
}

/** Source kinds that are someone else's public stream — the only
 *  kinds that carry a source credit. */
export const EXTERNAL_SOURCE_KINDS: readonly AutoClipperSourceKind[] = [
  "twitch",
  "youtube",
];

export function isExternalSourceKind(kind: string): boolean {
  return (EXTERNAL_SOURCE_KINDS as readonly string[]).includes(kind);
}

/**
 * Resolve the source credit for a cut from the server's own scan
 * record (owner-scoped: another member's scan resolves to null here
 * and the route answers 400 — a cut never silently loses or borrows
 * a credit). Returns:
 *  - null            — the scan doesn't exist / isn't the member's,
 *                      OR the source is the member's own (upload /
 *                      Bow Down broadcast): no credit to carry;
 *  - a stamped credit — external source; creatorName may be null
 *                      (metadata not captured → "source unknown").
 */
export async function resolveScanSourceCredit(
  scanId: string,
  userId: string,
): Promise<StampedSourceCredit | null | undefined> {
  const record = await getAutoClipperScan(scanId, userId);
  if (!record) return undefined; // no such scan for this member
  if (!isExternalSourceKind(record.sourceKind)) return null;
  return {
    creatorName: record.credit?.creatorName ?? null,
    /* The credit block's canonical URL first; the scan row's own
       source_url is the same capture at resolve time — either is
       the server's record, never the client's word. */
    sourceUrl: record.credit?.sourceUrl ?? record.sourceUrl ?? null,
    external: true,
  };
}

/** The three honest states a stamped credit can be in. */
export type SourceCreditState = "named" | "unknown" | "none";

export function sourceCreditState(
  credit: StampedSourceCredit | null | undefined,
): SourceCreditState {
  if (!credit || !credit.external) return "none";
  return credit.creatorName ? "named" : "unknown";
}

/** The one credit line every surface renders / pre-fills:
 *  "Clip from {creator}'s stream — {link}". Empty for unknown and
 *  none — a name is never guessed, and "Source unknown" is a label
 *  for the clip's surfaces, not copy for a post. */
export function sourceCreditLine(
  credit: StampedSourceCredit | SourceCredit | null | undefined,
): string {
  if (!credit?.creatorName) return "";
  return credit.sourceUrl
    ? `Clip from ${credit.creatorName}'s stream — ${credit.sourceUrl}`
    : `Clip from ${credit.creatorName}'s stream`;
}

/** ffmpeg -metadata pairs carrying the credit in a video container.
 *  Keys are the ones the MP4/MOV muxer honestly keeps (proven by the
 *  disclosure stamp's ffprobe readbacks, lib/disclosure-metadata.ts):
 *  comment + description carry the line, copyright carries it as the
 *  rights credit, and title carries the clip's own title when given.
 *  Empty array unless the credit names a creator. */
export function sourceCreditMetadataArgs(
  credit: StampedSourceCredit | SourceCredit | null | undefined,
  title?: string | null,
): string[] {
  const line = sourceCreditLine(credit);
  if (!line) return [];
  const args: string[] = [];
  if (title) args.push("-metadata", `title=${title}`);
  args.push(
    "-metadata", `comment=${line}`,
    "-metadata", `description=${line}`,
    "-metadata", `copyright=${line}`,
  );
  return args;
}

/**
 * Stamp the source credit into a finished video file's container
 * metadata via a stream-copy remux (no re-encode, no quality
 * change) — the export rail's carriage, mirroring
 * stampVideoFileWithDisclosure's contract: returns true when the
 * stamped file was written, false when there is no named credit to
 * stamp or the stamp failed. Never throws — a failed stamp must
 * never fail the export it rides on; the caller reports the state.
 */
export async function stampVideoFileWithSourceCredit(
  inputPath: string,
  outputPath: string,
  credit: StampedSourceCredit | SourceCredit | null | undefined,
  title?: string | null,
  timeoutMs = 120_000,
): Promise<boolean> {
  const args = sourceCreditMetadataArgs(credit, title);
  if (args.length === 0) return false;
  try {
    await execFileAsync(
      "ffmpeg",
      ["-y", "-i", inputPath, "-c", "copy", ...args, "-movflags", "+faststart", outputPath],
      { timeout: timeoutMs },
    );
    return true;
  } catch {
    return false;
  }
}
