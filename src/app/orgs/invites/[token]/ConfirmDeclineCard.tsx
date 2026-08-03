"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { Card, CardContent, CardDescription, CardFooter, CardHeader, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import type { MembershipRole } from "@/lib/auth/organizationCustomLogic";

export function ConfirmDeclineCard({
  token,
  organizationName,
  role,
}: {
  token: string;
  organizationName: string;
  role: MembershipRole;
}) {
  const router = useRouter();
  const [pending, setPending] = useState<"accept" | "decline" | null>(null);
  const [error, setError] = useState<string | null>(null);

  async function act(action: "accept" | "decline") {
    setPending(action);
    setError(null);
    try {
      const res = await fetch(`/api/orgs/invites/${token}/${action}`, { method: "POST" });
      let body: { organizationSlug?: string; redirectTo?: string; error?: string } | null;
      try {
        body = await res.json();
      } catch {
        throw new Error(`Server returned an unreadable response (status ${res.status}). Please try again.`);
      }
      if (!res.ok) throw new Error(body?.error ?? `Failed to ${action} invite.`);
      if (action === "accept") {
        if (!body?.organizationSlug) throw new Error("Failed to accept invite");
        router.push(`/orgs/${body.organizationSlug}/events`);
      } else {
        router.push(body?.redirectTo ?? "/orgs");
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : `Failed to ${action} invite.`);
      setPending(null);
    }
  }

  return (
    <Card>
      <CardHeader>
        <CardTitle>You&rsquo;re invited</CardTitle>
        <CardDescription>
          Join <span className="font-medium text-foreground">{organizationName}</span> as{" "}
          <span className="font-medium text-foreground">{role === "organizer" ? "an organizer" : "a member"}</span>.
        </CardDescription>
      </CardHeader>
      {error && (
        <CardContent>
          <p className="text-sm text-destructive">{error}</p>
        </CardContent>
      )}
      <CardFooter className="gap-2">
        <Button onClick={() => act("accept")} disabled={!!pending}>
          {pending === "accept" ? "Joining…" : "Accept"}
        </Button>
        <Button variant="outline" onClick={() => act("decline")} disabled={!!pending}>
          {pending === "decline" ? "Declining…" : "Decline"}
        </Button>
      </CardFooter>
    </Card>
  );
}
