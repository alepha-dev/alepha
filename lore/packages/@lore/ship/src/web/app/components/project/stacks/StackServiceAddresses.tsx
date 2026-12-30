import { Badge, Button, useToast } from "@alepha/ui";
import { Control } from "@alepha/ui/form";
import { useRank } from "@lore/core/web";
import { z } from "alepha";
import { useClient, useQueryClient } from "alepha/react";
import { useForm, useFormState } from "alepha/react/form";
import { useI18n } from "alepha/react/i18n";
import { ExternalLink, X } from "lucide-react";
import { useState } from "react";

import type { StackController } from "../../../../../api/controllers/StackController.ts";
import type { StackEnvironmentResource } from "../../../../../api/schemas/stackEnvironmentResourceSchema.ts";
import StackPanelSection from "./StackPanelSection.tsx";
import type { StackService } from "./stackServiceRow.ts";
import type { StackTarget } from "./stackTarget.ts";
import { useStackRouteRemove } from "./useStackRouteRemove.ts";

export interface StackServiceAddressesProps {
  target: StackTarget;
  environment: StackEnvironmentResource;
  service: StackService;
}

/**
 * Where a service answers: the domains added by hand, which can be removed,
 * then what its labels in the compose file resolve to, which cannot. A label
 * nothing resolves yet is shown as it is written.
 */
const StackServiceAddresses = (props: StackServiceAddressesProps) => {
  const { tr } = useI18n();
  const { can } = useRank();
  const toaster = useToast();
  const api = useClient<StackController>();
  const queries = useQueryClient();
  const remove = useStackRouteRemove(props.target);
  // The domain whose removal runs: its button spins, the others wait.
  const [removing, setRemoving] = useState<string>();
  const { environment, service } = props;
  const canWrite = can("deploy:manage");

  const form = useForm({
    id: `stack-route-add-${environment.id}-${service.name}`,
    schema: z.object({ domain: z.string().min(1).max(253) }),
    initialValues: { domain: "" },
    handler: async (input) => {
      await api.addStackRoute({
        params: props.target,
        body: { service: service.name, domain: input.domain.trim() },
      });
      queries.invalidate(["stacks", props.target.projectId]);
      form.reset();
      toaster.success(tr("stacks.routes.added"));
    },
  });
  const { loading } = useFormState(form, ["loading"]);

  const added = environment.routes.filter((it) => it.service === service.name);
  const answering = (environment.addresses ?? []).filter(
    (it) => it.service === service.name,
  );
  const base = environment.baseDomain;
  const resolved = answering
    .map((it) => it.domain)
    .filter((domain) => !added.some((it) => it.domain === domain));
  // Before the machine says what a label resolves to, the base domain does.
  const labelled =
    resolved.length > 0
      ? resolved
      : base
        ? service.routes.map((it) => (it === "@" ? base : `${it}.${base}`))
        : [];
  const labels = labelled.length > 0 ? [] : service.routes;

  if (
    !canWrite &&
    added.length === 0 &&
    labelled.length === 0 &&
    labels.length === 0
  ) {
    return null;
  }

  const link = (domain: string) => (
    <a
      href={`https://${domain}`}
      target="_blank"
      rel="noopener noreferrer nofollow"
      className="text-link inline-flex min-w-0 items-center gap-1 hover:underline"
    >
      <span className="truncate">{domain}</span>
      <ExternalLink className="size-3 shrink-0" aria-hidden />
    </a>
  );

  return (
    <StackPanelSection
      label={tr("stacks.services.addresses")}
      data-testid="stack-service-addresses"
    >
      <ul className="flex flex-col">
        {added.map((route) => (
          <li
            key={route.domain}
            className="flex min-h-8 items-center gap-2"
            data-testid="stack-route-row"
          >
            {link(route.domain)}
            {answering.find((it) => it.domain === route.domain)?.pending ? (
              <Badge variant="outline">{tr("stacks.routes.pending")}</Badge>
            ) : null}
            {canWrite ? (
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
        {labelled.map((domain) => (
          <li key={domain} className="flex min-h-8 items-center">
            {link(domain)}
          </li>
        ))}
        {labels.map((label) => (
          <li
            key={label}
            className="text-muted-foreground flex min-h-8 items-center font-mono text-xs"
          >
            {label}
          </li>
        ))}
      </ul>
      {canWrite ? (
        <form
          className="mt-1.5 flex items-start gap-1.5"
          onSubmit={(event) => {
            event.preventDefault();
            void form.submit();
          }}
        >
          <div className="min-w-0 flex-1" data-testid="stack-route-domain">
            <Control
              input={form.input.domain}
              label=""
              placeholder={tr("stacks.routes.add")}
              inputProps={{ "aria-label": tr("stacks.routes.add") }}
            />
          </div>
          <Button
            type="submit"
            variant="outlined"
            loading={loading}
            data-testid="stack-route-save"
          >
            {tr("stacks.routes.save")}
          </Button>
        </form>
      ) : null}
    </StackPanelSection>
  );
};

export default StackServiceAddresses;
