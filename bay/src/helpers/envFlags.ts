import { z } from "alepha";
import { UsageError } from "alepha/command";

import { MAX_ENV_VALUE, parseAssignments, unquoteEnvValue } from "./appEnv.ts";

/** The longest `KEY=VALUE` a flag takes: a value at its limit, and its key. */
const MAX_ASSIGNMENT = MAX_ENV_VALUE + 1024;

/** `--set KEY=VALUE`, repeatable: what `bay apps env` and `bay stacks env` take. */
export const envSetFlag = () =>
  z
    // Untrimmed: a value is literal, a PEM's last newline included.
    .array(z.text({ maxLength: MAX_ASSIGNMENT, trim: false }))
    .describe("KEY=VALUE (repeatable)")
    .optional();

/** The optional `-` after the app or the stack: variables read from stdin. */
export const envStdinArg = () =>
  z
    .text({ title: "-", description: "read KEY=VALUE lines from stdin" })
    .optional();

/**
 * `KEY=VALUE` lines read on stdin, as a `.env` file writes them: quotes
 * stripped (`A="1"` is `1`), `\n` a newline inside double quotes, comments and
 * blanks skipped, a key twice refused.
 */
export const stdinAssignments = (text: string): Record<string, string> => {
  try {
    return parseAssignments(text, unquoteEnvValue);
  } catch (error) {
    throw new UsageError((error as Error).message);
  }
};

/**
 * The variables a command was given: stdin's when its argument is `-`, then
 * each `--set`, which wins.
 */
export const envAssignments = async (
  source: string | undefined,
  pairs: string[] = [],
): Promise<Record<string, string>> => {
  if (source !== undefined && source !== "-")
    throw new UsageError(
      `${source}: give variables with --set KEY=VALUE, or - to read them from stdin`,
    );
  const set = source === "-" ? stdinAssignments(await Bun.stdin.text()) : {};
  // A --set value is literal: the shell has already taken its quotes.
  for (const pair of pairs) {
    const eq = pair.indexOf("=");
    // Its start only: a value without its key may be a secret.
    if (eq < 1)
      throw new UsageError(
        `--set ${pair.length > 40 ? `${pair.slice(0, 40)}...` : pair}: expected KEY=VALUE`,
      );
    const value = pair.slice(eq + 1);
    if (value.length > MAX_ENV_VALUE)
      throw new UsageError(`--set ${pair.slice(0, eq)}: over 1 MiB`);
    set[pair.slice(0, eq)] = value;
  }
  return set;
};
