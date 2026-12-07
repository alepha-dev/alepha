import { Toaster, TooltipProvider, DialogProvider } from "@alepha/ui";
import { AccountPasswordGuard } from "@alepha/ui/account";
import { ActionErrorToaster, NavigationProgress } from "@alepha/ui/shell";
import { useInject } from "alepha/react";
import { useI18n } from "alepha/react/i18n";
import { NestedView } from "alepha/react/router";
import { ColorScheme } from "alepha/react/ui";
import { useEffect } from "react";

import { ShellExtensionRegistry } from "../registries/ShellExtensionRegistry.ts";
import Spotlight from "./shared/spotlight/Spotlight.tsx";

const Layout = () => {
  const { lang } = useI18n();
  const overlays = useInject(ShellExtensionRegistry).overlays();

  // Keep <html lang> in sync with the active locale (driven by the URL prefix).
  useEffect(() => {
    document.documentElement.lang = lang;
  }, [lang]);

  return (
    <TooltipProvider>
      <DialogProvider>
        <ColorScheme />
        {/* Mounted here rather than in `AppShell`, which is where it used to
            live and only ever covered navigations that both started and ended
            inside a project. The bar is driven by router events, so it can
            only draw for a transition it is already mounted for: leaving the
            landing page had no bar because the landing page has no shell, and
            arriving at a project had none either because the shell that owned
            the bar was itself part of the page being committed. At the root of
            the layout it outlives every transition the app can make.
            `ProjectView` passes `progress={false}` so there is exactly one. */}
        <NavigationProgress />
        {/* The page. The assistant floats over it (#Q4269), an overlay
            below, so nothing docks beside it and the row needs no slot. */}
        <div className="flex h-svh overflow-hidden">
          <div className="flex min-w-0 flex-1 flex-col overflow-hidden">
            <NestedView />
          </div>
        </div>
        {/* What the app adds at the root (`ShellExtensionRegistry`), mounted
            once so it outlives every page. Core adds one, the member feed. */}
        {overlays.map((entry) => (
          <entry.component key={entry.key} />
        ))}
        {/* App-wide so ⌘K works from any page, not just the ones that
            happen to render a header. */}
        <Spotlight />
        <Toaster />
        {/* The one listener that turns a failed `useAction`, `useQuery`,
            `useForm` or table load into a toast, on every page. Lore had
            none: `ProjectView`'s `AppShell` is `embedded`, and an embedded
            shell mounts no toaster of its own, so a managed request failed
            in silence even inside a project, and everywhere else
            (`/new-project`, the landing page) too. A call site
            that shows its own error passes `onError`, which marks the
            failure handled and keeps it out of here. `/admin` is not under
            this layout: its `NavShell` mounts its own. */}
        <ActionErrorToaster />
        {/* A temporary password an admin set ("Require a new password at
            next sign-in") is replaced before Lore is used. Here, at the root:
            a project's `AppShell` is embedded and mounts none, and `/admin`'s
            `NavShell` mounts its own. */}
        <AccountPasswordGuard />
      </DialogProvider>
    </TooltipProvider>
  );
};

export default Layout;
