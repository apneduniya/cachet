"use client";

import { useState, type FormEvent } from "react";
import { useRouter } from "next/navigation";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { performSignOut } from "@/lib/auth/signOutClient";

export function CreateOrgDialog({
  open,
  onOpenChange = () => {},
  forced = false,
}: {
  open: boolean;
  onOpenChange?: (open: boolean) => void;
  /**
   * No Cancel button, no close ("X") button, no Escape/backdrop dismissal --
   * the only way past this screen is to successfully create an org. The one
   * deliberate escape valve is Sign out, kept visible even alongside the
   * 24h-creation-cap error, so a rate-capped user isn't permanently stuck
   * (see docs/live-testing.md's forced-gate scenarios once written).
   */
  forced?: boolean;
}) {
  const router = useRouter();
  const [name, setName] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [signingOut, setSigningOut] = useState(false);

  // Everything forced mode changes about this dialog, in one place: no
  // dismissal path (pointer, backdrop, close button) and copy/footer that
  // point at the one way out (create an org, or sign out).
  const forcedModeConfig = forced
    ? {
        onOpenChange: () => {},
        disablePointerDismissal: true,
        showCloseButton: false,
        overlayClassName: "backdrop-blur-md",
        description: "You need an organization before you can continue. You can invite members and rename it later.",
      }
    : {
        onOpenChange,
        disablePointerDismissal: false,
        showCloseButton: true,
        overlayClassName: undefined,
        description: "You can invite members and rename it later.",
      };

  async function handleSubmit(e: FormEvent) {
    e.preventDefault();
    setSubmitting(true);
    setError(null);
    try {
      const res = await fetch("/api/orgs", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ name }),
      });
      let body: { organization?: { slug: string }; error?: string };
      try {
        body = await res.json();
      } catch {
        throw new Error(`Server returned an unreadable response (status ${res.status}). Please try again.`);
      }
      if (!res.ok || !body.organization) {
        throw new Error(body.error ?? "Failed to create organization");
      }
      setName("");
      onOpenChange(false);
      router.push(`/orgs/${body.organization.slug}/events`);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to create organization");
      setSubmitting(false);
    }
  }

  async function handleSignOut() {
    setSigningOut(true);
    try {
      await performSignOut();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Log out failed. Please try again.");
      setSigningOut(false);
    }
  }

  return (
    <Dialog
      open={open}
      onOpenChange={forcedModeConfig.onOpenChange}
      disablePointerDismissal={forcedModeConfig.disablePointerDismissal}
    >
      <DialogContent
        showCloseButton={forcedModeConfig.showCloseButton}
        overlayClassName={forcedModeConfig.overlayClassName}
      >
        <DialogHeader>
          <DialogTitle>Create organization</DialogTitle>
          <DialogDescription>{forcedModeConfig.description}</DialogDescription>
        </DialogHeader>
        <form onSubmit={handleSubmit} className="flex flex-col gap-1.5">
          <Label htmlFor="org-name">Organization name</Label>
          <Input
            id="org-name"
            autoFocus
            required
            placeholder="e.g. GDG TIU"
            value={name}
            onChange={(e) => setName(e.target.value)}
          />
          {error && <p className="text-sm text-destructive">{error}</p>}
          <DialogFooter className="mt-4">
            {forced ? (
              <Button variant="outline" type="button" onClick={handleSignOut} disabled={signingOut}>
                {signingOut ? "Signing out…" : "Sign out"}
              </Button>
            ) : (
              <Button variant="outline" type="button" onClick={() => onOpenChange(false)}>
                Cancel
              </Button>
            )}
            <Button type="submit" disabled={submitting}>
              {submitting ? "Creating…" : "Create"}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
