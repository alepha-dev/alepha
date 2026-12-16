import { Alert } from "@alepha/ui";
import { useI18n } from "alepha/react/i18n";

import type { I18n } from "../../services/I18n.ts";
import ProjectSettingsBody from "../project/settings/ProjectSettingsBody.tsx";
import MachineAdvancedSection from "./MachineAdvancedSection.tsx";
import MachineAlertsSection from "./MachineAlertsSection.tsx";
import {
  MACHINE_CONFIG_SECTIONS,
  sectionInitialValues,
} from "./machineConfigFields.ts";
import MachineConfigSection from "./MachineConfigSection.tsx";
import MachineDangerSection from "./MachineDangerSection.tsx";
import MachineGeneralSection from "./MachineGeneralSection.tsx";
import MachineIngressSection from "./MachineIngressSection.tsx";
import MachineSharingSection from "./MachineSharingSection.tsx";
import MachineStatusSection from "./MachineStatusSection.tsx";
import { useMachine } from "./useMachine.ts";

/**
 * A machine's Settings tab (#Q5091), built from the settings kit like the
 * project's own settings (#Q5299): General, the configuration's Status,
 * one section per module (Runners, Metrics, Apps) with typed rows, each
 * saved on its own through `patchMachineConfig`, Alerts, Ingress, Shared
 * with, the raw JSON folded under Advanced, and the Danger zone.
 *
 * A lent machine is read here and managed from its home project: the API's
 * `can` says which, and one banner says why every row is disabled.
 *
 * Each config section is keyed on its own values, so a save remounts the
 * section it changed on the new values and leaves what another section is
 * still editing alone; each sends the revision it reads at save time.
 */
const MachineSettings = () => {
  const { tr } = useI18n<I18n, "en">();
  const { machine } = useMachine();
  if (!machine) {
    return null;
  }
  const revision = machine.configRevision ?? 0;
  return (
    <ProjectSettingsBody>
      {!machine.home && (
        <Alert data-testid="machine-lent-banner">
          {tr("machine.settings.lentBanner", {
            args: [machine.homeProjectSlug ?? `#${machine.homeProjectId}`],
          })}
        </Alert>
      )}
      <MachineGeneralSection
        key={`general-${machine.slug}-${machine.label ?? ""}`}
        machine={machine}
      />
      <MachineStatusSection machine={machine} />
      {MACHINE_CONFIG_SECTIONS.map((spec) => (
        <MachineConfigSection
          key={`${spec.id}-${JSON.stringify(sectionInitialValues(spec, machine.config))}`}
          spec={spec}
          machine={machine}
        />
      ))}
      <MachineAlertsSection
        key={`alerts-${machine.alertDiskPercent ?? ""}-${machine.alertMemoryPercent ?? ""}`}
        machine={machine}
      />
      <MachineIngressSection />
      <MachineSharingSection machine={machine} />
      <MachineAdvancedSection key={`advanced-${revision}`} machine={machine} />
      <MachineDangerSection machine={machine} />
    </ProjectSettingsBody>
  );
};

export default MachineSettings;
