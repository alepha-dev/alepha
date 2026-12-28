import type { ZodArray, ZodString } from "alepha";
import {
  $inject,
  Alepha,
  coerceObject,
  type Infer,
  SchemaValidationError,
  type ZObject,
  type ZType,
  z,
} from "alepha";
import { $logger } from "alepha/logger";
import { ActionErrorPolicy } from "alepha/react";
import type { ChangeEvent, FocusEvent, InputHTMLAttributes } from "react";

import { FormValidationError } from "../errors/FormValidationError.ts";

/**
 * FormModel is a dynamic form handler that generates form inputs based on a provided Zod schema.
 * It manages form state, handles input changes, and processes form submissions with validation.
 *
 * It means to be injected and used within React components to provide a structured way to create and manage forms.
 *
 * @see {@link useForm}
 */
export class FormModel<T extends ZObject> {
  protected readonly log = $logger();
  protected readonly alepha = $inject(Alepha);
  protected readonly values: Record<string, any> = {};
  protected readonly initialValues: Record<string, any> = {};
  /**
   * Keys a caller has written since the current baseline was installed.
   *
   * `keepDirty` used to derive this by comparing each value against the
   * baseline it was about to replace, which cannot see an edit that RESTORES
   * that baseline: type "Smith", save, clear the field again while the save
   * is in flight, and the clear looks exactly like an untouched field, so the
   * response puts "Smith" back and the user's deletion is undone.
   *
   * Recording the write instead is the only way to tell those apart. Cleared
   * by every re-seed and reset, which is what installs a new baseline.
   */
  protected readonly touched = new Set<string>();
  protected baselineVersion = 0;
  protected submitInProgress = false;
  /**
   * What the last successful submit sent: the store as it was read, and the
   * decoded values the handler received. See {@link hasUnsavedValues}.
   * Forgotten by every re-seed and reset, which install a baseline of their
   * own.
   */
  protected saved?: { store: Record<string, any>; values: Record<string, any> };
  /**
   * The error shown under each field, by JSON pointer (`/address/city`,
   * `/items/0/name`). Read it through `errors`; `useFormState({ form, path })`
   * does, so every `Control` shows its own.
   */
  protected readonly fieldErrors: Record<string, string> = {};
  /**
   * The last submit was refused field by field (by the schema, or by the
   * server through `setErrors`). From then on a field with an error
   * revalidates on change whatever `validate` says, so the error leaves as
   * soon as it is fixed. Cleared by a successful submit and a reset.
   */
  protected submitRefused = false;
  /**
   * What the mounted widgets check beside the schema, by JSON pointer. See
   * {@link addCheck}.
   */
  protected readonly checks = new Map<string, Set<FieldCheck>>();

  public input: SchemaToInput<T>;

  public readonly id: string;
  public readonly options: FormCtrlOptions<T>;

  constructor(id: string, options: FormCtrlOptions<T>) {
    this.id = id;
    this.options = options;

    // Initialize with schema defaults first, then override with initialValues
    const schemaDefaults = this.extractSchemaDefaults(options.schema);
    if (Object.keys(schemaDefaults).length > 0) {
      Object.assign(this.values, schemaDefaults);
    }

    if (options.initialValues) {
      // Decode against a partial of the schema so callers can supply incomplete
      // initial values (the form's whole job is to collect them). Codecs still
      // run on whatever's provided; missing fields stay undefined and only the
      // full schema is enforced at submit time.
      // `validation: false`: a legacy value the schema no longer accepts
      // must reach the form (and fail at submit), not crash the render.
      const decoded = this.alepha.codec.decode(
        options.schema.partial(),
        options.initialValues,
        {
          validation: false,
        },
      ) as Record<string, any>;
      Object.assign(
        this.values,
        this.flattenObjectValues(options.schema, decoded),
      );
    }

    this.initialValues = { ...this.values };

    this.input = this.createProxyFromSchema(options, options.schema, {
      store: this.values,
      parent: "",
    });
  }

  /**
   * Flatten nested OBJECT values into the store's dotted-key convention.
   *
   * The store is flat on purpose (`createInputFromSchema` keys nested inputs
   * as `payg.dailyCapCents` and `restructureValues()` rebuilds the nesting at
   * submit time), and `extractSchemaDefaults` already emits dotted keys. Caller
   * `initialValues`, however, arrive NESTED (that is the shape of an API
   * payload), so without this pass `values.payg` sits there as one opaque
   * object while every nested input reads `values["payg.dailyCapCents"]` and
   * finds nothing: the controls render empty, and editing one writes a fresh
   * dotted key while the stale nested object survives into the submit payload.
   *
   * The parent key is KEPT alongside its flattened children: `ControlObject`
   * uses it to tell an initialized object from an absent optional one.
   * Recursion is schema-driven, so arrays (handled whole by `ControlArray`)
   * and leaf values are left untouched.
   */
  protected flattenObjectValues(
    schema: ZObject,
    values: Record<string, any>,
    prefix = "",
  ): Record<string, any> {
    const flat: Record<string, any> = {};
    const shape = z.schema.shape(schema);

    for (const [key, value] of Object.entries(values)) {
      const fullKey = prefix ? `${prefix}.${key}` : key;
      flat[fullKey] = value;

      const fieldSchema = shape?.[key];
      if (!fieldSchema || value == null || typeof value !== "object") {
        continue;
      }
      const inner = z.schema.unwrap(fieldSchema);
      if (!z.schema.isObject(inner) || Array.isArray(value)) {
        continue;
      }
      Object.assign(
        flat,
        this.flattenObjectValues(
          inner as ZObject,
          value as Record<string, any>,
          fullKey,
        ),
      );
    }

    return flat;
  }

  /**
   * Extract default values from a zod object schema.
   * Recursively handles nested objects, unwrapping optional/nullable/default.
   *
   * Recursion stops at an OPTIONAL or NULLABLE object. Its inner defaults are
   * real, but they only apply once the object exists, and seeding them made it
   * exist: an `address` the user never opened was submitted as
   * `{ country: "FR" }` while `ControlObject` drew it as not initialised, so
   * the payload disagreed with the screen. `set()` applies them at the moment
   * the object is initialised instead.
   */
  protected extractSchemaDefaults(
    schema: ZObject,
    prefix: string = "",
  ): Record<string, any> {
    const defaults: Record<string, any> = {};
    const shape = z.schema.shape(schema);

    if (Object.keys(shape).length === 0) {
      return defaults;
    }

    for (const [key, propSchema] of Object.entries(shape)) {
      const fullKey = prefix ? `${prefix}.${key}` : key;

      // Unwrap optional / nullable / default wrappers to surface a default
      // value and any nested object schema.
      let inner: any = propSchema;
      let defaultValue: unknown;
      let absentByDefault = false;
      while (inner) {
        if (z.schema.isDefault(inner)) {
          const dv = inner._zod.def.defaultValue;
          defaultValue = typeof dv === "function" ? dv() : dv;
          break;
        }
        if (z.schema.isOptional(inner) || z.schema.isNullable(inner)) {
          // Checked after `isDefault`, so `z.object({…}).optional().default({})`
          // still seeds: it declares a value for the absent case, which is the
          // opposite of leaving it absent.
          absentByDefault = true;
          inner = inner.unwrap();
          continue;
        }
        break;
      }

      if (defaultValue !== undefined) {
        defaults[fullKey] = defaultValue;
        // An object default is flattened like an object in `initialValues`,
        // or its nested inputs read their dotted keys and find nothing.
        const objectSchema = z.schema.unwrap(propSchema);
        if (
          defaultValue !== null &&
          typeof defaultValue === "object" &&
          !Array.isArray(defaultValue) &&
          z.schema.isObject(objectSchema)
        ) {
          Object.assign(
            defaults,
            this.flattenObjectValues(
              objectSchema as ZObject,
              defaultValue as Record<string, any>,
              fullKey,
            ),
          );
        }
      } else if (absentByDefault && z.schema.isObject(inner)) {
        // Nothing: the object starts absent, and its inner defaults come with
        // it when it is initialised.
      } else if (z.schema.isObject(inner)) {
        // Recursively extract defaults from nested objects
        Object.assign(
          defaults,
          this.extractSchemaDefaults(inner as ZObject, fullKey),
        );
      }
    }

    return defaults;
  }

