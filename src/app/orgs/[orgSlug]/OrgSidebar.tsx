"use client";

import { useState, type ReactNode } from "react";
import Link from "next/link";
import { usePathname } from "next/navigation";
import {
  CalendarDays,
  Check,
  ChevronsUpDown,
  CreditCard,
  LogOut,
  Plus,
  Settings,
  ShieldCheck,
  Users,
  type LucideIcon,
} from "lucide-react";
import {
  Sidebar,
  SidebarContent,
  SidebarFooter,
  SidebarGroup,
  SidebarGroupContent,
  SidebarGroupLabel,
  SidebarHeader,
  SidebarInset,
  SidebarMenu,
  SidebarMenuBadge,
  SidebarMenuButton,
  SidebarMenuItem,
  SidebarProvider,
  SidebarTrigger,
} from "@/components/ui/sidebar";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuGroup,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { CreateOrgDialog } from "../CreateOrgDialog";
import { performSignOut } from "@/lib/auth/signOutClient";

type OrgSummary = { id: string; name: string; slug: string; role: "organizer" | "member" };

const COMING_SOON: { icon: LucideIcon; label: string }[] = [
  { icon: Settings, label: "Settings" },
  { icon: CreditCard, label: "Billing" },
  { icon: ShieldCheck, label: "Verification logs" },
];

function initialsOf(name: string) {
  return name
    .split(" ")
    .filter(Boolean)
    .slice(0, 2)
    .map((part) => part[0]!.toUpperCase())
    .join("");
}

export function OrgSidebar({
  orgs,
  currentOrgSlug,
  user,
  children,
}: {
  orgs: OrgSummary[];
  currentOrgSlug: string;
  user: { name: string; email: string };
  children: ReactNode;
}) {
  const [dialogOpen, setDialogOpen] = useState(false);
  const [signingOut, setSigningOut] = useState(false);
  const [signOutError, setSignOutError] = useState<string | null>(null);
  const pathname = usePathname();
  const currentOrg = orgs.find((o) => o.slug === currentOrgSlug) ?? orgs[0];
  const sectionTitle = pathname.endsWith("/members") ? "Members" : "Events";

  async function handleSignOut() {
    setSigningOut(true);
    setSignOutError(null);
    try {
      await performSignOut();
    } catch (err) {
      setSignOutError(err instanceof Error ? err.message : "Sign out failed. Please try again.");
      setSigningOut(false);
    }
  }

  return (
    <SidebarProvider>
      <Sidebar>
        <SidebarHeader className="flex-row items-center gap-2 border-b border-sidebar-border px-4 py-3.5">
          <span className="flex size-6 shrink-0 items-center justify-center rounded-md bg-primary text-xs font-semibold text-primary-foreground">
            C
          </span>
          <span className="font-heading text-sm font-semibold tracking-tight">Cachet</span>
        </SidebarHeader>

        <SidebarContent>
          <SidebarGroup>
            <SidebarGroupLabel>Workspace</SidebarGroupLabel>
            <SidebarGroupContent>
              <SidebarMenu>
                <SidebarMenuItem>
                  <SidebarMenuButton
                    isActive={sectionTitle === "Events"}
                    render={<Link href={`/orgs/${currentOrgSlug}/events`} />}
                  >
                    <CalendarDays />
                    <span>Events</span>
                  </SidebarMenuButton>
                </SidebarMenuItem>
                <SidebarMenuItem>
                  <SidebarMenuButton
                    isActive={sectionTitle === "Members"}
                    render={<Link href={`/orgs/${currentOrgSlug}/members`} />}
                  >
                    <Users />
                    <span>Members</span>
                  </SidebarMenuButton>
                </SidebarMenuItem>
              </SidebarMenu>
            </SidebarGroupContent>
          </SidebarGroup>

          <SidebarGroup>
            <SidebarGroupLabel>Coming soon</SidebarGroupLabel>
            <SidebarGroupContent>
              <SidebarMenu>
                {COMING_SOON.map(({ icon: Icon, label }) => (
                  <SidebarMenuItem key={label}>
                    <SidebarMenuButton disabled className="cursor-default opacity-40">
                      <Icon />
                      <span>{label}</span>
                      <SidebarMenuBadge className="static ml-auto rounded-full bg-sidebar-accent px-1.5 py-0.5 text-[10px] font-medium tracking-wide uppercase">
                        Soon
                      </SidebarMenuBadge>
                    </SidebarMenuButton>
                  </SidebarMenuItem>
                ))}
              </SidebarMenu>
            </SidebarGroupContent>
          </SidebarGroup>
        </SidebarContent>

        <SidebarFooter className="border-t border-sidebar-border p-3">
          <DropdownMenu>
            <DropdownMenuTrigger
              render={
                <SidebarMenuButton size="lg" className="data-popup-open:bg-sidebar-accent" />
              }
            >
              <span className="flex size-7 shrink-0 items-center justify-center rounded-full bg-sidebar-primary text-xs font-semibold text-sidebar-primary-foreground">
                {initialsOf(user.name)}
              </span>
              <span className="flex min-w-0 flex-1 flex-col">
                <span className="truncate text-sm font-medium">{user.name}</span>
                <span className="truncate text-xs text-sidebar-foreground/60">{currentOrg?.name}</span>
              </span>
              <ChevronsUpDown className="size-3.5 shrink-0 text-sidebar-foreground/50" />
            </DropdownMenuTrigger>
            <DropdownMenuContent align="start" side="top" className="w-64">
              <div className="flex flex-col px-1.5 py-1">
                <span className="text-sm font-medium">{user.name}</span>
                <span className="text-xs text-muted-foreground">{user.email}</span>
              </div>
              <DropdownMenuSeparator />
              <DropdownMenuGroup>
                <DropdownMenuLabel>Organization</DropdownMenuLabel>
                {orgs.map((org) => (
                  <DropdownMenuItem key={org.id} render={<Link href={`/orgs/${org.slug}/events`} />}>
                    <span className="flex-1">{org.name}</span>
                    {org.slug === currentOrgSlug && <Check className="size-4 shrink-0" />}
                  </DropdownMenuItem>
                ))}
                <DropdownMenuItem onClick={() => setDialogOpen(true)}>
                  <Plus />
                  Create organization
                </DropdownMenuItem>
              </DropdownMenuGroup>
              <DropdownMenuSeparator />
              <DropdownMenuItem disabled className="opacity-40">
                <Settings />
                <span className="flex-1">Account settings</span>
                <span className="rounded-full bg-muted px-1.5 py-0.5 text-[10px] font-medium tracking-wide uppercase">
                  Soon
                </span>
              </DropdownMenuItem>
              <DropdownMenuItem
                variant="destructive"
                disabled={signingOut}
                closeOnClick={false}
                onClick={handleSignOut}
              >
                <LogOut />
                {signingOut ? "Signing out…" : "Sign out"}
              </DropdownMenuItem>
              {signOutError && (
                <p className="px-1.5 pt-1 text-xs text-destructive">{signOutError}</p>
              )}
            </DropdownMenuContent>
          </DropdownMenu>
        </SidebarFooter>
      </Sidebar>

      <SidebarInset>
        <div className="flex items-center gap-3 border-b border-border px-3 py-2.5 md:hidden">
          <SidebarTrigger />
          <span className="flex-1 truncate text-sm font-medium text-muted-foreground">{sectionTitle}</span>
        </div>
        {children}
      </SidebarInset>

      <CreateOrgDialog open={dialogOpen} onOpenChange={setDialogOpen} />
    </SidebarProvider>
  );
}
