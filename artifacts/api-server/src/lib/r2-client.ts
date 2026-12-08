import { S3Client, PutObjectCommand, GetObjectCommand, DeleteObjectCommand, ListObjectsV2Command, HeadObjectCommand, CreateMultipartUploadCommand, UploadPartCommand, CompleteMultipartUploadCommand, AbortMultipartUploadCommand, ListPartsCommand, ListMultipartUploadsCommand } from "@aws-sdk/client-s3";
import { getSignedUrl } from "@aws-sdk/s3-request-presigner";
import { Readable } from "stream";

/* R2 object storage client — S3-compatible API for Cloudflare R2.
   Replaces Supabase Storage for user uploads to eliminate egress fees. */

const R2_ACCOUNT_ID = process.env.R2_ACCOUNT_ID ?? "";
const R2_ACCESS_KEY = process.env.R2_ACCESS_KEY_ID ?? "";
const R2_SECRET_KEY = process.env.R2_SECRET_ACCESS_KEY ?? "";
const R2_BUCKET = process.env.R2_BUCKET_NAME ?? "bow-down-visuals-media";
const R2_PUBLIC_URL = process.env.R2_PUBLIC_URL ?? "";

let client: S3Client | null = null;

function getR2Client(): S3Client {
  if (client) return client;
  if (!R2_ACCESS_KEY || !R2_SECRET_KEY) {
    throw new Error("R2 credentials not configured (R2_ACCESS_KEY_ID / R2_SECRET_ACCESS_KEY)");
  }
  client = new S3Client({
    region: "auto",
    endpoint: `https://${R2_ACCOUNT_ID}.r2.cloudflarestorage.com`,
    credentials: {
      accessKeyId: R2_ACCESS_KEY,
      secretAccessKey: R2_SECRET_KEY,
    },
  });
  return client;
}

export function r2PublicUrl(key: string): string {
  if (R2_PUBLIC_URL) {
    return `${R2_PUBLIC_URL.replace(/\/+$/, "")}/${key.replace(/^\/+/, "")}`;
  }
  // Fallback to S3-style URL (requires public bucket)
  return `https://${R2_BUCKET}.${R2_ACCOUNT_ID}.r2.cloudflarestorage.com/${key}`;
}

/* ── Active-content allowlist (SOLVE-EVERYTHING Stack 2, hole-hunt B1) ──
   The media bucket is served from the site's public media domain. A
   presigned PUT used to accept ANY content type and ANY key, so an
   authenticated user could store an HTML/SVG/script payload and have
   it served as active content from a domain visitors trust. Uploads
   are now allowlisted on BOTH the content type and the key extension:
   media, documents and archives only — never HTML, SVG, XHTML or
   script types, and never a key whose extension says active content
   (the served Content-Type alone is not the whole story; some clients
   sniff). Enforced inside the presign functions below so every route
   that mints an upload URL inherits it. */
export class R2UploadNotAllowedError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "R2UploadNotAllowedError";
  }
}

const R2_ALLOWED_CONTENT_TYPES: ReadonlySet<string> = new Set([
  // images (SVG deliberately absent — it is scriptable markup)
  "image/png", "image/jpeg", "image/jpg", "image/gif", "image/webp",
  "image/avif", "image/bmp", "image/tiff", "image/x-icon", "image/vnd.microsoft.icon",
  // video / audio
  "video/mp4", "video/webm", "video/quicktime", "video/x-msvideo", "video/x-matroska",
  "audio/mpeg", "audio/mp4", "audio/wav", "audio/x-wav", "audio/ogg", "audio/flac",
  "audio/aac", "audio/webm", "audio/x-aiff",
  // documents / data / archives
  "application/pdf", "application/json", "application/zip", "application/x-zip-compressed",
  "application/octet-stream", "text/plain", "text/csv",
  "application/msword",
  "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
  "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
  "application/vnd.openxmlformats-officedocument.presentationml.presentation",
  "application/vnd.ms-excel", "application/vnd.ms-powerpoint",
  // fonts
  "font/woff", "font/woff2", "font/ttf", "font/otf",
  "application/font-woff", "application/font-woff2",
]);

const R2_BLOCKED_KEY_EXTENSIONS: ReadonlySet<string> = new Set([
  "html", "htm", "shtml", "xhtml", "xml", "svg", "js", "mjs", "cjs",
  "jsx", "ts", "tsx", "php", "asp", "aspx", "jsp", "cgi", "pl", "py",
  "rb", "sh", "bash", "exe", "dll", "so", "dylib", "jar", "swf", "wasm",
]);

