import {
  Badge,
  Button,
  Card,
  CardContent,
  useDialog,
  useToast,
} from "@alepha/ui";
import { AccountPage } from "@alepha/ui/account";
import { ControlSelect } from "@alepha/ui/form";
import type { HostController } from "@lore/core/api";
import {
  currentHostAtom,
  hostErrorMessage,
  type I18n,
  useBayInventory,
} from "@lore/core/web";
import { z } from "alepha";
import { useAction, useClient, useQuery, useStore } from "alepha/react";
import { useForm, useFormState } from "alepha/react/form";
import { useI18n } from "alepha/react/i18n";
import { DoorClosed, DoorOpen, KeyRound, RefreshCw } from "lucide-react";
import { useState } from "react";

import type { HostFrontDoorController } from "../../../../api/controllers/HostFrontDoorController.ts";

/**
 * A host's front door (#E200, #Q4861): turning it on with the Cloudflare
 * host whose token it uses, the tunnel as the machine reports it, its public
 * ports, and each domain Lore deploys there with its state, adopted or not.
 *
 * ⚠️ **Domains come from Lore, never from the machine.** The list is what
 * Lore deploys to the host (`getHostFrontDoor`); a domain only the machine
 * serves is listed apart as unknown, and blocks closing the public ports.
 *
 * Every write is `host:update` in the home project: a reader sees the state
 * and no button.
 */
