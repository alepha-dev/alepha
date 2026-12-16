import { Button, useToast } from "@alepha/ui";
import { Control } from "@alepha/ui/form";
import { SettingsRow, SettingsSection } from "@alepha/ui/settings";
import { useAction, useClient, useQuery } from "alepha/react";
import { useForm, useFormValues } from "alepha/react/form";
import { useI18n } from "alepha/react/i18n";

import type { AccountController } from "../../../../api/controllers/AccountController.ts";
import type { MachineIngress } from "../../../../api/schemas/machineResourceSchema.ts";
import type { I18n } from "../../services/I18n.ts";
import { machineIngressFormSchema } from "./machineIngressFormSchema.ts";
import { useMachine } from "./useMachine.ts";

export interface MachineIngressFormProps {
  /**
   * The ingress as Lore holds it, read before the form mounts.
   */
  ingress?: MachineIngress;
  /**
   * Whether the reader may change it (`machine:update` in its home).
   */
  canEdit: boolean;
  onSaved: () => Promise<unknown>;
}

/**
 * The ingress section of a machine's Settings (#Q5091, #Q5213, in the
 * settings kit since #Q5299): the mode, a select, and the rows that mode
 * reads, then what the machine last reported, folded. A token is never
 * shown back; its row says when one is held.
 */
