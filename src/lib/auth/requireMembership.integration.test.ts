import { sql } from "drizzle-orm";
import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { getDb, type Database } from "../../db";
import { event, membership, organization, user } from "../../db/schema";
import { hasEventMembership, hasOrgMembership } from "./requireMembership";

const hasDb = !!process.env.DATABASE_URL;
const describeIfDb = hasDb ? describe : describe.skip;

describeIfDb("hasOrgMembership / hasEventMembership (live Postgres) -- the actual cross-tenant isolation fix", () => {
  let db: Database;
  let orgA: string;
  let orgB: string;
  let organizerA: string;
  let organizerB: string;
  let memberA: string;
  let eventInOrgA: string;
  let eventInOrgB: string;

  beforeEach(async () => {
    db = getDb();
    await db.execute(sql`TRUNCATE TABLE organization_invite, membership, delivery, certificate, claim, stamp, participant, event, magic_token, "user", organization RESTART IDENTITY CASCADE`);

    const [a] = await db.insert(organization).values({ name: "Org A", slug: `org-a-${Math.random()}` }).returning();
    const [b] = await db.insert(organization).values({ name: "Org B", slug: `org-b-${Math.random()}` }).returning();
    orgA = a.id;
    orgB = b.id;

    const [uA] = await db.insert(user).values({ email: `organizer-a-${Math.random()}@example.edu` }).returning();
    const [uB] = await db.insert(user).values({ email: `organizer-b-${Math.random()}@example.edu` }).returning();
    const [uMember] = await db.insert(user).values({ email: `member-a-${Math.random()}@example.edu` }).returning();
    organizerA = uA.id;
    organizerB = uB.id;
    memberA = uMember.id;

    await db.insert(membership).values([
      { organizationId: orgA, userId: organizerA, role: "organizer" },
      { organizationId: orgB, userId: organizerB, role: "organizer" },
      { organizationId: orgA, userId: memberA, role: "member" },
    ]);

    const [evA] = await db
      .insert(event)
      .values({ organizationId: orgA, createdByUserId: organizerA, name: "Org A's event", slug: "org-a-event" })
      .returning();
    const [evB] = await db
      .insert(event)
      .values({ organizationId: orgB, createdByUserId: organizerB, name: "Org B's event", slug: "org-b-event" })
      .returning();
    eventInOrgA = evA.id;
    eventInOrgB = evB.id;
  });

  afterAll(async () => {
    await db.execute(sql`TRUNCATE TABLE organization_invite, membership, delivery, certificate, claim, stamp, participant, event, magic_token, "user", organization RESTART IDENTITY CASCADE`);
  });

  it("THE regression test: an org-A organizer cannot touch org-B's event", async () => {
    // This is exactly the gap found by research: before the membership table
    // existed, every /api/events/[id]/* route trusted the URL's eventId with
    // only a global role==="organizer" check -- any organizer could read or
    // write any event, regardless of which org it belonged to.
    expect(await hasEventMembership(organizerA, eventInOrgB, "organizer")).toBe(false);
    expect(await hasEventMembership(organizerA, eventInOrgB, "member")).toBe(false);
    expect(await hasEventMembership(organizerB, eventInOrgA, "organizer")).toBe(false);
  });

  it("an organizer can fully manage their own org's event", async () => {
    expect(await hasEventMembership(organizerA, eventInOrgA, "organizer")).toBe(true);
    expect(await hasEventMembership(organizerA, eventInOrgA, "member")).toBe(true);
  });

  it("a member (not organizer) can read but not manage their own org's event", async () => {
    expect(await hasEventMembership(memberA, eventInOrgA, "member")).toBe(true);
    expect(await hasEventMembership(memberA, eventInOrgA, "organizer")).toBe(false);
  });

  it("returns false for a nonexistent event, same as a real cross-org event -- an ID can't distinguish the two", async () => {
    expect(await hasEventMembership(organizerA, "01ARZ3NDEKTSV4RRFFQ69G5FAV-does-not-exist", "member")).toBe(false);
  });

  it("someone with zero relationship to an org has no access at all", async () => {
    const [stranger] = await db.insert(user).values({ email: `stranger-${Math.random()}@example.edu` }).returning();
    expect(await hasOrgMembership(stranger.id, orgA, "member")).toBe(false);
    expect(await hasEventMembership(stranger.id, eventInOrgA, "member")).toBe(false);
  });

  it("hasOrgMembership matches the same isolation directly for org-level actions (e.g. creating a new event)", async () => {
    expect(await hasOrgMembership(organizerA, orgA, "organizer")).toBe(true);
    expect(await hasOrgMembership(organizerA, orgB, "organizer")).toBe(false);
    expect(await hasOrgMembership(organizerB, orgB, "organizer")).toBe(true);
  });
});
