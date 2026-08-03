"use client";

import Link from "next/link";
import { CreateOrgDialog } from "./CreateOrgDialog";
import { OrgGateBackdrop } from "./OrgGateBackdrop";

export function ForcedOrgGate({ hasClaims }: { hasClaims: boolean }) {
  return (
    <>
      <OrgGateBackdrop />
      <CreateOrgDialog open={true} forced />
      {hasClaims && (
        <Link
          href="/album"
          className="fixed bottom-4 left-1/2 z-[60] -translate-x-1/2 rounded-full bg-background/90 px-3 py-1.5 text-xs text-muted-foreground shadow-[var(--shadow-border)] underline underline-offset-2 hover:text-foreground"
        >
          Back to your album
        </Link>
      )}
    </>
  );
}
