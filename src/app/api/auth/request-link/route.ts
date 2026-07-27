import { NextResponse, type NextRequest } from "next/server";
import { requestLoginLink } from "../../../../lib/auth/service";

export async function POST(request: NextRequest) {
  const body = (await request.json().catch(() => null)) as { email?: unknown } | null;
  const email = typeof body?.email === "string" ? body.email : "";

  if (email) {
    // Errors here (bad mail config, etc.) are still a 200 to the caller --
    // never reveal via response shape/timing whether an address has an account.
    await requestLoginLink(email).catch((err) => {
      console.error("requestLoginLink failed", err);
    });
  }

  return NextResponse.json({ ok: true });
}
