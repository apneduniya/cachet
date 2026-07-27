import { randomBytes, createHash } from "node:crypto";

const TOKEN_BYTES = 32; // 256 bits of entropy in the emailed link
export const LOGIN_TOKEN_TTL_MINUTES = 15;
export const CLAIM_TOKEN_TTL_MINUTES = 60 * 24 * 7; // a week -- claim links sit in inboxes far longer than login links
export const INVITE_TOKEN_TTL_MINUTES = 60 * 24 * 7; // same reasoning as claim -- an org invite sits in an inbox, not a 15-minute login link

export interface GeneratedToken {
  /** Goes in the emailed URL. Never stored anywhere. */
  raw: string;
  /** What actually gets stored — the raw value is unrecoverable from this. */
  hash: string;
}

export function generateMagicToken(): GeneratedToken {
  const raw = randomBytes(TOKEN_BYTES).toString("base64url");
  return { raw, hash: hashToken(raw) };
}

export function hashToken(raw: string): string {
  return createHash("sha256").update(raw).digest("hex");
}