  /**
   * The error shown under each field, by JSON pointer: `{ "/email": "Email
   * already in use" }`. Set when a submit fails with a `SchemaValidationError`
   * (every issue whose path names a field of the schema), or by `setErrors`.
   * A field's entry clears when that field changes; all of them clear on
   * reset and when a new submit begins. `form:errors:changed` fires on every
   * change.
   *
   * An issue for the root path, or for a path naming no field, is not here:
   * it stays the form-level `error` of `useFormState(form)`.
   */
  public get errors(): Readonly<Record<string, string>> {
    return this.fieldErrors;
  }

  /**
   * Replace every field error with `issues`. Each issue whose path names a
   * field of the schema lands on it (the first one per field wins); the
   * others are left out.
   *
   * Returns `true` when every issue landed on a field, which is what tells a
   * caller the failure is fully shown in place.
   *
   * ```ts
   * form.setErrors([{ path: "/email", message: "Email already in use" }]);
   * ```
   */
  public readonly setErrors = (
    issues: ReadonlyArray<{ path: string; message: string }>,
  ): boolean => {
    const next: Record<string, string> = {};
    let landed = true;
    for (const issue of issues) {
      if (!this.hasField(issue.path)) {
        landed = false;
        continue;
      }
      next[issue.path] ??= issue.message;
    }
    this.replaceErrors(next);
    if (Object.keys(next).length > 0) {
      this.submitRefused = true;
    }
    return landed && issues.length > 0;
  };

  /**
   * Remove the error of `path` and of every field under it (`/address`
   * clears `/address/city` too), or every error when no path is given.
   */
  public readonly clearErrors = (path?: string) => {
    const next: Record<string, string> = {};
    if (path) {
      for (const [key, message] of Object.entries(this.fieldErrors)) {
        if (key !== path && !key.startsWith(`${path}/`)) {
          next[key] = message;
        }
      }
    }
    this.replaceErrors(next);
  };

  /**
   * Check a field beside its schema, for as long as the returned function is
   * not called. A widget that knows more than the schema can say (a phone
   * field, whether a number exists in its country) refuses a value with it,
   * and the refusal is one more field error: it blocks the submit and shows
   * under the field when a schema issue would (see `validate`).
   *
   * ```ts
   * const remove = form.addCheck("/iban", (value) =>
   *   isIban(String(value)) ? undefined : "This is not an IBAN",
   * );
   * ```
   *
   * An empty field is not checked (`required` is the schema's to say), nor is
   * a value nobody changed since it was loaded: a record saved before the
   * check existed can still be saved for another of its fields. On a field
   * the schema refuses too, the check's message is the one shown.
   */
  public readonly addCheck = (
    path: string,
    check: FieldCheck,
  ): (() => void) => {
    const checks = this.checks.get(path) ?? new Set<FieldCheck>();
    checks.add(check);
    this.checks.set(path, checks);
    return () => {
      checks.delete(check);
      if (checks.size === 0 && this.checks.get(path) === checks) {
        this.checks.delete(path);
      }
    };
  };

  /**
   * What the checks of {@link addCheck} refuse in the current values.
   */
  protected checkIssues(): Array<{ path: string; message: string }> {
    if (this.checks.size === 0) {
      return [];
    }
    const values = this.restructureValues(this.values);
    const loaded = this.restructureValues(
      this.saved?.store ?? this.initialValues,
    );
    const issues: Array<{ path: string; message: string }> = [];
    for (const [path, checks] of this.checks) {
      const value = this.valueAt(values, path);
      if (
        this.isEmptyValue(value) ||
        this.sameData(value, this.valueAt(loaded, path))
      ) {
        continue;
      }
      for (const check of checks) {
        const message = check(value);
        if (message) {
          issues.push({ path, message });
          break;
        }
      }
    }
    return issues;
  }

  /**
   * The schema's issues and the checks' as one list. A check's message
   * replaces the schema's on the same field.
   */
  protected withCheckIssues(
    issues: Array<{ path: string; message: string }>,
  ): Array<{ path: string; message: string }> {
    const refused = this.checkIssues();
    const paths = new Set(refused.map((issue) => issue.path));
    return [...issues.filter((issue) => !paths.has(issue.path)), ...refused];
  }

  /**
   * Whether a JSON pointer names a field of the form's schema: an object
   * key, or an array index followed by the element's own path. `""` (the
   * whole form) names no field.
   */
  public hasField(path: string): boolean {
    return this.fieldSchema(path) !== undefined;
  }

  /**
   * The schema of the field a JSON pointer names, or `undefined` when it
   * names none (see {@link hasField}).
   */
  protected fieldSchema(path: string): ZType | undefined {
    const segments = path.split("/").slice(1);
    if (!path.startsWith("/") || segments.length === 0) {
      return undefined;
    }
    let schema: ZType | undefined = this.options.schema;
    for (const segment of segments) {
      const inner = z.schema.unwrap(schema);
      if (z.schema.isObject(inner)) {
        schema = z.schema.shape(inner)[segment];
      } else if (z.schema.isArray(inner) && /^\d+$/.test(segment)) {
        schema = z.schema.element(inner);
      } else {
        return undefined;
      }
      if (!schema) {
        return undefined;
      }
    }
    return schema;
  }

  /**
   * The message a field shows when it is left empty and its schema refuses
   * that. Components that translate (`@alepha/ui`'s `Control`) recognise it
   * and show their own translation instead.
   */
  public static readonly REQUIRED_MESSAGE = "This field is required";

  /**
   * Phrase the schema's issues for the person filling the form. An issue on
   * a field left empty means "fill this in", whatever the schema said
   * (`'identifier' is required`, which names the schema key, or "Too small:
   * expected string to have >=1 characters"): it becomes the field's
   * `requiredMessage` from `.meta()`, or {@link FormModel.REQUIRED_MESSAGE}.
   *
   * Only schema issues go through here. A message set by `setErrors` or
   * thrown by the handler is the caller's own wording and is shown as is.
   */
  protected describeIssues(
    issues: ReadonlyArray<{ path: string; message: string }>,
  ): Array<{ path: string; message: string }> {
    const values = this.restructureValues(this.values);
    return issues.map((issue) => {
      const schema = this.fieldSchema(issue.path);
      if (!schema || !this.isEmptyValue(this.valueAt(values, issue.path))) {
        return issue;
      }
      const custom = z.schema.meta(schema)?.requiredMessage;
      return {
        path: issue.path,
        message:
          typeof custom === "string" && custom
            ? custom
            : FormModel.REQUIRED_MESSAGE,
      };
    });
  }

