import { cn } from "@alepha/ui";

import type { CodeDependencyTarget } from "./codeDependencyList.ts";
import { CODE_DEPENDENCY_TONES } from "./codeDependencyTones.ts";

export interface CodeDependencyVersionProps {
  installed: string;
  target: CodeDependencyTarget;
  /**
   * What the range starts with (`^`), drawn before the version.
   */
  prefix?: string;
}

/**
 * A version a package can move to, coloured from the first number that
 * changed.
 */
const CodeDependencyVersion = (props: CodeDependencyVersionProps) => {
  const { version, update } = props.target;
  const from = props.installed.split(".");
  const to = version.split(".");
  const changed = to.findIndex((part, i) => part !== from[i]);
  const at = update === "same" || changed < 0 ? to.length : changed;
  const kept = to.slice(0, at).join(".");
  const rest = to.slice(at).join(".");
  return (
    <span className="font-mono text-xs">
      {props.prefix}
      {kept}
      {rest && (
        <span className={cn("font-medium", CODE_DEPENDENCY_TONES[update])}>
          {kept && "."}
          {rest}
        </span>
      )}
    </span>
  );
};

export default CodeDependencyVersion;
