import { Alepha } from "alepha";
import {
  CliProvider,
  ConsoleInputProvider,
  ConsoleOutputProvider,
  MemoryInputProvider,
  MemoryOutputProvider,
} from "alepha/command";
import {
  FileSystemProvider,
  MemoryFileSystemProvider,
  MemoryShellProvider,
  ShellProvider,
} from "alepha/system";
import { describe, it } from "vitest";

import { AgentCommand } from "../commands/AgentCommand.ts";
import { LoreProjectResolver } from "../services/LoreProjectResolver.ts";
import { LoreSecretInput } from "../services/LoreSecretInput.ts";

const TOKEN = "sk-ant-oat01-SPEC-SECRET-0123456789abcdef";

/**
 * `lore agent account` (#Q4638): `add` takes the secret from stdin or the
 * terminal, never an argument, and never prints it; the other commands name
 * an account and call the project API.
 */
describe("lore agent account", () => {
  const create = () => {
    const alepha = Alepha.create({
      env: {
        LOG_LEVEL: "error",
        LORE_API_KEY: "k",
        LORE_URL: "https://lore.test",
        HOME: "/nonexistent",
      },
    })
      .with({ provide: FileSystemProvider, use: MemoryFileSystemProvider })
      .with({ provide: ShellProvider, use: MemoryShellProvider })
      .with({ provide: ConsoleOutputProvider, use: MemoryOutputProvider })
      .with({ provide: ConsoleInputProvider, use: MemoryInputProvider });
    const printed = alepha.inject(MemoryOutputProvider).lines;
    const input = alepha.inject(MemoryInputProvider);
    const calls: Array<{ name: string; request: unknown }> = [];
    const command = alepha.inject(AgentCommand);
    Object.assign(
      alepha.inject(LoreProjectResolver) as unknown as Record<string, unknown>,
      {
        projects: {
          getProjectBySlug: async ({
            params,
          }: {
            params: { slug: string };
          }) => ({ id: params.slug === "other" ? 9 : 7 }),
        },
      },
    );
    const account = {
      id: "0b3c0b3c-0000-4000-8000-000000000001",
      name: "team",
      agent: "claude",
      kind: "subscription",
      hint: "cdef",
      createdAt: "2026-11-30T00:00:00Z",
      home: { id: 7, title: "Hello", slug: "hello" },
      isHome: true,
      isDefault: true,
      lentTo: [],
    };
    const record =
      (name: string, answer: unknown = account) =>
      async (request: unknown) => {
        calls.push({ name, request });
        return answer;
      };
    Object.assign(command as unknown as Record<string, unknown>, {
      accountsApi: {
        createAgentAccount: record("create"),
        listAgentAccounts: record("list", { items: [account] }),
        setDefaultAgentAccount: record("default"),
        setDefaultHostAgent: record("default-agent", {
          defaultAgent: "antigravity",
        }),
        renameAgentAccount: record("rename"),
        lendAgentAccount: record("lend"),
        moveAgentAccount: record("move", {
          account: {
            ...account,
            home: { id: 9, title: "Other", slug: "other" },
          },
          from: { id: 7, title: "Hello", slug: "hello" },
          wasDefault: true,
        }),
        unlendAgentAccount: record("unlend", { ok: true }),
        revokeAgentAccount: record("revoke"),
        deleteAgentAccount: record("delete", { ok: true }),
      },
    });
    const run = async (cmd: keyof AgentCommand, argv: string) => {
      await alepha.inject(CliProvider).run(command[cmd] as never, { argv });
    };
    return { alepha, run, printed, calls, input };
  };

  it("adds an API key read from stdin, and never prints it", async ({
    expect,
  }) => {
    const { run, printed, calls, input } = create();
    input.content = `${TOKEN}\n`;
    await run("accountAdd", "team --api-key --project hello");
    expect(calls).toEqual([
      {
        name: "create",
        request: {
          params: { projectId: 7 },
          body: { name: "team", kind: "api_key", secret: TOKEN },
        },
      },
    ]);
    expect(printed.join("\n")).not.toContain("SECRET");
    expect(printed.join("\n")).toContain("...cdef");
  });

  it("adds a subscription token typed at the terminal, saying where it comes from", async ({
    expect,
  }) => {
    const { alepha, run, printed, calls, input } = create();
    input.tty = true;
    // The terminal read, without echo, is the seam: what the member typed.
    const prompts: string[] = [];
    Object.assign(alepha.inject(LoreSecretInput), {
      readTerminal: async (prompt: string) => {
        prompts.push(prompt);
        return TOKEN;
      },
    });
    await run("accountAdd", "team --claude --project hello");
    expect(prompts).toEqual(["Token (hidden): "]);
    expect(calls[0]?.request).toMatchObject({
      body: { kind: "subscription", secret: TOKEN },
    });
    const out = printed.join("\n");
    expect(out).toContain("claude setup-token");
    expect(out).not.toContain("SECRET");
  });

  it("adds a GitHub token for Copilot with --copilot, saying which token (#Q4648)", async ({
    expect,
  }) => {
    const { run, printed, calls, input } = create();
    input.content = `${TOKEN}\n`;
    await run("accountAdd", "team --copilot --project hello");
    expect(calls[0]?.request).toEqual({
      params: { projectId: 7 },
      body: { name: "team", kind: "github_token", secret: TOKEN },
    });
    const out = printed.join("\n");
    expect(out).toContain(
      "fine-grained GitHub token with the Copilot permission",
    );
    expect(out).not.toContain("SECRET");
  });

  it("never takes the secret from an argument or a flag, and asks for its kind", async ({
    expect,
  }) => {
    const { run, calls, input } = create();
    await expect(run("accountAdd", "team --project hello")).rejects.toThrow(
      "--claude, --api-key or --copilot",
    );
    await expect(
      run("accountAdd", "team --claude --copilot --project hello"),
    ).rejects.toThrow("--claude, --api-key or --copilot");
    // Nothing on stdin: a value on the command line is not the secret.
    input.content = "";
    await expect(
      run("accountAdd", `team --api-key ${TOKEN} --project hello`),
    ).rejects.toThrow();
    await expect(
      run("accountAdd", `team --api-key --secret ${TOKEN} --project hello`),
    ).rejects.toThrow();
    expect(calls).toEqual([]);
  });

  it("refuses an empty stdin rather than adding nothing", async ({
    expect,
  }) => {
    const { run, calls, input } = create();
    input.content = "\n";
    await expect(
      run("accountAdd", "team --api-key --project hello"),
    ).rejects.toThrow("No secret was given");
    expect(calls).toEqual([]);
  });

  it("names an account for default, rename, lend, unlend, revoke and delete", async ({
    expect,
  }) => {
    const { run, calls } = create();
    await run("accountDefault", "team --project hello");
    await run("accountRename", "team crew --project hello");
    await run("accountLend", "team other --project hello");
    await run("accountUnlend", "team other --project hello");
    await run("accountRevoke", "team --project hello");
    await run("accountDelete", "team --project hello");
    expect(calls.map((it) => [it.name, it.request])).toEqual([
      ["default", { params: { projectId: 7, account: "team" } }],
      [
        "rename",
        { params: { projectId: 7, account: "team" }, body: { name: "crew" } },
      ],
      [
        "lend",
        { params: { projectId: 7, account: "team" }, body: { projectId: 9 } },
      ],
      ["unlend", { params: { projectId: 7, account: "team", borrowerId: 9 } }],
      ["revoke", { params: { projectId: 7, account: "team" } }],
      ["delete", { params: { projectId: 7, account: "team" } }],
    ]);
  });

  it("moves an account with --to, and says it was the default of the project it left (#Q4672)", async ({
    expect,
  }) => {
    const { run, calls, printed } = create();
    await run("accountMove", "team --to other --project hello");
    expect(calls).toEqual([
      {
        name: "move",
        request: {
          params: { projectId: 7, account: "team" },
          body: { projectId: 9 },
        },
      },
    ]);
    const out = printed.join("\n");
    expect(out).toContain("Moved team to other.");
    expect(out).toContain("It was the default account of hello");
  });

  it("makes a host agent the default with --agent, and wants an account or --agent, not both (#Q4914)", async ({
    expect,
  }) => {
    const { run, calls, printed } = create();
    await run("accountDefault", "--agent antigravity --project hello");
    expect(calls).toEqual([
      {
        name: "default-agent",
        request: { params: { projectId: 7 }, body: { agent: "antigravity" } },
      },
    ]);
    expect(printed.join("\n")).toContain(
      "Antigravity (host) is the project's default",
    );
    await expect(
      run("accountDefault", "team --agent claude --project hello"),
    ).rejects.toThrow(/exactly one/);
    await expect(run("accountDefault", "--project hello")).rejects.toThrow(
      /exactly one/,
    );
    expect(calls).toHaveLength(1);
  });
});
