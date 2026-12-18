import { Button, Card, CardContent } from "@alepha/ui";
import {
  formatReference,
  type PinnedPromptItem,
  usePinnedPrompts,
} from "@lore/core/web";
import { useAction, useClient } from "alepha/react";
import { useI18n } from "alepha/react/i18n";
import { Wrench } from "lucide-react";
import { useState } from "react";

import type { RequirementCoverageController } from "../../../../api/controllers/RequirementCoverageController.ts";
import type { RequirementCoverage } from "../../../../api/schemas/requirementCoverageSchema.ts";
import ReferenceLink from "../shared/ReferenceLink.tsx";
import CoverageGapPromptsMenu from "./CoverageGapPromptsMenu.tsx";

export interface CoverageGapsProps {
  projectId: number;
  canWrite: boolean;
  coverage: RequirementCoverage;
}

/**
 * The coverage gaps (#E153, #Q3774): requirements not verified, use cases
 * without a requirement, personas without a passing use case, epics
 * without a use case, each with what fixes it: an agent drafting use
 * cases, through the prompts pinned on the requirement's or the epic's
 * view on each of its rows (#Q4752, `draft-use-cases` and
 * `draft-epic-use-cases` by default), or marking an epic technical.
 *
 * A long section shows its first {@link GAP_PREVIEW} items and a Show all
 * toggle (#Q4833): its count is what reads at a glance, the whole list is
 * the drill-down, and 80 chips pushed every section below off the pane.
 */
const CoverageGaps = (props: CoverageGapsProps) => {
  const { tr } = useI18n();
  const api = useClient<RequirementCoverageController>();
  // What is pinned on a gap's view, its item filled in (#Q4752).
  const pins = usePinnedPrompts();
  const { gaps } = props.coverage;
  const canWrite = props.canWrite;
  // The sections the reader expanded past their preview.
  const [expanded, setExpanded] = useState<ReadonlySet<string>>(new Set());
  const toggle = (key: string) =>
    setExpanded((prev) => {
      const next = new Set(prev);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });

  const technical = useAction<[epicNumber: number], void>(
    {
      handler: async (_ctx, epicNumber) => {
        await api.setEpicTechnical({
          params: { projectId: props.projectId },
          body: { epicNumber, technical: true },
        });
      },
      invalidates: [["requirement-coverage", props.projectId]],
    },
    [api, props.projectId],
  );

  const sections: Array<{
    key: string;
    title: string;
    items: Array<{
      kind: "requirement" | "usecase" | "persona" | "epic";
      number: number;
      title?: string;
      /**
       * The view whose pins its row offers, and the item it fills them with.
       */
      pins?: { page: string; item: PinnedPromptItem };
    }>;
    action?: React.ReactNode;
  }> = [
    {
      key: "requirements",
      title: tr("requirements.trace.gap.requirements"),
      items: gaps.requirementsNotVerified.map((it) => ({
        kind: "requirement" as const,
        number: it.number,
        pins: {
          page: "requirement",
          item: { type: "requirement" as const, value: String(it.number) },
        },
      })),
    },
    {
      key: "usecases",
      title: tr("requirements.trace.gap.useCases"),
      items: gaps.useCasesWithoutRequirement.map((it) => ({
        kind: "usecase" as const,
        number: it.number,
      })),
    },
    {
      key: "personas",
      title: tr("requirements.trace.gap.personas"),
      items: gaps.personasWithoutPassingUseCase.map((it) => ({
        kind: "persona" as const,
        number: it.number,
        title: it.name,
      })),
    },
    {
      // A role the persona's copy does not run (#Q4598).
      key: "roles",
      title: tr("requirements.trace.gap.roles"),
      items: (gaps.personasWithUnknownRole ?? []).map((it) => ({
        kind: "persona" as const,
        number: it.number,
        title: it.alephaRole ? `${it.name} (${it.alephaRole})` : it.name,
      })),
    },
    {
      key: "epics",
      title: tr("requirements.trace.gap.epics"),
      items: gaps.epicsWithoutUseCase.map((it) => ({
        kind: "epic" as const,
        number: it.number,
        title: it.title,
        pins: {
          page: "epic",
          item: { type: "epic" as const, value: String(it.number) },
        },
      })),
      action:
        gaps.epicsWithoutUseCase[0] !== undefined && canWrite ? (
          <div className="flex flex-wrap gap-2">
            <Button
              size="sm"
              variant="outlined"
              loading={technical.loading}
              onClick={() =>
                void technical.run(gaps.epicsWithoutUseCase[0].number)
              }
            >
              <Wrench className="size-4" />
              {tr("requirements.trace.gap.technical", {
                args: [
                  formatReference("epic", gaps.epicsWithoutUseCase[0].number),
                ],
              })}
            </Button>
          </div>
        ) : null,
    },
  ];

  return (
    <Card data-testid="coverage-gaps">
      <CardContent className="flex flex-col gap-3 text-sm">
        <h3 className="font-semibold">{tr("requirements.trace.gaps")}</h3>
        {sections.map((section) => {
          const long = section.items.length > GAP_PREVIEW;
          const open = expanded.has(section.key);
          const shown =
            long && !open ? section.items.slice(0, GAP_PREVIEW) : section.items;
          return (
            <section
              key={section.key}
              className="flex flex-col gap-1 border-t pt-2"
              data-testid={`gap-${section.key}`}
            >
              <div className="flex justify-between font-medium">
                <span>{section.title}</span>
                <span>{section.items.length}</span>
              </div>
              {section.items.length ? (
                <>
                  <ul className="flex flex-wrap gap-x-3 gap-y-0.5 text-xs">
                    {shown.map((item) => (
                      <li
                        key={item.number}
                        className="inline-flex items-center gap-0.5"
                      >
                        <ReferenceLink kind={item.kind} number={item.number}>
                          {item.title}
                        </ReferenceLink>
                        {item.pins ? (
                          <CoverageGapPromptsMenu
                            label={tr("requirements.trace.gap.prompts", {
                              args: [formatReference(item.kind, item.number)],
                            })}
                            entries={pins.rowGroup<void>(
                              item.pins.page,
                              item.pins.item,
                            )}
                          />
                        ) : null}
                      </li>
                    ))}
                  </ul>
                  {long ? (
                    <Button
                      variant="minimal"
                      size="sm"
                      className="self-start px-0 text-xs"
                      aria-expanded={open}
                      data-testid={`gap-${section.key}-toggle`}
                      onClick={() => toggle(section.key)}
                    >
                      {open
                        ? tr("requirements.trace.gap.showLess")
                        : tr("requirements.trace.gap.showAll", {
                            args: [String(section.items.length)],
                          })}
                    </Button>
                  ) : null}
                  {section.action ?? null}
                </>
              ) : null}
            </section>
          );
        })}
      </CardContent>
      {pins.dialog}
    </Card>
  );
};

/**
 * How many items a gap section lists before its Show all toggle (#Q4833).
 */
const GAP_PREVIEW = 10;

export default CoverageGaps;
