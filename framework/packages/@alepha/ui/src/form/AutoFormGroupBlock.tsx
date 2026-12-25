import * as React from "react";

void React;

import { parseField } from "alepha/react/form";
import { useI18n } from "alepha/react/i18n";
import type { ReactNode } from "react";

import { cn } from "../core/utils.ts";
import { SettingsHeading } from "../settings/SettingsHeading.tsx";
import type { AutoFormGroup } from "./AutoForm.tsx";
import {
  AutoFormGroupGridField,
  type GroupItem,
} from "./AutoFormGroupGridField.tsx";
import { Control, type ControlProps } from "./Control.tsx";
import {
  FormFieldGeneratedProvider,
  useFormFieldGenerated,
} from "./FormFieldGeneratedProvider.tsx";
import { FormGrid } from "./FormGrid.tsx";
import { iconFor } from "./iconHint.tsx";

export interface AutoFormGroupBlockProps {
  group: AutoFormGroup;
  inputs: Record<string, never>;
  fields?: Partial<Record<string, Partial<Omit<ControlProps, "input">>>>;
  i18nPrefix?: string;
  disabled?: boolean;
  multiGroup?: boolean;
  layout: "stack" | "row";
  gridClassName?: string;
  /**
   * The form's action bar, rendered as this group's last divided row. Set by
   * `AutoForm` on the *last* group in `layout="row"`; `undefined` everywhere
   * else, including every group in the grid layout.
   */
  bottomBar?: ReactNode;
}

