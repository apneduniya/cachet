"use client";

import { useRouter } from "next/navigation";
import { useState } from "react";

interface Props {
  orgSlug: string;
  userId: string;
  email: string;
  role: "member" | "organizer";
  isSelf: boolean;
  canManage: boolean;
}

export function MemberRow({ orgSlug, userId, email, role, isSelf, canManage }: Props) {
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function handleRoleChange(newRole: "member" | "organizer") {
    setBusy(true);
    setError(null);
    try {
      const res = await fetch(`/api/orgs/${orgSlug}/members/${userId}`, {
        method: "PATCH",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ role: newRole }),
      });
      const body = (await res.json().catch(() => ({}))) as { error?: string };
      if (!res.ok) throw new Error(body.error ?? "Failed to update role");
      router.refresh();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to update role");
    } finally {
      setBusy(false);
    }
  }

  async function handleRemove() {
    setBusy(true);
    setError(null);
    try {
      const res = await fetch(`/api/orgs/${orgSlug}/members/${userId}`, { method: "DELETE" });
      const body = (await res.json().catch(() => ({}))) as { error?: string };
      if (!res.ok) throw new Error(body.error ?? "Failed to remove member");
      router.refresh();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to remove member");
      setBusy(false);
    }
  }

  return (
    <li className="flex items-center justify-between rounded-md border border-gray-200 p-3">
      <div>
        <p className="text-sm font-medium text-gray-900">
          {email} {isSelf && <span className="text-gray-500">(you)</span>}
        </p>
        <p className="text-xs text-gray-500">{role === "organizer" ? "Organizer" : "Member"}</p>
        {error && <p className="mt-1 text-xs text-red-600">{error}</p>}
      </div>
      {canManage && (
        <div className="flex items-center gap-3">
          {role === "member" ? (
            <button
              onClick={() => handleRoleChange("organizer")}
              disabled={busy}
              className="text-xs text-gray-700 underline disabled:opacity-50"
            >
              Make organizer
            </button>
          ) : (
            <button
              onClick={() => handleRoleChange("member")}
              disabled={busy}
              className="text-xs text-gray-700 underline disabled:opacity-50"
            >
              Make member
            </button>
          )}
          <button onClick={handleRemove} disabled={busy} className="text-xs text-red-600 underline disabled:opacity-50">
            Remove
          </button>
        </div>
      )}
    </li>
  );
}
