import { sql } from "drizzle-orm";
import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { getDb, type Database } from "../../db";
import { event, membership, organization, organizationInvite, user } from "../../db/schema";
import { acceptOrgInvite, AlreadyMemberError, createOrgInvite, previewOrgInvite } from "./inviteService";
import { LastOrganizerError, MembershipNotFoundError, removeMember, updateMemberRole } from "./membershipService";

const hasDb = !!process.env.DATABASE_URL;
const describeIfDb = hasDb ? describe : describe.skip;

describeIfDb("org invite + membership lifecycle (live Postgres)", () => {
  let db: Database;
  let orgId: string;
  let organizerUserId: string;

  beforeEach(async () => {
    db = getDb();
    process.env.STORAGE_PROVIDER = "local";
    process.env.APP_BASE_URL = "https://cachet.example";

    await db.execute(sql`TRUNCATE TABLE organization_invite, membership, delivery, certificate, claim, stamp, participant, event, magic_token, "user", organization RESTART IDENTITY CASCADE`);

    const [org] = await db.insert(organization).values({ name: "Test Org", slug: `test-org-${Math.random()}` }).returning();
    const [organizerUser] = await db.insert(user).values({ email: `organizer-${Math.random()}@example.edu` }).returning();
    orgId = org.id;
    organizerUserId = organizerUser.id;
    await db.insert(membership).values({ organizationId: orgId, userId: organizerUserId, role: "organizer" });
  });

  afterAll(async () => {
    await db.execute(sql`TRUNCATE TABLE organization_invite, membership, delivery, certificate, claim, stamp, participant, event, magic_token, "user", organization RESTART IDENTITY CASCADE`);
  });

  describe("createOrgInvite", () => {
    it("creates a pending invite row and sends an email", async () => {
      await createOrgInvite(db, orgId, "newperson@example.edu", "member", organizerUserId);
      const rows = await db.select().from(organizationInvite).where(sql`${organizationInvite.organizationId} = ${orgId}`);
      expect(rows).toHaveLength(1);
      expect(rows[0].email).toBe("newperson@example.edu");
      expect(rows[0].role).toBe("member");
      expect(rows[0].acceptedAt).toBeNull();
    });

    it("re-inviting the same email updates the existing pending row instead of duplicating", async () => {
      await createOrgInvite(db, orgId, "newperson@example.edu", "member", organizerUserId);
      const [first] = await db.select().from(organizationInvite).where(sql`${organizationInvite.organizationId} = ${orgId}`);

      // Past the resend cooldown (see RESEND_COOLDOWN_MINUTES) -- this test is
      // about the update-in-place behavior, not the cooldown, which has its
      // own test below.
      await db
        .update(organizationInvite)
        .set({ createdAt: sql`now() - interval '2 days'` })
        .where(sql`${organizationInvite.id} = ${first.id}`);

      await createOrgInvite(db, orgId, "newperson@example.edu", "organizer", organizerUserId); // re-invite with a different role

      const rows = await db.select().from(organizationInvite).where(sql`${organizationInvite.organizationId} = ${orgId}`);
      expect(rows).toHaveLength(1); // still just one row
      expect(rows[0].id).toBe(first.id); // same row, updated in place
      expect(rows[0].role).toBe("organizer"); // reflects the re-invite's role
      expect(rows[0].tokenHash).not.toBe(first.tokenHash); // old link is dead
    });

    it("silently no-ops a resend within the cooldown window instead of updating or erroring", async () => {
      await createOrgInvite(db, orgId, "newperson@example.edu", "member", organizerUserId);
      const [first] = await db.select().from(organizationInvite).where(sql`${organizationInvite.organizationId} = ${orgId}`);

      await createOrgInvite(db, orgId, "newperson@example.edu", "organizer", organizerUserId); // resend, moments later

      const [row] = await db.select().from(organizationInvite).where(sql`${organizationInvite.organizationId} = ${orgId}`);
      expect(row.role).toBe("member"); // untouched -- the second call was a no-op, not an update
      expect(row.tokenHash).toBe(first.tokenHash);
      expect(row.createdAt.getTime()).toBe(first.createdAt.getTime());
    });

    it("re-inviting past the cooldown bumps createdAt -- the per-org daily invite cap counts by createdAt, and every allowed call sends an email", async () => {
      await createOrgInvite(db, orgId, "newperson@example.edu", "member", organizerUserId);
      const [first] = await db.select().from(organizationInvite).where(sql`${organizationInvite.organizationId} = ${orgId}`);

      await db
        .update(organizationInvite)
        .set({ createdAt: sql`now() - interval '2 days'` })
        .where(sql`${organizationInvite.id} = ${first.id}`);

      await createOrgInvite(db, orgId, "newperson@example.edu", "member", organizerUserId); // re-invite, no role change

      const [row] = await db.select().from(organizationInvite).where(sql`${organizationInvite.organizationId} = ${orgId}`);
      expect(row.createdAt.getTime()).toBeGreaterThan(Date.now() - 60_000); // refreshed to "now", not left 2 days stale
    });

    it("refuses to invite someone who's already a member", async () => {
      const [existingMember] = await db.insert(user).values({ email: "already-here@example.edu" }).returning();
      await db.insert(membership).values({ organizationId: orgId, userId: existingMember.id, role: "member" });

      await expect(createOrgInvite(db, orgId, "already-here@example.edu", "organizer", organizerUserId)).rejects.toThrow(
        AlreadyMemberError
      );
    });

    it("two concurrent first-time invites to the same email produce exactly one pending row", async () => {
      // Exercises the partial unique index (organization_invite_pending_unique)
      // -- a plain check-then-insert only protects a later RE-invite (both
      // racers see the same existing row); the very first insert has nothing
      // to check against, so both racers would otherwise both insert.
      const results = await Promise.allSettled([
        createOrgInvite(db, orgId, "racer@example.edu", "member", organizerUserId),
        createOrgInvite(db, orgId, "racer@example.edu", "member", organizerUserId),
      ]);

      const rows = await db
        .select()
        .from(organizationInvite)
        .where(sql`${organizationInvite.organizationId} = ${orgId} AND lower(${organizationInvite.email}) = 'racer@example.edu'`);
      expect(rows).toHaveLength(1); // the property that actually matters: never two rows for one race
      // Both calls resolve cleanly either way -- the race can resolve via an
      // insert/insert constraint collision (loser retries as an update, see
      // createOrgInvite's catch) OR via one caller's own existence check
      // seeing the other's already-committed row and updating instead of
      // inserting. Both are valid; asserting a specific one is over-fitting
      // to timing, not to the actual invariant (exactly one row, never zero).
      expect(results.every((r) => r.status === "fulfilled")).toBe(true);
    });
  });

  describe("acceptOrgInvite", () => {
    async function inviteAndGetToken(email: string, role: "member" | "organizer" = "member"): Promise<string> {
      await createOrgInvite(db, orgId, email, role, organizerUserId);
      // The raw token is never persisted -- only its hash -- so tests recover
      // it the same way previewOrgInvite's caller (the confirmation page)
      // would, from the actual outbound email the dev mail provider wrote.
      const fs = await import("node:fs/promises");
      const path = await import("node:path");
      const outDir = path.join(process.cwd(), ".local", "emails");
      const files = await fs.readdir(outDir);
      const htmlFiles = files.filter((f) => f.endsWith(".html")).sort();
      const latest = htmlFiles[htmlFiles.length - 1];
      const html = await fs.readFile(path.join(outDir, latest), "utf8");
      const match = html.match(/\/orgs\/invites\/([A-Za-z0-9_-]+)/);
      if (!match) throw new Error("Could not find invite token in outbound email");
      return match[1];
    }

    it("accepts for a brand-new email with no session -- creates the user and the membership", async () => {
      const token = await inviteAndGetToken("fresh@example.edu", "organizer");
      const result = await acceptOrgInvite(db, token, null);

      expect(result.status).toBe("accepted");
      if (result.status !== "accepted") throw new Error("unreachable");
      expect(result.organizationSlug).toBeTruthy();

      const [newUser] = await db.select().from(user).where(sql`lower(${user.email}) = 'fresh@example.edu'`);
      expect(newUser).toBeDefined();
      const [mem] = await db
        .select()
        .from(membership)
        .where(sql`${membership.organizationId} = ${orgId} AND ${membership.userId} = ${newUser.id}`);
      expect(mem.role).toBe("organizer");

      const [invite] = await db.select().from(organizationInvite).where(sql`${organizationInvite.email} = 'fresh@example.edu'`);
      expect(invite.acceptedAt).not.toBeNull();
    });

    it("reuses an existing user row for an email that already has an account", async () => {
      const [existingUser] = await db.insert(user).values({ email: "existing-account@example.edu" }).returning();
      const token = await inviteAndGetToken("existing-account@example.edu");

      const result = await acceptOrgInvite(db, token, null);
      expect(result.status).toBe("accepted");

      const allUsersWithEmail = await db.select().from(user).where(sql`lower(${user.email}) = 'existing-account@example.edu'`);
      expect(allUsersWithEmail).toHaveLength(1); // not duplicated
      expect(allUsersWithEmail[0].id).toBe(existingUser.id);
    });

    it("refuses to silently switch identity when a different email is already signed in", async () => {
      const token = await inviteAndGetToken("target@example.edu");
      const [differentUser] = await db.insert(user).values({ email: "someone-else@example.edu" }).returning();

      const result = await acceptOrgInvite(db, token, { userId: differentUser.id, email: differentUser.email });

      expect(result.status).toBe("email_mismatch");
      if (result.status !== "email_mismatch") throw new Error("unreachable");
      expect(result.invitedEmail).toBe("target@example.edu");

      // No membership was granted to the wrong person.
      const memberships = await db.select().from(membership).where(sql`${membership.userId} = ${differentUser.id}`);
      expect(memberships).toHaveLength(0);
    });

    it("proceeds normally when the current session already matches the invited email", async () => {
      const [invitedUser] = await db.insert(user).values({ email: "matching@example.edu" }).returning();
      const token = await inviteAndGetToken("matching@example.edu");

      const result = await acceptOrgInvite(db, token, { userId: invitedUser.id, email: invitedUser.email });
      expect(result.status).toBe("accepted");

      const memberships = await db.select().from(membership).where(sql`${membership.userId} = ${invitedUser.id}`);
      expect(memberships).toHaveLength(1);
    });

    it("rejects an already-accepted token on a second attempt, without a distinguishing message", async () => {
      const token = await inviteAndGetToken("onceonly@example.edu");
      const first = await acceptOrgInvite(db, token, null);
      expect(first.status).toBe("accepted");

      const second = await acceptOrgInvite(db, token, null);
      expect(second.status).toBe("invalid_or_expired");
    });

    it("rejects a garbage token instead of crashing", async () => {
      const result = await acceptOrgInvite(db, "not-a-real-token", null);
      expect(result.status).toBe("invalid_or_expired");
    });

    it("concurrent double-accept of the same token produces exactly one membership row", async () => {
      const token = await inviteAndGetToken("doubleclick@example.edu");
      await Promise.all([acceptOrgInvite(db, token, null), acceptOrgInvite(db, token, null)]);

      const [invitedUser] = await db.select().from(user).where(sql`lower(${user.email}) = 'doubleclick@example.edu'`);
      const memberships = await db.select().from(membership).where(sql`${membership.userId} = ${invitedUser.id}`);
      expect(memberships).toHaveLength(1);
    });

    it("previewOrgInvite reflects validity without marking the invite accepted", async () => {
      const token = await inviteAndGetToken("preview@example.edu", "organizer");
      const preview = await previewOrgInvite(db, token);
      expect(preview).toEqual({ organizationName: "Test Org", role: "organizer", invitedEmail: "preview@example.edu", valid: true });

      // Still valid/unaccepted after just previewing it.
      const [invite] = await db.select().from(organizationInvite).where(sql`${organizationInvite.email} = 'preview@example.edu'`);
      expect(invite.acceptedAt).toBeNull();
    });
  });

  describe("membership management (promote/demote/remove)", () => {
    it("promotes a member to organizer", async () => {
      const [memberUser] = await db.insert(user).values({ email: "plain-member@example.edu" }).returning();
      await db.insert(membership).values({ organizationId: orgId, userId: memberUser.id, role: "member" });

      await updateMemberRole(db, orgId, memberUser.id, "organizer");

      const [row] = await db.select().from(membership).where(sql`${membership.userId} = ${memberUser.id}`);
      expect(row.role).toBe("organizer");
    });

    it("refuses to demote the only organizer", async () => {
      await expect(updateMemberRole(db, orgId, organizerUserId, "member")).rejects.toThrow(LastOrganizerError);
    });

    it("allows demoting an organizer when another organizer still remains", async () => {
      const [secondOrganizer] = await db.insert(user).values({ email: "second-organizer@example.edu" }).returning();
      await db.insert(membership).values({ organizationId: orgId, userId: secondOrganizer.id, role: "organizer" });

      await updateMemberRole(db, orgId, organizerUserId, "member");

      const [row] = await db.select().from(membership).where(sql`${membership.userId} = ${organizerUserId}`);
      expect(row.role).toBe("member");
    });

    it("refuses to remove the only organizer", async () => {
      await expect(removeMember(db, orgId, organizerUserId)).rejects.toThrow(LastOrganizerError);
    });

    it("removing a member deletes only the membership row, not their created events", async () => {
      const [memberUser] = await db.insert(user).values({ email: "removable@example.edu" }).returning();
      await db.insert(membership).values({ organizationId: orgId, userId: memberUser.id, role: "member" });
      const [createdEvent] = await db
        .insert(event)
        .values({ organizationId: orgId, createdByUserId: memberUser.id, name: "Their Event", slug: "their-event" })
        .returning();

      await removeMember(db, orgId, memberUser.id);

      const memberships = await db.select().from(membership).where(sql`${membership.userId} = ${memberUser.id}`);
      expect(memberships).toHaveLength(0);

      const [stillThere] = await db.select().from(event).where(sql`${event.id} = ${createdEvent.id}`);
      expect(stillThere).toBeDefined();
      expect(stillThere.createdByUserId).toBe(memberUser.id); // unchanged
    });

    it("returns MembershipNotFoundError instead of a silent no-op for a userId with no membership in the org", async () => {
      const [strangerUser] = await db.insert(user).values({ email: "never-a-member@example.edu" }).returning();

      await expect(updateMemberRole(db, orgId, strangerUser.id, "organizer")).rejects.toThrow(MembershipNotFoundError);
      await expect(removeMember(db, orgId, strangerUser.id)).rejects.toThrow(MembershipNotFoundError);
    });

    it("regression: two concurrent demotes of an org's exactly-two organizers cannot both succeed", async () => {
      // Caught by code review: the last-organizer check and the mutating
      // update were two separate, unlocked statements -- two racers
      // targeting DIFFERENT organizers could each see "someone else is still
      // organizer" before either committed, leaving zero organizers.
      const [secondOrganizer] = await db.insert(user).values({ email: "second-organizer-race@example.edu" }).returning();
      await db.insert(membership).values({ organizationId: orgId, userId: secondOrganizer.id, role: "organizer" });

      const results = await Promise.allSettled([
        updateMemberRole(db, orgId, organizerUserId, "member"),
        updateMemberRole(db, orgId, secondOrganizer.id, "member"),
      ]);

      const remainingOrganizers = await db
        .select({ userId: membership.userId })
        .from(membership)
        .where(sql`${membership.organizationId} = ${orgId} AND ${membership.role} = 'organizer'`);
      expect(remainingOrganizers.length).toBeGreaterThanOrEqual(1); // never zero
      // Exactly one of the two racing demotes must have been rejected -- the
      // FOR UPDATE lock serializes them, so whichever runs second sees the
      // other's committed demotion and correctly refuses to leave zero.
      expect(results.filter((r) => r.status === "rejected")).toHaveLength(1);
    });
  });

  describe("organization creation atomicity", () => {
    it("two concurrent creates of the same org name produce exactly one organization, the other cleanly rejected", async () => {
      // Regression for the same class of bug as createOrgInvite's race --
      // caught by code review: the org-creation route's slug check was
      // check-then-insert with no unique-violation handling, unlike every
      // other concurrent-insert path in this feature.
      const name = `Race Org ${Math.random()}`;
      const attempt = async () => {
        const slug = name
          .trim()
          .toLowerCase()
          .replace(/[^a-z0-9]+/g, "-");
        return db.transaction(async (tx) => {
          const [org] = await tx.insert(organization).values({ name, slug }).returning();
          await tx.insert(membership).values({ organizationId: org.id, userId: organizerUserId, role: "organizer" });
          return org;
        });
      };

      const results = await Promise.allSettled([attempt(), attempt()]);
      const orgs = await db.select().from(organization).where(sql`${organization.name} = ${name}`);
      expect(orgs).toHaveLength(1);

      // The surviving org must have its founding membership row -- the
      // whole point of wrapping both inserts in one transaction.
      const memberships = await db.select().from(membership).where(sql`${membership.organizationId} = ${orgs[0].id}`);
      expect(memberships).toHaveLength(1);
      expect(results.filter((r) => r.status === "rejected")).toHaveLength(1);
    });
  });

  describe("event slug uniqueness under concurrency", () => {
    it("two concurrent creates of the same event name in one org cannot both claim the same slug", async () => {
      // Regression for the same class of bug as the org-creation route's
      // race, found in the events route's own slug-availability check: it
      // was check-then-insert with no unique-violation handling, unlike
      // every other concurrent-insert path in this feature. This confirms
      // the underlying event_org_slug_unique_idx constraint that the route's
      // catch-and-retry logic depends on actually rejects the second insert.
      const slug = `race-event-${Math.random()}`;
      const attempt = () => db.insert(event).values({ organizationId: orgId, createdByUserId: organizerUserId, name: "Race Event", slug }).returning();

      const results = await Promise.allSettled([attempt(), attempt()]);
      const rows = await db.select().from(event).where(sql`${event.organizationId} = ${orgId} AND ${event.slug} = ${slug}`);
      expect(rows).toHaveLength(1);
      expect(results.filter((r) => r.status === "rejected")).toHaveLength(1);
    });
  });
});
