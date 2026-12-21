import { Segmented } from "@alepha/ui";
import { IconFold, IconFoldDown, IconX } from "@tabler/icons-react";
import { useRouter, useRouterState } from "alepha/react/router";
import { type ReactNode, useState } from "react";

import { type DocProduct, trees } from "../../config/docs.ts";
import IconAction from "../shared/IconAction.tsx";
import DocsTree from "./DocsTree.tsx";
import { SIDEBAR_DEFAULT, SIDEBAR_WIDTH_VAR } from "./sidebarWidth.ts";

interface SidebarProps {
  /**
   * The width in pixels, once known. Until then the sidebar takes the width
   * the head's boot script stored in a CSS variable, so the prerendered page
   * already paints at the reader's width.
   */
  width?: number;
  isMobileDrawer?: boolean;
  /** The pane's resize handle, a `PaneResizer` on its right edge. */
  resizer?: ReactNode;
}

/**
 * The doc set the current URL belongs to.
 *
 * Read off the path rather than off the loaded page, because the sidebar
 * renders beside the route rather than inside it and has no access to its
 * loader data. `/bay/docs/...` and `/lore/docs/...` are the only two products
 * there are; everything else, `/docs/...` included, is the framework.
 */
const productOf = (path: string): DocProduct => {
  if (path.startsWith("/bay/docs")) return "bay";
  if (path.startsWith("/lore/docs")) return "lore";
  return "";
};

const DOC_PRODUCTS: Array<{
  id: DocProduct;
  label: string;
  href: string;
}> = [
  {
    id: "",
    label: "Framework",
    href: "/docs/guides-introduction",
  },
  {
    id: "lore",
    label: "Lore",
    href: "/lore/docs/start-introduction",
  },
  {
    id: "bay",
    label: "Bay",
    href: "/bay/docs/guides-introduction",
  },
];

const Sidebar = (props: SidebarProps) => {
  const { isMobileDrawer = false } = props;
  const width =
    props.width ?? `var(${SIDEBAR_WIDTH_VAR}, ${SIDEBAR_DEFAULT}px)`;
  const router = useRouter();
  const state = useRouterState();
  const currentProduct = productOf(state.url?.pathname ?? "");
  const [command, setCommand] = useState<{ open: boolean; seq: number }>();

  const expandAll = (open: boolean) =>
    setCommand((prev) => ({ open, seq: (prev?.seq ?? 0) + 1 }));

  return (
    <nav
      className={
        isMobileDrawer
          ? "flex h-full flex-col"
          : "sidebar-container relative flex flex-col"
      }
      aria-label="Documentation explorer"
      style={
        isMobileDrawer
          ? undefined
          : {
              width,
              minWidth: width,
              background: "var(--color-bg)",
              height: "100%",
            }
      }
    >
      {/* Product Docs Switcher */}
      <div className="border-border border-b p-2">
        <Segmented
          fullWidth
          size="sm"
          options={DOC_PRODUCTS.map((item) => ({
            value: item.id || "framework",
            label: item.label,
          }))}
          value={currentProduct || "framework"}
          onChange={(value) => {
            const target = DOC_PRODUCTS.find(
              (item) => (item.id || "framework") === value,
            );
            if (target) void router.push(target.href);
          }}
        />
      </div>

      {/* Explorer Header */}
      <div className="border-border text-muted-foreground flex items-center gap-1 border-b py-1 ps-4 pe-2 text-[11px] tracking-wider uppercase">
        <span className="flex-1">Explorer</span>
        <IconAction label="Expand all folders" onClick={() => expandAll(true)}>
          <IconFoldDown />
        </IconAction>
        <IconAction
          label="Collapse all folders"
          onClick={() => expandAll(false)}
        >
          <IconFold />
        </IconAction>
        {isMobileDrawer ? (
          <IconAction
            label="Close sidebar"
            onClick={() =>
              window.dispatchEvent(new CustomEvent("close-mobile-sidebar"))
            }
          >
            <IconX />
          </IconAction>
        ) : null}
      </div>

      {/* File Tree */}
      <div className="scroll-area flex-1 overflow-x-hidden overflow-y-auto p-2">
        <DocsTree
          key={currentProduct}
          nodes={trees[currentProduct]}
          command={command}
        />
      </div>

      {props.resizer}
    </nav>
  );
};

export default Sidebar;
