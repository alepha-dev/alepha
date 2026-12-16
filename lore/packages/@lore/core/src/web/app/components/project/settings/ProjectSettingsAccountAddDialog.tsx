import {
  Button,
  Dialog,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  useToast,
} from "@alepha/ui";
import { Control } from "@alepha/ui/form";
import { z } from "alepha";
import { useAction, useClient, useInject } from "alepha/react";
import { useForm, useFormState, useFormValues } from "alepha/react/form";
import { useI18n } from "alepha/react/i18n";
import { Copy } from "lucide-react";

import type { AccountController } from "../../../../../api/controllers/AccountController.ts";
import type { ProjectGitHubController } from "../../../../../api/controllers/ProjectGitHubController.ts";
import { AccountProviderUiRegistry } from "../../../registries/AccountProviderUiRegistry.ts";
import type { I18n } from "../../../services/I18n.ts";

export interface ProjectSettingsAccountAddDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  projectId: number;
  /**
   * The provider the dialog opens on, when it is registered: the first
   * one otherwise.
   */
  provider?: string;
  /**
   * Called once the server took the account.
   */
  onAdded: () => void;
}

/**
 * Adds an account (#Q4961, epic #E206): its provider, its name, the
 * capabilities it serves, what its provider asks for (a Cloudflare account
 * id, a Claude kind) and the secret in a password field, sent once and
 * never shown again: no read answers it.
 *
 * ⚠️ The secret field is `password` with `autoComplete="off"`: a password
 * manager offering to save a deploy token under Lore is the leak. The page
 * mounts this dialog only while it is open, so the typed secret goes with
 * it when it closes. Under the form, the `lore account create` line that
 * adds the same account without pasting the secret into a browser.
 *
 * A provider added through its forge's install flow (GitHub, #Q4972) takes
 * no secret: the dialog offers the App's install button instead, and
 * GitHub's answer creates one account per installation the member reaches.
 */
