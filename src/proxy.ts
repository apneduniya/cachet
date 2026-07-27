import { NextResponse, type NextRequest } from "next/server";
import { SESSION_COOKIE_NAME, verifySessionToken } from "./lib/auth/session";

/**
 * Next.js 16 renamed the `middleware` file convention to `proxy` — verified
 * against node_modules/next/dist/docs/01-app/03-api-reference/03-file-conventions/proxy.md,
 * fetched 2026-07-26. Function must be named/exported as `proxy`, not `middleware`.
 */
/**
 * Only checks "is there any valid session" -- there's no global organizer
 * role anymore (see SessionPayload), so this can't gate by role. Fine-grained
 * per-org authorization (does this user actually have a membership in the
 * org this event/page belongs to) happens inside each page/route body via
 * withOrgMembership -- this is just the front door.
 */
export async function proxy(request: NextRequest) {
  const { pathname } = request.nextUrl;

  // The invite-accept flow must work with NO session at all -- a brand-new
  // invitee who's never logged in is the normal case, not an error. Same
  // reasoning as /api/claim/verify and /api/auth/verify sitting outside a
  // session gate entirely; both the page and the accept route already
  // handle "session or no session" themselves via requireSession().catch().
  // "invites" is a reserved org slug (see api/orgs/route.ts) specifically so
  // this literal-prefix check can never collide with a real org's path.
  if (pathname.startsWith("/orgs/invites/") || pathname.startsWith("/api/orgs/invites/")) {
    return NextResponse.next();
  }

  const token = request.cookies.get(SESSION_COOKIE_NAME)?.value;
  const session = token ? await verifySessionToken(token) : null;

  if (!session) {
    const loginUrl = new URL("/login", request.url);
    loginUrl.searchParams.set("next", request.nextUrl.pathname);
    return NextResponse.redirect(loginUrl);
  }

  return NextResponse.next();
}

export const config = {
  matcher: ["/orgs/:path*", "/api/events/:path*", "/api/orgs/:path*"],
};
