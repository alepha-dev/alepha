import { Button, Spinner } from "@alepha/ui";
import type { HostJobController } from "@lore/core/api";
import { currentProjectAtom } from "@lore/core/web";
import { useClient, useQuery, useStore } from "alepha/react";
import { useI18n } from "alepha/react/i18n";
import { useRouter } from "alepha/react/router";
import { useEffect } from "react";

export interface ProjectJobRedirectProps {
  jobId: string;
}

/**
 * Clean redirect from `/:projectSlug/jobs/:jobId` (#E236 Review Decision 3,
 * #Q5600):
 * - Session-backed prompt & agent runs redirect to
 *   `/:projectSlug/agents/:sessionRoomId` (preserving `?land=<number>`).
 * - `kind: "ci"` jobs redirect to `/:projectSlug/code/:repoSlug/ci/runs/:runId`.
 * - Missing or historical pre-#E236 jobs without a backing session render a
 *   clean not-found fallback linking to Agents and Settings > Prompts > Jobs.
 */
const ProjectJobRedirect = (props: ProjectJobRedirectProps) => {
  const { tr } = useI18n();
  const api = useClient<HostJobController>();
  // Cross-package route names (`projectAgentConversation`, `projectAgents`,
  // `projectSettingsPromptJobs`) live in `apps/lore` and `@lore/prompts`.
  const router = useRouter<any>();
  const [project] = useStore(currentProjectAtom);
  const slug = project?.slug ?? String(project?.id ?? "");

  const landAsked = Number(router.query?.land);
  const land =
    Number.isInteger(landAsked) && landAsked > 0 ? landAsked : undefined;

  const jobQuery = useQuery(
    {
      key: ["host-job-redirect", props.jobId],
      enabled: Boolean(props.jobId),
      handler: () => api.getJob({ params: { jobId: props.jobId } }),
      onError: () => {},
    },
    [api, props.jobId],
  );

  const row = jobQuery.data;

  useEffect(() => {
    if (!row || !slug) return;
    if (row.sessionRoomId) {
      void router.push("projectAgentConversation", {
        params: { projectSlug: slug, conversationId: row.sessionRoomId },
        ...(land ? { query: { land: String(land) } } : {}),
        replace: true,
      });
      return;
    }
    if (row.ciRunTarget) {
      void router.push(
        `/${slug}/code/${row.ciRunTarget.repoSlug}/ci/runs/${row.ciRunTarget.runId}`,
        { replace: true },
      );
    }
  }, [row, slug, land, router]);

  if (jobQuery.loading || row?.sessionRoomId || row?.ciRunTarget) {
    return (
      <div
        data-testid="project-job-redirecting"
        className="flex h-full min-h-48 items-center justify-center"
      >
        <Spinner className="size-5" />
      </div>
    );
  }

  return (
    <div
      data-testid="project-job-not-found"
      className="flex h-full min-h-64 flex-col items-center justify-center gap-3 p-6 text-center"
    >
      <p className="text-muted-foreground text-sm">{tr("jobs.notFound")}</p>
      <div className="flex items-center gap-2">
        <Button
          type="button"
          variant="outlined"
          size="sm"
          onClick={() =>
            void router.push("projectAgents", {
              params: { projectSlug: slug },
            })
          }
        >
          {tr("project.mode.agents")}
        </Button>
        <Button
          type="button"
          variant="minimal"
          size="sm"
          onClick={() =>
            void router.push("projectSettingsPromptJobs", {
              params: { projectSlug: slug },
            })
          }
        >
          {tr("jobs.title")}
        </Button>
      </div>
    </div>
  );
};

export default ProjectJobRedirect;
