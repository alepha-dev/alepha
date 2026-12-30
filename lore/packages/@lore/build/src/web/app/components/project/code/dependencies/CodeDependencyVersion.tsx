import { cn } from "@alepha/ui";

import type { CodeDependencyUpdate } from "../../../../../../api/schemas/codeDependencyUpdateSchema.ts";
import { CODE_DEPENDENCY_TONES } from "./codeDependencyTones.ts";

export interface CodeDependencyVersionProps {
  installed: string;
  latest: string;
  update: CodeDependencyUpdate;
}

/**
 * The latest version, coloured from the first number that changed.
 */
const CodeDependencyVersion = (props: CodeDependencyVersionProps) => {
  const from = props.installed.split(".");
  const to = props.latest.split(".");
  const changed = to.findIndex((part, i) => part !== from[i]);
  const at = props.update === "same" || changed < 0 ? to.length : changed;
  const kept = to.slice(0, at).join(".");
  const rest = to.slice(at).join(".");
  return (
    <span className="font-mono text-xs">
      {kept}
      {rest && (
        <span
          className={cn(
            "font-medium",
            CODE_DEPENDENCY_TONES[props.update].text,
          )}
        >
          {kept && "."}
          {rest}
        </span>
      )}
    </span>
  );
};

export default CodeDependencyVersion;
