import {
  Button,
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  useToast,
} from "@alepha/ui";
import { Control } from "@alepha/ui/form";
import { z } from "alepha";
import { useClient } from "alepha/react";
import { useForm, useFormState, useFormValues } from "alepha/react/form";
import { useI18n } from "alepha/react/i18n";

import type { ReportController } from "../../../../../api/controllers/ReportController.ts";
import type { ContentReportKind } from "../../../../../api/schemas/contentReportKindSchema.ts";
import { contentReportReasonSchema } from "../../../../../api/schemas/contentReportReasonSchema.ts";

export interface ReportDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  kind: ContentReportKind;
  /**
   * The message's id, or the comment's.
   */
  id: string;
}

/**
 * Reports a message or a comment to the admins of this Lore: why, and a word
 * more if the member wants. It says who receives a copy before it is sent,
 * since a direct message or a private room is one of the things reported.
 */
const ReportDialog = (props: ReportDialogProps) => {
  const { tr } = useI18n();
  const toaster = useToast();
  const api = useClient<ReportController>();

  const form = useForm(
    {
      schema: z.object({
        reason: contentReportReasonSchema,
        note: z.string().trim().max(1000).optional(),
      }),
      handler: async (values) => {
        await api.reportContent({
          body: {
            kind: props.kind,
            id: props.id,
            reason: values.reason,
            ...(values.note ? { note: values.note } : {}),
          },
        });
        toaster.success(tr("report.sent"));
        props.onOpenChange(false);
      },
    },
    [props.open, props.kind, props.id],
  );
  const state = useFormState(form);
  const values = useFormValues(form) as { reason?: string };

  return (
    <Dialog
      open={props.open}
      onOpenChange={(next) => {
        if (state.loading) return;
        props.onOpenChange(next);
      }}
    >
      <DialogContent className="sm:max-w-md" data-testid="report-dialog">
        <DialogHeader>
          <DialogTitle>
            {props.kind === "comment"
              ? tr("report.title.comment")
              : tr("report.title.message")}
          </DialogTitle>
          <DialogDescription>{tr("report.description")}</DialogDescription>
        </DialogHeader>
        <form {...form.props} className="flex flex-col gap-4">
          <Control
            select
            input={form.input.reason}
            label={tr("report.reason")}
            placeholder={tr("report.reason.placeholder")}
            disabled={state.loading}
            inputProps={{ "data-testid": "report-reason" }}
            items={contentReportReasonSchema.options.map((value) => ({
              value,
              label: tr(`report.reason.${value}`),
            }))}
          />
          <Control
            area
            rows={3}
            input={form.input.note}
            label={tr("report.note")}
            placeholder={tr("report.note.placeholder")}
            disabled={state.loading}
            inputProps={{ "data-testid": "report-note" }}
          />
          <DialogFooter>
            <Button
              type="button"
              variant="outlined"
              disabled={state.loading}
              onClick={() => props.onOpenChange(false)}
            >
              {tr("report.cancel")}
            </Button>
            <Button
              type="submit"
              disabled={!values.reason}
              loading={state.loading}
              data-testid="report-submit"
            >
              {tr("report.submit")}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
};

export default ReportDialog;
