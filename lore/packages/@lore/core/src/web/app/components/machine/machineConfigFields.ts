import { z } from "alepha";

import {
  machineConfigSchema,
  upgradeChannelSchema,
} from "../../../../machine/schemas/machineConfigSchema.ts";
import type en from "../../../locales/en.ts";

type Key = keyof typeof en;

/**
 * One typed control of a machine's configuration (#Q5299), at Bay's colon
 * path. `text` holds a string Bay checks (a duration, a URL); an empty one
 * removes the key, so Bay's default applies.
 */
export interface MachineConfigField {
  key: string;
  kind: "switch" | "text" | "number" | "select" | "tags";
  items?: readonly string[];
  /** Names the control when the row holds several (the lanes). */
  label?: Key;
}

/**
 * One row of a configuration section: a label, a line of help, and its
 * controls. `hostLocal` is a key the machine owns (`bay set` on it): shown,
 * never sent, since Lore refuses it.
 */
export interface MachineConfigRow {
  label: Key;
  description?: Key;
  fields: MachineConfigField[];
  hostLocal?: "runners:user" | "runners:path";
}

/**
 * A key Lore keeps sealed: Set or Not set, and Replace, never its value.
 */
export interface MachineConfigSecretRow {
  key: string;
  label: Key;
}

export interface MachineConfigSectionSpec {
  id: "upgrade" | "runners" | "metrics" | "apps";
  title: Key;
  /**
   * One line under the title.
   */
  description?: Key;
  rows: MachineConfigRow[];
  secrets?: MachineConfigSecretRow[];
}

const field = (
  key: string,
  kind: MachineConfigField["kind"],
  extra: Partial<MachineConfigField> = {},
): MachineConfigField => ({ key, kind, ...extra });

export const MACHINE_CONFIG_SECTIONS: MachineConfigSectionSpec[] = [
  {
    id: "upgrade",
    title: "machine.config.upgrade",
    description: "machine.config.upgrade.description",
    rows: [
      {
        label: "machine.config.upgrade.auto",
        fields: [field("upgrade:auto", "switch")],
      },
      {
        label: "machine.config.upgrade.channel",
        fields: [
          field("upgrade:channel", "select", {
            items: upgradeChannelSchema.options,
          }),
        ],
      },
    ],
  },
  {
    id: "runners",
    title: "machine.config.runners",
    description: "machine.config.runners.description",
    rows: [
      {
        label: "machine.config.enabled",
        description: "machine.config.runners.enabled.description",
        fields: [field("runners:enabled", "switch")],
      },
      {
        label: "machine.config.runners.user",
        description: "machine.config.hostLocal",
        fields: [],
        hostLocal: "runners:user",
      },
      {
        label: "machine.config.runners.path",
        description: "machine.config.hostLocal",
        fields: [],
        hostLocal: "runners:path",
      },
      {
        label: "machine.config.runners.concurrency",
        description: "machine.config.runners.concurrency.description",
        fields: [
          field("runners:concurrency:write", "number", {
            label: "machine.lane.write",
          }),
          field("runners:concurrency:read", "number", {
            label: "machine.lane.read",
          }),
          field("runners:concurrency:chat", "number", {
            label: "machine.lane.chat",
          }),
        ],
      },
      {
        label: "machine.config.runners.idleTimeout",
        description: "machine.config.duration",
        fields: [field("runners:idleTimeout", "text")],
      },
      {
        label: "machine.config.runners.memoryMax",
        description: "machine.config.runners.memoryMax.description",
        fields: [field("runners:memoryMax", "text")],
      },
      {
        label: "machine.config.runners.docker",
        description: "machine.config.runners.docker.description",
        fields: [field("runners:docker", "switch")],
      },
      {
        label: "machine.config.runners.copilotHost",
        description: "machine.config.runners.copilotHost.description",
        fields: [field("runners:copilotHost", "text")],
      },
    ],
  },
  {
    id: "metrics",
    title: "machine.config.metrics",
    description: "machine.config.metrics.description",
    rows: [
      {
        label: "machine.config.enabled",
        fields: [field("metrics:enabled", "switch")],
      },
      {
        label: "machine.config.metrics.interval",
        description: "machine.config.duration",
        fields: [field("metrics:interval", "text")],
      },
      {
        label: "machine.config.metrics.units",
        description: "machine.config.metrics.units.description",
        fields: [field("metrics:units", "tags")],
      },
    ],
  },
  {
    id: "apps",
    title: "machine.config.apps",
    description: "machine.config.apps.description",
    rows: [
      {
        label: "machine.config.enabled",
        fields: [field("apps:enabled", "switch")],
      },
      {
        label: "machine.config.apps.baseDomain",
        description: "machine.config.apps.baseDomain.description",
        fields: [field("apps:baseDomain", "text")],
      },
      {
        label: "machine.config.apps.backup",
        description: "machine.config.apps.backup.description",
        fields: [field("apps:backup:enabled", "switch")],
      },
      {
        label: "machine.config.apps.backup.target",
        fields: [
          field("apps:backup:target", "select", { items: ["s3", "dir"] }),
        ],
      },
      {
        label: "machine.config.apps.backup.path",
        description: "machine.config.apps.backup.path.description",
        fields: [field("apps:backup:path", "text")],
      },
      {
        label: "machine.config.apps.backup.endpoint",
        fields: [field("apps:backup:endpoint", "text")],
      },
      {
        label: "machine.config.apps.backup.bucket",
        fields: [field("apps:backup:bucket", "text")],
      },
      {
        label: "machine.config.apps.backup.prefix",
        fields: [field("apps:backup:prefix", "text")],
      },
      {
        label: "machine.config.apps.backup.region",
        fields: [field("apps:backup:region", "text")],
      },
      {
        label: "machine.config.apps.backup.schedule",
        description: "machine.config.apps.backup.schedule.description",
        fields: [field("apps:backup:schedule", "text")],
      },
      {
        label: "machine.config.apps.storage.endpoint",
        description: "machine.config.apps.storage.description",
        fields: [field("apps:storage:endpoint", "text")],
      },
      {
        label: "machine.config.apps.storage.bucket",
        fields: [field("apps:storage:bucket", "text")],
      },
      {
        label: "machine.config.apps.storage.prefix",
        fields: [field("apps:storage:prefix", "text")],
      },
      {
        label: "machine.config.apps.storage.region",
        fields: [field("apps:storage:region", "text")],
      },
    ],
    secrets: [
      {
        key: "apps:backup:accessKeyId",
        label: "machine.config.apps.backup.accessKeyId",
      },
      {
        key: "apps:backup:secretAccessKey",
        label: "machine.config.apps.backup.secretAccessKey",
      },
      {
        key: "apps:storage:accessKeyId",
        label: "machine.config.apps.storage.accessKeyId",
      },
      {
        key: "apps:storage:secretAccessKey",
        label: "machine.config.apps.storage.secretAccessKey",
      },
    ],
  },
];

