import { and, eq } from "drizzle-orm";
import type { Database } from "../../db";
import { membership } from "../../db/schema";
import type { MembershipRole } from "../auth/requireMembership";

export class LastOrganizerError extends Error {}
export class MembershipNotFoundError extends Error {}

/**
 * Checks + mutates inside one transaction, locking every organizer-role row
 * for this org with SELECT ... FOR UPDATE first. Without the lock, two
 * concurrent demote/remove calls targeting DIFFERENT organizers (e.g. an org
 * with exactly two organizers, both demoted in the same instant) can each
 * independently observe "someone else is still organizer" before either
 * commits, and both succeed -- leaving the org with zero organizers and
 * permanently unmanageable (nobody left who can invite/promote anyone back
 * in, since inviting itself requires organizer membership).
 */
export async function updateMemberRole(db: Database, organizationId: string, userId: string, newRole: MembershipRole): Promise<void> {
  await db.transaction(async (tx) => {
    if (newRole === "member") {
      const organizers = await tx
        .select({ userId: membership.userId })
        .from(membership)
        .where(and(eq(membership.organizationId, organizationId), eq(membership.role, "organizer")))
        .for("update");
      const isCurrentlyOrganizer = organizers.some((o) => o.userId === userId);
      if (isCurrentlyOrganizer && organizers.length <= 1) {
        throw new LastOrganizerError("This is the only organizer left in this organization — promote someone else first.");
      }
    }
    const [updated] = await tx
      .update(membership)
      .set({ role: newRole })
      .where(and(eq(membership.organizationId, organizationId), eq(membership.userId, userId)))
      .returning({ id: membership.id });
    if (!updated) throw new MembershipNotFoundError("This user is not a member of this organization.");
  });
}

export async function removeMember(db: Database, organizationId: string, userId: string): Promise<void> {
  await db.transaction(async (tx) => {
    const organizers = await tx
      .select({ userId: membership.userId })
      .from(membership)
      .where(and(eq(membership.organizationId, organizationId), eq(membership.role, "organizer")))
      .for("update");
    const isCurrentlyOrganizer = organizers.some((o) => o.userId === userId);
    if (isCurrentlyOrganizer && organizers.length <= 1) {
      throw new LastOrganizerError("This is the only organizer left in this organization — promote someone else first.");
    }
    const [deleted] = await tx
      .delete(membership)
      .where(and(eq(membership.organizationId, organizationId), eq(membership.userId, userId)))
      .returning({ id: membership.id });
    if (!deleted) throw new MembershipNotFoundError("This user is not a member of this organization.");
  });
}
