"use client";

import { useEffect, useState } from "react";
import { Loader2 } from "lucide-react";
import { TextMorph } from "torph/react";

import { cn } from "@/lib/utils";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { GoogleIcon } from "./GoogleIcon";
import { MailSentIllustration } from "./MailSentIllustration";

type MagicLinkStatus = "idle" | "submitting" | "sent";

// Client-side pacing only, well above the 3-second floor Better Auth's own
// rate limit would allow (3 requests / 10s on any /sign-in/* path, verified
// against the installed better-auth source) -- this is about setting a
// sane user expectation ("give it a moment"), not the actual abuse guard.
const RESEND_COOLDOWN_SECONDS = 30;

export function LoginForm({ next }: { next?: string }) {
  const [email, setEmail] = useState("");
  const [status, setStatus] = useState<MagicLinkStatus>("idle");
  const [submitError, setSubmitError] = useState<string | null>(null);
  const [googlePending, setGooglePending] = useState(false);
  const [googleError, setGoogleError] = useState<string | null>(null);
  const [resendCooldown, setResendCooldown] = useState(0);
  const [resendError, setResendError] = useState<string | null>(null);
  // Mounted (hidden, via CSS) the moment the user focuses the email field --
  // well before they finish typing and submit -- so the WASM renderer, its
  // ~1.7MB binary, and the .lottie asset are already fetched and decoded by
  // the time "sent" actually needs to show it. freezeOnOffscreen (see
  // MailSentIllustration) pauses its render loop while hidden, so this
  // doesn't burn CPU in the meantime. Never resets back to false: once
  // loaded, "Use a different email" -> resubmitting stays instant too.
  const [preloadIllustration, setPreloadIllustration] = useState(false);

  const callbackURL = `/api/auth/verify${next ? `?next=${encodeURIComponent(next)}` : ""}`;

  // Counts down once a link has been (re)sent; ticks itself to zero and stops.
  useEffect(() => {
    if (resendCooldown === 0) return;
    const id = setTimeout(() => setResendCooldown((s) => Math.max(0, s - 1)), 1000);
    return () => clearTimeout(id);
  }, [resendCooldown]);

  async function sendMagicLink(targetEmail: string) {
    const res = await fetch("/api/auth/sign-in/magic-link", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ email: targetEmail, callbackURL }),
    });
    if (!res.ok) throw new Error(`Request failed (status ${res.status}). Please try again.`);
  }

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    setStatus("submitting");
    setSubmitError(null);
    try {
      await sendMagicLink(email);
      setStatus("sent");
      setResendCooldown(RESEND_COOLDOWN_SECONDS);
    } catch (err) {
      setSubmitError(err instanceof Error ? err.message : "Something went wrong. Please try again.");
      setStatus("idle");
    }
  }

  async function handleResend() {
    if (resendCooldown > 0) return;
    setResendError(null);
    try {
      await sendMagicLink(email);
      setResendCooldown(RESEND_COOLDOWN_SECONDS);
    } catch (err) {
      setResendError(err instanceof Error ? err.message : "Something went wrong. Please try again.");
    }
  }

  function resetForm() {
    setStatus("idle");
    setEmail("");
    setSubmitError(null);
    setResendCooldown(0);
    setResendError(null);
  }

  // Better Auth's POST /sign-in/social returns { url, redirect } -- a JSON
  // authorize URL the client navigates to itself, not a server redirect.
  async function signInWithGoogle() {
    setGooglePending(true);
    setGoogleError(null);
    try {
      const res = await fetch("/api/auth/sign-in/social", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ provider: "google", callbackURL }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data?.message || `Request failed (status ${res.status}).`);
      if (!data?.url) throw new Error("No redirect URL returned.");
      window.location.href = data.url;
    } catch (err) {
      setGoogleError(err instanceof Error ? err.message : "Something went wrong. Please try again.");
      setGooglePending(false);
    }
  }

  const sent = status === "sent";

  return (
    <>
      {!sent && (
        <div className="text-center">
          <p className="text-sm text-muted-foreground">Log in to</p>
          <p className="text-2xl font-bold tracking-tight">Cachet</p>
        </div>
      )}

      {/* Stays mounted from the first email-field focus onward, regardless of
          `status` -- only its visibility (not its presence) toggles, so the
          Lottie player never remounts/refetches when "sent" flips on. */}
      {preloadIllustration && (
        <div
          className={cn(
            "flex flex-col items-center text-center",
            sent ? "animate-[fade-in-up_300ms_ease-out]" : "hidden"
          )}
        >
          <MailSentIllustration className="h-64 w-64" />
          {sent && (
            <>
              <p className="mt-2 text-lg font-semibold tracking-tight">Check your inbox</p>
              <p className="mt-1.5 text-sm text-pretty text-muted-foreground">
                We sent a sign-in link to <span className="font-medium text-foreground">{email}</span>. Open it on
                this device to continue.
              </p>
              <div className="mt-4 flex items-center gap-3 text-sm">
                <button
                  type="button"
                  onClick={handleResend}
                  disabled={resendCooldown > 0}
                  className="font-medium underline underline-offset-4 hover:no-underline disabled:cursor-not-allowed disabled:no-underline disabled:opacity-50"
                >
                  {resendCooldown > 0 ? (
                    <>
                      Resend link <span className="tabular-nums">({resendCooldown}s)</span>
                    </>
                  ) : (
                    "Resend link"
                  )}
                </button>
                <span className="text-muted-foreground">·</span>
                <button
                  type="button"
                  onClick={resetForm}
                  className="font-medium underline underline-offset-4 hover:no-underline"
                >
                  Use a different email
                </button>
              </div>

              {resendError && (
                <p className="mt-2 animate-[fade-in-up_200ms_ease-out] text-sm text-destructive">{resendError}</p>
              )}
            </>
          )}
        </div>
      )}

      {!sent && (
        <>
          <Button
            type="button"
            variant="outline"
            onClick={signInWithGoogle}
            disabled={googlePending}
            className="mt-8 h-10 w-full gap-2 pr-2.5 pl-2"
          >
            <IconCrossfade
              active={googlePending}
              activeIcon={<Loader2 className="size-4 animate-spin" />}
              idleIcon={<GoogleIcon className="size-4" />}
            />
            Continue with Google
          </Button>

          {googleError && (
            <p className="mt-2 animate-[fade-in-up_200ms_ease-out] text-sm text-destructive">{googleError}</p>
          )}

          <div className="mt-6 flex items-center gap-3">
            <div className="h-px flex-1 bg-border" />
            <span className="text-xs text-muted-foreground">or</span>
            <div className="h-px flex-1 bg-border" />
          </div>

          <form onSubmit={handleSubmit} className="mt-6 flex flex-col gap-4">
            <div className="flex flex-col gap-1.5">
              <Label htmlFor="login-email">Email</Label>
              <Input
                id="login-email"
                type="email"
                autoComplete="email"
                required
                placeholder="you@example.edu"
                value={email}
                onChange={(e) => setEmail(e.target.value)}
                onFocus={() => setPreloadIllustration(true)}
                className="h-10"
              />
            </div>

            <Button type="submit" disabled={status === "submitting"} className="h-10 w-full">
              <TextMorph duration={300}>{status === "submitting" ? "Sending…" : "Continue with email"}</TextMorph>
            </Button>

            {submitError && (
              <p className="animate-[fade-in-up_200ms_ease-out] text-sm text-destructive">{submitError}</p>
            )}
          </form>
        </>
      )}
    </>
  );
}

