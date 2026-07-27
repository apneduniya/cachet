import { eq } from "drizzle-orm";
import { notFound } from "next/navigation";
import { getDb } from "../../../db";
import { event } from "../../../db/schema";
import { EventWorkspace } from "./EventWorkspace";

export default async function EventDetailPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const db = getDb();
  const [evt] = await db.select().from(event).where(eq(event.id, id)).limit(1);
  if (!evt) notFound();

  return (
    <main className="mx-auto max-w-3xl px-4 py-10">
      <h1 className="text-2xl font-semibold">{evt.name}</h1>
      <EventWorkspace
        eventId={evt.id}
        templateImageKey={evt.templateImageKey}
        templatePageWidthPt={evt.templatePageWidthPt}
        templatePageHeightPt={evt.templatePageHeightPt}
        templateFields={evt.templateFields as unknown as StoredField[]}
        dryRunApproved={!!evt.dryRunApprovedAt}
      />
    </main>
  );
}

export interface StoredField {
  key: string;
  xPt: number;
  yPt: number;
  fontSizePt: number;
  font: string;
}
