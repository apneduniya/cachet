#!/usr/bin/env bun
/**
 * Local dev/demo seed: creates an organization, an organizer user (from
 * ORGANIZER_ALLOWLIST), and one event with a real template image + field +
 * participants, ready to click through in the browser (upload CSV already
 * done; dry run / approve / generate are left for manual testing).
 *
 * Not part of the app itself -- a throwaway convenience script.
 */
import dotenv from "dotenv";
import { sql } from "drizzle-orm";
import { getDb } from "../src/db";
import { event, user } from "../src/db/schema";
import { getOrCreateDefaultOrganization } from "../src/lib/org";
import { upsertParticipants } from "../src/lib/participants/upsert";
import { validateCsv } from "../src/lib/csv/validate";
import { pxToPt } from "../src/lib/pdf/imageDimensions";
import { getObjectStorage } from "../src/lib/storage";
import { makeSolidColorPng } from "../src/lib/testing/pngFixture";

dotenv.config({ path: ".env" });
dotenv.config({ path: ".env.local", override: true });

const SAMPLE_CSV = `Name,Email
Alice Fernandes,alice.fernandes@example.edu
Bob Rao,bob.rao@example.edu
Carol Diaz,carol.diaz@example.edu
अनन्या शर्मा,ananya.sharma@example.edu
`;

async function main() {
  const db = getDb();
  const org = await getOrCreateDefaultOrganization(db);

  const allowlist = (process.env.ORGANIZER_ALLOWLIST ?? "").split(",").map((e) => e.trim()).filter(Boolean);
  const organizerEmail = allowlist[0];
  if (!organizerEmail) throw new Error("Set ORGANIZER_ALLOWLIST before seeding.");

  const [existingOrganizer] = await db
    .select()
    .from(user)
    .where(sql`lower(${user.email}) = ${organizerEmail.toLowerCase()}`)
    .limit(1);
  const organizer = existingOrganizer ?? (await db.insert(user).values({ email: organizerEmail, role: "organizer" }).returning())[0];

  const widthPx = 1000;
  const heightPx = 700;
  const templateKey = `templates/seed-${Date.now()}.png`;
  await getObjectStorage().putObject(templateKey, makeSolidColorPng(widthPx, heightPx), "image/png");

  const [evt] = await db
    .insert(event)
    .values({
      organizationId: org.id,
      createdByUserId: organizer.id,
      name: `Seeded Demo Event ${new Date().toISOString().slice(0, 10)}`,
      slug: `seed-demo-${Date.now()}`,
      templateImageKey: templateKey,
      templatePageWidthPt: Math.round(pxToPt(widthPx)),
      templatePageHeightPt: Math.round(pxToPt(heightPx)),
      templateFields: [
        {
          key: "name",
          xPt: Math.round(pxToPt(widthPx) * 0.15),
          yPt: Math.round(pxToPt(heightPx) * 0.45),
          fontSizePt: 28,
          font: "Helvetica",
          maxWidthPt: Math.round(pxToPt(widthPx) * 0.7),
        },
      ],
    })
    .returning();

  const parsed = validateCsv(SAMPLE_CSV);
  if (!parsed.ok) throw new Error(parsed.fatalError);
  const summary = await upsertParticipants(db, evt.id, parsed.participants);

  console.log(`Seeded event: ${evt.id} (${evt.name})`);
  console.log(`Organizer: ${organizer.email}`);
  console.log(`Participants: +${summary.inserted} inserted, ${summary.updated} updated`);
  console.log(`Non-Latin-name warning surfaced during validation: ${parsed.issues.some((i) => i.code === "NON_LATIN_NAME")}`);
  console.log(`\nOpen: ${process.env.APP_BASE_URL}/events/${evt.id}`);
}

main()
  .then(() => process.exit(0))
  .catch((err) => {
    console.error(err);
    process.exit(1);
  });