  /**
   * The value a JSON pointer names inside `values`, or `undefined`.
   */
  protected valueAt(values: Record<string, any>, path: string): unknown {
    let current: unknown = values;
    for (const segment of path.split("/").slice(1)) {
      if (current == null || typeof current !== "object") {
        return undefined;
      }
      current = (current as Record<string, unknown>)[segment];
    }
    return current;
  }

  /**
   * Nothing typed: `undefined`, `null` or a blank string. An empty array is
   * not: its schema's own message ("at least one item") says more.
   */
  protected isEmptyValue(value: unknown): boolean {
    return (
      value === undefined ||
      value === null ||
      (typeof value === "string" && value.trim() === "")
    );
  }

  /**
   * Clear, or recheck, the errors of what actually changed between `before`
   * and `after` at `path`. An array is written whole (`ControlArray` sets
   * every row at once), so editing row 0 must not touch the error still
   * standing on row 2: containers are compared key by key, and only a
   * changed leaf (with everything under it) is cleared or rechecked. A
   * changed container loses or rechecks its own error only (`/items` "at
   * least one item").
   *
   * Rechecked rather than cleared with `validate: "change"`, or once a submit
   * was refused and that path shows an error.
   */
  protected recheckChanged(path: string, before: unknown, after: unknown) {
    if (this.sameValue(before, after)) {
      return;
    }
    const isContainer = (value: unknown): value is Record<string, unknown> =>
      value != null && typeof value === "object" && !(value instanceof File);
    const leaf = !isContainer(before) || !isContainer(after);
    const hasError = Object.keys(this.fieldErrors).some((key) =>
      leaf ? key === path || key.startsWith(`${path}/`) : key === path,
    );
    const recheck =
      this.options.validate === "change" || (this.submitRefused && hasError);
    if (recheck) {
      this.validateField(path, { exact: !leaf });
    } else if (hasError) {
      if (leaf) {
        this.clearErrors(path);
      } else {
        const next = { ...this.fieldErrors };
        delete next[path];
        this.replaceErrors(next);
      }
    }
    if (leaf) {
      return;
    }
    for (const key of new Set([
      ...Object.keys(before),
      ...Object.keys(after),
    ])) {
      this.recheckChanged(`${path}/${key}`, before[key], after[key]);
    }
  }

  /**
   * The field at `path` was left. With `validate: "blur"` (or `"change"`),
   * its value is checked now; otherwise nothing happens until submit.
   *
   * Every `Control` calls it when focus leaves the field, and the generated
   * `props.onBlur` does for a hand-written `<input {...props} />`.
   */
  public readonly blur = (path: string) => {
    const mode = this.options.validate ?? "submit";
    if (mode === "blur" || mode === "change") {
      this.validateField(path);
    }
  };

  /**
   * Check the whole form against its schema, and show or clear the errors of
   * `path` and of the fields under it only. Every other field keeps what it
   * shows.
   *
   * The whole object is decoded, not the field's own sub-schema: an
   * object-level `.refine` (a "confirm password" match) only runs on the
   * object, and its issue names the field it is about.
   */
  public readonly validateField = (
    path: string,
    options: {
      /**
       * Only `path` itself, not the fields under it.
       */
      exact?: boolean;
    } = {},
  ) => {
    const under = (key: string) =>
      key === path || (!options.exact && key.startsWith(`${path}/`));
    const next: Record<string, string> = {};
    for (const [key, message] of Object.entries(this.fieldErrors)) {
      if (!under(key)) {
        next[key] = message;
      }
    }
    for (const issue of this.currentIssues()) {
      if (under(issue.path) && this.hasField(issue.path)) {
        next[issue.path] ??= issue.message;
      }
    }
    this.replaceErrors(next);
  };

  /**
   * What the schema and the checks say about the current values: every issue,
   * or none when they are accepted. The same coercion and decode a submit
   * runs.
   */
  protected currentIssues(): Array<{ path: string; message: string }> {
    const schema = this.options.schema;
    if (!z.schema.isSchema(schema)) {
      return this.checkIssues();
    }
    try {
      this.alepha.codec.decode(
        schema,
        coerceObject(
          schema,
          this.withRequiredObjects(schema, this.restructureValues(this.values)),
        ),
      );
      return this.checkIssues();
    } catch (error) {
      if (error instanceof SchemaValidationError) {
        return this.withCheckIssues(
          this.describeIssues(
            error.data.issues ?? [
              { path: error.data.path, message: error.data.message },
            ],
          ),
        );
      }
      return [];
    }
  }

  protected replaceErrors(next: Record<string, string>) {
    if (this.sameValue(next, this.fieldErrors)) {
      return;
    }
    for (const key of Object.keys(this.fieldErrors)) {
      delete this.fieldErrors[key];
    }
    Object.assign(this.fieldErrors, next);
    void this.alepha.events.emit(
      "form:errors:changed",
      { id: this.id, errors: { ...this.fieldErrors } },
      { catch: true },
    );
  }

  public get currentValues(): Record<string, any> {
    return this.restructureValues(this.values);
  }

  public get props() {
    return {
      id: this.id,
      noValidate: true,
      /**
       * Not decoration, and not about where the form posts: `onSubmit` still
       * handles every submission this component ever sees.
       *
       * It is about the submissions it does NOT see. A `<form>` with no
       * `method` defaults to GET, and with no `action` it targets the current
       * URL, so any submit that happens before this handler is attached
       * serialises every named input into the query string. That is reachable
       * four ways: hydration still in flight on a slow connection, the bundle
       * failing to load, a JS error breaking hydration, and Enter pressed in a
       * text field, which fires implicit submission with no click involved.
       *
       * On a sign-in form the field is called `password`, so the credential
       * lands in the address bar, in browser history, in the server's access
       * log, and in the `Referer` header of the next request out. Declaring
       * POST makes that same pre-hydration submit a request the server simply
       * refuses, which is the correct outcome and leaks nothing.
       */
      method: "post" as const,
      onSubmit: (ev?: FormEventLike) => {
        ev?.preventDefault?.();
        void this.submit();
      },
      onReset: (event: FormEventLike) => this.reset(event),
    };
  }

