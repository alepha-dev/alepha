import * as React from "react";

void React;

import { z } from "alepha";
import { useAlepha } from "alepha/react";
import {
  type BaseInputField,
  parseField,
  useFieldValue,
  useFormListener,
  useFormState,
} from "alepha/react/form";
import { useI18n } from "alepha/react/i18n";
import { resolveSchemaControl, type SchemaControl } from "alepha/react/ui";
import { Check, X } from "lucide-react";
import {
  type ComponentType,
  type HTMLAttributes,
  type ReactElement,
  type ReactNode,
  useState,
} from "react";

import { Input } from "../core/Input.tsx";
import { Switch } from "../core/Switch.tsx";
import { Textarea } from "../core/Textarea.tsx";
import { cn } from "../core/utils.ts";
import { ControlArray, type ControlArrayProps } from "./ControlArray.tsx";
import { ControlDate, type ControlDateProps } from "./ControlDate.tsx";
import { ControlDateRange } from "./ControlDateRange.tsx";
import { ControlNumber } from "./ControlNumber.tsx";
import { ControlObject } from "./ControlObject.tsx";
import { ControlPassword } from "./ControlPassword.tsx";
import { ControlPhone } from "./ControlPhone.tsx";
import {
  ControlSelect,
  type ControlSelectSize,
  type SelectOption,
} from "./ControlSelect.tsx";
import { ControlUpload, type ControlUploadProps } from "./ControlUpload.tsx";
import { emailDomainCompletion } from "./emailDomainCompletion.ts";
import {
  declaredDefault,
  type FormatDefaultOptions,
  fieldDefault,
  formatDefault,
  holdsDefault,
  isEmptyDefault,
} from "./fieldDefault.ts";
import { FormField, formFieldAriaProps } from "./FormField.tsx";
import { useFormFieldAutoSave } from "./FormFieldAutoSaveProvider.tsx";
import { FormFieldDefaultMark } from "./FormFieldDefaultMark.tsx";
import { useFormFieldDefaults } from "./FormFieldDefaultsProvider.tsx";
import { useFormFieldGenerated } from "./FormFieldGeneratedProvider.tsx";
import { useFormFieldLayout } from "./FormFieldLayoutProvider.tsx";
import { FormFieldNoteProvider } from "./FormFieldNoteProvider.tsx";
import { type IconComponent, iconFor } from "./iconHint.tsx";
import { useFieldErrorText } from "./useFieldErrorText.ts";

