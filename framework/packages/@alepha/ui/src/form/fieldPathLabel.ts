import { type ZObject, type ZType, z } from "alepha";
import { prettyName } from "alepha/react/form";

import type { ControlProps } from "./Control.tsx";
import { childI18nPrefix, resolveFieldI18n } from "./fieldI18n.ts";

export interface FieldPathLabelOptions {
  schema: ZObject;
  /**
   * JSON pointer of the field: `/address/city`, `/members/1/email`.
   */
  path: string;
  tr: (key: string, options?: { default?: string }) => string;
  i18nPrefix?: string;
  /**
   * The props a top-level field was given, its label among them.
   */
  propsOf?: (name: string) => Partial<ControlProps>;
}

/**
 * The words a person sees around a field, for a place that names it from
 * outside: `Address, City`, `Members 2, Email`. Each level resolves its label
 * the way the control does: the caller's, the dictionary's, the schema's
 * title, then the prettified name.
 *
 * An empty string for a path naming no field of the schema.
 */
export const fieldPathLabel = (options: FieldPathLabelOptions): string => {
  const labels: string[] = [];
  let schema: ZType | undefined = options.schema;
  let prefix = options.i18nPrefix;
  let propsOf: (name: string) => Partial<ControlProps> =
    options.propsOf ?? (() => ({}));

  for (const segment of options.path.split("/").filter(Boolean)) {
    const base: ZType | undefined = schema && z.schema.unwrap(schema);
    if (z.schema.isArray(base)) {
      // Counted from 1, as a person counts.
      const index = Number(segment) + 1;
      const last = labels.pop();
      labels.push(last ? `${last} ${index}` : String(index));
      schema = z.schema.element(base);
      continue;
    }
    if (!z.schema.isObject(base)) break;
    const field = z.schema.shape(base)[segment] as ZType | undefined;
    if (!field) break;
    const props = propsOf(segment);
    const title = (z.schema.meta(field) as { title?: unknown } | null)?.title;
    labels.push(
      resolveFieldI18n(options.tr, prefix, segment, { label: props.label })
        .label ?? (typeof title === "string" ? title : prettyName(segment)),
    );
    prefix = props.i18nPrefix ?? childI18nPrefix(prefix, segment);
    const nested =
      props.objectProps?.controlProps ?? props.arrayProps?.controlProps;
    propsOf = (name) => nested?.[name] ?? {};
    schema = field;
  }
  return labels.join(", ");
};