export const AutoFormGroupBlock = (props: AutoFormGroupBlockProps) => {
  const { group } = props;
  const { tr } = useI18n();
  const { framed } = useFormFieldGenerated();
  const Icon = group.icon ? iconFor(group.icon) : undefined;

  const items = group.fields
    .map((entry) => {
      const name = typeof entry === "string" ? entry : entry.name;
      const override =
        typeof entry === "object" ? (entry as Partial<ControlProps>) : {};
      const input = props.inputs[name];
      if (!input) return null;
      const fromMap = props.fields?.[name] ?? {};
      const merged: Partial<ControlProps> = {
        ...fromMap,
        ...override,
      };
      // i18nPrefix: fill label/description from the dictionary when neither
      // the override nor the schema already provides one. A missing key
      // makes `tr` echo the key back (an empty `default` is falsy, so the
      // provider can't substitute it) so guard with `!== key` so an absent
      // entry leaves the Control to fall back to `schema.title ??
      // prettyName(field)`, preserving current behaviour.
      if (props.i18nPrefix && merged.label === undefined) {
        const key = `${props.i18nPrefix}.${name}`;
        const label = tr(key, { default: "" });
        if (label && label !== key) merged.label = label;
      }
      if (props.i18nPrefix && merged.description === undefined) {
        const key = `${props.i18nPrefix}.${name}.desc`;
        const desc = tr(key, { default: "" });
        if (desc && desc !== key) merged.description = desc;
      }
      // Hand the extended prefix down so an object's children and an array's
      // item fields resolve their own labels/help
      // (`parameters.x.payg.dailyCapCents.desc`).
      if (props.i18nPrefix && merged.i18nPrefix === undefined) {
        merged.i18nPrefix = `${props.i18nPrefix}.${name}`;
      }
      return { name, input, props: merged };
    })
    .filter(Boolean) as GroupItem[];

  // `!props.bottomBar`: a group carrying the action bar still renders when it
  // has no resolvable fields, or the form would silently lose its submit
  // button rather than merely render empty.
  if (!items.length && !props.multiGroup && !props.bottomBar) return null;

  // Naked group: no title, no icon → no card chrome (lets solo complex
  // fields render with just their own header).
  const isNaked = !group.title && !Icon;

  // A group that is one required object is that object: its title goes where
  // every group's is, not on a first line of its own inside.
  const object = soleObject(items);

  // Row layout: each group becomes a divider-stacked card, every Control
  // takes a full row through its own FormField row layout (via context).
  if (props.layout === "row") {
    const title = group.title ?? object?.label;
    const description = group.description ?? object?.description;
    const hasHeading = !!(title || description);
    return (
      <div className="shrink-0">
        {hasHeading && (
          // `SettingsHeading` rather than a local span pair: this is the same
          // heading `SettingsSection` renders, and the whole reason that
          // component exists is that there be exactly one of it. `items-start`
          // + `mt-0.5` keeps the icon on the title line when a description
          // wraps a second one under it.
          <div className="mb-2 flex items-start gap-2">
            {Icon && (
              <Icon className="text-muted-foreground mt-0.5 size-4 shrink-0" />
            )}
            <SettingsHeading title={title} description={description} />
          </div>
        )}
        <div className="bg-card divide-y rounded-lg border shadow-sm">
          {items.map((it) => (
            <Control
              key={it.name}
              input={it.input}
              {...it.props}
              objectProps={
                object
                  ? { ...it.props.objectProps, variant: "plain" }
                  : it.props.objectProps
              }
              disabled={props.disabled || it.props.disabled}
            />
          ))}
          {props.bottomBar && (
            // Same `px-4 py-3` every row carries, so the action row sits on
            // the card's own rhythm and `divide-y` draws its rule flush.
            <div className="px-4 py-3">{props.bottomBar}</div>
          )}
        </div>
      </div>
    );
  }

  // `shrink-0` on every group root, titled or naked. Under `fill` the groups
  // are flex items of a `CardContent` that has a definite height, and per the
  // flexbox automatic-minimum-size rule an item whose computed `overflow` is
  // not `visible` gets an auto min size of 0. The titled group is the only one
  // carrying `overflow-hidden`, so it was the only child that could give way:
  // once the expanded object groups overflowed the card it absorbed all of it
  // and collapsed to nothing. `CardContent` already asked for `overflow-y-auto`
  // and now gets to do the scrolling itself.
  const titled = !!props.multiGroup && !isNaked;
  // Inside a card the title alone separates the groups: a box in a box is
  // most of what makes a generated form look generated (#Q6244).
  const boxed = titled && !framed;

  const grid = (
    <FormGrid
      className={cn(
        props.gridClassName ?? "grid-cols-12",
        !isNaked && !framed && "p-3",
      )}
      keepColumns={!!props.gridClassName}
    >
      {items.map((it) => (
        <AutoFormGroupGridField
          key={it.name}
          item={
            object && group.title
              ? {
                  ...it,
                  props: {
                    ...it.props,
                    objectProps: { ...it.props.objectProps, variant: "plain" },
                  },
                }
              : it
          }
          gridClassName={props.gridClassName}
          disabled={props.disabled}
        />
      ))}
    </FormGrid>
  );

  return (
    <div
      className={cn("shrink-0", boxed && "overflow-hidden rounded-md border")}
    >
      {titled && (
        <div
          className={cn(
            "flex items-center gap-2",
            boxed ? "bg-muted/40 border-b px-3 py-2" : "mb-3",
          )}
        >
          {Icon && <Icon className="text-muted-foreground size-4" />}
          {group.title && (
            <span className="text-sm font-medium">{group.title}</span>
          )}
        </div>
      )}
      {boxed ? (
        <FormFieldGeneratedProvider framed>{grid}</FormFieldGeneratedProvider>
      ) : (
        grid
      )}
    </div>
  );
};

/**
 * The label and description of the group's only field, when that is a
 * required object. An optional one keeps its own heading, which carries its
 * Add and Remove.
 */
const soleObject = (
  items: GroupItem[],
): { label: string; description?: string } | undefined => {
  const [item] = items;
  if (items.length !== 1 || item.props.custom) return undefined;
  const meta = parseField(item.input, {
    label: item.props.label,
    description: item.props.description,
  });
  if (!meta.isObject || !meta.required) return undefined;
  return { label: meta.label, description: meta.description };
};
