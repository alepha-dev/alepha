import { Card, CardContent } from "@alepha/ui";
import { AccountPage } from "@alepha/ui/account";
import { useQuery } from "alepha/react";
import { useI18n } from "alepha/react/i18n";

import type { I18n } from "../../services/I18n.ts";
import MachineIngressForm from "./MachineIngressForm.tsx";
import { useMachine } from "./useMachine.ts";

/**
 * A machine's Ingress tab (#Q5091): how its apps are reached, a Cloudflare
 * tunnel through an account serving `ingress`, Caddy with ACME
 * certificates, or none, and what the machine last reported of it. Saved
 * with `setMachineIngress`, which the machine applies from its next config
 * frame; a lent machine reads it only.
 */
const MachineIngress = () => {
  const { tr } = useI18n<I18n, "en">();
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
  const ingress = query.data;
  return (
    <AccountPage variant="form" className="max-w-3xl gap-4">
      <MachineIngressForm
        key={ingress.accountId ?? ""}
        ingress={ingress}
        canEdit={machine.can.update}
        onSaved={() => query.refetch()}
      />
      {ingress.reported && (
        <Card>
          <CardContent className="flex flex-col gap-2">
            <h3 className="text-sm font-semibold">
              {tr("machine.ingress.reported")}
            </h3>
            <pre className="bg-background overflow-x-auto rounded-md border p-3 font-mono text-xs">
              {JSON.stringify(ingress.reported, null, 2)}
            </pre>
          </CardContent>
        </Card>
      )}
    </AccountPage>
  );
};

export default MachineIngress;