  /**
   * Replace the form's baseline, and by default everything on screen with it.
   *
   * `keepDirty` keeps the fields the user has actually edited. A page that
   * refetches after a save calls this with the server's answer, and without it
   * anything typed between submit and response was overwritten by data that
   * predates it - the user watched their own words disappear.
   *
   * "Edited" is tracked, not derived: a key is edited when it was written
   * since the last baseline (`touched`), which is what tells a field cleared
   * back to its baseline from one never touched. This very call installs the
   * new baseline, so a kept field the server echoed back unchanged becomes
   * clean again on its own.
   */
  public readonly setInitialValues = (
    values: Record<string, any>,
    options: { keepDirty?: boolean } = {},
  ) => {
    // Same partial-decode rationale as the constructor: initial values may be
    // incomplete; full schema is enforced only at submit time.
    const decoded = this.flattenObjectValues(
      this.options.schema,
      this.alepha.codec.decode(this.options.schema.partial(), values, {
        validation: false,
      }) as Record<string, any>,
    );

    // Snapshot the OLD keys before we wipe: without this, fields that
    // had a value but are absent from the new initialValues never emit
    // form:changed and useFieldValue subscribers keep showing the stale
    // value. Mirrors the union-of-keys pattern in reset() below.
    const oldKeys = new Set(Object.keys(this.values));

    const dirty: Record<string, any> = {};
    if (options.keepDirty) {
      for (const key of this.touched) {
        if (oldKeys.has(key)) {
          dirty[key] = this.values[key];
        }
      }
    }

    for (const key in this.initialValues) {
      delete (this.initialValues as Record<string, any>)[key];
    }
    Object.assign(this.initialValues, decoded);

    for (const key in this.values) {
      delete this.values[key];
    }
    Object.assign(this.values, { ...this.initialValues, ...dirty });

    this.saved = undefined;
    this.baselineVersion++;

    // This call IS the new baseline, so nothing is outstanding any more -
    // except a kept value that the server did not echo back, which is still
    // waiting to be sent and stays touched.
    this.touched.clear();
    for (const key of Object.keys(dirty)) {
      if (!this.sameValue(this.values[key], this.initialValues[key])) {
        this.touched.add(key);
      }
    }

    // Clean keys first, then the ones still differing from the new baseline.
    // `form:changed`'s `initial` flag is what tells a subscriber whether to
    // mark the form dirty, and that subscriber holds ONE boolean for the
    // whole form: emitting in this order means the last word belongs to a
    // dirty field whenever there is one. Without it, a kept edit could keep
    // its value on screen while the form called itself pristine - and a Save
    // button gated on `dirty` would never enable to send it.
    const keys = new Set<string>([...oldKeys, ...Object.keys(this.values)]);
    const ordered = [...keys].sort(
      (a, b) => Number(this.touched.has(a)) - Number(this.touched.has(b)),
    );
    for (const key of ordered) {
      const path = `/${key.replaceAll(".", "/")}`;
      void this.alepha.events.emit(
        "form:changed",
        {
          id: this.id,
          path,
          value: this.values[key],
          initial: !this.touched.has(key),
        },
        { catch: true },
      );
    }
  };

  /**
   * Structural equality for two form values.
   *
   * Values are plain data (strings, numbers, arrays, plain objects), so
   * `JSON.stringify` is exact enough and cheap; anything exotic falls back to
   * reference equality rather than throwing.
   */
  public sameValue(a: unknown, b: unknown): boolean {
    if (a === b) return true;
    if (a == null || b == null) return false;
    try {
      return JSON.stringify(a) === JSON.stringify(b);
    } catch {
      return false;
    }
  }

  /**
   * Whether the form holds values that are neither its baseline nor what its
   * last successful submit sent.
   *
   * It is what a submit's success asks before calling the form clean. An
   * edit made while the submit was in flight was not sent, so the form stays
   * dirty. A write the handler made itself is not one: putting the baseline
   * back after a declined confirm, or writing back the value it sent as the
   * schema normalized it, leaves nothing to save. The comparison is on
   * values, so who wrote them does not matter.
   */
  public hasUnsavedValues(): boolean {
    if (this.sameData(this.values, this.initialValues)) {
      return false;
    }
    const saved = this.saved;
    return !(
      saved &&
      (this.sameData(this.values, saved.store) ||
        this.sameData(this.restructureValues(this.values), saved.values))
    );
  }

  /**
   * The fields that hold an unsaved edit, as dotted paths (`billing.city`):
   * the ones {@link hasUnsavedValues} is about. A list counts once, and so
   * does an object that was added or removed whole.
   */
  public changedFields(): string[] {
    if (!this.hasUnsavedValues()) {
      return [];
    }
    const baseline = this.saved?.store ?? this.initialValues;
    const keys = new Set([
      ...Object.keys(baseline),
      ...Object.keys(this.values),
    ]);
    const changed = [...keys].filter(
      (key) => !this.sameData(this.values[key], baseline[key]),
    );
    return changed.filter(
      (key) => !changed.some((parent) => key.startsWith(`${parent}.`)),
    );
  }

  /**
   * Structural equality that ignores property order and treats an
   * `undefined` property as absent: two stores written in a different order
   * hold the same data.
   */
  protected sameData(a: unknown, b: unknown): boolean {
    const isRecord = (value: unknown): value is Record<string, unknown> =>
      value != null &&
      typeof value === "object" &&
      Object.getPrototypeOf(value) === Object.prototype;
    if (Array.isArray(a) && Array.isArray(b)) {
      return (
        a.length === b.length &&
        a.every((item, index) => this.sameData(item, b[index]))
      );
    }
    if (isRecord(a) && isRecord(b)) {
      for (const key of new Set([...Object.keys(a), ...Object.keys(b)])) {
        if (!this.sameData(a[key], b[key])) {
          return false;
        }
      }
      return true;
    }
    return this.sameValue(a, b);
  }

  public readonly reset = (event?: FormEventLike) => {
    event?.preventDefault?.();
    // Snapshot all keys that need notification: both keys present
    // before reset (so subscribers learn the cleared value) and keys
    // restored from initialValues. Without the union, fields that were
    // typed but absent from initialValues stay visually stale.
    const keys = new Set<string>([
      ...Object.keys(this.values),
      ...Object.keys(this.initialValues),
    ]);
    for (const key in this.values) {
      delete this.values[key];
    }
    Object.assign(this.values, { ...this.initialValues });
    // Back to the baseline, so nothing is outstanding.
    this.touched.clear();
    this.baselineVersion++;
    this.saved = undefined;
    this.submitRefused = false;
    this.clearErrors();
    for (const key of keys) {
      const path = `/${key.replaceAll(".", "/")}`;
      void this.alepha.events.emit(
        "form:changed",
        { id: this.id, path, value: this.values[key] },
        { catch: true },
      );
    }
    void this.alepha.events.emit(
      "form:reset",
      { id: this.id },
      { catch: true },
    );
    this.options.onReset?.();
  };

  public readonly submit = async () => {
    await this.executeSubmit();
  };

