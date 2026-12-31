import { useClient, useQuery } from "alepha/react";
import { type ReactNode, useEffect, useRef, useState } from "react";

import type { CodeBrowserController } from "../../../../../../api/controllers/CodeBrowserController.ts";
import type { CodeTagCommits } from "../../../../../../api/schemas/codeTagCommitsSchema.ts";
import type { CodeTag } from "../../../../../../api/schemas/codeTagSchema.ts";
import { whenNear } from "../parts/whenNear.ts";
import CodeTagRelease from "./CodeTagRelease.tsx";

export interface CodeTagGroupProps {
  projectId: number;
  projectSlug: string;
  /**
   * The tags of this group, the latest first.
   */
  tags: CodeTag[];
  /**
   * The tag after the last one here; absent when it is the first of all.
   */
  before?: string;
  /**
   * What they brought, when the page read it already.
   */
  brought?: CodeTagCommits[];
  liveOf: (shas: string[]) => ReactNode;
}

/**
 * A few tags read together, in one request, as the first of them is reached:
 * a read per tag was thirteen at once on a first screen (#Q6707).
 */
const CodeTagGroup = (props: CodeTagGroupProps) => {
  const api = useClient<CodeBrowserController>();
  const node = useRef<HTMLDivElement>(null);
  const [near, setNear] = useState(false);
  const { tags, projectId } = props;
  const asks = !props.brought;
  useEffect(() => {
    if (node.current && asks && !near) {
      return whenNear(node.current, 400, () => setNear(true));
    }
  }, [asks, near]);
  const from = tags[0]?.name;
  const { data, error } = useQuery(
    {
      enabled: asks && near,
      key: ["code-tag-commits", projectId, tags.map((it) => it.sha).join(" ")],
      handler: async () =>
        (
          await api.listCodeTagCommits({
            params: { projectId },
            query: { from, limit: tags.length },
          })
        ).tags,
      onError: () => {},
    },
    [asks, near, from],
  );
  const read = props.brought ?? data ?? (error ? [] : undefined);

  return (
    <div ref={node}>
      {tags.map((tag, index) => (
        <CodeTagRelease
          key={tag.name}
          projectSlug={props.projectSlug}
          projectId={projectId}
          tag={tag}
          previous={tags[index + 1]?.name ?? props.before}
          brought={
            read &&
            (read.find((it) => it.tag === tag.name) ?? {
              commits: [],
              countCapped: false,
            })
          }
          live={props.liveOf([tag.sha])}
          last={index === tags.length - 1 && !props.before}
        />
      ))}
    </div>
  );
};

export default CodeTagGroup;
