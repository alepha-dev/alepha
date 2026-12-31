/**
 * Canonical in-app URL for a host job (#E236, #Q5600):
 * - Session-backed prompt / free-text agent runs open their `Job` Agent Session
 *   (`/<projectSlug>/sessions/:sessionRoomId`, preserving `?land=<number>`).
 * - `kind: "ci"` jobs open their Lore CI run page
 *   (`/<projectSlug>/settings/pipelines/runs/:runId`).
 * - Fallback `/<projectSlug>/jobs/:jobId` cleanly redirects via `PromptsRouter`.
 */
export const jobHref = (
  projectSlug: string,
  job: {
    id: string;
    sessionRoomId?: string;
    ciRunTarget?: { runId: string };
  },
  options?: { land?: number },
): `/${string}` => {
  const landQuery =
    options?.land && Number.isInteger(options.land) && options.land > 0
      ? `?land=${options.land}`
      : "";
  if (job.sessionRoomId) {
    return `/${projectSlug}/sessions/${job.sessionRoomId}${landQuery}`;
  }
  if (job.ciRunTarget) {
    return `/${projectSlug}/settings/pipelines/runs/${job.ciRunTarget.runId}`;
  }
  return `/${projectSlug}/jobs/${job.id}${landQuery}`;
};
