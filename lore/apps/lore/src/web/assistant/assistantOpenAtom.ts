import { $atom, z } from "alepha";

/**
 * Whether the assistant's panel is open (#Q3211). An `$atom` so the header
 * button, on whichever page draws it, and the panel, mounted once at the
 * layout's root, agree.
 */
export const assistantOpenAtom = $atom({
  name: "lore.assistant.open",
  schema: z.boolean(),
  default: false,
});

/**
 * What the assistant's conversation is doing (#Q4563), as `AiChat` reports
 * it: the Agents mode's dot in the project rail shows it while the panel is
 * closed, since closing never stops a turn.
 */
export const assistantActivityAtom = $atom({
  name: "lore.assistant.activity",
  schema: z.enum(["idle", "running", "waiting", "unread"]),
  default: "idle",
});

/**
 * Assistant availability for the current project, published by
 * `AssistantPanel` once it is known (and seeded by `AssistantRouter` loaders
 * and `AssistantProjectLoader`) so
 * `ProjectShellRegistry` can gate the Agents mode without hooks (#Q5579).
 */
export const assistantStatusAtom = $atom({
  name: "lore.assistant.status",
  schema: z
    .object({
      projectId: z.integer(),
      enabled: z.boolean(),
      allowed: z.boolean(),
      jobsEnabled: z.boolean().optional(),
      jobsAllowed: z.boolean().optional(),
    })
    .optional(),
  default: undefined,
});

export const isAgentsRoute = (routeName?: string): boolean =>
  routeName === "projectAgents" ||
  routeName === "projectAgentNew" ||
  routeName === "projectAgentConversation";
