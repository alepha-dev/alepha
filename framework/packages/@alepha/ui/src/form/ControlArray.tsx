import * as React from "react";

void React;

import { type ZObject, type ZType, z } from "alepha";
import { useAlepha } from "alepha/react";
import {
  type BaseInputField,
  parseField,
  unionVariants,
  useFormListener,
  useFormState,
} from "alepha/react/form";
import { useI18n } from "alepha/react/i18n";
import {
  ArrowDown,
  ArrowUp,
  ChevronDown,
  ChevronRight,
  Plus,
  Trash2,
} from "lucide-react";
import { useCallback, useRef, useState } from "react";

import { Button } from "../core/Button.tsx";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "../core/Dialog.tsx";
import { cn } from "../core/utils.ts";
import { Control, type ControlProps } from "./Control.tsx";
import { childI18nPrefix, resolveFieldI18n } from "./fieldI18n.ts";
import { useFormFieldGenerated } from "./FormFieldGeneratedProvider.tsx";
import {
  FormFieldLayoutProvider,
  useFormFieldLayout,
} from "./FormFieldLayoutProvider.tsx";
import { useFormFieldNote } from "./FormFieldNoteProvider.tsx";
import { FormFieldRequiredMark } from "./FormFieldRequiredMark.tsx";
import { FormGrid } from "./FormGrid.tsx";
import { widthFor } from "./grid.tsx";
import { useFieldErrorText } from "./useFieldErrorText.ts";

interface ArrayItem {
  key: number;
  value: unknown;
}

export interface ControlArrayProps {
  /**
   * Bound array `InputField` from `useForm`.
   */
  input: BaseInputField;
  /**
   * Dictionary prefix for the item fields: each reads `<prefix>.<field>` and
   * `<prefix>.<field>.desc` (the index is not part of the key: every row of
   * the list shares one label).
   */
  i18nPrefix?: string;
  /**
   * Field label. Falls back to schema `title`.
   */
  label?: string;
  /**
   * Helper text shown below the array.
   */
  description?: string;
  /**
   * Minimum number of items (Add button disables when reached).
   */
  min?: number;
  /**
   * Maximum number of items (Add button disables when reached).
   */
  max?: number;
  /**
   * Override the "Add item" button label.
   */
  addLabel?: string;
  /**
   * Number of grid columns for each item's inner fields. One on a phone
   * and in a column too narrow for two, whatever this says. A field that
   * needs the room (a nested object or list, a text area, one whose `width`
   * is 100) takes the whole row.
   */
  columns?: 1 | 2 | 3 | 4;
  /**
   * "fieldset" wraps in a bordered container with legend; "plain" renders items only.
   */
  variant?: "fieldset" | "plain";
  /**
   * Per-field `<Control>` overrides for items, keyed by inner field name.
   */
  controlProps?: Record<string, Partial<Omit<ControlProps, "input">>>;
  /**
   * Override props applied to every item (when items are primitive, not objects).
   */
  itemControlProps?: Partial<Omit<ControlProps, "input">>;
  /**
   * Disable add/remove and all inner controls.
   */
  disabled?: boolean;

  /**
   * Default expanded state. @default true
   */
  defaultExpanded?: boolean;

  /**
   * Confirm before deleting an item. Pass `true` for default copy or an
   * object to override title/message.
   */
  confirmDelete?: boolean | { title?: string; message?: string };

  /**
   * Compute the visible label for each item header (and tab name in tabs mode).
   */
  renderTabName?: (i: number, value: unknown) => string;

  /**
   * Force tabs mode even for short arrays. Default heuristic: items > 4 OR nested object/array fields.
   */
  forceTabs?: boolean;
}

const colsClass: Record<number, string> = {
  1: "grid-cols-1",
  2: "grid-cols-1 sm:grid-cols-2",
  3: "grid-cols-1 sm:grid-cols-3",
  4: "grid-cols-1 sm:grid-cols-4",
};

/**
 * The first item holding an error, from the form's errors by JSON pointer.
 */
const firstItemInError = (
  path: string | undefined,
  errors: Readonly<Record<string, string>> | undefined,
): number | undefined => {
  if (!path || !errors) return undefined;
  const indexes = Object.keys(errors)
    .filter((key) => key.startsWith(`${path}/`))
    .map((key) => Number(key.slice(path.length + 1).split("/")[0]))
    .filter((index) => Number.isInteger(index));
  return indexes.length > 0 ? Math.min(...indexes) : undefined;
};

