import { useDialog, useToast } from "@alepha/ui";
import { useAction, useQuery } from "alepha/react";
import { useI18n } from "alepha/react/i18n";
import { useRef, useState } from "react";

import type { I18n } from "../../services/I18n.ts";
import { useMachine } from "./useMachine.ts";

/**
 * What a scale names: the app as the machine's inventory lists it, and the
 * count it runs at now.
 */
export interface MachineAppScaleTarget {
  name: string;
  env: string;
  replicaCount?: number;
}

/**
 * The Scale control of a machine's Apps tab (#Q4984): asks for a count, sends
 * the `scale` command, then follows that command until the machine answers,
 * saying whether it scaled or what it refused (a Compose service, an app
 * whose SQLite database the machine manages) in the machine's own words.
 *
 * The command list is polled only while a scale is in flight, and `runEvery`
 * skips a hidden tab: it stops itself once the machine settles the command.
 */
const MAX_POLLS = 160;

export const useMachineAppScale = () => {
  const { tr } = useI18n<I18n, "en">();
  const dialog = useDialog();
  const toast = useToast();
  const { api, project, slug, refetch } = useMachine();
  // Polls of the scale in flight: past the command's own timeout (300 s,
  // at one poll every 2 s) the tab stops asking and points to Commands,
  // where the answer lands whenever it comes, even off the newest page.
  const polls = useRef(0);
  const [pending, setPending] = useState<
    { commandId: string; label: string; replicas: number } | undefined
  >();

  // Follows the scale in flight, and settles it from the answer itself: a
  // `done` says so and rereads the machine, a `failed` gives the machine's
  // reason.
  useQuery(
    {
      enabled: Boolean(project && slug && pending),
      key: ["project-machine-scale", project?.id, slug, pending?.commandId],
      runEvery: pending ? 2_000 : undefined,
      handler: async () => {
        if (!project || !pending) return null;
        const { items } = await api.listMachineCommands({
          params: { projectId: project.id, machine: slug },
          query: { limit: 20 },
        });
        const command = items.find((it) => it.id === pending.commandId);
        polls.current += 1;
        if (
          command?.status !== "done" &&
          command?.status !== "failed" &&
          polls.current > MAX_POLLS
        ) {
          setPending(undefined);
          toast.warning(tr("machine.apps.scale.unanswered"));
          return null;
        }
        if (command?.status === "done") {
          setPending(undefined);
          toast.success(
            tr("machine.apps.scale.done", {
              args: [pending.label, String(pending.replicas)],
            }),
          );
          void refetch();
        } else if (command?.status === "failed") {
          setPending(undefined);
          toast.error(command.error ?? tr("machine.apps.scale.failed"));
        }
        return command?.status ?? null;
      },
    },
    // `runEvery` is read on each render, so `pending` stays out of the deps.
    [api, project?.id, slug, pending?.commandId],
  );

  const scale = useAction<[app: MachineAppScaleTarget], boolean>(
    {
      handler: async (_ctx, app) => {
        if (!project) return false;
        const label = `${app.name}/${app.env}`;
        const value = await dialog.prompt({
          title: tr("machine.apps.scale.title", { args: [label] }),
          label: tr("machine.apps.scale.label"),
          defaultValue: String(app.replicaCount ?? 1),
          confirmLabel: tr("machine.apps.scale.confirm"),
          validate: (text) =>
            /^[0-9]+$/.test(text.trim()) &&
            Number(text) >= 1 &&
            Number(text) <= 32
              ? null
              : tr("machine.apps.scale.invalid"),
        });
        if (!value) return false;
        const replicas = Number(value.trim());
        const { commandId } = await api.scaleMachineApp({
          params: { projectId: project.id, machine: slug },
          body: { app: app.name, environment: app.env, replicas },
        });
        polls.current = 0;
        setPending({ commandId, label, replicas });
        return true;
      },
    },
    [api, project, slug, dialog, tr],
  );

  return { scale, scaling: pending !== undefined };
};
