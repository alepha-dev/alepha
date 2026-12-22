import {
  assistantAskAtom,
  currentProjectAtom,
  projectCreateOpenAtom,
  ProjectShellRegistry,
} from "@lore/core/web";
import { useAlepha, useInject, useStore } from "alepha/react";

import { codeQuote } from "./codeQuote.ts";

export interface CodeLinesPassage {
  path: string;
  text: string;
  range: [number, number];
  /**
   * The lines at the commit read, so the link still shows them later.
   */
  href: string;
}

/**
 * What a reader may do with selected lines on a Code page: hand them to Lore
 * as a quote in the composer, or start a quest about them. An action is
 * absent when the project or the reader's rank does not offer it.
 */
export const useCodeLineActions = (): {
  ask?: (passage: CodeLinesPassage) => void;
  quest?: (passage: CodeLinesPassage) => void;
} => {
  const alepha = useAlepha();
  const shell = useInject(ProjectShellRegistry);
  const [project] = useStore(currentProjectAtom);
  const [assistant] = useStore(assistantAskAtom);
  if (!project) return {};
  const quests = shell
    .offeredCreates(project, { get: (atom) => alepha.store.get(atom) })
    .some((it) => it.key === "quest");
  return {
    ...(assistant.available
      ? {
          ask: (passage) =>
            alepha.store.set(assistantAskAtom, {
              ...alepha.store.get(assistantAskAtom),
              quote: { id: crypto.randomUUID(), text: codeQuote(passage) },
            }),
        }
      : {}),
    ...(quests
      ? {
          quest: (passage) =>
            alepha.store.set(projectCreateOpenAtom, {
              key: "quest",
              draft: { description: codeQuote(passage) },
            }),
        }
      : {}),
  };
};