/**
 * The keys of a plain object, or nothing.
 *
 * An item that is not an object has no per-field inputs, so there is nothing
 * below it to notify.
 */
const objectKeys = (value: unknown): string[] =>
  isPlainObject(value) ? Object.keys(value) : [];

const isPlainObject = (value: unknown): value is Record<string, unknown> =>
  !!value && typeof value === "object" && !Array.isArray(value);

const useArrayItems = (input: BaseInputField | undefined) => {
  const alepha = useAlepha();
  const counter = useRef(0);
  const [items, setItemsState] = useState<ArrayItem[]>(() => {
    const initial = input?.initialValue;
    return Array.isArray(initial)
      ? initial.map((value) => ({ key: counter.current++, value }))
      : [];
  });

  // The list as last rendered, so a write can diff against it without
  // `setItems` depending on `items` (which would rebuild the callback, and
  // with it every row, on each keystroke).
  const itemsRef = useRef(items);
  itemsRef.current = items;

  /**
   * Tell the CHILD paths what changed.
   *
   * `input.set()` writes the whole array and `FormModel` emits `form:changed`
   * for the array's own path only. The per-item and per-field inputs this
   * component builds carry paths of their own (`.../2/name`), so a child
   * subscribed through `useFieldValue` never heard about its own edit and
   * kept re-rendering the value it had at mount.
   *
   * Only what actually differs is emitted: this event is how a row avoids
   * re-rendering when a sibling changes, and announcing every path on every
   * keystroke would give that up.
   *
   * `initial` is the array's own event's: new initial values are not an edit
   * of its rows either, or an `autoSave` form would save what it just loaded.
   */
  const emitChanged = useCallback(
    (prev: ArrayItem[], next: ArrayItem[], initial?: boolean) => {
      const form = input?.form;
      if (!form || !input) return;

      const emit = (path: string, value: unknown) =>
        void alepha.events.emit(
          "form:changed",
          { id: form.id, path, value, initial },
          { catch: true },
        );

      // Down through objects nested in the item: their fields hold paths of
      // their own too (`.../2/address/city`). A list nested in it is told by
      // its own path only: its `ControlArray` tells its rows.
      const emitFields = (path: string, before: unknown, after: unknown) => {
        for (const key of new Set([
          ...objectKeys(before),
          ...objectKeys(after),
        ])) {
          const beforeField = (before as Record<string, unknown>)?.[key];
          const afterField = (after as Record<string, unknown>)?.[key];
          if (beforeField === afterField) continue;
          emit(`${path}/${key}`, afterField);
          emitFields(`${path}/${key}`, beforeField, afterField);
        }
      };

      for (let i = 0; i < Math.max(prev.length, next.length); i++) {
        const before = prev[i]?.value;
        const after = next[i]?.value;
        if (before === after) continue;

        emit(`${input.path}/${i}`, after);

        emitFields(`${input.path}/${i}`, before, after);
      }
    },
    [alepha, input],
  );

  const sync = useCallback(
    (next: unknown[] | undefined, initial?: boolean) => {
      if (!Array.isArray(next)) {
        emitChanged(itemsRef.current, [], initial);
        setItemsState([]);
        return;
      }
      if (
        itemsRef.current.length === next.length &&
        itemsRef.current.every((it, i) => it.value === next[i])
      ) {
        return;
      }
      counter.current = 0;
      const rebuilt = next.map((value) => ({ key: counter.current++, value }));
      // A reset or a `setInitialValues` writes the array whole, so the child
      // paths need telling here too - same reason as an edit.
      emitChanged(itemsRef.current, rebuilt, initial);
      setItemsState(rebuilt);
    },
    [emitChanged],
  );

  useFormListener(() => {
    if (!input?.form) return;
    const formId = input.form.id;
    const path = input.path;
    return alepha.events.on("form:changed", (e) => {
      if (e.id === formId && e.path === path) {
        sync(e.value as unknown[], e.initial);
      }
    });
  }, [alepha, input, sync]);

  const setItems = useCallback(
    (next: ArrayItem[]) => {
      const prev = itemsRef.current;
      setItemsState(next);
      input?.set(next.map((it) => it.value));
      emitChanged(prev, next);
    },
    [input, emitChanged],
  );

  return { items, setItems, nextKey: () => counter.current++ };
};

