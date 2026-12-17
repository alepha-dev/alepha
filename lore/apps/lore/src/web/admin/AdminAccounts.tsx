import { Badge, TimeAgo } from "@alepha/ui";
import { AdminPage } from "@alepha/ui/admin";
import {
  DataTable,
  type DataTableFilterFields,
  type DataTableFilterValues,
} from "@alepha/ui/table";
import type { AdminAccountController } from "@lore/core/api";
import type { AdminAccountResource } from "@lore/core/schemas";
import { z } from "alepha";
import { useClient } from "alepha/react";
import { KeyRound } from "lucide-react";
import { useCallback } from "react";

/**
 * Every account on the instance (#Q4961, epic #E206): which project holds
 * it, what it serves, its status and how many projects borrow it. Read-only,
 * and never a secret: an account is managed by its home project, on
 * Settings > Accounts. Literal English, like the rest of the Lore admin.
 */
export const AdminAccounts = () => {
  const client = useClient<AdminAccountController>();

  const filterFields = {
    search: {
      preset: "search",
      placeholder: "Search accounts…",
      control: { inputProps: { "aria-label": "Search accounts by name" } },
    },
    provider: {
      schema: z.enum(["cloudflare", "claude", "copilot"]),
      label: "Provider",
      icon: KeyRound,
      items: [
        { value: "cloudflare", label: "Cloudflare" },
        { value: "claude", label: "Claude" },
        { value: "copilot", label: "Copilot" },
      ],
      control: { clearLabel: "Any provider" },
    },
  } satisfies DataTableFilterFields;

  const fetcher = useCallback(
    async (params: {
      page: number;
      size: number;
      sort?: string;
      filters?: DataTableFilterValues<typeof filterFields>;
    }) =>
      client.findAccounts({
        query: {
          page: params.page,
          size: params.size,
          sort: params.sort,
          search: params.filters?.search || undefined,
          provider: params.filters?.provider || undefined,
        },
      }),
    [client],
  );

  return (
    <AdminPage>
      <DataTable<AdminAccountResource, typeof filterFields>
        className="min-h-0 flex-1"
        persistenceKey="lore.admin.accounts"
        fetch={fetcher}
        filters={{ fields: filterFields }}
        columns={{
          name: {
            label: "Name",
            sortable: true,
            mobile: "title",
            cell: (account) => (
              <span className="font-medium" data-testid="admin-account-row">
                {account.name}
              </span>
            ),
          },
          provider: {
            label: "Provider",
            cell: (account) => <span>{account.provider}</span>,
          },
          capabilities: {
            label: "Capabilities",
            mobile: "badge",
            cell: (account) => (
              <span className="flex flex-wrap gap-1">
                {account.capabilities.map((capability) => (
                  <Badge key={capability} variant="outline">
                    {capability}
                  </Badge>
                ))}
              </span>
            ),
          },
          hint: {
            label: "Secret",
            cell: (account) =>
              account.hint ? (
                <span className="text-muted-foreground font-mono text-xs">
                  ...{account.hint}
                </span>
              ) : null,
          },
          status: {
            label: "Status",
            mobile: "badge",
            cell: (account) => (
              <Badge
                variant="tint"
                tone={
                  account.status === "active"
                    ? "success"
                    : account.status === "invalid"
                      ? "danger"
                      : "neutral"
                }
                data-testid="admin-account-status"
              >
                {account.status}
              </Badge>
            ),
          },
          project: {
            label: "Home",
            cell: (account) => <span>{account.project.title}</span>,
          },
          loans: {
            label: "Lent to",
            cell: (account) => (
              <span className="tabular-nums">{account.loans}</span>
            ),
          },
          lastUsedAt: {
            label: "Last used",
            cell: (account) =>
              account.lastUsedAt ? (
                <TimeAgo
                  value={account.lastUsedAt}
                  className="text-muted-foreground text-xs"
                />
              ) : null,
          },
          createdAt: {
            label: "Created",
            sortable: true,
            mobile: "meta",
            cell: (account) => (
              <TimeAgo
                value={account.createdAt}
                className="text-muted-foreground text-xs"
              />
            ),
          },
        }}
      />
    </AdminPage>
  );
};

export default AdminAccounts;
