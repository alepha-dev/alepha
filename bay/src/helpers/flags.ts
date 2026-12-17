import { z } from "alepha";

/**
 * Shared `--user` CLI flag targeting the current user's Bay instead of the
 * system service.
 */
export const userFlag = (description = "Use the user-mode Bay") =>
  z.boolean().describe(description).optional();
