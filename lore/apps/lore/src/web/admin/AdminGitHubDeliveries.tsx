import { Badge, TimeAgo } from "@alepha/ui";
import { SettingsHeading } from "@alepha/ui/settings";
import { DataTable } from "@alepha/ui/table";
import type { AdminGitHubController } from "@lore/core/api";
import type { GitHubDeliveryResource } from "@lore/core/schemas";
import { useClient, useQuery } from "alepha/react";
import { Webhook } from "lucide-react";

/**
 * Admin > GitHub's last deliveries (#Q4364): event, repository, outcome and
 * attempts, never the body. Read once when the page opens.
 *
 * A `DataTable` since #Q4661: it scrolls inside itself, so the fiftieth
 * delivery is reachable however short the window, which the plain table
 * inside a growing card was not.
 */
const AdminGitHubDeliveries = () => {
  const client = useClient<AdminGitHubController>();
  const deliveries = useQuery(
    {
      key: ["admin-github-deliveries"],
      handler: () => client.listGitHubDeliveries(),
    },
    [client],
  );

  return (
    <div
      // Stacked below `lg`, the settings above take their full height: a
      // floor keeps the table from being squeezed to nothing there, the
      // page scrolling instead. Beside them, it fills the column.
      className="flex min-h-[32rem] flex-1 flex-col gap-2 lg:min-h-0"
      data-testid="admin-github-deliveries"
    >
      <SettingsHeading
        title="Deliveries"
        description="The last 50 events GitHub sent, newest first. The body is never kept."
      />
      <DataTable<GitHubDeliveryResource>
        className="min-h-0 flex-1"
        data={deliveries.data?.items ?? []}
        query={deliveries}
        pagination={false}
        rowKey={(item) => item.id}
        emptyState={{
          icon: Webhook,
          title: "No delivery yet",
          description:
            "GitHub sends one for each event of a repository a project connected.",
        }}
        columns={{
          event: {
            label: "Event",
            mobile: "title",
            cell: (item) => (
              <span className="font-mono text-xs">
                {item.event}
                {item.action ? `.${item.action}` : ""}
              </span>
            ),
          },
          repository: {
            label: "Repository",
            cell: (item) => item.repository ?? "",
          },
          status: {
            label: "Outcome",
            mobile: "badge",
            cell: (item) => (
              <span title={item.lastError ?? undefined}>
                <Badge
                  variant="tint"
                  tone={
                    item.status === "handled"
                      ? "success"
                      : item.status === "failed"
                        ? "danger"
                        : item.status === "pending" ||
                            item.status === "handling"
                          ? "warning"
                          : "neutral"
                  }
                >
                  {item.status}
                </Badge>
              </span>
            ),
          },
          attempts: {
            label: "Attempts",
            align: "right",
            cell: (item) => item.attempts,
          },
          receivedAt: {
            label: "Received",
            mobile: "meta",
            cell: (item) => <TimeAgo value={item.receivedAt} />,
          },
        }}
      />
    </div>
  );
};

export default AdminGitHubDeliveries;