const BayFrontDoor = () => {
  const { tr } = useI18n<I18n, "en">();
  const toaster = useToast();
  const dialog = useDialog();
  const hostApi = useClient<HostController>();
  const api = useClient<HostFrontDoorController>();
  const { data: inventory, refetch: refetchInventory } = useBayInventory();
  const [host, setHost] = useStore(currentHostAtom);
  const [error, setError] = useState<string>();
  const canUpdate = !!host?.can.includes("host:update");
  const on = host?.frontDoor === "cloudflare";

  const status = useQuery(
    {
      enabled: Boolean(host && on),
      key: ["front-door", host?.id, host?.frontDoorDomains?.join(",")],
      handler: async () =>
        host
          ? api.getHostFrontDoor({ params: { hostId: host.id } })
          : undefined,
    },
    [host?.id, on, host?.frontDoorDomains?.join(",")],
  );

  const cloudflareHosts = useQuery(
    {
      enabled: Boolean(host && !on && canUpdate),
      key: ["cloudflare-hosts"],
      handler: async () =>
        (await hostApi.listMyHosts({})).items.filter(
          (item) => item.type === "cloudflare",
        ),
    },
    [host?.id, on, canUpdate],
  );

  const form = useForm(
    {
      schema: z.object({ cloudflareHostId: z.string() }),
      handler: async ({ cloudflareHostId }) => {
        if (!host) return;
        await act(() =>
          api.enableHostFrontDoor({
            params: { hostId: host.id },
            body: { cloudflareHostId },
          }),
        );
      },
    },
    [host?.id],
  );

  /**
   * Runs one write, keeps its refusal on screen, and takes the new host.
   */
  const act = async (call: () => Promise<unknown>, done?: string) => {
    if (!host) return;
    setError(undefined);
    try {
      const updated = await call();
      if (updated && typeof updated === "object" && "id" in updated) {
        setHost({ ...host, ...(updated as typeof host) });
      }
      await Promise.all([status.refetch(), refetchInventory()]);
      if (done) toaster.success(done);
    } catch (failure) {
      setError(hostErrorMessage(failure));
    }
  };

  const write = useAction<[() => Promise<unknown>, string | undefined], void>(
    { handler: async (_context, call, done) => act(call, done) },
    [host, status, refetchInventory],
  );
  const { loading: submitting } = useFormState(form, ["loading"]);
  const busy = write.loading || !!submitting;

  if (!host) {
    return null;
  }
  const params = { params: { hostId: host.id } };
  const tunnel = inventory?.inventory?.machine.frontDoor;
  const connected = (tunnel?.connections ?? 0) > 0;
  const closed = host.publicListeners === "closed";

  const confirm = async (title: string, description: string) =>
    dialog.confirm({ title, description, destructive: true });

  return (
    <AccountPage variant="form" className="max-w-5xl gap-4">
      <Card data-testid="front-door">
        <CardContent className="flex flex-col gap-4">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h2 className="flex items-center gap-2 text-lg font-semibold">
              {tr("bay.frontDoor.title")}
              <Badge variant="tint" tone={on ? "success" : "neutral"}>
                {on ? "Cloudflare" : tr("bay.frontDoor.none")}
              </Badge>
            </h2>
            {on && canUpdate && (
              <div className="flex flex-wrap gap-2">
                <Button
                  variant="outlined"
                  size="sm"
                  disabled={busy}
                  onClick={() =>
                    void write.run(
                      () => api.syncHostFrontDoor(params),
                      String(tr("bay.frontDoor.synced")),
                    )
                  }
                  data-testid="front-door-sync"
                >
                  <RefreshCw className="size-4" />
                  {tr("bay.frontDoor.sync")}
                </Button>
                <Button
                  variant="outlined"
                  size="sm"
                  disabled={busy}
                  onClick={async () => {
                    if (
                      await confirm(
                        String(tr("bay.frontDoor.rotate")),
                        String(tr("bay.frontDoor.rotate.description")),
                      )
                    ) {
                      await write.run(
                        () => api.rotateHostFrontDoor(params),
                        String(tr("bay.frontDoor.rotated")),
                      );
                    }
                  }}
                  data-testid="front-door-rotate"
                >
                  <KeyRound className="size-4" />
                  {tr("bay.frontDoor.rotate")}
                </Button>
                <Button
                  variant="outlined"
                  intent="danger"
                  size="sm"
                  disabled={busy}
                  onClick={async () => {
                    if (
                      await confirm(
                        String(tr("bay.frontDoor.disable")),
                        String(tr("bay.frontDoor.disable.description")),
                      )
                    ) {
                      await write.run(
                        () => api.disableHostFrontDoor(params),
                        undefined,
                      );
                    }
                  }}
                  data-testid="front-door-disable"
                >
                  {tr("bay.frontDoor.disable")}
                </Button>
              </div>
            )}
          </div>

          {!on && canUpdate && (
            <form
              {...form.props}
              className="flex flex-wrap items-end gap-2"
              data-testid="front-door-enable"
            >
              <div className="min-w-64">
                <ControlSelect
                  input={form.input.cloudflareHostId}
                  label={String(tr("bay.frontDoor.cloudflareHost"))}
                  items={(cloudflareHosts.data ?? []).map((item) => ({
                    value: item.id,
                    label: item.slug,
                  }))}
                />
              </div>
              <Button type="submit" size="sm" loading={!!submitting}>
                {tr("bay.frontDoor.enable")}
              </Button>
            </form>
          )}

          {(host.frontDoorError || error) && (
            <span
              className="text-danger-text text-sm"
              data-testid="front-door-error"
            >
              {error ?? host.frontDoorError}
            </span>
          )}

          {on && (
            <dl className="grid grid-cols-2 gap-x-6 gap-y-3 text-sm sm:grid-cols-4">
              <Fact
                label={tr("bay.frontDoor.replicas")}
                value={
                  tunnel?.replicas === undefined
                    ? undefined
                    : `${tunnel.replicasReady ?? 0} / ${tunnel.replicas}`
                }
              />
              <Fact
                label={tr("bay.frontDoor.connections")}
                value={tunnel?.connections?.toString()}
              />
              <Fact
                label={tr("bay.frontDoor.token")}
                value={String(
                  host.tunnelTokenAckAt
                    ? tr("bay.frontDoor.token.acknowledged")
                    : tr("bay.frontDoor.token.waiting"),
                )}
              />
              <Fact
                label={tr("bay.frontDoor.lastError")}
                value={tunnel?.lastError}
              />
            </dl>
          )}
        </CardContent>
      </Card>

      {on && (
        <Card data-testid="front-door-ports">
          <CardContent className="flex flex-wrap items-center justify-between gap-3">
            <div className="flex flex-col gap-1">
              <h3 className="flex items-center gap-2 text-sm font-semibold">
                {closed ? (
                  <DoorClosed className="size-4" />
                ) : (
                  <DoorOpen className="size-4" />
                )}
                {tr("bay.frontDoor.ports")}
                <Badge variant="tint" tone={closed ? "success" : "warning"}>
                  {closed
                    ? tr("bay.frontDoor.ports.closed")
                    : tr("bay.frontDoor.ports.open")}
                </Badge>
              </h3>
              {!closed && (
                <span className="text-muted-foreground text-xs">
                  {tr("bay.frontDoor.ports.exposed")}
                </span>
              )}
            </div>
            {canUpdate &&
              (closed ? (
                <Button
                  variant="outlined"
                  size="sm"
                  disabled={busy}
                  onClick={() =>
                    void write.run(
                      () =>
                        api.setHostPublicListeners({
                          ...params,
                          body: { state: "open" },
                        }),
                      undefined,
                    )
                  }
                  data-testid="front-door-reopen"
                >
                  {tr("bay.frontDoor.ports.reopen")}
                </Button>
              ) : (
                <Button
                  size="sm"
                  disabled={busy || !status.data?.closeProposed}
                  onClick={async () => {
                    if (
                      await confirm(
                        String(tr("bay.frontDoor.ports.close")),
                        String(tr("bay.frontDoor.ports.close.description")),
                      )
                    ) {
                      await write.run(
                        () =>
                          api.setHostPublicListeners({
                            ...params,
                            body: { state: "closed" },
                          }),
                        undefined,
                      );
                    }
                  }}
                  data-testid="front-door-close"
                >
                  {tr("bay.frontDoor.ports.close")}
                </Button>
              ))}
          </CardContent>
        </Card>
      )}

      {on && status.data && (
        <Card data-testid="front-door-domains">
          <CardContent className="flex flex-col gap-2">
            <h3 className="text-sm font-semibold">
              {tr("bay.frontDoor.domains")}
            </h3>
            {status.data.served.length === 0 &&
              status.data.unknown.length === 0 && (
                <span className="text-muted-foreground text-sm">
                  {tr("bay.frontDoor.domains.none")}
                </span>
              )}
            <ul className="flex flex-col divide-y text-sm">
              {status.data.served.map((domain) => {
                const adopted = status.data!.adopted.includes(domain);
                const was = status.data!.replaced.find(
                  (row) => row.hostname === domain,
                );
                return (
                  <li
                    key={domain}
                    className="flex flex-wrap items-center justify-between gap-2 py-2"
                    data-testid="front-door-domain"
                    data-domain={domain}
                  >
                    <span className="flex items-center gap-2">
                      <span className="font-mono">{domain}</span>
                      <Badge
                        variant="tint"
                        tone={
                          adopted
                            ? "success"
                            : connected
                              ? "neutral"
                              : "warning"
                        }
                      >
                        {adopted
                          ? tr("bay.frontDoor.domain.adopted")
                          : connected
                            ? tr("bay.frontDoor.domain.unadopted")
                            : tr("bay.frontDoor.domain.waiting")}
                      </Badge>
                      {adopted && was && (
                        <span
                          className="text-muted-foreground text-xs"
                          data-testid="front-door-replaced"
                        >
                          {tr("bay.frontDoor.domain.before", {
                            args: [was.was],
                          })}
                        </span>
                      )}
                    </span>
                    {canUpdate &&
                      (adopted ? (
                        <Button
                          variant="outlined"
                          size="sm"
                          disabled={busy}
                          onClick={async () => {
                            if (
                              await confirm(
                                String(
                                  tr("bay.frontDoor.domain.release.title", {
                                    args: [domain],
                                  }),
                                ),
                                String(
                                  tr(
                                    "bay.frontDoor.domain.release.description",
                                  ),
                                ),
                              )
                            ) {
                              await write.run(
                                () =>
                                  api.releaseHostFrontDoorDomain({
                                    params: {
                                      hostId: host.id,
                                      hostname: domain,
                                    },
                                  }),
                                undefined,
                              );
                            }
                          }}
                          data-testid="front-door-release"
                        >
                          {tr("bay.frontDoor.domain.release")}
                        </Button>
                      ) : (
                        <Button
                          size="sm"
                          disabled={busy || !connected}
                          onClick={() =>
                            void write.run(
                              () =>
                                api.adoptHostFrontDoorDomain({
                                  ...params,
                                  body: { hostname: domain },
                                }),
                              String(
                                tr("bay.frontDoor.domain.adoptedNow", {
                                  args: [domain],
                                }),
                              ),
                            )
                          }
                          data-testid="front-door-adopt"
                        >
                          {tr("bay.frontDoor.domain.adopt")}
                        </Button>
                      ))}
                  </li>
                );
              })}
              {status.data.unknown.map((domain) => (
                <li
                  key={domain}
                  className="flex items-center gap-2 py-2"
                  data-testid="front-door-domain"
                  data-domain={domain}
                >
                  <span className="font-mono">{domain}</span>
                  <Badge variant="tint" tone="warning">
                    {tr("bay.frontDoor.domain.unknown")}
                  </Badge>
                </li>
              ))}
            </ul>
          </CardContent>
        </Card>
      )}
    </AccountPage>
  );
};

const Fact = (props: { label: string; value: string | undefined }) => (
  <div className="flex flex-col gap-0.5">
    <dt className="text-muted-foreground text-xs">{props.label}</dt>
    <dd>{props.value ?? "-"}</dd>
  </div>
);

export default BayFrontDoor;
