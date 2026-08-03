import { Skeleton } from "@/components/ui/skeleton";

/**
 * Purely decorative -- a static mimic of the real org dashboard shell
 * (OrgSidebar + content), shown blurred behind the forced create-org dialog
 * so the screen doesn't read as blank while gating the user. No data, no
 * session dependency, no interactivity: aria-hidden since a screen reader
 * has nothing real to announce here, and the dialog's own overlay physically
 * covers the whole viewport so pointer interaction never reaches this layer.
 */
export function OrgGateBackdrop() {
  return (
    <div aria-hidden="true" className="flex h-dvh w-full">
      <div className="hidden w-64 shrink-0 flex-col gap-4 border-r border-sidebar-border bg-sidebar p-3 md:flex">
        <Skeleton className="h-6 w-24" />
        <div className="flex flex-col gap-2">
          <Skeleton className="h-8 w-full" />
          <Skeleton className="h-8 w-full" />
        </div>
        <div className="mt-auto flex flex-col gap-2">
          <Skeleton className="h-9 w-full" />
        </div>
      </div>
      <div className="flex flex-1 flex-col gap-4 p-8">
        <Skeleton className="h-7 w-48" />
        <Skeleton className="h-4 w-72" />
        <div className="mt-4 flex flex-col gap-3">
          <Skeleton className="h-16 w-full max-w-2xl" />
          <Skeleton className="h-16 w-full max-w-2xl" />
          <Skeleton className="h-16 w-full max-w-2xl" />
        </div>
      </div>
    </div>
  );
}
