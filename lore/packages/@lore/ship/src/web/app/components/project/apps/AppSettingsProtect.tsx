import { Button, Input, useDialog, useToast } from "@alepha/ui";
import { SettingsRow, SettingsSection } from "@alepha/ui/settings";
import {
  capabilityOption,
  currentProjectAtom,
  type I18n,
  useRank,
} from "@lore/core/web";
import { useAction, useClient, useStore } from "alepha/react";
import { useI18n } from "alepha/react/i18n";
import { Eye, Lock, LockOpen, RotateCw } from "lucide-react";
import { useState } from "react";

import type { AppController } from "../../../../../api/controllers/AppController.ts";
import { currentInstanceAtom } from "../../../atoms/currentInstanceAtom.ts";
import { currentInstancesAtom } from "../../../atoms/currentInstancesAtom.ts";
import AppProtectCredentialDialog, {
  type AppProtectCredential,
} from "./AppProtectCredentialDialog.tsx";

/**
 * Protect the app (#Q4615): a username and a password that put the whole
 * copy behind HTTP basic auth, through the framework's site gate.
 *
 * A feature of its own, per copy, independent of persona sign-in. The
 * credential is two Lore-managed rows of the copy's environment, and a change
 * redeploys the copy on its own about a minute later (#Q4603), so the page
 * has no deploy control of its own (#Q4795). There is no rotation button
 * either: a new password is Remove, then Protect again. A generated password
 * opens in a dialog, the one Show password opens for `app:manage`. On
 * Cloudflare the gate covers what the worker serves, and the section says
 * which files stay public.
 *
 * A redeploy Lore owed and could not queue (a snapshot over its cap, a
 * persona whose role the copy does not run) is said here too, with its
 * reason and a Try again (#Q4796): the toast above promised the redeploy,
 * and the persona page was the only other place that told it was blocked.
 */
