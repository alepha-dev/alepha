import { AlephaLoreCli } from "@alepha/lore/cli";
import { ChatToolPolicy } from "@lore/core/schemas";
import { Alepha } from "alepha";
import { AlephaApiUsers } from "alepha/api/users";
import { AlephaEmail } from "alepha/email";
import { McpServerProvider } from "alepha/mcp";
import { AlephaOrm } from "alepha/orm";
import { AlephaSecurity } from "alepha/security";
import { AlephaServer } from "alepha/server";
import { FileSystemProvider, MemoryFileSystemProvider } from "alepha/system";
import { describe, expect, it } from "vitest";

import { bootLore } from "./fixtures/bootLore.ts";

/**
 * The rule in `lore/AGENTS.md`: what MCP can do, the CLI can do. The CLI may
 * have more (it moves file bytes, MCP cannot), MCP never.
 *
 * Every `$tool` has to resolve to a `$command` by the naming rule the help
 * teaches: `quest_create` is `lore quest create`. A tool whose command has
 * another name says so in {@link ALIASES}.
 *
 * {@link GAPS} is the debt the rule was written over, and it only shrinks: a
 * new tool cannot join it without someone deciding to write that line, and
 * an entry that gains its command fails here until it is removed.
 */
const SUBJECTS: Record<string, string> = {
  app: "apps",
  artifact: "artifacts",
  release: "releases",
};

const ALIASES: Record<string, string> = {
  // These three move no bytes: they hand back this command line.
  quest_attachment_add: "attachments push",
  folio_attachment_add: "attachments push",
  usecase_run_attachment_add: "attachments push",
  deploy_start: "deploy",
  epic_set_status: "epic set status",
  // One hyphenated word on the command line, where the underscore would read
  // as two levels (#Q3707).
  quest_pull_request_add: "quest pull-request add",
  epic_pull_request_add: "epic pull-request add",
  job_pull_request_land: "job land",
  // `verify` is the Alepha CLI's own verb, never a Lore command (#E153).
  criterion_verify_link: "criterion link",
  // One subject, `lore dashboard`, whose verbs read as the page's (#Q4206).
  dashboard_metric_catalog: "dashboard metrics",
  dashboard_card_list: "dashboard cards",
  dashboard_card_add: "dashboard add",
  dashboard_card_update: "dashboard update",
  dashboard_card_remove: "dashboard remove",
  dashboard_card_reorder: "dashboard reorder",
  // One hyphenated subject, as `quest pull-request add` (#Q4368).
  pull_request_trust: "pull-request trust",
  // The URL is the tool's answer; the command is `lore persona signin` (#Q4599).
  persona_signin_url: "persona signin",
  // `lore agent account default <name>` (#Q4638).
  agent_account_set_default: "agent account default",
  // One hyphenated verb, `lore host default-deploy <slug>` (#Q4698).
  host_default_deploy: "host default-deploy",
  // One tool for the two verbs, `enable` and `disable` (#Q4727).
  project_capability_set: "project capability enable",
  // One hyphenated subject, `lore host front-door <verb>` (#Q4861).
  host_front_door_status: "host front-door status",
  host_front_door_adopt: "host front-door adopt",
  host_front_door_release: "host front-door release",
  host_front_door_close: "host front-door close",
  host_front_door_reopen: "host front-door reopen",
  host_front_door_sync: "host front-door sync",
  // One hyphenated verb, `lore machine upgrade-all` (#Q4951).
  machine_upgrade_all: "machine upgrade-all",
};

const GAPS: string[] = [];

/**
 * MCP tools that only accept a scoped agent job key and refuse member tokens
 * by design (#Q4897): no CLI command exists because members manage the
 * underlying resource directly. Each entry states its reason.
 */
const JOB_KEY_ONLY: Record<string, string> = {
  memory_update:
    "Chat-agent job-key only; members edit an agent's memory folio directly via `lore folio update`.",
};

/**
 * The params a command takes as its positional argument: the reference it
 * acts on.
 */
