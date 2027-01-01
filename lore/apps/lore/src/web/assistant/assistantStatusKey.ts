/**
 * The query key of a project's assistant status, which
 * `useAssistantStatus` reads and `AssistantProjectLoader` fills.
 */
export const assistantStatusKey = (projectId: number): unknown[] => [
  "chat-assistant-status",
  projectId,
];