export interface ControlProps {
  /**
   * Bound `InputField` from `useForm`. Carries value, schema, and error state.
   */
  input: BaseInputField;
  /**
   * Field label. Falls back to schema `title` or the field name.
   */
  label?: string;
  /**
   * Helper text shown below the control. Falls back to schema `description`.
   */
  description?: string;
  /**
   * Force a single-line text input, whatever the schema's length limit: above
   * 256 characters, a textarea is drawn otherwise.
   */
  text?: boolean;
  /**
   * Force a textarea.
   */
  area?: boolean;
  /**
   * Force a masked password input: a single line, whatever the schema's
   * length limit. With `area`, a masked textarea instead, for a secret of
   * several lines (a PEM key), whose line breaks an `<input>` drops.
   */
  password?: boolean;
  /**
   * Domains an email field suggests after `@`, shown in grey and accepted
   * with Tab, → or a tap: `jane@g` offers `gmail.com`. Defaults to
   * `DEFAULT_EMAIL_DOMAINS`; `false` turns the suggestion off.
   */
  emailDomains?: readonly string[] | false;
  /**
   * Draw a phone field: a country picker and the number laid out as it is
   * typed, held in E.164. The default for a schema whose format is `tel` or
   * `phone`, `z.e164()` included; `false` keeps a plain phone input there. See
   * {@link ControlPhone}.
   */
  phone?: boolean;
  /**
   * The country a phone field reads a number in when it carries no code, as
   * an ISO code (`"FR"`). Defaults to the region of the browser's language.
   */
  country?: string;
  /**
   * Draw a boolean field as a `<Switch>` (an on/off toggle) instead of the
   * default Yes / No select.
   *
   * A boolean is a select by default because a select can be left empty: an
   * `.optional()` boolean holds `undefined` until somebody answers, and its
   * clear button puts it back there. A switch always holds `true` or
   * `false`, so keep it for a setting that is on or off and nothing else.
   */
  switch?: boolean;
  /**
   * Force a numeric input.
   */
  number?: boolean;
  /**
   * Force the file-upload control (alias for `upload`).
   */
  file?: boolean;
  /**
   * The file picker's `accept` filter (`".csv,text/csv"`, `"image/*"`), for
   * `file` and for `upload`; an `upload` object's own `accept` wins.
   */
  accept?: string;
  /**
   * Force a date picker.
   */
  date?: boolean;
  /**
   * Force a date-time picker.
   */
  datetime?: boolean;
  /**
   * Force a date-range picker, regardless of the schema's format.
   *
   * Rarely needed: `z.dateRange()` tags the array itself, so the control
   * selects itself. Here for the same reason `date` and `datetime` are - a
   * field whose schema is a plain pair of strings can still ask for it.
   */
  dateRange?: boolean;
  /**
   * Force a month picker: the value is `YYYY-MM`.
   */
  month?: boolean;
  /**
   * Force a time picker.
   */
  time?: boolean;
  /**
   * Date picker caption style: `"dropdown"` swaps the month arrows for
   * month/year selects. See {@link ControlDateProps.captionLayout}.
   */
  captionLayout?: ControlDateProps["captionLayout"];
  /** First selectable month of a date picker. */
  startMonth?: Date;
  /** Last selectable month of a date picker. */
  endMonth?: Date;
  /**
   * Earliest value of a date picker: the days before it are disabled. See
   * {@link ControlDateProps.min}.
   */
  min?: ControlDateProps["min"];
  /**
   * Latest value of a date picker: the days after it are disabled. See
   * {@link ControlDateProps.max}.
   */
  max?: ControlDateProps["max"];
  /**
   * Date-of-birth shorthand: a year dropdown covering the last 120 years.
   * See {@link ControlDateProps.birthdate}.
   */
  birthdate?: boolean;
  /**
   * Force a `<Select>`.
   */
  select?: boolean;
  /**
   * Force a combobox (searchable select). Alias for `searchable: true`.
   */
  combobox?: boolean;
  /**
   * Force the select's search input on or off. Defaults to "auto": on for an
   * async list, when `createNewEntry` is set, or above ~50 options.
   */
  searchable?: boolean;
  /**
   * Force a `<Segmented>` control (one option visible at a time).
   */
  segmented?: boolean;
  /**
   * The segmented control's look. See `ControlSelectProps.segmentedVariant`.
   */
  segmentedVariant?: "subtle" | "solid";
  /**
   * Render a multi-choice field (an array of options) as a group of
   * checkboxes, every option visible. See `ControlSelectProps.checkboxes`.
   */
  checkboxes?: boolean;
  /**
   * Render a multi-choice field (an array of options) as a row of toggles,
   * every option visible. See `ControlSelectProps.chips`.
   */
  chips?: boolean;
  /**
   * Force a slider (numeric only).
   */
  slider?: boolean;
  /**
   * What a number is stored in: the field is then an amount beside a unit.
   * See `$control.unit`.
   */
  unit?: "ms" | "s" | "bytes";
  /**
   * Force a nested `<ControlObject>` for object-typed schemas.
   */
  object?: boolean;
  /**
   * Force a nested `<ControlArray>` for array-typed schemas.
   */
  array?: boolean;
  /**
   * Props forwarded to the nested `<ControlObject>`, keyed by child field name.
   * This is the only way to reach INSIDE an object field: without it a caller
   * can style/override the object as a whole but never one of its children
   * (e.g. attaching a `custom` widget to `payg.zoneFareCents`).
   */
  /**
   * Dictionary prefix for schema-generated labels/help: this field reads
   * `<prefix>.<name>` and `<prefix>.<name>.desc`, and passes the extended
   * prefix down into nested objects and array items.
   */
  i18nPrefix?: string;
  objectProps?: {
    controlProps?: Record<string, Partial<Omit<ControlProps, "input">>>;
    variant?: "fieldset" | "plain";
    defaultExpanded?: boolean;
  };
  /**
   * Props forwarded to the nested `<ControlArray>` of a list of objects: how
   * its items are laid out and named, and `controlProps` for the fields of
   * each item, keyed by field name.
   */
  arrayProps?: Pick<
    ControlArrayProps,
    | "addLabel"
    | "columns"
    | "confirmDelete"
    | "controlProps"
    | "defaultExpanded"
    | "forceTabs"
    | "renderTabName"
  >;
  /**
   * Custom render component receiving `{value, onChange}`.
   */
  custom?: ComponentType<{ value: unknown; onChange: (v: unknown) => void }>;
  /**
   * The leading icon. Unset, a field placed by hand gets the one its schema
   * suggests, and a field of an `<AutoForm>` gets none; `null` removes it.
   */
  icon?: IconComponent | string | null;
  /**
   * Disable the control.
   */
  disabled?: boolean;
  /**
   * Render slot before the control.
   */
  top?: ReactNode;
  /**
   * Render slot after the control.
   */
  bottom?: ReactNode;
  /**
   * A status drawn inside the right end of a text input, such as a tick or a
   * cross saying whether the value is accepted. Decoration only: it takes no
   * pointer events, so put anything the reader must act on in `bottom`.
   *
   * The auto-save tick and the clear button own that corner when they show,
   * and hide it meanwhile. The input reserves its gutter while it is drawn.
   */
  trailing?: ReactNode;
  /**
   * An error to show now, drawn exactly like a validation error. Wins over
   * the form's own, which only exists once the form has been submitted: a
   * multi-step wizard whose Next is not a submit uses this to refuse a value
   * the moment it is typed.
   */
  error?: string;
  /**
   * Width slot inside an `<AutoForm>` group (mapped to a CSS grid column
   * span). Read by the parent group; ignored when rendering standalone.
   */
  width?: 100 | 75 | 66 | 50 | 33 | 25;
  /**
   * HTML `autocomplete` hint passed to the underlying input.
   */
  autoComplete?: string;
  /**
   * Placeholder text. On a text-shaped control this is the HTML
   * `placeholder`; on a select it is the trigger text shown while nothing is
   * picked.
   */
  placeholder?: string;
  /**
   * Autofocus the control on mount. Forwarded to the text, number, password
   * or textarea input the control renders. Ignored by the variants that are
   * not a single focusable field (select, date, upload, array, object).
   *
   * Every forward site carries an `oxlint-disable-next-line
   * jsx-a11y/no-autofocus`. That rule is right about a page that grabs focus
   * unbidden and wrong here: nothing focuses unless a caller passed this prop,
   * and it is the caller the rule should be asking. Left to fire, it did real
   * damage once - a lint pass deleted the forwarding and left the prop
   * declared, so login and dialog forms silently stopped focusing their first
   * field and two components grew `getElementById(...).focus()` workarounds.
   */
  autoFocus?: boolean;
  /**
   * Visible row count for the textarea variant. Overrides the value
   * auto-derived from the schema's `maxLength`. Ignored by other variants.
   */
  rows?: number;
  /**
   * Escape hatch: extra native attributes (event handlers, `className`,
   * `aria-*`, `data-*`, `style`, …) forwarded to whichever element the
   * control actually renders (text input / textarea / password input). The
   * form bindings (`value`, `onChange`, `id`, `name`) always win and cannot
   * be overridden here.
   *
   * `data-*` is spelled out because `HTMLAttributes` does not carry it:
   * TypeScript special-cases dashed attributes in JSX only, so an object
   * literal `{ "data-testid": … }` is an excess property and fails to
   * compile. Without this a control cannot carry a test hook, which meant a
   * surface with an e2e had to keep a raw `<input>` rather than adopt the
   * shared control.
   *
   * ⚠️ **`autoComplete` does not go here.** `Control` takes it as a
   * first-class prop, and `ControlPassword` writes its own after spreading
   * this object - so a value passed through `inputProps` is silently
   * replaced by `"current-password"`, which on a field holding a deploy
   * token is the password-manager prompt the masking exists to avoid.
   */
  inputProps?: HTMLAttributes<HTMLElement> & {
    [attribute: `data-${string}`]: string | number | boolean | undefined;
  };
  /**
   * Allow user to create new entries in select / multi-select.
   */
  createNewEntry?: boolean | ((query: string) => unknown);
  /**
   * Inline option list for select / combobox controls. Infer array or
   * async loader. Overrides schema-derived `enum` when present.
   */
  items?:
    | SelectOption[]
    | ((query: string) => SelectOption[] | Promise<SelectOption[]>);
  /**
   * Forwarded to `ControlSelect`: the option count above which a function
   * `items` is called on every search instead of once. `0` always searches
   * the server, for a list (users, say) that is never all loaded at once.
   */
  loaderThreshold?: number;
  /**
   * Whether the field offers a way back to empty.
   *
   * On a `ControlSelect`, `true` adds a synthetic "none" row that resets the
   * field to `undefined`; use it for optional filter chips.
   *
   * On a text field the affordance is the opposite way round: an optional
   * field already shows a clear (×) button whenever it holds a value, and
   * `false` takes it away. Pass `false` when emptying the field is not
   * something the API can honour: a username has no "unset" on the server,
   * so offering the button would promise an edit that silently does nothing.
   */
  clearable?: boolean;
  /**
   * Forwarded to `ControlSelect`: label of the `clearable` row, also
   * used as the empty-state trigger placeholder. Defaults to "None".
   */
  clearLabel?: string;
  /**
   * Trigger text for a multi-select whose selection is too long to name, e.g.
   * `(n) => \`${n} status\``. One selection always shows the value itself, so
   * this is only ever asked for two or more past `maxTriggerLength`. Defaults
   * to `"{n} values"`.
   */
  countLabel?: (count: number) => string;
  /**
   * Forwarded to `ControlSelect`: the longest joined text a multi-select
   * trigger names its selection with before it collapses to `countLabel`.
   * Defaults to 20.
   */
  maxTriggerLength?: number;
  /**
   * Forwarded to `ControlSelect`: extra className on the trigger.
   * Useful for sizing filter chips inline.
   */
  triggerClassName?: string;
  /**
   * Trigger height and type scale, for the select-shaped controls. Defaults
   * to `default`; `xs` is for a control that sits ON a row of text rather
   * than in a form.
   */
  size?: ControlSelectSize;
  /**
   * Render the select trigger borderless and transparent, so it reads as the
   * row it sits on rather than as a form field. Pairs with `size="xs"`.
   */
  minimal?: boolean;
  /**
   * Forwarded to `ControlSelect`: drawn at the top of a select's popup, for
   * a setting that changes what the choice means (a filter's "is / is not").
   */
  popupHeader?: ReactNode;
  /**
   * Forwarded to `ControlSelect`: a short qualifier drawn before the
   * selected label on the trigger ("not Active").
   */
  triggerPrefix?: ReactNode;
  /**
   * Forwarded to `ControlSelect`: extra className on a select's popup, e.g.
   * `w-max min-w-48` to size it from its content rather than its trigger.
   */
  popupClassName?: string;
  /**
   * Forwarded to `ControlSelect` and `ControlDateRange`: an element drawn
   * INSTEAD of the field, as the button that opens its popup. See
   * `ControlSelectProps.trigger`.
   */
  trigger?: ReactElement<{ children?: ReactNode }>;
  /**
   * Forwarded to `ControlSelect` and `ControlDateRange`: the popup opened or
   * closed.
   */
  onPopupOpenChange?: (open: boolean) => void;
  /**
   * Render a managed upload control (image preview, multi, drag-drop)
   * that calls `FileController.uploadFile` and stores the file ID(s) in
   * the form value. Pass `true` for defaults or an options object.
   */
  upload?:
    | boolean
    | Pick<
        ControlUploadProps,
        "multi" | "accept" | "maxSize" | "bucket" | "image"
      >;
}