const POSITIONAL = new Set([
  "id",
  "shortId",
  "number",
  "error_id",
  "monitor_id",
  "key",
  "policy",
  "query",
  "name",
  "folio_shortId",
  "attachment_shortId",
  "directory_shortId",
  "service",
  "section",
  "host",
  // `lore machine <verb> <machine>` (#Q4951).
  "machine",
  "slug",
  // `lore chat message list <room>` and `send <room> <text>` (#Q3933).
  "room",
  "body",
  "metric",
  "card",
  "ids",
  // A chat agent, by what a message mentions (#E170).
  "handle",
  // `lore job poke <id> [message]` (#Q4456).
  "message",
  // `lore host front-door adopt <host> <domain>` (#Q4861).
  "domain",
]);

/**
 * The params that have no flag, each for a reason.
 */
const NOT_A_FLAG: Record<string, string[]> = {
  // Positional: `lore machine config set <machine> <config>` (#Q4951).
  machine_config_set: ["config"],
  // Positional: `lore quest assign <ref> <member>` (#Q4819).
  quest_assign: ["user"],
  // `enabled: false` is `lore project capability disable <key>` (#Q4727).
  project_capability_set: ["enabled"],
  // The tool drops the caller's own events by the session's user; nothing
  // tells a CLI process who it is, so the command keeps them (#F1437).
  project_activity: ["includeOwn"],
  // A row's body, opt-in because a tool result is a token budget.
  // `--output json` already prints the whole row.
  quest_list: ["detail"],
  // The deprecated alias of `app`.
  sigil_create: ["name"],
  // The command waits for the machine itself, so it has no second call.
  stack_logs: ["stack", "request"],
  // `--name`, the flag every stack command has; `--to` for the revision.
  stack_get: ["stack"],
  stack_deploy: ["stack"],
  stack_rollback: ["stack", "revision"],
  // `--parent`, as on `directory create`.
  directory_move: ["new_parent_shortId"],
  // One flag per key instead (#Q3591): `--expect-status`, `--keyword`,
  // `--latency-budget`, `--cert-warning-days`.
  monitor_create: ["expect"],
  monitor_update: ["expect"],
  // One `--graph` file holds both: a graph is JSON (#Q3809).
  // A scope object is `--app`, `--epic`, `--release` or `--viewer` (#Q4206).
  dashboard_card_add: ["scope"],
  dashboard_card_update: ["scope"],
  // Positional: `lore agent account rename <name> <new-name>`, and
  // `lend` / `unlend <name> <project>` (#Q4638).
  agent_account_rename: ["new_name"],
  agent_account_lend: ["to"],
  agent_account_unlend: ["to"],
  // Positional, or `--file`, or `-` for stdin (#Q4674).
  agent_run: ["text"],
  // A front-door verb acts on a host the project is the home of, named by
  // `--project` (#Q4861).
  host_front_door_status: ["home"],
  host_front_door_adopt: ["home"],
  host_front_door_release: ["home"],
  host_front_door_close: ["home"],
  host_front_door_reopen: ["home"],
  host_front_door_sync: ["home"],
};

const tools = (): any[] => {
  const alepha = Alepha.create({
    env: { LOG_LEVEL: "error", DATABASE_URL: ":memory:" },
  });
  alepha.with(AlephaOrm);
  alepha.with(AlephaServer);
  alepha.with(AlephaSecurity);
  alepha.with(AlephaEmail);
  alepha.with(AlephaApiUsers);
  bootLore(alepha, ["api", "mcp"]);
  return alepha.inject(McpServerProvider).getTools();
};

const toolNames = (): string[] => tools().map((tool) => tool.name);

const commands = () => {
  const cli = Alepha.create({ env: { LOG_LEVEL: "error" } })
    .with({ provide: FileSystemProvider, use: MemoryFileSystemProvider })
    .with(AlephaLoreCli);
  return cli.primitives<any>("$command");
};

