import type { Infer } from "alepha";
import { useClient, useQuery } from "alepha/react";
import { useState } from "react";

import type { CodeBrowserController } from "../../../../../../api/controllers/CodeBrowserController.ts";
import type { codeBlameSchema } from "../../../../../../api/schemas/codeBlameSchema.ts";

/**
 * Who wrote each line of a file at a commit, for `CodeViewer`'s stripe. Read
 * after the file has drawn, and quietly: a file whose blame fails reads the
 * same, without a stripe.
 *
 * While the walk finishes as a job (`pending`) it is asked again every two
 * seconds, and never once the answer is final; the query skips its ticks on
 * a hidden tab (#Q3860).
 */
export const useCodeBlame = (
  projectId: number | undefined,
  file: { sha: string; path: string } | undefined,
): Infer<typeof codeBlameSchema> | undefined => {
  const api = useClient<CodeBrowserController>();
  const [pending, setPending] = useState(false);
  const { data } = useQuery(
    {
      enabled: Boolean(projectId && file),
      key: ["code-blame", projectId, file?.sha, file?.path],
      runEvery: pending ? [2, "seconds"] : undefined,
      handler: async () => {
        const next = await api.getCodeBlame({
          params: { projectId: projectId! },
          query: { ref: file!.sha, path: file!.path },
        });
        setPending(next.status === "pending");
        return next;
      },
      onError: () => setPending(false),
    },
    [projectId, file?.sha, file?.path, pending],
  );
  // A previous file's answer, held while the next one loads, is not this
  // file's.
  return data && data.path === file?.path && data.revision.sha === file.sha
    ? data
    : undefined;
};
