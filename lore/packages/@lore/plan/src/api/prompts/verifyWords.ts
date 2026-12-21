/**
 * How a prompt names the project's verification (#Q5851, epic #E248): the
 * `verify` command of the default branch's `lore.json` when the project has
 * one, else the wording every prompt used before it, which leaves the
 * command to the repository's agent instructions.
 */
export interface VerifyContext {
  verifyCommand?: string;
}

/**
 * The command, with where it comes from: "Run ${verifyWords(context)}".
 */
export const verifyWords = (context?: VerifyContext): string =>
  context?.verifyCommand
    ? `\`${context.verifyCommand}\` (the project's \`verify\` command, from \`lore.json\` on the default branch)`
    : "`alepha verify` when available (or the project's equivalent checks named in AGENTS.md / CLAUDE.md)";

/**
 * The command alone, for a step that already said where it comes from.
 */
export const verifyShort = (context?: VerifyContext): string =>
  context?.verifyCommand
    ? `\`${context.verifyCommand}\``
    : "`alepha verify` (or equivalent)";
