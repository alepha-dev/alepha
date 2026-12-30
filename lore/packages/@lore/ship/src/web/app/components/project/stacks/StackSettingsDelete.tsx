import { Button } from "@alepha/ui";
import { SettingsRow } from "@alepha/ui/settings";
import { useRank } from "@lore/core/web";
import { useI18n } from "alepha/react/i18n";
import { useRouter } from "alepha/react/router";
import { Trash2 } from "lucide-react";

import type { StackEnvironmentResource } from "../../../../../api/schemas/stackEnvironmentResourceSchema.ts";
import type { StackResource } from "../../../../../api/schemas/stackResourceSchema.ts";
import { useDeleteStackEnvironment } from "./useDeleteStackEnvironment.ts";

export interface StackSettingsDeleteProps {
  projectId: number;
  projectSlug: string;
  stack: StackResource;
  environment: StackEnvironmentResource;
}

/**
 * The list's Delete, in the same words, then back to the list: this page's
 * subject is gone.
 */
const StackSettingsDelete = (props: StackSettingsDeleteProps) => {
  const { tr } = useI18n();
  const { can } = useRank();
  const router = useRouter();
  const remove = useDeleteStackEnvironment(props.projectId);

  const run = async () => {
    const deleted = await remove.run(props.stack, props.environment.env);
    if (deleted.ok && deleted.value) {
      await router.push("projectStacks", {
        params: { projectSlug: props.projectSlug },
      });
    }
  };

  return (
    <SettingsRow
      label={tr("stacks.settings.delete")}
      description={tr("stacks.settings.delete.description")}
    >
      <Button
        variant="outlined"
        intent="danger"
        disabled={!can("deploy:manage")}
        loading={remove.loading}
        onClick={() => void run()}
        data-testid="stack-environment-delete"
      >
        <Trash2 />
        {tr("stacks.delete")}
      </Button>
    </SettingsRow>
  );
};

export default StackSettingsDelete;