  protected async executeSubmit(rollback?: {
    values: Record<string, any>;
    touched: Set<string>;
    baselineVersion: number;
  }) {
    if (this.submitInProgress) {
      this.log.warn(
        "Form submission already in progress, ignoring duplicate submit.",
      );
      return;
    }

    // Claimed SYNCHRONOUSLY, before the first await. The flag used to be set
    // only after the two awaited emits below, so a second submit arriving
    // during them sailed past the guard and ran the handler twice: a
    // double-clicked button charging a card twice.
    this.submitInProgress = true;
    // A new attempt starts clean: the errors of the last one describe values
    // that may have changed since.
    this.clearErrors();

    // Lifecycle events are best-effort NOTIFICATIONS (loading spinners, toasts,
    // analytics). A misbehaving listener must never break form state or reject
    // submit(): hence `{ catch: true }` on every emit below. Without it, a
    // throwing `react:action:error`/`form:submit:error` listener would skip the
    // `form:submit:end` "loading off" signal and leave submit buttons stuck in
    // their loading state forever.
    await this.alepha.events.emit(
      "react:action:begin",
      { type: "form", id: this.id },
      { catch: true },
    );
    await this.alepha.events.emit(
      "form:submit:begin",
      { id: this.id },
      { catch: true },
    );

    const options = this.options;

    try {
      const store = { ...this.values };
      let values: Record<string, any> = this.restructureValues(this.values);

      if (z.schema.isSchema(options.schema)) {
        values = this.decodeValues(options.schema, values);
      }

      const refused = this.checkIssues();
      if (refused[0]) {
        throw new FormValidationError({ ...refused[0], issues: refused });
      }

      // A `false` from `beforeSubmit` cancels before anything is sent: no
      // handler, no success, so the form stays dirty with what was typed (or
      // rolls back when `submitOnChange` triggered the submit).
      if (
        options.beforeSubmit &&
        !(await options.beforeSubmit(values as any))
      ) {
        if (rollback) {
          this.restoreSnapshot(rollback);
        }
        return;
      }

      await options.handler(values as any);
      this.submitRefused = false;
      this.saved = { store, values };

      await this.alepha.events.emit(
        "react:action:success",
        { type: "form", id: this.id },
        { catch: true },
      );
      await this.alepha.events.emit(
        "form:submit:success",
        { id: this.id, values },
        { catch: true },
      );
    } catch (error) {
      this.log.error("Form submission error:", error);

      if (rollback) {
        this.restoreSnapshot(rollback);
      }

      // Whether every issue landed under a field. A refusal the form
      // cannot show (a path into a record's value, a union variant, a key
      // the schema does not have) is not reported as handled below, so the
      // toaster says it.
      let shown = true;
      if (error instanceof SchemaValidationError) {
        shown = this.setErrors(
          error.data.issues ?? [
            { path: error.data.path, message: error.data.message },
          ],
        );
      }

      // A throwing onError callback must not abort the lifecycle either.
      try {
        options.onError?.(error as Error);
      } catch (handlerError) {
        this.log.error("Form onError handler threw:", handlerError);
      }

      // On a mixed refusal, the error's own message is the first issue,
      // which may be one already shown under its field. What is reported
      // (and toasted) is then the first issue with nowhere to go.
      let reported = error as Error;
      if (!shown && error instanceof FormValidationError) {
        const stray = error.data.issues?.find(
          (issue) => !this.hasField(issue.path),
        );
        if (stray && this.hasField(error.data.path)) {
          reported = new FormValidationError({
            message: stray.message,
            path: stray.path,
            issues: error.data.issues,
          });
        }
      }

      await this.alepha.events.emit(
        "react:action:error",
        {
          type: "form",
          id: this.id,
          error: reported,
          handled:
            this.options.onError !== undefined ||
            (shown && ActionErrorPolicy.isHandled(error)),
        },
        { catch: true },
      );
      await this.alepha.events.emit(
        "form:submit:error",
        { error: reported, id: this.id },
        { catch: true },
      );
    } finally {
      this.submitInProgress = false;

      // The "loading off" signals live in `finally` so they ALWAYS fire,
      // even if something above threw: guaranteeing the begin/end pairing
      // that drives submit-button loading state.
      await this.alepha.events.emit(
        "react:action:end",
        { type: "form", id: this.id },
        { catch: true },
      );
      await this.alepha.events.emit(
        "form:submit:end",
        { id: this.id },
        { catch: true },
      );
    }
  }

  /**
   * Restore `this.values` and `this.touched` to a snapshot captured right
   * before a `submitOnChange` edit, emitting `form:changed` without calling
   * `onChange` or re-triggering `submitOnChange`.
   *
   * If a newer baseline was installed mid-flight (`setInitialValues` or
   * `reset`), restore from `this.initialValues` so a failed save never reverts
   * past fresher server state.
   */
  protected restoreSnapshot(snapshot: {
    values: Record<string, any>;
    touched: Set<string>;
    baselineVersion: number;
  }) {
    const targetValues =
      this.baselineVersion === snapshot.baselineVersion
        ? snapshot.values
        : this.initialValues;
    const targetTouched =
      this.baselineVersion === snapshot.baselineVersion
        ? snapshot.touched
        : new Set<string>();
    const keys = new Set<string>([
      ...Object.keys(this.values),
      ...Object.keys(targetValues),
    ]);
    for (const key in this.values) {
      delete this.values[key];
    }
    Object.assign(this.values, targetValues);
    this.touched.clear();
    for (const key of targetTouched) {
      this.touched.add(key);
    }
    for (const key of keys) {
      const path = `/${key.replaceAll(".", "/")}`;
      void this.alepha.events.emit(
        "form:changed",
        {
          id: this.id,
          path,
          value: this.values[key],
          initial: !this.touched.has(key),
        },
        { catch: true },
      );
    }
  }

  /**
   * The submitted values, decoded against the form's own schema.
   *
   * HTML form controls produce strings; they are coerced to the schema's
   * scalar types (number/boolean) at this string boundary before strict
   * decoding, otherwise a `z.number()` field would reject its "42" input.
   *
   * ## A refusal here is rethrown as a `FormValidationError`
   *
   * A decode failure at this point is the person's input failing the form's
   * rules: a required field left empty, a number out of range. That is the
   * same thing a handler says by throwing `FormValidationError`, so it now
   * arrives as that type too, with the same path and message.
   *
   * ⚠️ It matters outside the form. `react:action:error` carries this error,
   * and the browser sigil files what it receives as a crash unless it can
   * tell a refusal from a fault: a `SchemaValidationError` raised INSIDE the
   * handler (a response that broke its own schema) is a fault and still
   * reports, while this one is somebody leaving a title empty (error #585,
   * #Q2343). The subclass keeps every `instanceof SchemaValidationError` and
   * `data.path` check that routes the error to its field working unchanged.
   */
  protected decodeValues(
    schema: ZObject,
    values: Record<string, any>,
  ): Record<string, any> {
    try {
      return this.alepha.codec.decode(
        schema,
        coerceObject(schema, this.withRequiredObjects(schema, values)),
      ) as Record<string, any>;
    } catch (error) {
      // Already a form refusal: let it through as is. Checked first, since a
      // FormValidationError is a SchemaValidationError too.
      if (error instanceof FormValidationError) {
        throw error;
      }
      if (error instanceof SchemaValidationError) {
        const issues = this.withCheckIssues(
          this.describeIssues(
            error.data.issues ?? [
              { path: error.data.path, message: error.data.message },
            ],
          ),
        );
        const first = issues[0];
        throw new FormValidationError({
          message: first?.message ?? error.data.message,
          path: first?.path ?? error.data.path,
          issues,
        });
      }
      throw error;
    }
  }

