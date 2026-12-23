import { useDialog, useToast } from "@alepha/ui";
import { useAction, useClient, useQuery, useQueryClient } from "alepha/react";
import { useAuth } from "alepha/react/auth";
import { useI18n } from "alepha/react/i18n";

import type { UserBlockController } from "../../../api/controllers/UserBlockController.ts";
import type { BlockedUser } from "../../../api/schemas/blockedUserSchema.ts";

const BLOCKED_USERS_KEY = ["blocked-users"];

export interface BlockedUsers {
  /**
   * The people the reader blocked, the latest first; undefined until read.
   */
  items?: BlockedUser[];
  busy: boolean;
  isBlocked: (userId?: string) => boolean;
  /**
   * Asks first. Resolves `true` when the person was blocked.
   */
  block: (userId: string, name: string) => Promise<boolean>;
  unblock: (userId: string, name: string) => Promise<boolean>;
}

/**
 * Whom the reader blocked, and blocking and unblocking them (#Q6166): one
 * read shared by the person's card, the direct message and the account
 * settings, so all three agree after a click in any of them.
 */
export const useBlockedUsers = (): BlockedUsers => {
  const { tr } = useI18n();
  const auth = useAuth();
  const api = useClient<UserBlockController>();
  const queries = useQueryClient();
  const dialogs = useDialog();
  const toast = useToast();

  const { data } = useQuery(
    {
      key: BLOCKED_USERS_KEY,
      enabled: !!auth.user,
      staleTime: [1, "minute"],
      handler: () => api.listBlockedUsers(),
      onError: () => {},
    },
    [api, auth.user?.id],
  );

  const write = useAction<[userId: string, blocked: boolean], void>(
    {
      handler: async (_context, userId, blocked) => {
        await (blocked
          ? api.blockUser({ params: { userId } })
          : api.unblockUser({ params: { userId } }));
        queries.invalidate(BLOCKED_USERS_KEY);
      },
    },
    [api, queries],
  );

  return {
    items: data?.items,
    busy: write.loading,
    isBlocked: (userId) =>
      !!userId && !!data?.items.some((it) => it.id === userId),
    block: async (userId, name) => {
      const confirmed = await dialogs.confirm({
        title: tr("block.confirm.title", { args: [name] }),
        description: tr("block.confirm.description"),
        confirmLabel: tr("block.action"),
        destructive: true,
      });
      if (!confirmed) return false;
      const { ok } = await write.run(userId, true);
      if (ok) toast.success(tr("block.done", { args: [name] }));
      return ok;
    },
    unblock: async (userId, name) => {
      const { ok } = await write.run(userId, false);
      if (ok) toast.success(tr("block.undone", { args: [name] }));
      return ok;
    },
  };
};