const MachineIngressForm = (props: MachineIngressFormProps) => {
  const { tr } = useI18n<I18n, "en">();
  const toaster = useToast();
  const { api, project, slug } = useMachine();
  const accountApi = useClient<AccountController>();
  const accounts = useQuery(
    {
      enabled: Boolean(project),
      key: ["project-accounts", project?.id, "ingress"],
      handler: async () =>
        project
          ? await accountApi.listAccounts({
              params: { projectId: project.id },
              query: { capability: "ingress" },
            })
          : undefined,
    },
    [accountApi, project?.id],
  );
  const form = useForm(
    {
      id: "machine-ingress",
      schema: machineIngressFormSchema,
      initialValues: {
        mode: props.ingress?.mode ?? "none",
        accountId: props.ingress?.accountId ?? "",
        replicas: props.ingress?.replicas ? String(props.ingress.replicas) : "",
        acmeEmail: props.ingress?.acmeEmail ?? "",
        httpPort: props.ingress?.httpPort ? String(props.ingress.httpPort) : "",
        httpsPort: props.ingress?.httpsPort
          ? String(props.ingress.httpsPort)
          : "",
        tunnelToken: "",
      },
      handler: () => undefined,
    },
    [],
  );
  const values = useFormValues(form);
  const save = useAction<[], void>(
    {
      handler: async () => {
        if (!project) return;
        const number = (value?: string) =>
          value?.trim() ? Number(value.trim()) : undefined;
        const text = (value?: string) => value?.trim() || undefined;
        const saved = await api.setMachineIngress({
          params: { projectId: project.id, machine: slug },
          body: {
            mode: values.mode ?? "none",
            ...(values.mode === "cloudflare"
              ? {
                  ...(text(values.accountId)
                    ? { accountId: text(values.accountId) }
                    : {}),
                  ...(text(values.tunnelToken)
                    ? { tunnelToken: text(values.tunnelToken) }
                    : {}),
                  ...(number(values.replicas)
                    ? { replicas: number(values.replicas) }
                    : {}),
                }
              : {}),
            ...(values.mode === "caddy"
              ? {
                  ...(text(values.acmeEmail)
                    ? { acmeEmail: text(values.acmeEmail) }
                    : {}),
                  ...(number(values.httpPort)
                    ? { httpPort: number(values.httpPort) }
                    : {}),
                  ...(number(values.httpsPort)
                    ? { httpsPort: number(values.httpsPort) }
                    : {}),
                }
              : {}),
          },
        });
        // The account the tunnel went through, the project's default when
        // none was picked (#Q5117).
        toaster.success(
          saved.mode === "cloudflare" && saved.accountName
            ? tr("machine.ingress.savedThrough", {
                args: [saved.accountName],
              })
            : tr("machine.ingress.saved"),
        );
        await props.onSaved();
      },
    },
    [api, project, slug, values, props, toaster, tr],
  );

  const canEdit = props.canEdit;
  const disabled = !canEdit || save.loading;
  const field = (input: (typeof form.input)[keyof typeof form.input]) => (
    <div className="w-full sm:w-72">
      <Control input={input} label="" disabled={disabled} />
    </div>
  );
  return (
    <SettingsSection
      id="ingress"
      title={tr("machine.settings.ingress")}
      description={tr("machine.settings.ingress.description")}
    >
      <SettingsRow label={tr("machine.ingress.mode")}>
        <Control
          select
          input={form.input.mode}
          inputProps={{
            "data-testid": "machine-ingress-mode",
            "aria-label": tr("machine.ingress.mode"),
          }}
          label=""
          disabled={disabled}
          triggerClassName="w-full sm:w-72"
          items={(["cloudflare", "caddy", "none"] as const).map((mode) => ({
            value: mode,
            label: tr(`machine.ingress.mode.${mode}`),
          }))}
        />
      </SettingsRow>
      {values.mode === "cloudflare" && (
        <>
          <SettingsRow
            label={tr("machine.ingress.account")}
            description={tr("machine.ingress.account.default")}
          >
            <Control
              select
              input={form.input.accountId}
              label=""
              disabled={disabled}
              inputProps={{ "aria-label": tr("machine.ingress.account") }}
              triggerClassName="w-full sm:w-72"
              items={(accounts.data?.items ?? []).map((account) => ({
                value: account.id,
                label: account.name,
              }))}
            />
          </SettingsRow>
          <SettingsRow
            label={tr("machine.ingress.tunnelToken")}
            htmlFor={form.input.tunnelToken.props.id}
            description={
              props.ingress?.tunnelTokenSet
                ? tr("machine.ingress.tunnelToken.set")
                : undefined
            }
          >
            <div className="w-full sm:w-72">
              <Control
                input={form.input.tunnelToken}
                label=""
                password
                autoComplete="off"
                disabled={disabled}
              />
            </div>
          </SettingsRow>
          <SettingsRow
            label={tr("machine.ingress.replicas")}
            htmlFor={form.input.replicas.props.id}
          >
            {field(form.input.replicas)}
          </SettingsRow>
        </>
      )}
      {values.mode === "caddy" && (
        <>
          <SettingsRow
            label={tr("machine.ingress.acmeEmail")}
            htmlFor={form.input.acmeEmail.props.id}
          >
            {field(form.input.acmeEmail)}
          </SettingsRow>
          <SettingsRow
            label={tr("machine.ingress.httpPort")}
            htmlFor={form.input.httpPort.props.id}
          >
            {field(form.input.httpPort)}
          </SettingsRow>
          <SettingsRow
            label={tr("machine.ingress.httpsPort")}
            htmlFor={form.input.httpsPort.props.id}
          >
            {field(form.input.httpsPort)}
          </SettingsRow>
        </>
      )}
      {canEdit && (
        <SettingsRow label="">
          <Button
            type="button"
            loading={save.loading}
            onClick={() => void save.run()}
            data-testid="machine-ingress-save"
          >
            {tr("machine.ingress.save")}
          </Button>
        </SettingsRow>
      )}
      {props.ingress?.reported && (
        <SettingsRow label="" className="sm:block">
          <details>
            <summary className="text-muted-foreground cursor-pointer text-sm">
              {tr("machine.ingress.reported")}
            </summary>
            <pre className="bg-background mt-2 overflow-x-auto rounded-md border p-3 font-mono text-xs">
              {JSON.stringify(props.ingress.reported, null, 2)}
            </pre>
          </details>
        </SettingsRow>
      )}
    </SettingsSection>
  );
};

export default MachineIngressForm;
