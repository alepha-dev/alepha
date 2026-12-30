import {
  Badge,
  Button,
  textLinkUnderlineClassName,
  useDialog,
  useToast,
} from "@alepha/ui";
import { Control } from "@alepha/ui/form";
import { SettingsRow, SettingsSection } from "@alepha/ui/settings";
import { useAction } from "alepha/react";
import { useForm, useFormValues } from "alepha/react/form";
import { useI18n } from "alepha/react/i18n";
import { useState } from "react";

import type { MachineDetail } from "../../../../api/schemas/machineResourceSchema.ts";
import { loreDocsUrl } from "../../helpers/docsUrl.ts";
import { OutboundLink } from "../shared/OutboundLink.tsx";
import {
  fieldName,
  type MachineConfigField,
  type MachineConfigSectionSpec,
  patchProblem,
  sectionFormSchema,
  sectionInitialValues,
  sectionPatch,
} from "./machineConfigFields.ts";
import { inventoryPart, useMachine } from "./useMachine.ts";

export interface MachineConfigSectionProps {
  machine: MachineDetail;
  spec: MachineConfigSectionSpec;
}

/**
 * One module's configuration on a machine's Settings tab (#Q5299): typed
 * rows instead of JSON, saved on their own with `patchMachineConfig` at the
 * revision they were read on, so a save never drops what another section
 * or another member wrote meanwhile. Only the keys that moved are sent; an
 * emptied one is removed, and Bay's default applies. Sealed keys read Set
 * or Not set, with Replace.
 */
