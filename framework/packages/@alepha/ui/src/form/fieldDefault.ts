import { z } from "alepha";
import type { BaseInputField, FieldMeta } from "alepha/react/form";

import type { SelectOption } from "./ControlSelect.tsx";
import { optValue, titlecase } from "./controlSelectOptions.ts";
import { type ControlUnit, formatUnitValue } from "./controlUnits.ts";
import { DATE_ONLY, parseDateOnly } from "./dateOnly.ts";

export interface FieldDefault {
  value: unknown;
}

/**
 * The default of a field, read along its path. Nothing for a field of a list
 * item, since a default list has no item to compare it with (the list as a
 * whole is what differs), nor for one inside an object the defaults leave out.
 */
export const fieldDefault = (
  defaults: Record<string, unknown> | undefined,
  input: BaseInputField,
): FieldDefault | undefined => {
  if (!defaults) return undefined;
  const segments = input.path.split("/").filter(Boolean);
  let current: unknown = defaults;
  for (const segment of segments) {
    if (!current || typeof current !== "object" || Array.isArray(current)) {
      return undefined;
    }
    current = (current as Record<string, unknown>)[segment];
  }
  return { value: current ?? declaredDefault(input) };
};

/**
 * What the field's schema, as its form declares it, sets with `.default()`.
 *
 * Not readable off `input.schema`: the form peels the optional / nullable /
 * default wrappers before it hands the field out. So the declared field is
 * found again by walking the form's own schema along the input's path
 * (`/a/b`, `/rows/0/c`).
 */
export const declaredDefault = (input: BaseInputField): unknown => {
  let current: unknown = (
    input.form as { options?: { schema?: unknown } } | undefined
  )?.options?.schema;
  for (const segment of input.path.split("/").filter(Boolean)) {
    const base = z.schema.unwrap(current);
    if (z.schema.isObject(base)) {
      current = z.schema.shape(base)[segment];
    } else if (z.schema.isArray(base)) {
      current = z.schema.element(base);
    } else {
      return undefined;
    }
  }
  return current ? z.schema.defaultValue(current) : undefined;
};

/**
 * Whether a field holds its default. An empty field is empty however it is
 * spelled, and a set of choices has no order.
 */
export const holdsDefault = (
  value: unknown,
  fallback: unknown,
  unordered: boolean,
): boolean => {
  if (isEmptyDefault(value) || isEmptyDefault(fallback)) {
    return isEmptyDefault(value) && isEmptyDefault(fallback);
  }
  return canonical(value, unordered) === canonical(fallback, unordered);
};

export interface FormatDefaultOptions {
  meta: FieldMeta;
  value: unknown;
  /**
   * How the field is drawn, which decides how its value reads.
   */
  drawn: {
    password?: boolean;
    switch?: boolean;
    segmented?: boolean;
    chips?: boolean;
    checkboxes?: boolean;
    unit?: ControlUnit;
    items?: unknown;
  };
  tr: (
    key: string,
    options?: {
      default?: string | { one: string; other: string };
      count?: number;
    },
  ) => string;
  l: (value: Date) => string;
}

/**
 * A default, in the words the field would show it with.
 */
export const formatDefault = (
  options: FormatDefaultOptions,
): string | undefined => {
  const { value, meta, drawn, tr } = options;
  // A secret is never spelled out, not even a default one.
  if (meta.iconHint === "password" || drawn.password) return undefined;
  if (typeof value === "boolean") {
    if (drawn.switch) {
      return value
        ? tr("fieldDefault.on", { default: "On" })
        : tr("fieldDefault.off", { default: "Off" });
    }
    return value
      ? tr("controlSelect.yes", { default: "Yes" })
      : tr("controlSelect.no", { default: "No" });
  }
  if (typeof value === "number") {
    return drawn.unit ? formatUnitValue(drawn.unit, value, tr) : String(value);
  }
  const items = Array.isArray(drawn.items)
    ? (drawn.items as SelectOption[])
    : [];
  const label = (entry: unknown): string => {
    const item = items.find((it) => optValue(it) === String(entry));
    if (item && typeof item !== "string") return item.label;
    const text = String(entry);
    const open = drawn.segmented || drawn.chips || drawn.checkboxes;
    return open && meta.enum?.includes(entry) ? titlecase(text) : text;
  };
  if (typeof value === "string") {
    if (meta.format === "date" || meta.format === "date-time") {
      const date = DATE_ONLY.test(value)
        ? parseDateOnly(value)
        : new Date(value);
      if (!Number.isNaN(date.getTime())) return options.l(date);
    }
    return label(value);
  }
  if (Array.isArray(value)) {
    if (!meta.isArrayOfObjects) {
      const text = value.map(label).join(", ");
      if (text.length <= MAX_LIST_LENGTH) return text;
    }
    return tr("fieldDefault.count", {
      count: value.length,
      default: { one: "{count} value", other: "{count} values" },
    });
  }
  return undefined;
};

/**
 * Past it, a list of values is counted rather than spelled out.
 */
const MAX_LIST_LENGTH = 40;

/**
 * No value, however the field spells it.
 */
export const isEmptyDefault = (value: unknown): boolean =>
  value === undefined ||
  value === null ||
  value === "" ||
  (Array.isArray(value) && value.length === 0);

const canonical = (value: unknown, unordered: boolean): string =>
  JSON.stringify(
    unordered && Array.isArray(value) ? value.map(String).toSorted() : value,
    // Two objects written in a different order hold the same data.
    (_key, entry) =>
      entry && typeof entry === "object" && !Array.isArray(entry)
        ? Object.fromEntries(
            Object.entries(entry).toSorted(([a], [b]) => a.localeCompare(b)),
          )
        : entry,
  );