  /**
   * The values with an empty object wherever the schema requires one and
   * nothing was typed in it. The object is not something the person can add,
   * so what is missing is its fields: the refusal then names each of them,
   * and an object whose fields are all optional is accepted (#Q6240). An
   * absent optional object stays absent.
   */
  protected withRequiredObjects(
    schema: ZType,
    values: Record<string, any>,
  ): Record<string, any> {
    const base = z.schema.unwrap(schema);
    if (!z.schema.isObject(base)) {
      return values;
    }
    const required = z.schema.requiredInputKeys(base) as string[];
    const next = { ...values };
    for (const [key, field] of Object.entries(z.schema.shape(base))) {
      if (!z.schema.isObject(z.schema.unwrap(field))) {
        continue;
      }
      if (next[key] === undefined && required.includes(key)) {
        next[key] = {};
      }
      const value = next[key];
      if (value && typeof value === "object" && !Array.isArray(value)) {
        next[key] = this.withRequiredObjects(field as ZType, value);
      }
    }
    return next;
  }

  /**
   * Restructures flat keys like "address.city" into nested objects like { address: { city: ... } }
   * Values are already typed from onChange, so no conversion is needed.
   */
  protected restructureValues(store: Record<string, any>): Record<string, any> {
    const values: Record<string, any> = {};

    for (const [key, value] of Object.entries(store)) {
      if (key.includes(".")) {
        // nested object: restructure flat key to nested structure
        this.restructureNestedValue(values, key, value);
      } else if (
        value != null &&
        typeof value === "object" &&
        !Array.isArray(value) &&
        Object.getPrototypeOf(value) === Object.prototype
      ) {
        // A parent object key coexists with its flattened children (see
        // flattenObjectValues): copy it so the nested writes below land on
        // OUR object and never mutate the caller's initialValues.
        values[key] = { ...value };
      } else {
        // value is already typed, just copy it
        values[key] = value;
      }
    }

    return values;
  }

  /**
   * Helper to restructure a flat key like "address.city" into nested object structure.
   * The value is already typed, so we just assign it to the nested path.
   */
  protected restructureNestedValue(
    values: Record<string, any>,
    key: string,
    value: any,
  ) {
    const pathSegments = key.split(".");
    const finalPropertyKey = pathSegments.pop();
    if (!finalPropertyKey) {
      return;
    }

    let currentObjectLevel = values;

    // traverse/create the nested structure
    for (const segment of pathSegments) {
      currentObjectLevel[segment] ??= {};
      currentObjectLevel = currentObjectLevel[segment];
    }

    // value is already typed from onChange, just assign it
    currentObjectLevel[finalPropertyKey] = value;
  }

  protected createProxyFromSchema<T extends ZObject>(
    options: FormCtrlOptions<T>,
    schema: ZType,
    context: {
      parent: string;
      store: Record<string, any>;
    },
  ): SchemaToInput<T> {
    return new Proxy<SchemaToInput<T>>({} as SchemaToInput<T>, {
      get: (_, prop: string) => {
        if (!options.schema || !z.schema.isObject(schema)) {
          return {};
        }

        if (prop in z.schema.shape(schema)) {
          return this.createInputFromSchema<T>(
            prop as keyof Infer<T> & string,
            options,
            schema,
            z.schema.requiredInputKeys(schema).includes(prop as string),
            context,
          );
        }
      },
    });
  }

  protected createInputFromSchema<T extends ZObject>(
    name: keyof Infer<T> & string,
    options: FormCtrlOptions<T>,
    schema: ZObject,
    required: boolean,
    context: {
      parent: string;
      store: Record<string, any>;
    },
  ): BaseInputField {
    const parent = context.parent || "";
    const rawField = z.schema.shape(schema)[name];
    if (!rawField) {
      return {
        path: "",
        required,
        initialValue: undefined,
        props: {} as InputHTMLAttributes<unknown>,
        schema: schema,
        set: () => {},
        blur: () => {},
        form: this,
      };
    }
    // Peel optional/nullable/default wrappers so the structural guards below
    // (`isObject`/`isArray`/`isString`/…, `.maxLength`, format) see the real
    // schema. Optionality is tracked separately via `required`.
    //
    // ⚠️ The peeled wrappers may carry `.meta()`, which is what labels every
    // control: `.meta()` binds to one instance, so `.default(x).meta({ title })`
    // leaves the title on the `ZodDefault` this line throws away, and the field
    // silently falls back to its prettified property name. `z.schema.meta`
    // merges the chain, and re-tagging returns a NEW schema rather than
    // mutating zod's registry for a shared instance.
    const chainMeta = z.schema.meta(rawField);
    const nullable = this.isNullableSchema(rawField);
    const unwrapped = z.schema.unwrap(rawField) as typeof rawField;
    const field = (
      Object.keys(chainMeta).length ? unwrapped.meta(chainMeta) : unwrapped
    ) as typeof rawField;

    const key = parent ? `${parent}.${name}` : name;
    const path = `/${key.replaceAll(".", "/")}`;

    const set = (value: any) => {
      const typedValue = this.getValueFromInput(value, field, nullable);
      const previous = context.store[key];
      if (this.options.submitOnChange && this.submitInProgress) {
        return;
      }
      const changed = !this.sameValue(previous, typedValue);
      const rollback =
        this.options.submitOnChange && changed
          ? {
              values: { ...this.values },
              touched: new Set(this.touched),
              baselineVersion: this.baselineVersion,
            }
          : undefined;
      context.store[key] = typedValue;
      this.touched.add(key);
      const objectField = z.schema.unwrap(field);
      if (
        (typedValue === undefined || typedValue === null) &&
        z.schema.isObject(objectField)
      ) {
        // Clearing an object clears its flattened children too, or
        // `restructureValues` rebuilds the object from them at submit.
        for (const storeKey of Object.keys(context.store)) {
          if (storeKey.startsWith(`${key}.`)) delete context.store[storeKey];
        }
      } else if (
        typedValue != null &&
        typeof typedValue === "object" &&
        !Array.isArray(typedValue) &&
        z.schema.isObject(objectField)
      ) {
        // The object exists from here on, so its inner defaults apply: this
        // is the moment `extractSchemaDefaults` deliberately waited for. The
        // value is flattened over them, so anything it names wins, and the
        // nested controls read their own dotted keys rather than finding the
        // object sitting there opaque.
        Object.assign(
          context.store,
          this.extractSchemaDefaults(objectField as ZObject, key),
          this.flattenObjectValues(
            objectField as ZObject,
            typedValue as Record<string, any>,
            key,
          ),
        );
      }
      // The value the error was about is gone. With `validate: "change"`,
      // or once a submit was refused and the changed field shows an error,
      // the new value is checked at once instead, so a fixed field clears
      // and a still-wrong one keeps saying why. After the object handling
      // above, so the check sees the flattened children.
      this.recheckChanged(path, previous, typedValue);
      if (options.onChange) {
        options.onChange(key, typedValue, context.store);
      }
      void this.alepha.events.emit(
        "form:changed",
        { id: this.id, path: path, value: typedValue },
        { catch: true },
      );
      if (rollback) {
        void this.executeSubmit(rollback);
      }
    };

    const attr: InputHTMLAttributesLike = {
      name: key,
    };

    // Use the form's runtime id (always set: comes from `useId()` when
    // no explicit `options.id` was provided). This guarantees stable
    // per-field DOM ids without forcing callers to pass `id`.
    attr.id = `${this.id}-${key}`;
    // `data-*` is not in the typed attribute record, but it is the hook every
    // e2e suite reaches for: carried deliberately, not by accident.
    (attr as Record<string, unknown>)["data-testid"] = attr.id;

    if (z.schema.isString(field)) {
      // `isString` returns a plain boolean, not a type predicate: the inferred
      // predicate leaked zod's non-exported internals into consumers' .d.ts
      // (TS2883). So the narrowing is done here, guarded by the line above.
      const str = field as ZodString;
      if (str.maxLength != null) {
        attr.maxLength = Number(str.maxLength);
      }

      if (str.minLength != null) {
        attr.minLength = Number(str.minLength);
      }
    }

    if (required) {
      attr.required = true;
    }

    if ("description" in field && typeof field.description === "string") {
      attr["aria-label"] = field.description;
    }

    if (z.schema.isInteger(field) || z.schema.isNumber(field)) {
      attr.type = "number";
    } else if (name === "password") {
      attr.type = "password";
    } else if (name === "email") {
      attr.type = "email";
    } else if (name === "url") {
      attr.type = "url";
    } else if (z.schema.format(field) === "binary") {
      // `z.file()` is `any` with a binary format, not a string.
      attr.type = "file";
    } else if (z.schema.isString(field)) {
      if (z.schema.format(field) === "date") {
        attr.type = "date";
      } else if (z.schema.format(field) === "time") {
        attr.type = "time";
      } else if (z.schema.format(field) === "date-time") {
        attr.type = "datetime-local";
      } else {
        attr.type = "text";
      }
    } else if (z.schema.isBoolean(field)) {
      attr.type = "checkbox";
    }

    // Self-wiring. `<input {...form.input.username.props} />` (the pattern
    // useForm's own JSDoc documents) used to produce an input that fed
    // nothing back: `props` carried id/name/type/validation only, so whatever
    // the user typed stayed in the DOM and `submit()` shipped an empty object.
    //
    // Uncontrolled (`defaultValue` + `onChange`) rather than controlled: form
    // values live in the model, not in React state, so a keystroke must not
    // re-render the tree. `useFieldValue` stays the opt-in for reactive reads.
    // Container fields (object/array) are excluded: they render children, not
    // an input. Assigned before `onCreateField` so a caller can still override.
    if (!z.schema.isObject(field) && !z.schema.isArray(field)) {
      const initialValue = context.store[key];
      if (attr.type === "checkbox") {
        attr.defaultChecked = initialValue === true;
      } else if (attr.type !== "file" && initialValue != null) {
        attr.defaultValue = initialValue;
      }

      attr.onBlur = () => this.blur(path);

      attr.onChange = (event: ChangeEvent<HTMLInputElement>) => {
        const target = event.target;
        if (target.type === "checkbox") {
          set(target.checked);
        } else if (target.type === "file") {
          set(target.files?.[0]);
        } else {
          set(target.value);
        }
      };
    }

    if (options.onCreateField) {
      const customAttr = options.onCreateField(name, field);
      Object.assign(attr, customAttr);
    }

    // if type = object, add items: { [key: string]: InputField }
    if (z.schema.isObject(field)) {
      return {
        path,
        props: attr,
        schema: field,
        set,
        blur: () => this.blur(path),
        form: this,
        required,
        initialValue: context.store[key],
        items: this.createProxyFromSchema(options, field, {
          parent: key,
          store: context.store,
        }),
      } as ObjectInputField<any>;
    }

    // if type = array, add items: InputField[]
    if (z.schema.isArray(field)) {
      return {
        path,
        props: attr,
        schema: field,
        set,
        blur: () => this.blur(path),
        form: this,
        required,
        initialValue: context.store[key],
        items: [], // see ArrayInputField: the UI builds the per-row fields
      } as ArrayInputField<any>;
    }

    return {
      path,
      props: attr,
      schema: field,
      set,
      blur: () => this.blur(path),
      form: this,
      required,
      initialValue: context.store[key],
    };
  }

