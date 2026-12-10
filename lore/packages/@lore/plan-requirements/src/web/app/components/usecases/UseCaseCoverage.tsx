import { Card, CardContent } from "@alepha/ui";
import type { I18n } from "@lore/core/web";
import { useClient, useQuery } from "alepha/react";
import { useI18n } from "alepha/react/i18n";
import { useState } from "react";

import type { UseCaseController } from "../../../../api/controllers/UseCaseController.ts";
import type { UseCaseResource } from "../../../../api/schemas/useCaseResourceSchema.ts";
import UseCaseCoverageEpic from "./UseCaseCoverageEpic.tsx";

export interface UseCaseCoverageProps {
  projectId: number;
  useCase: UseCaseResource;
}

export interface UseCaseCoverageQuest {
  shortId: number;
  title: string;
  epicNumber: number;
  acceptedAt?: string;
  completedAt?: string;
}

/**
 * Development coverage (#E153): the quests of the epics covering the use
 * case, and whether each is done. A failed criterion opens an error only
 * once every one of them is.
 *
 * Grouped by epic (#Q3980): one heading per covering epic with its title and
 * its quests done over total, its quests under it, so which epic is finished
 * reads at a glance.
 */
const UseCaseCoverage = (props: UseCaseCoverageProps) => {
  const { tr } = useI18n<I18n, "en">();
  const useCaseApi = useClient<UseCaseController>();
  const coverage = useQuery<UseCaseCoverageQuest[]>(
    {
      key: ["use-case-coverage", props.projectId, props.useCase.number],
      handler: async () =>
        await useCaseApi.getUseCaseCoverage({
          params: { projectId: props.projectId, number: props.useCase.number },
        }),
    },
    [useCaseApi, props.projectId, props.useCase.number],
  );
  // The epics the reader folded (true) or unfolded (false) by hand.
  const [folded, setFolded] = useState<Record<number, boolean>>({});
  const rows = coverage.data ?? [];
  const done = rows.length > 0 && rows.every((it) => it.completedAt);

  return (
    <Card>
      <CardContent className="flex flex-col gap-3">
        <div className="flex items-center justify-between">
          <h2 className="font-semibold">
            {tr("requirements.usecase.coverage")}
          </h2>
          {done ? (
            <span className="text-success-text text-xs font-semibold">
              {tr("requirements.usecase.coverage.done")}
            </span>
          ) : null}
        </div>
        <p className="text-muted-foreground text-xs">
          {tr("requirements.usecase.coverage.help")}
        </p>
        {props.useCase.coveredBy.length === 0 ? (
          <p className="text-muted-foreground text-sm italic">
            {tr("requirements.usecase.coverage.none")}
          </p>
        ) : (
          <div className="flex flex-col gap-4" data-testid="coverage-quests">
            {props.useCase.coveredBy.map((epic) => {
              const quests = rows.filter((it) => it.epicNumber === epic.number);
              // A finished epic starts folded, any other open (#Q4888),
              // until the reader folds or unfolds it.
              const finished =
                quests.length > 0 && quests.every((it) => it.completedAt);
              return (
                <UseCaseCoverageEpic
                  key={epic.id}
                  epic={epic}
                  quests={quests}
                  open={
                    folded[epic.id] === undefined ? !finished : !folded[epic.id]
                  }
                  onOpenChange={(open) =>
                    setFolded((prev) => ({ ...prev, [epic.id]: !open }))
                  }
                />
              );
            })}
          </div>
        )}
      </CardContent>
    </Card>
  );
};

export default UseCaseCoverage;
