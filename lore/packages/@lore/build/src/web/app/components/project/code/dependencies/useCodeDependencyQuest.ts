import {
  currentProjectAtom,
  projectCreateOpenAtom,
  ProjectShellRegistry,
} from "@lore/core/web";
import { useAlepha, useInject, useStore } from "alepha/react";

import type { CodeDependencyResource } from "../../../../../../api/schemas/codeDependencySchema.ts";
import type { CodeVendoredSource } from "../../../../../../api/schemas/codeVendoredSourceSchema.ts";
import { codeDependencyDraft } from "./codeDependencyDraft.ts";

/**
 * Opens the quest form filled in with some packages and the vendored source,
 * or undefined where the project offers the reader no quest.
 */
export const useCodeDependencyQuest = ():
  | ((
      packages: CodeDependencyResource[],
      vendored?: CodeVendoredSource,
    ) => void)
  | undefined => {
  const alepha = useAlepha();
  const shell = useInject(ProjectShellRegistry);
  const [project] = useStore(currentProjectAtom);
  const offered =
    project &&
    shell
      .offeredCreates(project, { get: (atom) => alepha.store.get(atom) })
      .some((it) => it.key === "quest");
  if (!offered) return undefined;
  return (packages, vendored) =>
    alepha.store.set(projectCreateOpenAtom, {
      key: "quest",
      draft: codeDependencyDraft(packages, vendored),
    });
};
