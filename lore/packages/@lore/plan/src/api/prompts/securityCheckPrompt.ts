/**
 * `security-check` (#E174): the dependencies audited, a quest per
 * vulnerable package.
 *
 * ⚠️ English, never localized: its words name the tools it calls. No
 * secret ever goes in: it leaves Lore on a clipboard or in a job.
 */
export const securityCheckPromptText = `Check the dependencies of the Lore project "{{project}}" for vulnerabilities: {{projectUrl}}

The code is checked out read-only at the default branch. Change nothing in it.

## Audit

1. Find the lockfiles and run each package manager's own audit in the folder that holds the lockfile. It reads the lockfile, needs no install, and must cover every workspace, not the root package alone: \`yarn npm audit --all --recursive --no-deprecations --json\` (without \`--all\`, Yarn audits the root workspace only), \`npm audit --json\` (from a workspace's own folder it audits that workspace only), \`pnpm audit --json\`, \`go list -m -json all\` with \`govulncheck\` when it is installed. An audit that finds advisories exits 1: that is its answer, not a failure.
2. For each advisory, decide whether it is real here: is the vulnerable package reached by the code, at runtime, through the vulnerable function or option? A dev-only tool and an unreachable path are noted, not filed.

## File

- One quest per vulnerable package, never one per advisory, with \`quest_create\`: the package, every advisory on it that is real here, how the code reaches each, and the version that fixes them all. Search the open quests first (\`quest_list\` with a search): when one already covers the package, comment on it with \`quest_comment_add\` instead.
- Nothing real to report files nothing: end with a one-line summary.`;
