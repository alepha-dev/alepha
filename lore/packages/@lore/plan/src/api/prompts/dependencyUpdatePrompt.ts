import type { CodeProvider } from "@lore/core/schemas";

import { filedQuestBranchRule } from "./filedQuestBranchRule.ts";
import { landingRule } from "./landingRule.ts";
import { verifyWords } from "./verifyWords.ts";

/**
 * `dependency-update` (#E174): the dependencies a minor or a patch
 * behind, updated with the repository's own package manager on the run's
 * branch `b/<job>`, under a loose quest the run files first (#Q5816: the
 * quest records the run's branch when it is accepted; a pasted run names its
 * own, #Q6368), safe to run
 * unattended every day (#Q4345). The indirect dependencies are resolved again
 * too, inside the ranges that ask for them (#Q5913).
 *
 * ⚠️ What a project's rules folio may change (which versions, what to fix) is
 * said in Choose alone (#Q6673): the rules win, and a default repeated in
 * another section would contradict them there.
 *
 * ⚠️ English, never localized: its words name the tools it calls. No
 * secret ever goes in: it leaves Lore on a clipboard or in a job.
 */
export const dependencyUpdatePromptTextFor = (context: {
  codeProvider?: CodeProvider;
  hasCiPipelines?: boolean;
  verifyCommand?: string;
}): string => {
  return `Update the dependencies of the Lore project "{{project}}" (Quest Flow — no pull request): {{projectUrl}}

## The package manager

Name it from the lockfile at the repository's root, and use that one only, for every command of this run:

| Lockfile | Package manager | Commands |
| --- | --- | --- |
| \`yarn.lock\` | Yarn | \`yarn up\`, \`yarn up -R\`, \`yarn install\`, \`yarn dedupe\` |
| \`pnpm-lock.yaml\` | pnpm | \`pnpm update\`, \`pnpm install\` |
| \`package-lock.json\` | npm | \`npm install <name>@<version>\`, \`npm install\` |
| \`bun.lock\` or \`bun.lockb\` | Bun | \`bun update\`, \`bun install\` |

- Its version is the one the repository pins (\`packageManager\` in \`package.json\`, \`.yarnrc.yml\`'s \`yarnPath\`), and its configuration is the repository's: \`.yarnrc.yml\`, \`.npmrc\`, \`pnpm-workspace.yaml\` and \`bunfig.toml\` stand as they are, an age gate on new releases (Yarn's \`npmMinimalAgeGate\`, pnpm's \`minimumReleaseAge\`) included.
- **Never create a second lockfile**: no \`npm install\` in a Yarn repository, no \`package-lock.json\` beside a \`yarn.lock\`. Before you commit, \`git status\` shows no new lockfile.
- **Never loosen the configuration** to get a version through: no editing the age gate, the registry, \`resolutions\` or \`overrides\` for that, no \`--ignore-scripts\`, \`--force\` or \`--legacy-peer-deps\` it does not already use. A version the configuration refuses waits for a later run. A \`resolutions\` or \`overrides\` entry that only repeats the version of a package this run updates moves with it: that loosens nothing.
- With no lockfile at the root, or several, update nothing: end with a one-line summary saying which you found.

## The quest

Before changing anything, file the run's quest: \`quest_create\` (project_name "{{project}}", no epic, no \`draft\`, no \`accept\`), titled "Update dependencies", with an area from \`project_context\` and one objective, "Updates applied, checks green".

${filedQuestBranchRule({ base: "default branch" })} Every change of this run goes there, one commit per quest: this one quest, so one commit, unless the project's own rules ask for more quests.

## Choose

- **Patch and minor only.** A major version is left for a person: name it in your summary and commit note.
- **A \`0.x\` package takes patches only**: from \`0.4.1\` to \`0.4.3\`, never to \`0.5.0\`, which is a major for it.
- **No prerelease** (\`-alpha\`, \`-beta\`, \`-rc\`, \`-next\`, a canary) and **no deprecated version**: the registry's \`deprecated\` field says it.
- **Leave alone what is pinned on purpose**: an exact version where the repository otherwise uses ranges, a \`resolutions\` or \`overrides\` entry (unless it only repeats an updated version, above), or a version a comment, the agent instructions or a renovate or dependabot configuration says to keep.
- **Leave what only \`.vendor\` asks for**: the packages in the manifests of that folder alone move with its source, which the \`vendor-sync\` prompt syncs.
- **Fix what the update broke when the fix is small and obvious**; otherwise leave that package at its version.

## Update

1. Update the manifests and the lockfile with that package manager, then install. When the repository has a \`.vendor\` folder, the update rewrote its manifests too, since they are workspaces, and the next \`alepha vendor sync\` would stop on them: put them back with \`git checkout -- ':(glob).vendor/**/package.json'\`, then install again.
2. Refresh the indirect dependencies, the ones no manifest names, inside the ranges that already ask for them: the lockfile only, no manifest changed and no \`resolutions\` or \`overrides\` entry added. An indirect dependency otherwise stays at the version first resolved, its published fix one refresh away. With Yarn, \`yarn up -R '*'\`; with another package manager, the command its own help names for it, or none when it has none, which your summary then says.
3. Run ${verifyWords(context)}. Fix what the update broke, or leave that package at its version, as Choose says. When you cannot tell which package broke them, bisect the update rather than give it all up: set the indirect refresh aside first, then halve the rest.
4. When the update touches what renders or builds the app (a UI library, the framework, the bundler) and \`playwright-cli\` is on the host (\`command -v playwright-cli\`), start the app as those instructions say, on a port of its own that no other run uses, open its main screens, then stop it: a broken page the checks did not catch is a broken update. Open only the app you started. Your summary says which screens you opened, or that none was.

## Deliver

- Before you commit, \`git status\` shows nothing under \`.vendor\`. Any update command may rewrite it again, the indirect refresh and the bisect included: put its manifests back and install, as in Update, then run the checks on that.
- Only when the checks pass: commit as the repository asks, each quest of the run in its own commit, which names it (listing the direct dependencies that changed, from and to, the number of indirect ones refreshed, and what was left behind and why), and push the branch. Do **not** open a pull request.
- Once the checks are green, ${landingRule({ base: "the default branch", quests: "each quest of the run", indent: "  ", codeProvider: context.codeProvider, hasCiPipelines: context.hasCiPipelines, verifyCommand: context.verifyCommand })}
- Then \`quest_complete\` each quest of the run with a short note: what was updated, what was left behind and why. It is \`landing\` until Lore's landing run fast-forwards the default branch.
- When nothing could be updated with the checks passing, push nothing: complete the quest with its objective waived and the reason, and end with a one-line summary of why.
- If you created a local worktree yourself, remove it; in a Bay-prepared job worktree, leave removal to Bay.`;
};

export const dependencyUpdatePromptText = dependencyUpdatePromptTextFor({});
