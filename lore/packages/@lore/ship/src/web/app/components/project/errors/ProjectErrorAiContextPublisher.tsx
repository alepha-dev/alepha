import { useProjectAiContext } from "@lore/core/web";

import type { ProjectErrorDetail } from "../../../../../api/schemas/projectErrorDetailSchema.ts";

export interface ProjectErrorAiContextPublisherProps {
  detail: ProjectErrorDetail;
}

/**
 * Tells an assistant turn sent from an error's page which error it is
 * looking at (#Q4565), so "this error" needs no id typed: the assistant
 * reads it whole with `error_get`. Renders nothing.
 *
 * ⚠️ Never the error's `name`, `message`, `stack` or `sourceUrl`: they come
 * from an application's runtime, open to anyone, and `shown` travels as
 * what project members wrote. Only what Lore itself counted and decided.
 */
const ProjectErrorAiContextPublisher = (
  props: ProjectErrorAiContextPublisherProps,
) => {
  const detail = props.detail;
  const error = detail.error;
  useProjectAiContext("error", {
    kind: "error",
    errorId: error.id,
    source: detail.kind,
    status: error.status,
    origin: error.origin,
    count: error.count,
    firstSeenAt: error.firstSeenAt,
    lastSeenAt: error.lastSeenAt,
    trusted: Boolean(error.trustedAt),
    apps: detail.apps.map((it) => it.label),
    quest: detail.quest ? `#Q${detail.quest.shortId}` : undefined,
  });
  return null;
};

export default ProjectErrorAiContextPublisher;
