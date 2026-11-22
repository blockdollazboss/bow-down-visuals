/* ─── Job error mapping (D6-01) ─────────────────────────────────────
   Background job workers store a member-visible error string on the
   job record. Raw seam errors (provider / ffmpeg / storage / DB) must
   never reach that field — they go to the logger only. A house-
   authored failure keeps its member copy by being thrown as a
   HouseJobError; memberJobError is the single mapping every worker
   catch uses: HouseJobError → its message, anything else → the
   site's house fallback sentence. */

export class HouseJobError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "HouseJobError";
  }
}

export function memberJobError(err: unknown, fallback: string): string {
  return err instanceof HouseJobError ? err.message : fallback;
}