/**
 * Schema-driven form field renderer. Inspects the bound `InputField` from
 * `useForm`, evaluates `schema.$control` (object or function), merges the
 * result with explicit props, and dispatches to the right sub-control.
 */
export const Control = (props: ControlProps) => {
  const form = useFormState(props.input, ["error", "dirty"]);
  const errorText = useFieldErrorText();
  const { tr, l } = useI18n();
  const defaults = useFormFieldDefaults();
  const autoSaveEnabled = useFormFieldAutoSave();
  const rowLayout = useFormFieldLayout() === "row";
  // A page of generated fields each with the glyph of its type (`T`, `#`, a
  // list) says nothing about any of them (#Q6244).
  const guessIcon = !useFormFieldGenerated().generated;
  const [value, setValue] = useFieldValue(props.input);
  // The email domain suggestion shows only while the field has focus, and
  // Escape hides it until the value changes.
  const [focused, setFocused] = useState(false);
  const [dismissedAt, setDismissedAt] = useState<string>();

  // Function-form `$control` reads other fields → re-render on any
  // change. Infer `$control` (object) does not need this subscription.
  useDynamicControlRefresh(props.input);

  if (!props.input?.props) return null;

  const parsed = parseField(props.input, {
    label: props.label,
    description: props.description,
    error: form.error,
  });
  parsed.error = errorText(parsed.error);
  const meta = props.error ? { ...parsed, error: props.error } : parsed;

  // ── Resolve $control (object | function | false) ─────────────────
  const resolved = resolveSchemaControl(meta.control, {
    form: props.input.form,
    value,
  });
  // `null` is gone, `hidden` is present-but-invisible. A control renders
  // nothing for either; only the LAYOUT tells them apart.
  if (resolved === null || resolved.hidden) return null;

  const merged = {
    ...props,
    ...(resolved as Partial<ControlProps>),
  } as ControlProps & Partial<SchemaControl>;

  // ── Default marker ───────────────────────────────────────────────
  const fallback = fieldDefault(defaults, props.input);
  // The fields of an object say what differs. The object itself only does
  // when it is there and its default is not, or the other way round.
  const isObject = !!merged.object || meta.isObject;
  const atDefault =
    !fallback ||
    (isObject
      ? meta.required || (value != null) === (fallback.value != null)
      : holdsDefault(value, fallback.value, meta.isArray && !!meta.enum));
  const note = atDefault ? undefined : (
    <FormFieldDefaultMark
      label={merged.label ?? meta.label}
      empty={isEmptyDefault(fallback.value)}
      text={formatDefault({
        meta,
        value: fallback.value,
        drawn: merged as FormatDefaultOptions["drawn"],
        tr,
        l,
      })}
      disabled={merged.disabled}
      onReset={() => setValue(structuredClone(fallback.value))}
    />
  );
  const draw = (body: ReactNode) => {
    const drawn = wrapWithSlots(merged, body);
    // Always set where defaults are: a field inside another must not repeat
    // the note of the one around it.
    return defaults ? (
      <FormFieldNoteProvider note={note}>{drawn}</FormFieldNoteProvider>
    ) : (
      drawn
    );
  };

  // ── Custom escape hatch ──────────────────────────────────────────
  if (merged.custom) {
    const Custom = merged.custom;
    return draw(
      <FormField
        onBlur={() => props.input.form?.blur(props.input.path)}
        id={meta.id}
        label={merged.label ?? meta.label}
        description={merged.description ?? meta.description}
        error={meta.error}
        required={meta.required}
      >
        <Custom value={value} onChange={(v) => setValue(v)} />
      </FormField>,
    );
  }

  // ── Recursive: object / array of objects ─────────────────────────
  if (merged.object || meta.isObject) {
    return draw(
      <ControlObject
        input={props.input}
        label={merged.label ?? props.label}
        description={merged.description ?? props.description}
        disabled={merged.disabled}
        i18nPrefix={merged.i18nPrefix}
        controlProps={merged.objectProps?.controlProps}
        variant={merged.objectProps?.variant}
        defaultExpanded={merged.objectProps?.defaultExpanded}
        clearable={merged.clearable}
      />,
    );
  }
  if (merged.array || meta.isArrayOfObjects) {
    return draw(
      <ControlArray
        input={props.input}
        i18nPrefix={merged.i18nPrefix}
        label={merged.label ?? props.label}
        description={merged.description ?? props.description}
        disabled={merged.disabled}
        addLabel={merged.arrayProps?.addLabel}
        columns={merged.arrayProps?.columns}
        confirmDelete={merged.arrayProps?.confirmDelete}
        controlProps={merged.arrayProps?.controlProps}
        defaultExpanded={merged.arrayProps?.defaultExpanded}
        forceTabs={merged.arrayProps?.forceTabs}
        renderTabName={merged.arrayProps?.renderTabName}
      />,
    );
  }

  // ── File: managed upload (image preview, multi, drag-drop) ──────
  // Checked early so it wins over the array→combobox branch below
  // when the schema is `z.array(z.string())` with $control.upload.
  if (merged.upload) {
    const uploadOpts =
      typeof merged.upload === "object"
        ? (merged.upload as Partial<ControlUploadProps>)
        : {};
    return draw(
      <ControlUpload
        input={props.input}
        label={merged.label ?? props.label}
        description={merged.description ?? props.description}
        disabled={merged.disabled}
        accept={merged.accept}
        {...uploadOpts}
      />,
    );
  }

  // ── Items provided → select / multi / combobox ───────────────────
  // Read before the numeric branch, because that branch owns every numeric
  // schema by default and `ControlNumber` has nowhere to put an option list:
  // a `z.number()` field handed `items` used to render a bare spinner and drop
  // the rows on the floor, silently. An explicit list is an explicit request
  // for a select, so it wins - `slider` / `number` still override it below.
  const items = (merged as Record<string, unknown>).items as
    | undefined
    | unknown[]
    | ((q: string) => unknown);

  // ── Number / slider ──────────────────────────────────────────────
  if (
    merged.slider ||
    merged.number ||
    (!merged.select &&
      !merged.segmented &&
      !merged.combobox &&
      items == null &&
      (meta.type === "number" || meta.type === "integer"))
  ) {
    return draw(
      <ControlNumber
        input={props.input}
        label={merged.label ?? props.label}
        description={merged.description ?? props.description}
        slider={merged.slider}
        icon={
          resolveIcon(merged.icon, guessIcon ? meta.iconHint : undefined) ??
          null
        }
        unit={merged.unit}
        disabled={merged.disabled}
        // oxlint-disable-next-line jsx-a11y/no-autofocus -- forwarded only when the caller asked, see `autoFocus` above
        autoFocus={merged.autoFocus}
      />,
    );
  }

  // ── Date range ───────────────────────────────────────────────────
  //
  // ⚠️ ABOVE the array branch below, and that placement is the whole of it.
  // `z.dateRange()` IS an array, so the `meta.isArray` test twenty lines down
  // matches it first and renders a range as a multi-select combobox - which
  // looks like a deliberate control and is silently the wrong one. Sitting
  // this beside the date branch further down, where it reads as though it
  // belongs, is exactly the mistake.
  //
  // Keyed on the format LITERAL, never on "array whose items are dates": that
  // second test cannot tell a range from an ordinary list of two days, and it
  // is what would make a later `date-time-range` a rewrite rather than one
  // more literal plus a `withTime` prop.
  if (merged.dateRange || meta.format === "date-range") {
    return draw(
      <ControlDateRange
        input={props.input}
        label={merged.label ?? props.label}
        description={merged.description ?? props.description}
        disabled={merged.disabled}
        clearable={merged.clearable}
        placeholder={merged.placeholder}
        triggerClassName={merged.triggerClassName}
        // From `props`, like the select's below: a node has no place in a
        // schema's `$control`.
        triggerPrefix={props.triggerPrefix}
        trigger={props.trigger}
        onPopupOpenChange={props.onPopupOpenChange}
      />,
    );
  }

  // ── Boolean → switch, when asked ─────────────────────────────────
  //
  // Opt-in: a boolean is a Yes / No select by default (the branch below), so
  // an optional one can stay `undefined`. Above the select branch so that a
  // `switch` wins over the boolean default, below the date range so it never
  // sees an array.
  if (
    meta.type === "boolean" &&
    merged.switch &&
    !merged.select &&
    !merged.segmented &&
    !merged.combobox &&
    !merged.checkboxes &&
    !merged.chips &&
    items == null
  ) {
    return draw(
      <FormField
        onBlur={() => props.input.form?.blur(props.input.path)}
        id={meta.id}
        label={merged.label ?? meta.label}
        description={merged.description ?? meta.description}
        error={meta.error}
        // A switch always holds a value, on or off: a required marker on it
        // asks for something the reader cannot fail to give. `aria-required`
        // is left off for the same reason.
        required={false}
      >
        <div className="flex h-9 items-center">
          <Switch
            {...merged.inputProps}
            id={meta.id}
            // Same omission as the numeric control had: without a name the
            // toggle is invisible to `[name="…"]` lookups, including
            // `AutoForm`'s scroll-to-first-error.
            name={props.input.props.name}
            disabled={merged.disabled}
            checked={Boolean(value)}
            onCheckedChange={(v) => setValue(v)}
          />
        </div>
      </FormField>,
    );
  }

  // ── Boolean → Yes / No select (the default) ──────────────────────
  //
  // `ControlSelect` gives a boolean with no `items` its two rows and coerces
  // the pick back to `true` / `false`. An `.optional()` boolean is clearable
  // unless the caller says otherwise: it starts empty, and its clear button
  // puts it back to `undefined`. A `.default(x)` boolean is not required (no
  // marker) but gets no clear button: it starts on its default, and emptied
  // it would submit that default again, so "None" would be a lie.
  const isBoolean = meta.type === "boolean";
  const booleanClearable =
    isBoolean && !meta.required && declaredDefault(props.input) === undefined;

  if (
    merged.select ||
    merged.combobox ||
    merged.segmented ||
    merged.checkboxes ||
    merged.chips ||
    isBoolean ||
    meta.isEnum ||
    (meta.isArray && !meta.isArrayOfObjects) ||
    items != null
  ) {
    return draw(
      <ControlSelect
        input={props.input}
        label={merged.label ?? props.label}
        description={merged.description ?? props.description}
        segmented={merged.segmented}
        segmentedVariant={merged.segmentedVariant}
        checkboxes={merged.checkboxes}
        chips={merged.chips}
        combobox={merged.combobox}
        searchable={merged.searchable}
        items={items as never}
        // Every field carries a leading icon, a select included: the list
        // glyph unless the caller names one or passes `null`. Not on a
        // `minimal` trigger, the toolbar filter chip, which names itself with
        // a `triggerPrefix` and would only get noisier.
        icon={
          merged.minimal
            ? resolveIcon(merged.icon)
            : resolveIcon(merged.icon, guessIcon ? "list" : undefined)
        }
        disabled={merged.disabled}
        createNewEntry={
          merged.createNewEntry as boolean | ((q: string) => never) | undefined
        }
        clearable={merged.clearable ?? (booleanClearable ? true : undefined)}
        clearLabel={merged.clearLabel}
        countLabel={merged.countLabel}
        loaderThreshold={merged.loaderThreshold}
        maxTriggerLength={merged.maxTriggerLength}
        // Dropped here until now, so a picker that needed to name its own
        // empty state ("Pick an epic…") could not be a `Control` at all.
        placeholder={merged.placeholder}
        triggerClassName={merged.triggerClassName}
        size={merged.size}
        minimal={merged.minimal}
        // Used to be dropped here, silently: every `inputProps={{ "aria-label"
        // }}` on a select-shaped Control (the epics and quests status filters
        // among them) named nothing at all, because the trigger is a button
        // with no visible label to borrow a name from.
        triggerProps={merged.inputProps}
        // From `props`, not `merged`: a node has no business in a schema's
        // `$control`, so there is nothing for the merge to contribute.
        popupHeader={props.popupHeader}
        triggerPrefix={props.triggerPrefix}
        popupClassName={merged.popupClassName}
        trigger={props.trigger}
        onPopupOpenChange={props.onPopupOpenChange}
      />,
    );
  }

  // ── Date / time ──────────────────────────────────────────────────
  if (
    merged.date ||
    merged.datetime ||
    merged.time ||
    merged.month ||
    meta.format === "date" ||
    meta.format === "date-time" ||
    meta.format === "time"
  ) {
    return draw(
      <ControlDate
        input={props.input}
        label={merged.label ?? props.label}
        description={merged.description ?? props.description}
        date={merged.date}
        datetime={merged.datetime}
        time={merged.time}
        month={merged.month}
        inputProps={merged.inputProps}
        disabled={merged.disabled}
        clearable={merged.clearable}
        captionLayout={merged.captionLayout}
        startMonth={merged.startMonth}
        endMonth={merged.endMonth}
        min={merged.min}
        max={merged.max}
        birthdate={merged.birthdate}
      />,
    );
  }

  // ── File (raw) ───────────────────────────────────────────────────
  if (merged.file) {
    return draw(
      <FormField
        onBlur={() => props.input.form?.blur(props.input.path)}
        id={meta.id}
        label={merged.label ?? meta.label}
        description={merged.description ?? meta.description}
        error={meta.error}
        required={meta.required}
      >
        <Input
          id={meta.id}
          name={props.input.props.name}
          type="file"
          accept={merged.accept}
          disabled={merged.disabled}
          onChange={(e) => setValue(e.target.files?.[0])}
        />
      </FormField>,
    );
  }

  // ── Password ─────────────────────────────────────────────────────
  // Before the auto-textarea, which shows what is typed: a secret with a large
  // limit must stay masked.
  const isPassword =
    merged.password ||
    meta.iconHint === "password" ||
    meta.format === "password";
  if (isPassword) {
    return draw(
      <ControlPassword
        onBlur={() => props.input.form?.blur(props.input.path)}
        id={meta.id}
        name={props.input.props.name}
        label={merged.label ?? meta.label}
        description={merged.description ?? meta.description}
        error={meta.error}
        required={meta.required}
        disabled={merged.disabled}
        autoComplete={merged.autoComplete}
        // oxlint-disable-next-line jsx-a11y/no-autofocus -- forwarded only when the caller asked, see `autoFocus` above
        autoFocus={merged.autoFocus}
        inputProps={merged.inputProps}
        multiline={merged.area}
        rows={merged.rows}
        placeholder={merged.placeholder}
        icon={resolveIcon(merged.icon, guessIcon ? "password" : undefined)}
        value={String(value ?? "")}
        onChange={(v) => setValue(v)}
      />,
    );
  }

  // ── Phone ────────────────────────────────────────────────────────
  // `text` and `area` name another control, so they win over the format.
  const isPhone =
    merged.phone ??
    (!merged.text &&
      !merged.area &&
      (meta.format === "tel" || meta.format === "phone"));
  if (isPhone) {
    return draw(
      <ControlPhone
        input={props.input}
        label={merged.label ?? props.label}
        description={merged.description ?? props.description}
        error={props.error}
        country={merged.country}
        disabled={merged.disabled}
        clearable={merged.clearable}
        autoComplete={merged.autoComplete}
        // oxlint-disable-next-line jsx-a11y/no-autofocus -- forwarded only when the caller asked, see `autoFocus` above
        autoFocus={merged.autoFocus}
        placeholder={merged.placeholder}
        trailing={merged.trailing}
        inputProps={merged.inputProps}
      />,
    );
  }

  // ── Auto-textarea: explicit `area`, or maxLength > 256 without `text` ─
  const maxLength = meta.constraints.maxLength ?? 0;
  if (merged.area || (maxLength > 256 && !merged.text)) {
    const rows =
      merged.rows ?? (maxLength > 1024 ? 6 : maxLength > 512 ? 4 : 2);
    return draw(
      <FormField
        wide
        onBlur={() => props.input.form?.blur(props.input.path)}
        id={meta.id}
        label={merged.label ?? meta.label}
        description={merged.description ?? meta.description}
        error={meta.error}
        required={meta.required}
      >
        <Textarea
          {...merged.inputProps}
          {...formFieldAriaProps({
            id: meta.id,
            error: meta.error,
            description: merged.description ?? meta.description,
            required: meta.required,
          })}
          id={meta.id}
          name={props.input.props.name}
          rows={rows}
          disabled={merged.disabled}
          maxLength={maxLength || undefined}
          autoComplete={merged.autoComplete}
          // oxlint-disable-next-line jsx-a11y/no-autofocus -- forwarded only when the caller asked, see `autoFocus` above
          autoFocus={merged.autoFocus}
          placeholder={merged.placeholder}
          value={String(value ?? "")}
          onChange={(e) => setValue(e.target.value)}
        />
      </FormField>,
    );
  }

  // ── Default text input with format-driven HTML5 type + icon ──────
  const Icon = resolveIcon(merged.icon, guessIcon ? meta.iconHint : undefined);
  const htmlType =
    meta.format === "email"
      ? "email"
      : meta.format === "url" || meta.format === "uri"
        ? "url"
        : meta.format === "tel" || meta.format === "phone"
          ? "tel"
          : "text";

  // Derive a sensible HTML `autocomplete` hint from the schema format so
  // password managers and browser autofill behave correctly out of the box.
  // Explicit `autoComplete` prop always wins.
  const autoCompleteFromFormat =
    meta.format === "email"
      ? "email"
      : meta.format === "tel" || meta.format === "phone"
        ? "tel"
        : meta.format === "url" || meta.format === "uri"
          ? "url"
          : undefined;
  const autoComplete = merged.autoComplete ?? autoCompleteFromFormat;

  // A value typed verbatim (an account identifier, an address, a code) must
  // not be rewritten by the keyboard: iOS capitalises the first letter of a
  // username by default, and a sign-in then fails on "Test@mobile.test".
  const verbatim =
    htmlType === "email" ||
    htmlType === "url" ||
    ["username", "email", "tel", "url", "one-time-code"].includes(
      autoComplete ?? "",
    );

  // ── Right-side affordance: tick (when dirty) or clear (when nullable) ─
  // Tick only renders inside an `<AutoForm autoSave>` tree (or any caller
  // that explicitly wraps with `<FormFieldAutoSaveProvider value>`).
  const showSave = autoSaveEnabled && !!form.dirty && !merged.disabled;
  const isNullable =
    !meta.required && value != null && value !== "" && !merged.disabled;
  // `clearable !== false`, not `clearable === true`: an optional text field
  // offers the button by default and a caller opts *out* of it. See the prop.
  const showClear = !showSave && isNullable && merged.clearable !== false;
  // The right gutter is reserved only while the tick is drawn, or while the
  // cross is drawn AND the field has focus. Kept on every editable field, it
  // took 36px from the text of each one and cut placeholders short for a
  // button that was not there ("Rechercher client, terr…"). At rest the cross
  // floats over the end of the value on a fade instead, so a settings row
  // shows "Delete project" rather than "Delete proj"; once focused the gutter
  // comes back, since the caret must never sit under the button. The input
  // is border-box, so the padding never changes its width.
  const showTrailing = !showSave && !showClear && merged.trailing != null;
  const reserveGutter = showSave || showTrailing;

  const text = String(value ?? "");
  // An email by schema, or by hint: a sign-in identifier is a plain string
  // whose `autoComplete` says `email`, or `username` when it also takes an
  // email. Nothing is suggested before an `@`, so a username is untouched.
  const autoCompleteTokens = (autoComplete ?? "").split(/\s+/);
  const takesEmail =
    htmlType === "email" ||
    autoCompleteTokens.includes("email") ||
    autoCompleteTokens.includes("username");
  const completion =
    takesEmail &&
    focused &&
    !merged.disabled &&
    merged.emailDomains !== false &&
    dismissedAt !== text
      ? emailDomainCompletion(text, merged.emailDomains)
      : "";
  const acceptCompletion = () => setValue(text + completion);

  return draw(
    <FormField
      onBlur={() => props.input.form?.blur(props.input.path)}
      id={meta.id}
      label={merged.label ?? meta.label}
      description={merged.description ?? meta.description}
      error={meta.error}
      required={meta.required}
    >
      <div className={cn("relative", rowLayout && "w-full sm:w-auto")}>
        {Icon && (
          <Icon className="text-muted-foreground pointer-events-none absolute start-3 top-1/2 size-4 -translate-y-1/2" />
        )}
        <Input
          autoCapitalize={verbatim ? "none" : undefined}
          autoCorrect={verbatim ? "off" : undefined}
          spellCheck={verbatim ? false : undefined}
          {...merged.inputProps}
          {...formFieldAriaProps({
            id: meta.id,
            error: meta.error,
            description: merged.description ?? meta.description,
            required: meta.required,
          })}
          id={meta.id}
          name={props.input.props.name}
          type={htmlType}
          disabled={merged.disabled}
          autoComplete={autoComplete}
          // oxlint-disable-next-line jsx-a11y/no-autofocus -- forwarded only when the caller asked, see `autoFocus` above
          autoFocus={merged.autoFocus}
          placeholder={merged.placeholder}
          value={String(value ?? "")}
          minLength={meta.constraints.minLength}
          maxLength={meta.constraints.maxLength}
          pattern={meta.constraints.pattern}
          // `cn`, not a plain join: the settings width below has to be
          // overridable by the caller, and only `cn`'s merge can decide
          // that `sm:w-96` beats `sm:w-64` rather than both landing on the
          // element. Order is precedence: later wins.
          className={cn(
            // Row layout is the settings-card shape, whose right-hand cell is
            // an `auto` grid column: `w-full` there resolves against the
            // input's own intrinsic size (~172px), so every card would get a
            // slightly different control column. 256px is the width every
            // hand-written `SettingsRow` already passes; encoded once here.
            // Below `sm` the row stacks, and `w-full` from `<Input>` is right.
            rowLayout && "sm:w-64",
            merged.inputProps?.className,
            Icon && "ps-9",
            reserveGutter && "pe-9",
            showClear && "focus:pe-9",
          )}
          onChange={(e) => setValue(e.target.value)}
          onFocus={(e) => {
            merged.inputProps?.onFocus?.(e);
            setFocused(true);
          }}
          onBlur={(e) => {
            merged.inputProps?.onBlur?.(e);
            setFocused(false);
          }}
          onKeyDown={(e) => {
            merged.inputProps?.onKeyDown?.(e);
            if (e.defaultPrevented) return;
            if (completion) {
              // `selectionStart` is null on `type="email"`: no caret to
              // check there, so → accepts wherever the caret is.
              const { selectionStart } = e.currentTarget;
              const atEnd =
                selectionStart == null || selectionStart === text.length;
              if (
                (e.key === "Tab" && !e.shiftKey) ||
                (e.key === "ArrowRight" && atEnd)
              ) {
                e.preventDefault();
                acceptCompletion();
                return;
              }
              if (e.key === "Escape") {
                setDismissedAt(text);
                return;
              }
            }
            if (e.key !== "Enter") return;
            // The commit the auto-save effect deliberately withholds from a
            // text field on every keystroke. Its comment offers "Enter or the
            // inline tick button" as the two ways to commit - and only the
            // tick ever existed. `AutoForm` in auto-save mode renders no
            // submit button, so the browser's implicit submission never fires
            // and Enter did nothing at all, on every text field in every
            // auto-saving form.
            //
            // Guarded on `showSave` so it is inert outside auto-save mode and
            // on a pristine field, where a normal form's own Enter handling
            // must keep working.
            if (!showSave) return;
            e.preventDefault();
            // `props.input.form`, the same handle the tick button submits
            // through. The local `form` is only the `dirty` / `error` slice.
            void props.input.form.submit();
          }}
        />
        {completion && (
          // The typed text again, invisible, so the grey rest of the domain
          // lands right after the caret. Same border, padding and font as
          // `<Input>`.
          <div
            aria-hidden
            data-slot="control-email-suggestion"
            className={cn(
              "pointer-events-none absolute inset-0 flex items-center overflow-hidden rounded-lg border border-transparent px-2.5 py-1 text-base whitespace-pre md:text-sm",
              Icon && "ps-9",
              (reserveGutter || showClear) && "pe-9",
            )}
          >
            <span className="invisible">{text}</span>
            {/* oxlint-disable-next-line jsx-a11y/no-static-element-interactions -- a pointer shortcut in an aria-hidden overlay; the keyboard accepts with Tab or → */}
            <span
              className="text-muted-foreground pointer-events-auto cursor-pointer"
              // `mousedown`, not `click`: the input keeps its focus.
              onMouseDown={(e) => {
                e.preventDefault();
                acceptCompletion();
              }}
            >
              {completion}
            </span>
          </div>
        )}
        {showSave && (
          <button
            type="button"
            onClick={() => props.input.form.submit()}
            aria-label={tr("autoForm.save", { default: "Save" })}
            className="text-primary hover:text-primary/80 absolute end-2 top-1/2 -translate-y-1/2 p-1"
          >
            <Check className="size-3.5" />
          </button>
        )}
        {showClear && (
          <button
            type="button"
            onClick={() => setValue(undefined)}
            aria-label={tr("control.clear", { default: "Clear" })}
            // `data-slot` like every other clear in the kit
            // (`combobox-clear`, and `control-clear` on the field trigger).
            // It was the only one without a hook, so the only way to address
            // it was its `aria-label` - which is translated, so a French UI
            // would have matched nothing. Purely an identification hook: no
            // style and no behaviour rides on it here.
            data-slot="control-clear"
            // Over the value, inside the border (`inset-y-px end-px`), on a
            // fade into the surface behind the field (`--surface`, which any
            // element painting a surface token declares, see `styles.css`).
            // In dark the input carries its own
            // `bg-input/30` tint, so the fade stacks that tint over the
            // surface to match it exactly.
            className="text-muted-foreground hover:text-foreground absolute inset-y-px end-px flex items-center rounded-e-[calc(var(--radius-lg)-1px)] bg-[linear-gradient(to_right,transparent,var(--surface)_1.25rem)] ps-6 pe-2.5 dark:bg-[linear-gradient(to_right,transparent,color-mix(in_oklab,var(--input)_30%,transparent)_1.25rem),linear-gradient(to_right,transparent,var(--surface)_1.25rem)]"
          >
            <X className="size-3.5" />
          </button>
        )}
        {showTrailing && (
          <span
            data-slot="control-trailing"
            className="pointer-events-none absolute end-3 top-1/2 flex -translate-y-1/2 items-center"
          >
            {merged.trailing}
          </span>
        )}
      </div>
    </FormField>,
  );
};

