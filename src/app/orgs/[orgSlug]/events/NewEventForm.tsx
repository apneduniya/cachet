"use client";

import { useRouter } from "next/navigation";
import { useState } from "react";

export function NewEventForm({ orgSlug }: { orgSlug: string }) {
  const router = useRouter();
  const [name, setName] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    setSubmitting(true);
    setError(null);
    try {
      const res = await fetch("/api/events", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ name, orgSlug }),
      });
      let body: { event?: { id: string }; error?: string };
      try {
        body = await res.json();
      } catch {
        throw new Error(`Server returned an unreadable response (status ${res.status}). Please try again.`);
      }
      if (!res.ok || !body.event) {
        throw new Error(body.error ?? "Failed to create event");
      }
      router.push(`/orgs/${orgSlug}/events/${body.event.id}`);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to create event");
      setSubmitting(false);
    }
  }

  return (
    <form onSubmit={handleSubmit} className="flex gap-2">
      <input
        required
        placeholder="Event name (e.g. HackSprint 2026)"
        value={name}
        onChange={(e) => setName(e.target.value)}
        className="flex-1 rounded-md border border-gray-300 px-3 py-2 text-sm"
      />
      <button
        type="submit"
        disabled={submitting}
        className="rounded-md bg-gray-900 px-3 py-2 text-sm font-medium text-white disabled:opacity-50"
      >
        Create
      </button>
      {error && <p className="text-sm text-red-600">{error}</p>}
    </form>
  );
}
