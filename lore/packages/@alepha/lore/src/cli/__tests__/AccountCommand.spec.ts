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

import { AccountCommand } from "../commands/AccountCommand.ts";
import { LoreProjectResolver } from "../services/LoreProjectResolver.ts";
import { LoreSecretInput } from "../services/LoreSecretInput.ts";

const TOKEN = "cf-SPEC-SECRET-0123456789abcdef-token";

/**
 * `lore account` (#Q4961): `create` and `rotate` take the secret from stdin
 * or the terminal, never an argument, and never print it; every other
 * command names an account and calls the project API.
 */
describe("lore account", () => {
  const create = () => {
    const alepha = Alepha.create({
      env: {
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
    const command = alepha.inject(AccountCommand);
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
      name: "cf-main",
      provider: "cloudflare",
      capabilities: ["deploy"],
      accountCapabilities: ["deploy", "ingress"],
      config: { accountId: "abc" },
      hint: "oken",
      status: "active",
      createdAt: "2026-12-01T00:00:00Z",
      home: { id: 7, title: "Hello", slug: "hello" },
      isHome: true,
      defaultFor: ["deploy"],
      lentTo: [],
    };
    const record =
      (name: string, answer: unknown = account) =>
      async (request: unknown) => {
        calls.push({ name, request });
        return answer;
      };
    Object.assign(command as unknown as Record<string, unknown>, {
      api: {
        listAccounts: record("list", { items: [account] }),
        getAccount: record("get"),
        createAccount: record("create"),
        updateAccount: record("update"),
        rotateAccount: record("rotate"),
        verifyAccount: record("verify"),
        setDefaultAccount: record("default"),
        lendAccount: record("lend"),
        unlendAccount: record("unlend", { ok: true }),
        moveAccount: record("move", {
          account: { ...account, home: { id: 9, title: "Other" } },
          from: { id: 7, title: "Hello", slug: "hello" },
          wasDefaultFor: ["deploy"],
        }),
        revokeAccount: record("revoke"),
        deleteAccount: record("delete", { ok: true }),
      },
      github: {
        getProjectGitHubAccountInstallLink: record("github-install", {
          url: "https://github.com/apps/lore-acme/installations/new?state=s",
          authorizeUrl: "https://github.com/login/oauth/authorize?state=s",
          expiresAt: "2026-12-15T10:10:00Z",
        }),
      },
    });
    const run = async (cmd: keyof AccountCommand, argv: string) => {
      await alepha.inject(CliProvider).run(command[cmd] as never, { argv });
    };
    return { alepha, run, printed, calls, input };
  };

  it("creates a Cloudflare account with the token read from stdin, and never prints it", async ({
    expect,
  }) => {
    const { run, printed, calls, input } = create();
    input.content = `${TOKEN}\n`;
    await run(
      "create",
      "cf-main --provider cloudflare --account-id abc --capabilities deploy,ingress --project hello",
    );
    expect(calls).toEqual([
      {
        name: "create",
        request: {
          params: { projectId: 7 },
          body: {
            name: "cf-main",
            provider: "cloudflare",
            capabilities: ["deploy", "ingress"],
            config: { accountId: "abc" },
            secret: TOKEN,
          },
        },
      },
    ]);
    const out = printed.join("\n");
    expect(out).not.toContain("SECRET");
    expect(out).toContain("...oken");
  });

  it("creates a GitLab account on a self-hosted address, the token read from stdin (#Q4972)", async ({
    expect,
  }) => {
    const { run, printed, calls, input } = create();
    input.content = "glpat-SPEC-SECRET-0123456789\n";
    await run(
      "create",
      "acme-gitlab --provider gitlab --base-url https://git.example.com --project hello",
    );
    expect(calls).toEqual([
      {
        name: "create",
        request: {
          params: { projectId: 7 },
          body: {
            name: "acme-gitlab",
            provider: "gitlab",
            config: {
              baseUrl: "https://git.example.com",
              tokenScope: "project",
            },
            secret: "glpat-SPEC-SECRET-0123456789",
          },
        },
      },
    ]);
    expect(printed.join("\n")).not.toContain("SECRET");
  });

  it("prints the GitHub App's install link for a GitHub account, and reads no secret (#Q4972)", async ({
    expect,
  }) => {
    const { run, printed, calls } = create();
    await run("create", "ignored --provider github --project hello");
    expect(calls).toEqual([
      { name: "github-install", request: { params: { projectId: 7 } } },
    ]);
    const out = printed.join("\n");
    expect(out).toContain(
      "https://github.com/apps/lore-acme/installations/new?state=s",
    );
    expect(out).toContain("https://github.com/login/oauth/authorize?state=s");
    expect(out).toContain("lends every repository of the installation");
  });

  it("refuses a Cloudflare account with no account id before reading any secret", async ({
    expect,
  }) => {
    const { run, calls, input } = create();
    input.content = `${TOKEN}\n`;
    await expect(
      run("create", "cf-main --provider cloudflare --project hello"),
    ).rejects.toThrow(/--account-id/);
    expect(calls).toEqual([]);
  });

  it("rotates with the new token typed at the terminal, without echo", async ({
    expect,
  }) => {
    const { alepha, run, printed, calls, input } = create();
    input.tty = true;
    const prompts: string[] = [];
    Object.assign(alepha.inject(LoreSecretInput), {
      readTerminal: async (prompt: string) => {
        prompts.push(prompt);
        return TOKEN;
      },
    });
    await run("rotate", "cf-main --project hello");
    expect(prompts).toEqual(["New token (hidden): "]);
    expect(calls).toEqual([
      {
        name: "rotate",
        request: {
          params: { projectId: 7, account: "cf-main" },
          body: { secret: TOKEN },
        },
      },
    ]);
    expect(printed.join("\n")).not.toContain("SECRET");
  });

  it("lists, sets a default, lends for a subset, moves and unlends by name", async ({
    expect,
  }) => {
    const { run, printed, calls } = create();
    await run("list", "--project hello --capability deploy");
    await run("default", "cf-main --capability deploy --project hello");
    await run(
      "lend",
      "cf-main --to other --capabilities deploy --project hello",
    );
    await run("move", "cf-main --to other --project hello");
    await run("unlend", "cf-main --to other --project hello");
    expect(calls.map((it) => [it.name, it.request])).toEqual([
      ["list", { params: { projectId: 7 }, query: { capability: "deploy" } }],
      [
        "default",
        {
          params: { projectId: 7, account: "cf-main" },
          body: { capability: "deploy" },
        },
      ],
      [
        "lend",
        {
          params: { projectId: 7, account: "cf-main" },
          body: { projectId: 9, capabilities: ["deploy"] },
        },
      ],
      [
        "move",
        {
          params: { projectId: 7, account: "cf-main" },
          body: { projectId: 9 },
        },
      ],
      [
        "unlend",
        { params: { projectId: 7, account: "cf-main", borrowerId: 9 } },
      ],
    ]);
    const out = printed.join("\n");
    expect(out).toContain("cloudflare, deploy, ...oken, active");
    expect(out).toContain("It was the default of hello for deploy.");
  });

  it("updates metadata only, and refuses an update that changes nothing", async ({
    expect,
  }) => {
    const { run, calls } = create();
    await run("update", "cf-main --new-name cf-prod --project hello");
    expect(calls[0]?.request).toEqual({
      params: { projectId: 7, account: "cf-main" },
      body: { name: "cf-prod" },
    });
    await expect(run("update", "cf-main --project hello")).rejects.toThrow(
      /Nothing to change/,
    );
  });
});
