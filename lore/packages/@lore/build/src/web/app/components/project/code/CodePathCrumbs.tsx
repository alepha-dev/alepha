import { cn, CopyButton } from "@alepha/ui";
import type { I18n } from "@lore/core/web";
import { useI18n } from "alepha/react/i18n";
import { Link } from "alepha/react/router";

import { codeHref } from "./codeHref.ts";
import FileIcon from "./icons/FileIcon.tsx";
import FolderIcon from "./icons/FolderIcon.tsx";

export interface CodePathCrumbsProps {
  projectSlug: string;
  revision: string;
  path: string;
  /**
   * The path is a folder's.
   */
  folder?: boolean;
}

/**
 * `repo / dir / sub / file`, each folder a link to its tree (#Q4134), and
 * the path to copy. The folders give way before the file does, and a narrow
 * bar (the container, not the window) keeps the last one only.
 */
const CodePathCrumbs = (props: CodePathCrumbsProps) => {
  const { tr } = useI18n<I18n, "en">();
  const segments = props.path.split("/").filter(Boolean);
  return (
    <nav
      aria-label={tr("code.files.path")}
      className="flex min-w-0 items-center text-[13px]"
      data-testid="code-path"
    >
      <Link
        href={codeHref("tree", props.projectSlug, props.revision)}
        className={cn(
          "hover:bg-hover-weak min-w-6 shrink-[20] truncate rounded-md px-1.5 py-1",
          segments.length
            ? "text-muted-foreground @max-md:hidden"
            : "font-medium",
        )}
      >
        {props.projectSlug}
      </Link>
      {segments.map((segment, index) => {
        const last = index === segments.length - 1;
        const path = segments.slice(0, index + 1).join("/");
        return (
          <span
            key={path}
            className={cn(
              "flex min-w-0 items-center",
              last ? "min-w-14" : "min-w-7 shrink-[20] @max-md:hidden",
            )}
          >
            <span
              aria-hidden
              className="text-muted-foreground/60 @max-md:hidden"
            >
              /
            </span>
            {last ? (
              <span
                aria-current="page"
                className="flex min-w-0 items-center gap-1.5 px-1.5 py-1 font-medium"
              >
                {props.folder ? (
                  <FolderIcon name={segment} open />
                ) : (
                  <FileIcon path={path} />
                )}
                <span className="truncate">{segment}</span>
              </span>
            ) : (
              <Link
                href={codeHref("tree", props.projectSlug, props.revision, path)}
                className="hover:bg-hover-weak text-muted-foreground min-w-0 truncate rounded-md px-1.5 py-1"
              >
                {segment}
              </Link>
            )}
          </span>
        );
      })}
      {props.path && (
        <CopyButton
          value={props.path}
          size="icon-xs"
          variant="minimal"
          label={tr("code.files.copyPath")}
          tooltip
          className="text-muted-foreground ms-0.5"
        />
      )}
    </nav>
  );
};

export default CodePathCrumbs;
