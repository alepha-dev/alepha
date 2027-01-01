# AGENTS.md: @lore/prompts

**Prompts** (#E175): the prompt engine, its triggers and pins, the start of agent jobs and their pages, and the agent hosts they run on. It imports `@lore/core` only, and nothing imports it (`check:conventions`, `scripts/conventions/lore-package-graph.ts`). Read the repository's `AGENTS.md` first, then `packages/@lore/core/AGENTS.md`.

## Layout

`src/api` (module `LorePromptsApi`), `src/mcp` (`LorePromptsMcp`), `src/web` (`LorePromptsWeb`, which injects `PromptsRouter` from `register()`), `src/schemas`, `src/view` (the job card `prompt_run` and `agent_run` draw in an MCP host, #E275: English only, no catalog). Strings live in core's locales, like every package's.

## Core keeps the contract

Plan, Ship and Requirements contribute prompts, and a feature package never imports another, so what they write to stays in core and this package fills it. The seams are listed in `packages/@lore/core/AGENTS.md`, "Prompts: the contract".

## Off means off

The capability `prompts` (declared in core's `CapabilityRegistry`, on in a new project since #Q6651, whatever an older project had) gates saved prompts, their triggers, pins and prompt runs on the server, not only in the UI (#Q4314). Since #E202 (#Q4891), Agent host reads and chat-lane jobs are decoupled from `prompts` so host-backed chat works even with Prompts off. A change keeps every one of these:

- **Every action** of `PromptController` and `AgentRunController` carries `capability: "prompts"` on its `$ownsProject`, so the `prompt_*` tools, `agent_run` and `lore prompt` refuse with the usual 400 naming the capability. `AgentHostController.listProjectAgentHosts` (`agent_hosts`) lives in `@lore/core` and stays gated by `host:read` alone, not `prompts`.
- **No prompt job starts**: core's `AgentJobs` refuses `start` and `resolve` (except `lane: "chat"` / `{ forChat: true }`), and `choices` answers `[]`, for a project with Prompts off; a chat-lane job still starts.
- **Triggers read the switch when they fire**, never only when they are set: `listening` answers nothing, `settled` drops a pending run, `tick` moves a due row to its next run and starts nothing.
- **A job's end tells nobody** while it is off: `AgentJobProjectEvents` raises no `agent.job.*`, and `PromptReplyMail` sends nothing. A job already running finishes.
- **The pages answer 404** (`PromptsRouter.gate`), Settings > Prompts is not listed, and the spotlight source and the pins slot show nothing.
- **One page is not gated: `bayJobs`** (#Q4524), the Jobs tab of a host's console. The console is a page of the host's home project, which may have Prompts off while it lends the machine to a project that has it on. Its read, `HostJobController.listHostJobs`, is core's and gated on `host:read` in the home project; a job of a project the reader holds no `host:read` in is answered without what that project wrote (`hostMachineJobSchema`). Keep that schema built by hand, field by field.
- **Turning it off deletes nothing**: prompts, triggers, pins and jobs stay. `apps/lore/test/prompts-capability.spec.ts` proves off and on.

Core's test fixture (`createTestProject`) turns `prompts` on by default, like the other capabilities; a spec about Prompts off turns it off.

## Rules folios

Any prompt, a built-in included, may link one folio holding the project's own rules (`prompts.rulesFolioId`, #E272). Keep every one of these:

- **Read at each run and copy**, through core's `PromptRegistry.rules()`, and added after the prompt's filled words and before the built-in's `prepare`: a `prepare` that writes its own prompt must keep `context.text` in it (`apps/lore/test/prompt-rules.spec.ts` runs each one).
- **Picked from a server search** (`listPromptRulesFolios`, #Q6672): the settings select asks for each keystroke, since a project's folios are never listed whole. It needs `prompt:manage` and `folio:read`.
- **Never a run without its rules**: a folio that is deleted, encrypted, empty, too long or not a text folio refuses the run and the copy with `PromptRulesError`. A triggered, queued or landing run, which nobody watches, records the reason as the prompt's last skip.
- **`folio:read` beside the prompt's own permissions** to run, copy, link or clear. A reader without it gets the folio's number alone.
- **The list never answers the text**, and `listPromptTitles` and the chat skills read no folio.

## A new built-in may take a custom prompt's name

A built-in's name is reserved in every project, and a project may have written a custom prompt of that name before Lore did. `ShadowedPrompts` splits such a row at each start (#Q6878): the row becomes the built-in's, with its trigger and settings, and the words move to `<name>-custom`, with no trigger. A built-in the project cannot use, or whose args the trigger leaves empty, takes nothing over: the prompt is only renamed, trigger included. So a new built-in needs no migration for it. A new column of `prompts` that holds the words is cleared there on the built-in's row, and one that starts a run or records one is left out of the copy.

## Bots run prompts

A run belongs to a job-mode bot (#E240): `PromptRunService.run` takes the prompt's `bot` (a built-in's `BuiltinPrompt.bot` while the project can use that bot, #Q5704; `runner` for every other prompt), a continued job's own `host_jobs.bot` before it, and `AgentRunService.run` takes `job` unless its caller names one. The bot's project override (`BuiltinBotRegistry.settingsOf`, the `bots` row Chat keeps) fills the host, account or host agent, and model a run leaves out, after the prompt's own and before the project default (a model of another agent CLI is skipped); its playbook goes into the job's prompt after the preamble marker (`PromptRunService.withPlaybook`), its tools become the job key's `allowedTools`, and `bot` reaches `AgentJobs.start` and `JobSessions.ensureSession`. Agents mode's launcher lists a bot's prompts by `PromptResource.bot`.