const MachineConfigSection = (props: MachineConfigSectionProps) => {
  const { tr } = useI18n();
  const toaster = useToast();
  const dialog = useDialog();
  const { api, project, refetch } = useMachine();
  const [error, setError] = useState<string | undefined>();
  const [initialValues] = useState(() =>
    sectionInitialValues(props.spec, props.machine.config),
  );
  const [schema] = useState(() => sectionFormSchema(props.spec));
  const form = useForm({
    id: `machine-config-${props.spec.id}`,
    schema,
    initialValues: initialValues as never,
    handler: () => undefined,
  });
  const values = useFormValues(form) as Record<string, unknown>;
  const set = sectionPatch(props.spec, initialValues, values);
  const changed = Object.keys(set).length > 0;

  const send = async (patch: Record<string, unknown>) => {
    if (!project) return undefined;
    const { revision } = await api.patchMachineConfig({
      params: { projectId: project.id, machine: props.machine.id },
      body: {
        set: patch,
        ...(props.machine.configRevision !== undefined
          ? { expectedRevision: props.machine.configRevision }
          : {}),
      },
    });
    return revision;
  };

  const save = useAction<[], void>(
    {
      handler: async () => {
        setError(undefined);
        const problem = patchProblem(props.machine.config, set);
        if (problem) {
          setError(problem);
          return;
        }
        const revision = await send(set);
        if (revision === undefined) return;
        toaster.success(
          tr("machine.settings.config.saved", { args: [String(revision)] }),
        );
        await refetch();
      },
    },
    [set, props.machine, project, api, refetch, toaster, tr],
  );

  const replace = useAction<[key: string, label: string], void>(
    {
      handler: async (_ctx, key, label) => {
        const value = await dialog.prompt({
          title: tr("machine.config.secret.replace.title", { args: [label] }),
          label,
          confirmLabel: tr("machine.config.secret.replace"),
          validate: (it) =>
            it.trim() ? null : tr("machine.config.secret.required"),
        });
        if (!value?.trim()) return;
        const revision = await send({ [key]: value.trim() });
        if (revision === undefined) return;
        toaster.success(
          tr("machine.config.secret.replaced", { args: [label] }),
        );
        await refetch();
      },
    },
    [dialog, project, api, props.machine, refetch, toaster, tr],
  );

  const canEdit = props.machine.can.update;
  // Only a Bay that upgrades itself reports whether it does (#Q6578).
  const tooOld =
    Boolean(props.machine.version) && props.machine.upgradeAuto === undefined;
  const busy = save.loading || replace.loading;
  const runners = inventoryPart(props.machine, "runners");
  const hostLocal = (key: "runners:user" | "runners:path") =>
    key === "runners:user"
      ? typeof runners?.user === "string"
        ? runners.user
        : undefined
      : typeof runners?.path === "string"
        ? runners.path
        : undefined;

  const control = (it: MachineConfigField, rowLabel: string) => {
    const input = form.input[fieldName(it.key) as keyof typeof form.input];
    const label = it.label ? tr(it.label) : "";
    // A control alone on its row is named by the row (`htmlFor` for a
    // field, `aria-label` for a switch or a select's trigger).
    const named = { "aria-label": label || rowLabel };
    const testId = `machine-config-${fieldName(it.key)}`;
    if (it.kind === "switch") {
      return (
        <Control
          key={it.key}
          switch
          input={input}
          label={label}
          disabled={!canEdit || busy}
          inputProps={{ ...named, "data-testid": testId }}
        />
      );
    }
    if (it.kind === "select") {
      return (
        <Control
          key={it.key}
          select
          input={input}
          label={label}
          disabled={!canEdit || busy}
          inputProps={named}
          triggerClassName="w-full sm:w-72"
          items={(it.items ?? []).map((value) => ({ value, label: value }))}
        />
      );
    }
    return (
      <div
        key={it.key}
        className={it.kind === "number" ? "w-24" : "w-full sm:w-72"}
      >
        <Control
          input={input}
          label={label}
          number={it.kind === "number"}
          disabled={!canEdit || busy}
          inputProps={{ "data-testid": testId }}
        />
      </div>
    );
  };

  return (
    <SettingsSection
      id={props.spec.id}
      title={tr(props.spec.title)}
      description={
        props.spec.guide ? (
          <OutboundLink
            href={loreDocsUrl(props.spec.guide.slug)}
            className={textLinkUnderlineClassName}
          >
            {tr(props.spec.guide.label)}
          </OutboundLink>
        ) : props.spec.description ? (
          tr(props.spec.description)
        ) : undefined
      }
    >
      {props.spec.id === "upgrade" && tooOld && (
        <SettingsRow label={tr("machine.config.upgrade.since")}>
          <span
            className="text-muted-foreground font-mono text-xs"
            data-testid="machine-config-upgrade-since"
          >
            {`Bay ${props.machine.version}`}
          </span>
        </SettingsRow>
      )}
      {props.spec.rows.map((row) => (
        <SettingsRow
          key={row.label + (row.fields[0]?.key ?? row.hostLocal ?? "")}
          label={tr(row.label)}
          description={row.description ? tr(row.description) : undefined}
          htmlFor={
            row.fields.length === 1 &&
            (row.fields[0]!.kind === "text" || row.fields[0]!.kind === "number")
              ? form.input[
                  fieldName(row.fields[0]!.key) as keyof typeof form.input
                ].props.id
              : undefined
          }
        >
          {row.hostLocal ? (
            <span
              className="text-muted-foreground font-mono text-xs break-all"
              data-testid={`machine-config-${fieldName(row.hostLocal)}`}
            >
              {hostLocal(row.hostLocal) ?? tr("machine.config.unknown")}
            </span>
          ) : (
            <div className="flex flex-wrap items-end gap-2">
              {row.fields.map((it) => control(it, tr(row.label)))}
            </div>
          )}
        </SettingsRow>
      ))}
      {(props.spec.secrets ?? []).map((secret) => {
        const held = props.machine.configSecretKeys.includes(secret.key);
        return (
          <SettingsRow key={secret.key} label={tr(secret.label)}>
            <div className="flex items-center gap-2">
              <Badge
                variant={held ? "secondary" : "outline"}
                data-testid={`machine-secret-${fieldName(secret.key)}`}
              >
                {held
                  ? tr("machine.config.secret.set")
                  : tr("machine.config.secret.unset")}
              </Badge>
              {canEdit && (
                <Button
                  type="button"
                  size="sm"
                  variant="outlined"
                  loading={replace.loading}
                  disabled={busy}
                  onClick={() => void replace.run(secret.key, tr(secret.label))}
                >
                  {held
                    ? tr("machine.config.secret.replace")
                    : tr("machine.config.secret.add")}
                </Button>
              )}
            </div>
          </SettingsRow>
        );
      })}
      {canEdit && (
        <SettingsRow
          label=""
          description={
            error ? undefined : tr("machine.config.save.description")
          }
        >
          <div className="flex flex-col items-end gap-1">
            {error && (
              <span
                className="text-danger-text text-xs"
                data-testid={`machine-config-${props.spec.id}-error`}
              >
                {error}
              </span>
            )}
            <Button
              type="button"
              loading={save.loading}
              disabled={!changed || busy}
              onClick={() => void save.run()}
              data-testid={`machine-config-${props.spec.id}-save`}
            >
              {tr("machine.settings.save")}
            </Button>
          </div>
        </SettingsRow>
      )}
    </SettingsSection>
  );
};

export default MachineConfigSection;
