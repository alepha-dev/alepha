import {
  Button,
  ButtonGroup,
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
  useClipboard,
} from "@alepha/ui";
import { useAlepha, useStore } from "alepha/react";
import { useI18n } from "alepha/react/i18n";
import {
  Copy,
  type LucideIcon,
  MoreHorizontal,
  Play,
  Sparkles,
} from "lucide-react";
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

export interface MachineAlertsFixEntry {
  /**
   * The end of the action's test id.
   */
  id: string;
  icon: LucideIcon;
  label: string;
  hint: string;
  disabled?: boolean;
  run: () => void;
}

export interface MachineAlertsFix {
  /**
   * The actions, in a button group: Fix with Lore (today's one click, while
   * the assistant is there), Copy the prompt, and Run it on an Agent host.
   */
  actions: ReactNode;
  /**
   * The same actions behind one "..." button, for a card header with other
   * things to show (#Q6847).
   */
  menu: ReactNode;
  /**
   * The Run dialog. Rendered outside a hover card or the menu, which close
   * as the dialog takes the pointer.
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

  // One list for both forms, so an action never differs between them.
  const entries: MachineAlertsFixEntry[] = [];
  if (ask.available) {
    entries.push({
      id: "fix-with-lore",
      icon: Sparkles,
      label: tr("machines.alerts.fixWithLore"),
      hint: tr("machines.alerts.fixWithLore.hint"),
      disabled: ask.busy === true,
      run: fixWithLore,
    });
  }
  entries.push({
    id: "fix-copy",
    icon: Copy,
    label: tr("machines.alerts.fix.copy"),
    hint: tr("machines.alerts.fix.copy.hint"),
    run: () => void copy(message()),
  });
  if (canRun) {
    entries.push({
      id: "fix-run",
      icon: Play,
      label: tr("machines.alerts.fix.run"),
      hint: tr("machines.alerts.fix.run.hint"),
      run: () => setRunOpen(true),
    });
  }

  const actions = (
    <ButtonGroup data-testid={`${testIdPrefix}-fix`}>
      {entries.map((entry) => (
        <Button
          key={entry.id}
          type="button"
          size="sm"
          variant="outlined"
          title={entry.hint}
          disabled={entry.disabled}
          data-testid={`${testIdPrefix}-${entry.id}`}
          onClick={(event) => {
            event.stopPropagation();
            entry.run();
          }}
        >
          <entry.icon className="size-3.5" aria-hidden />
          {entry.label}
        </Button>
      ))}
    </ButtonGroup>
  );

  const menu = (
    <DropdownMenu>
      <DropdownMenuTrigger
        aria-label={tr("machines.alerts.actions")}
        data-testid={`${testIdPrefix}-fix-menu`}
        className="text-muted-foreground hover:bg-hover hover:text-foreground inline-flex size-7 shrink-0 items-center justify-center rounded-md transition-colors"
      >
        <MoreHorizontal className="size-4" aria-hidden />
      </DropdownMenuTrigger>
      <DropdownMenuContent
        align="end"
        className="min-w-44"
        data-testid={`${testIdPrefix}-fix`}
      >
        {entries.map((entry) => (
          <DropdownMenuItem
            key={entry.id}
            title={entry.hint}
            disabled={entry.disabled}
            data-testid={`${testIdPrefix}-${entry.id}`}
            onClick={entry.run}
          >
            <entry.icon className="size-3.5" aria-hidden />
            {entry.label}
          </DropdownMenuItem>
        ))}
      </DropdownMenuContent>
    </DropdownMenu>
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

  return { actions, menu, dialog };
};
