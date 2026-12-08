import { PROMPT_NEEDS_HUMAN_TAG } from "@lore/core/schemas";

import { QUEST_NEEDS_ANSWER_TAG } from "../schemas/questPresets.ts";

/**
 * The rule every work prompt carries (#Q4809): what a run finds in passing
 * and will not take is filed as a quest to do, never as a draft, tagged
 * when it waits on a person. A draft nobody reads piled up in every
 * project: the agent that finds the work knows as much as a later reviewer
 * would. The tags are named by their constants, so one place owns each
 * string.
 */
export const foundWorkRule = `## Work found in passing

A problem or a follow-up you find in passing, which this run will not take, is filed as a quest of its own, to do:

1. Search first (\`quest_list\` with \`search\` on its key words, drafts and quests on hold included): when an open quest already asks for it, add what you found to that one as a comment instead.
2. File it with \`quest_create\`, under no epic and without \`draft\`: a reader who never saw this run can tell from its description what to change and where, and its objectives can each be checked.
3. Tag it \`${QUEST_NEEDS_ANSWER_TAG}\` when it waits on a decision only the owner can take: its description ends with the question, the options and your recommendation. It shows under Asks, and no run works it until it is answered.
4. Tag it \`${PROMPT_NEEDS_HUMAN_TAG}\` when doing it needs a person's hand: a deploy or a change in a hosted environment, a secret, money, legal texts, personal data, the security model (roles, ranks, authentication, what a token grants), a migration that drops data, or a change in another repository first. No agent works it alone.
5. Any other is left untagged: the next run of loose quests takes it.`;
