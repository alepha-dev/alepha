import * as React from "react";

void React;

import { useI18n } from "alepha/react/i18n";
import type { ReactNode } from "react";

import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "../core/Table.tsx";
import { formatAiMoney } from "./adminAiMoney.ts";

export interface AdminAiUsageTableRow {
  key: string;
  label: ReactNode;
  inputTokens: number;
  outputTokens: number;
  cachedInputTokens: number;
  calls: number;
  cost?: number;
  /**
   * Conversations, on the per-user table only.
   */
  conversations?: number;
}

export interface AdminAiUsageTableProps {
  /**
   * The first column's heading ("User", "Model"), already localised.
   */
  heading: string;
  rows: AdminAiUsageTableRow[];
  currency: string;
  /**
   * Whether the table has a Conversations column.
   */
  conversations?: boolean;
}

/**
 * One breakdown of the admin AI usage page: a row per user or per model,
 * tokens in, cached, out, calls, and the estimated spend when it is known.
 */
export const AdminAiUsageTable = (props: AdminAiUsageTableProps) => {
  const { tr, l } = useI18n();
  const number = (value: number) => l(value);
  const money = (value: number | undefined) =>
    formatAiMoney(l, value, props.currency);

  return (
    <div className="bg-card overflow-x-auto rounded-md border">
      <Table>
        <TableHeader>
          <TableRow>
            <TableHead>{props.heading}</TableHead>
            {props.conversations && (
              <TableHead className="text-end">
                {tr("admin.ai.colConversations", {
                  default: "Conversations",
                })}
              </TableHead>
            )}
            <TableHead className="text-end">
              {tr("admin.ai.colCalls", { default: "Calls" })}
            </TableHead>
            <TableHead className="text-end">
              {tr("admin.ai.colInput", { default: "Input" })}
            </TableHead>
            <TableHead className="text-end">
              {tr("admin.ai.colCached", { default: "Cached" })}
            </TableHead>
            <TableHead className="text-end">
              {tr("admin.ai.colOutput", { default: "Output" })}
            </TableHead>
            <TableHead className="text-end">
              {tr("admin.ai.colCost", { default: "Est. spend" })}
            </TableHead>
          </TableRow>
        </TableHeader>
        <TableBody>
          {props.rows.map((row) => (
            <TableRow key={row.key}>
              <TableCell className="max-w-64 truncate">{row.label}</TableCell>
              {props.conversations && (
                <TableCell className="text-end tabular-nums">
                  {number(row.conversations ?? 0)}
                </TableCell>
              )}
              <TableCell className="text-end tabular-nums">
                {number(row.calls)}
              </TableCell>
              <TableCell className="text-end tabular-nums">
                {number(row.inputTokens)}
              </TableCell>
              <TableCell className="text-muted-foreground text-end tabular-nums">
                {number(row.cachedInputTokens)}
              </TableCell>
              <TableCell className="text-end tabular-nums">
                {number(row.outputTokens)}
              </TableCell>
              <TableCell className="text-end tabular-nums">
                {money(row.cost)}
              </TableCell>
            </TableRow>
          ))}
        </TableBody>
      </Table>
    </div>
  );
};
