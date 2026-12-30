import { cn } from "@alepha/ui";
import type { I18n } from "@lore/core/web";
import { useI18n } from "alepha/react/i18n";
import { ChevronRight } from "lucide-react";
import { useState } from "react";

import {
  type CodeDependencyFamily,
  codeDependencyKey,
} from "./codeDependencyGroups.ts";
import CodeDependencyRow from "./CodeDependencyRow.tsx";

export interface CodeDependencyFamilyRowProps {
  family: CodeDependencyFamily;
  selected: string | undefined;
  onSelect: (key: string) => void;
}

/**
 * The packages of one repository as one line, which opens on them.
 */
const CodeDependencyFamilyRow = (props: CodeDependencyFamilyRowProps) => {
  const { tr } = useI18n<I18n, "en">();
  const [open, setOpen] = useState(false);
  const { packages, repository } = props.family;
  return (
    <>
      <li>
        <button
          type="button"
          aria-expanded={open}
          onClick={() => setOpen(!open)}
          data-testid="code-dependency-family"
          className="hover:bg-hover-weak focus-visible:ring-ring/50 flex h-9 w-full items-center gap-2 px-5 text-start text-[13px] outline-none focus-visible:ring-[3px] focus-visible:ring-inset max-sm:px-3"
        >
          <ChevronRight
            aria-hidden
            className={cn(
              "text-muted-foreground size-4 shrink-0",
              open ? "rotate-90" : "rtl:rotate-180",
            )}
          />
          <span className="truncate font-medium">{repository}</span>
          <span className="text-muted-foreground shrink-0 text-xs">
            {tr("code.dependencies.family", {
              args: [String(packages.length)],
            })}
          </span>
        </button>
      </li>
      {open &&
        packages.map((it) => {
          const key = codeDependencyKey(it);
          return (
            <CodeDependencyRow
              key={key}
              nested
              dependency={it}
              selected={props.selected === key}
              onSelect={() => props.onSelect(key)}
            />
          );
        })}
    </>
  );
};

export default CodeDependencyFamilyRow;
