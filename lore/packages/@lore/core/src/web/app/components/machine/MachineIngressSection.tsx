import { useQuery } from "alepha/react";

import MachineIngressForm from "./MachineIngressForm.tsx";
import { useMachine } from "./useMachine.ts";

/**
 * A machine's ingress, a section of its Settings tab (#Q5091, #Q5213,
 * #Q5299): how its apps are reached, a Cloudflare tunnel through an account
 * serving `ingress`, Caddy with ACME certificates, or none, and what the
 * machine last reported of it. Saved with `setMachineIngress`, which the
 * machine applies from its next config frame; a lent machine reads it only.
 */
const MachineIngressSection = () => {
  const { api, project, slug, machine } = useMachine();
  const query = useQuery(
    {
      enabled: Boolean(project && slug),
      key: ["project-machine-ingress", project?.id, slug],
      handler: async () =>
        project
          ? await api.getMachineIngress({
              params: { projectId: project.id, machine: slug },
            })
          : undefined,
    },
    [api, project?.id, slug],
  );
  if (!machine || !query.data) {
    return null;
  }
  return (
    <MachineIngressForm
      key={query.data.accountId ?? ""}
      ingress={query.data}
      canEdit={machine.can.update}
      onSaved={() => query.refetch()}
    />
  );
};

export default MachineIngressSection;
