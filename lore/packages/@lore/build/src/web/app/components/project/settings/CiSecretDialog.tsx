import {
  Button,
  Dialog,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  useToast,
} from "@alepha/ui";
import { Control } from "@alepha/ui/form";
import { z } from "alepha";
import { useClient } from "alepha/react";
import { useForm, useFormState } from "alepha/react/form";
import { useI18n } from "alepha/react/i18n";

import type { CiSecretController } from "../../../../../api/controllers/CiSecretController.ts";
import { ciSecretNameSchema } from "../../../../../api/schemas/ciSecretNameSchema.ts";

export interface CiSecretDialogProps {
  projectId: number;
  /**
   * The secret whose value is replaced; a new one without it.
   */
  secret?: { name: string; protectedOnly: boolean };
  onClose: () => void;
  onSaved: () => void;
}

const ciSecretFormSchema = z.object({
  name: ciSecretNameSchema,
  value: z.string().min(1).max(65_536),
  protectedOnly: z.boolean().default(true),
});

/**
 * Adds a CI secret, or replaces the value of one (#Q6207). Mounted only while
 * it is open, so the typed value goes with it: no read ever answers it.
 */
export const CiSecretDialog = (props: CiSecretDialogProps) => {
  const { tr } = useI18n();
  const toast = useToast();
  const secretApi = useClient<CiSecretController>();
  const { secret } = props;

  const form = useForm({
    schema: ciSecretFormSchema,
    initialValues: {
      name: secret?.name ?? "",
      value: "",
      protectedOnly: secret?.protectedOnly ?? true,
    },
    handler: async (values) => {
      const name = values.name.trim();
      await secretApi.setCiSecret({
        params: { projectId: props.projectId, name },
        body: { value: values.value, protectedOnly: values.protectedOnly },
      });
      toast.success(tr("code.ci.secrets.saved", { args: [name] }));
      props.onSaved();
      props.onClose();
    },
  });
  const { loading } = useFormState(form, ["loading"]);

  return (
    <Dialog open onOpenChange={(open) => !open && props.onClose()}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>
            {secret
              ? tr("code.ci.secrets.replaceTitle", { args: [secret.name] })
              : tr("code.ci.secrets.add")}
          </DialogTitle>
        </DialogHeader>
        <form {...form.props} className="flex flex-col gap-4">
          {!secret && (
            <Control
              input={form.input.name}
              label={tr("code.ci.secrets.nameLabel")}
              placeholder="NPM_TOKEN"
              inputProps={{ autoFocus: true }}
            />
          )}
          <Control
            input={form.input.value}
            password
            area
            label={tr("code.ci.secrets.valueLabel")}
          />
          <Control
            input={form.input.protectedOnly}
            switch
            label={tr("code.ci.secrets.protected")}
            description={tr("code.ci.secrets.protectedHelp")}
          />
          <DialogFooter>
            <Button type="button" variant="outlined" onClick={props.onClose}>
              {tr("common.cancel")}
            </Button>
            <Button type="submit" loading={loading}>
              {secret
                ? tr("code.ci.secrets.replace")
                : tr("code.ci.secrets.add")}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
};
