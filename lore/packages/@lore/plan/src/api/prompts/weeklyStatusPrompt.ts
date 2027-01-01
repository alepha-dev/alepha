/**
 * `weekly-status` (#E174): the week's status, answered in the reply;
 * nothing in the project changes. Its `member` arg is who it is for: a run
 * emails them the reply (#Q4278).
 *
 * ⚠️ English, never localized: its words name the tools it calls. No
 * secret ever goes in: it leaves Lore on a clipboard or in a job.
 */
export const weeklyStatusPromptText = `Write the weekly status update of the Lore project "{{project}}", for {{member.name}}.

The reports: {{projectUrl}}/reports

## Read

1. \`project_report\` with project_name "{{project}}", days 7 and section "overview": the week at a glance, and what needs attention.
2. For each figure that moved, the section that explains it: "flow", "releases", "feedback", "agents", "delivery", "quality", "build" or "folios". Skip the sections of a capability the project does not have.
3. \`project_activity\` for the week, to name what the figures only count: the releases published and the epics finished.
4. \`quest_list\` with status "todo", paged through, for the quests that carry an \`assignee\`: assigned, not started. Each \`assignedAt\` says how long it has waited for its owner.

## Write

A status a reader can act on in a minute, in Markdown:

- **The week in one line.**
- **What shipped**, named, not counted.
- **What moved**, each figure with the previous one and the likely reason. A reason you could not establish from the data says so.
- **Assigned, not started**: its own line, the quests waiting for their owner, each with how long it has waited, longest first. Planned work, not abandoned work: omit the line when there are none.
- **What needs a decision**: what is blocked, overdue or stale, and who can unblock it.

Report on the work, never on who did the most: no ranking of people.

Answer in your reply. Change nothing in the project.`;