export function assertR2UploadAllowed(key: string, contentType: string): void {
  const ct = contentType.split(";")[0]!.trim().toLowerCase();
  if (!R2_ALLOWED_CONTENT_TYPES.has(ct)) {
    throw new R2UploadNotAllowedError(
      `Content type not allowed for media uploads: ${contentType}`,
    );
  }
  const lastSegment = key.split("/").pop() ?? "";
  const dot = lastSegment.lastIndexOf(".");
  if (dot > 0) {
    const ext = lastSegment.slice(dot + 1).toLowerCase();
    if (R2_BLOCKED_KEY_EXTENSIONS.has(ext)) {
      throw new R2UploadNotAllowedError(
        `File extension not allowed for media uploads: .${ext}`,
      );
    }
  }
}

export async function r2Upload(key: string, body: Buffer | Uint8Array | Readable | string, contentType?: string): Promise<string> {
  const s3 = getR2Client();
  const command = new PutObjectCommand({
    Bucket: R2_BUCKET,
    Key: key,
    Body: body as any,
    ContentType: contentType,
  });
  await s3.send(command);
  return r2PublicUrl(key);
}

export async function r2Delete(key: string): Promise<void> {
  const s3 = getR2Client();
  await s3.send(new DeleteObjectCommand({ Bucket: R2_BUCKET, Key: key }));
}

export async function r2Download(key: string): Promise<Buffer> {
  const s3 = getR2Client();
  const res = await s3.send(new GetObjectCommand({ Bucket: R2_BUCKET, Key: key }));
  const body = res.Body as any;
  if (!body) throw new Error(`R2 object not found: ${key}`);
  // Body can be a stream, Buffer, or Uint8Array depending on runtime
  if (Buffer.isBuffer(body)) return body;
  if (body instanceof Uint8Array) return Buffer.from(body);
  const chunks: Buffer[] = [];
  for await (const chunk of body) {
    chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
  }
  return Buffer.concat(chunks);
}

export async function r2GetPresignedPutUrl(key: string, contentType: string, expiresIn = 900): Promise<string> {
  assertR2UploadAllowed(key, contentType);
  const s3 = getR2Client();
  const command = new PutObjectCommand({
    Bucket: R2_BUCKET,
    Key: key,
    ContentType: contentType,
  });
  return getSignedUrl(s3, command, { expiresIn });
}

/* ── Multipart uploads (stack300 #67) ─────────────────────────────────────
   Large uploads used to be a single presigned PUT: a failure at 79 MB of
   an 80 MB file restarted from byte 0. Multipart splits the file into
   independently retriable parts — the browser asks this API to init an
   upload, presigns each part, and completes with the part ETags. A part
   that fails is re-sent alone; ListParts is the server truth a resumed
   upload reconciles against. */

export async function r2CreateMultipartUpload(key: string, contentType: string): Promise<string> {
  assertR2UploadAllowed(key, contentType);
  const s3 = getR2Client();
  const res = await s3.send(new CreateMultipartUploadCommand({
    Bucket: R2_BUCKET,
    Key: key,
    ContentType: contentType,
  }));
  if (!res.UploadId) throw new Error("R2 did not return a multipart upload id");
  return res.UploadId;
}

export async function r2GetPresignedPartUrl(
  key: string,
  uploadId: string,
  partNumber: number,
  expiresIn = 3600,
): Promise<string> {
  const s3 = getR2Client();
  const command = new UploadPartCommand({
    Bucket: R2_BUCKET,
    Key: key,
    UploadId: uploadId,
    PartNumber: partNumber,
  });
  return getSignedUrl(s3, command, { expiresIn });
}

export interface R2UploadedPart {
  partNumber: number;
  etag: string;
  size: number;
}

export async function r2ListParts(key: string, uploadId: string): Promise<R2UploadedPart[]> {
  const s3 = getR2Client();
  const parts: R2UploadedPart[] = [];
  let marker: string | undefined;
  for (;;) {
    const res = await s3.send(new ListPartsCommand({
      Bucket: R2_BUCKET,
      Key: key,
      UploadId: uploadId,
      PartNumberMarker: marker,
    }));
    for (const p of res.Parts ?? []) {
      if (typeof p.PartNumber === "number" && p.ETag) {
        parts.push({ partNumber: p.PartNumber, etag: p.ETag, size: p.Size ?? 0 });
      }
    }
    if (!res.IsTruncated || !res.NextPartNumberMarker) break;
    marker = res.NextPartNumberMarker;
  }
  return parts.sort((a, b) => a.partNumber - b.partNumber);
}