const AppSettingsProtect = () => {
  const { tr } = useI18n<I18n, "en">();
  const { can } = useRank();
  const toaster = useToast();
  const dialog = useDialog();
  const appApi = useClient<AppController>();
  const [project] = useStore(currentProjectAtom);
  const [instance, setInstance] = useStore(currentInstanceAtom);
  const [instances, setInstances] = useStore(currentInstancesAtom);
  const [username, setUsername] = useState("");
  const [password, setPassword] = useState("");
  const [shown, setShown] = useState<AppProtectCredential | undefined>();

  const pair = () => ({
    projectId: project?.id as number,
    app: instance?.app as string,
    env: instance?.env as string,
  });

  const refresh = async () => {
    const updated = await appApi.getApp({ params: pair() });
    setInstance(updated);
    setInstances(
      (instances ?? []).map((it) => (it.id === updated.id ? updated : it)),
    );
  };

  const protect = useAction<[], void>(
    {
      handler: async () => {
        const name = username.trim();
        const made = await appApi.protectApp({
          params: pair(),
          body: {
            ...(name ? { username: name } : {}),
            ...(password ? { password } : {}),
          },
        });
        setPassword("");
        if (made.generated) {
          setShown({ username: made.username, password: made.password });
        }
        await refresh();
        // A copy never deployed is not redeployed: its first deploy
        // carries the gate (`AppRedeployService.runOne`).
        toaster.success(
          tr(
            instance?.deployed
              ? "app.settings.protect.saved"
              : "app.settings.protect.savedFirstDeploy",
          ),
        );
      },
    },
    [username, password, project?.id, instance?.id],
  );

  const unprotect = useAction<[], void>(
    {
      handler: async () => {
        const ok = await dialog.confirm({
          title: tr("app.settings.protect.off.title"),
          description: tr(
            instance?.deployed
              ? "app.settings.protect.off.description"
              : "app.settings.protect.off.descriptionFirstDeploy",
          ),
          confirmLabel: tr("app.settings.protect.off.action"),
          destructive: true,
        });
        if (!ok) return;
        await appApi.unprotectApp({ params: pair() });
        await refresh();
        toaster.success(
          tr(
            instance?.deployed
              ? "app.settings.protect.removed"
              : "app.settings.protect.removedFirstDeploy",
          ),
        );
      },
    },
    [project?.id, instance?.id],
  );

  const retry = useAction<[], void>(
    {
      handler: async () => {
        await appApi.redeployApp({
          params: pair(),
          body: { reason: instance?.redeployReason || "environment changed" },
        });
        await refresh();
        toaster.success(tr("app.settings.redeployBlocked.queued"));
      },
    },
    [project?.id, instance?.id, instance?.redeployReason],
  );

  const reveal = useAction<[], void>(
    {
      handler: async () => {
        const gate = await appApi.getAppProtection({ params: pair() });
        if (gate.protected && gate.password) {
          setShown({ username: gate.username ?? "", password: gate.password });
        }
      },
    },
    [project?.id, instance?.id],
  );

  if (!project || !instance || !capabilityOption(project, "ship", "deploy")) {
    return null;
  }

  const canManage = can("app:manage");
  const busy =
    protect.loading || unprotect.loading || reveal.loading || retry.loading;
  const gate = instance.siteGate;

  return (
    <>
      <AppProtectCredentialDialog
        credential={shown}
        onClose={() => setShown(undefined)}
      />
      <SettingsSection
        id="protect"
        title={tr("app.settings.protect.title")}
        description={[
          tr("app.settings.protect.description"),
          // Persona tickets exist only where personas do (#Q4868).
          ...(capabilityOption(project, "plan", "requirements")
            ? [tr("app.settings.protect.personas")]
            : []),
          ...(instance.account?.provider === "cloudflare"
            ? [tr("app.settings.protect.cloudflare")]
            : []),
        ].join(" ")}
      >
        {gate ? (
          <SettingsRow
            label={tr("app.settings.protect.on")}
            description={tr("app.settings.protect.onAs", {
              args: [gate.username ?? "?"],
            })}
          >
            <div className="flex flex-wrap justify-end gap-2">
              <Button
                size="sm"
                variant="outlined"
                disabled={!canManage || busy}
                loading={reveal.loading}
                onClick={() => void reveal.run()}
              >
                <Eye className="size-4" />
                {tr("app.settings.protect.reveal")}
              </Button>
              <Button
                size="sm"
                variant="outlined"
                intent="danger"
                disabled={!canManage || busy}
                loading={unprotect.loading}
                onClick={() => void unprotect.run()}
              >
                <LockOpen className="size-4" />
                {tr("app.settings.protect.off.action")}
              </Button>
            </div>
          </SettingsRow>
        ) : (
          <SettingsRow
            label={tr("app.settings.protect.label")}
            description={tr("app.settings.protect.help")}
          >
            <div className="flex w-full flex-col gap-2 sm:w-72">
              <Input
                value={username}
                placeholder={project.slug}
                aria-label={tr("app.settings.protect.username")}
                disabled={!canManage || busy}
                onChange={(event) => setUsername(event.currentTarget.value)}
              />
              <Input
                type="password"
                value={password}
                placeholder={tr("app.settings.protect.passwordPlaceholder")}
                aria-label={tr("app.settings.protect.password")}
                disabled={!canManage || busy}
                onChange={(event) => setPassword(event.currentTarget.value)}
              />
              <Button
                size="sm"
                disabled={
                  !canManage ||
                  busy ||
                  (password.length > 0 && password.length < 12)
                }
                loading={protect.loading}
                onClick={() => void protect.run()}
              >
                <Lock className="size-4" />
                {tr("app.settings.protect.action")}
              </Button>
            </div>
          </SettingsRow>
        )}
        {instance.redeployError ? (
          <div className="px-4 pb-3">
            <div
              role="alert"
              data-testid="app-settings-redeploy-blocked"
              className="border-warning/40 bg-warning/10 flex flex-col gap-2 rounded-md border px-3 py-2 text-sm sm:flex-row sm:items-start sm:justify-between"
            >
              <div className="min-w-0">
                <p className="font-medium">
                  {tr("app.settings.redeployBlocked.title")}
                </p>
                <p className="text-muted-foreground">
                  {tr("app.settings.redeployBlocked.description")}
                </p>
                <p className="mt-1 break-words">{instance.redeployError}</p>
              </div>
              <Button
                size="sm"
                variant="outlined"
                className="shrink-0"
                disabled={!can("deploy:manage") || busy}
                loading={retry.loading}
                onClick={() => void retry.run()}
              >
                <RotateCw className="size-4" />
                {tr("app.settings.redeployBlocked.retry")}
              </Button>
            </div>
          </div>
        ) : null}
      </SettingsSection>
    </>
  );
};

export default AppSettingsProtect;
