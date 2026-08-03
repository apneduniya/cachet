"use client";

import { useState } from "react";
import Link from "next/link";
import { Building2, Plus } from "lucide-react";
import { Button } from "@/components/ui/button";
import { LogoutButton } from "./LogoutButton";
import { CreateOrgDialog } from "./CreateOrgDialog";

export interface OrgSummary {
  id: string;
  name: string;
  slug: string;
  role: "organizer" | "member";
}

export function OrgPicker({ orgs }: { orgs: OrgSummary[] }) {
  const [dialogOpen, setDialogOpen] = useState(false);

  return (
    <main className="mx-auto flex max-w-2xl flex-col px-4 py-10">
      <div className="flex items-start justify-between gap-4">
        <div>
          <h1 className="font-heading text-2xl font-medium">Your organizations</h1>
          <p className="mt-1 text-sm text-muted-foreground">Pick one to continue, or create a new one.</p>
        </div>
        <LogoutButton />
      </div>

      <Button className="mt-6 w-fit" onClick={() => setDialogOpen(true)}>
        <Plus data-icon="inline-start" />
        Create organization
      </Button>

      <ul className="mt-6 flex flex-col gap-2">
        {orgs.map((org) => (
          <li key={org.id}>
            <Link
              href={`/orgs/${org.slug}/events`}
              className="flex items-center gap-3 rounded-xl px-4 py-3 ring-1 ring-foreground/10 transition-colors hover:bg-muted"
            >
              <span className="flex size-9 shrink-0 items-center justify-center rounded-lg bg-muted text-muted-foreground">
                <Building2 className="size-4" />
              </span>
              <span className="flex flex-col">
                <span className="text-sm font-medium">{org.name}</span>
                <span className="text-xs text-muted-foreground">
                  {org.role === "organizer" ? "Organizer" : "Member"}
                </span>
              </span>
            </Link>
          </li>
        ))}
      </ul>

      <CreateOrgDialog open={dialogOpen} onOpenChange={setDialogOpen} />
    </main>
  );
}
