import { useClient, useQuery } from "alepha/react";

import type { StackVariableController } from "../../../../../api/controllers/StackVariableController.ts";
import type { StackTarget } from "./stackTarget.ts";
import { useStackServices } from "./useStackServices.ts";

/**
 * A stack environment's variables, without their values, and the ones its
 * next deploy lacks: what the NEWEST revision requires and nobody set, which
 * is what the server refuses a deploy for.
 *
 * Keyed `["stack-variables", projectId, environmentId]`, and shared by the
 * page's header and the Variables tab.
 */
export const useStackVariables = (target: StackTarget) => {
  const api = useClient<StackVariableController>();
  const services = useStackServices(target);
  const variables = useQuery(
    {
      key: ["stack-variables", target.projectId, target.environmentId],
      keepPreviousData: true,
      handler: async () => await api.listStackVariables({ params: target }),
    },
    [target.projectId, target.stackId, target.environmentId],
  );

  const items = variables.data?.items;
  const used = services.data?.newestVariables ?? [];
  const set = new Set(items?.map((it) => it.key));
  return {
    items,
    loading: variables.loading,
    /** Every variable the newest revision reads, with the services that do. */
    used,
    /** None until both reads have answered: nobody knows before that. */
    missing: items ? used.filter((it) => it.required && !set.has(it.name)) : [],
  };
};
