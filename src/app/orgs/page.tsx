import { redirect } from "next/navigation";
import { eq } from "drizzle-orm";
import { getDb } from "../../db";
import { claim } from "../../db/schema";
import { listUserOrgs, requireSession } from "../../lib/auth/requireMembership";
import { ForcedOrgGate } from "./ForcedOrgGate";
import { OrgPicker } from "./OrgPicker";

// Without this, `next build` prerenders this list once at build time --
// newly created orgs would never appear without a full redeploy. Same
// reasoning as the old /events page this replaces.
export const dynamic = "force-dynamic";

export default async function OrgsPage() {
  const session = await requireSession().catch(() => null);
  if (!session) redirect("/login?next=/orgs");

  const orgs = await listUserOrgs(session.userId);

  if (orgs.length === 0) {
    // Reached either via the login redirect (0 orgs + 0 claims -- claim
    // holders are routed to /album instead, see resolvePostLoginDestination)
    // or by direct/bookmarked navigation, which that redirect logic doesn't
    // gate. A claim holder who navigates here on purpose still gets the
    // forced gate (they may genuinely want to create an org) but also gets
    // an always-available way back to their album -- see ForcedOrgGate.
    const [anyClaim] = await getDb().select({ id: claim.id }).from(claim).where(eq(claim.userId, session.userId)).limit(1);
    return <ForcedOrgGate hasClaims={!!anyClaim} />;
  }

  return <OrgPicker orgs={orgs} />;
}
