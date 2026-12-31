import { useClient, useQuery } from "alepha/react";

import type { AgentHostController } from "../../../api/controllers/AgentHostController.ts";

/**
 * What a run takes when it names nothing (#Q4636, #Q4637): the project's
 * default Agent host and default agent account, and the accounts a run may
 * pick, revoked ones left out.
 *
 * `accounts` is `undefined` while the list is read, and when the reader may
 * not read it (`account:read`): the run dialog then offers no account
 * and says nothing about one, and the server takes the default. A failed
 * read is quiet for that reason.
 */
export const useAgentRunDefaults = (
  projectId: number | undefined,
  enabled: boolean,
) => {
  const accountsApi = useClient<AgentHostController>();
  const hostsApi = useClient<AgentHostController>();
  const on = enabled && projectId !== undefined;

  const accounts = useQuery(
    {
      enabled: on,
      key: ["project-agent-accounts", projectId],
      handler: () =>
        accountsApi.listAgentAccounts({
          params: { projectId: projectId as number },
        }),
      onError: () => {},
    },
    [accountsApi, projectId, on],
  );
  const hosts = useQuery(
    {
      enabled: on,
      key: ["project-agent-hosts", projectId],
      handler: () =>
        hostsApi.listProjectAgentHosts({
          params: { projectId: projectId as number },
        }),
      onError: () => {},
    },
    [hostsApi, projectId, on],
  );

  const usable = accounts.data?.items?.filter((it) => !it.revokedAt);
  return {
    accounts: usable,
    hosts: hosts.data?.items,
    defaultAccount: usable?.find((it) => it.isDefault)?.name,
    /**
     * The host-signed-in agent the project defaults to (#Q4914), in place
     * of a default account.
     */
    defaultAgent: accounts.data?.defaultAgent,
    defaultHost: hosts.data?.items?.find((it) => it.default)?.slug,
    /**
     * The machines a run or a session that names none may go to (#E274):
     * the Auto and Spare ones.
     */
    pool: hosts.data?.items?.filter((it) => it.newRuns !== "named"),
    loading: accounts.loading || hosts.loading,
  };
};
