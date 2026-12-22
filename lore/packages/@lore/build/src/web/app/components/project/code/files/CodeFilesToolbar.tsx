import type { I18n } from "@lore/core/web";
import { useI18n } from "alepha/react/i18n";
import { PanelLeft } from "lucide-react";
import type { ReactNode } from "react";

import CodePathCrumbs from "../CodePathCrumbs.tsx";
import CodeIconButton from "../parts/CodeIconButton.tsx";
import { useCodePane } from "./useCodePane.ts";

export interface CodeFilesToolbarProps {
  projectSlug: string;
  revision: string;
  path: string;
  folder?: boolean;
  /**
   * What the page can do, at the end of the bar.
   */
  children?: ReactNode;
}

/**
 * The bar over a folder or a file: the tree's switch, where the page is, and
 * its actions.
 */
const CodeFilesToolbar = (props: CodeFilesToolbarProps) => {
  const { tr } = useI18n<I18n, "en">();
  const tree = useCodePane("tree");
  return (
    <div className="@container flex h-11 shrink-0 items-center gap-1 border-b px-2">
      <CodeIconButton
        icon={PanelLeft}
        label={tr("code.files.tree")}
        data-testid="code-tree-toggle"
        onClick={tree.toggle}
      />
      <CodePathCrumbs
        projectSlug={props.projectSlug}
        revision={props.revision}
        path={props.path}
        folder={props.folder}
      />
      <div className="ms-auto flex shrink-0 items-center gap-1">
        {props.children}
      </div>
    </div>
  );
};

export default CodeFilesToolbar;
