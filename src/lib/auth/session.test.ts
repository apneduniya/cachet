import { beforeEach, describe, expect, it } from "vitest";
import { createSessionToken, verifySessionToken } from "./session";

beforeEach(() => {
  process.env.SESSION_SECRET = "test-secret-at-least-32-bytes-long-for-hs256";
});

describe("session token", () => {
  it("round-trips a valid payload", async () => {
    const token = await createSessionToken({ userId: "u1", email: "alice@example.edu", role: "organizer" });
    const verified = await verifySessionToken(token);
    expect(verified).toEqual({ userId: "u1", email: "alice@example.edu", role: "organizer" });
  });

  it("rejects a tampered token", async () => {
    const token = await createSessionToken({ userId: "u1", email: "alice@example.edu", role: "participant" });
    const tampered = token.slice(0, -4) + "abcd";
    expect(await verifySessionToken(tampered)).toBeNull();
  });

  it("rejects garbage input instead of throwing", async () => {
    expect(await verifySessionToken("not-a-jwt")).toBeNull();
  });

  it("rejects a token signed with a different secret", async () => {
    const token = await createSessionToken({ userId: "u1", email: "a@b.com", role: "organizer" });
    process.env.SESSION_SECRET = "a-completely-different-secret-value-here";
    expect(await verifySessionToken(token)).toBeNull();
  });
});
