/**
 * `daily-brief` (#E202, #Q4900): a daily summary, posted into a chat room
 * when the run names one (#Q5704: the room is optional, and the brief runs
 * as a `@triager` session with Chat off). Works across whatever capabilities
 * the project has enabled; changes nothing in the project.
 *
 * ⚠️ English, never localized: its words name the tools it calls. No
 * secret ever goes in: it leaves Lore on a clipboard or in a job.
 */
export const dailyBriefPromptText = `Write the daily brief for the Lore project "{{project}}".

The project: {{projectUrl}}

Your reply is the brief: when this run names a chat room, Lore posts it there; otherwise members read it in this session. Post nothing yourself.

## Read

Read only the tools belonging to capabilities enabled on this project; skip any tool whose capability is off.

1. \`project_activity\` with project_name "{{project}}" covering the last 24 hours: what moved since yesterday (completed quests, epics finished, releases published, folios updated, errors resolved).
2. If Plan is on:
   - \`quest_list\` for open quests tagged \`needs-answer\` or \`needs-human\` (waiting on a person).
   - \`quest_list\` for \`in_progress\` quests and assigned \`todo\` quests that look overdue or stalled.
   - If feedback is on: \`feedback_list\` with status \`pending\`.
   - If epics are on: \`epic_list\` for epics in \`draft\` or \`ready\` with open reviews or open blockers/questions.
3. If Ship is on:
   - \`error_list\` for open errors that arrived or spiked since yesterday.
   - \`monitor_list\` for any degraded or failing monitor.

## Write

Write a concise Markdown brief a member can scan in under a minute:

- **Moved since yesterday**: concrete items completed, published or resolved (omit empty groups).
- **Waiting on a person**: \`needs-answer\` and \`needs-human\` quests, pending feedback, and open epic reviews or blockers, each with its reference and who can unblock it.
- **Overdue or stalled**: items stuck in progress, assigned and waiting to start, or failing monitors / open errors.

Omit any section that has nothing to report. If everything is quiet, say so in one line.

Answer in your reply. Change nothing in the project.`;
