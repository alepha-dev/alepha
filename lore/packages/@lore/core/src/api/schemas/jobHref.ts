/**
 * Canonical in-app URL for a host job (#E236, #Q5600):
 * - Session-backed prompt / free-text agent runs open their `Job` Agent Session
 *   (`/<projectSlug>/agents/:sessionRoomId`, preserving `?land=<number>`).
 * - `kind: "ci"` jobs open their Lore CI run page
 *   (`/<projectSlug>/code/:repoSlug/ci/runs/:runId`).
 * - Fallback `/<projectSlug>/jobs/:jobId` cleanly redirects via `PromptsRouter`.
 */
export const jobHref = (
  projectSlug: string,
  job: {
    id: string;
    sessionRoomId?: string;
    ciRunTarget?: { repoSlug: string; runId: string };
  },
  options?: { land?: number },
): `/${string}` => {
  const landQuery =
    options?.land && Number.isInteger(options.land) && options.land > 0
      ? `?land=${options.land}`
      : "";
  if (job.sessionRoomId) {
    return `/${projectSlug}/agents/${job.sessionRoomId}${landQuery}`;
  }
  if (job.ciRunTarget) {
    return `/${projectSlug}/code/${job.ciRunTarget.repoSlug}/ci/runs/${job.ciRunTarget.runId}`;
  }
  return `/${projectSlug}/jobs/${job.id}${landQuery}`;
};