/**
 * Discriminated-union support for item schemas.
 *
 * `z.array(z.union([...objects]))` is how a heterogeneous list is spelled. The
 * variants almost always differ by one literal property (`kind`, `type`, …),
 * which is enough to (a) tell which variant an existing item is and (b) label
 * the choice offered when adding one. Everything below degrades quietly: no
 * union, or no discriminant, and the array behaves exactly as before.
 */
const objectVariants = (itemSchema: ZType): ZObject[] | null => {
  const variants = unionVariants(itemSchema);
  if (!variants?.length) return null;
  const objects = variants
    .map((variant) => z.schema.unwrap(variant))
    .filter((variant) => z.schema.isObject(variant)) as ZObject[];
  return objects.length === variants.length ? objects : null;
};

/**
 * The property whose value identifies the variant (a literal in every variant).
 */
const discriminantOf = (variants: ZObject[]): string | null => {
  const [first] = variants;
  if (!first) return null;
  for (const name of Object.keys(z.schema.shape(first))) {
    const values = variants.map((variant) =>
      literalValueOf(z.schema.shape(variant)[name]),
    );
    if (values.every((value) => typeof value === "string")) {
      const unique = new Set(values as string[]);
      if (unique.size === variants.length) return name;
    }
  }
  return null;
};

/**
 * The single allowed value of a literal/const schema, if it is one.
 */
const literalValueOf = (schema: unknown): unknown => {
  if (!schema) return undefined;
  const inner = z.schema.unwrap(schema as ZType) as {
    const?: unknown;
    values?: unknown[] | Set<unknown>;
    _zod?: { def?: { values?: unknown[] } };
  };
  if (inner?.const !== undefined) return inner.const;
  // zod spells a literal's allowed values as `_zod.def.values` (an array);
  // the public `.values` is a Set, so normalise both.
  const raw = inner?._zod?.def?.values ?? inner?.values;
  const values =
    raw instanceof Set ? [...raw] : Array.isArray(raw) ? raw : undefined;
  return values?.length === 1 ? values[0] : undefined;
};

/**
 * Label for a variant: its discriminant value, else its index.
 */
const variantLabel = (
  variant: ZObject,
  discriminant: string | null,
  index: number,
): string => {
  const value = discriminant
    ? literalValueOf(z.schema.shape(variant)[discriminant])
    : undefined;
  return typeof value === "string" ? value : `#${index + 1}`;
};

/**
 * Complete a hand-built input whose schema is an object with the inputs of its
 * fields, which is where `ControlObject` looks for them: `FormModel` builds
 * them for an object of the form, and knows nothing of a list's rows.
 *
 * Each field writes the object whole through the parent's `set`, up to the
 * list. The fields are getters, so a schema that contains itself is only
 * walked as deep as the page draws it.
 */
const withObjectFields = (input: BaseInputField): BaseInputField => {
  const schema = z.schema.unwrap(input.schema);
  if (!z.schema.isObject(schema)) return input;

  const shape = z.schema.shape(schema);
  const current = isPlainObject(input.initialValue)
    ? input.initialValue
    : undefined;
  const items: Record<string, BaseInputField> = {};
  for (const name of Object.keys(shape)) {
    Object.defineProperty(items, name, {
      enumerable: true,
      get: () =>
        withObjectFields({
          schema: shape[name],
          path: `${input.path}/${name}`,
          required: z.schema.requiredInputKeys(schema).includes(name),
          form: input.form,
          initialValue: current?.[name],
          props: {
            id: `${input.props.id}-${name}`,
            name: `${input.props.name}.${name}`,
          },
          set: (v: unknown) => input.set({ ...current, [name]: v }),
        }),
    });
  }

  return {
    ...input,
    items,
    // An object created here takes the defaults of its fields, as `FormModel`
    // gives them to an object of the form.
    set: (v: unknown) =>
      input.set(
        !current && isPlainObject(v) ? { ...fieldDefaults(schema), ...v } : v,
      ),
  };
};

/**
 * What the fields of an object declare as their default.
 */
