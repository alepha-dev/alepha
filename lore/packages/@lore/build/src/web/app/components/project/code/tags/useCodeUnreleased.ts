import type { Infer } from "alepha";
import { useClient, useQuery } from "alepha/react";

import type { CodeBrowserController } from "../../../../../../api/controllers/CodeBrowserController.ts";
import type { codeCompareSchema } from "../../../../../../api/schemas/codeCompareSchema.ts";
import type { CodeRepositoryDetail } from "../../../../../../api/schemas/codeRepositoryDetailSchema.ts";
import type { CodeSinceTag } from "../../../../../../api/schemas/codeSinceTagSchema.ts";

export interface CodeUnreleasedCommits extends CodeSinceTag {
  compare?: Infer<typeof codeCompareSchema>;
}

/**
 * What the default branch has since its newest tag, for the head of the Tags
 * page. Nothing is asked when a tag points at the branch's last commit: there
 * is nothing after it, and the page knows it at once.
 */
export const useCodeUnreleased = (
  projectId: number | undefined,
  detail: CodeRepositoryDetail | undefined,
) => {
  const api = useClient<CodeBrowserController>();
  const branch = detail?.repository.defaultBranch;
  const head = detail?.branches.find((it) => it.name === branch)?.sha;
  const tagged = detail?.tags.some((it) => it.sha === head);
  return useQuery<CodeUnreleasedCommits>(
    {
      enabled: Boolean(projectId && branch && !tagged),
      key: ["code-unreleased", projectId, head],
      handler: async () => {
        const params = { projectId: projectId ?? 0 };
        const since = await api.getCodeSinceTag({ params, query: {} });
        const compare =
          since.tag && since.commits > 0
            ? await api.getCodeCompare({
                params,
                query: { base: since.tag.name, head: branch ?? "" },
              })
            : undefined;
        return { ...since, compare };
      },
      onError: () => {},
    },
    [projectId, branch, head, tagged],
  );
};
