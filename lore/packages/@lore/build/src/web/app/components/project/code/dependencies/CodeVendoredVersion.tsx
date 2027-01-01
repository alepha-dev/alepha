import { cn } from "@alepha/ui";

import type { CodeVendoredSource } from "../../../../../../api/schemas/codeVendoredSourceSchema.ts";
import { CODE_DEPENDENCY_TONES } from "./codeDependencyTones.ts";
import { codeVendoredPoint } from "./codeVendoredSource.ts";

export interface CodeVendoredVersionProps {
  vendored: CodeVendoredSource;
}

/**
 * Where a vendored source can go: a release's version or a commit, coloured
 * when it is ahead of what the repository has.
 */
const CodeVendoredVersion = (props: CodeVendoredVersionProps) => {
  const { target, update } = props.vendored;
  if (!target) return null;
  return (
    <span
      className={cn(
        "font-mono text-xs",
        update === "range" && `font-medium ${CODE_DEPENDENCY_TONES.minor}`,
        update === "latest" && `font-medium ${CODE_DEPENDENCY_TONES.major}`,
        update === "same" && CODE_DEPENDENCY_TONES.same,
      )}
    >
      {codeVendoredPoint(target)}
    </span>
  );
};

export default CodeVendoredVersion;
