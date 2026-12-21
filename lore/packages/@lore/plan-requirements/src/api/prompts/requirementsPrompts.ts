import type { CodeProvider } from "@lore/core/schemas";
import { landingRule, verifyShort, verifyWords } from "@lore/plan/api";

/**
 * The words of Requirements' built-in prompts (#Q4343): one-shot, since
 * nobody answers a run, so no step asks for anything.
 *
 * ⚠️ English, never localized: their words name the tools they call. A
 * test or explore prompt carries an env block (#Q4751) whose `APP_SECRET`
 * and `LORE_PERSONA_KEY` are throwaway on purpose, drawn at each render for
 * a local build: never a deployed copy's secret, which no prompt carries.
 */

/**
 * Where a test or explore run plays the app (#Q4751): a build of its own,
 * started on `127.0.0.1` with the env block the render drew. Never
 * production, never a deployed copy.
 */
const localRule = (env: string) => `## Where

On a build of your own, never production and never a deployed copy:

1. Work in your own checkout of the project's repository: the job's workspace on an Agent host, or the checkout this prompt was pasted into. A job that reads the repository plays the ref it was given, not a branch of its own.
2. Build the app as the repository's AGENTS.md or README says (\`yarn build\` most often).
3. Start the built server (not a dev server) in a shell where you first ran this block, as is:

\`\`\`sh
${env}
\`\`\`

   \`SERVER_PORT\` is drawn at random: if it is taken, export another free port. Keep \`SERVER_HOST\` on 127.0.0.1, never 0.0.0.0: the persona picker would sign anyone on the network in, and the app refuses to start in local mode on any address but a loopback one. The secrets are throwaway, drawn for this run: use no other, and none from the app's \`.env\`. Leave the site gate empty, whatever the \`.env\` says.
4. Play it in a real browser, as the persona would: with \`playwright-cli\` when it is on the host (\`command -v playwright-cli\`), opening only the server you started. Without a browser, say what you could not play and why: reading the code is not a run.
5. Stop the server when you are done.`;

/**
 * How a test or explore run signs in on its local build (#Q4751): the
 * login page's persona picker when the app shows it, else the same-origin
 * POST it would send. `persona` is the snapshot entry's id, Lore's persona
 * id: `PersonaSignInService.fromCard` matches nothing else.
 */
const localSignInRule = (signIn: string) => `## Signing in

The personas you play, with the id each signs in by:
${signIn}

1. Open the app's login page with \`playwright-cli\`. If it shows the persona picker (\`AlephaLorePersonaCards\`), pick the persona.
2. If it does not (the app installs only \`AlephaLorePersonas\`), sign in from any page of the app with the same POST the picker sends: a form posted from that page to \`/_lore/persona\`, with \`persona\` the id above and \`redirect\` the in-app path to land on, for instance with \`playwright-cli eval\`:

\`\`\`js
const form = Object.assign(document.createElement("form"), { method: "POST", action: "/_lore/persona" });
for (const [name, value] of [["persona", "<id>"], ["redirect", "/"]]) form.append(Object.assign(document.createElement("input"), { type: "hidden", name, value }));
document.body.append(form); form.submit();
\`\`\`

- Never type a password and never sign up: the persona's account is the one the app signs you into.
- If \`/_lore/persona\` answers 404 although the server runs with the block, check the app installs \`@alepha/lore/personas\` (\`AlephaLorePersonas\`). When it does not, every criterion that needs a role is \`not_run\`, with the reason "the app does not install @alepha/lore/personas".
- If it answers a conflict (the e-mail belongs to an account the app's own seed created), every criterion that needs that persona's role is \`not_run\`, with what it answered. Never sign in with the seed's password.`;

export const testUseCasePromptText = `You are testing use case {{useCase.reference}}, "{{useCase.title}}", of the Lore project "{{project}}" ({{useCase.url}}). Play it; fix nothing.

As: {{useCase.persona}}

Scenario:
{{useCase.steps}}

Acceptance criteria:
{{useCase.criteria}}

${localRule("{{useCase.localEnv}}")}

${localSignInRule("{{useCase.signIn}}")}

## The run

1. Play the main flow and every alternative, in each actor's role.
2. For each criterion, decide passed, failed or not_run. A failure's note reads for a person first, one line per label: \`Expected: <what should happen>\`, \`Seen: <what happened>\`, \`Also: <anything else worth knowing>\` if any, then \`Details: <page, state, repro steps, ids>\` for the developer. Lore shows the first three as rows and folds the details.
3. Record ONE run with \`usecase_run_record\` (project_name "{{project}}", number {{useCase.number}}, by "agent", your client name, no app and no env, one result per criterion, and a note naming the build you played: its branch or ref and its commit), or \`lore usecase run record U{{useCase.number}} --by agent --result C1=passed,C2=failed:why --note "<ref> <commit>"\`.
4. Attach your screenshots or recording to the criterion they show with \`lore attachments push <file> --run <runId> --criterion C2\` (\`usecase_run_attachment_add\` gives you that line).
5. A failure opens an error only once every quest covering the use case is done and the project tracks errors; do not open quests or fix code yourself. End with what failed and where.`;

