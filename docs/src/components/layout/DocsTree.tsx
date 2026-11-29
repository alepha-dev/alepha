import {
  buildTree,
  flattenTree,
  type TreeItem,
  type TreeNode,
  TreeView,
} from "@alepha/ui/tree";
import { IconFile, IconFolder, IconFolderOpen } from "@tabler/icons-react";
import { useRouter, useRouterState } from "alepha/react/router";
import { type MouseEvent, useMemo, useState } from "react";

import type { DocNode } from "../../config/docs.ts";

interface DocLeaf {
  href?: string;
  asset?: string;
}

export interface DocsTreeProps {
  nodes: DocNode[];
  /**
   * Bumped by the Explorer's expand-all and collapse-all buttons, with the
   * state they asked for: `true` opens every folder, `false` closes them.
   */
  command?: { open: boolean; seq: number };
}

/** Every node of the doc tree, flattened, with an id unique across folders. */
const toItems = (nodes: DocNode[], parentId?: string): TreeItem<DocLeaf>[] =>
  nodes.flatMap((node) => {
    const id = parentId ? `${parentId}/${node.slug}` : node.slug;
    const branch = (node.children?.length ?? 0) > 0;
    return [
      {
        id,
        name: node.name,
        parentId,
        branch,
        data: { href: node.href, asset: node.asset },
      },
      ...(branch ? toItems(node.children ?? [], id) : []),
    ];
  });

/** The ids of the folders above `id`, outermost first. */
const ancestorsOf = (id: string): string[] => {
  const parts = id.split("/");
  return parts.slice(0, -1).map((_, i) => parts.slice(0, i + 1).join("/"));
};

/**
 * The documentation explorer: the doc set as a `TreeView`, the same tree
 * Lore's folio sidebar draws.
 *
 * Each label is a real link, so a crawler follows the tree and a modified
 * click opens a tab; a plain click is the row's, which routes in place.
 */
const DocsTree = (props: DocsTreeProps) => {
  const router = useRouter();
  // Read for the re-render on navigation; the comparison is the router's.
  useRouterState();

  const { nodes, order, branchIds } = useMemo(() => {
    const items = toItems(props.nodes);
    const position = new Map(items.map((item, i) => [item.id, i]));
    return {
      // Keep the generator's order: it sorts by the files' numeric prefixes,
      // which an alphabetical sort would undo.
      nodes: buildTree(
        items,
        (a, b) => (position.get(a.id) ?? 0) - (position.get(b.id) ?? 0),
      ),
      order: items,
      branchIds: items.filter((item) => item.branch).map((item) => item.id),
    };
  }, [props.nodes]);

  // `$primitive` pages may carry `%24` in the URL and `$` in the tree, so the
  // router compares, never the strings.
  const matches = (href: string) =>
    router.isActive(href) ||
    (href.startsWith("/docs/") && router.isActive(`/framework${href}`));
  const activeId = order.find(
    (item) => !item.branch && item.data?.href && matches(item.data.href),
  )?.id;

  const [collapsed, setCollapsed] = useState<ReadonlySet<string>>(() => {
    const open = new Set(activeId ? ancestorsOf(activeId) : []);
    return new Set(branchIds.filter((id) => !open.has(id)));
  });

  // Expand all / collapse all from the Explorer header.
  const [appliedCommand, setAppliedCommand] = useState(props.command?.seq);
  if (props.command && props.command.seq !== appliedCommand) {
    setAppliedCommand(props.command.seq);
    setCollapsed(new Set(props.command.open ? [] : branchIds));
  }

  // Reveal the page a navigation lands on, without closing anything.
  const [revealed, setRevealed] = useState(activeId);
  if (activeId !== revealed) {
    setRevealed(activeId);
    const hidden = activeId
      ? ancestorsOf(activeId).filter((id) => collapsed.has(id))
      : [];
    if (hidden.length > 0) {
      setCollapsed(
        (prev) => new Set([...prev].filter((id) => !hidden.includes(id))),
      );
    }
  }

  const rows = useMemo(() => flattenTree(nodes, collapsed), [nodes, collapsed]);

  const toggle = (id: string) =>
    setCollapsed((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });

  const open = (node: TreeNode<DocLeaf>) => {
    if (node.branch) {
      toggle(node.id);
      return;
    }
    const href = node.data?.href;
    if (!href) return;
    window.dispatchEvent(new CustomEvent("close-mobile-sidebar"));
    if (node.data?.asset) {
      window.location.href = href;
    } else {
      void router.push(href);
    }
  };

  // A modified click is the browser's (a new tab); a plain one is the row's.
  const onLinkClick = (event: MouseEvent<HTMLAnchorElement>) => {
    if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) {
      event.stopPropagation();
      return;
    }
    event.preventDefault();
  };

  return (
    <TreeView<DocLeaf>
      label="Documentation files"
      rows={rows}
      collapsed={collapsed}
      selectedId={activeId}
      onSelect={(node) => open(node)}
      onToggle={toggle}
      renderIcon={(node, state) => {
        const Icon = node.branch
          ? state.collapsed
            ? IconFolder
            : IconFolderOpen
          : IconFile;
        return (
          <Icon
            className={
              node.branch
                ? "size-3.5 shrink-0 text-[var(--color-amber)]"
                : "size-3.5 shrink-0 text-[var(--color-cyan)]"
            }
            aria-hidden="true"
          />
        );
      }}
      renderLabel={(node) => {
        const name = node.name.toLowerCase();
        if (node.branch || !node.data?.href) return name;
        return (
          <a
            href={node.data.href}
            onClick={onLinkClick}
            className="text-inherit no-underline"
            tabIndex={-1}
          >
            {name}
            <span className="text-muted-foreground">
              .{node.data.asset || "md"}
            </span>
          </a>
        );
      }}
    />
  );
};

export default DocsTree;
