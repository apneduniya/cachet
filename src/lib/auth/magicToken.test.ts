import { describe, expect, it } from "vitest";
import { generateMagicToken, hashToken } from "./magicToken";

describe("generateMagicToken", () => {
  it("produces a raw token whose hash matches what's stored", () => {
    const { raw, hash } = generateMagicToken();
    expect(hashToken(raw)).toBe(hash);
  });

  it("never generates the same token twice in practice", () => {
    const seen = new Set<string>();
    for (let i = 0; i < 1000; i++) seen.add(generateMagicToken().raw);
    expect(seen.size).toBe(1000);
  });

  it("hashing is one-way in the sense that the hash never contains the raw token", () => {
    const { raw, hash } = generateMagicToken();
    expect(hash).not.toContain(raw);
    expect(hash).toHaveLength(64); // sha256 hex digest
  });
});