const fieldDefaults = (schema: ZObject): Record<string, unknown> => {
  const defaults: Record<string, unknown> = {};
  for (const [name, field] of Object.entries(z.schema.shape(schema))) {
    const value = z.schema.defaultValue(field);
    if (value !== undefined) defaults[name] = value;
  }
  return defaults;
};

const buildItemInput = (
  parent: BaseInputField,
  schema: ZType,
  index: number,
  value: unknown,
  onChange: (v: unknown) => void,
): BaseInputField =>
  withObjectFields({
    schema,
    path: `${parent.path}/${index}`,
    required: false,
    form: parent.form,
    initialValue: value,
    props: {
      id: `${parent.props.id}-${index}`,
      name: `${parent.props.name}[${index}]`,
    },
    set: onChange,
  });

const buildFieldInput = (
  parent: BaseInputField,
  itemSchema: ZObject,
  fieldName: string,
  index: number,
  itemValue: Record<string, unknown> | undefined,
  onFieldChange: (field: string, value: unknown) => void,
): BaseInputField =>
  withObjectFields({
    schema: z.schema.shape(itemSchema)[fieldName],
    path: `${parent.path}/${index}/${fieldName}`,
    required: z.schema.requiredInputKeys(itemSchema).includes(fieldName),
    form: parent.form,
    initialValue: itemValue?.[fieldName],
    props: {
      id: `${parent.props.id}-${index}-${fieldName}`,
      name: `${parent.props.name}[${index}].${fieldName}`,
    },
    set: (v: unknown) => onFieldChange(fieldName, v),
  });

