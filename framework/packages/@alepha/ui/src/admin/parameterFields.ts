import { type ZObject, z } from "alepha";

import type { ControlProps } from "../form/Control.tsx";

type FieldProps = Partial<Omit<ControlProps, "input">>;

/**
 * How the parameter editor draws the fields whose choices fit on screen: a
 * setting that is on or off is a switch, a short closed choice a segmented
 * control, a short set of them toggles. Read from the schema alone, at any
 * depth; a `$control` in the schema still wins.
 *
 * Only where the field cannot be left empty: a switch and a segmented control
 * have no way back to "not set".
 */
export const parameterFields = (
  schema: ZObject,
): Record<string, FieldProps> => {
  const fields: Record<string, FieldProps> = {};
  for (const [name, field] of Object.entries(z.schema.shape(schema))) {
    const inner = z.schema.unwrap(field);
    if (z.schema.isObject(inner)) {
      fields[name] = {
        objectProps: { controlProps: parameterFields(inner as ZObject) },
      };
      continue;
    }
    if (z.schema.isArray(inner)) {
      const item = z.schema.unwrap(z.schema.element(inner));
      if (fits(choicesOf(item), MAX_CHIPS, MAX_CHIPS_LENGTH)) {
        fields[name] = { chips: true };
      }
      continue;
    }
    if (canBeEmpty(field)) continue;
    if (z.schema.isBoolean(inner)) {
      fields[name] = { switch: true };
    } else if (fits(choicesOf(inner), MAX_SEGMENTS, MAX_SEGMENTS_LENGTH)) {
      fields[name] = { segmented: true };
    }
  }
  return fields;
};

const MAX_SEGMENTS = 4;
const MAX_SEGMENTS_LENGTH = 32;
const MAX_CHIPS = 6;
const MAX_CHIPS_LENGTH = 48;

const choicesOf = (schema: unknown): string[] =>
  z.schema.isEnum(schema) ? z.schema.enumOptions(schema).map(String) : [];

const fits = (choices: string[], count: number, length: number): boolean =>
  choices.length > 1 &&
  choices.length <= count &&
  choices.join("").length <= length;

/**
 * Whether the field takes "nothing" for an answer. One with a default does
 * not, optional or not: emptied, it would come back to that default.
 */
const canBeEmpty = (schema: unknown): boolean =>
  z.schema.defaultValue(schema) === undefined &&
  (z.schema.isOptional(schema) || z.schema.isNullable(schema));
