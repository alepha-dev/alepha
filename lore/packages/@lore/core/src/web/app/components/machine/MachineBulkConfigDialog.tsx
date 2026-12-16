import {
  Button,
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@alepha/ui";
import { Control } from "@alepha/ui/form";
import { useForm, useFormState } from "alepha/react/form";
import { useI18n } from "alepha/react/i18n";

import type { I18n } from "../../services/I18n.ts";
import { machineBulkConfigFormSchema } from "./machineBulkConfigFormSchema.ts";

export interface MachineBulkConfigDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** What the confirm says: the machines it touches and those left out. */
  description: string;
  /**
   * Called with Bay's colon paths to set, only the fields filled in: a
   * patch, never a whole configuration.
   */
  onSubmit: (set: Record<string, unknown>) => Promise<void>;
}

/**
 * Lanes and memory cap for the selected machines (#Q5276), sent through the
 * configuration patch, so every other key of each machine stays as it is.
 */
const MachineBulkConfigDialog = (props: MachineBulkConfigDialogProps) => {
  const { tr } = useI18n<I18n, "en">();
  const form = useForm({
    schema: machineBulkConfigFormSchema,
    initialValues: {},
    handler: async (values) => {
      const set: Record<string, unknown> = {};
      for (const lane of ["write", "read", "chat"] as const) {
        if (values[lane] !== undefined) {
          set[`runners:concurrency:${lane}`] = values[lane];
        }
      }
      if (values.memoryMax?.trim()) {
        set["runners:memoryMax"] = values.memoryMax.trim();
      }
      if (Object.keys(set).length === 0) return;
      await props.onSubmit(set);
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
      <DialogContent className="sm:max-w-md" data-testid="machine-bulk-config">
        <DialogHeader>
          <DialogTitle>{tr("machines.bulk.config")}</DialogTitle>
          <DialogDescription>{props.description}</DialogDescription>
        </DialogHeader>
        <form {...form.props} className="flex flex-col gap-4">
          <div className="grid grid-cols-3 gap-3">
            <Control
              input={form.input.write}
              label={tr("machines.bulk.lane.write")}
              disabled={state.loading}
            />
            <Control
              input={form.input.read}
              label={tr("machines.bulk.lane.read")}
              disabled={state.loading}
            />
            <Control
              input={form.input.chat}
              label={tr("machines.bulk.lane.chat")}
              disabled={state.loading}
            />
          </div>
          <Control
            input={form.input.memoryMax}
            label={tr("machines.bulk.memoryMax")}
            placeholder="85%"
            disabled={state.loading}
          />
          <DialogFooter>
            <Button
              type="button"
              variant="outlined"
              disabled={state.loading}
              onClick={() => props.onOpenChange(false)}
            >
              {tr("machines.bulk.cancel")}
            </Button>
            <Button
              type="submit"
              loading={state.loading}
              data-testid="machine-bulk-config-submit"
            >
              {tr("machines.bulk.apply")}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
};

export default MachineBulkConfigDialog;