export const ControlArray = (props: ControlArrayProps) => {
  const form = useFormState(props.input, ["error"]);
  const errorText = useFieldErrorText();
  const { tr } = useI18n();
  const { items, setItems, nextKey } = useArrayItems(props.input);
  const [expanded, setExpanded] = useState(props.defaultExpanded ?? true);
  const rowLayout = useFormFieldLayout() === "row";
  const note = useFormFieldNote();
  const { framed } = useFormFieldGenerated();
  // A list mounted by its parent opening on an error starts on its own.
  const [chosenTab, setActiveTab] = useState(
    () => firstItemInError(props.input?.path, props.input?.form?.errors) ?? 0,
  );
  // Whoever shortened the list (a reset, new initial values), a tab is open.
  const activeTab = Math.max(0, Math.min(chosenTab, items.length - 1));
  const [pendingDelete, setPendingDelete] = useState<number | null>(null);
  const alepha = useAlepha();

  // An error in a collapsed list or behind another tab must be reachable, as
  // in `ControlObject`: open the list on the first item that holds one, unless
  // the item on screen already does.
  const formId = props.input?.form?.id;
  const path = props.input?.path;
  useFormListener(() => {
    if (!formId || !path) return;
    return alepha.events.on("form:errors:changed", (event) => {
      if (event.id !== formId) return;
      const first = firstItemInError(path, event.errors);
      if (first === undefined) return;
      setExpanded(true);
      setActiveTab((current) =>
        Object.keys(event.errors).some((key) =>
          key.startsWith(`${path}/${current}/`),
        )
          ? current
          : first,
      );
    });
  }, [alepha, formId, path]);

  if (!props.input?.props) return null;

  const meta = parseField(props.input, {
    label: props.label,
    description: props.description,
    error: form.error,
  });
  meta.error = errorText(meta.error);

  // Unwrapped, as `ControlObject` does: a list inside an item comes with its
  // `.optional()` or `.default()` on, and rendered nothing at all.
  const schema = z.schema.unwrap(props.input.schema);
  // `isArray`, not `"items" in schema`: that spelling tested for a prototype
  // alias rather than for an array schema, so it answered false once the alias
  // went away, and the whole control rendered nothing, Add button included.
  if (!z.schema.isArray(schema)) return null;

  // `z.schema.element`, not `.items`: the latter only ever resolved through a
  // prototype alias on ZodArray, so it silently became `undefined`, and with
  // no item schema the control renders neither fields nor tabs.
  const itemSchema = z.schema.element(schema) as ZType;
  const variants = objectVariants(itemSchema);
  const discriminant = variants ? discriminantOf(variants) : null;

  /**
   * The object schema to edit an item with. For a union that is the variant the
   * item's discriminant points at (first variant as a fallback, e.g. a freshly
   * added item), so each row renders exactly its own fields.
   */
  const schemaForValue = (value: unknown): ZObject | null => {
    if (!variants) {
      // `isObject`, not `"properties" in itemSchema`: the latter tested for a
      // prototype alias, so it answered false as soon as the alias went away.
      return z.schema.isObject(itemSchema) ? (itemSchema as ZObject) : null;
    }
    if (discriminant && value && typeof value === "object") {
      const tag = (value as Record<string, unknown>)[discriminant];
      const match = variants.find(
        (variant) =>
          literalValueOf(z.schema.shape(variant)[discriminant]) === tag,
      );
      if (match) return match;
    }
    return variants[0] ?? null;
  };

  const objectItemSchema = schemaForValue(items[0]?.value);
  const fieldNames = objectItemSchema
    ? Object.keys(z.schema.shape(objectItemSchema))
    : [];

  // Schema-driven max/min if present: `z.array().max(3)` lands in zod's
  // constraint bag, the JSON-schema `maxItems` names never existed here.
  const bounds =
    (z.schema.unwrap(schema) as { _zod?: { bag?: Record<string, unknown> } })
      ._zod?.bag ?? {};
  const schemaMax =
    typeof bounds.maximum === "number" ? bounds.maximum : undefined;
  const schemaMin =
    typeof bounds.minimum === "number" ? bounds.minimum : undefined;
  const min = props.min ?? schemaMin ?? 0;
  const max = props.max ?? schemaMax ?? Number.POSITIVE_INFINITY;
  const columns = props.columns ?? 1;

  // Tabs heuristic: forced or nested complex item or many items
  const hasComplexFields = objectItemSchema
    ? fieldNames.some((n) => {
        const inner = z.schema.unwrap(z.schema.shape(objectItemSchema)[n]);
        return z.schema.isObject(inner) || z.schema.isArray(inner);
      })
    : false;
  const useTabs =
    props.forceTabs ||
    (objectItemSchema && (items.length > 4 || hasComplexFields));

  const handleAdd = (variantIndex = 0) => {
    if (items.length >= max) return;
    const shape = variants ? variants[variantIndex] : objectItemSchema;
    let value: unknown;
    if (shape) {
      value = fieldDefaults(shape);
      for (const [k, p] of Object.entries(z.schema.shape(shape))) {
        // Stamp the discriminant so the new item resolves to its variant.
        const literal = literalValueOf(p);
        if (literal !== undefined)
          (value as Record<string, unknown>)[k] = literal;
      }
    } else {
      value = "";
    }
    setItems([...items, { key: nextKey(), value }]);
    if (useTabs) setActiveTab(items.length);
  };

  const handleRemove = (index: number) => {
    if (items.length <= min) return;
    if (props.confirmDelete) {
      setPendingDelete(index);
      return;
    }
    doRemove(index);
  };

  const doRemove = (index: number) => {
    setItems(items.filter((_, i) => i !== index));
    if (useTabs)
      setActiveTab(Math.max(0, Math.min(activeTab, items.length - 2)));
  };

  const handleMove = (index: number, direction: -1 | 1) => {
    const target = index + direction;
    if (target < 0 || target >= items.length) return;
    const next = [...items];
    [next[index], next[target]] = [next[target], next[index]];
    setItems(next);
    if (useTabs) setActiveTab(target);
  };

  const updateItem = (index: number, value: unknown) => {
    const next = [...items];
    next[index] = { ...next[index], value };
    setItems(next);
  };

  const updateField = (index: number, field: string, value: unknown) => {
    const next = [...items];
    const current = (next[index].value as Record<string, unknown>) ?? {};
    next[index] = { ...next[index], value: { ...current, [field]: value } };
    setItems(next);
  };

  const tabName = (i: number): string => {
    if (props.renderTabName) {
      try {
        return props.renderTabName(i, items[i]?.value);
      } catch {
        // fall through
      }
    }
    const value = items[i]?.value as Record<string, unknown> | undefined;
    const tag = discriminant ? value?.[discriminant] : undefined;
    if (typeof tag === "string") return `${tag} #${i + 1}`;
    return `${meta.label} #${i + 1}`;
  };

  const renderItemBody = (item: ArrayItem, index: number) => {
    // Resolved per item: in a union each row may be a different variant.
    const itemObjectSchema = schemaForValue(item.value);
    const itemFieldNames = itemObjectSchema
      ? Object.keys(z.schema.shape(itemObjectSchema))
      : [];
    return itemObjectSchema ? (
      <FormGrid className={colsClass[columns]}>
        {itemFieldNames.map((name) => {
          const fieldProps = {
            ...props.controlProps?.[name],
            ...resolveFieldI18n(
              tr,
              props.i18nPrefix,
              name,
              props.controlProps?.[name] ?? {},
            ),
            i18nPrefix: childI18nPrefix(props.i18nPrefix, name),
          };
          // The discriminant decides the item's SHAPE: editing it would
          // invalidate every sibling field, so it is shown read-only.
          const isDiscriminant = !!variants && name === discriminant;
          const fieldInput = buildFieldInput(
            props.input,
            itemObjectSchema,
            name,
            index,
            item.value as Record<string, unknown>,
            (f, v) => updateField(index, f, v),
          );
          return (
            <div
              key={name}
              className={cn(
                "min-w-0",
                widthFor(fieldInput, fieldProps.width) >= 100 &&
                  "col-span-full",
              )}
            >
              <Control
                input={fieldInput}
                disabled={props.disabled || isDiscriminant}
                {...fieldProps}
              />
            </div>
          );
        })}
      </FormGrid>
    ) : (
      <Control
        input={buildItemInput(props.input, itemSchema, index, item.value, (v) =>
          updateItem(index, v),
        )}
        disabled={props.disabled}
        {...props.itemControlProps}
      />
    );
  };

  const itemActions = (index: number) => (
    <div className="flex shrink-0 flex-col gap-1">
      <Button
        type="button"
        variant="minimal"
        size="icon"
        className="size-7"
        disabled={props.disabled || index === 0 || items.length < 2}
        onClick={() => handleMove(index, -1)}
        aria-label={tr("controlArray.moveUp", { default: "Move up" })}
      >
        <ArrowUp className="size-3.5" />
      </Button>
      <Button
        type="button"
        variant="minimal"
        size="icon"
        className="size-7"
        disabled={props.disabled || items.length <= min}
        onClick={() => handleRemove(index)}
        aria-label={tr("controlArray.remove", { default: "Remove" })}
      >
        <Trash2 className="size-3.5" />
      </Button>
      <Button
        type="button"
        variant="minimal"
        size="icon"
        className="size-7"
        disabled={
          props.disabled || index === items.length - 1 || items.length < 2
        }
        onClick={() => handleMove(index, 1)}
        aria-label={tr("controlArray.moveDown", { default: "Move down" })}
      >
        <ArrowDown className="size-3.5" />
      </Button>
    </div>
  );

  const flatList = (
    <div className="flex flex-col gap-2">
      {items.map((item, index) => (
        <div
          key={item.key}
          className="bg-muted/30 flex items-start gap-2 rounded-md border p-3"
        >
          <div className="min-w-0 flex-1">{renderItemBody(item, index)}</div>
          {itemActions(index)}
        </div>
      ))}
    </div>
  );

  const tabs = useTabs && items.length > 0 && (
    <div className="flex flex-col gap-2">
      <div className="flex flex-wrap gap-1 border-b pb-1">
        {items.map((item, i) => (
          <Button
            key={item.key}
            type="button"
            variant={i === activeTab ? "solid" : "minimal"}
            size="sm"
            onClick={() => setActiveTab(i)}
          >
            {tabName(i)}
          </Button>
        ))}
      </div>
      {items[activeTab] && (
        // Keyed by its item: a list nested in it holds rows of its own, which
        // must not stay on screen, and be written, under the next tab.
        <div
          key={items[activeTab].key}
          className="bg-muted/30 flex items-start gap-2 rounded-md border p-3"
        >
          <div className="min-w-0 flex-1">
            {renderItemBody(items[activeTab], activeTab)}
          </div>
          {itemActions(activeTab)}
        </div>
      )}
    </div>
  );

  const list = (
    <div className="flex flex-col gap-2">{useTabs ? tabs : flatList}</div>
  );

  const headerControls = (
    <div className="flex items-start gap-3">
      {variants && variants.length > 1 ? (
        // A union offers a choice of shapes: one Add button per variant,
        // labelled by its discriminant ("single", "period_pass", …).
        <div className="flex shrink-0 flex-wrap gap-1">
          {variants.map((variant, index) => (
            <Button
              key={variantLabel(variant, discriminant, index)}
              type="button"
              variant="outlined"
              size="sm"
              className="h-8"
              disabled={props.disabled || items.length >= max}
              onClick={() => handleAdd(index)}
            >
              <Plus className="size-3.5" />
              {variantLabel(variant, discriminant, index)}
            </Button>
          ))}
        </div>
      ) : (
        <Button
          type="button"
          variant="outlined"
          size="icon"
          className="size-8 shrink-0"
          disabled={props.disabled || items.length >= max}
          onClick={() => handleAdd()}
          aria-label={
            props.addLabel ?? tr("controlArray.add", { default: "Add" })
          }
        >
          <Plus className="size-4" />
        </Button>
      )}
      <div className="flex min-w-0 flex-1 flex-col">
        <div className="text-sm leading-tight font-medium">
          {meta.label}
          {meta.required && <FormFieldRequiredMark />}
          <span className="text-muted-foreground ms-2 text-xs">
            ({items.length})
          </span>
        </div>
        {meta.description && (
          <p className="text-muted-foreground text-xs leading-tight">
            {meta.description}
          </p>
        )}
        {meta.error && (
          <p className="text-danger-text text-xs leading-tight">{meta.error}</p>
        )}
        {note}
      </div>
      {items.length > 0 && (
        <Button
          type="button"
          variant="minimal"
          size="icon"
          className="size-8 shrink-0"
          aria-label={
            expanded
              ? tr("controlArray.collapse", { default: "Collapse" })
              : tr("controlArray.expand", { default: "Expand" })
          }
          onClick={() => setExpanded((e) => !e)}
        >
          {expanded ? (
            <ChevronDown className="size-4" />
          ) : (
            <ChevronRight className="size-4 rtl:-scale-x-100" />
          )}
        </Button>
      )}
    </div>
  );

  const confirmContent = (() => {
    if (pendingDelete == null) return null;
    const cd = props.confirmDelete;
    const title =
      typeof cd === "object"
        ? (cd.title ??
          tr("controlArray.deleteTitle", { default: "Delete item" }))
        : tr("controlArray.deleteTitle", { default: "Delete item" });
    const message =
      typeof cd === "object"
        ? (cd.message ??
          tr("controlArray.deleteConfirm", {
            default: "Are you sure you want to delete this item?",
          }))
        : tr("controlArray.deleteConfirm", {
            default: "Are you sure you want to delete this item?",
          });
    return (
      <Dialog
        open={pendingDelete != null}
        onOpenChange={(v) => !v && setPendingDelete(null)}
      >
        <DialogContent>
          <DialogHeader>
            <DialogTitle>{title}</DialogTitle>
            <DialogDescription>{message}</DialogDescription>
          </DialogHeader>
          <DialogFooter>
            <Button variant="minimal" onClick={() => setPendingDelete(null)}>
              {tr("controlArray.cancel", { default: "Cancel" })}
            </Button>
            <Button
              variant="outlined"
              intent="danger"
              onClick={() => {
                doRemove(pendingDelete);
                setPendingDelete(null);
              }}
            >
              {tr("controlArray.delete", { default: "Delete" })}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    );
  })();

  if (rowLayout) {
    // One entry of the card's rows. Its items are small forms, not settings,
    // so inside them a label is back above its control (#Q6243).
    return (
      <div className="flex flex-col gap-3 px-4 py-3">
        {headerControls}
        {expanded && items.length > 0 && (
          <FormFieldLayoutProvider value="stack">
            {list}
          </FormFieldLayoutProvider>
        )}
        {confirmContent}
      </div>
    );
  }

  // Inside a card the list has no box of its own: each item draws one.
  if (props.variant === "plain" || framed) {
    return (
      <div className="flex flex-col gap-2">
        {headerControls}
        {expanded && items.length > 0 && list}
        {confirmContent}
      </div>
    );
  }

  return (
    <fieldset
      className={`rounded-md border p-3 ${meta.error ? "border-danger" : "border-border"}`}
    >
      {headerControls}
      {expanded && items.length > 0 && <div className="mt-3">{list}</div>}
      {confirmContent}
    </fieldset>
  );
};