// Contextual icon animation (make-interfaces-feel-better/animations.md): no
// motion library in this project, so both icons stay mounted and cross-fade
// via CSS -- the entering icon scales up from 0.25 while the exiting one
// scales down to 0.25, both with opacity + blur. The idle icon (non-absolute)
// defines the slot's layout size; the active icon overlays it without
// affecting flow.
function IconCrossfade({
  active,
  activeIcon,
  idleIcon,
}: {
  active: boolean;
  activeIcon: React.ReactNode;
  idleIcon: React.ReactNode;
}) {
  return (
    <span className="relative inline-flex size-4 items-center justify-center">
      <span
        className={cn(
          "absolute inset-0 flex items-center justify-center transition-[opacity,filter,scale] duration-300 ease-[cubic-bezier(0.2,0,0,1)] motion-reduce:transition-none",
          active ? "scale-100 opacity-100 blur-none" : "scale-[0.25] opacity-0 blur-[4px]"
        )}
      >
        {activeIcon}
      </span>
      <span
        className={cn(
          "flex items-center justify-center transition-[opacity,filter,scale] duration-300 ease-[cubic-bezier(0.2,0,0,1)] motion-reduce:transition-none",
          active ? "scale-[0.25] opacity-0 blur-[4px]" : "scale-100 opacity-100 blur-none"
        )}
      >
        {idleIcon}
      </span>
    </span>
  );
}
