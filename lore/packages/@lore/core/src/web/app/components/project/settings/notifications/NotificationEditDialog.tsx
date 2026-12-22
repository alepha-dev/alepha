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
import { type Infer, z } from "alepha";
import { useAction, useAlepha, useClient } from "alepha/react";
import { useForm, useFormValues } from "alepha/react/form";
import { useI18n } from "alepha/react/i18n";

import type { SubscriptionController } from "../../../../../../api/controllers/SubscriptionController.ts";
import type { NotificationTableRow } from "./notificationTableRow.ts";

export interface NotificationEditDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /**
   * The member's row being edited, kept while the dialog closes.
   */
  row?: NotificationTableRow;
  projectId: number;
  /**
   * The read the table draws from, refreshed once the row is saved.
   */
  invalidates: unknown[];
}

const formSchema = z.object({
  inapp: z.boolean().optional(),
  push: z.boolean().optional(),
  email: z.boolean().optional(),
});

const CHANNELS = ["inapp", "push", "email"] as const;

/**
 * How a member is told, changed on their row (#Q6133). Only the ways change:
 * the event, its filter and a pause stay as they are.
 */
const NotificationEditDialog = (props: NotificationEditDialogProps) => {
  const { tr } = useI18n();
  const alepha = useAlepha();
  const subscriptions = useClient<SubscriptionController>();
  const { row } = props;

  const save = useAction<[values: Infer<typeof formSchema>], void>(
    {
      handler: async (_ctx, values) => {
        if (!row) return;
        // This phone's question is for the reader's own row only, as in
        // Notify someone (#Q6075).
        if (values.push && row.mine) {
          await alepha.events.emit("lore:push:wanted", {});
        }
        await subscriptions.setSubscriptionChannels({
          params: { projectId: props.projectId, id: row.id },
          body: { channels: CHANNELS.filter((it) => values[it]) },
        });
        props.onOpenChange(false);
      },
      invalidates: [props.invalidates],
    },
    [subscriptions, alepha, props.projectId, props.onOpenChange, row],
  );

  // Rebuilt each time the dialog opens: `useForm` anchors its values at
  // mount.
  const form = useForm(
    {
      schema: formSchema,
      initialValues: {
        inapp: row?.how.includes("inapp") ?? false,
        push: row?.how.includes("push") ?? false,
        email: row?.how.includes("email") ?? false,
      },
      handler: async (values) => {
        await save.run(values);
      },
    },
    [props.open, row?.id],
  );
  const values = useFormValues(form);
  const busy = save.loading;

  return (
    <Dialog open={props.open} onOpenChange={props.onOpenChange}>
      <DialogContent className="sm:max-w-lg">
        <DialogHeader>
          <DialogTitle>{row?.eventLabel}</DialogTitle>
          <DialogDescription>
            {[row?.recipientLabel, row?.filterLabel].filter(Boolean).join(", ")}
          </DialogDescription>
        </DialogHeader>
        <form
          {...form.props}
          className="flex flex-col gap-3"
          data-testid="notification-edit-form"
        >
          <div className="flex flex-wrap gap-4">
            {CHANNELS.map((channel) => (
              <Control
                key={channel}
                input={form.input[channel]}
                switch
                label={tr(`notifications.channel.${channel}`)}
                disabled={busy}
              />
            ))}
          </div>
          <DialogFooter>
            <Button
              type="button"
              variant="minimal"
              disabled={busy}
              onClick={() => props.onOpenChange(false)}
            >
              {tr("notifications.form.cancel")}
            </Button>
            <Button
              type="submit"
              disabled={!CHANNELS.some((it) => values[it])}
              loading={busy}
              data-testid="notification-edit-save"
            >
              {tr("notifications.form.save")}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
};

export default NotificationEditDialog;
