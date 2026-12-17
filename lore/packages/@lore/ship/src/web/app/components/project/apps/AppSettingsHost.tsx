import { useToast, cn, textLinkUnderlineClassName } from "@alepha/ui";
import { Control } from "@alepha/ui/form";
import { SettingsRow, SettingsSection } from "@alepha/ui/settings";
import type {
  AccountController,
  ProjectMachineController,
} from "@lore/core/api";
import {
  capabilityOption,
  currentProjectAtom,
  type I18n,
  useRank,
} from "@lore/core/web";
import { z } from "alepha";
import { useClient, useQuery, useStore } from "alepha/react";
import { useForm, useFormState } from "alepha/react/form";
import { useI18n } from "alepha/react/i18n";
import { Link } from "alepha/react/router";

import type { AppController } from "../../../../../api/controllers/AppController.ts";
import { currentInstanceAtom } from "../../../atoms/currentInstanceAtom.ts";
import { currentInstancesAtom } from "../../../atoms/currentInstancesAtom.ts";

/**
 * The value the select carries for "no host".
 *
 * Not the empty string: Base UI reads that as "nothing selected" and shows the
 * placeholder instead of the row, so the option would be unpickable once an
 * host had been chosen.
 */
const CLEARED = "__none__";

/**
 * The prefix an account's value carries in the select (#Q4959): hosts and
 * accounts share one list, and their ids one namespace of uuids.
 */
const ACCOUNT = "account:";

/**
 * The prefix a machine's value carries in the select (#Q5091): a machine,
 * the TypeScript Bay, is a third kind of target in the same list.
 */
const MACHINE = "machine:";

/**
 * The select's value for where an instance deploys: its machine, its
 * account, or nothing.
 */
const valueOf = (instance?: { accountId?: string; machineId?: string }) =>
  instance?.machineId
    ? `${MACHINE}${instance.machineId}`
    : instance?.accountId
      ? `${ACCOUNT}${instance.accountId}`
      : CLEARED;

/**
 * The one field this row is. Required, so `Control` does not make it
 * deselectable: clearing has its own row in the list, and a re-press of the
 * chosen host must not silently post `null`.
 */
const hostFieldSchema = z.object({ hostId: z.text() });

/**
 * Where this deployed copy deploys to: a machine lent to the project, or an
 * account serving `deploy` there.
 *
 * **The target is per instance, never per app**: `docs` deploys to Cloudflare
 * and `bay` runs on a machine, and both are "production".
 *
 * With nothing to offer, the row says so in words and links to the page that
 * lends a machine. Offering an empty select would be a control that changes
 * nothing.
 */
