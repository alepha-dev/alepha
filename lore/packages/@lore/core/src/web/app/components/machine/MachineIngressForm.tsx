import { Button, Card, CardContent, useToast } from "@alepha/ui";
import { Control } from "@alepha/ui/form";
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
 * The ingress form of a machine's Settings (#Q5091, #Q5213): the mode, a
 * select, and the fields that mode reads. A token is never shown back; the field says when one is held.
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
  return (
    <>
      <Card>
        <CardContent className="flex flex-col gap-3">
          <h3 className="text-sm font-semibold">
            {tr("machine.settings.ingress")}
          </h3>
          <Control
            select
            input={form.input.mode}
            inputProps={{ "data-testid": "machine-ingress-mode" }}
            label={tr("machine.ingress.mode")}
            disabled={!canEdit || save.loading}
            items={(["cloudflare", "caddy", "none"] as const).map((mode) => ({
              value: mode,
              label: tr(`machine.ingress.mode.${mode}`),
            }))}
          />
          {values.mode === "cloudflare" && (
            <>
              <Control
                select
                input={form.input.accountId}
                label={tr("machine.ingress.account")}
                description={tr("machine.ingress.account.default")}
                disabled={!canEdit || save.loading}
                items={(accounts.data?.items ?? []).map((account) => ({
                  value: account.id,
                  label: account.name,
                }))}
              />
              <Control
                input={form.input.tunnelToken}
                label={tr("machine.ingress.tunnelToken")}
                description={
                  props.ingress?.tunnelTokenSet
                    ? tr("machine.ingress.tunnelToken.set")
                    : undefined
                }
                password
                autoComplete="off"
                disabled={!canEdit || save.loading}
              />
              <Control
                input={form.input.replicas}
                label={tr("machine.ingress.replicas")}
                disabled={!canEdit || save.loading}
              />
            </>
          )}
          {values.mode === "caddy" && (
            <>
              <Control
                input={form.input.acmeEmail}
                label={tr("machine.ingress.acmeEmail")}
                disabled={!canEdit || save.loading}
              />
              <Control
                input={form.input.httpPort}
                label={tr("machine.ingress.httpPort")}
                disabled={!canEdit || save.loading}
              />
              <Control
                input={form.input.httpsPort}
                label={tr("machine.ingress.httpsPort")}
                disabled={!canEdit || save.loading}
              />
            </>
          )}
          {canEdit ? (
            <div>
              <Button
                type="button"
                loading={save.loading}
                onClick={() => void save.run()}
                data-testid="machine-ingress-save"
              >
                {tr("machine.ingress.save")}
              </Button>
            </div>
          ) : (
            <p className="text-muted-foreground text-xs">
              {tr("machine.readOnly")}
            </p>
          )}
        </CardContent>
      </Card>
    </>
  );
};

export default MachineIngressForm;
