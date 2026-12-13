import { Badge, Button, Card, CardContent, useToast } from "@alepha/ui";
import { Control } from "@alepha/ui/form";
import { useAction, useStore } from "alepha/react";
import { useForm, useFormValues } from "alepha/react/form";
import { useI18n } from "alepha/react/i18n";
import { X } from "lucide-react";

import type { MachineDetail } from "../../../../api/schemas/machineResourceSchema.ts";
import { userProjectsAtom } from "../../atoms/userProjectsAtom.ts";
import type { I18n } from "../../services/I18n.ts";
import { useUserProjects } from "../account/useUserProjects.ts";
import { machineLendFormSchema } from "./machineLendFormSchema.ts";
import { useMachine } from "./useMachine.ts";

export interface MachineLendingCardProps {
  machine: MachineDetail;
}

/**
 * The projects a machine is lent to (#Q5091), each of which may deploy to
 * it and run its stacks there, with `lendMachine` and `unlendMachine` for
 * a member whose rank grants `machine:lend` in its home project.
 */
const MachineLendingCard = (props: MachineLendingCardProps) => {
  const { tr } = useI18n<I18n, "en">();
  const toaster = useToast();
  const { api, project, refetch } = useMachine();
  useUserProjects();
  const [overview] = useStore(userProjectsAtom);
  const projects = overview?.projects ?? [];
  const lent = props.machine.projectIds.filter(
    (id) => id !== props.machine.homeProjectId,
  );
  const titleOf = (id: number) =>
    projects.find((it) => it.id === id)?.title ?? `#${id}`;
  const choices = projects.filter(
    (it) =>
      it.id !== props.machine.homeProjectId &&
      !props.machine.projectIds.includes(it.id),
  );
  const form = useForm({
    schema: machineLendFormSchema,
    initialValues: { projectId: "" },
    handler: () => undefined,
  });
  const values = useFormValues(form);
  const lend = useAction<[], void>(
    {
      handler: async () => {
        const target = Number(values.projectId);
        if (!project || !target) return;
        await api.lendMachine({
          params: { projectId: project.id, machine: props.machine.id },
          body: { projectId: target },
        });
        toaster.success(
          tr("machine.settings.lent", { args: [titleOf(target)] }),
        );
        await refetch();
      },
    },
    [api, project, props.machine.id, values.projectId, refetch, toaster, tr],
  );
  const unlend = useAction<[id: number], void>(
    {
      handler: async (_ctx, id) => {
        if (!project) return;
        await api.unlendMachine({
          params: {
            projectId: project.id,
            machine: props.machine.id,
            otherProjectId: id,
          },
        });
        toaster.success(tr("machine.settings.unlent", { args: [titleOf(id)] }));
        await refetch();
      },
    },
    [api, project, props.machine.id, refetch, toaster, tr],
  );
  const busy = lend.loading || unlend.loading;
  return (
    <Card>
      <CardContent className="flex flex-col gap-3">
        <h3 className="text-sm font-semibold">
          {tr("machine.settings.lending")}
        </h3>
        {lent.length === 0 ? (
          <p className="text-muted-foreground text-sm">
            {tr("machine.settings.lending.none")}
          </p>
        ) : (
          <ul className="flex flex-wrap gap-2" data-testid="machine-lent-to">
            {lent.map((id) => (
              <li key={id}>
                <Badge variant="outline" className="gap-1">
                  {titleOf(id)}
                  {props.machine.can.lend && (
                    <button
                      type="button"
                      aria-label={tr("machine.settings.unlend", {
                        args: [titleOf(id)],
                      })}
                      disabled={busy}
                      onClick={() => void unlend.run(id)}
                    >
                      <X className="size-3" />
                    </button>
                  )}
                </Badge>
              </li>
            ))}
          </ul>
        )}
        {props.machine.can.lend && choices.length > 0 && (
          <div className="flex flex-wrap items-end gap-2">
            <Control
              select
              input={form.input.projectId}
              label={tr("machine.settings.lend.project")}
              disabled={busy}
              items={choices.map((it) => ({
                value: String(it.id),
                label: it.title,
              }))}
            />
            <Button
              type="button"
              loading={lend.loading}
              disabled={!values.projectId || busy}
              onClick={() => void lend.run()}
              data-testid="machine-lend"
            >
              {tr("machine.settings.lend")}
            </Button>
          </div>
        )}
      </CardContent>
    </Card>
  );
};

export default MachineLendingCard;
