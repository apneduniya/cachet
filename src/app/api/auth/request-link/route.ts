import { NextResponse, type NextRequest } from "next/server";
import { requestLoginLink } from "../../../../lib/auth/service";

export async function POST(request: NextRequest) {
  const body = (await request.json().catch(() => null)) as { email?: unknown; next?: unknown } | null;
  const email = typeof body?.email === "string" ? body.email : "";
  const next = typeof body?.next === "string" ? body.next : undefined;

  if (email) {
    // Errors here (bad mail config, etc.) are still a 200 to the caller --
    // never reveal via response shape/timing whether an address has an account.
    await requestLoginLink(email, next).catch((err) => {
      console.error("requestLoginLink failed", err);
    });
  }

  return NextResponse.json({ ok: true });
}
