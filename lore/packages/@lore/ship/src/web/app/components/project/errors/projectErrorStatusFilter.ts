/**
 * What the inbox's Status filter can pick.
 */
export type ProjectErrorStatusChoice = "open" | "resolved";

const CHOICES: ReadonlySet<string> = new Set(["open", "resolved"]);

/**
 * Filter a persisted or UI status selection down to currently supported
 * choices (`open`, `resolved`), dropping retired values such as `seenAgain`
 * (#Q5198).
 */
export const normalizeProjectErrorStatuses = (
  choices: readonly string[],
): ProjectErrorStatusChoice[] =>
  choices.filter((choice): choice is ProjectErrorStatusChoice =>
    CHOICES.has(choice),
  );
