import { Button, ButtonGroup, useClipboard } from "@alepha/ui";
import { useAlepha, useStore } from "alepha/react";
import { useI18n } from "alepha/react/i18n";
import { Copy, Play, Sparkles } from "lucide-react";
import { type ReactNode, useState } from "react";

import type { MachineDoctorCheck } from "../../../../api/schemas/machineResourceSchema.ts";
import { assistantAskAtom } from "../../atoms/assistantAskAtom.ts";
import { currentProjectAtom } from "../../atoms/currentProjectAtom.ts";
import { hasCapability } from "../../helpers/projectCapabilities.ts";
import { canInProject } from "../../helpers/projectRank.ts";
import { AgentTextRunSlot } from "../../registries/AgentTextRunSlot.ts";
import {
  formatMachineAlertsPrompt,
  type MachineAlertTarget,
} from "./machineAlertsPrompt.ts";

/**
 * What a free-text run on an Agent host takes (`AgentRunService`), shown
 * only to who holds it: the server refuses the others anyway.
 */
const RUN_PERMISSIONS = ["prompt:manage", "machine:update", "machine:read"];

export interface MachineAlertsFix {
  /**
   * The actions, in a button group: Fix with Lore (today's one click, while
   * the assistant is there), Copy the prompt, and Run it on an Agent host.
   */
  actions: ReactNode;
  /**
   * The Run dialog. Rendered outside a hover card, which closes as the
   * dialog takes the pointer.
   */
  dialog: ReactNode;
}

/**
 * The fix actions of a machine's alerts (#Q5717, #Q5854), on the alerts
 * hover card of the Machines table and on the machine's Overview: Fix with
 * Lore hands the alerts to `@lore` in a new conversation, Copy puts the same
 * words on the clipboard, and Run opens the dialog `@lore/prompts` fills
 * {@link AgentTextRunSlot} with, where the Agent host, the account and the
 * model are picked (the project's defaults first) before an agent job runs
 * them. Run is offered only with the Prompts capability on and to who may
 * run free text.
 */
export const useMachineAlertsFix = (
  machine: MachineAlertTarget,
  checks: MachineDoctorCheck[],
  testIdPrefix: string,
): MachineAlertsFix => {
  const { tr } = useI18n();
  const alepha = useAlepha();
  const [ask] = useStore(assistantAskAtom);
  const [project] = useStore(currentProjectAtom);
  // Read only when registered: a page booted without `LoreCoreWeb` (a spec)
  // offers no Run rather than failing on a locked container.
  const RunDialog = alepha.has(AgentTextRunSlot)
    ? alepha.inject(AgentTextRunSlot).Dialog
    : undefined;
  const [runOpen, setRunOpen] = useState(false);
  const { copy } = useClipboard({
    copiedMessage: tr("machines.alerts.fix.copied"),
    errorMessage: true,
  });
  const message = () => formatMachineAlertsPrompt(machine, checks, tr);
  const canRun =
    !!RunDialog &&
    !!project &&
    hasCapability(project, "prompts") &&
    RUN_PERMISSIONS.every((it) => canInProject(project, it));

  const fixWithLore = () => {
    const current = alepha.store.get(assistantAskAtom);
    alepha.store.set(assistantAskAtom, {
      ...current,
      request: { id: crypto.randomUUID(), message: message() },
    });
  };

  const actions = (
    <ButtonGroup data-testid={`${testIdPrefix}-fix`}>
      {ask.available && (
        <Button
          type="button"
          size="sm"
          variant="outlined"
          title={tr("machines.alerts.fixWithLore.hint")}
          disabled={ask.busy === true}
          data-testid={`${testIdPrefix}-fix-with-lore`}
          onClick={(event) => {
            event.stopPropagation();
            fixWithLore();
          }}
        >
          <Sparkles className="size-3.5" aria-hidden />
          {tr("machines.alerts.fixWithLore")}
        </Button>
      )}
      <Button
        type="button"
        size="sm"
        variant="outlined"
        title={tr("machines.alerts.fix.copy.hint")}
        data-testid={`${testIdPrefix}-fix-copy`}
        onClick={(event) => {
          event.stopPropagation();
          void copy(message());
        }}
      >
        <Copy className="size-3.5" aria-hidden />
        {tr("machines.alerts.fix.copy")}
      </Button>
      {canRun && (
        <Button
          type="button"
          size="sm"
          variant="outlined"
          title={tr("machines.alerts.fix.run.hint")}
          data-testid={`${testIdPrefix}-fix-run`}
          onClick={(event) => {
            event.stopPropagation();
            setRunOpen(true);
          }}
        >
          <Play className="size-3.5" aria-hidden />
          {tr("machines.alerts.fix.run")}
        </Button>
      )}
    </ButtonGroup>
  );

  const dialog =
    canRun && RunDialog && project && runOpen ? (
      <RunDialog
        open={runOpen}
        onOpenChange={setRunOpen}
        projectId={project.id}
        projectSlug={project.slug}
        title={tr("machines.alerts.fix.run.title", {
          args: [machine.label || machine.slug],
        })}
        text={message()}
      />
    ) : null;

  return { actions, dialog };
};
