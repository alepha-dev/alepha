import { BadRequestError } from "alepha/server";

/**
 * A run or a copy refused for its prompt's rules folio (#Q6670): deleted,
 * encrypted, empty, too long, or not readable by its starter. Never started
 * without its rules. A class of its own so a refusal nobody sees, a landing
 * run's or a queued one's, is told apart and recorded on the prompt.
 */
export const PromptRulesError = BadRequestError.extend({
  name: "PROMPT_RULES_UNREADABLE",
  message: "The prompt's rules folio cannot be read",
});

export type PromptRulesError = InstanceType<typeof PromptRulesError>;
