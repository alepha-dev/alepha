import { useToast } from "@alepha/ui";
import { useAction, useClient } from "alepha/react";
import { useI18n } from "alepha/react/i18n";

import type { StackVariableController } from "../../../../../api/controllers/StackVariableController.ts";
import DotenvImportDialog from "../../shared/DotenvImportDialog.tsx";
import type { StackTarget } from "./stackTarget.ts";

export interface StackVariablesImportProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  target: StackTarget;
  /** The names already set. */
  taken: string[];
}

/**
 * Import a `.env` into a stack's environment, all or nothing. A name keeps its
 * case: `${db_password}` is not `${DB_PASSWORD}` in a compose file.
 */
const StackVariablesImport = (props: StackVariablesImportProps) => {
  const { tr } = useI18n();
  const toaster = useToast();
  const api = useClient<StackVariableController>();
  const { target } = props;

  const load = useAction<
    [entries: Array<{ key: string; value: string }>],
    boolean
  >(
    {
      handler: async (_ctx, entries) => {
        await api.importStackVariables({ params: target, body: { entries } });
        toaster.success(
          tr("stacks.variables.imported", { args: [String(entries.length)] }),
        );
        return true;
      },
      invalidates: [
        ["stack-variables", target.projectId, target.environmentId],
      ],
    },
    [api, target, toaster, tr],
  );

  return (
    <DotenvImportDialog
      id="stack-variables-import"
      open={props.open}
      onOpenChange={props.onOpenChange}
      taken={props.taken}
      refusalOf={(key, value) =>
        !/^[A-Za-z_][A-Za-z0-9_]*$/.test(key)
          ? tr("app.environment.import.invalidName")
          : !value
            ? tr("app.environment.import.emptyValue")
            : undefined
      }
      loading={load.loading}
      onImport={async (entries) => (await load.run(entries)).ok}
    />
  );
};

export default StackVariablesImport;
