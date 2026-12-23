import { Badge, Button, TimeAgo, useDialog, useToast } from "@alepha/ui";
import { SettingsRow, SettingsSection } from "@alepha/ui/settings";
import { canInProject, currentProjectAtom } from "@lore/core/web";
import {
  useAction,
  useClient,
  useQuery,
  useQueryClient,
  useStore,
} from "alepha/react";
import { useI18n } from "alepha/react/i18n";
import { Lock, Plus, Trash2 } from "lucide-react";
import { useState } from "react";

import type { CiSecretController } from "../../../../../api/controllers/CiSecretController.ts";
import { CiSecretDialog } from "./CiSecretDialog.tsx";

export interface CiSecretsCardProps {
  projectId?: number;
}

/**
 * Project Settings > Pipelines > Options, the encrypted CI secrets
 * (`code_ci_secrets`, #E231, #Q5506, #Q6207): a row each, added and replaced
 * in one dialog. Secret values are write-only and never returned on read.
 */
export const CiSecretsCard = (props: CiSecretsCardProps) => {
  const [project] = useStore(currentProjectAtom);
  const projectId = props.projectId ?? project?.id;
  const { tr } = useI18n();
  const dialog = useDialog();
  const toast = useToast();
  const queryClient = useQueryClient();
  const secretApi = useClient<CiSecretController>();
  const [editing, setEditing] = useState<
    { name: string; protectedOnly: boolean } | "new" | undefined
  >();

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

  // The secret being deleted: its row alone shows it.
  const [removing, setRemoving] = useState<string>();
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
        setRemoving(name);
        try {
          await secretApi.deleteCiSecret({
            params: { projectId, name },
          });
        } finally {
          setRemoving(undefined);
        }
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
    <>
      <SettingsSection title={tr("code.ci.secrets.title")}>
        {secrets.map((secret) => (
          <SettingsRow
            key={secret.id}
            label={<span className="font-mono break-all">{secret.name}</span>}
            description={<TimeAgo value={secret.updatedAt} />}
          >
            <div className="flex items-center gap-2">
              <Badge variant={secret.protectedOnly ? "secondary" : "outline"}>
                {secret.protectedOnly && <Lock className="mr-1 size-3" />}
                {tr(
                  secret.protectedOnly
                    ? "code.ci.secrets.protected"
                    : "code.ci.secrets.unprotected",
                )}
              </Badge>
              <Button
                variant="outlined"
                size="sm"
                aria-label={tr("code.ci.secrets.replaceTitle", {
                  args: [secret.name],
                })}
                onClick={() => setEditing(secret)}
              >
                {tr("code.ci.secrets.replace")}
              </Button>
              <Button
                variant="minimal"
                size="icon-sm"
                loading={removing === secret.name}
                onClick={() => void removeAction.run(secret.name)}
                aria-label={`${tr("code.ci.secrets.delete")} ${secret.name}`}
              >
                <Trash2 />
              </Button>
            </div>
          </SettingsRow>
        ))}
        <SettingsRow
          label={
            <span className="text-muted-foreground font-normal">
              {listQuery.data && secrets.length === 0
                ? tr("code.ci.secrets.empty")
                : null}
            </span>
          }
        >
          <Button
            variant="outlined"
            size="sm"
            onClick={() => setEditing("new")}
          >
            <Plus />
            {tr("code.ci.secrets.add")}
          </Button>
        </SettingsRow>
      </SettingsSection>
      {editing && (
        <CiSecretDialog
          projectId={projectId}
          secret={editing === "new" ? undefined : editing}
          onClose={() => setEditing(undefined)}
          onSaved={() => queryClient.invalidate(queryKey)}
        />
      )}
    </>
  );
};
