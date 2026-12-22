import { cn, PaneResizer, Skeleton } from "@alepha/ui";
import { flattenTree, TreeView } from "@alepha/ui/tree";
import { currentProjectAtom, type I18n } from "@lore/core/web";
import { useClient, useQuery, useStore } from "alepha/react";
import { useI18n } from "alepha/react/i18n";
import { useRouter } from "alepha/react/router";
import { ChevronsDownUp, FileDiff } from "lucide-react";
import { type ReactNode, useEffect, useMemo, useRef, useState } from "react";

import type { CodeBrowserController } from "../../../../../../api/controllers/CodeBrowserController.ts";
import { codeDrawerAtom } from "../../../../atoms/codeDrawerAtom.ts";
import { codeFilesAtom } from "../../../../atoms/codeFilesAtom.ts";
import { currentCodePlaceAtom } from "../../../../atoms/currentCodePlaceAtom.ts";
import { codeHref } from "../codeHref.ts";
import CodeRevisionMenu from "../CodeRevisionMenu.tsx";
import FileIcon from "../icons/FileIcon.tsx";
import FolderIcon from "../icons/FolderIcon.tsx";
import CodeIconButton from "../parts/CodeIconButton.tsx";
import { codeTree, foldersAbove } from "./codeTree.ts";
import { useCodePane } from "./useCodePane.ts";

export interface CodeFilesWorkspaceProps {
  children: ReactNode;
}

/**
 * The Files tab (#E257): the repository's tree, and the folder or the file
 * read beside it. Mounted by the layout around the pages, so the tree keeps
 * its scroll and its open folders from one file to the next.
 *
 * A dot marks what changed since the last tag, and the tree can show nothing
 * else.
 */