const ProjectSettingsAccountAddDialog = (
  props: ProjectSettingsAccountAddDialogProps,
) => {
  const { tr } = useI18n<I18n, "en">();
  const toaster = useToast();
  const api = useClient<AccountController>();
  const github = useClient<ProjectGitHubController>();
  const providers = useInject(AccountProviderUiRegistry).all();
  const first =
    providers.find((it) => it.provider === props.provider) ?? providers[0];

  const form = useForm({
    schema: z.object({
      provider: z.string().min(1).max(32),
      name: z.string().trim().min(1).max(64),
      kind: z.string().max(32).optional(),
      accountId: z.string().trim().max(64).optional(),
      // Under 256, or `Control` draws a textarea for one line.
      baseUrl: z.string().trim().max(255).optional(),
      tokenScope: z.string().max(16).optional(),
      capabilities: z.array(z.string()),
      // No `max` here: a `maxLength` past 256 makes `Control` a textarea,
      // which would show the secret. The server caps it at 4096.
      secret: z.string().trim().min(16),
    }),
    initialValues: {
      provider: first?.provider ?? "",
      name: "",
      kind: first?.kinds?.[0],
      accountId: "",
      baseUrl: "",
      tokenScope: "project",
      capabilities: [...(first?.capabilities ?? [])],
      secret: "",
    },
    // A provider brings its own kinds and capabilities. `form` is read
    // when a field changes, long after it is assigned.
    onChange: (key, value) => {
      if (key !== "provider") return;
      const chosen = providers.find((it) => it.provider === value);
      form.input.kind.set(chosen?.kinds?.[0]);
      form.input.capabilities.set([...(chosen?.capabilities ?? [])]);
    },
    handler: async (values) => {
      const provider = providers.find((it) => it.provider === values.provider);
      const config = {
        ...provider?.configOf?.(values),
        ...(provider?.kinds && values.kind ? { kind: values.kind } : {}),
      };
      await api.createAccount({
        params: { projectId: props.projectId },
        body: {
          name: values.name.trim(),
          provider: values.provider,
          capabilities: values.capabilities,
          ...(Object.keys(config).length ? { config } : {}),
          secret: values.secret.trim(),
        },
      });
      toaster.success(tr("accounts.toast.added"));
      props.onAdded();
      props.onOpenChange(false);
    },
  });
  const install = useAction<[installed?: boolean], void>(
    {
      handler: async (_context, installed) => {
        const link = await github.getProjectGitHubAccountInstallLink({
          params: { projectId: props.projectId },
        });
        window.location.assign(
          installed && link.authorizeUrl ? link.authorizeUrl : link.url,
        );
      },
    },
    [github, props.projectId],
  );
  const state = useFormState(form);
  const values = useFormValues(form) as {
    provider?: string;
    name?: string;
    kind?: string;
    accountId?: string;
    capabilities?: string[];
    secret?: string;
  };
  const provider =
    providers.find((it) => it.provider === values.provider) ?? first;
  const kind =
    provider?.kinds && provider.kinds.includes(values.kind ?? "")
      ? values.kind
      : provider?.kinds?.[0];
  const secretKey = kind ?? provider?.provider ?? "";
  const capabilities = (values.capabilities ?? []).filter((it) =>
    provider?.capabilities.includes(it),
  );
  const name = values.name?.trim() || "<name>";
  const command = [
    `lore account create "${name}" --provider ${provider?.provider ?? ""}`,
    ...(kind && (provider?.kinds?.length ?? 0) > 1 ? [`--kind ${kind}`] : []),
    ...(provider?.cliFlags ? [provider.cliFlags(values)] : []),
    ...(capabilities.length
      ? [`--capabilities ${capabilities.join(",")}`]
      : []),
  ]
    .filter(Boolean)
    .join(" ");
  const ready =
    (values.name?.trim().length ?? 0) > 0 &&
    (values.secret?.trim().length ?? 0) >= 16 &&
    capabilities.length > 0;

  return (
    <Dialog
      open={props.open}
      onOpenChange={(next) => {
        if (state.loading) return;
        props.onOpenChange(next);
      }}
    >
      <DialogContent className="sm:max-w-lg" data-testid="account-add-dialog">
        <DialogHeader>
          <DialogTitle>{tr("accounts.addDialog.title")}</DialogTitle>
        </DialogHeader>
        <form {...form.props} className="flex flex-col gap-4">
          <Control
            segmented
            input={form.input.provider}
            label={tr("accounts.table.provider")}
            disabled={state.loading || install.loading}
            items={providers.map((it) => ({
              value: it.provider,
              label: tr(it.labelKey as never),
            }))}
          />
          {provider?.install ? (
            <>
              <p
                className="text-muted-foreground text-sm"
                data-testid="account-add-github"
              >
                {tr("accounts.github.install.hint")}
              </p>
              <DialogFooter>
                <Button
                  type="button"
                  variant="outlined"
                  disabled={install.loading}
                  onClick={() => install.run(true)}
                  data-testid="account-add-github-installed"
                >
                  {tr("project.github.installed")}
                </Button>
                <Button
                  type="button"
                  loading={install.loading}
                  onClick={() => install.run()}
                  data-testid="account-add-github-install"
                >
                  {tr("accounts.github.install")}
                </Button>
              </DialogFooter>
            </>
          ) : (
            <>
              <Control
                input={form.input.name}
                label={tr("accounts.table.name")}
                disabled={state.loading}
                inputProps={{ "data-testid": "account-add-name" }}
              />
              {(provider?.kinds?.length ?? 0) > 1 && (
                <Control
                  segmented
                  input={form.input.kind}
                  label={tr("accounts.table.kind")}
                  disabled={state.loading}
                  items={(provider?.kinds ?? []).map((value) => ({
                    value,
                    label: tr(`accounts.kind.${value}` as never),
                  }))}
                />
              )}
              {(provider?.capabilities.length ?? 0) > 1 && (
                <Control
                  checkboxes
                  input={form.input.capabilities}
                  label={tr("accounts.table.capabilities")}
                  disabled={state.loading}
                  items={(provider?.capabilities ?? []).map((value) => ({
                    value,
                    label: tr(`accounts.capability.${value}` as never),
                  }))}
                />
              )}
              {provider?.ConfigFields && (
                <provider.ConfigFields
                  form={form}
                  busy={state.loading}
                  capabilities={capabilities}
                />
              )}
              <Control
                input={form.input.secret}
                password
                autoComplete="off"
                label={tr(`accounts.addDialog.secret.${secretKey}` as never)}
                description={tr(
                  `accounts.addDialog.hint.${secretKey}` as never,
                )}
                disabled={state.loading}
                inputProps={{ "data-testid": "account-add-secret" }}
              />
              <div className="flex flex-col gap-1.5">
                <span className="text-muted-foreground text-xs">
                  {tr("accounts.addDialog.cli")}
                </span>
                <div className="bg-background flex items-center gap-2 rounded-md border px-3 py-2">
                  <code
                    className="min-w-0 flex-1 truncate font-mono text-xs"
                    data-testid="account-add-command"
                  >
                    {command}
                  </code>
                  <Button
                    type="button"
                    variant="minimal"
                    intent="none"
                    size="icon-sm"
                    aria-label={tr("accounts.addDialog.copy")}
                    title={tr("accounts.addDialog.copy")}
                    onClick={async () => {
                      // Toasted once the write resolved: `writeText` rejects
                      // on an insecure context.
                      try {
                        await navigator.clipboard.writeText(command);
                        toaster.success(tr("accounts.addDialog.copied"));
                      } catch (error) {
                        toaster.error(
                          error instanceof Error
                            ? error.message
                            : String(error),
                        );
                      }
                    }}
                  >
                    <Copy className="size-3.5" />
                  </Button>
                </div>
              </div>
              <DialogFooter>
                <Button
                  type="button"
                  variant="outlined"
                  disabled={state.loading}
                  onClick={() => props.onOpenChange(false)}
                >
                  {tr("accounts.cancel")}
                </Button>
                <Button
                  type="submit"
                  disabled={!ready}
                  loading={state.loading}
                  data-testid="account-add-submit"
                >
                  {tr("accounts.addDialog.submit")}
                </Button>
              </DialogFooter>
            </>
          )}
        </form>
      </DialogContent>
    </Dialog>
  );
};

export default ProjectSettingsAccountAddDialog;
