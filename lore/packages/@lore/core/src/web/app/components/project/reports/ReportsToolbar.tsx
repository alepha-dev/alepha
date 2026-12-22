import {
  Button,
  Tooltip,
  TooltipContent,
  TooltipTrigger,
  useClipboard,
} from "@alepha/ui";
import { Control, ControlDateRange } from "@alepha/ui/form";
import { DataTableFilterBar } from "@alepha/ui/table";
import { z } from "alepha";
import { useInject, useStore } from "alepha/react";
import { type BaseInputField, useForm } from "alepha/react/form";
import { useI18n } from "alepha/react/i18n";
import { useRouter } from "alepha/react/router";
import { Calendar, Link2, RefreshCw } from "lucide-react";
import { useState } from "react";

import type { ReportsUrl } from "../../../../../api/schemas/reportsUrlSchema.ts";
import { currentProjectAtom } from "../../../atoms/currentProjectAtom.ts";
import { hasCapability } from "../../../helpers/projectCapabilities.ts";
import { ReportsTabRegistry } from "../../../registries/ReportsTabRegistry.ts";
import { ReportsUrlQuery } from "../../../services/ReportsUrlQuery.ts";

export interface ReportsToolbarProps {
  /**
   * The active tab's page.
   */
  route: string;
  /**
   * The page query, decoded as `reportsUrlSchema`.
   */
  url: ReportsUrl;
  /**
   * The filters the reader has on this tab's bar.
   */
  shown: readonly string[];
  onShownChange: (shown: string[]) => void;
  /**
   * The query this bar is about to write, before the page has it.
   */
  onWrite: (query: Record<string, string>) => void;
}

/**
 * The bar above the Reports tabs (#Q5973): the period, the filters the active
 * tab honours, the comparison, and what is done with the page. It is a list
 * page's own filter bar, so a filter is added, set and removed the same way
 * here as above the quests.
 *
 * A filter the tab does not honour is not drawn. Its value stays in the page
 * query, so it is back with the tab that does.
 *
 * ⚠️ **It writes on change, and only on change.** A bar that wrote a missing
 * param back from an effect is #156: the outgoing render of a navigation sees
 * the next route's empty query and bounces the user back. The default period
 * is therefore applied where the URL is read, never written into it.
 *
 * ⚠️ `ReportsLayout` keys it on the tab: the options of its filters are hooks,
 * and their number is the tab's.
 */
