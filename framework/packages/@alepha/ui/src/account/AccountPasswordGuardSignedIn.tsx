import type { MyIdentityController } from "alepha/api/users";
import { useClient, useQuery } from "alepha/react";
import { useAuth } from "alepha/react/auth";
import { useState } from "react";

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

  useQuery(
    {
      enabled: Boolean(userId),
      handler: async ({ signal }) => {
        const identities = await api.listMyIdentities(
          {},
          { request: { signal } },
        );
        const marked = identities.some(
          (identity) =>
            identity.provider === "credentials" &&
            identity.mustChangePassword === true,
        );
        return { userId: userId!, marked };
      },
      onSuccess: (res) => {
        setMarkedFor(res.marked ? res.userId : undefined);
      },
      // Not fatal: without the list there is no mark to enforce.
      onError: () => {},
    },
    [userId, api],
  );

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
