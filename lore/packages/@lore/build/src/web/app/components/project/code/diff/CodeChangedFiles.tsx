import { flattenTree, TreeView } from "@alepha/ui/tree";
import type { I18n } from "@lore/core/web";
import { useI18n } from "alepha/react/i18n";
import { useEffect, useMemo, useRef, useState } from "react";

import FileIcon from "../icons/FileIcon.tsx";
import FolderIcon from "../icons/FolderIcon.tsx";
import CodeDelta from "../parts/CodeDelta.tsx";
import type { DiffFiles } from "./diffFiles.ts";

export interface CodeChangedFilesProps {
  changed: DiffFiles;
  /**
   * The file being read.
   */
  selected?: string;
  onPick: (path: string) => void;
}

/**
 * The files a diff changes, as a tree with what each one gained and lost.
 */
const CodeChangedFiles = (props: CodeChangedFilesProps) => {
  const { tr } = useI18n<I18n, "en">();
  const { files, tree, additions, deletions } = props.changed;
  const [collapsed, setCollapsed] = useState<ReadonlySet<string>>(new Set());
  const rows = useMemo(
    () => flattenTree(tree.nodes, collapsed),
    [tree, collapsed],
  );
  const by = useMemo(() => new Map(files.map((it) => [it.path, it])), [files]);
  const scroller = useRef<HTMLDivElement>(null);
  useEffect(() => {
    scroller.current
      ?.querySelector('[role="treeitem"][aria-selected="true"]')
      ?.scrollIntoView?.({ block: "nearest" });
  }, [props.selected]);

  return (
    <>
      <div className="flex h-11 shrink-0 items-center gap-2 px-4 text-[13px] font-medium">
        <span data-testid="code-diff-count">
          {files.length === 1
            ? tr("code.commits.files.one")
            : tr("code.commits.files", { args: [String(files.length)] })}
        </span>
        <CodeDelta
          additions={additions}
          deletions={deletions}
          className="ms-auto"
        />
      </div>
      <div
        ref={scroller}
        className="min-h-0 flex-1 overflow-y-auto pb-6"
        data-testid="code-diff-list"
      >
        <TreeView
          label={tr("code.diff.changed")}
          rows={rows}
          collapsed={collapsed}
          selectedId={props.selected}
          onToggle={(id) =>
            setCollapsed((now) => {
              const next = new Set(now);
              if (!next.delete(id)) next.add(id);
              return next;
            })
          }
          onSelect={(node) => {
            if (!node.branch) props.onPick(node.id);
          }}
          renderIcon={(node, state) =>
            node.branch ? (
              <FolderIcon
                name={node.name.slice(node.name.lastIndexOf("/") + 1)}
                open={!state.collapsed}
              />
            ) : (
              <FileIcon path={node.id} />
            )
          }
          renderLabel={(node) => (
            <span className="text-[13px]">{node.name}</span>
          )}
          renderTrailing={(node) => {
            const file = by.get(node.id);
            return file ? (
              <CodeDelta
                additions={file.additions ?? 0}
                deletions={file.deletions ?? 0}
                className="me-2"
              />
            ) : null;
          }}
        />
      </div>
    </>
  );
};

export default CodeChangedFiles;
