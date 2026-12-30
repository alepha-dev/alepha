import { cn } from "@alepha/ui";
import type { I18n } from "@lore/core/web";
import { useI18n } from "alepha/react/i18n";
import { ChevronRight } from "lucide-react";
import { useState } from "react";

import CodeDependencyFamilyRow from "./CodeDependencyFamilyRow.tsx";
import {
  type CodeDependencyGroup,
  codeDependencyKey,
  isDependencyFamily,
} from "./codeDependencyGroups.ts";
import CodeDependencyRow from "./CodeDependencyRow.tsx";
import { CODE_DEPENDENCY_TONES } from "./codeDependencyTones.ts";

export interface CodeDependencySectionProps {
  group: CodeDependencyGroup;
  /**
   * Opened whatever the reader folded: a search shows what it finds.
   */
  forceOpen: boolean;
  selected: string | undefined;
  onSelect: (key: string) => void;
}

/**
 * The packages at one distance from npm. What is up to date starts folded.
 */
const CodeDependencySection = (props: CodeDependencySectionProps) => {
  const { tr } = useI18n<I18n, "en">();
  const { group } = props;
  const [unfolded, setUnfolded] = useState(group.key !== "same");
  const open = unfolded || props.forceOpen;
  return (
    <section className="mb-3" data-testid={`code-dependencies-${group.key}`}>
      <h2>
        <button
          type="button"
          aria-expanded={open}
          onClick={() => setUnfolded(!unfolded)}
          className="focus-visible:ring-ring/50 flex h-8 w-full items-center gap-2 px-5 text-start text-[13px] font-medium outline-none focus-visible:ring-[3px] focus-visible:ring-inset max-sm:px-3"
        >
          <ChevronRight
            aria-hidden
            className={cn(
              "text-muted-foreground size-4 shrink-0",
              open ? "rotate-90" : "rtl:rotate-180",
            )}
          />
          <span className={CODE_DEPENDENCY_TONES[group.key].text}>
            {tr(`code.dependencies.group.${group.key}`)}
          </span>
          <span className="text-muted-foreground font-normal">
            {group.count}
          </span>
        </button>
      </h2>
      {open && (
        <ul>
          {group.entries.map((it) => {
            if (isDependencyFamily(it)) {
              return (
                <CodeDependencyFamilyRow
                  key={it.repository}
                  family={it}
                  selected={props.selected}
                  onSelect={props.onSelect}
                />
              );
            }
            const key = codeDependencyKey(it);
            return (
              <CodeDependencyRow
                key={key}
                dependency={it}
                selected={props.selected === key}
                onSelect={() => props.onSelect(key)}
              />
            );
          })}
        </ul>
      )}
    </section>
  );
};

export default CodeDependencySection;
