import { headers } from "next/headers";
import Image from "next/image";
import { redirect } from "next/navigation";
import { CircleAlert } from "lucide-react";

import { Alert, AlertDescription } from "@/components/ui/alert";
import { auth } from "@/lib/auth/betterAuth";
import { isSafeRedirectPath, resolvePostLoginDestination } from "@/lib/auth/postLoginDestination";
import { LoginForm } from "./LoginForm";
import paperPlaneMoon from "./assets/paper-plane-moon.webp";

export default async function LoginPage({
  searchParams,
}: {
  searchParams: Promise<{ error?: string; next?: string }>;
}) {
  const { error, next } = await searchParams;

  // An already-signed-in visitor hitting /login (stale tab, bookmarked link,
  // back button after signing in elsewhere) should bounce straight to where
  // they belong instead of being shown the form again.
  const existingSession = await auth.api.getSession({ headers: await headers() });
  if (existingSession?.user) {
    if (next && isSafeRedirectPath(next)) redirect(next);
    redirect(await resolvePostLoginDestination(existingSession.user.id));
  }

  return (
    <main className="grid min-h-screen grid-cols-1 lg:grid-cols-2">
      <div className="flex items-center justify-center px-6 py-16">
        <div className="w-full max-w-sm">
          {error && (
            <Alert variant="destructive" className="mb-6 animate-[fade-in-up_200ms_ease-out]">
              <CircleAlert strokeWidth={1.5} />
              <AlertDescription>
                {error === "invalid_or_expired"
                  ? "That link is invalid or has expired. Request a new one."
                  : error === "session_failed"
                    ? "That was verified, but we couldn't sign you in automatically. Sign in below to continue."
                    : "Something went wrong. Try again."}
              </AlertDescription>
            </Alert>
          )}

          <LoginForm next={next} />
        </div>
      </div>

      {/* Illustration panel: own baked-in night-sky background (fully
          opaque source, no accent color needed behind it). border-l is the
          image-outline principle applied honestly -- 3 of 4 edges are flush
          against the viewport, so only the shared seam with the form panel
          gets a separator, not a 4-side outline. */}
      <div className="relative hidden border-l border-black/10 lg:block dark:border-white/10" style={{ background: "#152238" }}>
        <Image
          src={paperPlaneMoon}
          alt=""
          fill
          priority
          placeholder="blur"
          sizes="50vw"
          className="object-cover object-bottom"
        />
      </div>
    </main>
  );
}
