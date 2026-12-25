import * as React from "react";

void React;

import { type ZObject, z } from "alepha";
import { useAlepha } from "alepha/react";
import {
  type BaseInputField,
  type ObjectInputField,
  parseField,
  useFieldValue,
  useFormListener,
  useFormState,
} from "alepha/react/form";
import { useI18n } from "alepha/react/i18n";
import { ChevronDown, ChevronRight, Plus, Undo2 } from "lucide-react";
import { useEffect, useRef, useState } from "react";

import { Button } from "../core/Button.tsx";
import { cn } from "../core/utils.ts";
import { Control, type ControlProps } from "./Control.tsx";
import { childI18nPrefix, resolveFieldI18n } from "./fieldI18n.ts";
import {
  FormFieldGeneratedProvider,
  useFormFieldGenerated,
} from "./FormFieldGeneratedProvider.tsx";
import { useFormFieldLayout } from "./FormFieldLayoutProvider.tsx";
import { useFormFieldNote } from "./FormFieldNoteProvider.tsx";
import { FormFieldRequiredMark } from "./FormFieldRequiredMark.tsx";
import { FormGrid } from "./FormGrid.tsx";
import { spanClass, widthFor } from "./grid.tsx";
import { useFieldErrorText } from "./useFieldErrorText.ts";

export interface ControlObjectProps {
  /**
   * Bound object `InputField` from `useForm`.
   */
  input: BaseInputField;
  /**
   * Field label. Falls back to schema `title`.
   */
  label?: string;
  /**
   * Helper text shown below the group.
   */
  description?: string;
  /**
   * Number of grid columns. @default 1
   */
  columns?: 1 | 2 | 3 | 4;
  /**
   * "fieldset" draws the group with its title: a bordered container in the
   * stacked layout, a heading row over the fields' rows in the row layout.
   * "plain" renders the fields only.
   */
  variant?: "fieldset" | "plain";
  /**
   * Per-field control props override, keyed by field name.
   */
  controlProps?: Record<string, Partial<Omit<ControlProps, "input">>>;
  /**
   * Disable the group and all inner controls.
   */
  disabled?: boolean;
  /**
   * Default expanded state. @default true
   */
  defaultExpanded?: boolean;
  /**
   * Dictionary prefix for this object's children (see `resolveFieldI18n`).
   */
  i18nPrefix?: string;
  /**
   * Take the Remove button away from an optional object.
   *
   * The schema decides by default: an optional or nullable object that is
   * there offers the button, and `false` opts out - the same way round as a
   * text field's `clearable`, and for the same reason. Pass `false` when
   * removing is not something the API can honour, so the button does not
   * promise an edit that silently does nothing.
   *
   * This used to be opt-IN, which made the button unreachable: `Control` is
   * the only thing that mounts this component and it never passed the prop,
   * so an initialised optional object could not be cleared from the UI at
   * all.
   */
  clearable?: boolean;
}

