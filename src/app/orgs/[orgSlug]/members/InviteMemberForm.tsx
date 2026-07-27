"use client";

import { useRouter } from "next/navigation";
import { useState } from "react";

export function InviteMemberForm({ orgSlug }: { orgSlug: string }) {
  const router = useRouter();
  const [email, setEmail] = useState("");
  const [role, setRole] = useState<"member" | "organizer">("member");
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [sent, setSent] = useState(false);

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    setSubmitting(true);
    setError(null);
    setSent(false);
    try {
      const res = await fetch(`/api/orgs/${orgSlug}/invites`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ email, role }),
      });
      let body: { error?: string };
      try {
        body = await res.json();
      } catch {
        throw new Error(`Server returned an unreadable response (status ${res.status}). Please try again.`);
      }
      if (!res.ok) throw new Error(body.error ?? "Failed to send invite");
      setEmail("");
      setSent(true);
      router.refresh();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to send invite");
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <form onSubmit={handleSubmit} className="flex gap-2">
      <input
        required
        type="email"
        placeholder="Email to invite"
        value={email}
        onChange={(e) => {
          setEmail(e.target.value);
          setSent(false);
        }}
        className="flex-1 rounded-md border border-gray-300 px-3 py-2 text-sm"
      />
      <select
        value={role}
        onChange={(e) => setRole(e.target.value === "organizer" ? "organizer" : "member")}
        className="rounded-md border border-gray-300 px-2 py-2 text-sm"
      >
        <option value="member">Member</option>
        <option value="organizer">Organizer</option>
      </select>
      <button
        type="submit"
        disabled={submitting}
        className="rounded-md bg-gray-900 px-3 py-2 text-sm font-medium text-white disabled:opacity-50"
      >
        Invite
      </button>
      {error && <p className="text-sm text-red-600">{error}</p>}
      {sent && !error && <p className="text-sm text-green-700">Invite sent.</p>}
    </form>
  );
}
