import { cookies } from "next/headers";
import { NextResponse } from "next/server";
import { SESSION_COOKIE_NAME, verifySessionToken, type SessionPayload } from "./session";

export class UnauthorizedError extends Error {}

/**
 * Defense in depth: proxy.ts already gates /events and /api/events for
 * organizer sessions, but route handlers still need the actual userId/email
 * for writes (createdByUserId, dryRunApprovedByUserId), and some routes
 * (e.g. /api/previews, which sits outside the proxy matcher on purpose --
 * it's opened directly from an email link) should never assume proxy ran
 * first.
 */
export async function requireOrganizerSession(): Promise<SessionPayload> {
  const cookieStore = await cookies();
  const token = cookieStore.get(SESSION_COOKIE_NAME)?.value;
  const session = token ? await verifySessionToken(token) : null;
  if (!session || session.role !== "organizer") throw new UnauthorizedError("Organizer session required.");
  return session;
}

/**
 * Wraps a route handler with the organizer-session check, replacing the
 * identical 6-line try/catch that was previously repeated at every one of
 * these call sites -- a single place to change if the failure response ever
 * needs to (e.g.) add audit logging or change status code.
 */
export async function withOrganizerSession(handler: (session: SessionPayload) => Promise<NextResponse>): Promise<NextResponse> {
  let session: SessionPayload;
  try {
    session = await requireOrganizerSession();
  } catch (err) {
    if (err instanceof UnauthorizedError) return NextResponse.json({ error: err.message }, { status: 401 });
    throw err;
  }
  return handler(session);
}