/**
 * The words of a tool's name, read against the command tree: an underscore
 * is a space, and a subject's name may differ from the tool's.
 */
const commandOf = (tool: string, all: any[]): any => {
  const [subject, ...verbs] = (
    ALIASES[tool] ?? tool.replaceAll("_", " ")
  ).split(" ");
  const name = SUBJECTS[subject] ?? subject;
  // Two subjects may share a word (`lore agent` and `lore chat agent`,
  // #Q4225): the one that has the tool's first verb is the tool's.
  const candidates = all.filter(
    (command) =>
      command.name === name && (verbs.length === 0 || command.hasChildren),
  );
  // `lore account` and `lore agent account` share a word too (#Q4961): a
  // subject at the top of the CLI wins over one nested in another.
  const nested = new Set(all.flatMap((command) => command.children ?? []));
  const withVerb = candidates.filter((command) =>
    command.children?.some((child: any) => child.name === verbs[0]),
  );
  let found =
    withVerb.find((command) => !nested.has(command)) ??
    withVerb[0] ??
    candidates[0];
  for (const verb of verbs) {
    found = found?.children.find((child: any) => child.name === verb);
  }
  return found;
};

const hasCommand = (tool: string, all: any[]): boolean =>
  !!commandOf(tool, all);

/**
 * A param and a flag are the same word once its case, separators, plural and
 * the kind of id it names are gone: `dependsOn_shortId` is `--depends-on`,
 * `release_tag` is `--release`, `tags` is `--tag`.
 */
const stem = (name: string): string =>
  name
    .toLowerCase()
    .replace(/[-_]/g, "")
    .replace(/(shortid|number|tag|id)$/, (kind, _name, _at, whole) =>
      whole === kind ? kind : "",
    )
    .replace(/s$/, "");

describe("MCP and the CLI", () => {
  it("gives every tool a command, the gaps named below aside", () => {
    const all = commands();
    const tools = toolNames();

    // Over an empty list the assertion below proves nothing.
    expect(tools.length).toBeGreaterThan(90);

    const missing = tools.filter(
      (tool) =>
        !GAPS.includes(tool) &&
        !(tool in JOB_KEY_ONLY) &&
        !hasCommand(tool, all),
    );

    expect(missing).toEqual([]);
  });

  it("gives every param of a tool a flag, or says why not", () => {
    const all = commands();
    const missing: string[] = [];

    for (const tool of tools()) {
      if (tool.name in JOB_KEY_ONLY) continue;
      if (ALIASES[tool.name]?.startsWith("attachments")) continue;
      const command = commandOf(tool.name, all);
      const flags = new Set(Object.keys(command?.flags.shape ?? {}).map(stem));
      const takesArg = !!command?.options.args;

      const params = Object.keys(tool.options.schema?.params?.shape ?? {});
      for (const param of params) {
        if (param === "project_name") continue;
        if (flags.has(stem(param))) continue;
        if (takesArg && POSITIONAL.has(param)) continue;
        if (NOT_A_FLAG[tool.name]?.includes(param)) continue;
        missing.push(`${tool.name}.${param}`);
      }
    }

    expect(missing).toEqual([]);
  });

  it("has no gap left that a command already closes, or that names no tool", () => {
    const all = commands();
    const tools = toolNames();

    expect(GAPS.filter((tool) => hasCommand(tool, all))).toEqual([]);
    expect(GAPS.filter((tool) => !tools.includes(tool))).toEqual([]);
    for (const [tool, reason] of Object.entries(JOB_KEY_ONLY)) {
      expect(tools).toContain(tool);
      expect(reason.length).toBeGreaterThan(20);
    }
  });

  it("keeps every machine tool out of a chat (#Q4951)", ({ expect }) => {
    const machine = toolNames().filter((name) => name.startsWith("machine_"));
    expect(machine.length).toBeGreaterThanOrEqual(14);
    for (const name of machine) {
      expect(ChatToolPolicy.EXCLUDED, name).toHaveProperty(name);
    }
  });
});
