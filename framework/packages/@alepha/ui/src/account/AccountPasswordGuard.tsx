import { useSyncExternalStore } from "react";

import { AccountPasswordGuardSignedIn } from "./AccountPasswordGuardSignedIn.tsx";

/**
 * Makes a signed-in user replace a temporary password before using the app.
 *
 * An admin who sets a password with "Require a new password at next sign-in"
 * marks it temporary. A non-embedded `AppShell` already mounts it; an app
 * with no such shell mounts it once in its signed-in layout: it reads the
 * mark from the user's own sign-in methods and, while it is set, shows the
 * change-password dialog with no way to dismiss it. Changing the password
 * clears the mark on the server, and the dialog goes.
 *
 * It renders nothing for a visitor, for an account without a password, and
 * when the identities cannot be read: a failed check must not lock anyone
 * out. Nor on the server: it reads the signed-in user only once hydrated, so
 * a shell that mounts it does not make every page it draws personal to the
 * page cache.
 *
 * ```tsx
 * <SidebarProvider>
 *   <AppSidebar />
 *   <SidebarInset>{children}</SidebarInset>
 *   <AccountPasswordGuard />
 * </SidebarProvider>
 * ```
 */
export const AccountPasswordGuard = () => {
  const hydrated = useSyncExternalStore(
    subscribeNothing,
    () => true,
    () => false,
  );
  return hydrated ? <AccountPasswordGuardSignedIn /> : null;
};

const subscribeNothing = () => () => {};
