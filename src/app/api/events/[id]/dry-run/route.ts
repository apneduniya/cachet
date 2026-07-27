import { NextResponse } from "next/server";
import { withOrgMembership } from "../../../../../lib/auth/requireMembership";
import { getDb } from "../../../../../db";
import { generateDryRunSamples } from "../../../../../lib/certificates/dryRun";
import { DryRunReviewEmail } from "../../../../../emails/DryRunReviewEmail";
import { requireEnv } from "../../../../../lib/env";
import { getMailProviderFromEnv } from "../../../../../lib/mail";
import { renderEmail } from "../../../../../lib/mail/render";

export async function POST(_request: Request, { params }: { params: Promise<{ id: string }> }) {
  const { id: eventId } = await params;
  return withOrgMembership(eventId, "organizer", async (session) => {
    const db = getDb();

    let result;
    try {
      result = await generateDryRunSamples(db, eventId);
    } catch (err) {
      const message = err instanceof Error ? err.message : "Failed to generate dry run samples";
      return NextResponse.json({ error: message }, { status: 400 });
    }
    const { previews, skipped } = result;

    const appBaseUrl = requireEnv("APP_BASE_URL");
    // Participant names are CSV-sourced -- rendered through react-email (auto-escaped)
    // rather than a hand-built HTML string, so a crafted name can't inject markup here.
    const { html, text } = await renderEmail(
      DryRunReviewEmail({
        previews: previews.map((p) => ({
          participantName: p.participantName,
          url: `${appBaseUrl}/api/previews/${eventId}/${p.previewId}`,
        })),
      })
    );

    const provider = getMailProviderFromEnv();
    await provider.send({
      to: { email: session.email },
      subject: "Cachet dry run — review before sending",
      html,
      text,
    });

    return NextResponse.json({ previews, skipped });
  });
}
