import { sql } from "drizzle-orm";
import type { Database } from "../../db";
import { participant } from "../../db/schema";
import type { ParsedParticipant } from "../csv/validate";

export interface UpsertSummary {
  inserted: number;
  updated: number;
}

/**
 * Upserts by (event_id, lower(email)) -- the plan's rule for re-uploaded
 * CSVs: "Same person across two uploads -> upsert; existing SENT rows
 * untouched." Only touches the participant row's name; certificate/delivery
 * rows are created later at generate-time and are keyed off participant_id,
 * so an upsert here never disturbs an already-sent delivery.
 *
 * Row-by-row rather than a bulk ON CONFLICT: the unique constraint is a
 * functional index on lower(email), and Drizzle's onConflictDoUpdate target
 * matching against a non-trivial expression index isn't something we've
 * verified works correctly here — a few hundred rows of N+1 selects is fine
 * at this project's scale (a one-time, organizer-triggered action).
 */
export async function upsertParticipants(
  db: Database,
  eventId: string,
  participants: ParsedParticipant[]
): Promise<UpsertSummary> {
  let inserted = 0;
  let updated = 0;

  for (const p of participants) {
    const [existing] = await db
      .select({ id: participant.id })
      .from(participant)
      .where(sql`${participant.eventId} = ${eventId} AND lower(${participant.email}) = ${p.normalizedEmail}`)
      .limit(1);

    if (existing) {
      await db.update(participant).set({ name: p.name }).where(sql`${participant.id} = ${existing.id}`);
      updated++;
    } else {
      await db.insert(participant).values({ eventId, name: p.name, email: p.email });
      inserted++;
    }
  }

  return { inserted, updated };
}
