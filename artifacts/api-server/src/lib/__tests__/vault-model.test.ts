/**
 * vault-model.test.ts — the GLB assign rules (Final Stack lane 13):
 * a character's 3D body must be a REAL binary glTF, size-bounded,
 * and land under the owner's own storage prefix. The route is a
 * thin shell over these decisions (see artist-vaults-model.test.ts
 * for the HTTP contract).
 */
import { describe, it, expect } from "vitest";
import {
  VAULT_MODEL_MAX_BYTES,
  hasGlbHeader,
  validateGlbUpload,
  vaultModelKey,
} from "../vault-model";

/** A minimal real GLB header: magic + version 2 + total length. */
function glbHeader(totalLength = 12): Uint8Array {
  const b = new Uint8Array(Math.max(12, totalLength));
  b.set([0x67, 0x6c, 0x54, 0x46], 0); // "glTF"
  const v = new DataView(b.buffer);
  v.setUint32(4, 2, true);
  v.setUint32(8, totalLength, true);
  return b;
}

describe("hasGlbHeader", () => {
  it("accepts a real GLB header", () => {
    expect(hasGlbHeader(glbHeader())).toBe(true);
  });

  it("rejects a JSON glTF (.gltf text) wearing GLB clothes", () => {
    const text = new TextEncoder().encode('{"asset":{"version":"2.0"}}');
    expect(hasGlbHeader(text)).toBe(false);
  });

  it("rejects version 1 binaries", () => {
    const b = glbHeader();
    new DataView(b.buffer).setUint32(4, 1, true);
    expect(hasGlbHeader(b)).toBe(false);
  });

  it("rejects short and empty buffers", () => {
    expect(hasGlbHeader(new Uint8Array(4))).toBe(false);
    expect(hasGlbHeader(new Uint8Array(0))).toBe(false);
  });

  it("rejects a zip (PK) renamed to .glb", () => {
    const zip = new Uint8Array([0x50, 0x4b, 0x03, 0x04, 0, 0, 0, 0, 0, 0, 0, 0]);
    expect(hasGlbHeader(zip)).toBe(false);
  });
});

describe("validateGlbUpload", () => {
  const good = { originalname: "body.glb", size: 1024, header: glbHeader() };

  it("accepts a well-formed GLB upload", () => {
    expect(validateGlbUpload(good)).toEqual({ ok: true });
  });

  it("accepts an upper-case .GLB name", () => {
    expect(validateGlbUpload({ ...good, originalname: "Body.GLB" })).toEqual({ ok: true });
  });

  it("refuses a missing file name as a 400", () => {
    const v = validateGlbUpload({ originalname: null, size: 10, header: glbHeader() });
    expect(v).toMatchObject({ ok: false, reason: "missing_file", status: 400 });
  });

  it("refuses a non-.glb extension before looking at bytes", () => {
    const v = validateGlbUpload({ ...good, originalname: "body.gltf" });
    expect(v).toMatchObject({ ok: false, reason: "not_glb_extension", status: 400 });
  });

  it("refuses an empty file", () => {
    const v = validateGlbUpload({ ...good, size: 0 });
    expect(v).toMatchObject({ ok: false, reason: "empty_file", status: 400 });
  });

  it("refuses an oversize file as a 413 at the bound", () => {
    const v = validateGlbUpload({ ...good, size: VAULT_MODEL_MAX_BYTES + 1 });
    expect(v).toMatchObject({ ok: false, reason: "too_large", status: 413 });
  });

  it("accepts a file exactly at the bound", () => {
    expect(validateGlbUpload({ ...good, size: VAULT_MODEL_MAX_BYTES })).toEqual({ ok: true });
  });

  it("refuses bytes that are not a GLB, however they are named", () => {
    const v = validateGlbUpload({ ...good, header: new Uint8Array(12) });
    expect(v).toMatchObject({ ok: false, reason: "not_glb_binary", status: 400 });
  });

  it("refuses when no header bytes were read at all", () => {
    const v = validateGlbUpload({ ...good, header: null });
    expect(v).toMatchObject({ ok: false, reason: "not_glb_binary", status: 400 });
  });
});

describe("vaultModelKey", () => {
  it("lands under the owner's models prefix, per vault, per upload", () => {
    expect(vaultModelKey("user-1", "vault-9", "uuid-1")).toBe(
      "user-1/models/vault-9-uuid-1.glb",
    );
  });
});
