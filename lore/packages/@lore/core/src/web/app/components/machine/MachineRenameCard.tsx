import { Button, Card, CardContent, useToast } from "@alepha/ui";
import { Control } from "@alepha/ui/form";
import { useAction } from "alepha/react";
import { useForm, useFormValues } from "alepha/react/form";
import { useI18n } from "alepha/react/i18n";
import { useRouter } from "alepha/react/router";
import { useState } from "react";

import type { MachineDetail } from "../../../../api/schemas/machineResourceSchema.ts";
import type { I18n } from "../../services/I18n.ts";
import { hostRenameFormSchema } from "../shared/hostRenameFormSchema.ts";
import { useMachine } from "./useMachine.ts";

export interface MachineRenameCardProps {
  machine: MachineDetail;
}

/**
 * A machine's slug and display name (#Q5091), changed with
 * `updateMachine`. A new slug moves the console to its new address.
 */
const MachineRenameCard = (props: MachineRenameCardProps) => {
  const { tr } = useI18n<I18n, "en">();
  const toaster = useToast();
  const router = useRouter();
  const { api, project, refetch } = useMachine();
  const [initialValues] = useState(() => ({
    slug: props.machine.slug,
    label: props.machine.label ?? "",
  }));
  const form = useForm({
    schema: hostRenameFormSchema,
    initialValues,
    handler: () => undefined,
  });
  const values = useFormValues(form);
  const save = useAction<[], void>(
    {
      handler: async () => {
        if (!project) return;
        const updated = await api.updateMachine({
          params: { projectId: project.id, machine: props.machine.id },
          body: {
            ...(values.slug?.trim() && values.slug.trim() !== props.machine.slug
              ? { slug: values.slug.trim() }
              : {}),
            label: values.label?.trim() ? values.label.trim() : null,
          },
        });
        toaster.success(tr("machine.settings.renamed"));
        if (updated.slug !== props.machine.slug && project.slug) {
          await router.push("machineSettings", {
            params: { projectSlug: project.slug, machineSlug: updated.slug },
          });
          return;
        }
        await refetch();
      },
    },
    [api, project, props.machine, values, router, refetch, toaster, tr],
  );
  const disabled = !props.machine.can.update || save.loading;
  return (
    <Card>
      <CardContent className="flex flex-col gap-3">
        <h3 className="text-sm font-semibold">
          {tr("machine.settings.rename")}
        </h3>
        <Control
          input={form.input.slug}
          label={tr("machine.settings.slug")}
          disabled={disabled}
        />
        <Control
          input={form.input.label}
          label={tr("machine.settings.label")}
          disabled={disabled}
        />
        {props.machine.can.update && (
          <div>
            <Button
              type="button"
              loading={save.loading}
              disabled={!values.slug?.trim()}
              onClick={() => void save.run()}
              data-testid="machine-rename-save"
            >
              {tr("machine.settings.save")}
            </Button>
          </div>
        )}
      </CardContent>
    </Card>
  );
};

export default MachineRenameCard;
