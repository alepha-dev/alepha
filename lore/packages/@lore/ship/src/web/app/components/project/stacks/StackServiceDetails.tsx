import { Badge, CopyButton, formatBytes, TimeAgo } from "@alepha/ui";
import { formatUptime, ReplicaBadges } from "@lore/core/web";
import { useI18n } from "alepha/react/i18n";
import { Link } from "alepha/react/router";
import { Database, ShieldCheck, ShieldOff } from "lucide-react";

import type { StackEnvironmentResource } from "../../../../../api/schemas/stackEnvironmentResourceSchema.ts";
import type { StackServicesResource } from "../../../../../api/schemas/stackServicesResourceSchema.ts";
import StackPanelSection from "./StackPanelSection.tsx";
import StackServiceAddresses from "./StackServiceAddresses.tsx";
import { stackLastBackupAt, type StackServiceRow } from "./stackServiceRow.ts";
import type { StackTarget } from "./stackTarget.ts";

export interface StackServiceDetailsProps {
  target: StackTarget;
  environment: StackEnvironmentResource;
  row: StackServiceRow;
  volumes: StackServicesResource["volumes"];
  uptime?: number;
  variableHref: (name: string) => `/${string}`;
}

/**
 * What a service is made of and what it does now. A block with nothing to
 * say is left out.
 */
const StackServiceDetails = (props: StackServiceDetailsProps) => {
  const { tr } = useI18n();
  const { service } = props.row;
  if (!service) {
    return null;
  }

  const figures = [
    service.memoryBytes === undefined
      ? undefined
      : ([
          tr("stacks.services.col.memory"),
          formatBytes(service.memoryBytes),
        ] as const),
    props.uptime === undefined
      ? undefined
      : ([
          tr("stacks.services.col.uptime"),
          formatUptime(props.uptime),
        ] as const),
    service.restarts === undefined
      ? undefined
      : ([
          tr("stacks.services.col.restarts"),
          String(service.restarts),
        ] as const),
  ].filter((it) => it !== undefined);
  const image = service.digest ?? service.image;
  const lastBackup = stackLastBackupAt(props.row);

  return (
    <>
      {figures.length > 0 ? (
        <dl
          className="grid grid-cols-3 gap-4 border-t p-4"
          data-testid="stack-service-figures"
        >
          {figures.map(([label, value]) => (
            <div key={label} className="flex min-w-0 flex-col gap-1">
              <dt className="text-muted-foreground text-xs">{label}</dt>
              <dd className="truncate text-lg leading-6 font-semibold tabular-nums">
                {value}
              </dd>
            </div>
          ))}
        </dl>
      ) : null}
      {(service.replicas?.length ?? 0) > 1 ? (
        <StackPanelSection label={tr("stacks.services.replicas")}>
          <ReplicaBadges replicas={service.replicas} />
        </StackPanelSection>
      ) : null}
      {image ? (
        <StackPanelSection label={tr("stacks.services.col.image")}>
          <div className="flex items-start gap-1">
            <span
              className="min-w-0 flex-1 py-1 font-mono text-xs break-all"
              data-testid="stack-service-image"
            >
              {image}
            </span>
            <CopyButton
              value={image}
              label={tr("stacks.services.copyImage")}
              tooltip
              variant="minimal"
            />
          </div>
        </StackPanelSection>
      ) : service.app ? (
        <StackPanelSection label={tr("stacks.services.app")}>
          <span className="font-medium">{service.app}</span>
        </StackPanelSection>
      ) : null}
      <StackServiceAddresses
        target={props.target}
        environment={props.environment}
        service={service}
      />
      {service.mounts?.length ? (
        <StackPanelSection
          label={tr("stacks.services.col.data")}
          data-testid="stack-service-data"
        >
          <ul className="flex flex-col gap-3">
            {service.mounts.map((mount) => {
              const backedUp = props.volumes.find(
                (it) => it.name === mount.volume,
              )?.backedUp;
              return (
                <li
                  key={`${mount.volume}:${mount.target}`}
                  className="flex items-center gap-2.5"
                >
                  <Database
                    className="text-muted-foreground size-4 flex-none"
                    aria-hidden
                  />
                  <span className="flex min-w-0 flex-1 flex-col">
                    <span className="truncate font-medium">{mount.volume}</span>
                    <span className="text-muted-foreground truncate font-mono text-xs">
                      {mount.target}
                    </span>
                  </span>
                  {backedUp === false ? (
                    <Badge variant="tint" tone="danger">
                      <ShieldOff className="size-3" aria-hidden />
                      {tr("stacks.data.noBackup")}
                    </Badge>
                  ) : backedUp ? (
                    <span className="text-muted-foreground inline-flex flex-none items-center gap-1.5 text-xs">
                      <ShieldCheck
                        className="text-success-text size-3.5"
                        aria-hidden
                      />
                      {tr("stacks.data.backedUp")}
                      {lastBackup ? <TimeAgo value={lastBackup} /> : null}
                    </span>
                  ) : null}
                </li>
              );
            })}
          </ul>
        </StackPanelSection>
      ) : null}
      {service.variables?.length ? (
        <StackPanelSection label={tr("stacks.tab.variables")}>
          <div className="flex flex-wrap gap-1.5">
            {service.variables.map((name) => (
              <Link
                key={name}
                href={props.variableHref(name)}
                className="hover:bg-hover-weak max-w-full truncate rounded-md border px-2 py-0.5 font-mono text-xs"
              >
                {name}
              </Link>
            ))}
          </div>
        </StackPanelSection>
      ) : null}
    </>
  );
};

export default StackServiceDetails;
