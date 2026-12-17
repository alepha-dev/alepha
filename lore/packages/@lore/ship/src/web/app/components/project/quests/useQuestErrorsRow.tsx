import { HoverCard, HoverCardContent, HoverCardTrigger } from "@alepha/ui";
import {
  canInProject,
  currentProjectAtom,
  hasCapability,
  type ResourceRailSubject,
} from "@lore/core/web";
import { useClient, useQuery, useStore } from "alepha/react";
import { useI18n } from "alepha/react/i18n";
import { Link, useRouter } from "alepha/react/router";
import type { ReactNode } from "react";

import type { ProjectErrorController } from "../../../../../api/controllers/ProjectErrorController.ts";

/**
 * The quest rail's Errors row (#Q5385), registered by `DeployShell` on core's
 * `ResourceRailRegistry`: shows every error group linked to this quest
 * (`status = "quest:<id>"`). Returns `undefined` (no row) when Ship is off,
 * the reader lacks `error:read`, or no errors are linked.
 */
export const useQuestErrorsRow = (
  subject: ResourceRailSubject,
): ReactNode | undefined => {
  const { tr } = useI18n();
  const [project] = useStore(currentProjectAtom);
  const router = useRouter();
  const api = useClient<ProjectErrorController>();
  const enabled =
    hasCapability(project, "ship") && canInProject(project, "error:read");

  const { data } = useQuery(
    {
      enabled,
      key: ["quest-errors", subject.projectId, subject.number],
      handler: () =>
        api.listQuestErrors({
          params: { projectId: subject.projectId, shortId: subject.number },
        }),
      // A failure costs the row, not the page.
      onError: () => {},
    },
    [api, subject.projectId, subject.number],
  );

  if (!enabled || !project || !data?.items.length) {
    return undefined;
  }

  const errors = data.items;
  const first = errors[0];
  const labelOf = (item: (typeof errors)[number]) =>
    `B${item.id} · ${item.violation ? item.violation.rule : item.name}`;

  if (errors.length === 1) {
    return (
      <Link
        data-testid="quest-errors-summary"
        className="focus-visible:ring-ring/50 inline-flex min-w-0 items-center gap-1.5 rounded-sm text-sm outline-none hover:underline focus-visible:ring-[3px]"
        href={router.path("projectError", {
          params: { projectSlug: project.slug, errorId: String(first.id) },
        })}
      >
        <span className="truncate">{labelOf(first)}</span>
      </Link>
    );
  }

  return (
    <HoverCard>
      <HoverCardTrigger
        delay={150}
        render={
          <button
            type="button"
            aria-label={tr("quest.errors.summary", { args: [errors.length] })}
            data-testid="quest-errors-summary"
            className="focus-visible:ring-ring/50 inline-flex min-w-0 items-center gap-1.5 rounded-sm text-sm outline-none focus-visible:ring-[3px]"
          />
        }
      >
        <span className="truncate">{labelOf(first)}</span>
        <span className="text-muted-foreground shrink-0 tabular-nums">
          +{errors.length - 1}
        </span>
      </HoverCardTrigger>
      <HoverCardContent
        side="bottom"
        align="end"
        className="flex w-auto max-w-96 min-w-64 flex-col gap-1.5"
        data-testid="quest-errors-card"
      >
        {errors.map((item) => (
          <div
            key={item.id}
            className="flex items-baseline justify-between gap-4"
            data-testid={`quest-error-${item.id}`}
          >
            <Link
              className="truncate font-medium hover:underline"
              href={router.path("projectError", {
                params: {
                  projectSlug: project.slug,
                  errorId: String(item.id),
                },
              })}
            >
              {labelOf(item)}
            </Link>
            <span className="text-muted-foreground shrink-0 text-xs tabular-nums">
              x{item.count}
            </span>
          </div>
        ))}
      </HoverCardContent>
    </HoverCard>
  );
};
