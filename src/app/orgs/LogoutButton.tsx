"use client";

import { useState } from "react";
import { performSignOut } from "@/lib/auth/signOutClient";

export function LogoutButton() {
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function handleClick() {
    setLoading(true);
    setError(null);
    try {
      await performSignOut();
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