/** A form field's name for a colon path: `runners_concurrency_write`. */
export const fieldName = (key: string): string => key.replaceAll(":", "_");

/** The value at a colon path of a tree, or undefined. */
export const readPath = (tree: unknown, key: string): unknown => {
  let node = tree;
  for (const part of key.split(":")) {
    if (!node || typeof node !== "object") return undefined;
    node = (node as Record<string, unknown>)[part];
  }
  return node;
};

/**
 * Bay's defaults, from the shared schema: what a key the configuration
 * leaves out runs with.
 */
export const MACHINE_CONFIG_DEFAULTS = machineConfigSchema.parse({});

/** The fields of a section, in order. */
export const sectionFields = (
  spec: MachineConfigSectionSpec,
): MachineConfigField[] => spec.rows.flatMap((row) => row.fields);

/**
 * A section's form schema: one entry per field, named by
 * {@link fieldName}. Bay's own rules are checked on save, against the
 * whole configuration, by {@link machineConfigSchema}.
 */
export const sectionFormSchema = (spec: MachineConfigSectionSpec) =>
  z.object(
    Object.fromEntries(
      sectionFields(spec).map((it) => [
        fieldName(it.key),
        it.kind === "switch"
          ? z.boolean().optional()
          : it.kind === "number"
            ? z.integer().min(0).optional()
            : it.kind === "tags"
              ? z
                  .array(z.text())
                  .meta({ $control: { createNewEntry: true } })
                  .optional()
              : it.kind === "select"
                ? z.enum(it.items as [string, ...string[]]).optional()
                : z.text().optional(),
      ]),
    ),
  );

/**
 * What a section's form starts from: the configuration's value, else
 * Bay's default.
 */
export const sectionInitialValues = (
  spec: MachineConfigSectionSpec,
  config: unknown,
): Record<string, unknown> =>
  Object.fromEntries(
    sectionFields(spec).map((it) => {
      const value =
        readPath(config, it.key) ??
        readPath(MACHINE_CONFIG_DEFAULTS, it.key) ??
        undefined;
      return [
        fieldName(it.key),
        it.kind === "text" && value !== undefined && value !== null
          ? typeof value === "object"
            ? JSON.stringify(value)
            : String(value as string | number | boolean)
          : it.kind === "tags"
            ? Array.isArray(value)
              ? value.map(String)
              : []
            : (value ?? undefined),
      ];
    }),
  );

const normalise = (field: MachineConfigField, value: unknown): unknown => {
  if (field.kind === "text") {
    return typeof value === "string" && value.trim() ? value.trim() : null;
  }
  if (field.kind === "number") {
    return value === undefined || value === null || value === ""
      ? null
      : Number(value);
  }
  if (field.kind === "tags") {
    return Array.isArray(value) ? value : [];
  }
  return value ?? null;
};

/**
 * The keys a save sends to `patchMachineConfig`: each field whose value
 * moved, an emptied one as `null` (removed, so Bay's default applies).
 */
export const sectionPatch = (
  spec: MachineConfigSectionSpec,
  initial: Record<string, unknown>,
  values: Record<string, unknown>,
): Record<string, unknown> => {
  const set: Record<string, unknown> = {};
  for (const it of sectionFields(spec)) {
    const before = normalise(it, initial[fieldName(it.key)]);
    const after = normalise(it, values[fieldName(it.key)]);
    if (JSON.stringify(before) !== JSON.stringify(after)) {
      set[it.key] = after;
    }
  }
  return set;
};

/**
 * The first rule of Bay's schema a patch breaks, as `key: message`, or
 * undefined: checked before sending, as the API checks it again.
 */
export const patchProblem = (
  config: unknown,
  set: Record<string, unknown>,
): string | undefined => {
  const next = structuredClone((config ?? {}) as Record<string, unknown>);
  for (const [key, value] of Object.entries(set)) {
    const path = key.split(":");
    let node = next;
    for (const part of path.slice(0, -1)) {
      if (!node[part] || typeof node[part] !== "object") node[part] = {};
      node = node[part] as Record<string, unknown>;
    }
    const last = path[path.length - 1] as string;
    if (value === null) delete node[last];
    else node[last] = value;
  }
  const checked = machineConfigSchema.safeParse(next);
  if (checked.success) return undefined;
  const issue = checked.error.issues[0];
  return issue ? `${issue.path.join(":")}: ${issue.message}` : "invalid";
};
