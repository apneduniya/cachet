import { describe, expect, it } from "vitest";
import type { MailProvider, OutboundEmail } from "../mail/provider";
import { SendError } from "../mail/provider";
import { createFakeDeliveryRepository } from "./fakeRepository";
import type { DeliveryRow } from "./types";
import { runWorkerBatch } from "./worker";

function makeRow(overrides: Partial<DeliveryRow> & { id: string }): DeliveryRow {
  return {
    certificateId: `cert-${overrides.id}`,
    status: "QUEUED",
    attempts: 0,
    participantId: `p-${overrides.id}`,
    participantName: `Participant ${overrides.id}`,
    participantEmail: `${overrides.id}@example.edu`,
    eventName: "HackSprint 2026",
    organizationName: "Test Club",
    certificateDownloadUrl: `https://cachet.example/cert/${overrides.id}.pdf`,
    ...overrides,
  };
}

const renderEmail = async (row: DeliveryRow) => ({
  subject: `Your certificate for ${row.eventName}`,
  html: `<p>Hi ${row.participantName}</p>`,
});

const noSleep = async () => {};

/** Scriptable fake provider: behavior looked up by recipient email, defaulting to success. */
function createScriptedProvider(
  script: Record<string, () => Promise<{ providerMessageId?: string }>>,
  overrides: Partial<MailProvider> = {}
): MailProvider & { calls: OutboundEmail[] } {
  const calls: OutboundEmail[] = [];
  return {
    name: "scripted",
    dailyQuota: 1000,
    ratePerSec: 1000, // fast for tests unless a test overrides it
    ...overrides,
    calls,
    async send(email: OutboundEmail) {
      calls.push(email);
      const behavior = script[email.to.email];
      if (behavior) return behavior();
      return { providerMessageId: `msg-${email.to.email}` };
    },
  };
}

describe("runWorkerBatch — happy path", () => {
  it("sends every queued row and marks each SENT", async () => {
    const rows = [makeRow({ id: "a" }), makeRow({ id: "b" }), makeRow({ id: "c" })];
    const repo = createFakeDeliveryRepository(rows);
    const provider = createScriptedProvider({});

    const result = await runWorkerBatch({ workerId: "w1", provider, repo, renderEmail, sleep: noSleep });

    expect(result.sent).toBe(3);
    for (const row of rows) expect(repo.getStatus(row.id)).toBe("SENT");
  });

  it("stops cleanly with batch_empty when there is nothing queued", async () => {
    const repo = createFakeDeliveryRepository([]);
    const provider = createScriptedProvider({});
    const result = await runWorkerBatch({ workerId: "w1", provider, repo, renderEmail, sleep: noSleep });
    expect(result.stopReason).toBe("batch_empty");
    expect(result.sent).toBe(0);
  });
});

