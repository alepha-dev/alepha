import { Collapsible, CollapsiblePanel, CollapsibleTrigger } from "@alepha/ui";
import type { I18n } from "@lore/core/web";
import { useI18n } from "alepha/react/i18n";

import ReferenceLink from "../shared/ReferenceLink.tsx";
import type { UseCaseCoverageQuest } from "./UseCaseCoverage.tsx";

export interface UseCaseCoverageEpicProps {
  epic: { id: number; number: number; title: string };
  quests: UseCaseCoverageQuest[];
  open: boolean;
  onOpenChange: (open: boolean) => void;
}

/**
 * One covering epic of a use case's Coverage card (#Q3980): its title, its
 * quests done over total, and its quests under it. It folds from the count
 * (#Q4888), so a long coverage list reads epic by epic; the title stays a
 * link to the epic.
 */
const UseCaseCoverageEpic = (props: UseCaseCoverageEpicProps) => {
  const { tr } = useI18n<I18n, "en">();
  const completed = props.quests.filter((it) => it.completedAt).length;
  return (
    <Collapsible
      open={props.open}
      onOpenChange={props.onOpenChange}
      render={
        <section className="flex flex-col gap-1" data-testid="coverage-epic" />
      }
    >
      <h3 className="flex items-center justify-between gap-2 text-sm font-medium">
        <ReferenceLink kind="epic" number={props.epic.number}>
          {props.epic.title}
        </ReferenceLink>
        <CollapsibleTrigger
          chevron
          aria-label={tr(
            props.open
              ? "requirements.usecase.coverage.fold"
              : "requirements.usecase.coverage.unfold",
          )}
          className="text-muted-foreground hover:text-foreground cursor-pointer text-xs font-normal tabular-nums"
          data-testid="coverage-epic-toggle"
        >
          {tr("requirements.usecase.coverage.epicProgress", {
            args: [String(completed), String(props.quests.length)],
          })}
        </CollapsibleTrigger>
      </h3>
      <CollapsiblePanel>
        <ul className="flex flex-col gap-1 ps-3 text-sm">
          {props.quests.map((quest) => (
            <li key={quest.shortId} className="flex justify-between gap-2">
              <ReferenceLink kind="quest" number={quest.shortId}>
                {quest.title}
              </ReferenceLink>
              <span className="text-muted-foreground text-xs">
                {tr(
                  quest.completedAt
                    ? "requirements.usecase.quest.done"
                    : quest.acceptedAt
                      ? "requirements.usecase.quest.inProgress"
                      : "requirements.usecase.quest.open",
                )}
              </span>
            </li>
          ))}
        </ul>
      </CollapsiblePanel>
    </Collapsible>
  );
};

export default UseCaseCoverageEpic;