const CodeFilesWorkspace = (props: CodeFilesWorkspaceProps) => {
  const { tr } = useI18n<I18n, "en">();
  const api = useClient<CodeBrowserController>();
  const router = useRouter();
  const [project] = useStore(currentProjectAtom);
  const [place] = useStore(currentCodePlaceAtom);
  const [layout, setLayout] = useStore(codeFilesAtom);
  const [, setDrawer] = useStore(codeDrawerAtom);
  const pane = useCodePane("tree");
  const [dragged, setDragged] = useState<number | undefined>();
  const width = dragged ?? layout.width ?? TREE_WIDTH;
  const [onlyChanged, setOnlyChanged] = useState(false);
  const [open, setOpen] = useState<ReadonlySet<string>>(() => new Set());
  const scroller = useRef<HTMLDivElement>(null);
  const sha = place?.revision.sha;
  const path = place?.path ?? "";

  const { data: listed } = useQuery(
    {
      enabled: Boolean(project && sha),
      key: ["code-paths", project?.id, sha],
      handler: async () =>
        api.getCodePaths({
          params: { projectId: project!.id },
          query: { ref: sha! },
        }),
      onError: () => {},
    },
    [project?.id, sha],
  );
  const { data: since } = useQuery(
    {
      enabled: Boolean(project && sha),
      key: ["code-since-tag", project?.id, sha],
      handler: async () =>
        api.getCodeSinceTag({
          params: { projectId: project!.id },
          query: { ref: sha! },
        }),
      onError: () => {},
    },
    [project?.id, sha],
  );

  const full = useMemo(() => codeTree(listed?.paths ?? []), [listed]);
  const changed = useMemo(() => {
    const files = new Set(since?.diff?.files.map((it) => it.path));
    const kept = (listed?.paths ?? []).filter((it) => files.has(it));
    return {
      tree: codeTree(kept),
      rows: new Set([...kept, ...kept.flatMap(foldersAbove)]),
    };
  }, [listed, since]);
  const filtered = onlyChanged && since?.tag !== undefined;
  const tree = filtered ? changed.tree : full;

  // Where the page is, is open: its own folder, and every folder above it.
  const [followed, setFollowed] = useState<{ path: string; tree: unknown }>();
  if (followed?.path !== path || followed.tree !== full) {
    setFollowed({ path, tree: full });
    const above = [...foldersAbove(path), ...(path ? [path] : [])];
    setOpen(new Set([...open, ...above.map((it) => full.rowOf(it) ?? it)]));
  }

  const collapsed = useMemo(
    () => new Set(filtered ? [] : tree.folders.filter((it) => !open.has(it))),
    [tree, open, filtered],
  );
  const rows = useMemo(
    () => flattenTree(tree.nodes, collapsed),
    [tree, collapsed],
  );
  const selected = path ? tree.rowOf(path) : undefined;
  const drawn = rows.some((it) => it.node.id === selected);
  useEffect(() => {
    if (!drawn) return;
    scroller.current
      ?.querySelector('[role="treeitem"][aria-selected="true"]')
      ?.scrollIntoView?.({ block: "nearest" });
  }, [selected, drawn]);

  if (!project || !place) return props.children;
  const toggle = (id: string) =>
    setOpen((now) => {
      const next = new Set(now);
      if (!next.delete(id)) next.add(id);
      return next;
    });
  const marked = since?.tag
    ? tr("code.files.changed", { args: [since.tag.name] })
    : undefined;

  return (
    <div className="relative flex min-h-0 flex-1" data-testid="code-files">
      <aside
        aria-label={tr("code.tab.files")}
        className={cn(
          "bg-background relative flex max-w-[85vw] shrink-0 flex-col border-e",
          "max-[899px]:absolute max-[899px]:inset-y-0 max-[899px]:start-0 max-[899px]:z-20 max-[899px]:shadow-xl",
          !pane.column && "min-[900px]:hidden",
          !pane.drawer && "max-[899px]:hidden",
        )}
        style={{ width }}
      >
        <div className="flex h-11 shrink-0 items-center gap-1 px-2">
          <CodeRevisionMenu
            projectSlug={project.slug}
            revision={place.revision}
            kind={place.kind}
            path={path}
          />
          <div className="ms-auto flex shrink-0">
            {marked && (
              <CodeIconButton
                icon={FileDiff}
                label={marked}
                pressed={onlyChanged}
                data-testid="code-only-changed"
                onClick={() => setOnlyChanged(!onlyChanged)}
              />
            )}
            <CodeIconButton
              icon={ChevronsDownUp}
              label={tr("code.files.collapse")}
              onClick={() => setOpen(new Set())}
            />
          </div>
        </div>
        <div
          ref={scroller}
          className="min-h-0 flex-1 overflow-y-auto pb-6"
          data-testid="code-files-tree"
        >
          {!listed ? (
            <div className="flex flex-col gap-2 px-3 pt-1">
              {[70, 55, 80, 60, 45, 65].map((it) => (
                <Skeleton
                  key={it}
                  className="h-4"
                  style={{ width: `${it}%` }}
                />
              ))}
            </div>
          ) : (
            <TreeView
              label={tr("code.tab.files")}
              rows={rows}
              collapsed={collapsed}
              selectedId={selected}
              onToggle={toggle}
              onSelect={(node) => {
                // The folder already on the page: its row opens and closes.
                if (node.branch && node.id === selected) {
                  toggle(node.id);
                  return;
                }
                if (!node.branch) setDrawer({});
                void router.push(
                  codeHref(
                    node.branch ? "tree" : "blob",
                    project.slug,
                    place.revision.name,
                    node.id,
                  ),
                );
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
              renderTrailing={(node) =>
                marked &&
                changed.rows.has(node.id) &&
                (!node.branch || collapsed.has(node.id)) ? (
                  <span
                    title={marked}
                    data-testid="code-changed-dot"
                    className="bg-primary me-1.5 size-1.5 shrink-0 rounded-full"
                  />
                ) : null
              }
            />
          )}
          {listed?.truncated && (
            <p className="text-muted-foreground px-3 pt-2 text-xs">
              {tr("code.files.truncated", {
                args: [String(listed.paths.length)],
              })}
            </p>
          )}
        </div>
        <PaneResizer
          width={width}
          onResize={setDragged}
          onWidth={(next) => {
            setDragged(undefined);
            setLayout({ ...layout, width: next });
          }}
          onCancel={() => setDragged(undefined)}
          minWidth={200}
          maxWidth={460}
          defaultWidth={TREE_WIDTH}
          side="right"
          quiet
        />
      </aside>
      <div className="flex min-w-0 flex-1">{props.children}</div>
    </div>
  );
};

export default CodeFilesWorkspace;

const TREE_WIDTH = 272;
