"use client";

import { useRouter } from "next/navigation";
import { useState } from "react";

export function AcceptInviteButton({ token }: { token: string }) {
  const router = useRouter();
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function handleClick() {
    setSubmitting(true);
    setError(null);
    try {
      const res = await fetch(`/api/orgs/invites/${token}/accept`, { method: "POST" });
      let body: { organizationSlug?: string; error?: string };
      try {
        body = await res.json();
      } catch {
        throw new Error(`Server returned an unreadable response (status ${res.status}). Please try again.`);
      }
      if (!res.ok || !body.organizationSlug) {
        throw new Error(body.error ?? "Failed to accept invite");
      }
      router.push(`/orgs/${body.organizationSlug}/events`);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to accept invite");
      setSubmitting(false);
    }
  }

  return (
    <div>
      <button
        onClick={handleClick}
        disabled={submitting}
        className="rounded-md bg-gray-900 px-4 py-2 text-sm font-medium text-white disabled:opacity-50"
      >
        {submitting ? "Joining…" : "Accept invite"}
      </button>
      {error && <p className="mt-2 text-sm text-red-600">{error}</p>}
    </div>
  );
}
