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
import { useAction, useClient } from "alepha/react";
import { useForm, useFormValues } from "alepha/react/form";
import { useI18n } from "alepha/react/i18n";
import { useState } from "react";

import type { HostController } from "../../../../api/controllers/HostController.ts";
import type { HostResource } from "../../../../api/schemas/hostResourceSchema.ts";
import type { I18n } from "../../services/I18n.ts";
import { hostRenameFormSchema } from "../shared/hostRenameFormSchema.ts";

export interface BayRenameDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  host: HostResource;
  /**
   * Called with the renamed host once the server accepted.
   */
  onRenamed: (host: HostResource) => void;
}

/**
 * Rename a host, its slug and its display name (#Q4677), for a member whose
 * rank grants `host:update` in its home project. The server refuses a slug
 * the home project already has, shown in place; the machine and the prompts
 * pinned to the old slug follow on their own.
 */
const BayRenameDialog = (props: BayRenameDialogProps) => {
  const { tr } = useI18n<I18n, "en">();
  const toaster = useToast();
  const api = useClient<HostController>();
  const [error, setError] = useState<string | undefined>();

  const [initialValues] = useState(() => ({
    slug: props.host.slug,
    label: props.host.label ?? "",
  }));
  const form = useForm({
    schema: hostRenameFormSchema,
    initialValues,
    handler: () => undefined,
  });
  const values = useFormValues(form);

  const rename = useAction<[], void>(
    {
      handler: async () => {
        setError(undefined);
        const updated = await api.updateHost({
          params: { hostId: props.host.id },
          body: { slug: values.slug, label: values.label ?? "" },
        });
        toaster.success(
          tr("bay.rename.toast", { args: [props.host.slug, updated.slug] }),
        );
        props.onRenamed(updated);
        props.onOpenChange(false);
      },
      onError: (caught) =>
        setError(caught instanceof Error ? caught.message : String(caught)),
    },
    [api, props.host.id, props.host.slug, values.slug, values.label],
  );

  return (
    <Dialog
      open={props.open}
      onOpenChange={(next) => {
        if (rename.loading) return;
        props.onOpenChange(next);
      }}
    >
      <DialogContent className="sm:max-w-lg" data-testid="bay-rename-dialog">
        <DialogHeader>
          <DialogTitle>
            {tr("bay.rename.title", { args: [props.host.slug] })}
          </DialogTitle>
        </DialogHeader>
        <div className="flex flex-col gap-3">
          <Control
            input={form.input.slug}
            label={tr("bay.rename.slug")}
            disabled={rename.loading}
            inputProps={{ "data-testid": "bay-rename-slug" }}
          />
          <Control
            input={form.input.label}
            label={tr("bay.rename.label")}
            disabled={rename.loading}
            inputProps={{ "data-testid": "bay-rename-label" }}
          />
          <p className="text-muted-foreground text-xs">
            {tr("bay.rename.keeps")}
          </p>
          {error && (
            <p
              className="text-danger-text text-sm"
              data-testid="bay-rename-error"
            >
              {error}
            </p>
          )}
        </div>
        <DialogFooter>
          <Button
            type="button"
            variant="solid"
            intent="none"
            disabled={rename.loading}
            onClick={() => props.onOpenChange(false)}
          >
            {tr("account.hosts.create.cancel")}
          </Button>
          <Button
            type="button"
            disabled={!values.slug?.trim()}
            loading={rename.loading}
            onClick={() => void rename.run()}
            data-testid="bay-rename-submit"
          >
            {tr("bay.rename.submit")}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
};

export default BayRenameDialog;
