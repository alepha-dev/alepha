import { useClient, useQuery, useQueryClient } from "alepha/react";
import { useEffect, useRef, useState } from "react";

import type { StackDeployController } from "../../../../../api/controllers/StackDeployController.ts";
import type { StackTarget } from "./stackTarget.ts";

/**
 * A stack environment's deploys, newest first, followed while one is queued
 * or running. Read by the page's header, which is there on every tab, and by
 * the Deploys tab; the two share one key, so they send one request.
 *
 * Once a deploy ends, what it changed is read again: the revision that runs
 * (`stacks`) and the services (`stack-services`).
 */
export const useStackDeployments = (target: StackTarget) => {
  const api = useClient<StackDeployController>();
  const queries = useQueryClient();
  // Whether the list on screen holds a deploy in flight: what the poll reads.
  const [polling, setPolling] = useState(false);
  const { data, loading } = useQuery(
    {
      key: ["stack-deployments", target.projectId, target.environmentId],
      keepPreviousData: true,
      // The poll, and it stops itself once nothing is in flight. `runEvery`
      // skips its ticks in a hidden tab.
      runEvery: polling ? [3, "seconds"] : undefined,
      handler: async () => await api.listStackDeployments({ params: target }),
    },
    // `runEvery` is read on each render, so `polling` stays out of the deps.
    [target.projectId, target.stackId, target.environmentId],
  );

  const items = data?.items ?? [];
  const inFlight = items.find(
    (it) => it.status === "queued" || it.status === "running",
  );
  // Set from the list on screen, not from a read's answer: a cached list whose
  // first read fails is still followed.
  if (polling !== Boolean(inFlight)) {
    setPolling(Boolean(inFlight));
  }

  // The deploy last seen in flight, with its environment: switching to another
  // stack while one runs is not that deploy ending.
  const followed = useRef<{ environmentId: string; id: string }>(undefined);
  const inFlightId = inFlight?.id;
  useEffect(() => {
    const before = followed.current;
    followed.current = inFlightId
      ? { environmentId: target.environmentId, id: inFlightId }
      : undefined;
    if (
      before &&
      before.id !== inFlightId &&
      before.environmentId === target.environmentId
    ) {
      queries.invalidate(["stacks", target.projectId]);
      queries.invalidate(["stack-services", target.projectId]);
    }
  }, [inFlightId, queries, target.environmentId, target.projectId]);

  return {
    items,
    loading,
    inFlight,
    live: data?.live,
    deployedRevisions: data?.deployedRevisions ?? [],
  };
};
