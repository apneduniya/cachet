"use client";

import { useState } from "react";

export function LogoutButton() {
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function handleClick() {
    setLoading(true);
    setError(null);
    try {
      const res = await fetch("/api/auth/logout", { method: "POST" });
      if (!res.ok) throw new Error(`Log out failed (status ${res.status}). Please try again.`);
      // Full navigation, not router.push -- guarantees no stale client-side
      // RSC cache of this organizer page lingers after logout, which matters
      // more here than on a typical navigation given the audience.
      window.location.href = "/login";
    } catch (err) {
      // Deliberately NOT navigating away on failure: if the request didn't
      // reach the server, the session cookie is still valid server-side --
      // silently treating this as "logged out" on a shared machine would be
      // actively wrong.
      setError(err instanceof Error ? err.message : "Log out failed. Please try again.");
      setLoading(false);
    }
  }

  return (
    <div className="flex flex-col items-end gap-1">
      <button
        onClick={handleClick}
        disabled={loading}
        className="text-sm text-gray-500 underline hover:text-gray-900 disabled:opacity-50"
      >
        {loading ? "Logging out…" : "Log out"}
      </button>
      {error && <p className="text-xs text-red-600">{error}</p>}
    </div>
  );
}
