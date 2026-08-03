"use client";

import { useState } from "react";
import { Card, CardContent, CardDescription, CardFooter, CardHeader, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { performSignOut } from "@/lib/auth/signOutClient";

export function InviteMismatchCard({
  invitedEmail,
  currentEmail,
  token,
}: {
  invitedEmail: string;
  currentEmail: string;
  token: string;
}) {
  const [signingOut, setSigningOut] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function handleSignOut() {
    setSigningOut(true);
    setError(null);
    try {
      // next points right back at this same invite, so the correct person
      // can log back in and land here again instead of wherever
      // resolvePostLoginDestination would otherwise send the account they
      // log into next.
      await performSignOut(`/orgs/invites/${token}`);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Log out failed. Please try again.");
      setSigningOut(false);
    }
  }

  return (
    <Card>
      <CardHeader>
        <CardTitle>Wrong account</CardTitle>
        <CardDescription>
          This invite is for <span className="font-medium text-foreground">{invitedEmail}</span>, but you&rsquo;re
          signed in as <span className="font-medium text-foreground">{currentEmail}</span>.
        </CardDescription>
      </CardHeader>
      {error && (
        <CardContent>
          <p className="text-sm text-destructive">{error}</p>
        </CardContent>
      )}
      <CardFooter>
        <Button variant="outline" onClick={handleSignOut} disabled={signingOut}>
          {signingOut ? "Signing out…" : "Log out and switch accounts"}
        </Button>
      </CardFooter>
    </Card>
  );
}
