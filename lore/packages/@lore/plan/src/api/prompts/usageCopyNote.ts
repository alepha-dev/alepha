/**
 * What a copied work prompt adds (#E212, #Q5139): an interactive session
 * records what each quest cost before it completes it, measured from its
 * own log. Only a copy carries it (`BuiltinPrompt.copyNote`): an agent job
 * records nothing, since Lore writes the job's own entry from its agent's
 * totals and refuses a job key's measured or self-reported one.
 */
export const usageCopyNote = `## What it cost

Before each \`quest_complete\`, record what working the quest cost: run \`lore quest usage add <quest> -p {{slug}}\` in this session's working directory. It reads your session's own log (Claude Code, Copilot CLI and Gemini CLI on their own, Antigravity with \`--session\`), records one measured entry per model since the quest was accepted, and sends only the sums. Only when nothing can be measured, pass \`usage\` to \`quest_complete\` with \`source: "self-reported"\` and the figures your agent shows you. Never invent numbers.`;
