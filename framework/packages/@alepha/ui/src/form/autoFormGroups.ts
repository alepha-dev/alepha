import { type ZObject, type ZType, z } from "alepha";
import { isObjectOrUnionOfObjects } from "alepha/react/form";
import type { SchemaControlOption } from "alepha/react/ui";

import type { AutoFormGroup } from "./AutoForm.tsx";

/**
 * The groups of a form that was given none. A field goes to the group its
 * `$control.group` names; of the others, the plain ones share "General" and
 * each object or list of objects has a group of its own.
 */
export const autoGroupSchema = (
  schema: ZObject,
  opts: {
    defaultTitle?: string;
    defaultIcon?: string;
    /**
     * Translator for the fallback group title (the helper is hook-free).
     */
    tr?: (key: string, options?: { default?: string }) => string;
    /**
     * The form's dictionary prefix, for the titles the schema names.
     */
    i18nPrefix?: string;
  },
): AutoFormGroup[] => {
  const general: AutoFormGroup = {
    title:
      opts.defaultTitle ??
      opts.tr?.("autoForm.general", { default: "General" }) ??
      "General",
    icon: opts.defaultIcon,
    fields: [],
  };
  const groups: AutoFormGroup[] = [];
  const named = new Map<string, AutoFormGroup>();

  for (const [key, prop] of Object.entries(z.schema.shape(schema))) {
    const title = groupTitle(prop);
    if (title) {
      let group = named.get(title);
      if (!group) {
        group = { title: translateGroup(title, opts), fields: [] };
        named.set(title, group);
        groups.push(group);
      }
      group.fields.push(key);
      continue;
    }
    // Classify the unwrapped schema: an optional object is still an object.
    const inner = z.schema.unwrap(prop);
    const isObject = z.schema.isObject(inner);
    // An array of a UNION of objects is a complex field too: without this it
    // lands in the "General" grid and gets a third of a row to render a list
    // of object editors in.
    const isArrayOfObjects =
      z.schema.isArray(inner) &&
      isObjectOrUnionOfObjects(z.schema.element(inner));
    if (isObject || isArrayOfObjects) {
      // Solo complex fields render their own header (label + description +
      // chevron + add/init), so we skip the group bar to avoid a
      // duplicate title row.
      groups.push({ fields: [key] });
    } else {
      general.fields.push(key);
    }
  }

  if (general.fields.length === 0) return groups;
  // "General" tells a group from the others: alone, it names nothing.
  if (groups.length === 0 && !opts.defaultTitle) {
    return [{ fields: general.fields }];
  }
  return [general, ...groups];
};

/**
 * The group a field's `$control` names. A function-form `$control` depends on
 * the form's state, and a field does not change group while it is edited.
 */
const groupTitle = (prop: ZType): string | undefined => {
  const control = z.schema.meta(prop)?.$control as
    | SchemaControlOption
    | undefined;
  if (typeof control !== "object" || control === null) return undefined;
  return control.group || undefined;
};

const translateGroup = (
  title: string,
  opts: Pick<Parameters<typeof autoGroupSchema>[1], "tr" | "i18nPrefix">,
): string => {
  if (!opts.tr || !opts.i18nPrefix) return title;
  const slug = title
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-|-$/g, "");
  return opts.tr(`${opts.i18nPrefix}.group.${slug}`, { default: title });
};
