import { Button, Card, CardContent, Segmented } from "@alepha/ui";
import { currentProjectAtom, LoreViewer } from "@lore/core/web";
import { useStore } from "alepha/react";
import { useI18n } from "alepha/react/i18n";
import {
  ChevronsDownUp,
  ChevronsUpDown,
  Download,
  ListChecks,
} from "lucide-react";
import { useCallback, useMemo, useState } from "react";

import type { UseCaseResource } from "../../../../api/schemas/useCaseResourceSchema.ts";
import { gherkinOfUseCase } from "./gherkinOfUseCase.ts";
import ScenarioActorBadge from "./ScenarioActorBadge.tsx";
import {
  citedUseCases,
  MAX_SCENARIO_REF_DEPTH,
  ScenarioRefsContext,
} from "./scenarioRefs.ts";
import ScenarioStepExpansions from "./ScenarioStepExpansions.tsx";
import ScenarioStepText from "./ScenarioStepText.tsx";

export interface UseCaseScenarioProps {
  useCase: UseCaseResource;
}

interface ScenarioLane {
  key: string;
  name: string;
  isSystem: boolean;
}

/**
 * The Scenario card (#E153, #Q5270): highlighted preconditions, Open all /
 * Close all bar for cited use cases, then the steps as a list (Steps, with
 * inline unfolding chips) or one column per actor (Lanes), the alternatives,
 * and Export as Gherkin.
 */