  /**
   * Whether `schema` accepts `null` anywhere in its wrapper chain
   * (`.nullable()`, `.nullable().optional()`, `.optional().nullable()`,
   * `.nullable().default(...)`, `z.null()`, or a union containing one).
   *
   * Used when clearing a field: a nullable field stores `null` so JSON PATCH
   * payloads carry `key: null` instead of dropping the key as `undefined`,
   * while a non-nullable optional field keeps clearing to `undefined`.
   */
  protected isNullableSchema(schema: ZType): boolean {
    let cur: any = schema;
    while (cur) {
      if (z.schema.isNullable(cur) || z.schema.isNull(cur)) {
        return true;
      }
      if (z.schema.isOptional(cur) || z.schema.isDefault(cur)) {
        cur =
          typeof cur.unwrap === "function"
            ? cur.unwrap()
            : cur?._zod?.def?.innerType;
        continue;
      }
      if (z.schema.isUnion(cur)) {
        return z.schema.options(cur).some((opt) => this.isNullableSchema(opt));
      }
      return false;
    }
    return false;
  }

  /**
   * Convert an input value to the correct type based on the schema.
   * Handles raw DOM values (strings, booleans from checkboxes, Files, etc.)
   */
  protected getValueFromInput(
    input: any,
    schema: ZType,
    nullable = false,
  ): any {
    const empty = nullable ? null : undefined;
    // Treat null/undefined as "unset" for every schema (`null` when the field
    // allows null, `undefined` otherwise). Without this the string branch below
    // stringifies them to "null"/"undefined" (and the date branches throw on
    // `new Date(undefined)`), which then round-trips into controlled inputs as
    // literal text: most visible after the Clear (X) affordance in Control sets
    // value=undefined and the input promptly displays "undefined".
    if (input === null || input === undefined) {
      return empty;
    }
    if (input instanceof File) {
      // for file inputs, return the File object directly
      if (z.schema.format(schema) === "binary") {
        return input;
      }
      // for now, ignore other formats
      return null;
    }

    if (z.schema.isBoolean(schema)) {
      // Handle string representations from Select components (Yes/No dropdown)
      if (input === "true") return true;
      if (input === "false") return false;
      if (input === "" || input === null || input === undefined) return empty;
      // Handle actual boolean values
      return !!input;
    }

    if (z.schema.isNumber(schema)) {
      // A cleared field is "no value", not 0 (`Number("")` is 0), and text
      // that is not a number is no value either; `null` would fail a
      // non-nullable optional number at submit with a message about the wrong
      // thing, whereas a nullable number clears to `null`.
      if (input === "") return empty;
      const num = Number(input);
      return Number.isNaN(num) ? empty : num;
    }

    if (z.schema.isString(schema)) {
      const format = z.schema.format(schema);
      if (format === "date" || format === "time" || format === "date-time") {
        // A cleared native date/time input emits "": treat it (and any
        // unparseable value) as unset instead of throwing on toISOString().
        if (input === "") return empty;
        const date =
          format === "time" ? new Date(`1970-01-01T${input}`) : new Date(input);
        if (Number.isNaN(date.getTime())) return empty;
        if (format === "date-time") {
          return date.toISOString();
        }
        // A time or a day is a wall-clock value, read back in the zone it
        // was parsed in: `toISOString()` reads in UTC, which stored 13:30
        // for a 14:30 typed in Paris, and the day before for a local
        // midnight.
        const local = this.isParsedAsLocalTime(input, format);
        const pad = (part: number) => String(part).padStart(2, "0");
        if (format === "time") {
          return local
            ? `${pad(date.getHours())}:${pad(date.getMinutes())}`
            : date.toISOString().slice(11, 16);
        }
        return local
          ? `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`
          : date.toISOString().slice(0, 10);
      }
      return String(input);
    }

    return input; // fallback for other types
  }

