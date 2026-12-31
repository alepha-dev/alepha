import {
  Button,
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuGroup,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@alepha/ui";
import type { I18n } from "@lore/core/web";
import type { Infer } from "alepha";
import { useStore } from "alepha/react";
import { useI18n } from "alepha/react/i18n";
import { useRouter } from "alepha/react/router";
import { GitBranch, Tag } from "lucide-react";

import type { codeRevisionSchema } from "../../../../../api/schemas/codeRevisionSchema.ts";
import { currentCodeRepoAtom } from "../../../atoms/currentCodeRepoAtom.ts";
import { type CodePageKind, codeHref } from "./codeHref.ts";

export interface CodeRevisionMenuProps {
  projectSlug: string;
  revision: Infer<typeof codeRevisionSchema>;
  kind?: CodePageKind;
  path?: string;
  /**
   * Where picking a name goes, for a page that is not one `kind` at a
   * revision.
   */
  hrefOf?: (name: string) => `/${string}`;
}

/**
 * Which branch or tag a code page reads (#Q4134): every branch and tag of
 * the repository, the page opened again at the same path on the one picked.
 */
const CodeRevisionMenu = (props: CodeRevisionMenuProps) => {
  const { tr } = useI18n<I18n, "en">();
  const router = useRouter();
  const [detail] = useStore(currentCodeRepoAtom);
  if (!detail) return null;
  const go = (name: string) =>
    router.push(
      props.hrefOf?.(name) ??
        codeHref(props.kind ?? "tree", props.projectSlug, name, props.path),
    );
  const label =
    props.revision.kind === "commit"
      ? props.revision.sha.slice(0, 7)
      : props.revision.name;
  return (
    <DropdownMenu>
      <DropdownMenuTrigger
        render={
          <Button
            variant="outlined"
            size="sm"
            className="max-w-44 min-w-0"
            data-testid="code-revision-menu"
            aria-label={tr("code.revision.pick")}
          />
        }
      >
        {props.revision.kind === "tag" ? (
          <Tag className="size-3.5" />
        ) : (
          <GitBranch className="size-3.5" />
        )}
        <span className="truncate font-medium">{label}</span>
      </DropdownMenuTrigger>
      <DropdownMenuContent
        align="start"
        className="max-h-80 min-w-56 overflow-y-auto"
      >
        <DropdownMenuGroup>
          <DropdownMenuLabel>{tr("code.revision.branches")}</DropdownMenuLabel>
          {detail.branches.map((branch) => (
            <DropdownMenuItem
              key={`b:${branch.name}`}
              onClick={() => go(branch.name)}
            >
              <GitBranch className="size-3.5" />
              <span className="truncate">{branch.name}</span>
            </DropdownMenuItem>
          ))}
        </DropdownMenuGroup>
        {detail.tags.length > 0 && (
          <>
            <DropdownMenuSeparator />
            <DropdownMenuGroup>
              <DropdownMenuLabel>{tr("code.revision.tags")}</DropdownMenuLabel>
              {detail.tags.map((tag) => (
                <DropdownMenuItem
                  key={`t:${tag.name}`}
                  onClick={() => go(tag.name)}
                >
                  <Tag className="size-3.5" />
                  <span className="truncate">{tag.name}</span>
                </DropdownMenuItem>
              ))}
            </DropdownMenuGroup>
          </>
        )}
      </DropdownMenuContent>
    </DropdownMenu>
  );
};

export default CodeRevisionMenu;