const UseCaseScenario = (props: UseCaseScenarioProps) => {
  const { tr } = useI18n();
  const useCase = props.useCase;
  const [project] = useStore(currentProjectAtom);
  const [view, setView] = useState<"steps" | "lanes">("steps");
  const [defaultOpen, setDefaultOpen] = useState(false);
  const [overrides, setOverrides] = useState<ReadonlyMap<string, boolean>>(
    () => new Map(),
  );

  const name = new Map(useCase.actors.map((a) => [a.personaId, a.name]));
  const actorOf = (id?: number) =>
    id === undefined
      ? tr("requirements.usecase.system")
      : (name.get(id) ?? "?");

  const lanes: ScenarioLane[] = [];
  const seenLanes = new Set<string>();
  for (const step of useCase.steps) {
    const key =
      step.actorPersonaId === undefined
        ? "system"
        : `persona:${step.actorPersonaId}`;
    if (!seenLanes.has(key)) {
      seenLanes.add(key);
      lanes.push({
        key,
        name: actorOf(step.actorPersonaId),
        isSystem: step.actorPersonaId === undefined,
      });
    }
  }

  const rootAncestors = useMemo(
    () => new Set<number>([useCase.number]),
    [useCase.number],
  );

  const isOpen = useCallback(
    (slotKey: string, depth: number): boolean => {
      const override = overrides.get(slotKey);
      if (override !== undefined) return override;
      return defaultOpen && depth <= MAX_SCENARIO_REF_DEPTH;
    },
    [overrides, defaultOpen],
  );

  const toggle = useCallback(
    (slotKey: string, depth: number): void => {
      setOverrides((prev) => {
        const next = new Map(prev);
        const current = prev.has(slotKey)
          ? prev.get(slotKey)!
          : defaultOpen && depth <= MAX_SCENARIO_REF_DEPTH;
        next.set(slotKey, !current);
        return next;
      });
    },
    [defaultOpen],
  );

  const openAll = () => {
    setDefaultOpen(true);
    setOverrides(new Map());
  };

  const closeAll = () => {
    setDefaultOpen(false);
    setOverrides(new Map());
  };

  const topLevelSlots = useMemo(
    () =>
      useCase.steps.flatMap((step) =>
        citedUseCases(step.text)
          .filter((num) => num !== useCase.number)
          .map((num) => `${step.position}:${num}`),
      ),
    [useCase.steps, useCase.number],
  );

  const openCount = topLevelSlots.filter((key) => isOpen(key, 1)).length;
  const openCountLabel = tr("requirements.usecase.refs.openCount", {
    args: [String(openCount), String(topLevelSlots.length)],
  });

  const projectSlug = project?.slug ?? "";
  const refsValue = useMemo(
    () => ({
      projectId: useCase.projectId,
      projectSlug,
      isOpen,
      toggle,
    }),
    [useCase.projectId, projectSlug, isOpen, toggle],
  );

  const exportGherkin = () => {
    const blob = new Blob([gherkinOfUseCase(useCase)], { type: "text/plain" });
    const url = URL.createObjectURL(blob);
    const link = document.createElement("a");
    link.href = url;
    link.download = `U${useCase.number}.feature`;
    link.click();
    URL.revokeObjectURL(url);
  };

  return (
    <ScenarioRefsContext.Provider value={refsValue}>
      <Card>
        <CardContent className="flex flex-col gap-4">
          <div className="flex items-center justify-between gap-2">
            <h2 className="font-semibold">
              {tr("requirements.usecase.scenario")}
            </h2>
            <Segmented
              size="sm"
              value={view}
              onChange={(value) => setView(value as "steps" | "lanes")}
              options={[
                {
                  value: "steps",
                  label: tr("requirements.usecase.view.steps"),
                },
                {
                  value: "lanes",
                  label: tr("requirements.usecase.view.lanes"),
                },
              ]}
            />
          </div>
          {useCase.preconditions ? (
            <section
              className="border-warning/40 bg-warning/10 rounded-md border border-l-4 px-3 py-2 text-sm"
              data-testid="scenario-preconditions"
            >
              <h3 className="text-warning-text mb-1 flex items-center gap-1.5 text-xs font-semibold tracking-wide uppercase">
                <ListChecks className="size-4" />
                {tr("requirements.usecase.field.preconditions")}
              </h3>
              <LoreViewer
                element={{
                  kind: "usecase",
                  projectId: useCase.projectId,
                  projectSlug: project?.slug ?? "",
                  id: useCase.id,
                }}
                content={useCase.preconditions}
              />
            </section>
          ) : null}
          {view === "steps" && topLevelSlots.length > 0 ? (
            <div
              className="chrome -mb-1 flex items-center justify-between gap-1.5 rounded-md border px-2 py-1"
              data-testid="scenario-refs-bar"
            >
              <span
                className="text-muted-foreground min-w-0 truncate text-[11px]"
                data-testid="scenario-refs-count"
                title={openCountLabel}
              >
                {openCountLabel}
              </span>
              <div className="flex shrink-0 items-center gap-1">
                <Button
                  size="sm"
                  variant="link"
                  className="h-6 gap-0.5 px-1 text-[11px]"
                  onClick={openAll}
                >
                  <ChevronsUpDown className="size-3" />
                  {tr("requirements.usecase.refs.openAll")}
                </Button>
                <Button
                  size="sm"
                  variant="link"
                  className="h-6 gap-0.5 px-1 text-[11px]"
                  onClick={closeAll}
                >
                  <ChevronsDownUp className="size-3" />
                  {tr("requirements.usecase.refs.closeAll")}
                </Button>
              </div>
            </div>
          ) : null}
          {view === "steps" ? (
            <ol
              className="flex flex-col gap-2 text-sm"
              data-testid="scenario-steps"
            >
              {useCase.steps.map((step) => {
                const stepPrefix = String(step.position);
                const isSystem = step.actorPersonaId === undefined;
                return (
                  <li
                    key={step.id}
                    className="grid grid-cols-[1.5rem_5.5rem_minmax(0,1fr)] gap-2"
                  >
                    <span className="text-muted-foreground tabular-nums">
                      {step.position}
                    </span>
                    <ScenarioActorBadge
                      name={actorOf(step.actorPersonaId)}
                      isSystem={isSystem}
                    />
                    <span className="min-w-0">
                      <ScenarioStepText
                        text={step.text}
                        slotPrefix={stepPrefix}
                        depth={1}
                        ancestors={rootAncestors}
                        interactive
                      />
                    </span>
                    <ScenarioStepExpansions
                      text={step.text}
                      stepPrefix={stepPrefix}
                      slotPrefix={stepPrefix}
                      depth={1}
                      ancestors={rootAncestors}
                    />
                  </li>
                );
              })}
            </ol>
          ) : (
            <div
              className="grid gap-2 text-sm"
              style={{
                gridTemplateColumns: `repeat(${Math.max(lanes.length, 1)}, minmax(0, 1fr))`,
              }}
              data-testid="scenario-lanes"
            >
              {lanes.map((lane) => (
                <div key={lane.key} className="border-b pb-1.5">
                  <ScenarioActorBadge
                    name={lane.name}
                    isSystem={lane.isSystem}
                    className="inline-block max-w-full"
                  />
                </div>
              ))}
              {useCase.steps.map((step) => {
                const stepLaneKey =
                  step.actorPersonaId === undefined
                    ? "system"
                    : `persona:${step.actorPersonaId}`;
                return lanes.map((lane) => (
                  <div key={`${step.id}:${lane.key}`} className="min-h-6">
                    {stepLaneKey === lane.key ? (
                      <span>
                        <span className="text-muted-foreground">
                          {step.position}.
                        </span>{" "}
                        <ScenarioStepText
                          text={step.text}
                          interactive={false}
                        />
                      </span>
                    ) : null}
                  </div>
                ));
              })}
            </div>
          )}
          {useCase.alternatives.length ? (
            <ul className="flex flex-col gap-1 border-t pt-3 text-sm">
              {useCase.alternatives.map((alt) => (
                <li key={alt.id}>
                  <span className="font-semibold">{alt.key}.</span>{" "}
                  <ScenarioStepText text={alt.text} interactive={false} />
                </li>
              ))}
            </ul>
          ) : null}
          <div className="border-t pt-3">
            <Button size="sm" variant="link" onClick={exportGherkin}>
              <Download className="size-4" />
              {tr("requirements.usecase.exportGherkin")}
            </Button>
          </div>
        </CardContent>
      </Card>
    </ScenarioRefsContext.Provider>
  );
};

export default UseCaseScenario;
