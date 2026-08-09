import { NextResponse, type NextRequest } from "next/server";
import { getSessionCookie } from "better-auth/cookies";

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

  // Cookie-presence check only, not cryptographically verified -- Better
  // Auth's own docs flag this as unsuitable for authorization decisions, but
  // that's fine here: this proxy is only the front door (see the comment
  // above), real authorization is a DB-hitting auth.api.getSession() call
  // inside every page/route body (requireMembership.ts). Using the
  // authoritative check here too would double every matched request's DB
  // round trips for no additional security benefit.
  const hasSession = getSessionCookie(request, { cookiePrefix: "cachet" }); // cookiePrefix must match betterAuth.ts's advanced.cookiePrefix

  if (!hasSession) {
    const loginUrl = new URL("/login", request.url);
    loginUrl.searchParams.set("next", request.nextUrl.pathname);
    return NextResponse.redirect(loginUrl);
  }

  const response = NextResponse.next();

  // Remember the last org page actually visited, so a future login with 2+
  // orgs can skip the /orgs picker and land straight back where the user left
  // off (see resolvePostLoginDestination) instead of always showing the
  // picker. This proxy sees every /orgs/<slug>/... navigation, so it's the
  // natural single place to record it -- Server Components can read cookies
  // but not set them, and this is the only layer here that's a real Route
  // Handler/middleware. The /orgs/invites/ prefix is already excluded above.
  const orgPageMatch = pathname.match(/^\/orgs\/([^/]+)(?:\/|$)/);
  if (orgPageMatch) {
    response.cookies.set("cachet_last_org", orgPageMatch[1], {
      path: "/",
      maxAge: 60 * 60 * 24 * 90,
      sameSite: "lax",
    });
  }

  return response;
}

export const config = {
  matcher: ["/orgs/:path*", "/api/events/:path*", "/api/orgs/:path*"],
};
