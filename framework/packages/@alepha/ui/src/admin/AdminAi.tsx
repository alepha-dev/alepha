import * as React from "react";

void React;

import { z } from "alepha";
import type { AdminAiController } from "alepha/api/ai";
import { useClient, useQuery } from "alepha/react";
import { useForm } from "alepha/react/form";
import { useI18n } from "alepha/react/i18n";
import { useQueryParams } from "alepha/react/router";
import { Bot } from "lucide-react";

import {
  Empty,
  EmptyDescription,
  EmptyHeader,
  EmptyMedia,
  EmptyTitle,
} from "../core/Empty.tsx";
import { Skeleton } from "../core/Skeleton.tsx";
import { Control } from "../form/Control.tsx";
import { AdminAiDailyChart } from "./AdminAiDailyChart.tsx";
import { formatAiMoney } from "./adminAiMoney.ts";
import { AdminAiUsageTable } from "./AdminAiUsageTable.tsx";
import { AdminPage } from "./AdminPage.tsx";
import { AdminUserCell } from "./AdminUserCell.tsx";

/**
 * The admin AI usage page: who spent what on the assistant over a month.
 *
 * Tokens are the figure, read from what each turn recorded; the spend is an
 * estimate from the prices an operator sets in the `api.ai` parameter, shown
 * only where every model involved has one. The month is in the URL
 * (`?month=YYYY-MM`), the current one by default.
 */
const AdminAi = () => {
  const client = useClient<AdminAiController>();
  const { tr, l } = useI18n();
  const [query, setQuery] = useQueryParams(aiUsagePageQuerySchema, {
    format: "querystring",
  });
  const { data: usage, loading } = useQuery(
    {
      key: ["admin-ai-usage", query.month ?? ""],
      handler: ({ signal }) =>
        client.getAiUsage(
          { query: query.month ? { month: query.month } : {} },
          { request: { signal } },
        ),
    },
    [client, query.month],
  );
  const month = query.month ?? usage?.month;
  const form = useForm(
    {
      schema: aiUsagePageQuerySchema,
      initialValues: { month },
      handler: () => {},
      onChange: (_key, value) =>
        setQuery({ month: value ? String(value) : undefined }),
    },
    [month],
  );

  const money = (value: number | undefined, currency: string) =>
    formatAiMoney(l, value, currency);
  const unknownModel = tr("admin.ai.modelUnknown", {
    default: "(not recorded)",
  });
  const compact = (value: number) =>
    l(value, { number: { notation: "compact", maximumFractionDigits: 1 } });

  const tiles = usage
    ? [
        {
          key: "input",
          label: tr("admin.ai.tileInput", { default: "Input tokens" }),
          value: compact(usage.totals.inputTokens),
          note: tr("admin.ai.tileInputCached", {
            default: `${compact(usage.totals.cachedInputTokens)} from the cache`,
            args: [compact(usage.totals.cachedInputTokens)],
          }),
        },
        {
          key: "output",
          label: tr("admin.ai.tileOutput", { default: "Output tokens" }),
          value: compact(usage.totals.outputTokens),
          note: tr("admin.ai.tileCalls", {
            default: `${l(usage.totals.calls)} model calls`,
            args: [l(usage.totals.calls)],
          }),
        },
        {
          key: "users",
          label: tr("admin.ai.tileUsers", { default: "Active users" }),
          value: l(usage.totals.users),
          note: tr("admin.ai.tileConversations", {
            default: `${l(usage.totals.conversations)} conversations`,
            args: [l(usage.totals.conversations)],
          }),
        },
        {
          key: "cost",
          label: tr("admin.ai.tileCost", { default: "Estimated spend" }),
          value: money(usage.totals.cost, usage.currency),
          note:
            usage.unpricedModels.length > 0
              ? tr("admin.ai.tileCostUnpriced", {
                  default: `No price for ${usage.unpricedModels.map((m) => m || unknownModel).join(", ")}`,
                  args: [
                    usage.unpricedModels
                      .map((m) => m || unknownModel)
                      .join(", "),
                  ],
                })
              : tr("admin.ai.tileCostNote", {
                  default: "From the prices in the api.ai parameter",
                }),
        },
      ]
    : [];

  return (
    // `p-6`: a page of cards, not a table page (see `AdminPage`).
    <AdminPage className="gap-4 p-6">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <p className="text-muted-foreground max-w-2xl text-sm">
          {tr("admin.ai.intro", {
            default:
              "Tokens the assistant spent, per user and per model, over one month (UTC). The spend is an estimate, not a bill.",
          })}
        </p>
        <div className="w-44">
          <Control
            month
            input={form.input.month}
            label={tr("admin.ai.month", { default: "Month" })}
          />
        </div>
      </div>

      {!usage ? (
        loading ? (
          <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
            {["a", "b", "c", "d"].map((k) => (
              <Skeleton key={k} className="h-[96px] rounded-md" />
            ))}
          </div>
        ) : null
      ) : (
        <>
          <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
            {tiles.map((tile) => (
              <div
                key={tile.key}
                data-slot="admin-ai-tile"
                className="bg-card flex flex-col gap-1 rounded-md border px-4 py-3"
              >
                <span className="text-muted-foreground text-xs font-medium">
                  {tile.label}
                </span>
                <span className="text-2xl leading-tight font-semibold tabular-nums">
                  {tile.value}
                </span>
                <span className="text-muted-foreground truncate text-xs">
                  {tile.note}
                </span>
              </div>
            ))}
          </div>

          {usage.totals.calls === 0 ? (
            <Empty className="bg-card flex-none rounded-md border py-12">
              <EmptyHeader>
                <EmptyMedia variant="icon">
                  <Bot />
                </EmptyMedia>
                <EmptyTitle>
                  {tr("admin.ai.emptyTitle", {
                    default: "No AI usage this month",
                  })}
                </EmptyTitle>
                <EmptyDescription>
                  {tr("admin.ai.emptyDescription", {
                    default:
                      "Nobody talked to the assistant in this month, or the app does not record its turns.",
                  })}
                </EmptyDescription>
              </EmptyHeader>
            </Empty>
          ) : (
            <>
              <AdminAiDailyChart month={usage.month} days={usage.byDay} />
              <div className="grid gap-4 xl:grid-cols-2">
                <AdminAiUsageTable
                  heading={tr("admin.ai.colUser", { default: "User" })}
                  conversations
                  currency={usage.currency}
                  rows={usage.byUser.map((row) => ({
                    ...row,
                    key: row.userId,
                    label: (
                      <AdminUserCell userId={row.userId} user={row.user} />
                    ),
                  }))}
                />
                <AdminAiUsageTable
                  heading={tr("admin.ai.colModel", { default: "Model" })}
                  currency={usage.currency}
                  rows={usage.byModel.map((row) => ({
                    ...row,
                    key: row.model,
                    label: (
                      <span className="font-mono text-xs">
                        {row.model || unknownModel}
                      </span>
                    ),
                  }))}
                />
              </div>
            </>
          )}
        </>
      )}
    </AdminPage>
  );
};

export default AdminAi;

const aiUsagePageQuerySchema = z.object({ month: z.string().optional() });
