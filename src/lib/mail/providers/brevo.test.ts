import { afterEach, describe, expect, it, vi } from "vitest";
import { SendError } from "../provider";
import { createBrevoProvider } from "./brevo";

function jsonResponse(status: number, body: unknown, headers: Record<string, string> = {}) {
  return new Response(JSON.stringify(body), { status, headers });
}

describe("createBrevoProvider", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  const provider = createBrevoProvider({
    apiKey: "xkeysib-fake",
    fromEmail: "certs@club.example",
    fromName: "Test Club",
  });

  it("sends the verified Brevo request shape and returns the messageId on success", async () => {
    const fetchMock = vi.fn().mockResolvedValue(jsonResponse(201, { messageId: "<abc@relay>" }));
    vi.stubGlobal("fetch", fetchMock);

    const result = await provider.send({
      to: { email: "alice@example.edu", name: "Alice" },
      subject: "Your certificate",
      html: "<p>hi</p>",
    });

    expect(result.providerMessageId).toBe("<abc@relay>");
    const [url, init] = fetchMock.mock.calls[0];
    expect(url).toBe("https://api.brevo.com/v3/smtp/email");
    expect(init.headers["api-key"]).toBe("xkeysib-fake");
    const body = JSON.parse(init.body);
    expect(body.sender).toEqual({ name: "Test Club", email: "certs@club.example" });
    expect(body.to).toEqual([{ email: "alice@example.edu", name: "Alice" }]);
  });

  it("marks a 429 as retryable and surfaces Retry-After", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue(
        jsonResponse(429, { code: "too_many_requests", message: "rate limited" }, { "retry-after": "12" })
      )
    );

    await expect(
      provider.send({ to: { email: "a@b.com" }, subject: "x", html: "<p/>" })
    ).rejects.toMatchObject({ retryable: true, retryAfterSeconds: 12 } satisfies Partial<SendError>);
  });

  it("marks a 401 as non-retryable", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue(jsonResponse(401, { code: "unauthorized", message: "authentication not found" }))
    );

    await expect(
      provider.send({ to: { email: "a@b.com" }, subject: "x", html: "<p/>" })
    ).rejects.toMatchObject({ retryable: false } satisfies Partial<SendError>);
  });

  it("marks 500/502/503/504 as retryable per Brevo's documented retryable set", async () => {
    for (const status of [500, 502, 503, 504]) {
      vi.stubGlobal("fetch", vi.fn().mockResolvedValue(jsonResponse(status, { message: "boom" })));
      await expect(
        provider.send({ to: { email: "a@b.com" }, subject: "x", html: "<p/>" })
      ).rejects.toMatchObject({ retryable: true } satisfies Partial<SendError>);
    }
  });

  it("defaults to the verified 300/day free-tier quota", () => {
    expect(provider.dailyQuota).toBe(300);
  });
});
