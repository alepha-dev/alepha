import {
  Badge,
  Button,
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  TimeAgo,
  useDialog,
  useToast,
} from "@alepha/ui";
import type { AdminReportController } from "@lore/core/api";
import type { AdminReportResource } from "@lore/core/schemas";
import { DiscussionAttachments } from "@lore/core/web";
import { useAction, useClient } from "alepha/react";

export interface AdminReportDialogProps {
  report: AdminReportResource;
  onClose: () => void;
  /**
   * The report was answered: the list reads it again.
   */
  onAnswered: () => void;
}

/**
 * One report: the copy of what was written, as text and never rendered, the
 * files it carried, and the two answers. The content is shown here only: an
 * admin has no way into the conversation it comes from.
 */
const AdminReportDialog = (props: AdminReportDialogProps) => {
  const { report } = props;
  const client = useClient<AdminReportController>();
  const dialog = useDialog();
  const toaster = useToast();

  const remove = useAction<[], void>(
    {
      handler: async () => {
        const confirmed = await dialog.confirm({
          title: "Remove this content?",
          description:
            "The message or comment disappears from its conversation, with its files. A notification already sent keeps its extract. This cannot be undone.",
          confirmLabel: "Remove",
          destructive: true,
        });
        if (!confirmed) return;
        await client.removeReportedContent({ params: { id: report.id } });
        toaster.success("Content removed");
        props.onAnswered();
      },
    },
    [client, dialog, report.id],
  );
  const dismiss = useAction<[], void>(
    {
      handler: async () => {
        await client.dismissReport({ params: { id: report.id } });
        toaster.success("Report dismissed");
        props.onAnswered();
      },
    },
    [client, report.id],
  );
  const busy = remove.loading || dismiss.loading;

  const facts: Array<[label: string, value: string]> = [
    [
      "Written by",
      [report.bot, report.reported?.name].filter(Boolean).join(", for ") ||
        "Deleted account",
    ],
    ["Where", `${report.place} in ${report.project.title}`],
    ["Reported by", report.reporter?.name ?? "Deleted account"],
    ...(report.note ? [["Details", report.note] as [string, string]] : []),
    ...(report.status === "open"
      ? []
      : [
          ["Answered by", report.resolvedBy?.name ?? "Deleted account"] as [
            string,
            string,
          ],
        ]),
  ];

  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open && !busy) props.onClose();
      }}
    >
      <DialogContent className="sm:max-w-xl" data-testid="admin-report-dialog">
        <DialogHeader>
          <DialogTitle>Reported content</DialogTitle>
          <DialogDescription>
            A copy taken when it was reported,{" "}
            <TimeAgo value={report.createdAt} />. The original may have changed
            since.
          </DialogDescription>
        </DialogHeader>
        <div className="flex gap-2">
          <Badge variant="outline">{report.reason}</Badge>
          <Badge variant="tint" tone="neutral">
            {report.status}
          </Badge>
        </div>
        {report.content.trim() && (
          <p
            className="border-border bg-muted/40 max-h-72 overflow-y-auto rounded-md border px-4 py-3 text-sm break-words whitespace-pre-wrap"
            // oxlint-disable-next-line jsx-a11y/no-noninteractive-tabindex -- a scroll region must take focus for the keyboard to scroll it (WCAG 2.1.1)
            tabIndex={0}
            data-testid="admin-report-content"
          >
            {report.content}
          </p>
        )}
        {report.files.length > 0 && report.status !== "removed" && (
          <DiscussionAttachments items={report.files} />
        )}
        <dl className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-1.5 text-sm">
          {facts.map(([label, value]) => (
            <div key={label} className="contents">
              <dt className="text-muted-foreground">{label}</dt>
              <dd className="min-w-0 break-words">{value}</dd>
            </div>
          ))}
        </dl>
        {report.status === "open" && (
          <DialogFooter>
            <Button
              type="button"
              variant="outlined"
              disabled={busy}
              loading={dismiss.loading}
              data-testid="admin-report-dismiss"
              onClick={() => void dismiss.run()}
            >
              Dismiss
            </Button>
            <Button
              type="button"
              intent="danger"
              disabled={busy}
              loading={remove.loading}
              data-testid="admin-report-remove"
              onClick={() => void remove.run()}
            >
              Remove content
            </Button>
          </DialogFooter>
        )}
      </DialogContent>
    </Dialog>
  );
};

export default AdminReportDialog;