const AppSettingsHost = () => {
  const { tr } = useI18n<I18n, "en">();
  const { can } = useRank();
  const toaster = useToast();
  const appApi = useClient<AppController>();
  const accountApi = useClient<AccountController>();
  const machineApi = useClient<ProjectMachineController>();

  const [project] = useStore(currentProjectAtom);
  const [instance, setInstance] = useStore(currentInstanceAtom);
  const [instances, setInstances] = useStore(currentInstancesAtom);

  const form = useForm({
    schema: hostFieldSchema,
    // ⚠️ Re-seeded from the ATOM, which `handler` writes on a successful save:
    // the field follows the server, and a refusal rolls back to what this
    // instance actually points at.
    initialValues: { hostId: valueOf(instance) },
    keepDirty: false,
    submitOnChange: true,
    handler: async (values) => {
      if (!project || !instance) return;
      const value = values.hostId;
      if (value === valueOf(instance)) return;
      const updated = await appApi.updateApp({
        params: {
          projectId: project.id,
          app: instance.app,
          env: instance.env,
        },
        // `null` clears it, which is a real operation: an instance that was
        // pointed at the wrong host has to be able to stop pointing anywhere.
        // Choosing an account clears the machine on the server, and a machine
        // the account (#Q4959).
        body:
          value === CLEARED
            ? { accountId: null, machineId: null }
            : value.startsWith(MACHINE)
              ? { machineId: value.slice(MACHINE.length) }
              : { accountId: value.slice(ACCOUNT.length) },
      });
      setInstance(updated);
      setInstances(
        (instances ?? []).map((it) => (it.id === updated.id ? updated : it)),
      );
      toaster.success(tr("app.settings.host.saved"));
    },
  });
  const { loading: busy } = useFormState(form, ["loading"]);

  // The accounts that can take a deploy here (#Q4959): a copy may deploy
  // through one instead of a host. A key without `account:read` reads none.
  const { data: accountData } = useQuery(
    {
      enabled: Boolean(project),
      key: ["project-deploy-accounts", project?.id],
      handler: async () => {
        if (!project) return undefined;
        return await accountApi
          .listAccounts({
            params: { projectId: project.id },
            query: { capability: "deploy" },
          })
          .catch(() => ({ items: [] }));
      },
    },
    [project?.id],
  );

  // The machines lent to the project (#Q5091), a key without
  // `machine:read` reading none.
  const { data: machineData } = useQuery(
    {
      enabled: Boolean(project),
      key: ["project-machines", project?.id],
      handler: async () => {
        if (!project) return undefined;
        return await machineApi
          .listMachines({ params: { projectId: project.id } })
          .catch(() => ({ items: [] }));
      },
    },
    [project?.id],
  );

  // Where the copy deploys to means nothing without Deploy (#Q3632).
  if (!project || !instance || !capabilityOption(project, "ship", "deploy")) {
    return null;
  }

  // A member of a stack takes its host from the stack environment, never
  // from this row (#Q2695): saying so is the whole row, since a picker here
  // would be a second place to choose it that nothing reads.
  if (instance.stack) {
    return (
      <SettingsSection
        id="host"
        title={tr("app.settings.host.title")}
        description={tr("app.settings.host.description")}
      >
        <SettingsRow
          label={tr("app.settings.host.label")}
          description={tr("app.settings.host.member", {
            args: [`${instance.stack.name}/${instance.stack.env}`],
          })}
        >
          <span data-testid="app-settings-host-member" className="text-sm">
            {`${instance.stack.name}/${instance.stack.env}`}
          </span>
        </SettingsRow>
      </SettingsSection>
    );
  }

  const isOwner = can("machine:lend");
  const accounts = (accountData?.items ?? []).filter(
    (account) => account.status !== "revoked",
  );
  const machines = machineData?.items ?? [];
  const none = accounts.length === 0 && !machines.length;

  return (
    <SettingsSection
      id="host"
      title={tr("app.settings.host.title")}
      description={tr("app.settings.host.description")}
    >
      <SettingsRow
        label={tr("app.settings.host.label")}
        description={
          none
            ? tr("app.settings.host.none")
            : tr("app.settings.host.rowDescription")
        }
      >
        {none ? (
          <Link
            className={cn(
              textLinkUnderlineClassName,
              "hover:text-foreground text-sm",
            )}
            href={`/${project.slug}/settings/machines`}
          >
            {tr("app.settings.host.manage")}
          </Link>
        ) : (
          <Control
            select
            input={form.input.hostId}
            label=""
            disabled={!isOwner || busy}
            triggerClassName="w-full sm:w-72"
            inputProps={{
              "aria-label": tr("app.settings.host.label"),
            }}
            items={[
              // Clearing is a real operation: an instance pointed at the
              // wrong host has to be able to stop pointing anywhere. A
              // sentinel rather than `""`, which Base UI reads as "no value"
              // and renders as the placeholder.
              {
                value: CLEARED,
                label: tr("app.settings.host.clear"),
              },
              ...accounts.map((account) => ({
                value: `${ACCOUNT}${account.id}`,
                label: tr("app.settings.host.account", {
                  args: [account.name],
                }),
              })),
              ...machines.map((machine) => ({
                value: `${MACHINE}${machine.id}`,
                label: tr("app.settings.host.machine", {
                  args: [
                    machine.label
                      ? `${machine.slug} (${machine.label})`
                      : machine.slug,
                  ],
                }),
              })),
            ]}
          />
        )}
      </SettingsRow>
    </SettingsSection>
  );
};

export default AppSettingsHost;
