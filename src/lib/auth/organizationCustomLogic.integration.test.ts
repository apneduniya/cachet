import { sql } from "drizzle-orm";
import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { getDb, type Database } from "../../db";
import { invitation, member, organization, user } from "../../db/schema";
import { auth } from "./betterAuth";
import { mintSessionCookieForUserId } from "./mintSession";
import {
  acceptOrgInvite,
  AlreadyMemberError,
  createOrgInvite,
  declineOrgInvite,
  LastOrganizerError,
  MembershipNotFoundError,
  previewOrgInvite,
  removeMember,
  revokeOrgInvite,
  updateMemberRole,
} from "./organizationCustomLogic";
import { APIError } from "better-auth/api";

const hasDb = !!process.env.DATABASE_URL;
const describeIfDb = hasDb ? describe : describe.skip;

function cookieHeader(setCookie: string): Headers {
  return new Headers({ cookie: setCookie.split(";")[0] });
}

async function createUser(email: string) {
  const db = getDb();
  const [u] = await db.insert(user).values({ email }).returning();
  return u;
}

describeIfDb("Organization plugin custom business logic (live Postgres)", () => {
  let db: Database;

  beforeEach(async () => {
    db = getDb();
    process.env.APP_BASE_URL = "https://cachet.example";
    process.env.STORAGE_PROVIDER = "local";
    await db.execute(
      sql`TRUNCATE TABLE invitation, member, delivery, certificate, claim, stamp, participant, event, magic_token, rate_limit, verification, account, session, "user", organization RESTART IDENTITY CASCADE`
    );
  });

  afterAll(async () => {
    await db.execute(
      sql`TRUNCATE TABLE invitation, member, delivery, certificate, claim, stamp, participant, event, magic_token, rate_limit, verification, account, session, "user", organization RESTART IDENTITY CASCADE`
    );
  });

  describe("self-service org creation", () => {
    it("creator becomes organizer, invitedByUserId null", async () => {
      const u = await createUser(`creator-${Math.random()}@example.edu`);
      const cookie = await mintSessionCookieForUserId(u.id);
      const created = (await auth.api.createOrganization({
        body: { name: "Test Org", slug: "test-org", userId: u.id },
        headers: cookieHeader(cookie),
      })) as { id: string };
      const [row] = await db.select().from(member).where(sql`${member.organizationId} = ${created.id}`);
      expect(row.role).toBe("organizer");
      expect(row.invitedByUserId).toBeNull();
    });

    it("organizationLimit blocks the 6th org created by the same user within 24h", async () => {
      const u = await createUser(`creator2-${Math.random()}@example.edu`);
      const cookie = await mintSessionCookieForUserId(u.id);
      for (let i = 0; i < 5; i++) {
        await auth.api.createOrganization({ body: { name: `Org ${i}`, slug: `org-${i}-${Math.random()}`, userId: u.id }, headers: cookieHeader(cookie) });
      }
      await expect(
        auth.api.createOrganization({ body: { name: "Org 6", slug: `org-6-${Math.random()}`, userId: u.id }, headers: cookieHeader(cookie) })
      ).rejects.toThrow();
    });
  });

  describe("createOrgInvite / acceptOrgInvite (bearer-token flow)", () => {
    async function makeOrgWithOrganizer() {
      const organizer = await createUser(`organizer-${Math.random()}@example.edu`);
      const [org] = await db.insert(organization).values({ name: "Org", slug: `org-${Math.random()}` }).returning();
      await db.insert(member).values({ organizationId: org.id, userId: organizer.id, role: "organizer" });
      return { org, organizer };
    }

    it("creates a pending invite row", async () => {
      const { org, organizer } = await makeOrgWithOrganizer();
      const cookie = await mintSessionCookieForUserId(organizer.id);
      const email = `newperson-${Math.random()}@example.edu`;

      const { sent } = await createOrgInvite(org.id, org.name, email, "member", cookieHeader(cookie));
      expect(sent).toBe(true);

      const [invite] = await db.select().from(invitation).where(sql`${invitation.email} = ${email}`);
      expect(invite.status).toBe("pending");
    });

    it("previewOrgInvite: garbage token returns null without mutating anything", async () => {
      expect(await previewOrgInvite("irrelevant-garbage-token")).toBeNull();
    });

    it("AlreadyMemberError when inviting an existing member", async () => {
      const { org, organizer } = await makeOrgWithOrganizer();
      const cookie = await mintSessionCookieForUserId(organizer.id);
      await expect(createOrgInvite(org.id, org.name, organizer.email, "member", cookieHeader(cookie))).rejects.toThrow(AlreadyMemberError);
    });

    it("resend within cooldown is a silent no-op; past cooldown is a real update", async () => {
      const { org, organizer } = await makeOrgWithOrganizer();
      const cookie = await mintSessionCookieForUserId(organizer.id);
      const email = `resend-${Math.random()}@example.edu`;

      await createOrgInvite(org.id, org.name, email, "member", cookieHeader(cookie));
      const [first] = await db.select().from(invitation).where(sql`${invitation.email} = ${email}`);

      const withinCooldown = await createOrgInvite(org.id, org.name, email, "organizer", cookieHeader(cookie));
      expect(withinCooldown.sent).toBe(false);
      const [afterCooldownAttempt] = await db.select().from(invitation).where(sql`${invitation.email} = ${email}`);
      expect(afterCooldownAttempt.role).toBe("member"); // untouched
      expect(afterCooldownAttempt.tokenHash).toBe(first.tokenHash);

      // Force past cooldown
      await db.update(invitation).set({ createdAt: sql`now() - interval '2 minutes'` }).where(sql`${invitation.id} = ${first.id}`);
      const pastCooldown = await createOrgInvite(org.id, org.name, email, "organizer", cookieHeader(cookie));
      expect(pastCooldown.sent).toBe(true);

      // cancelPendingInvitationsOnReInvite cancels the old row (status ->
      // "canceled", not an update) and creates a genuinely new one -- select
      // the pending one specifically, not just "by email" (both rows match).
      const [oldCanceled] = await db.select().from(invitation).where(sql`${invitation.id} = ${first.id}`);
      expect(oldCanceled.status).toBe("canceled");
      const [afterRealResend] = await db.select().from(invitation).where(sql`${invitation.email} = ${email} AND ${invitation.status} = 'pending'`);
      expect(afterRealResend.role).toBe("organizer");
      expect(afterRealResend.tokenHash).not.toBe(first.tokenHash);
    });

    it("20/day rolling cap", async () => {
      const { org, organizer } = await makeOrgWithOrganizer();
      const cookie = await mintSessionCookieForUserId(organizer.id);
      for (let i = 0; i < 20; i++) {
        await createOrgInvite(org.id, org.name, `cap-${i}-${Math.random()}@example.edu`, "member", cookieHeader(cookie));
      }
      await expect(createOrgInvite(org.id, org.name, `cap-21-${Math.random()}@example.edu`, "member", cookieHeader(cookie))).rejects.toThrow(APIError);
    });

    it("accept: brand-new email creates user + membership and mints a working session", async () => {
      const { org, organizer } = await makeOrgWithOrganizer();
      const inviteeEmail = `invitee-${Math.random()}@example.edu`;

      // Insert the invite directly with a known raw token (equivalent to what createOrgInvite does internally).
      const { generateMagicToken } = await import("./magicToken");
      const { raw, hash } = generateMagicToken();
      await db.insert(invitation).values({
        organizationId: org.id,
        email: inviteeEmail,
        role: "member",
        tokenHash: hash,
        inviterId: organizer.id,
        expiresAt: new Date(Date.now() + 1000 * 60 * 60),
      });

      const result = await acceptOrgInvite(raw, null);
      expect(result.status).toBe("accepted");
      if (result.status !== "accepted") throw new Error("unreachable");
      expect(result.organizationSlug).toBe(org.slug);

      const [newUser] = await db.select().from(user).where(sql`lower(${user.email}) = ${inviteeEmail}`);
      expect(newUser).toBeDefined();
      const [newMember] = await db.select().from(member).where(sql`${member.userId} = ${newUser.id}`);
      expect(newMember.role).toBe("member");

      const session = await auth.api.getSession({ headers: cookieHeader(result.sessionCookie) });
      expect(session?.user.id).toBe(newUser.id);

      // Replay
      const replay = await acceptOrgInvite(raw, null);
      expect(replay.status).toBe("already_accepted");
    });

    it("accept: email mismatch when a different session is active", async () => {
      const { org, organizer } = await makeOrgWithOrganizer();
      const inviteeEmail = `mismatch-target-${Math.random()}@example.edu`;
      const { generateMagicToken } = await import("./magicToken");
      const { raw, hash } = generateMagicToken();
      await db.insert(invitation).values({
        organizationId: org.id,
        email: inviteeEmail,
        role: "member",
        tokenHash: hash,
        inviterId: organizer.id,
        expiresAt: new Date(Date.now() + 1000 * 60 * 60),
      });

      const result = await acceptOrgInvite(raw, "someone-else@example.edu");
      expect(result).toEqual({ status: "email_mismatch", invitedEmail: inviteeEmail });
    });

    it("accept: expired, revoked, and garbage tokens each report their own distinct status", async () => {
      const { org, organizer } = await makeOrgWithOrganizer();
      const { generateMagicToken } = await import("./magicToken");

      const expiredToken = generateMagicToken();
      await db.insert(invitation).values({
        organizationId: org.id,
        email: `expired-${Math.random()}@example.edu`,
        role: "member",
        tokenHash: expiredToken.hash,
        inviterId: organizer.id,
        expiresAt: new Date(Date.now() - 1000),
      });
      expect((await acceptOrgInvite(expiredToken.raw, null)).status).toBe("expired");

      const revokedToken = generateMagicToken();
      await db.insert(invitation).values({
        organizationId: org.id,
        email: `revoked-${Math.random()}@example.edu`,
        role: "member",
        tokenHash: revokedToken.hash,
        inviterId: organizer.id,
        expiresAt: new Date(Date.now() + 100000),
        status: "revoked",
      });
      expect((await acceptOrgInvite(revokedToken.raw, null)).status).toBe("revoked");

      expect((await acceptOrgInvite("totally-made-up-garbage-token", null)).status).toBe("not_found");
    });

    it("previewOrgInvite reports status: 'canceled' for a row superseded by a resend", async () => {
      const { org, organizer } = await makeOrgWithOrganizer();
      const { generateMagicToken } = await import("./magicToken");
      const { raw, hash } = generateMagicToken();
      // cancelPendingInvitationsOnReInvite (Better Auth's own mechanic,
      // exercised end-to-end by the resend test above) is what actually
      // produces a "canceled" row in real usage -- this test only needs to
      // verify previewOrgInvite's *classification* of that status once it
      // exists, so inserting the row directly (same pattern as the
      // expired/revoked test above) is the right level for this test.
      await db.insert(invitation).values({
        organizationId: org.id,
        email: `canceled-${Math.random()}@example.edu`,
        role: "member",
        tokenHash: hash,
        inviterId: organizer.id,
        expiresAt: new Date(Date.now() + 100000),
        status: "canceled",
      });

      const preview = await previewOrgInvite(raw);
      expect(preview?.status).toBe("canceled");
    });

    it("concurrent double-accept of the same token produces exactly one membership row", async () => {
      const { org, organizer } = await makeOrgWithOrganizer();
      const { generateMagicToken } = await import("./magicToken");
      const { raw, hash } = generateMagicToken();
      const email = `race-${Math.random()}@example.edu`;
      await db.insert(invitation).values({
        organizationId: org.id,
        email,
        role: "member",
        tokenHash: hash,
        inviterId: organizer.id,
        expiresAt: new Date(Date.now() + 100000),
      });

      const [r1, r2] = await Promise.allSettled([acceptOrgInvite(raw, null), acceptOrgInvite(raw, null)]);
      expect(r1.status).toBe("fulfilled");
      expect(r2.status).toBe("fulfilled");

      const [newUser] = await db.select().from(user).where(sql`lower(${user.email}) = ${email}`);
      const rows = await db.select().from(member).where(sql`${member.userId} = ${newUser.id}`);
      expect(rows.length).toBe(1);

      // Exactly one call actually won the race (granted the membership +
      // got a session cookie); the other must observe already_accepted, not
      // silently succeed a second time -- today's version doesn't check the
      // resolved *values*, only that both settled without throwing.
      const statuses = [r1, r2].map((r) => (r.status === "fulfilled" ? r.value.status : "rejected")).sort();
      expect(statuses).toEqual(["accepted", "already_accepted"]);
    });

    it("REGRESSION: concurrent accept vs. decline of the same invite never leaves a member row alongside a declined status", async () => {
      const { org, organizer } = await makeOrgWithOrganizer();
      const { generateMagicToken } = await import("./magicToken");
      const { raw, hash } = generateMagicToken();
      const email = `race-decline-${Math.random()}@example.edu`;
      await db.insert(invitation).values({
        organizationId: org.id,
        email,
        role: "member",
        tokenHash: hash,
        inviterId: organizer.id,
        expiresAt: new Date(Date.now() + 100000),
      });

      const [acceptResult, declineResult] = await Promise.allSettled([acceptOrgInvite(raw, null), declineOrgInvite(raw, null)]);
      expect(acceptResult.status).toBe("fulfilled");
      expect(declineResult.status).toBe("fulfilled");
      if (acceptResult.status !== "fulfilled" || declineResult.status !== "fulfilled") throw new Error("unreachable");

      const [invite] = await db.select().from(invitation).where(sql`${invitation.tokenHash} = ${hash}`);
      const memberRows = await db
        .select()
        .from(member)
        .innerJoin(user, sql`${user.id} = ${member.userId}`)
        .where(sql`lower(${user.email}) = ${email}`);

      if (invite.status === "accepted") {
        // Accept won the race.
        expect(acceptResult.value.status).toBe("accepted");
        expect(declineResult.value.status).toBe("already_accepted");
        expect(memberRows.length).toBe(1);
      } else {
        // Decline won the race -- the never-reachable condition this test
        // exists to catch is invite.status === "declined" with a member row
        // present anyway.
        expect(invite.status).toBe("declined");
        expect(declineResult.value.status).toBe("declined");
        expect(acceptResult.value.status).toBe("declined");
        expect(memberRows.length).toBe(0);
      }
    });

    it("decline: happy path flips status to declined", async () => {
      const { org, organizer } = await makeOrgWithOrganizer();
      const { generateMagicToken } = await import("./magicToken");
      const { raw, hash } = generateMagicToken();
      const email = `decline-${Math.random()}@example.edu`;
      await db.insert(invitation).values({
        organizationId: org.id,
        email,
        role: "member",
        tokenHash: hash,
        inviterId: organizer.id,
        expiresAt: new Date(Date.now() + 100000),
      });

      const result = await declineOrgInvite(raw, null);
      expect(result.status).toBe("declined");
      const [row] = await db.select().from(invitation).where(sql`${invitation.tokenHash} = ${hash}`);
      expect(row.status).toBe("declined");
    });

    it("decline: declining an already-declined invite is idempotent, not an error", async () => {
      const { org, organizer } = await makeOrgWithOrganizer();
      const { generateMagicToken } = await import("./magicToken");
      const { raw, hash } = generateMagicToken();
      await db.insert(invitation).values({
        organizationId: org.id,
        email: `decline-twice-${Math.random()}@example.edu`,
        role: "member",
        tokenHash: hash,
        inviterId: organizer.id,
        expiresAt: new Date(Date.now() + 100000),
      });

      expect((await declineOrgInvite(raw, null)).status).toBe("declined");
      expect((await declineOrgInvite(raw, null)).status).toBe("declined"); // second decline, same outcome, not an error
    });

    it("decline: an already-accepted/revoked/expired invite reports its own status, not a false 'declined'", async () => {
      const { org, organizer } = await makeOrgWithOrganizer();
      const { generateMagicToken } = await import("./magicToken");

      const acceptedToken = generateMagicToken();
      await db.insert(invitation).values({
        organizationId: org.id,
        email: `already-accepted-${Math.random()}@example.edu`,
        role: "member",
        tokenHash: acceptedToken.hash,
        inviterId: organizer.id,
        expiresAt: new Date(Date.now() + 100000),
        status: "accepted",
      });
      expect((await declineOrgInvite(acceptedToken.raw, null)).status).toBe("already_accepted");

      const revokedToken = generateMagicToken();
      await db.insert(invitation).values({
        organizationId: org.id,
        email: `already-revoked-${Math.random()}@example.edu`,
        role: "member",
        tokenHash: revokedToken.hash,
        inviterId: organizer.id,
        expiresAt: new Date(Date.now() + 100000),
        status: "revoked",
      });
      expect((await declineOrgInvite(revokedToken.raw, null)).status).toBe("revoked");

      const expiredToken = generateMagicToken();
      await db.insert(invitation).values({
        organizationId: org.id,
        email: `already-expired-${Math.random()}@example.edu`,
        role: "member",
        tokenHash: expiredToken.hash,
        inviterId: organizer.id,
        expiresAt: new Date(Date.now() - 1000),
      });
      expect((await declineOrgInvite(expiredToken.raw, null)).status).toBe("expired");

      expect((await declineOrgInvite("totally-made-up-garbage-token", null)).status).toBe("not_found");
    });

    it("decline: email mismatch when a different session is active", async () => {
      const { org, organizer } = await makeOrgWithOrganizer();
      const { generateMagicToken } = await import("./magicToken");
      const { raw, hash } = generateMagicToken();
      const inviteeEmail = `decline-mismatch-${Math.random()}@example.edu`;
      await db.insert(invitation).values({
        organizationId: org.id,
        email: inviteeEmail,
        role: "member",
        tokenHash: hash,
        inviterId: organizer.id,
        expiresAt: new Date(Date.now() + 100000),
      });

      const result = await declineOrgInvite(raw, "someone-else@example.edu");
      expect(result).toEqual({ status: "email_mismatch", invitedEmail: inviteeEmail });
    });

    it("revoke: happy path, idempotent-404 on a second revoke or a nonexistent id", async () => {
      const { org, organizer } = await makeOrgWithOrganizer();
      const cookie = await mintSessionCookieForUserId(organizer.id);
      await createOrgInvite(org.id, org.name, `revoke-me-${Math.random()}@example.edu`, "member", cookieHeader(cookie));
      const [invite] = await db.select().from(invitation).where(sql`${invitation.organizationId} = ${org.id}`);

      expect(await revokeOrgInvite(org.id, invite.id)).toBe(true);
      expect(await revokeOrgInvite(org.id, invite.id)).toBe(false);
      expect(await revokeOrgInvite(org.id, "01DOESNOTEXIST00000000000")).toBe(false);
    });
  });

  describe("member management: promote/demote/remove, last-organizer guard", () => {
    async function makeOrgWithTwoOrganizers() {
      const a = await createUser(`org-a-${Math.random()}@example.edu`);
      const b = await createUser(`org-b-${Math.random()}@example.edu`);
      const [org] = await db.insert(organization).values({ name: "Org", slug: `org-${Math.random()}` }).returning();
      await db.insert(member).values([
        { organizationId: org.id, userId: a.id, role: "organizer" },
        { organizationId: org.id, userId: b.id, role: "organizer" },
      ]);
      return { org, a, b };
    }

    it("promotes a member to organizer", async () => {
      const organizer = await createUser(`o-${Math.random()}@example.edu`);
      const plainMember = await createUser(`m-${Math.random()}@example.edu`);
      const [org] = await db.insert(organization).values({ name: "Org", slug: `org-${Math.random()}` }).returning();
      await db.insert(member).values([
        { organizationId: org.id, userId: organizer.id, role: "organizer" },
        { organizationId: org.id, userId: plainMember.id, role: "member" },
      ]);

      await updateMemberRole(org.id, plainMember.id, "organizer");
      const [row] = await db.select().from(member).where(sql`${member.userId} = ${plainMember.id}`);
      expect(row.role).toBe("organizer");
    });

    it("demoting/removing the sole organizer is blocked", async () => {
      const organizer = await createUser(`sole-${Math.random()}@example.edu`);
      const [org] = await db.insert(organization).values({ name: "Org", slug: `org-${Math.random()}` }).returning();
      await db.insert(member).values({ organizationId: org.id, userId: organizer.id, role: "organizer" });

      await expect(updateMemberRole(org.id, organizer.id, "member")).rejects.toThrow(LastOrganizerError);
      await expect(removeMember(org.id, organizer.id)).rejects.toThrow(LastOrganizerError);
    });

    it("demoting one of two organizers succeeds", async () => {
      const { org, a, b } = await makeOrgWithTwoOrganizers();
      await updateMemberRole(org.id, a.id, "member");
      const [rowA] = await db.select().from(member).where(sql`${member.userId} = ${a.id}`);
      expect(rowA.role).toBe("member");
      const [rowB] = await db.select().from(member).where(sql`${member.userId} = ${b.id}`);
      expect(rowB.role).toBe("organizer");
    });

    it("MembershipNotFoundError for a userId that isn't a member of this org", async () => {
      const { org } = await makeOrgWithTwoOrganizers();
      const stranger = await createUser(`stranger-${Math.random()}@example.edu`);
      await expect(updateMemberRole(org.id, stranger.id, "member")).rejects.toThrow(MembershipNotFoundError);
      await expect(removeMember(org.id, stranger.id)).rejects.toThrow(MembershipNotFoundError);
    });

    it("REGRESSION: two concurrent demotes of an org's exactly-two organizers never leaves zero organizers", async () => {
      const { org, a, b } = await makeOrgWithTwoOrganizers();

      const results = await Promise.allSettled([updateMemberRole(org.id, a.id, "member"), updateMemberRole(org.id, b.id, "member")]);
      const fulfilled = results.filter((r) => r.status === "fulfilled").length;
      const rejected = results.filter((r) => r.status === "rejected").length;
      expect(fulfilled).toBe(1);
      expect(rejected).toBe(1);

      const [{ count }] = await db
        .select({ count: sql<number>`count(*)::int` })
        .from(member)
        .where(sql`${member.organizationId} = ${org.id} AND ${member.role} = 'organizer'`);
      expect(count).toBeGreaterThanOrEqual(1);
    });

    it("removing a member doesn't touch events they created", async () => {
      const { org, a, b } = await makeOrgWithTwoOrganizers();
      const { event } = await import("../../db/schema");
      const [evt] = await db.insert(event).values({ organizationId: org.id, createdByUserId: a.id, name: "Evt", slug: "evt" }).returning();

      await removeMember(org.id, a.id);

      const [stillThere] = await db.select().from(event).where(sql`${event.id} = ${evt.id}`);
      expect(stillThere.createdByUserId).toBe(a.id);
      void b;
    });
  });
});
