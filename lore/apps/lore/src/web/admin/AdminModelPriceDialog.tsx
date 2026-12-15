import {
  Button,
  Dialog,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@alepha/ui";
import { Control } from "@alepha/ui/form";
import type { AdminModelPriceController } from "@lore/plan/api";
import type { ModelPriceResource } from "@lore/plan/schemas";
import { z } from "alepha";
import { useClient } from "alepha/react";
import { useForm, useFormState } from "alepha/react/form";

export interface AdminModelPriceDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /**
   * The row edited, or none to add one.
   */
  price?: ModelPriceResource;
  /**
   * Called once the server took the row.
   */
  onSaved: () => void;
}

/**
 * Adds or edits one model's price (#Q5136): its id, its aliases (one per
 * line), dollars per million tokens and per request. Literal English, like
 * the rest of the Lore admin.
 */
const AdminModelPriceDialog = (props: AdminModelPriceDialogProps) => {
  const api = useClient<AdminModelPriceController>();
  const price = props.price;

  const form = useForm({
    schema: z.object({
      model: z.string().trim().min(1).max(128),
      // Past 256, `Control` draws a textarea: one alias per line.
      aliases: z.string().max(4000).optional(),
      inputPerMTok: z.number().min(0),
      outputPerMTok: z.number().min(0),
      cacheReadPerMTok: z.number().min(0).optional(),
      cacheWritePerMTok: z.number().min(0).optional(),
      perRequest: z.number().min(0).optional(),
    }),
    initialValues: {
      model: price?.model ?? "",
      aliases: (price?.aliases ?? []).join("\n"),
      inputPerMTok: price?.inputPerMTok ?? 0,
      outputPerMTok: price?.outputPerMTok ?? 0,
      cacheReadPerMTok: price?.cacheReadPerMTok,
      cacheWritePerMTok: price?.cacheWritePerMTok,
      perRequest: price?.perRequest,
    },
    handler: async (values) => {
      const body = {
        ...values,
        aliases: (values.aliases ?? "")
          .split(/[\n,]/)
          .map((it) => it.trim())
          .filter(Boolean),
      };
      if (price) {
        await api.updateModelPrice({ params: { id: price.id }, body });
      } else {
        await api.createModelPrice({ body });
      }
      props.onSaved();
      props.onOpenChange(false);
    },
  });
  const state = useFormState(form);

  return (
    <Dialog
      open={props.open}
      onOpenChange={(next) => {
        if (state.loading) return;
        props.onOpenChange(next);
      }}
    >
      <DialogContent
        className="sm:max-w-lg"
        data-testid="admin-model-price-dialog"
      >
        <DialogHeader>
          <DialogTitle>
            {price ? `Edit ${price.model}` : "Add a model price"}
          </DialogTitle>
        </DialogHeader>
        <form {...form.props} className="flex flex-col gap-4">
          <Control
            input={form.input.model}
            label="Model"
            description="The id an agent reports, e.g. claude-opus-5-5."
            disabled={state.loading}
          />
          <Control
            input={form.input.aliases}
            label="Aliases"
            description="Other ids for the same model, one per line: a dated id, a display name."
            disabled={state.loading}
          />
          <div className="grid grid-cols-2 gap-4">
            <Control
              input={form.input.inputPerMTok}
              label="Input, $ per million"
              disabled={state.loading}
            />
            <Control
              input={form.input.outputPerMTok}
              label="Output, $ per million"
              disabled={state.loading}
            />
            <Control
              input={form.input.cacheReadPerMTok}
              label="Cache read, $ per million"
              description="Empty: priced as input."
              disabled={state.loading}
            />
            <Control
              input={form.input.cacheWritePerMTok}
              label="Cache write, $ per million"
              description="Empty: priced as input."
              disabled={state.loading}
            />
            <Control
              input={form.input.perRequest}
              label="Per request, $"
              description="For a model billed by the request."
              disabled={state.loading}
            />
          </div>
          <DialogFooter>
            <Button
              type="button"
              variant="outlined"
              disabled={state.loading}
              onClick={() => props.onOpenChange(false)}
            >
              Cancel
            </Button>
            <Button
              type="submit"
              loading={state.loading}
              data-testid="admin-model-price-submit"
            >
              Save
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
};

export default AdminModelPriceDialog;
