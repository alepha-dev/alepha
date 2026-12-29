import { Button, Card, CardContent, Skeleton } from "@alepha/ui";
import {
  formatReference,
  type PinnedPromptItem,
  usePinnedPrompts,
} from "@lore/core/web";
import { useAction, useClient, useQuery } from "alepha/react";
import { useI18n } from "alepha/react/i18n";
import { ChevronRight, Wrench } from "lucide-react";
import { useState } from "react";

import type { RequirementCoverageController } from "../../../../api/controllers/RequirementCoverageController.ts";
import type { RequirementCoverage } from "../../../../api/schemas/requirementCoverageSchema.ts";
import type { RequirementGapCounts } from "../../../../api/schemas/requirementGapCountsSchema.ts";
import ReferenceLink from "../shared/ReferenceLink.tsx";
import CoverageGapPromptsMenu from "./CoverageGapPromptsMenu.tsx";

export interface CoverageGapsProps {
  projectId: number;
  canWrite: boolean;
  releaseId?: number;
}

/**
 * The coverage gaps (#E153, #Q3774): requirements not verified, use cases
 * without a requirement, personas without a passing use case, epics
 * without a use case. Their counts are read alone (#E264); a section opens on
 * its list, each item with what fixes it: an agent drafting use cases, through the prompts pinned on the requirement's or the epic's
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
  const query = props.releaseId ? { releaseId: props.releaseId } : {};
  const params = { projectId: props.projectId };
  const [opened, setOpened] = useState<ReadonlySet<string>>(new Set());
  const counts = useQuery<RequirementGapCounts>(
    {
      key: [
        "requirement-coverage",
        props.projectId,
        "counts",
        props.releaseId ?? 0,
      ],
      enabled: props.projectId > 0,
      keepPreviousData: true,
      handler: async () => await api.getRequirementGapCounts({ params, query }),
    },
    [api, props.projectId, props.releaseId],
  );
  const coverage = useQuery<RequirementCoverage>(
    {
      key: ["requirement-coverage", props.projectId, props.releaseId ?? 0],
      enabled: props.projectId > 0 && opened.size > 0,
      keepPreviousData: true,
      handler: async () => await api.getRequirementCoverage({ params, query }),
    },
    [api, props.projectId, props.releaseId, opened.size > 0],
  );
  const gaps = coverage.data?.gaps;
  const canWrite = props.canWrite;
  // The sections the reader expanded past their preview.
  const [expanded, setExpanded] = useState<ReadonlySet<string>>(new Set());
  const flip = (key: string) => (previous: ReadonlySet<string>) => {
    const next = new Set(previous);
    if (next.has(key)) next.delete(key);
    else next.add(key);
    return next;
  };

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

  const firstEpic = gaps?.epicsWithoutUseCase[0]?.number;
  const sections: Array<{
    key: string;
    title: string;
    count: number;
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
      count: counts.data?.requirementsNotVerified ?? 0,
      items: (gaps?.requirementsNotVerified ?? []).map((it) => ({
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
      count: counts.data?.useCasesWithoutRequirement ?? 0,
      items: (gaps?.useCasesWithoutRequirement ?? []).map((it) => ({
        kind: "usecase" as const,
        number: it.number,
      })),
    },
    {
      key: "personas",
      title: tr("requirements.trace.gap.personas"),
      count: counts.data?.personasWithoutPassingUseCase ?? 0,
      items: (gaps?.personasWithoutPassingUseCase ?? []).map((it) => ({
        kind: "persona" as const,
        number: it.number,
        title: it.name,
      })),
    },
    {
      // A role the persona's copy does not run (#Q4598).
      key: "roles",
      title: tr("requirements.trace.gap.roles"),
      count: counts.data?.personasWithUnknownRole ?? 0,
      items: (gaps?.personasWithUnknownRole ?? []).map((it) => ({
        kind: "persona" as const,
        number: it.number,
        title: it.alephaRole ? `${it.name} (${it.alephaRole})` : it.name,
      })),
    },
    {
      key: "epics",
      title: tr("requirements.trace.gap.epics"),
      count: counts.data?.epicsWithoutUseCase ?? 0,
      items: (gaps?.epicsWithoutUseCase ?? []).map((it) => ({
        kind: "epic" as const,
        number: it.number,
        title: it.title,
        pins: {
          page: "epic",
          item: { type: "epic" as const, value: String(it.number) },
        },
      })),
      action:
        firstEpic !== undefined && canWrite ? (
          <Button
            size="sm"
            variant="outlined"
            className="self-start"
            loading={technical.loading}
            onClick={() => void technical.run(firstEpic)}
          >
            <Wrench className="size-4" />
            {tr("requirements.trace.gap.technical", {
              args: [formatReference("epic", firstEpic)],
            })}
          </Button>
        ) : null,
    },
  ];

  return (
    <Card data-testid="coverage-gaps">
      <CardContent className="flex flex-col text-sm">
        <h3 className="mb-3 font-semibold">{tr("requirements.trace.gaps")}</h3>
        {sections.map((section) => {
          const long = section.items.length > GAP_PREVIEW;
          const all = expanded.has(section.key);
          const shown =
            long && !all ? section.items.slice(0, GAP_PREVIEW) : section.items;
          // Nothing to list: the zero is the whole answer.
          const open = section.count > 0 && opened.has(section.key);
          return (
            <section
              key={section.key}
              className="flex flex-col border-t"
              data-testid={`gap-${section.key}`}
            >
              {section.count > 0 ? (
                <button
                  type="button"
                  aria-expanded={open}
                  className="flex min-h-10 items-center gap-1 text-start font-medium"
                  onClick={() => setOpened(flip(section.key))}
                >
                  <ChevronRight
                    className={`text-muted-foreground size-4 shrink-0 transition-transform motion-reduce:transition-none ${
                      open ? "rotate-90" : ""
                    }`}
                  />
                  <span className="flex-1">{section.title}</span>
                  <span className="tabular-nums">{section.count}</span>
                </button>
              ) : (
                <div className="flex min-h-10 items-center gap-1 ps-5 font-medium">
                  <span className="flex-1">{section.title}</span>
                  <span className="tabular-nums">0</span>
                </div>
              )}
              {open && !gaps ? <Skeleton className="ms-5 mb-3 h-4" /> : null}
              {open && gaps ? (
                <div className="flex flex-col gap-1 ps-5 pb-3">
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
                      aria-expanded={all}
                      data-testid={`gap-${section.key}-toggle`}
                      onClick={() => setExpanded(flip(section.key))}
                    >
                      {all
                        ? tr("requirements.trace.gap.showLess")
                        : tr("requirements.trace.gap.showAll", {
                            args: [String(section.items.length)],
                          })}
                    </Button>
                  ) : null}
                  {section.action ?? null}
                </div>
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
const GAP_PREVIEW = 30;

export default CoverageGaps;