describe("runWorkerBatch — idempotency and resumability", () => {
  it("never re-sends a row that is already SENT, even if the worker runs again", async () => {
    const rows = [makeRow({ id: "a" }), makeRow({ id: "b" })];
    const repo = createFakeDeliveryRepository(rows);
    const provider = createScriptedProvider({});

    await runWorkerBatch({ workerId: "w1", provider, repo, renderEmail, sleep: noSleep });
    expect(provider.calls).toHaveLength(2);

    // Run again -- simulates a second workflow_dispatch invocation, or a naive retry.
    const second = await runWorkerBatch({ workerId: "w2", provider, repo, renderEmail, sleep: noSleep });
    expect(second.sent).toBe(0);
    expect(second.stopReason).toBe("batch_empty");
    expect(provider.calls).toHaveLength(2); // no new provider calls at all
  });

  it("resumes exactly where a killed run stopped, sending unsent rows without duplicating sent ones", async () => {
    const rows = Array.from({ length: 5 }, (_, i) => makeRow({ id: `p${i}` }));
    const repo = createFakeDeliveryRepository(rows);
    const provider = createScriptedProvider({});

    // Simulate "the worker died after row 3": claim only 3 by capping batch size, send them, then stop.
    await runWorkerBatch({ workerId: "w1", provider, repo, renderEmail, sleep: noSleep, maxBatchSize: 3 });
    expect(provider.calls).toHaveLength(3);

    // Restart: remaining 2 rows are still QUEUED (never touched), and get picked up now.
    const resumed = await runWorkerBatch({ workerId: "w2", provider, repo, renderEmail, sleep: noSleep });
    expect(resumed.sent).toBe(2);
    expect(provider.calls).toHaveLength(5);
    for (const row of rows) expect(repo.getStatus(row.id)).toBe("SENT");
  });

  it("sweeps a row stranded in SENDING (worker died between the provider call and the status write) into REVIEW, and never auto-retries it", async () => {
    const rows = [makeRow({ id: "a" })];
    const repo = createFakeDeliveryRepository(rows, { now: 0 });
    const provider = createScriptedProvider({});

    // Claim the row (flips it to SENDING with claimedAt=now) but never call markSent/markFailed --
    // this is exactly what a process kill between the provider call and the DB write looks like.
    await repo.claimBatch("dead-worker", 1);
    expect(repo.getStatus("a")).toBe("SENDING");

    repo.advanceClockMs(16 * 60 * 1000); // past the 15-minute default staleness window

    const result = await runWorkerBatch({ workerId: "w2", provider, repo, renderEmail, sleep: noSleep });
    expect(result.staleSwept).toBe(1);
    expect(repo.getStatus("a")).toBe("REVIEW");
    // Critically: REVIEW is terminal-for-automation. The row must not have been claimed and sent in this same run.
    expect(provider.calls).toHaveLength(0);
  });

  it("does not sweep a row that has been SENDING for less than the staleness window", async () => {
    const rows = [makeRow({ id: "a" })];
    const repo = createFakeDeliveryRepository(rows, { now: 0 });
    await repo.claimBatch("worker-still-running", 1);
    repo.advanceClockMs(5 * 60 * 1000); // well under 15 minutes

    const provider = createScriptedProvider({});
    const result = await runWorkerBatch({ workerId: "w2", provider, repo, renderEmail, sleep: noSleep });
    expect(result.staleSwept).toBe(0);
    expect(repo.getStatus("a")).toBe("SENDING");
  });
});

describe("runWorkerBatch — quota", () => {
  it("stops after the provider's daily quota and leaves the remainder QUEUED", async () => {
    const rows = Array.from({ length: 5 }, (_, i) => makeRow({ id: `p${i}` }));
    const repo = createFakeDeliveryRepository(rows);
    const provider = createScriptedProvider({}, { dailyQuota: 2 });

    const result = await runWorkerBatch({ workerId: "w1", provider, repo, renderEmail, sleep: noSleep });

    expect(result.sent).toBe(2);
    expect(result.stopReason).toBe("quota_exhausted");
    const queuedCount = rows.filter((r) => repo.getStatus(r.id) === "QUEUED").length;
    expect(queuedCount).toBe(3);
  });

  it("accounts for sends from a previous run against the same 24h quota window", async () => {
    const rows = Array.from({ length: 4 }, (_, i) => makeRow({ id: `p${i}` }));
    const repo = createFakeDeliveryRepository(rows, { now: 0 });
    const provider = createScriptedProvider({}, { dailyQuota: 3 });

    const first = await runWorkerBatch({ workerId: "w1", provider, repo, renderEmail, sleep: noSleep });
    expect(first.sent).toBe(3);

    repo.advanceClockMs(60 * 1000); // still well within 24h
    const second = await runWorkerBatch({ workerId: "w2", provider, repo, renderEmail, sleep: noSleep });
    expect(second.sent).toBe(0);
    expect(second.stopReason).toBe("quota_exhausted");
  });

  it("resets the quota window after 24h", async () => {
    const rows = Array.from({ length: 4 }, (_, i) => makeRow({ id: `p${i}` }));
    const repo = createFakeDeliveryRepository(rows, { now: 0 });
    const provider = createScriptedProvider({}, { dailyQuota: 3 });

    await runWorkerBatch({ workerId: "w1", provider, repo, renderEmail, sleep: noSleep });
    repo.advanceClockMs(25 * 60 * 60 * 1000); // past 24h

    const second = await runWorkerBatch({ workerId: "w2", provider, repo, renderEmail, sleep: noSleep });
    expect(second.sent).toBe(1); // the one remaining row
  });
});

