import type { MyIdentityController } from "alepha/api/users";
import { useClient } from "alepha/react";
import { useAuth } from "alepha/react/auth";
import { useEffect, useState } from "react";

import { AccountPasswordDialog } from "./AccountPasswordDialog.tsx";

/**
 * The client half of {@link AccountPasswordGuard}: reads the signed-in
 * user's sign-in methods and, while their password is marked temporary,
 * shows the change-password dialog with no way to dismiss it.
 */
export const AccountPasswordGuardSignedIn = () => {
  const { user } = useAuth();
  const api = useClient<MyIdentityController>();
  // The id of the user whose password is marked, not a bare boolean: a
  // mark read for one account must not carry over to the next sign-in.
  const [markedFor, setMarkedFor] = useState<string>();
  const userId = user?.id;
  const required = !!userId && markedFor === userId;

  useEffect(() => {
    if (!userId) return;
    let cancelled = false;
    api
      .listMyIdentities()
      .then((identities) => {
        if (cancelled) return;
        const marked = identities.some(
          (identity) =>
            identity.provider === "credentials" &&
            identity.mustChangePassword === true,
        );
        setMarkedFor(marked ? userId : undefined);
      })
      .catch(() => {
        // Not fatal: without the list there is no mark to enforce.
      });
    return () => {
      cancelled = true;
    };
  }, [userId, api]);

  if (!required) return null;

  return (
    <AccountPasswordDialog
      open
      required
      hasPassword
      onOpenChange={() => {}}
      onDone={() => setMarkedFor(undefined)}
    />
  );
};
