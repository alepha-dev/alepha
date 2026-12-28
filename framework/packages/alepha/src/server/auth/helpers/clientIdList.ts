/**
 * The client ids of a comma-separated environment variable.
 */
export const clientIdList = (value: string | undefined): string[] =>
  (value ?? "")
    .split(",")
    .map((it) => it.trim())
    .filter((it) => it !== "");