export const ControlObject = (props: ControlObjectProps) => {
  const form = useFormState(props.input, ["error"]);
  const errorText = useFieldErrorText();
  const [value, setValue] = useFieldValue(props.input);
  const [expanded, setExpanded] = useState(props.defaultExpanded ?? true);
  const rowLayout = useFormFieldLayout() === "row";
  const note = useFormFieldNote();
  const { generated, framed } = useFormFieldGenerated();
  const { tr } = useI18n();
  const alepha = useAlepha();

  // An error under a collapsed object must be reachable: open it the moment
  // one lands on a field inside, so the field mounts and shows it (and
  // `AutoForm` can bring it into view).
  const formId = props.input?.form?.id;
  const path = props.input?.path;
  useFormListener(() => {
    if (!formId || !path) return;
    return alepha.events.on("form:errors:changed", (event) => {
      if (
        event.id === formId &&
        Object.keys(event.errors).some((key) => key.startsWith(`${path}/`))
      ) {
        setExpanded(true);
      }
    });
  }, [alepha, formId, path]);

  // What was removed, so Undo can put it back. It holds until the form moves
  // on: a save or a reset makes the removal final (#Q6240).
  const [removed, setRemoved] = useState<Record<string, unknown>>();
  useEffect(() => {
    if (!formId || !removed) return;
    const forget = (event: { id: string }) => {
      if (event.id === formId) setRemoved(undefined);
    };
    const offs = [
      alepha.events.on("form:reset", forget),
      alepha.events.on("form:submit:success", forget),
    ];
    return () => {
      for (const off of offs) off();
    };
  }, [alepha, formId, removed]);

  // The button that was pressed is gone once the group is added, removed or
  // put back. Focus goes to what replaced it, never to the document's start.
  const root = useRef<HTMLFieldSetElement>(null);
  const moveFocus = useRef<"group" | "undo">(undefined);
  useEffect(() => {
    const target = moveFocus.current;
    if (!target) return;
    moveFocus.current = undefined;
    // The group itself, not its first field: a second Enter, or one held
    // down, would submit the form from there.
    const undo = root.current?.querySelector<HTMLElement>(
      "[data-slot=control-object-undo]",
    );
    (target === "undo" ? undo : root.current)?.focus();
  });

  if (!props.input?.props) return null;

  const meta = parseField(props.input, {
    label: props.label,
    description: props.description,
    error: form.error,
  });
  meta.error = errorText(meta.error);

  // The field schema may be wrapped (optional/nullable/default); peel to the
  // ZodObject before reading its shape.
  const schema = z.schema.unwrap(props.input.schema) as ZObject;
  if (!z.schema.isObject(schema)) return null;

  // ── Add / remove ────────────────────────────────────────────────
  // A required object is always there: the form cannot be sent without it, so
  // there is nothing to add.
  const isPresent =
    meta.required || (value != null && typeof value === "object");

  // `clearable !== false`, not `clearable === true`: the schema is the
  // answer, and a caller opts out. A required object cannot be removed.
  const showRemove =
    isPresent && !meta.required && !props.disabled && props.clearable !== false;

  const fieldNames = Object.keys(z.schema.shape(schema));
  const nestedItems = (props.input as ObjectInputField<ZObject>).items as
    | Record<string, BaseInputField>
    | undefined;

  const fields = fieldNames.flatMap((name) => {
    const field = nestedItems?.[name];
    if (!field) return [];
    const fieldProps: Partial<ControlProps> = {
      ...props.controlProps?.[name],
      ...resolveFieldI18n(
        tr,
        props.i18nPrefix,
        name,
        props.controlProps?.[name] ?? {},
      ),
      i18nPrefix: childI18nPrefix(props.i18nPrefix, name),
    };
    return [{ name, field, props: fieldProps }];
  });

  // In the row layout each field is a row of the card the form drew, at any
  // depth: a grid would squeeze a label and its control into a third of one
  // (#Q6243).
  const rows = fields.map((it) => (
    <Control
      key={it.name}
      input={it.field}
      disabled={props.disabled}
      {...it.props}
    />
  ));
  const grid = rowLayout ? null : (
    <FormGrid className="grid-cols-12">
      {fields.map((it, i) => (
        <div
          key={it.name}
          className={spanClass(widthFor(it.field, it.props.width))}
        >
          {rows[i]}
        </div>
      ))}
    </FormGrid>
  );

  if (props.variant === "plain") return rowLayout ? <>{rows}</> : grid;

  const add = () => {
    moveFocus.current = "group";
    setRemoved(undefined);
    setExpanded(true);
    setValue({});
  };

  const remove = () => {
    moveFocus.current = "undo";
    // The live values, not `value`: the fields write their own dotted keys,
    // and the object it was added with stays as it was.
    setRemoved(valueAtPath(props.input) ?? value ?? {});
    setValue(undefined);
  };

  const undo = () => {
    const values = removed;
    moveFocus.current = "group";
    setRemoved(undefined);
    setExpanded(true);
    setValue(values);
  };

  const heading = (
    <>
      <div className="flex min-w-0 flex-1 flex-col items-start">
        {isPresent ? (
          meta.label && (
            <legend className="text-sm leading-tight font-medium">
              {meta.label}
              {meta.required && <FormFieldRequiredMark />}
            </legend>
          )
        ) : removed ? (
          <div className="flex items-center gap-2 text-sm" role="status">
            <span className="text-muted-foreground">
              {tr("controlObject.removed", {
                args: [meta.label],
                default: "$1 removed",
              })}
            </span>
            <Button
              type="button"
              variant="outlined"
              size="sm"
              data-slot="control-object-undo"
              disabled={props.disabled}
              onClick={undo}
            >
              <Undo2 className="size-3.5" />
              {tr("controlObject.undo", { default: "Undo" })}
            </Button>
          </div>
        ) : (
          <Button
            type="button"
            variant="outlined"
            size="sm"
            disabled={props.disabled}
            onClick={add}
          >
            <Plus className="size-3.5" />
            {tr("controlObject.add", {
              args: [meta.label],
              default: "Add $1",
            })}
          </Button>
        )}
        {meta.description && (
          <p
            className={cn(
              "text-muted-foreground text-xs leading-tight",
              !isPresent && "mt-1.5",
            )}
          >
            {meta.description}
          </p>
        )}
        {meta.error && (
          <p className="text-danger-text text-xs leading-tight">{meta.error}</p>
        )}
        {note}
      </div>
      {/* At the far end from Add, so a second click on it lands on the
            title (#Q6240). */}
      {showRemove && (
        <Button
          type="button"
          variant="minimal"
          size="sm"
          className="text-muted-foreground"
          aria-label={tr("controlObject.removeNamed", {
            args: [meta.label],
            default: "Remove $1",
          })}
          onClick={remove}
        >
          {tr("controlObject.remove", { default: "Remove" })}
        </Button>
      )}
    </>
  );

  if (rowLayout) {
    return (
      <fieldset
        ref={root}
        tabIndex={-1}
        aria-label={meta.label}
        className="divide-y outline-none"
      >
        <div className="flex items-start gap-3 px-4 py-3">{heading}</div>
        {isPresent && (
          // The rule down the side says where the group ends, which the rows
          // after it would otherwise not.
          <div className="ms-4 divide-y border-s">{rows}</div>
        )}
      </fieldset>
    );
  }

  return (
    <fieldset
      ref={root}
      tabIndex={-1}
      aria-label={meta.label}
      className={cn(
        "outline-none",
        framed ? "pt-2" : "rounded-md border p-3",
        !framed && (meta.error ? "border-danger" : "border-border"),
      )}
    >
      <div className="flex items-start gap-3">
        {heading}
        {isPresent && (
          <Button
            type="button"
            variant="minimal"
            size="icon"
            className="size-8 shrink-0 aria-expanded:bg-transparent"
            aria-expanded={expanded}
            aria-label={
              expanded
                ? tr("controlObject.collapse", { default: "Collapse" })
                : tr("controlObject.expand", { default: "Expand" })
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
      {expanded && isPresent && (
        // With no box of its own, a rule down the side says what is inside.
        <div className={cn("mt-3", framed && "border-s ps-4")}>
          {generated ? (
            <FormFieldGeneratedProvider framed>
              {grid}
            </FormFieldGeneratedProvider>
          ) : (
            grid
          )}
        </div>
      )}
    </fieldset>
  );
};

/**
 * The object as the form holds it now, read along the input's path
 * (`/billing/address`, `/rows/0/address`).
 */
const valueAtPath = (
  input: BaseInputField,
): Record<string, unknown> | undefined => {
  let current: unknown = input.form.currentValues;
  for (const segment of input.path.split("/").filter(Boolean)) {
    current = (current as Record<string, unknown> | undefined)?.[segment];
  }
  return current && typeof current === "object"
    ? (current as Record<string, unknown>)
    : undefined;
};
