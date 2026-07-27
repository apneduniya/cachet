import { NextResponse, type NextRequest } from "next/server";
import { SESSION_COOKIE_NAME, verifySessionToken } from "./lib/auth/session";

/**
 * Next.js 16 renamed the `middleware` file convention to `proxy` — verified
 * against node_modules/next/dist/docs/01-app/03-api-reference/03-file-conventions/proxy.md,
 * fetched 2026-07-26. Function must be named/exported as `proxy`, not `middleware`.
 */
export async function proxy(request: NextRequest) {
  const token = request.cookies.get(SESSION_COOKIE_NAME)?.value;
  const session = token ? await verifySessionToken(token) : null;

  if (!session || session.role !== "organizer") {
    const loginUrl = new URL("/login", request.url);
    loginUrl.searchParams.set("next", request.nextUrl.pathname);
    return NextResponse.redirect(loginUrl);
  }

  return NextResponse.next();
}

export const config = {
  matcher: ["/events/:path*", "/api/events/:path*"],
};
