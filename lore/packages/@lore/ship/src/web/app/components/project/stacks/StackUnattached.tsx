import { Badge, Button } from "@alepha/ui";
import { useRank } from "@lore/core/web";
import { useI18n } from "alepha/react/i18n";
import { Database, Globe, X } from "lucide-react";
import { useState } from "react";

import type { StackEnvironmentResource } from "../../../../../api/schemas/stackEnvironmentResourceSchema.ts";
import type { StackServicesResource } from "../../../../../api/schemas/stackServicesResourceSchema.ts";
import type { StackTarget } from "./stackTarget.ts";
import { useStackRouteRemove } from "./useStackRouteRemove.ts";

export interface StackUnattachedProps {
  target: StackTarget;
  environment: StackEnvironmentResource;
  services: StackServicesResource;
}

/**
 * What no service of the stack carries, so no panel shows: a domain whose
 * service left the compose file, and a volume nothing mounts.
 */
const StackUnattached = (props: StackUnattachedProps) => {
  const { tr } = useI18n();
  const { can } = useRank();
  const remove = useStackRouteRemove(props.target);
  const [removing, setRemoving] = useState<string>();
  const { services, volumes } = props.services;
  const names = new Set(services.map((it) => it.name));
  const mounted = new Set(
    services.flatMap((it) => (it.mounts ?? []).map((m) => m.volume)),
  );
  const routes = props.environment.routes.filter(
    (it) => !names.has(it.service),
  );
  const loose = volumes.filter((it) => !mounted.has(it.name));

  if (routes.length === 0 && loose.length === 0) {
    return null;
  }

  return (
    <section
      className="bg-card max-h-48 flex-none overflow-y-auto rounded-md border text-sm"
      data-testid="stack-unattached"
    >
      <h2 className="text-muted-foreground px-3 pt-2 text-xs">
        {tr("stacks.unattached")}
      </h2>
      <ul className="pb-1">
        {routes.map((route) => (
          <li
            key={route.domain}
            className="flex min-h-10 items-center gap-2.5 px-3"
            data-testid="stack-route-row"
          >
            <Globe
              className="text-muted-foreground size-4 flex-none"
              aria-hidden
            />
            <span className="truncate font-medium">{route.domain}</span>
            <span className="text-muted-foreground truncate">
              {route.service}
            </span>
            {can("deploy:manage") ? (
              <Button
                size="icon-sm"
                variant="minimal"
                className="ms-auto"
                aria-label={tr("stacks.routes.remove", {
                  args: [route.domain],
                })}
                disabled={remove.loading}
                loading={remove.loading && removing === route.domain}
                onClick={() => {
                  setRemoving(route.domain);
                  void remove
                    .run(route.domain)
                    .finally(() => setRemoving(undefined));
                }}
              >
                <X className="size-4" />
              </Button>
            ) : null}
          </li>
        ))}
        {loose.map((volume) => (
          <li
            key={volume.name}
            className="flex min-h-10 items-center gap-2.5 px-3"
            data-testid="stack-volume-row"
          >
            <Database
              className="text-muted-foreground size-4 flex-none"
              aria-hidden
            />
            <span className="truncate font-medium">{volume.name}</span>
            {volume.backedUp === false ? (
              <Badge variant="tint" tone="danger" className="ms-auto">
                {tr("stacks.data.noBackup")}
              </Badge>
            ) : null}
          </li>
        ))}
      </ul>
    </section>
  );
};

export default StackUnattached;
