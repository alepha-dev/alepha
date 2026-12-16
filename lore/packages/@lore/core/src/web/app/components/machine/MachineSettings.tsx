import { AccountPage } from "@alepha/ui/account";
import { useI18n } from "alepha/react/i18n";

import type { I18n } from "../../services/I18n.ts";
import MachineAlertsCard from "./MachineAlertsCard.tsx";
import MachineConfigCard from "./MachineConfigCard.tsx";
import MachineIngressCard from "./MachineIngressCard.tsx";
import MachineLendingCard from "./MachineLendingCard.tsx";
import MachineRenameCard from "./MachineRenameCard.tsx";
import { useMachine } from "./useMachine.ts";

/**
 * A machine's Settings tab (#Q5091): its name, the configuration Lore
 * holds for it, its resource alerts (#Q5289), its ingress (a tab of its own until #Q5213), and the
 * projects it is lent to. A lent machine is read
 * here and managed from its home project: the API's `can` says which.
 * Enrolment, upgrade and delete stay on Settings > Machines.
 */
const MachineSettings = () => {
  const { tr } = useI18n<I18n, "en">();
  const { machine } = useMachine();
  if (!machine) {
    return null;
  }
  return (
    <AccountPage variant="form" className="max-w-3xl gap-4">
      {!machine.home && (
        <p className="text-muted-foreground text-sm">
          {tr("machine.readOnly")}
        </p>
      )}
      <MachineRenameCard key={`rename-${machine.slug}`} machine={machine} />
      <MachineConfigCard
        key={`config-${machine.configRevision ?? 0}`}
        machine={machine}
      />
      <MachineAlertsCard
        key={`alerts-${machine.alertDiskPercent ?? ""}-${machine.alertMemoryPercent ?? ""}`}
        machine={machine}
      />
      <MachineIngressCard />
      <MachineLendingCard machine={machine} />
    </AccountPage>
  );
};

export default MachineSettings;