export async function r2CompleteMultipartUpload(
  key: string,
  uploadId: string,
  parts: Array<{ partNumber: number; etag: string }>,
): Promise<string> {
  const s3 = getR2Client();
  const sorted = [...parts].sort((a, b) => a.partNumber - b.partNumber);
  await s3.send(new CompleteMultipartUploadCommand({
    Bucket: R2_BUCKET,
    Key: key,
    UploadId: uploadId,
    MultipartUpload: {
      Parts: sorted.map((p) => ({ PartNumber: p.partNumber, ETag: p.etag })),
    },
  }));
  return r2PublicUrl(key);
}

export async function r2AbortMultipartUpload(key: string, uploadId: string): Promise<void> {
  const s3 = getR2Client();
  await s3.send(new AbortMultipartUploadCommand({
    Bucket: R2_BUCKET,
    Key: key,
    UploadId: uploadId,
  }));
}

export interface R2MultipartUpload {
  key: string;
  uploadId: string;
  initiated: Date | null;
}

/** Every multipart session still open in the bucket, oldest truth the
 *  bucket itself holds. The in-process tracker in routes/r2-upload.ts
 *  only knows sessions this process started; this listing is what a
 *  bucket-wide sweep (stack400 C-08's config half) reconciles against —
 *  sessions orphaned by a restart or another instance show up here and
 *  nowhere else. Follows ListParts' pagination shape: S3 continues a
 *  truncated listing only when BOTH markers are carried forward. */
export async function r2ListMultipartUploads(prefix?: string): Promise<R2MultipartUpload[]> {
  const s3 = getR2Client();
  const uploads: R2MultipartUpload[] = [];
  let keyMarker: string | undefined;
  let uploadIdMarker: string | undefined;
  for (;;) {
    const res = await s3.send(new ListMultipartUploadsCommand({
      Bucket: R2_BUCKET,
      Prefix: prefix,
      KeyMarker: keyMarker,
      UploadIdMarker: uploadIdMarker,
    }));
    for (const u of res.Uploads ?? []) {
      if (u.Key && u.UploadId) {
        uploads.push({ key: u.Key, uploadId: u.UploadId, initiated: u.Initiated ?? null });
      }
    }
    if (!res.IsTruncated || !res.NextKeyMarker || !res.NextUploadIdMarker) break;
    keyMarker = res.NextKeyMarker;
    uploadIdMarker = res.NextUploadIdMarker;
  }
  return uploads;
}

export async function r2GetSignedUrl(key: string, expiresIn = 3600): Promise<string> {
  const s3 = getR2Client();
  const command = new GetObjectCommand({ Bucket: R2_BUCKET, Key: key });
  return getSignedUrl(s3, command, { expiresIn });
}

/** True when the key exists in R2. Used to decide whether a legacy
 *  `supabase://` ref has been migrated before presigning (presigning itself
 *  never 404s, so this check prevents minting URLs for missing objects). */
export async function r2KeyExists(key: string): Promise<boolean> {
  const s3 = getR2Client();
  try {
    await s3.send(new HeadObjectCommand({ Bucket: R2_BUCKET, Key: key }));
    return true;
  } catch {
    return false;
  }
}

/** Exact byte size + content type of an R2 object, or null when the object
 *  is missing/unreachable. Podcast RSS enclosures need a truthful length —
 *  Apple hard-rejects length<=0 — so feed building reads it from here. */
export async function r2ObjectSize(
  key: string,
): Promise<{ size: number; contentType: string | null } | null> {
  const s3 = getR2Client();
  try {
    const res = await s3.send(new HeadObjectCommand({ Bucket: R2_BUCKET, Key: key }));
    if (typeof res.ContentLength !== "number" || res.ContentLength <= 0) return null;
    return { size: res.ContentLength, contentType: res.ContentType ?? null };
  } catch {
    return null;
  }
}

export async function r2List(prefix: string): Promise<string[]> {
  const s3 = getR2Client();
  const keys: string[] = [];
  let token: string | undefined;
  do {
    const res = await s3.send(new ListObjectsV2Command({
      Bucket: R2_BUCKET,
      Prefix: prefix,
      ContinuationToken: token,
    }));
    for (const obj of res.Contents ?? []) {
      if (obj.Key) keys.push(obj.Key);
    }
    token = res.NextContinuationToken;
  } while (token);
  return keys;
}

export function isR2Configured(): boolean {
  return !!(R2_ACCESS_KEY && R2_SECRET_KEY && R2_ACCOUNT_ID);
}