describe("runWorkerBatch — error classification", () => {
  it("moves a non-retryable error straight to FAILED without consuming retries", async () => {
    const rows = [makeRow({ id: "a" })];
    const repo = createFakeDeliveryRepository(rows);
    const provider = createScriptedProvider({
      "a@example.edu": async () => {
        throw new SendError("bad address", false);
      },
    });

    const result = await runWorkerBatch({ workerId: "w1", provider, repo, renderEmail, sleep: noSleep });
    expect(result.failed).toBe(1);
    expect(repo.getStatus("a")).toBe("FAILED");
  });

  it("requeues a retryable error under the attempt cap", async () => {
    const rows = [makeRow({ id: "a" })];
    const repo = createFakeDeliveryRepository(rows);
    const provider = createScriptedProvider({
      "a@example.edu": async () => {
        throw new SendError("upstream hiccup", true);
      },
    });

    const result = await runWorkerBatch({ workerId: "w1", provider, repo, renderEmail, sleep: noSleep, maxAttempts: 5 });
    expect(result.retriedLater).toBe(1);
    expect(repo.getStatus("a")).toBe("QUEUED");
    expect(repo.getAttempts("a")).toBe(1);
  });

  it("fails a retryable error once max attempts is reached instead of retrying forever", async () => {
    const rows = [makeRow({ id: "a", attempts: 4 })];
    const repo = createFakeDeliveryRepository(rows);
    const provider = createScriptedProvider({
      "a@example.edu": async () => {
        throw new SendError("still failing", true);
      },
    });

    const result = await runWorkerBatch({ workerId: "w1", provider, repo, renderEmail, sleep: noSleep, maxAttempts: 5 });
    expect(result.failed).toBe(1);
    expect(repo.getStatus("a")).toBe("FAILED");
  });

  it("stops the run on a rate-limit signal, leaving later rows untouched for the next run", async () => {
    const rows = [makeRow({ id: "a" }), makeRow({ id: "b" }), makeRow({ id: "c" })];
    const repo = createFakeDeliveryRepository(rows);
    const provider = createScriptedProvider({
      "b@example.edu": async () => {
        throw new SendError("rate limited", true, 30);
      },
    });

    const result = await runWorkerBatch({ workerId: "w1", provider, repo, renderEmail, sleep: noSleep });
    expect(result.stopReason).toBe("rate_limited");
    expect(repo.getStatus("a")).toBe("SENT");
    expect(repo.getStatus("b")).toBe("QUEUED"); // requeued, not lost
    expect(repo.getStatus("c")).toBe("QUEUED"); // never even attempted this run
    expect(provider.calls).toHaveLength(2); // "c" was correctly not attempted
  });

  it("routes an unexpected (non-SendError) exception to REVIEW instead of guessing FAILED or QUEUED", async () => {
    const rows = [makeRow({ id: "a" })];
    const repo = createFakeDeliveryRepository(rows);
    const provider = createScriptedProvider({
      "a@example.edu": async () => {
        throw new Error("unexpected TypeError, not a SendError");
      },
    });

    const result = await runWorkerBatch({ workerId: "w1", provider, repo, renderEmail, sleep: noSleep });
    expect(result.review).toBe(1);
    expect(repo.getStatus("a")).toBe("REVIEW");
  });
});

describe("runWorkerBatch — identity integrity", () => {
  it("always sends to the email address on the claimed row itself, never by position in the batch", async () => {
    // Deliberately construct rows whose natural Map iteration order could tempt an
    // index-based bug to surface, then assert each provider call's recipient matches
    // the row it was rendered from.
    const rows = [makeRow({ id: "z-last" }), makeRow({ id: "a-first" }), makeRow({ id: "m-middle" })];
    const repo = createFakeDeliveryRepository(rows);
    const provider = createScriptedProvider({});

    await runWorkerBatch({
      workerId: "w1",
      provider,
      repo,
      renderEmail: async (row) => ({ subject: `subject-for-${row.participantId}`, html: `<p/>` }),
      sleep: noSleep,
    });

    const sentEmails = provider.calls.map((c) => c.to.email).sort();
    expect(sentEmails).toEqual(["a-first@example.edu", "m-middle@example.edu", "z-last@example.edu"]);
    for (const row of rows) expect(repo.getStatus(row.id)).toBe("SENT");
  });
});
