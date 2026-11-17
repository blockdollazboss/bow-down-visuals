/**
 * vault-model.ts — the Creator Vault 3D-model assign path's pure
 * decisions (Final Stack lane 13, migration 0352).
 *
 * A creator can install a 3D body (a GLB file) on their character:
 * the World figure loader stands that body in the hall instead of
 * the flat portrait whenever model_url is set and the body loads.
 * This module owns the upload's rules so the route stays thin and
 * the rules stay testable:
 *
 *  - GLB only: the file name must end in .glb AND the bytes must
 *    carry the binary glTF header ("glTF" magic, version 2). An
 *    extension alone is not proof — a renamed zip must not land in
 *    storage wearing a .glb name, where the World would then fail
 *    to parse it in front of everyone. (The loader ALSO refuses a
 *    body that parses without its textures — the fallback law —
 *    but refusing junk at the door is cheaper than refusing it in
 *    every hall.)
 *  - Size-bounded: VAULT_MODEL_MAX_BYTES. The house fixture bodies
 *    are ~4–6 MB; 25 MB leaves generous headroom for a creator's
 *    own export while keeping one upload from becoming a memory
 *    or egress event (the upload is buffered, like artist-voices'
 *    25 MB rail).
 *  - Storage key: `${userId}/models/${vaultId}-${uuid}.glb` — the
 *    reference-videos layout (`${userId}/reference-videos/…`)
 *    carried to models, so a member's bodies live under their own
 *    prefix and one character's re-upload never overwrites
 *    another's file.
 *
 * Assigning a model costs ZERO credits — conversion pricing is a
 * separate, conditional item; this is plumbing.
 */

export const VAULT_MODEL_MAX_BYTES = 25 * 1024 * 1024;

export const VAULT_MODEL_CONTENT_TYPE = "model/gltf-binary";

export type GlbUploadRejection =
  | "missing_file"
  | "not_glb_extension"
  | "empty_file"
  | "too_large"
  | "not_glb_binary";

export type GlbUploadVerdict =
  | { ok: true }
  | { ok: false; reason: GlbUploadRejection; status: number; error: string };

const reject = (reason: GlbUploadRejection, status: number, error: string): GlbUploadVerdict => ({
  ok: false,
  reason,
  status,
  error,
});

/** The binary glTF header every real .glb starts with: the ASCII
 *  magic "glTF", then the version as a little-endian uint32 (2),
 *  then the file's total length as a little-endian uint32. */
export function hasGlbHeader(bytes: Uint8Array): boolean {
  if (bytes.length < 12) return false;
  // "glTF"
  if (bytes[0] !== 0x67 || bytes[1] !== 0x6c || bytes[2] !== 0x54 || bytes[3] !== 0x46) {
    return false;
  }
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  return view.getUint32(4, true) === 2;
}

/**
 * Judge one uploaded file. `size` is the byte count the upload
 * layer reports; `header` is (at least) the file's first 12 bytes.
 * Order matters: the cheap structural refusals (missing, name,
 * size) land before the byte check so the error a member reads is
 * the truest one.
 */
export function validateGlbUpload(input: {
  originalname?: string | null;
  size?: number | null;
  header?: Uint8Array | null;
}): GlbUploadVerdict {
  const name = (input.originalname ?? "").trim().toLowerCase();
  if (!name) return reject("missing_file", 400, "Choose a .glb file to upload.");
  if (!name.endsWith(".glb")) {
    return reject("not_glb_extension", 400, "That file isn't a .glb — a character's 3D body must be a GLB file.");
  }
  const size = typeof input.size === "number" ? input.size : 0;
  if (size <= 0) return reject("empty_file", 400, "That file is empty — choose a GLB with a body in it.");
  if (size > VAULT_MODEL_MAX_BYTES) {
    return reject(
      "too_large",
      413,
      `That GLB is too large — a character's 3D body can be at most ${Math.floor(VAULT_MODEL_MAX_BYTES / (1024 * 1024))} MB.`,
    );
  }
  if (!input.header || !hasGlbHeader(input.header)) {
    return reject(
      "not_glb_binary",
      400,
      "That file says .glb but doesn't hold a GLB body — export a binary glTF (.glb) and try again.",
    );
  }
  return { ok: true };
}

/** The storage key a vault's model lands under (see header). */
export function vaultModelKey(userId: string, vaultId: string, uuid: string): string {
  return `${userId}/models/${vaultId}-${uuid}.glb`;
}