/**
 * The run of a test over several use cases (#Q4752): one job plays each in
 * turn, and records one run per use case.
 */
const severalRunsRule = `## The run

1. Play each use case below in turn: its main flow and every alternative, in each actor's role.
2. For each criterion, decide passed, failed or not_run. A failure's note reads for a person first, one line per label: \`Expected: <what should happen>\`, \`Seen: <what happened>\`, \`Also: <anything else worth knowing>\` if any, then \`Details: <page, state, repro steps, ids>\` for the developer. Lore shows the first three as rows and folds the details.
3. Record ONE run per use case with \`usecase_run_record\` (project_name "{{project}}", the use case's number, by "agent", your client name, no app and no env, one result per criterion, and a note naming the build you played: its branch or ref and its commit), or \`lore usecase run record U<number> --by agent --result C1=passed,C2=failed:why --note "<ref> <commit>"\`, as soon as that use case is played.
4. Attach your screenshots or recording to the criterion they show with \`lore attachments push <file> --run <runId> --criterion C2\` (\`usecase_run_attachment_add\` gives you that line).
5. A failure opens an error only once every quest covering the use case is done and the project tracks errors; do not open quests or fix code yourself. With no use case to play, record nothing and say so. End with what failed and where, use case by use case.`;

/**
 * Test every use case a persona acts in, or only the stale ones (#Q4752,
 * review answer 1): two built-ins of one template, the flag fixed at
 * registration, since an arg carries no option. The env block holds every
 * persona the run plays: the persona and the other actors of its use cases.
 */
export const testPersonaPromptText = (
  stale: boolean,
) => `You are testing ${stale ? "the stale use cases" : "every use case"} persona {{persona.reference}}, "{{persona.title}}", acts in, of the Lore project "{{project}}" ({{persona.url}}): ${stale ? "those whose last run predates their scenario's last change or a quest covering them completed since" : "each played in all its actors' roles"}. Play them; fix nothing.

The use cases:
{{persona.${stale ? "staleScenarios" : "scenarios"}}}

${localRule("{{persona.castEnv}}")}

${localSignInRule("{{persona.castSignIn}}")}

${severalRunsRule}`;

/**
 * Test every stale use case of the project (#Q4752), in one job: no arg,
 * the use cases and the env block filled from the project at each render.
 */
export const testStaleUseCasesPromptText = `You are testing every stale use case of the Lore project "{{project}}" ({{projectUrl}}/requirements/use-cases): those whose last run predates their scenario's last change or a quest covering them completed since. Play them; fix nothing.

The use cases:
{{staleUseCases}}

${localRule("{{staleEnv}}")}

${localSignInRule("{{staleSignIn}}")}

${severalRunsRule}`;

export const writeUseCaseSpecPromptTextFor = (context: {
  codeProvider?: CodeProvider;
  hasCiPipelines?: boolean;
  verifyCommand?: string;
}): string => {
  return `Write the end-to-end spec of use case {{useCase.reference}}, "{{useCase.title}}", of the Lore project "{{project}}" ({{useCase.url}}) (Quest Flow — no pull request).

Scenario:
{{useCase.steps}}

Acceptance criteria:
{{useCase.criteria}}

1. Before changing anything, file the run's quest: \`quest_create\` (project_name "{{project}}", no epic, no \`draft\`, \`accept: true\`), titled "End-to-end spec of {{useCase.reference}}", with the use case's area from \`project_context\` and one objective, "One passing test per acceptance criterion, recorded on the use case". Work on the branch the run is on (\`b/<job>\`, made from the latest main): do not cut or rename one. Lore recorded it on the quest when it was accepted, and its landing run lands the quest from there.
2. Write one test per acceptance criterion, each tagged \`@U{{useCase.number}}\` and naming its key (\`C2\`) in its title, so the Lore Playwright reporter (\`@alepha/lore/playwright\`) records the run from CI.
3. Sign in as {{useCase.persona}} with the \`loginAs\` fixture of \`@alepha/lore/playwright/fixtures\` (\`import { expect, test } from "@alepha/lore/playwright/fixtures"\`): \`await loginAs()\` signs a test tagged \`@U{{useCase.number}}\` in as the use case's first actor, \`await loginAs("A2")\` as another persona, through a sign-in URL Lore mints for the copy under test (\`LORE_URL\`, \`LORE_API_KEY\` an ordinary API key, \`LORE_PROJECT\`, \`LORE_APP\`, \`LORE_ENV\`). Never an account the test creates, never a committed password; \`saveStorageState\` saves one browser state per persona for a setup project.
4. Run ${verifyWords(context)} and fix everything red.
5. Before the branch lands, start a sub-agent to review the branch: give it the diff against main, the use case with its criteria, and the repository's AGENTS.md or CLAUDE.md, never your own reasoning. Ask it for a criterion a test does not really check, a test that passes for the wrong reason, and anything the repository's instructions require. Fix each finding that holds in the same commit, which names the quest, re-run ${verifyShort(context)}, and push the branch. Do **not** open a pull request.
6. Then ${landingRule({ base: "main", quests: "the quest", indent: "   ", codeProvider: context.codeProvider, hasCiPipelines: context.hasCiPipelines, verifyCommand: context.verifyCommand })}
7. Record the spec's path and tag on the use case with \`usecase_update\` (automatedTestPath, automatedTestTag), then \`quest_complete\` the quest with a short note (it is \`landing\` until Lore's landing run fast-forwards main), and end with the pushed branch name.`;
};

