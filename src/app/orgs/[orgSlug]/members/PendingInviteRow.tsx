"use client";

import { useRouter } from "next/navigation";
import { useState } from "react";

interface Props {
  orgSlug: string;
  inviteId: string;
  email: string;
  role: "member" | "organizer";
}

export function PendingInviteRow({ orgSlug, inviteId, email, role }: Props) {
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function handleRevoke() {
    setBusy(true);
    setError(null);
    try {
      const res = await fetch(`/api/orgs/${orgSlug}/invites/${inviteId}`, { method: "DELETE" });
      const body = (await res.json().catch(() => ({}))) as { error?: string };
      if (!res.ok) throw new Error(body.error ?? "Failed to revoke invite");
      router.refresh();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to revoke invite");
      setBusy(false);
    }
  }

  return (
    <li className="flex items-center justify-between rounded-md border border-dashed border-gray-200 p-3">
      <div>
        <p className="text-sm text-gray-700">{email}</p>
        <p className="text-xs text-gray-500">Invited as {role === "organizer" ? "organizer" : "member"} · pending</p>
        {error && <p className="mt-1 text-xs text-red-600">{error}</p>}
      </div>
      <button onClick={handleRevoke} disabled={busy} className="text-xs text-red-600 underline disabled:opacity-50">
        Revoke
      </button>
    </li>
  );
}
