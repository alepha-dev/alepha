import { Badge, TimeAgo } from "@alepha/ui";
import { AdminPage } from "@alepha/ui/admin";
import {
  DataTable,
  type DataTableFilterFields,
  type DataTableFilterValues,
} from "@alepha/ui/table";
import type { AdminReportController } from "@lore/core/api";
import {
  type AdminReportResource,
  contentReportReasonSchema,
  contentReportStatusSchema,
} from "@lore/core/schemas";
import { useClient } from "alepha/react";
import { CircleDot, Flag } from "lucide-react";
import { useCallback, useState } from "react";

import AdminReportDialog from "./AdminReportDialog.tsx";

/**
 * What members reported (#Q6165): a row opens the
 * report, where its content is read and answered. Literal English, like
 * the rest of the Lore admin.
 */
export const AdminReports = () => {
  const client = useClient<AdminReportController>();
  const [opened, setOpened] = useState<AdminReportResource | undefined>();
  const [answered, setAnswered] = useState(0);

  const filterFields = {
    status: {
      schema: contentReportStatusSchema,
      label: "Status",
      icon: CircleDot,
      items: [
        { value: "open", label: "Open" },
        { value: "removed", label: "Removed" },
        { value: "dismissed", label: "Dismissed" },
      ],
      control: { clearLabel: "Any status" },
    },
    reason: {
      schema: contentReportReasonSchema,
      label: "Reason",
      icon: Flag,
      items: contentReportReasonSchema.options.map((value) => ({
        value,
        label: value,
      })),
      control: { clearLabel: "Any reason" },
    },
  } satisfies DataTableFilterFields;

  const fetcher = useCallback(
    async (params: {
      page: number;
      size: number;
      sort?: string;
      filters?: DataTableFilterValues<typeof filterFields>;
    }) =>
      client.findReports({
        query: {
          page: params.page,
          size: params.size,
          sort: params.sort,
          status: params.filters?.status || undefined,
          reason: params.filters?.reason || undefined,
        },
      }),
    [client],
  );

  return (
    <AdminPage>
      <DataTable<AdminReportResource, typeof filterFields>
        className="min-h-0 flex-1"
        persistenceKey="lore.admin.reports"
        fetch={fetcher}
        refreshSignal={answered}
        filters={{ fields: filterFields }}
        onRowClick={setOpened}
        emptyState={{
          icon: Flag,
          title: "Nothing reported",
          description:
            "A message, a comment or a bot's answer a member reports is listed here.",
        }}
        columns={{
          content: {
            label: "Content",
            mobile: "title",
            cell: (report) => (
              <span
                className="block max-w-80 truncate font-medium"
                data-testid="admin-report-row"
              >
                {report.content.trim() ||
                  report.files.map((file) => file.name).join(", ")}
              </span>
            ),
          },
          status: {
            label: "Status",
            mobile: "badge",
            cell: (report) => (
              <Badge
                variant="tint"
                tone={
                  report.status === "open"
                    ? "warning"
                    : report.status === "removed"
                      ? "danger"
                      : "neutral"
                }
                data-testid="admin-report-status"
              >
                {report.status}
              </Badge>
            ),
          },
          reason: {
            label: "Reason",
            mobile: "badge",
            cell: (report) => <Badge variant="outline">{report.reason}</Badge>,
          },
          reported: {
            label: "Written by",
            mobile: "detail",
            cell: (report) => (
              <span>
                {report.bot ?? report.reported?.name ?? "Deleted account"}
              </span>
            ),
          },
          place: {
            label: "Where",
            cell: (report) => (
              <span>
                {report.place}
                <span className="text-muted-foreground">
                  {" "}
                  in {report.project.title}
                </span>
              </span>
            ),
          },
          reporter: {
            label: "Reported by",
            cell: (report) => (
              <span>{report.reporter?.name ?? "Deleted account"}</span>
            ),
          },
          createdAt: {
            label: "Reported",
            sortable: true,
            mobile: "meta",
            cell: (report) => (
              <TimeAgo
                value={report.createdAt}
                className="text-muted-foreground text-xs"
              />
            ),
          },
        }}
      />
      {opened && (
        <AdminReportDialog
          report={opened}
          onClose={() => setOpened(undefined)}
          onAnswered={() => {
            setOpened(undefined);
            setAnswered((count) => count + 1);
          }}
        />
      )}
    </AdminPage>
  );
};

export default AdminReports;
