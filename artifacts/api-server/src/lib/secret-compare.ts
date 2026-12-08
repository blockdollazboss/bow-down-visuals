import { timingSafeEqual } from "node:crypto";

/**
 * secret-compare.ts — constant-time equality for shared secrets
 * (provider webhook secrets, the staging-gate password, HMAC tokens).
 * Length-guarded: timingSafeEqual throws on unequal lengths, so the
 * length check comes first (length itself is not secret material).
 * Plain `===` on secrets leaks match progress through timing; every
 * secret comparison in the API goes through here.
 */
export function secretsEqual(a: string, b: string): boolean {
  const ba = Buffer.from(a);
  const bb = Buffer.from(b);
  return ba.length === bb.length && timingSafeEqual(ba, bb);
}
