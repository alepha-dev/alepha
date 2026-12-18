import { cn } from "@alepha/ui";
import {
  currentProjectAtom,
  ElementReferenceRegistry,
  formatReference,
} from "@lore/core/web";
import { useClient, useInject, useQuery, useStore } from "alepha/react";
import { useI18n } from "alepha/react/i18n";
import { Link } from "alepha/react/router";
import { ArrowUpRight, ChevronRight, Repeat } from "lucide-react";
import type { MouseEvent } from "react";

import type { UseCaseController } from "../../../../api/controllers/UseCaseController.ts";
import type { UseCaseResource } from "../../../../api/schemas/useCaseResourceSchema.ts";
import {
  MAX_SCENARIO_REF_DEPTH,
  USE_CASE_STATUS_ICON_COLOR,
  useCaseHrefOf,
  useScenarioRefs,
} from "./scenarioRefs.ts";
import {
  USE_CASE_STATUS_ICONS,
  USE_CASE_STATUS_LABEL_KEYS,
} from "./useCaseLabels.ts";

export interface ScenarioRefChipProps {
  number: number;
  /**
   * Unique slot key for this chip occurrence (e.g. `"3:1"`, `"3.3:3"`).
   */
  slotKey?: string;
  /**
   * Nesting depth if this chip unfolds (1 for top-level steps).
   */
  depth?: number;
  /**
   * Use case numbers already open along this branch, for loop detection.
   */
  ancestors?: ReadonlySet<number>;
  /**
   * Interactive chips unfold on plain click (Steps view); non-interactive
   * chips act as plain links to the page (Lanes and alternatives).
   */
  interactive?: boolean;
}

/**
 * Inline chip for a `[[#U<n>]]` reference inside a scenario step (#Q5270):
 * status icon, `#U<n>`, truncated title, and chevron (or loop icon on a
 * cycle, or external arrow in Lanes / alternatives). Hovering triggers the
 * existing `WikiLinkHoverProvider` preview; Ctrl/Cmd/Shift-click opens the
 * page as a normal link.
 */
const ScenarioRefChip = (props: ScenarioRefChipProps) => {
  const { tr } = useI18n();
  const [project] = useStore(currentProjectAtom);
  const references = useInject(ElementReferenceRegistry);
  const useCaseApi = useClient<UseCaseController>();
  const refs = useScenarioRefs();

  const projectId = refs?.projectId ?? project?.id ?? 0;
  const projectSlug = refs?.projectSlug ?? project?.slug ?? "";
  const depth = props.depth ?? 1;

  // Shares the `wikilink-preview` cache key with `UseCaseReferencePreview`
  // and `ScenarioRefExpansion` so hovering or unfolding costs no extra read.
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
  const label = formatReference("usecase", props.number);
  const href = useCaseHrefOf(references, projectSlug, props.number);
  const isLoop = Boolean(
    props.interactive && props.ancestors?.has(props.number),
  );
  const canUnfold = Boolean(
    props.interactive &&
    !isLoop &&
    props.slotKey &&
    depth <= MAX_SCENARIO_REF_DEPTH &&
    refs,
  );
  const open =
    canUnfold && refs && props.slotKey
      ? refs.isOpen(props.slotKey, depth)
      : false;

  const StatusIcon = cited
    ? (USE_CASE_STATUS_ICONS[cited.status] as typeof ChevronRight)
    : undefined;

  const handleClick = (event: MouseEvent<HTMLAnchorElement>) => {
    if (!props.interactive) return;
    // Ctrl/Cmd/Shift/Alt-click or non-primary button opens the page normally.
    if (
      event.metaKey ||
      event.ctrlKey ||
      event.shiftKey ||
      event.altKey ||
      event.button !== 0
    ) {
      return;
    }
    if (isLoop) {
      event.preventDefault();
      return;
    }
    if (canUnfold && refs && props.slotKey) {
      event.preventDefault();
      refs.toggle(props.slotKey, depth);
    }
  };

  const titleText = isLoop
    ? tr("requirements.usecase.refs.cycle")
    : cited
      ? `${tr(USE_CASE_STATUS_LABEL_KEYS[cited.status])} · ${cited.title}`
      : label;

  return (
    <Link
      href={href}
      onClick={handleClick}
      aria-expanded={canUnfold ? open : undefined}
      data-testid="scenario-ref"
      data-ref-number={String(props.number)}
      data-cycle={isLoop ? "true" : undefined}
      title={titleText}
      className={cn(
        "mx-0.5 inline-flex max-w-[min(10rem,100%)] min-w-0 items-center gap-1 rounded-full border px-1.5 align-baseline text-xs leading-5 no-underline transition-colors",
        open
          ? "border-primary bg-primary text-primary-foreground"
          : "border-primary/30 bg-primary/5 text-primary hover:bg-primary/10",
      )}
    >
      {StatusIcon && cited ? (
        <StatusIcon
          className={cn(
            "size-3 shrink-0",
            !open && USE_CASE_STATUS_ICON_COLOR[cited.status],
          )}
        />
      ) : null}
      <span
        className={cn(
          "shrink-0 font-mono text-[11px]",
          !open && "text-muted-foreground",
        )}
      >
        {label}
      </span>
      {cited ? <span className="truncate">{cited.title}</span> : null}
      {isLoop ? (
        <Repeat className="size-3 shrink-0" />
      ) : canUnfold ? (
        <ChevronRight
          className={cn(
            "size-3 shrink-0 transition-transform",
            open && "rotate-90",
          )}
        />
      ) : (
        <ArrowUpRight className="size-3 shrink-0" />
      )}
    </Link>
  );
};

export default ScenarioRefChip;
