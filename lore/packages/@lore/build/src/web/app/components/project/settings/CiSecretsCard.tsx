import { Badge, Button, CardContent, useDialog, useToast } from "@alepha/ui";
import { Control } from "@alepha/ui/form";
import { SettingsSection } from "@alepha/ui/settings";
import { canInProject, currentProjectAtom } from "@lore/core/web";
import { z } from "alepha";
import {
  useAction,
  useClient,
  useQuery,
  useQueryClient,
  useStore,
} from "alepha/react";
import { useForm, useFormState } from "alepha/react/form";
import { useI18n } from "alepha/react/i18n";
import { KeyRound, Lock, Plus, Shield, Trash2 } from "lucide-react";

import type { CiSecretController } from "../../../../../api/controllers/CiSecretController.ts";
import { ciSecretNameSchema } from "../../../../../api/schemas/ciSecretNameSchema.ts";

export interface CiSecretsCardProps {
  projectId?: number;
}

const ciSecretFormSchema = z.object({
  name: ciSecretNameSchema,
  value: z.string().min(1).max(65_536),
  protectedOnly: z.boolean().default(true),
});

/**
 * Project Settings > Pipelines > Options card for managing encrypted CI secrets
 * (`code_ci_secrets`, #E231, #Q5506). Secret values are write-only and never
 * returned on read.
 */
export const CiSecretsCard = (props: CiSecretsCardProps) => {
  const [project] = useStore(currentProjectAtom);
  const projectId = props.projectId ?? project?.id;
  const { tr } = useI18n();
  const dialog = useDialog();
  const toast = useToast();
  const queryClient = useQueryClient();
  const secretApi = useClient<CiSecretController>();

  const canManage = project ? canInProject(project, "ci:secrets") : false;
  const queryKey = ["ci-secrets", projectId];

  const listQuery = useQuery(
    {
      key: queryKey,
      enabled: Boolean(projectId && canManage),
      handler: async () => {
        if (!projectId) return { secrets: [] };
        return secretApi.listCiSecrets({ params: { projectId } });
      },
    },
    [projectId, canManage],
  );

  const form = useForm({
    schema: ciSecretFormSchema,
    initialValues: {
      name: "",
      value: "",
      protectedOnly: true,
    },
    handler: async (values) => {
      if (!projectId) return;
      await secretApi.setCiSecret({
        params: { projectId, name: values.name.trim() },
        body: {
          value: values.value,
          protectedOnly: values.protectedOnly,
        },
      });
      queryClient.invalidate(queryKey);
      form.reset();
      toast.success(
        tr("code.ci.secrets.saved", { args: [values.name.trim()] }),
      );
    },
  });

  const { loading: saving } = useFormState(form, ["loading"]);

  const removeAction = useAction<[name: string], boolean>(
    {
      handler: async (_context, name) => {
        if (!projectId) return false;
        const confirmed = await dialog.confirm({
          title: tr("code.ci.secrets.deleteTitle"),
          description: tr("code.ci.secrets.deleteDescription", {
            args: [name],
          }),
          confirmLabel: tr("code.ci.secrets.delete"),
          destructive: true,
        });
        if (!confirmed) return false;
        await secretApi.deleteCiSecret({
          params: { projectId, name },
        });
        queryClient.invalidate(queryKey);
        toast.success(tr("code.ci.secrets.deleted", { args: [name] }));
        return true;
      },
    },
    [projectId],
  );

  if (!projectId || !canManage) {
    return null;
  }

  const secrets = listQuery.data?.secrets ?? [];

  return (
    <SettingsSection
      title={tr("code.ci.secrets.title")}
      description={tr("code.ci.secrets.description")}
    >
      <CardContent className="flex flex-col gap-4 px-4 py-3">
        {secrets.length === 0 ? (
          <p className="text-muted-foreground text-sm">
            {tr("code.ci.secrets.empty")}
          </p>
        ) : (
          <div className="flex flex-col gap-2">
            {secrets.map((secret) => (
              <div
                key={secret.id}
                className="border-border flex items-center justify-between gap-2 rounded-md border px-3 py-2"
              >
                <div className="flex items-center gap-2">
                  <KeyRound className="text-muted-foreground h-4 w-4" />
                  <span className="font-mono text-sm font-medium">
                    {secret.name}
                  </span>
                  {secret.protectedOnly ? (
                    <Badge variant="secondary">
                      <Lock className="mr-1 h-3 w-3" />
                      {tr("code.ci.secrets.protected")}
                    </Badge>
                  ) : (
                    <Badge variant="outline">
                      <Shield className="mr-1 h-3 w-3" />
                      {tr("code.ci.secrets.unprotected")}
                    </Badge>
                  )}
                </div>
                <Button
                  variant="minimal"
                  size="sm"
                  loading={removeAction.loading}
                  onClick={() => void removeAction.run(secret.name)}
                  aria-label={tr("code.ci.secrets.delete")}
                >
                  <Trash2 className="h-4 w-4" />
                </Button>
              </div>
            ))}
          </div>
        )}

        <form
          {...form.props}
          className="border-border flex flex-col gap-3 rounded-md border p-3"
        >
          <div className="flex flex-wrap gap-3">
            <div className="min-w-48 flex-1">
              <Control
                input={form.input.name}
                label={tr("code.ci.secrets.nameLabel")}
                placeholder="NPM_TOKEN"
              />
            </div>
            <div className="min-w-48 flex-1">
              <Control
                input={form.input.value}
                password
                area
                label={tr("code.ci.secrets.valueLabel")}
                placeholder={tr("code.ci.secrets.valuePlaceholder")}
              />
            </div>
          </div>
          <div className="flex flex-wrap items-center justify-between gap-3">
            <Control
              input={form.input.protectedOnly}
              switch
              label={tr("code.ci.secrets.protectedOnlyLabel")}
              description={tr("code.ci.secrets.protectedOnlyHelp")}
            />
            <Button type="submit" size="sm" loading={saving}>
              <Plus className="mr-1 h-4 w-4" />
              {tr("code.ci.secrets.save")}
            </Button>
          </div>
        </form>
      </CardContent>
    </SettingsSection>
  );
};
