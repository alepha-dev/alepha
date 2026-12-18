import {
  currentProjectAtom,
  ElementReferenceRegistry,
  formatReference,
} from "@lore/core/web";
import { useClient, useInject, useQuery, useStore } from "alepha/react";
import { useI18n } from "alepha/react/i18n";
import { Link } from "alepha/react/router";
import { ArrowUpRight } from "lucide-react";

import type { UseCaseController } from "../../../../api/controllers/UseCaseController.ts";
import type { UseCaseResource } from "../../../../api/schemas/useCaseResourceSchema.ts";
import ScenarioActorBadge from "./ScenarioActorBadge.tsx";
import { useCaseHrefOf, useScenarioRefs } from "./scenarioRefs.ts";
import ScenarioStepExpansions from "./ScenarioStepExpansions.tsx";
import ScenarioStepText from "./ScenarioStepText.tsx";
import UseCaseStatusBadge from "./UseCaseStatusBadge.tsx";

export interface ScenarioRefExpansionProps {
  number: number;
  stepPrefix: string;
  /**
   * Unique branch path prefix identifying this expanded use case instance
   * (e.g. `"4>U4"`).
   */
  slotPrefix: string;
  depth: number;
  ancestors: ReadonlySet<number>;
}

/**
 * Unfolded cited use case rendered directly beneath its citing step (#Q5270):
 * reference, title, status badge, "Open the page" link, and its own steps
 * numbered beneath the parent (`3.1`, `3.2`, `3.3.1`, …).
 */
const ScenarioRefExpansion = (props: ScenarioRefExpansionProps) => {
  const { tr } = useI18n();
  const [project] = useStore(currentProjectAtom);
  const references = useInject(ElementReferenceRegistry);
  const useCaseApi = useClient<UseCaseController>();
  const refs = useScenarioRefs();

  const projectId = refs?.projectId ?? project?.id ?? 0;
  const projectSlug = refs?.projectSlug ?? project?.slug ?? "";

  const query = useQuery<UseCaseResource>(
    {
      key: ["wikilink-preview", projectId, `usecase:${props.number}`],
      staleTime: [5, "minutes"],
      enabled: projectId > 0,
      handler: async () =>
        await useCaseApi.getUseCaseByNumber({
          params: { projectId, number: props.number },
        }),
      onError: () => {},
    },
    [useCaseApi, projectId, props.number],
  );

  const cited = query.data;
  const href = useCaseHrefOf(references, projectSlug, props.number);

  if (!cited) {
    return (
      <div
        className="border-primary/40 col-span-full my-1 ml-4 min-w-0 border-l-2 py-1 pl-3"
        data-testid="scenario-ref-expansion"
        data-ref-number={String(props.number)}
      >
        <span className="text-muted-foreground text-xs">
          {query.loading
            ? tr("requirements.usecase.refs.loading")
            : tr("folios.wikilink.broken.useCaseNotFound")}
        </span>
      </div>
    );
  }

  const actorNames = new Map(cited.actors.map((a) => [a.personaId, a.name]));
  const nextAncestors = new Set(props.ancestors);
  nextAncestors.add(cited.number);

  return (
    <div
      className="border-primary/40 col-span-full my-1 ml-4 min-w-0 border-l-2 py-1 pl-3"
      data-testid="scenario-ref-expansion"
      data-ref-number={String(cited.number)}
    >
      <div className="mb-1.5 flex flex-wrap items-center gap-2 text-xs">
        <span className="text-muted-foreground font-mono">
          {formatReference("usecase", cited.number)}
        </span>
        <span className="text-foreground text-sm font-medium">
          {cited.title}
        </span>
        <UseCaseStatusBadge status={cited.status} />
        <Link
          href={href}
          className="text-primary ml-auto inline-flex items-center gap-0.5 whitespace-nowrap hover:underline"
        >
          {tr("requirements.usecase.refs.openPage")}
          <ArrowUpRight className="size-3" />
        </Link>
      </div>
      {cited.steps.length ? (
        <ol className="flex flex-col gap-1.5">
          {cited.steps.map((step) => {
            const childPrefix = `${props.stepPrefix}.${step.position}`;
            const childSlotPrefix = `${props.slotPrefix}.${step.position}`;
            const isSystem = step.actorPersonaId === undefined;
            const actorName = isSystem
              ? tr("requirements.usecase.system")
              : (actorNames.get(step.actorPersonaId!) ?? "?");
            return (
              <li
                key={step.id}
                className="text-muted-foreground grid grid-cols-[minmax(2.25rem,auto)_5.5rem_minmax(0,1fr)] gap-2"
              >
                <span className="text-xs leading-5 tabular-nums">
                  {childPrefix}
                </span>
                <ScenarioActorBadge name={actorName} isSystem={isSystem} />
                <span className="text-foreground/80">
                  <ScenarioStepText
                    text={step.text}
                    slotPrefix={childSlotPrefix}
                    depth={props.depth + 1}
                    ancestors={nextAncestors}
                    interactive
                  />
                </span>
                <ScenarioStepExpansions
                  text={step.text}
                  stepPrefix={childPrefix}
                  slotPrefix={childSlotPrefix}
                  depth={props.depth + 1}
                  ancestors={nextAncestors}
                />
              </li>
            );
          })}
        </ol>
      ) : null}
    </div>
  );
};

export default ScenarioRefExpansion;
