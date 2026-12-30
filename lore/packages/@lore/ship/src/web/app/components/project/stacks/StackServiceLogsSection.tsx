import { useClient, useQuery } from "alepha/react";
import { useState } from "react";

import type { StackDeployController } from "../../../../../api/controllers/StackDeployController.ts";
import StackServiceLogs from "./StackServiceLogs.tsx";
import type { StackTarget } from "./stackTarget.ts";

export interface StackServiceLogsSectionProps {
  target: StackTarget;
  service: string;
  replicas?: number;
}

/**
 * A service's last lines, asked of the machine when the section opens and
 * again on Refresh or another replica. No key: each opening is a new request,
 * since the lines have moved on.
 */
const StackServiceLogsSection = (props: StackServiceLogsSectionProps) => {
  const api = useClient<StackDeployController>();
  const [replica, setReplica] = useState<number>();
  const { data, loading, error, refetch } = useQuery(
    {
      handler: async () =>
        await api.requestStackLogs({
          params: props.target,
          body: {
            service: props.service,
            lines: LINES,
            ...(replica === undefined ? {} : { replica }),
          },
        }),
      // Said in the section itself.
      onError: () => {},
    },
    [props.target.environmentId, props.service, replica],
  );

  return (
    <StackServiceLogs
      target={props.target}
      request={loading ? undefined : data?.request}
      error={loading ? undefined : error?.message}
      replicas={props.replicas}
      replica={replica}
      onReplica={setReplica}
      onRefresh={() => void refetch()}
    />
  );
};

export default StackServiceLogsSection;

const LINES = 200;
