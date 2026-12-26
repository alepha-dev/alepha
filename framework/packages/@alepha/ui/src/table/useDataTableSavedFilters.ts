import type { ZObject } from "alepha";
import type { FormModel } from "alepha/react/form";
import { useI18n } from "alepha/react/i18n";
import { useMemo, useState } from "react";

import { useDialog } from "../core/useDialog.tsx";
import { useToast } from "../core/useToast.tsx";
import type { SelectOption } from "../form/ControlSelect.tsx";
import { DATE_ONLY, parseDateOnly } from "../form/dateOnly.ts";
import type { DataTableFilterBarField } from "./DataTableFilterBar.tsx";
import {
  type DataTablePersistenceStorage,
  reconcilePersistedFilters,
} from "./dataTablePersistence.ts";
import {
  type DataTableSavedFilterSet,
  readSavedFilters,
  SAVED_FILTERS_NAME_MAX,
  savedFiltersFit,
  withSavedFilters,
  writeSavedFilters,
} from "./dataTableSavedFilters.ts";
import { cleanFilterValues } from "./queryFilters.ts";
import type { DataTableFilterDefinition } from "./useDataTableFilterForm.ts";
import { useDataTableFilterModel } from "./useDataTableFilterModel.tsx";

/**
 * What saving and loading filters needs from the table.
 */
export interface DataTableSavedFiltersSource {
  form: FormModel<ZObject>;
  definition: DataTableFilterDefinition;
  /**
   * Every filter of the table, whether or not its bar draws it.
   */
  fields: DataTableFilterBarField[];
  persistenceKey: string;
  persistenceStorage?: DataTablePersistenceStorage;
}

/**
 * The filter sets the reader keeps under a name: the ones stored under the
 * table's `persistenceKey`, and what saves, loads and removes one.
 *
 * Read when the menu or the dialog showing them opens, so a table that never
 * opens one reads nothing, and a changed key is followed.
 *
 * Needs a `DialogProvider` above it, for the name asked and the confirm.
 */
export const useDataTableSavedFilters = (
  source: DataTableSavedFiltersSource,
) => {
  const { form, definition, persistenceKey, persistenceStorage } = source;
  const { tr, l } = useI18n();
  const dialog = useDialog();
  const toast = useToast();
  const model = useDataTableFilterModel(form);
  const [version, setVersion] = useState(0);
  const sets = useMemo(
    () => readSavedFilters(persistenceKey, persistenceStorage),
    [persistenceKey, persistenceStorage, version],
  );
  const current = cleanFilterValues(model.values);

  const write = (next: DataTableSavedFilterSet[]) => {
    writeSavedFilters(persistenceKey, next, persistenceStorage);
    setVersion((it) => it + 1);
  };

  /**
   * One value in the reader's words, or `undefined` when only the filter's
   * own list, loaded from a server, could name it: an id says nothing.
   */
  const wordOf = (
    field: DataTableFilterBarField,
    value: unknown,
  ): string | undefined => {
    const items = model.itemsOf(field) ?? field.control?.items;
    const option = Array.isArray(items)
      ? (items as SelectOption[]).find(
          (it) => (typeof it === "string" ? it : it.value) === String(value),
        )
      : undefined;
    if (option) return typeof option === "string" ? option : option.label;
    if (typeof value === "boolean") {
      return value
        ? tr("controlSelect.yes", { default: "Yes" })
        : tr("controlSelect.no", { default: "No" });
    }
    if (typeof value === "number") return String(value);
    return typeof value === "string" && model.kindOf(field) === "text"
      ? value
      : undefined;
  };

  const wordsOf = (field: DataTableFilterBarField): string | undefined => {
    const value = current[field.key];
    if (value === undefined) return undefined;
    if (model.kindOf(field) === "date") {
      const days = [value].flat();
      return days.every((day) => typeof day === "string" && DATE_ONLY.test(day))
        ? days.map((day) => l(parseDateOnly(day))).join(" - ")
        : undefined;
    }
    const words = [value].flat().map((it) => wordOf(field, it));
    return words.every((word) => word !== undefined)
      ? words.join(", ")
      : undefined;
  };

  /**
   * The filters and their values as the bar words them: "Status: not Open,
   * Type: Violation".
   */
  const suggestedName = (): string =>
    source.fields
      .filter((field) => model.holds(field))
      .map((field) => {
        const label = model.labelOf(field);
        const words = wordsOf(field);
        if (!words) return label;
        return [
          tr("dataTable.filterName", { default: `${label}:`, args: [label] }),
          model.operatorOf(field)?.prefix,
          words,
        ]
          .filter(Boolean)
          .join(" ");
      })
      .join(", ")
      .slice(0, SAVED_FILTERS_NAME_MAX)
      .trim();

  const save = async (): Promise<void> => {
    const values = current;
    // Read again for each answer: with `localStorage`, another tab may have
    // saved one meanwhile.
    const saved = (name: string) =>
      withSavedFilters(readSavedFilters(persistenceKey, persistenceStorage), {
        name: name.trim(),
        values,
      });
    const name = await dialog.prompt({
      title: tr("dataTable.saveFilters", { default: "Save filters" }),
      label: tr("dataTable.saveFiltersName", { default: "Name" }),
      defaultValue: suggestedName(),
      confirmLabel: tr("dataTable.saveFiltersConfirm", { default: "Save" }),
      validate: (value) => {
        const length = value.trim().length;
        if (length === 0 || length > SAVED_FILTERS_NAME_MAX) {
          return tr("dataTable.saveFiltersNameLength", {
            default: `Between 1 and ${SAVED_FILTERS_NAME_MAX} characters.`,
            args: [String(SAVED_FILTERS_NAME_MAX)],
          });
        }
        return savedFiltersFit(saved(value))
          ? null
          : tr("dataTable.saveFiltersFull", {
              default:
                "No room for another one: remove a saved one first, or use its name to replace it.",
            });
      },
    });
    if (name === null) return;
    write(saved(name));
    toast.success(
      tr("dataTable.saveFiltersDone", { default: "Filters saved" }),
    );
  };

  /**
   * The set is the whole filter: what it does not name is cleared, the way
   * Reset clears it. A filter the table no longer has is left out.
   */
  const load = (set: DataTableSavedFilterSet): void => {
    const values = reconcilePersistedFilters(definition.schema, set.values);
    for (const key of definition.keys) model.inputs[key]?.set(values?.[key]);
  };

  const remove = async (set: DataTableSavedFilterSet): Promise<void> => {
    const confirmed = await dialog.confirm({
      title: tr("dataTable.removeFiltersConfirm", {
        default: `Remove "${set.name}"?`,
        args: [set.name],
      }),
      confirmLabel: tr("dataTable.removeFiltersAction", { default: "Remove" }),
      destructive: true,
    });
    if (!confirmed) return;
    write(
      readSavedFilters(persistenceKey, persistenceStorage).filter(
        (it) => it.name !== set.name,
      ),
    );
  };

  return {
    sets,
    canSave: Object.keys(current).length > 0,
    save,
    load,
    remove,
  };
};

/**
 * What `useDataTableSavedFilters` returns.
 */
export type DataTableSavedFilters = ReturnType<typeof useDataTableSavedFilters>;
