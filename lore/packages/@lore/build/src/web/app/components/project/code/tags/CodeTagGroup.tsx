import { type ReactNode, useEffect, useRef, useState } from "react";

import type { CodeTagCommits } from "../../../../../../api/schemas/codeTagCommitsSchema.ts";
import type { CodeTag } from "../../../../../../api/schemas/codeTagSchema.ts";
import { whenNear } from "../parts/whenNear.ts";
import CodeTagRelease from "./CodeTagRelease.tsx";
import { useCodeTagCommits } from "./useCodeTagCommits.ts";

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
  const node = useRef<HTMLDivElement>(null);
  const [near, setNear] = useState(false);
  const { tags, projectId } = props;
  const asks = !props.brought;
  useEffect(() => {
    if (node.current && asks && !near) {
      return whenNear(node.current, 400, () => setNear(true));
    }
  }, [asks, near]);
  const { data, error } = useCodeTagCommits({
    projectId,
    enabled: asks && near,
    part: tags.map((it) => it.sha).join(" "),
    from: tags[0]?.name,
    limit: tags.length,
  });
  const read = props.brought ?? data ?? (error ? [] : undefined);

  return (
    <div ref={node}>
      {tags.map((tag, index) => {
        const brought = read?.find((it) => it.tag === tag.name);
        return (
          <CodeTagRelease
            key={tag.name}
            projectSlug={props.projectSlug}
            projectId={projectId}
            tag={tag}
            previous={tags[index + 1]?.name ?? props.before}
            brought={
              // Its lines hold its place until the index has reached it.
              read && !brought?.indexing
                ? (brought ?? { commits: [], countCapped: false })
                : undefined
            }
            live={props.liveOf([tag.sha])}
            last={index === tags.length - 1 && !props.before}
          />
        );
      })}
    </div>
  );
};

export default CodeTagGroup;
