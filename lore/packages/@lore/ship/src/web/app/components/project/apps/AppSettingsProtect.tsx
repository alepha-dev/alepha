import { Button, Input, useDialog, useToast } from "@alepha/ui";
import { SettingsRow, SettingsSection } from "@alepha/ui/settings";
import {
  capabilityOption,
  currentProjectAtom,
  type I18n,
  TokenReveal,
  useRank,
} from "@lore/core/web";
import { useAction, useClient, useStore } from "alepha/react";
import { useI18n } from "alepha/react/i18n";
import { Eye, Lock, LockOpen, RefreshCw, Rocket } from "lucide-react";
import { useState } from "react";

import type { AppController } from "../../../../../api/controllers/AppController.ts";
import { currentInstanceAtom } from "../../../atoms/currentInstanceAtom.ts";
import { currentInstancesAtom } from "../../../atoms/currentInstancesAtom.ts";

/**
 * Protect the app (#Q4615): a username and a password that put the whole
 * copy behind HTTP basic auth, through the framework's site gate.
 *
 * A feature of its own, per copy, independent of persona sign-in. The
 * credential is two Lore-managed rows of the copy's environment, so it takes
 * effect at the next deploy; "Redeploy now" queues an ordinary deploy of the
 * build the copy runs. A generated password is shown once; it is revealed
 * again only to `app:manage`. On Cloudflare the gate covers what the worker
 * serves, and the page says which files stay public.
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
  const [shown, setShown] = useState<string | undefined>();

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

  // `keep`: a new password for the username the copy already has.
  const protect = useAction<[keep?: string], void>(
    {
      handler: async (_ctx, keep) => {
        const name = keep ?? username.trim();
        const made = await appApi.protectApp({
          params: pair(),
          body: {
            ...(name ? { username: name } : {}),
            ...(password && keep === undefined ? { password } : {}),
          },
        });
        setPassword("");
        if (made.generated) setShown(`${made.username}:${made.password}`);
        await refresh();
        toaster.success(tr("app.settings.protect.saved"));
      },
    },
    [username, password, project?.id, instance?.id],
  );

  const unprotect = useAction<[], void>(
    {
      handler: async () => {
        const ok = await dialog.confirm({
          title: tr("app.settings.protect.off.title"),
          description: tr("app.settings.protect.off.description"),
          confirmLabel: tr("app.settings.protect.off.action"),
          destructive: true,
        });
        if (!ok) return;
        await appApi.unprotectApp({ params: pair() });
        await refresh();
        toaster.success(tr("app.settings.protect.removed"));
      },
    },
    [project?.id, instance?.id],
  );

  const reveal = useAction<[], void>(
    {
      handler: async () => {
        const gate = await appApi.getAppProtection({ params: pair() });
        if (gate.protected && gate.password) {
          setShown(`${gate.username ?? ""}:${gate.password}`);
        }
      },
    },
    [project?.id, instance?.id],
  );

  const redeploy = useAction<[], void>(
    {
      handler: async () => {
        await appApi.redeployApp({
          params: pair(),
          body: { reason: "protection changed" },
        });
        toaster.success(tr("app.settings.protect.redeployed"));
      },
    },
    [project?.id, instance?.id],
  );

  if (!project || !instance || !capabilityOption(project, "ship", "deploy")) {
    return null;
  }

  const canManage = can("app:manage");
  const busy =
    protect.loading || unprotect.loading || reveal.loading || redeploy.loading;
  const gate = instance.siteGate;

  return (
    <>
      {shown ? (
        <TokenReveal
          token={shown}
          title={tr("app.settings.protect.reveal.title")}
          copyLabel={tr("app.settings.protect.reveal.copy")}
          doneLabel={tr("app.settings.protect.reveal.done")}
          copiedMessage={tr("app.settings.protect.reveal.copied")}
          onDismiss={() => setShown(undefined)}
        />
      ) : null}
      <SettingsSection
        id="protect"
        title={tr("app.settings.protect.title")}
        description={tr("app.settings.protect.description")}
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
                disabled={!canManage || busy}
                loading={protect.loading}
                onClick={() => void protect.run(gate.username ?? "")}
              >
                <RefreshCw className="size-4" />
                {tr("app.settings.protect.regenerate")}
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
        <SettingsRow
          label={tr("app.settings.protect.nextDeploy")}
          description={
            instance.host?.type === "cloudflare"
              ? `${tr("app.settings.protect.nextDeploy.help")} ${tr("app.settings.protect.cloudflare")}`
              : tr("app.settings.protect.nextDeploy.help")
          }
        >
          <Button
            size="sm"
            variant="outlined"
            disabled={!can("deploy:manage") || busy || !instance.deployed}
            loading={redeploy.loading}
            onClick={() => void redeploy.run()}
          >
            <Rocket className="size-4" />
            {tr("app.settings.protect.redeploy")}
          </Button>
        </SettingsRow>
      </SettingsSection>
    </>
  );
};

export default AppSettingsProtect;
