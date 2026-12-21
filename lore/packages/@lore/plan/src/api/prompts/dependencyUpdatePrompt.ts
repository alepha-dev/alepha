import type { CodeProvider } from "@lore/core/schemas";

import { landingRule } from "./landingRule.ts";

/**
 * `dependency-update` (#E174): the dependencies a minor or a patch
 * behind, updated with the repository's own package manager on the run's
 * branch `b/<job>`, under a loose quest the run files first (#Q5816: the
 * quest records the run's branch when it is accepted), safe to run
 * unattended every day (#Q4345).
 *
 * ⚠️ English, never localized: its words name the tools it calls. No
 * secret ever goes in: it leaves Lore on a clipboard or in a job.
 */
export const dependencyUpdatePromptTextFor = (context: {
  codeProvider?: CodeProvider;
  hasCiPipelines?: boolean;
}): string => {
  return `Update the dependencies of the Lore project "{{project}}" (Quest Flow — no pull request): {{projectUrl}}

## The package manager

Name it from the lockfile at the repository's root, and use that one only, for every command of this run:

| Lockfile | Package manager | Commands |
| --- | --- | --- |
| \`yarn.lock\` | Yarn | \`yarn up\`, \`yarn install\`, \`yarn dedupe\` |
| \`pnpm-lock.yaml\` | pnpm | \`pnpm update\`, \`pnpm install\` |
| \`package-lock.json\` | npm | \`npm install <name>@<version>\`, \`npm install\` |
| \`bun.lock\` or \`bun.lockb\` | Bun | \`bun update\`, \`bun install\` |

- Its version is the one the repository pins (\`packageManager\` in \`package.json\`, \`.yarnrc.yml\`'s \`yarnPath\`), and its configuration is the repository's: \`.yarnrc.yml\`, \`.npmrc\`, \`pnpm-workspace.yaml\` and \`bunfig.toml\` stand as they are, an age gate on new releases (Yarn's \`npmMinimalAgeGate\`, pnpm's \`minimumReleaseAge\`) included.
- **Never create a second lockfile**: no \`npm install\` in a Yarn repository, no \`package-lock.json\` beside a \`yarn.lock\`. Before you commit, \`git status\` shows no new lockfile.
- **Never loosen the configuration** to get a version through: no editing the age gate, the registry, \`resolutions\` or \`overrides\` for that, no \`--ignore-scripts\`, \`--force\` or \`--legacy-peer-deps\` it does not already use. A version the configuration refuses waits for a later run.
- With no lockfile at the root, or several, update nothing: end with a one-line summary saying which you found.

## The quest

Before changing anything, file the run's quest: \`quest_create\` (project_name "{{project}}", no epic, no \`draft\`, \`accept: true\`), titled "Update dependencies", with an area from \`project_context\` and one objective, "Patch and minor updates applied, checks green". Work on the branch the run is on (\`b/<job>\`, made from the latest default branch): do not cut or rename one. Lore recorded it on the quest when it was accepted, and its landing run lands the quest from there. When running locally in a primary checkout instead, work in a git worktree of your own on a branch \`b/<name>\` cut from the latest default branch, never on the default branch, and pass the commit's sha in \`quest_complete\`'s \`commits\`: Lore records no branch for a run outside its jobs. Every change of this run goes there, as one commit.

## Choose

- **Patch and minor only.** A major version is left for a person: name it in your summary and commit note.
- **A \`0.x\` package takes patches only**: from \`0.4.1\` to \`0.4.3\`, never to \`0.5.0\`, which is a major for it.
- **No prerelease** (\`-alpha\`, \`-beta\`, \`-rc\`, \`-next\`, a canary) and **no deprecated version**: the registry's \`deprecated\` field says it.
- **Leave alone what is pinned on purpose**: an exact version where the repository otherwise uses ranges, a \`resolutions\` or \`overrides\` entry, or a version a comment, the agent instructions or a renovate or dependabot configuration says to keep.

## Update

1. Update the manifests and the lockfile with that package manager, then install.
2. Run \`alepha verify\` when available (or the checks the repository's agent instructions in AGENTS.md / CLAUDE.md name). Fix what the update broke when the fix is small and obvious; otherwise leave that package at its version, and when you cannot tell which package broke them, bisect the update rather than give it all up.
3. When the update touches what renders or builds the app (a UI library, the framework, the bundler) and \`playwright-cli\` is on the host (\`command -v playwright-cli\`), start the app as those instructions say, on a port of its own that no other run uses, open its main screens, then stop it: a broken page the checks did not catch is a broken update. Open only the app you started. Your summary says which screens you opened, or that none was.

## Deliver

- Only when the checks pass: commit as the repository asks, naming the quest (listing what changed from and to, and what was left behind and why), and push the branch. Do **not** open a pull request.
- Once the checks are green, ${landingRule({ base: "the default branch", quests: "the quest", indent: "  ", codeProvider: context.codeProvider, hasCiPipelines: context.hasCiPipelines })}
- Then \`quest_complete\` it with a short note: what was updated, what was left behind and why. It is \`landing\` until Lore's landing run fast-forwards the default branch.
- When nothing could be updated with the checks passing, push nothing: complete the quest with its objective waived and the reason, and end with a one-line summary of why.`;
};

export const dependencyUpdatePromptText = dependencyUpdatePromptTextFor({});
