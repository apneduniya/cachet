"use client";

/**
 * Full navigation, not router.push -- guarantees no stale client-side RSC
 * cache of an organizer/dashboard page lingers after logout. `next` (when
 * given) round-trips through /login's own next-param handling, so signing
 * out from e.g. an invite-mismatch card can land the right person back on
 * that same page after they log back in.
 */
export async function performSignOut(next?: string): Promise<void> {
  const res = await fetch("/api/auth/logout", { method: "POST" });
  if (!res.ok) throw new Error(`Log out failed (status ${res.status}). Please try again.`);
  window.location.href = next ? `/login?next=${encodeURIComponent(next)}` : "/login";
}
