import { useI18n } from "alepha/react/i18n";
import { ChevronDown, Funnel } from "lucide-react";
import type { ComponentType } from "react";

import { Button } from "../core/Button.tsx";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuGroup,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuShortcut,
  DropdownMenuTrigger,
} from "../core/DropdownMenu.tsx";
import type { DataTableFilterMenuProps } from "./DataTableFilterMenu.tsx";
import { DataTableFilterMenuItems } from "./DataTableFilterMenuItems.tsx";

export interface DataTableFilterAddProps {
  /**
   * The filters not currently in the bar. ⚠️ Only those: an item already on
   * screen would offer to add a second copy of itself.
   */
  items: DataTableFilterAddItem[];
  onAdd: (key: string) => void;
  /**
   * Presets, Share and Clear, under the filters. Absent, the menu only adds.
   */
  actions?: DataTableFilterMenuProps;
}

/**
 * The "Filter" button at the end of a filter bar: the one place a filter is
 * added, and where the view it makes is kept, shared or cleared.
 *
 * It was a bare "+" (#Q6232). The bar now draws a filter only while it holds
 * a value, so this button is the only way to one that does not, and it has to
 * say what it is. The label is also what keeps it apart from the toolbar's
 * icon tools, which a lone funnel-plus was once mistaken for.
 *
 * The caller owns which filters are drawn; this only asks. It is also the
 * caller's job to open the new filter once it appears: see
 * `DataTableFilterBar`, which does both.
 */
export const DataTableFilterAdd = (props: DataTableFilterAddProps) => {
  const { tr } = useI18n();
  const label = tr("dataTable.filterMenu", { default: "Filter" });

  // Spelled out case by case rather than built from the type: the i18n check
  // finds a key by its literal call, and a key assembled at runtime would be
  // reported unused and fail the audit.
  const typeLabel = (type: DataTableFilterAddType): string => {
    switch (type) {
      case "text":
        return tr("dataTable.filterType.text", { default: "text" });
      case "list":
        return tr("dataTable.filterType.list", { default: "list" });
      case "date":
        return tr("dataTable.filterType.date", { default: "date" });
    }
  };

  // Every filter is in use and there is nothing else to offer.
  if (props.items.length === 0 && !props.actions) {
    return null;
  }

  return (
    <DropdownMenu>
      <DropdownMenuTrigger
        render={
          <Button
            type="button"
            variant="minimal"
            // How the bar finds it, to give it the focus of a filter that
            // leaves.
            data-filter-menu=""
            // As tall as a filter beside it, whose box adds its border. Open,
            // it is filled as on hover: `muted` is the bar's own colour.
            className="text-muted-foreground hover:text-foreground aria-expanded:bg-hover h-8.5 shrink-0 gap-1.5 px-2.5 text-sm font-normal"
          />
        }
      >
        <Funnel className="size-4" />
        {label}
        <ChevronDown className="size-4" />
      </DropdownMenuTrigger>
      <DropdownMenuContent align="start" className="min-w-48">
        {props.items.length > 0 && (
          <DropdownMenuGroup aria-label={label}>
            {props.items.map((item) => {
              const Icon = item.icon;
              return (
                <DropdownMenuItem
                  key={item.key}
                  onClick={() => props.onAdd(item.key)}
                >
                  {Icon && <Icon className="size-4" />}
                  {item.label}
                  {item.type && (
                    // `DropdownMenuShortcut` for its muted colour, its
                    // `ms-auto` and its highlight-follow on focus. Its
                    // `tracking-widest` is for a key chord and makes a word
                    // look spaced out, so it is put back; `ps-6` keeps the
                    // hint clear of the longest label.
                    <DropdownMenuShortcut className="ps-6 tracking-normal">
                      {typeLabel(item.type)}
                    </DropdownMenuShortcut>
                  )}
                </DropdownMenuItem>
              );
            })}
          </DropdownMenuGroup>
        )}
        {props.items.length > 0 && props.actions && <DropdownMenuSeparator />}
        {props.actions && <DataTableFilterMenuItems {...props.actions} />}
      </DropdownMenuContent>
    </DropdownMenu>
  );
};

export interface DataTableFilterAddItem {
  /**
   * Stable key the caller uses to identify the filter it is showing.
   */
  key: string;
  label: string;
  icon?: ComponentType<{ className?: string }>;

  /**
   * What kind of control the filter is, drawn muted on the right of the item.
   *
   * It answers the question the reader has before choosing: "Email" could be
   * a box to type in or a list of addresses. Absent draws nothing.
   */
  type?: DataTableFilterAddType;
}

/**
 * The control shapes a filter bar carries: a free-text box, a list to pick
 * from, or a range of days on a calendar. A select taking several values is
 * still a `list`: whether it takes one or many is found out by opening it,
 * and another word in the menu was noise rather than help.
 */
export type DataTableFilterAddType = "text" | "list" | "date";
