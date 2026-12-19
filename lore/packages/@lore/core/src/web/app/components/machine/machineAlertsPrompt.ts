import type { I18nProvider } from "alepha/react/i18n";

import type { MachineDoctorCheck } from "../../../../api/schemas/machineResourceSchema.ts";

export interface MachineAlertTarget {
  slug: string;
  label?: string;
}

/**
 * Formats the starter message sent to `@lore` through `assistantAskAtom` when
 * the user clicks "Fix with Lore" on a machine's active doctor alerts (#Q5717).
 */
export const formatMachineAlertsPrompt = (
  machine: MachineAlertTarget,
  checks: MachineDoctorCheck[],
  tr: I18nProvider["tr"],
): string => {
  const identity =
    machine.label && machine.label !== machine.slug
      ? `${machine.label} (\`${machine.slug}\`)`
      : `\`${machine.slug}\``;
  const lines = checks
    .map((check) => `- [${check.level}] (${check.module}) ${check.line}`)
    .join("\n");
  return tr("machines.alerts.fixWithLore.message", {
    args: [identity, lines],
  });
};
