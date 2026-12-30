import { Button, useToast } from "@alepha/ui";
import { Control } from "@alepha/ui/form";
import { SettingsRow } from "@alepha/ui/settings";
import { useRank } from "@lore/core/web";
import { z } from "alepha";
import { useClient, useQueryClient } from "alepha/react";
import { useForm, useFormState, useFormValues } from "alepha/react/form";
import { useI18n } from "alepha/react/i18n";

import type { StackController } from "../../../../../api/controllers/StackController.ts";
import type { StackEnvironmentResource } from "../../../../../api/schemas/stackEnvironmentResourceSchema.ts";
import type { StackTarget } from "./stackTarget.ts";

export interface StackSettingsDomainProps {
  target: StackTarget;
  environment: StackEnvironmentResource;
}

/**
 * What the compose file's route labels resolve against. Empty is a value: the
 * machine's own default.
 */
const StackSettingsDomain = (props: StackSettingsDomainProps) => {
  const { tr } = useI18n();
  const { can } = useRank();
  const toaster = useToast();
  const api = useClient<StackController>();
  const queries = useQueryClient();
  const canWrite = can("deploy:manage");
  const saved = props.environment.baseDomain ?? "";

  const form = useForm({
    id: `stack-settings-domain-${props.environment.id}`,
    schema: z.object({ baseDomain: z.string().max(253).optional() }),
    initialValues: { baseDomain: saved },
    keepDirty: false,
    handler: async (input) => {
      await api.updateStackEnvironment({
        params: props.target,
        body: { baseDomain: input.baseDomain?.trim() || null },
      });
      queries.invalidate(["stacks", props.target.projectId]);
      toaster.success(tr("stacks.settings.saved"));
    },
  });
  const { loading } = useFormState(form, ["loading"]);
  const draft = String(useFormValues(form).baseDomain ?? "");

  return (
    <SettingsRow
      label={tr("stacks.settings.baseDomain")}
      description={tr("stacks.settings.baseDomain.description")}
    >
      <form
        className="flex w-full items-start gap-2 sm:w-auto"
        onSubmit={(event) => {
          event.preventDefault();
          void form.submit();
        }}
      >
        <div
          className="min-w-0 flex-1 sm:w-72"
          data-testid="stack-settings-domain"
        >
          <Control
            input={form.input.baseDomain}
            label=""
            disabled={!canWrite}
            inputProps={{ "aria-label": tr("stacks.settings.baseDomain") }}
          />
        </div>
        <Button
          type="submit"
          variant="outlined"
          disabled={!canWrite || draft.trim() === saved}
          loading={loading}
          data-testid="stack-settings-domain-save"
        >
          {tr("stacks.settings.save")}
        </Button>
      </form>
    </SettingsRow>
  );
};

export default StackSettingsDomain;
