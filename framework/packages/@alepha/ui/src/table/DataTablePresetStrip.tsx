import type { ZObject } from "alepha";
import type { FormModel } from "alepha/react/form";
import { useFormValues } from "alepha/react/form";
import { useI18n } from "alepha/react/i18n";
import { Asterisk } from "lucide-react";
import { Fragment } from "react";

import { cn } from "../core/utils.ts";
import { noFilterSet, presetMatches } from "./dataTablePresets.ts";
import type {
  DataTableFilterFields,
  DataTablePreset,
  DataTablePresets,
} from "./dataTableTypes.ts";

export interface DataTablePresetStripProps {
  form: FormModel<ZObject>;
  /**
   * Every filter key, operator keys included: what a preset is compared on.
   */
  keys: readonly string[];
  /**
   * The keys a preset leaves alone (`keepOnPreset`): never compared, so a
   * preset stays lit whatever they hold. All still needs them empty.
   */
  kept?: readonly string[];
  presets: DataTablePresets<DataTableFilterFields>;
  onApply: (preset: DataTablePreset<DataTableFilterFields>) => void;
  onAll: () => void;
  className?: string;
}

/**
 * The table's presets on a phone, as a horizontally scrollable strip of pills.
 *
 * Uses the same `data-slot="data-table-presets"`, `data-preset` and
 * `aria-pressed` contract as {@link DataTablePresetRail} so preset selection
 * stays one tap away below `md` instead of disappearing.
 */
export const DataTablePresetStrip = (props: DataTablePresetStripProps) => {
  const { tr } = useI18n();
  const values = useFormValues(props.form) as Record<string, unknown>;
  const all = props.presets.all;
  const items = props.presets.items;
  const kept = props.kept ?? [];
  const presetKeys =
    kept.length > 0
      ? props.keys.filter((key) => !kept.includes(key))
      : props.keys;

  const allActive = noFilterSet(values, props.keys);
  const AllIcon = all !== false ? (all?.icon ?? Asterisk) : undefined;

  return (
    <nav
      aria-label={tr("dataTable.presets", { default: "Presets" })}
      data-slot="data-table-presets"
      className={cn(
        "chrome flex items-center gap-1.5 overflow-x-auto rounded-md rounded-b-none border px-2 py-1.5",
        props.className,
      )}
    >
      {items.map((preset, index) => {
        const Icon = preset.icon;
        const count = preset.count ?? 0;
        const active = presetMatches(
          values,
          preset.values as Record<string, unknown>,
          presetKeys,
        );
        return (
          <Fragment key={preset.key}>
            {index > 0 && items[index - 1].group !== preset.group && (
              <span
                aria-hidden
                className="bg-border mx-0.5 h-4 w-px shrink-0"
              />
            )}
            <button
              type="button"
              onClick={() => props.onApply(preset)}
              aria-pressed={active}
              data-preset={preset.key}
              className={cn(
                "text-muted-foreground hover:bg-hover-weak hover:text-foreground inline-flex h-7 shrink-0 cursor-pointer items-center gap-1.5 rounded-full border border-transparent px-2.5 text-xs whitespace-nowrap transition-colors",
                active
                  ? "bg-hover text-foreground border-border font-medium"
                  : "bg-background/60 border-border/60",
              )}
            >
              {Icon && <Icon className="size-3.5 shrink-0" aria-hidden />}
              <span>{preset.label}</span>
              {count > 0 && (
                <span
                  data-slot="data-table-preset-count"
                  className={cn(
                    "font-mono text-[11px] tabular-nums",
                    preset.tone === "danger"
                      ? "text-danger-text font-semibold"
                      : active
                        ? "text-foreground"
                        : "text-muted-foreground",
                  )}
                >
                  {count > 99 ? "99+" : count}
                </span>
              )}
            </button>
          </Fragment>
        );
      })}
      {all !== false && (
        <>
          <span aria-hidden className="bg-border mx-0.5 h-4 w-px shrink-0" />
          <button
            type="button"
            onClick={props.onAll}
            aria-pressed={allActive}
            data-preset="all"
            className={cn(
              "text-muted-foreground hover:bg-hover-weak hover:text-foreground inline-flex h-7 shrink-0 cursor-pointer items-center gap-1.5 rounded-full border border-transparent px-2.5 text-xs whitespace-nowrap transition-colors",
              allActive
                ? "bg-hover text-foreground border-border font-medium"
                : "bg-background/60 border-border/60",
            )}
          >
            {AllIcon && <AllIcon className="size-3.5 shrink-0" aria-hidden />}
            <span>
              {all?.label ?? tr("dataTable.presets.all", { default: "All" })}
            </span>
          </button>
        </>
      )}
    </nav>
  );
};
