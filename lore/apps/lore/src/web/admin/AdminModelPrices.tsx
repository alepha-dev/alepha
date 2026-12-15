import { useDialog } from "@alepha/ui";
import { AdminPage } from "@alepha/ui/admin";
import { DataTable, type RowActionEntry } from "@alepha/ui/table";
import type { AdminModelPriceController } from "@lore/plan/api";
import type { ModelPriceResource } from "@lore/plan/schemas";
import { useAction, useClient, useQuery, useQueryClient } from "alepha/react";
import { CircleDollarSign, Pencil, Plus, Trash2 } from "lucide-react";
import { useState } from "react";

import AdminModelPriceDialog from "./AdminModelPriceDialog.tsx";

/**
 * The instance's model price table (#E212, #Q5136): what a quest's usage
 * entries with tokens and no dollars of their own are priced at, so
 * subscription work compares with billed work. A model missing here stays
 * unknown, never guessed; adding its row prices the entries still unknown
 * for it. Changing a price recomputes nothing already priced. Literal
 * English, like the rest of the Lore admin.
 */
export const AdminModelPrices = () => {
  const client = useClient<AdminModelPriceController>();
  const dialog = useDialog();
  const queries = useQueryClient();
  const [editing, setEditing] = useState<
    { price?: ModelPriceResource } | undefined
  >();
  const key = ["admin-model-prices"];

  const list = useQuery({ key, handler: () => client.findModelPrices({}) }, [
    client,
  ]);

  const remove = useAction<[price: ModelPriceResource], void>(
    {
      handler: async (_ctx, price) => {
        const confirmed = await dialog.confirm({
          title: `Remove the price of ${price.model}?`,
          description:
            "Entries it already priced keep their cost; new entries for this model stay unknown.",
          confirmLabel: "Remove",
          destructive: true,
        });
        if (!confirmed) return;
        await client.deleteModelPrice({ params: { id: price.id } });
      },
      invalidates: [key],
    },
    [client],
  );

  const dollars = (value?: number) =>
    value === undefined ? (
      <span className="text-muted-foreground">-</span>
    ) : (
      <span className="tabular-nums">${value}</span>
    );

  const rowActions = (
    price: ModelPriceResource,
  ): RowActionEntry<ModelPriceResource>[] => [
    {
      icon: Pencil,
      label: "Edit",
      disabled: () => remove.loading,
      onClick: () => setEditing({ price }),
    },
    {
      icon: Trash2,
      label: "Remove",
      destructive: true,
      disabled: () => remove.loading,
      onClick: () => void remove.run(price),
    },
  ];

  return (
    <AdminPage>
      <DataTable<ModelPriceResource>
        className="min-h-0 flex-1"
        data={list.data ?? []}
        query={{ data: list.data, loading: list.loading }}
        rowKey={(row) => row.id}
        defaultSize={100}
        actions={[
          {
            icon: Plus,
            label: "Add a model",
            primary: true,
            onClick: () => setEditing({}),
          },
        ]}
        emptyState={{
          icon: CircleDollarSign,
          title: "No model prices",
          description:
            "Usage entries with tokens and no dollars stay unknown until their model has a price.",
        }}
        rowActions={rowActions}
        columns={{
          model: {
            label: "Model",
            sortable: true,
            sortValue: (row) => row.model,
            cell: (row) => (
              <span className="flex flex-col">
                <span
                  className="font-mono text-sm font-medium"
                  data-testid="admin-model-price-row"
                >
                  {row.model}
                </span>
                {row.aliases.length > 0 ? (
                  <span className="text-muted-foreground font-mono text-xs">
                    {row.aliases.join(", ")}
                  </span>
                ) : null}
              </span>
            ),
          },
          inputPerMTok: {
            label: "Input /M",
            cell: (row) => dollars(row.inputPerMTok),
          },
          outputPerMTok: {
            label: "Output /M",
            cell: (row) => dollars(row.outputPerMTok),
          },
          cacheReadPerMTok: {
            label: "Cache read /M",
            cell: (row) => dollars(row.cacheReadPerMTok),
          },
          cacheWritePerMTok: {
            label: "Cache write /M",
            cell: (row) => dollars(row.cacheWritePerMTok),
          },
          perRequest: {
            label: "Per request",
            cell: (row) => dollars(row.perRequest),
          },
        }}
      />
      {editing ? (
        <AdminModelPriceDialog
          open
          price={editing.price}
          onOpenChange={(open) => {
            if (!open) setEditing(undefined);
          }}
          onSaved={() => void queries.invalidate(key)}
        />
      ) : null}
    </AdminPage>
  );
};

export default AdminModelPrices;
