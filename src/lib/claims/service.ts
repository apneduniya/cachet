import { eq, sql } from "drizzle-orm";
import { getDb } from "../../db";
import { claim, magicToken, participant, user } from "../../db/schema";
import { CLAIM_TOKEN_TTL_MINUTES, generateMagicToken, hashToken } from "../auth/magicToken";
import { createSessionToken, type SessionPayload } from "../auth/session";

/**
 * Generated fresh at send time (see scripts/worker.ts) — never stored
 * anywhere before this call, and only the hash is persisted, matching the
 * durability rule that raw tokens never live at rest.
 */
export async function createClaimToken(email: string): Promise<string> {
  const db = getDb();
  const { raw, hash } = generateMagicToken();
  const expiresAt = new Date(Date.now() + CLAIM_TOKEN_TTL_MINUTES * 60 * 1000);
  await db.insert(magicToken).values({ tokenHash: hash, email: email.toLowerCase(), purpose: "claim", expiresAt });
  return raw;
}

export interface VerifiedClaim {
  sessionToken: string;
  payload: SessionPayload;
  newlyClaimedCount: number;
}

/**
 * Verifying a claim token proves email ownership, not a single certificate:
 * it links EVERY participant row for that email (across every event) to one
 * user, which is what makes the Album a collection across events rather
 * than a one-off unlock. Already-claimed participants are left untouched.
 */
export async function verifyClaimToken(rawToken: string): Promise<VerifiedClaim | null> {
  const db = getDb();
  const hash = hashToken(rawToken);

  const [tokenRow] = await db.select().from(magicToken).where(eq(magicToken.tokenHash, hash)).limit(1);
  if (!tokenRow || tokenRow.purpose !== "claim") return null;
  if (tokenRow.usedAt) return null;
  if (tokenRow.expiresAt.getTime() < Date.now()) return null;

  await db.update(magicToken).set({ usedAt: sql`now()` }).where(eq(magicToken.id, tokenRow.id));

  const email = tokenRow.email;
  const [existingUser] = await db
    .select()
    .from(user)
    .where(sql`lower(${user.email}) = ${email}`)
    .limit(1);
  const userRow = existingUser ?? (await db.insert(user).values({ email, role: "participant" }).returning())[0];

  const unclaimed = await db
    .select({ id: participant.id })
    .from(participant)
    .leftJoin(claim, eq(claim.participantId, participant.id))
    .where(sql`lower(${participant.email}) = ${email} AND ${claim.id} IS NULL`);

  let newlyClaimedCount = 0;
  for (const p of unclaimed) {
    try {
      await db.insert(claim).values({ participantId: p.id, userId: userRow.id });
      newlyClaimedCount++;
    } catch {
      // Lost a race with a concurrent claim of the same participant row -- already claimed, skip.
    }
  }

  const payload: SessionPayload = { userId: userRow.id, email: userRow.email, role: userRow.role };
  return { sessionToken: await createSessionToken(payload), payload, newlyClaimedCount };
}