  /**
   * Whether JavaScript parses `input` in the local zone: a string carrying a
   * time and no zone. A date alone (`2024-03-10`) is UTC midnight, a string
   * ending in `Z`, an offset (`+02:00`), a zone abbreviation (`GMT`, `UTC`,
   * `EST`) or a zone name in parentheses names its own zone, and a `Date` or
   * a number is an instant already.
   */
  protected isParsedAsLocalTime(
    input: unknown,
    format: "date" | "time",
  ): boolean {
    if (typeof input !== "string") {
      return false;
    }
    const text = input.trim();
    if (format === "date" && /^\d{4}(-\d{2}){0,2}$/.test(text)) {
      return false;
    }
    return !/([Zz]|[+-]\d{2}:?\d{2}|\b(?!AM\b|PM\b)[A-Z]{2,5}|\([^)]*\))$/.test(
      text,
    );
  }
}

export type SchemaToInput<T extends ZObject> = {
  [K in keyof T["shape"]]: InputField<T["shape"][K]>;
};

/**
 * Says why a field's value is refused, or `undefined` to accept it. See
 * `FormModel.addCheck`.
 */
export type FieldCheck = (value: unknown) => string | undefined;

export interface FormEventLike {
  preventDefault?: () => void;
  stopPropagation?: () => void;
}

export type InputField<T extends ZType> = T extends ZObject
  ? ObjectInputField<T>
  : T extends ZodArray<infer U extends ZType>
    ? ArrayInputField<U>
    : BaseInputField;

export interface BaseInputField {
  path: string;
  required: boolean;
  initialValue: any;
  props: InputHTMLAttributesLike;
  schema: ZType;
  set: (value: any) => void;
  /**
   * Tell the form focus left this field: with `validate: "blur"` it is
   * checked now. Optional, since a field built by hand (an array row) may
   * not carry one; `form.blur(path)` is the same call.
   */
  blur?: () => void;
  form: FormModel<any>;
  items?: any;
}

export interface ObjectInputField<T extends ZObject> extends BaseInputField {
  items: SchemaToInput<T>;
}

/**
 * An array field.
 *
 * `items` is intentionally always `[]` at model level: the model does not know
 * how many rows exist, so the UI builds the per-row fields itself. The
 * property is still present and always an array so consumers can
 * `field.items.map(...)` without a null check: `useForm.browser.spec.tsx`
 * pins exactly that.
 */
export interface ArrayInputField<T extends ZType> extends BaseInputField {
  items: Array<InputField<T>>;
}

export type InputHTMLAttributesLike = Pick<
  InputHTMLAttributes<unknown>,
  | "id"
  | "name"
  | "type"
  | "value"
  | "defaultValue"
  | "defaultChecked"
  | "required"
  | "maxLength"
  | "minLength"
  | "aria-label"
> & {
  value?: any;
  defaultValue?: any;

  /**
   * Writes the control's value back into the form model. Spreading `props`
   * onto an `<input>` is enough to make it a working, uncontrolled field.
   */
  onChange?: (event: ChangeEvent<HTMLInputElement>) => void;

  /**
   * Tells the form focus left the field, for `validate: "blur"`.
   */
  onBlur?: (event: FocusEvent<HTMLInputElement>) => void;
};

export type FormCtrlOptions<T extends ZObject> = {
  /**
   * The schema defining the structure and validation rules for the form.
   * This should be a Zod schema object.
   */
  schema: T;

  /**
   * Callback function to handle form submission.
   * This function will receive the parsed and validated form values.
   */
  handler: (values: Infer<T>) => unknown;

  /**
   * Called with the decoded values once they are valid, before `handler`.
   * Resolve `false` to cancel the submit: the handler does not run, nothing
   * is reported as a success or an error, and the form keeps its values and
   * stays dirty. The place for a confirmation that only some changes need,
   * such as asking before a username changes.
   */
  beforeSubmit?: (values: Infer<T>) => boolean | Promise<boolean>;

  /**
   * Optional initial values for the form fields.
   * This can be used to pre-populate the form with existing data.
   */
  initialValues?: Partial<Infer<T>>;

  /**
   * When `initialValues` changes, keep the fields the user has edited.
   *
   * On by default, because the common reason `initialValues` changes at all
   * is a refetch after a save - and re-seeding from it overwrote anything
   * typed between submit and response with data that predates it.
   *
   * Set to `false` for a form that must always mirror its source exactly. To
   * swap the whole subject (editing record A, then record B), pass the id in
   * `useForm`'s `deps` instead: that rebuilds the model, which is a cleaner
   * answer than re-seeding one.
   */
  keepDirty?: boolean;

  /**
   * When a field's value is checked against the schema.
   *
   * - `"submit"` (the default): on submit only.
   * - `"blur"`: also when focus leaves the field.
   * - `"change"`: also on every change.
   *
   * Either way the whole object is decoded and only the field in question
   * shows or loses its error, so object-level refinements keep working.
   * Once a submit was refused, a field showing an error is rechecked on
   * every change whatever the mode, so the error leaves once it is fixed.
   */
  validate?: "submit" | "blur" | "change";

  /**
   * Optional function to create custom field attributes.
   * This can be used to add custom validation, styles, or other attributes.
   */
  onCreateField?: (
    name: keyof Infer<T> & string,
    schema: ZType,
  ) => InputHTMLAttributes<unknown>;

  /**
   * Prefix for the generated field IDs and `data-testid` attributes.
   *
   * > "username" with id="form-123" will become "form-123-username".
   *
   * If omitted, a unique ID is generated automatically (via `useId()`), so
   * field IDs and test IDs always exist.
   */
  id?: string;

  /**
   * Called when the submit handler throws. Passing one says the failure is
   * handled here: `react:action:error` still fires, with `handled: true`, and
   * a mounted `ActionErrorToaster` does not toast it. An `onError` that wants
   * the toast shows it itself.
   *
   * A `FormValidationError` thrown with a field `path` is handled without
   * one: its message is shown under that field (`useFormState`), not toasted.
   * Any other error still toasts when no `onError` is given: a refusal with
   * no path, and one whose path names no field of the schema (a key of a
   * record, a union variant), which the form has nowhere to show.
   */
  onError?: (error: Error) => void;

  /**
   * Submit the form automatically whenever a field's value changes.
   *
   * Built for standalone auto-saving pickers (a one-field `useForm` driving a
   * `<Control select>`): picking a value submits through `handler`, emits
   * `react:action:*` so `ActionErrorToaster` reports failures, and drives
   * `useFormState(form, ["loading"]).loading` while in flight.
   *
   * If `handler` throws or `beforeSubmit` returns `false`, the form rolls back
   * to the values captured right before the change without re-triggering
   * `submitOnChange` or `onChange`. Edits made while a submit is already in
   * flight, or writes of the value the field already holds, are ignored.
   */
  submitOnChange?: boolean;

  onChange?: (key: string, value: any, store: Record<string, any>) => void;

  onReset?: () => void;
};