const ReportsToolbar = (props: ReportsToolbarProps) => {
  const { tr } = useI18n();
  // Untyped on purpose: the active tab is any module's page.
  const router = useRouter<any>();
  const [project] = useStore(currentProjectAtom);
  const registry = useInject(ReportsTabRegistry);
  const reportsUrl = useInject(ReportsUrlQuery);
  const { copy } = useClipboard({
    copiedMessage: tr("reports.toolbar.linkCopied"),
    errorMessage: true,
  });
  const [refreshing, setRefreshing] = useState(false);

  const { route, url } = props;
  const filters = registry.filtersOf(route);
  // Fixed for this mount: the registry fills at boot, and the key is the tab.
  const options = filters.map((filter) => filter.useOptions());

  const form = useForm({
    schema: z.object({
      range: z.text().optional(),
      dates: z.dateRange().optional(),
      compare: z.boolean().optional(),
      ...Object.fromEntries(
        filters.map((filter) => [filter.key, z.text().optional()]),
      ),
    }),
    initialValues: {
      range: url.range ?? reportsUrl.defaultRange,
      dates: url.from && url.to ? [url.from, url.to] : undefined,
      compare: url.compare !== "false",
      ...Object.fromEntries(
        filters.map((filter) => [filter.key, url[filter.key]]),
      ),
    },
    // Nothing is submitted: picking a value IS the write.
    keepDirty: false,
    handler: async () => {},
    onChange: (key, value) => {
      // "Custom range" alone narrows nothing yet: its dates write it.
      if (key === "range" && value === "custom") {
        return;
      }
      const query = reportsUrl.patch(
        url,
        key as keyof ReportsUrl | "dates",
        value as Parameters<typeof reportsUrl.patch>[2],
      );
      props.onWrite(query);
      void router.push(route, { query });
    },
  });
  const inputs = form.input as unknown as Record<string, BaseInputField>;

  const refresh = async () => {
    setRefreshing(true);
    try {
      await reportsUrl.refresh(() => router.reload());
    } finally {
      setRefreshing(false);
    }
  };

  return (
    <div
      data-testid="reports-toolbar"
      // `DataTableToolbar`'s surface, edge to edge: the tab strip closes its
      // top.
      className="[&_:is(input,[role=combobox],[data-slot=date-trigger])]:bg-background dark:[&_:is(input,[role=combobox],[data-slot=date-trigger])]:bg-background chrome flex shrink-0 flex-wrap items-end gap-2 border-b p-2 max-md:flex-nowrap"
    >
      <div className="flex min-w-0 flex-1 flex-wrap items-end gap-2 self-stretch md:min-w-[13.2rem]">
        {/* As tall as a filter beside it, whose box adds its border. */}
        <div className="w-44 max-w-full [&_[role=combobox]]:h-8.5">
          <Control
            input={inputs.range!}
            label=""
            icon={Calendar}
            inputProps={{ "aria-label": tr("reports.filter.period") }}
            items={[
              ...reportsUrl.presets.map((value) => ({
                value,
                label: tr(`reports.filter.range.${value}`),
              })),
              { value: "custom", label: tr("reports.filter.range.custom") },
            ]}
          />
        </div>
        {inputs.range?.props.value === "custom" ? (
          <ControlDateRange input={inputs.dates!} label="" />
        ) : null}
        <DataTableFilterBar
          form={
            form as unknown as Parameters<typeof DataTableFilterBar>[0]["form"]
          }
          fields={filters.map((filter, index) => ({
            key: filter.key,
            label: tr(filter.labelKey),
            placeholder: tr(filter.emptyKey),
            icon: filter.icon,
            items: options[index],
            hidden:
              options[index]!.length === 0 ||
              (!!filter.needs && !hasCapability(project, filter.needs)),
          }))}
          shown={props.shown}
          onShownChange={(shown) => props.onShownChange(shown)}
        />
      </div>
      <div className="ms-auto flex h-9 items-center gap-1">
        {registry.honours(route).includes("compare") ? (
          <div className="me-1 flex items-center gap-2 pe-1 text-sm">
            <Control
              input={inputs.compare!}
              switch
              label=""
              inputProps={{ "aria-label": tr("reports.filter.compare") }}
            />
            <span aria-hidden>{tr("reports.filter.compare")}</span>
          </div>
        ) : null}
        <span aria-hidden className="bg-border me-1 h-5 w-px" />
        <Tooltip>
          <TooltipTrigger
            render={
              <Button
                type="button"
                size="sm"
                variant="minimal"
                className="h-9 w-9 p-0"
                aria-label={tr("reports.toolbar.copyLink")}
                onClick={() => void copy(window.location.href)}
              />
            }
          >
            <Link2 className="size-4" />
          </TooltipTrigger>
          <TooltipContent>{tr("reports.toolbar.copyLink")}</TooltipContent>
        </Tooltip>
        <Tooltip>
          <TooltipTrigger
            render={
              <Button
                type="button"
                size="sm"
                variant="minimal"
                className="h-9 w-9 p-0"
                aria-label={tr("reports.toolbar.refresh")}
                aria-busy={refreshing}
                onClick={() => void refresh()}
              />
            }
          >
            <RefreshCw
              className={refreshing ? "size-4 animate-spin" : "size-4"}
            />
          </TooltipTrigger>
          <TooltipContent>{tr("reports.toolbar.refresh")}</TooltipContent>
        </Tooltip>
      </div>
    </div>
  );
};

export default ReportsToolbar;
