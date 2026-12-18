import { Badge } from "@alepha/ui";
import {
  canInProject,
  capabilityOption,
  currentProjectAtom,
  type ResourceRailSubject,
} from "@lore/core/web";
import { useClient, useQuery, useStore } from "alepha/react";
import { Link } from "alepha/react/router";
import type { ReactNode } from "react";

import type { RequirementCoverageController } from "../../../../api/controllers/RequirementCoverageController.ts";

/**
 * Requirements rail row registered for pull requests (`ResourceRailRegistry`,
 * #Q5445): shows use cases and requirements covered by the epics linked to
 * this pull request.
 */
export const usePullRequestRequirementsRow = (
  subject: ResourceRailSubject,
): ReactNode | undefined => {
  const [project] = useStore(currentProjectAtom);
  const api = useClient<RequirementCoverageController>();
  const epicNumbers = subject.epicNumbers ?? [];
  const enabled =
    project !== undefined &&
    epicNumbers.length > 0 &&
    capabilityOption(project, "plan", "requirements") &&
    canInProject(project, "requirement:read");

  const query = useQuery(
    {
      key: [
        "pr-requirements-coverage",
        subject.projectId,
        epicNumbers.join(","),
      ],
      enabled,
      handler: () =>
        api.getEpicRequirementCoverage({
          params: { projectId: subject.projectId },
          body: { epicNumbers },
        }),
      onError: () => {},
    },
    [api, subject.projectId, epicNumbers.join(","), enabled],
  );

  if (!project || !query.data) return undefined;
  const { useCases, requirements } = query.data;
  if (useCases.length === 0 && requirements.length === 0) return undefined;

  return (
    <div
      className="flex flex-col gap-1.5"
      data-testid="pr-rail-requirements-coverage"
    >
      {useCases.length > 0 && (
        <div className="flex flex-wrap gap-1">
          {useCases.map((uc) => (
            <Link
              key={uc.number}
              href={`/${project.slug}/requirements/use-cases/${uc.number}`}
              title={uc.title}
            >
              <Badge variant="outline" className="font-mono text-xs">
                #U{uc.number}
              </Badge>
            </Link>
          ))}
        </div>
      )}
      {requirements.length > 0 && (
        <div className="flex flex-wrap gap-1">
          {requirements.map((req) => (
            <Link
              key={req.number}
              href={`/${project.slug}/requirements?requirement=${req.number}`}
              title={req.statement}
            >
              <Badge
                variant="tint"
                tone={
                  req.status === "verified"
                    ? "success"
                    : req.status === "failing"
                      ? "danger"
                      : "neutral"
                }
                className="font-mono text-xs"
              >
                #S{req.number}
              </Badge>
            </Link>
          ))}
        </div>
      )}
    </div>
  );
};
