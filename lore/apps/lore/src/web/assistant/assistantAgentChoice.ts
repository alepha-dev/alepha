// alepha-allow no-module-code: a plain helper module the web imports directly, not a DI service: no container builds it, so there is nothing to substitute
const key = (projectId: number) => `lore.assistant.agent.${projectId}`;

// alepha-allow no-module-code: a plain helper module the web imports directly, not a DI service: no container builds it, so there is nothing to substitute
/**
 * The chat agent this member last picked in the assistant's panel for
 * `projectId` (#Q4827), remembered in this browser: its id, or `undefined`
 * for Lore. A browser that keeps nothing opens on Lore.
 */
export const readAssistantAgent = (projectId: number): string | undefined => {
  try {
    return globalThis.localStorage?.getItem(key(projectId)) ?? undefined;
  } catch {
    return undefined;
  }
};

// alepha-allow no-module-code: a plain helper module the web imports directly, not a DI service: no container builds it, so there is nothing to substitute
/**
 * Remembers the pick, `undefined` for Lore.
 */
export const rememberAssistantAgent = (
  projectId: number,
  agentId: string | undefined,
): void => {
  try {
    if (agentId) {
      globalThis.localStorage?.setItem(key(projectId), agentId);
    } else {
      globalThis.localStorage?.removeItem(key(projectId));
    }
  } catch {
    // A browser that keeps nothing opens on Lore next time.
  }
};