export const writeUseCaseSpecPromptText = writeUseCaseSpecPromptTextFor({});

export const prepareUseCaseDemoPromptText = `Prepare a demo of use case {{useCase.reference}}, "{{useCase.title}}", of the Lore project "{{project}}" ({{useCase.url}}).

As: {{useCase.persona}} (demo account: {{useCase.demoAccount}})

Scenario:
{{useCase.steps}}

1. Read the use case with \`usecase_get\` (project_name "{{project}}", number {{useCase.number}}).
2. Write a demo script: what to show, in order, and what to say at each step.
3. List the data the demo needs and how the app's seed provides it; read the repository to check it does.
4. File the script as a folio with \`folio_create\` (with a 1-2 sentence \`summary\`), and link it from the use case with a comment (\`usecase_comment_add\`). Pass \`directory_shortId\` too: browse \`directory_list\` (or read the project's pinned folio directory map from \`project_context\`), choose the deepest matching subject directory, and never leave the folio at the project root. End with the folio's link.`;

export const exploreAsPersonaPromptText = `Explore the app as the persona {{persona.reference}}, "{{persona.title}}", of the Lore project "{{project}}" ({{persona.url}}): {{persona.role}}.

Their use cases:
{{persona.useCases}}

${localRule("{{persona.localEnv}}")}

${localSignInRule("{{persona.signIn}}")}

## The run

1. Read the persona with \`persona_get\` (project_name "{{project}}", number {{persona.number}}) and its use cases with \`usecase_get\`.
2. Use the app in their shoes for half an hour: the tasks they come for, the way they would do them.
3. List every friction you meet, each cited against a requirement (\`requirement_list\`) where one applies, and comment them on the persona with \`persona_comment_add\`.
4. Change nothing in the code. End with the build you played (its branch or ref and its commit) and the frictions, most serious first.`;

export const importSpecificationPromptText = `Import the specification {{folio.reference}}, "{{folio.title}}", of the Lore project "{{project}}" ({{folio.url}}) as requirements.

1. Read the folio with \`folio_get\` (project_name "{{project}}", shortId {{folio.number}}).
2. For each requirement it states (a "must", "should" or "can" sentence, a numbered rule), create one with \`requirement_create\`: its statement in one sentence, its type (functional, non_functional, constraint), its MoSCoW priority, its chapter and paragraph as the folio numbers them, the folio as \`source_folio_shortId\` and the slug of its heading as \`sourceAnchor\`.
3. Do not invent requirements the folio does not state. Put the ambiguities you met in one comment on the folio's epic if it has one, and in your reply.
4. Check \`requirement_list\` afterwards: one requirement per statement, none twice. End with how many you created.`;

const draftSteps = (
  reference: string,
  number: string,
  read: string,
) => `1. Read it in full (\`${read}\`, number ${number}) and the project's personas with \`persona_list\`.
2. For each goal a persona reaches through it, create one use case with \`usecase_create\`: a title, its actors, numbered steps, alternatives, and acceptance criteria in Given / When / Then.
3. Link each criterion that verifies a requirement with \`criterion_verify_link\`, and each use case to the epic that delivers it with \`usecase_link_epic\`.
4. Leave them in draft: a person validates a use case. End with what you created for ${reference} and what you were unsure of.`;

export const draftUseCasesPromptText = `Draft the use cases that would verify requirement {{requirement.reference}}, "{{requirement.title}}", of the Lore project "{{project}}" ({{requirement.url}}).

What it says:
{{requirement.description}}

What already verifies it:
{{requirement.verifiedBy}}

${draftSteps("{{requirement.reference}}", "{{requirement.number}}", "requirement_get")}`;

export const draftEpicUseCasesPromptText = `Draft the use cases that epic {{epic.reference}}, "{{epic.title}}", of the Lore project "{{project}}" delivers ({{epic.url}}).

${draftSteps("{{epic.reference}}", "{{epic.number}}", "epic_get")}`;
