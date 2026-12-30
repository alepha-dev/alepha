import {
  Button,
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  useToast,
} from "@alepha/ui";
import { Control } from "@alepha/ui/form";
import { APP_NAME_PATTERN } from "@lore/core/schemas";
import { z } from "alepha";
import { useClient, useQueryClient } from "alepha/react";
import { useForm, useFormState } from "alepha/react/form";
import { useI18n } from "alepha/react/i18n";
import { useState } from "react";

import type { StackController } from "../../../../../api/controllers/StackController.ts";

export interface StackCreateDialogProps {
  onOpenChange: (open: boolean) => void;
  projectId: number;
  projectSlug: string;
  /**
   * The stacks the project already has, offered under Name: picking one adds
   * an environment to it.
   */
  names: string[];
  machines: Array<{ id: string; slug: string; label?: string }>;
  onCreated: (created: { stack: string; env: string }) => void;
}

/**
 * A new row of the Stacks list (#Q6638): a name, an environment and a machine,
 * the three things an app's create dialog asks. A name that exists gets the
 * environment, and a new one gets both.
 *
 * The machine goes on the stack when the stack is new, as the default its next
 * environments take (`lore stack deploy -e staging` relies on it), and on the
 * environment when the stack exists and has another default.
 *
 * Mounted only while open, so each opening starts afresh.
 */
const StackCreateDialog = (props: StackCreateDialogProps) => {
  const { tr } = useI18n();
  const toaster = useToast();
  const api = useClient<StackController>();
  const queries = useQueryClient();
  const [error, setError] = useState<string>();

  const form = useForm({
    id: "stack-create",
    schema: z.object({
      name: z.string().min(1).max(64),
      env: z.string().min(1).max(64),
      machineId: z.string().optional(),
    }),
    initialValues: {
      name: props.names.includes(props.projectSlug) ? "" : props.projectSlug,
      env: "production",
      machineId: props.machines.length === 1 ? props.machines[0].id : "",
    },
    handler: async (input) => {
      const name = input.name.trim().toLowerCase();
      const env = input.env.trim().toLowerCase();
      const machineId = input.machineId || undefined;
      setError(undefined);
      // The server's own rule, read before the first call: a stack created
      // for an environment that is then refused would be left behind.
      if (!APP_NAME_PATTERN.test(name) || !APP_NAME_PATTERN.test(env)) {
        setError(tr("stacks.create.invalid"));
        return;
      }
      const project = { projectId: props.projectId };
      try {
        // Read now rather than taken from the page: a first try that failed
        // halfway has left a stack the page may not show yet.
        const { items } = await api.listStacks({ params: project });
        const existing = items.find((it) => it.name === name);
        const stack =
          existing ??
          (await api.createStack({
            params: project,
            body: { name, machineId },
          }));
        await api.createStackEnvironment({
          params: { ...project, stackId: stack.id },
          body: {
            env,
            ...(machineId && machineId !== stack.machineId
              ? { machineId }
              : {}),
          },
        });
        toaster.success(tr("stacks.created"));
        props.onOpenChange(false);
        props.onCreated({ stack: name, env });
      } catch (cause) {
        // In the dialog, where the value to change is.
        setError(cause instanceof Error ? cause.message : String(cause));
      } finally {
        queries.invalidate(["stacks", props.projectId]);
      }
    },
  });
  const { loading } = useFormState(form, ["loading"]);

  return (
    <Dialog open onOpenChange={props.onOpenChange}>
      <DialogContent data-testid="stack-create-dialog">
        <DialogHeader>
          <DialogTitle>{tr("stacks.create")}</DialogTitle>
          <DialogDescription>
            {tr("stacks.create.description")}
          </DialogDescription>
        </DialogHeader>
        <form
          className="flex flex-col gap-3"
          onSubmit={(event) => {
            event.preventDefault();
            void form.submit();
          }}
        >
          <div data-testid="stack-create-name">
            <Control
              input={form.input.name}
              label={tr("stacks.create.name")}
              items={props.names}
              createNewEntry
            />
          </div>
          <div data-testid="stack-create-env">
            <Control
              input={form.input.env}
              label={tr("stacks.environment.name")}
            />
          </div>
          <div data-testid="stack-create-host">
            <Control
              select
              input={form.input.machineId}
              label={tr("stacks.col.host")}
              items={props.machines.map((machine) => ({
                value: machine.id,
                label: machine.label
                  ? `${machine.slug} (${machine.label})`
                  : machine.slug,
              }))}
            />
          </div>
          {error ? (
            <p
              className="text-danger-text text-sm"
              role="alert"
              data-testid="stack-create-error"
            >
              {error}
            </p>
          ) : null}
          <DialogFooter>
            <Button
              type="button"
              variant="outlined"
              onClick={() => props.onOpenChange(false)}
            >
              {tr("stacks.cancel")}
            </Button>
            <Button
              type="submit"
              loading={loading}
              data-testid="stack-create-submit"
            >
              {tr("stacks.create.submit")}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
};

export default StackCreateDialog;
