import { describe, expect, it } from "vitest";
import { getMailProviderFromEnv } from "./index";

describe("getMailProviderFromEnv", () => {
  it("selects the dev provider outside production when MAIL_PROVIDER is unset", () => {
    const provider = getMailProviderFromEnv({ NODE_ENV: "development" } as NodeJS.ProcessEnv);
    expect(provider.name).toBe("dev");
  });

  it("throws in production when MAIL_PROVIDER is unset, rather than silently defaulting to dev", () => {
    expect(() => getMailProviderFromEnv({ NODE_ENV: "production" } as NodeJS.ProcessEnv)).toThrow(/MAIL_PROVIDER/);
  });

  it("builds a Brevo provider from env vars with the verified free-tier default quota", () => {
    const provider = getMailProviderFromEnv({
      MAIL_PROVIDER: "brevo",
      BREVO_API_KEY: "xkeysib-fake",
      MAIL_FROM_EMAIL: "certs@club.example",
      MAIL_FROM_NAME: "Test Club",
    } as unknown as NodeJS.ProcessEnv);
    expect(provider.name).toBe("brevo");
    expect(provider.dailyQuota).toBe(300);
  });

  it("throws a clear error when a required Brevo env var is missing", () => {
    expect(() =>
      getMailProviderFromEnv({ MAIL_PROVIDER: "brevo" } as unknown as NodeJS.ProcessEnv)
    ).toThrow(/BREVO_API_KEY/);
  });

  it("builds an SES provider defaulting to sandbox quota/rate for safety", () => {
    const provider = getMailProviderFromEnv({
      MAIL_PROVIDER: "ses",
      AWS_REGION: "us-east-1",
      MAIL_FROM_EMAIL: "certs@club.example",
      MAIL_FROM_NAME: "Test Club",
    } as unknown as NodeJS.ProcessEnv);
    expect(provider.name).toBe("ses");
    expect(provider.dailyQuota).toBe(200); // sandbox default, not production's 50,000
    expect(provider.ratePerSec).toBe(1);
  });

  it("switches SES to production quota only when SES_SANDBOX is explicitly 'false'", () => {
    const provider = getMailProviderFromEnv({
      MAIL_PROVIDER: "ses",
      AWS_REGION: "us-east-1",
      MAIL_FROM_EMAIL: "certs@club.example",
      MAIL_FROM_NAME: "Test Club",
      SES_SANDBOX: "false",
    } as unknown as NodeJS.ProcessEnv);
    expect(provider.dailyQuota).toBe(50_000);
  });

  it("rejects an unknown provider name", () => {
    expect(() => getMailProviderFromEnv({ MAIL_PROVIDER: "sendgrid" } as unknown as NodeJS.ProcessEnv)).toThrow(
      /brevo.*ses.*dev/i
    );
  });
});
