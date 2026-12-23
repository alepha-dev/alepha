import { Control, type ControlProps } from "@alepha/ui/form";
import { type Alepha, z, type ZObject } from "alepha";
import { useAlepha } from "alepha/react";
import type { BaseInputField } from "alepha/react/form";

export type CiEditorPath = Array<string | number>;

export interface CiEditorFieldProps extends Omit<ControlProps, "input"> {
  /**
   * The form's list the field is under: `form.input.jobs`.
   */
  root: BaseInputField;
  /**
   * Where the item is in that list: `[0, "steps", 2]`.
   */
  at: CiEditorPath;
  /**
   * The item's own schema.
   */
  schema: ZObject;
  name: string;
}

const valueAt = (value: unknown, path: CiEditorPath): unknown =>
  path.reduce<any>((it, key) => it?.[key], value);

const withValueAt = (
  value: any,
  [key, ...rest]: CiEditorPath,
  next: unknown,
): unknown => {
  if (key === undefined) return next;
  const child = withValueAt(value?.[key], rest, next);
  if (Array.isArray(value)) {
    return value.map((it, index) => (index === key ? child : it));
  }
  return { ...value, [key]: child };
};

/**
 * The input of a field inside a list of the form, however deep. The form holds
 * a list as one value, so a write puts the whole list back, then says which
 * field changed: `ControlArray` does the same for the rows it draws.
 */
export const ciEditorInput = (
  alepha: Alepha,
  props: Pick<CiEditorFieldProps, "root" | "at" | "schema" | "name">,
): BaseInputField => {
  const { root, schema, name } = props;
  const list = () => root.form.currentValues[root.path.slice(1)];
  const full = [...props.at, name];
  const path = `${root.path}/${full.join("/")}`;
  return {
    path,
    schema: z.schema.shape(schema)[name]!,
    required: z.schema.requiredInputKeys(schema).includes(name),
    form: root.form,
    initialValue: valueAt(list(), full),
    props: { id: `${root.props.id}-${full.join("-")}`, name: path },
    set: (value: unknown) => {
      root.set(withValueAt(list(), full, value));
      void alepha.events.emit(
        "form:changed",
        { id: root.form.id, path, value },
        { catch: true },
      );
    },
  };
};

/**
 * A `Control` for one field of a job, a step, a service or a manual input.
 */
export const CiEditorField = (props: CiEditorFieldProps) => {
  const alepha = useAlepha();
  const { root, at, schema, name, ...control } = props;
  return (
    <Control
      icon={null}
      {...control}
      input={ciEditorInput(alepha, { root, at, schema, name })}
    />
  );
};