/**
 * The raw `$control` a field declares, object form or function form.
 *
 * It rides on zod's `.meta()` registry rather than being a plain schema
 * property, and the field may be wrapped (optional / nullable / default), so
 * the wrapper has to be peeled before the meta is readable.
 *
 * Exported because the LAYOUT needs it too: `AutoForm` sizes a grid cell from
 * the width `$control` asks for, and a function-form `$control` has no `.width`
 * to read off the function itself. Pair it with {@link resolveSchemaControl}.
 */
export const readSchemaControl = (
  input: BaseInputField | undefined,
): unknown => {
  const base = input?.schema ? z.schema.unwrap(input.schema) : undefined;
  return (base as { meta?: () => { $control?: unknown } } | undefined)?.meta?.()
    ?.$control;
};

/**
 * Re-render when a function-form `$control` may have changed its mind, which
 * is on any change to a field OTHER than this one. An object-form `$control`
 * is static and needs no subscription.
 *
 * Exported alongside {@link readSchemaControl}, and for the same reason: a
 * consumer that resolves `$control` itself has to re-resolve on the same
 * events, or it renders a stale answer.
 */
export const useDynamicControlRefresh = (input: BaseInputField | undefined) => {
  const alepha = useAlepha();
  const [, bump] = useState(0);
  const isDynamic = typeof readSchemaControl(input) === "function";
  useFormListener(() => {
    if (!isDynamic || !input?.form) return;
    const formId = input.form.id;
    return alepha.events.on("form:changed", (e) => {
      if (e.id === formId && e.path !== input.path) bump((n) => n + 1);
    });
  }, [alepha, input?.form, input?.path, isDynamic]);
};

const resolveIcon = (
  icon: ControlProps["icon"],
  fallback?: string | null,
): IconComponent | undefined => {
  if (icon === null) return undefined;
  if (typeof icon === "string") return iconFor(icon);
  if (icon) return icon;
  return iconFor(fallback);
};

const wrapWithSlots = (
  props: ControlProps & Partial<SchemaControl>,
  body: ReactNode,
): ReactNode => {
  const top = (props.top as ReactNode) ?? null;
  const bottom = (props.bottom as ReactNode) ?? null;
  if (!top && !bottom) return body;
  return (
    <div className="flex flex-col gap-1">
      {top}
      {body}
      {bottom}
    </div>
  );
};
