import { Button, useToast } from "@alepha/ui";
import { Control } from "@alepha/ui/form";
import { SettingsRow, SettingsSection } from "@alepha/ui/settings";
import { useAction, useStore } from "alepha/react";
import { useForm, useFormValues } from "alepha/react/form";
import { useI18n } from "alepha/react/i18n";

import type { MachineDetail } from "../../../../api/schemas/machineResourceSchema.ts";
import { userProjectsAtom } from "../../atoms/userProjectsAtom.ts";
import { useUserProjects } from "../account/useUserProjects.ts";
import { ProjectIcon } from "../shared/ProjectIcon.tsx";
import { machineLendFormSchema } from "./machineLendFormSchema.ts";
import { useMachine } from "./useMachine.ts";

export interface MachineSharingSectionProps {
  machine: MachineDetail;
}

/**
 * The projects a machine is lent to (#Q5091), each of which may deploy to
 * it and run its stacks there, with `lendMachine` and `unlendMachine` for
 * a member whose rank grants `machine:lend` in its home project. The
 * Settings tab's Shared with section since #Q5299: one row per project.
 */
const MachineSharingSection = (props: MachineSharingSectionProps) => {
  const { tr } = useI18n();
  const toaster = useToast();
  const { api, project, refetch } = useMachine();
  useUserProjects();
  const [overview] = useStore(userProjectsAtom);
  const projects = overview?.projects ?? [];
  const lent = props.machine.projectIds.filter(
    (id) => id !== props.machine.homeProjectId,
  );
  const projectOf = (id: number) => projects.find((it) => it.id === id);
  const titleOf = (id: number) => projectOf(id)?.title ?? `#${id}`;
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
    <SettingsSection
      id="sharing"
      title={tr("machine.settings.lending")}
      description={tr("machine.settings.lending.description")}
    >
      {lent.length === 0 && (
        <SettingsRow label={tr("machine.settings.lending.none")} />
      )}
      {lent.map((id) => {
        const target = projectOf(id);
        return (
          <SettingsRow
            key={id}
            label={
              <span
                className="inline-flex items-center gap-2"
                data-testid={`machine-shared-project-${id}`}
              >
                <ProjectIcon
                  fileId={target?.icon}
                  title={target?.title}
                  seed={target?.slug}
                  className="size-6"
                />
                <span>{target?.title ?? `#${id}`}</span>
              </span>
            }
          >
            {props.machine.can.lend && (
              <Button
                type="button"
                size="sm"
                variant="outlined"
                loading={unlend.loading}
                disabled={busy}
                aria-label={tr("machine.settings.unlend", {
                  args: [titleOf(id)],
                })}
                onClick={() => void unlend.run(id)}
                data-testid="machine-unlend"
              >
                {tr("machine.settings.unlend.short")}
              </Button>
            )}
          </SettingsRow>
        );
      })}
      {props.machine.can.lend && choices.length > 0 && (
        <SettingsRow label={tr("machine.settings.lend.to")}>
          <div className="flex flex-wrap items-end gap-2">
            <Control
              select
              input={form.input.projectId}
              label=""
              disabled={busy}
              inputProps={{ "aria-label": tr("machine.settings.lend.to") }}
              triggerClassName="w-full sm:w-56"
              items={choices.map((it) => ({
                value: String(it.id),
                label: it.title,
                icon: (
                  <ProjectIcon
                    fileId={it.icon}
                    title={it.title}
                    seed={it.slug}
                    className="size-5"
                  />
                ),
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
        </SettingsRow>
      )}
    </SettingsSection>
  );
};

export default MachineSharingSection;
