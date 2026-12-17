import { z } from "alepha";

/**
 * Shared `--user` CLI flag targeting the current user's Bay instead of the
 * system service.
 */
export const userFlag = (description = "Use the user-mode Bay") =>
  z.boolean().describe(description).optional();

/** Shared positional `<name>/<env>` app identifier argument. */
export const appKeyArg = () =>
  z.text({ title: "app", description: "<name>/<env>" });

/** Formats an optional byte limit in MiB (or `"default"`). */
export const formatMib = (bytes?: number) =>
  bytes ? `${Math.round(bytes / 1024 / 1024)}m` : "default";
