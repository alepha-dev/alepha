import { useClient, useQuery } from "alepha/react";
import { useAuth } from "alepha/react/auth";

import type { LoreAiStatusController } from "../../assistant/LoreAiStatusController.ts";

/**
 * Whether the assistant answers on this copy, for the signed-in reader
 * (`aiAssistantStatus`). `enabled` is `false` while loading, signed out or
 * on error: the assistant shows only once the server said yes, and a failure
 * stays quiet, since a missing button is the whole answer.
 *
 * `allowed` says whether THIS reader may talk to it (#Q4783): `false` for a
 * reader without `ai:chat`, whose button stays, off, saying why.
 */
export const useAssistantStatus = (): {
  enabled: boolean;
  allowed: boolean;
} => {
  const auth = useAuth();
  const status = useAssistantStatusQuery();
  const enabled = !!auth.user && status.data?.enabled === true;
  return { enabled, allowed: enabled && status.data?.allowed === true };
};

/**
 * One `aiAssistantStatus` read, shared by the button and the panel.
 */
const useAssistantStatusQuery = () => {
  const auth = useAuth();
  const api = useClient<LoreAiStatusController>();
  return useQuery(
    {
      key: ["ai-assistant-status"],
      handler: () => api.aiAssistantStatus(),
      enabled: !!auth.user,
      onError: () => {},
    },
    [api, auth.user?.id],
  );
};
