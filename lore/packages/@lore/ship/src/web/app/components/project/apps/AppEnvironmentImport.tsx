import { useToast } from "@alepha/ui";
import { useAction, useClient } from "alepha/react";
import { useI18n } from "alepha/react/i18n";

import type { AppSecretController } from "../../../../../api/controllers/AppSecretController.ts";
import DotenvImportDialog from "../../shared/DotenvImportDialog.tsx";

export interface AppEnvironmentImportProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  projectId: number;
  instanceId: string;
  /**
   * The names already set, so the preview can say "replaced" rather than
   * "new".
   */
  taken: string[];
  /**
   * The names this copy refuses, from the list response. The server refuses
   * them on its own; this only flags them before the click.
   */
  reserved: string[];
}

/**
 * Import a `.env` into a copy's environment (#Q2468), which the server applies
 * all or nothing. Names are stored upper-cased, as a single set stores them.
 *
 * Whether each key is stored as a secret or a variable is the server's call,
 * from the app's declaration, exactly as for a single set.
 */
const AppEnvironmentImport = (props: AppEnvironmentImportProps) => {
  const { tr } = useI18n();
  const toaster = useToast();
  const secretApi = useClient<AppSecretController>();
  const reserved = new Set(props.reserved);

  const importAction = useAction<
    [entries: Array<{ key: string; value: string }>],
    boolean
  >(
    {
      handler: async (_ctx, entries) => {
        await secretApi.importAppSecrets({
          params: { projectId: props.projectId, instanceId: props.instanceId },
          body: { entries },
        });
        toaster.success(
          tr("app.environment.import.done", { args: [String(entries.length)] }),
        );
        return true;
      },
      invalidates: [["app-secrets", props.projectId, props.instanceId]],
    },
    [secretApi, props.projectId, props.instanceId, toaster, tr],
  );

  return (
    <DotenvImportDialog
      id="app-environment-import"
      open={props.open}
      onOpenChange={props.onOpenChange}
      taken={props.taken}
      nameOf={(key) => key.toUpperCase()}
      refusalOf={(key, value) =>
        !/^[A-Z][A-Z0-9_]*$/.test(key)
          ? tr("app.environment.import.invalidName")
          : !value
            ? tr("app.environment.import.emptyValue")
            : reserved.has(key)
              ? tr("app.environment.import.reserved")
              : undefined
      }
      loading={importAction.loading}
      onImport={async (entries) => (await importAction.run(entries)).ok}
    />
  );
};

export default AppEnvironmentImport;
