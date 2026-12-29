import { useClient, useQuery } from "alepha/react";

import type { RequirementController } from "../../../../api/controllers/RequirementController.ts";
import type { RequirementRowGroup } from "../../../../api/schemas/requirementRowGroupSchema.ts";
import type { RequirementRowsQuery } from "../../../../api/schemas/requirementRowsQuerySchema.ts";

/**
 * How many rows an opened group reads at first, and at each Show more.
 */
export const REQUIREMENT_PAGE = 50;

/**
 * The rows of the groups the reader opened (#E264), in one request. The rows
 * on screen stay while a newly opened group's are on their way.
 */
export const useRequirementRows = (
  projectId: number,
  query: RequirementRowsQuery,
): RequirementRowGroup[] => {
  const api = useClient<RequirementController>();
  const key = JSON.stringify(query);
  const rows = useQuery<RequirementRowGroup[]>(
    {
      key: ["requirements", projectId, "rows", key],
      enabled: projectId > 0 && query.groups.length > 0,
      keepPreviousData: true,
      handler: async () =>
        await api.getRequirementRows({ params: { projectId }, body: query }),
    },
    [api, projectId, key],
  );
  return rows.data ?? [];
};
