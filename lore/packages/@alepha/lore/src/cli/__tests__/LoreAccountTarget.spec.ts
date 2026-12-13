import { Alepha } from "alepha";
import {
  FileSystemProvider,
  MemoryFileSystemProvider,
  MemoryShellProvider,
  ShellProvider,
} from "alepha/system";
import { describe, it } from "vitest";

import { LoreDeployer } from "../services/LoreDeployer.ts";

/**
 * A copy deploying through an account (#Q4959): `lore deploy` builds the
 * Workers target for it, names the account in its line, and a copy created
 * with no machine lent takes the project's deploy account.
 */
describe("a copy deploying through an account", () => {
  const create = (
    options: {
      machines?: Array<{ id: string; slug: string }>;
      accounts?: Array<{
        id: string;
        name: string;
        status: string;
        defaultFor: string[];
        defaultSetFor?: string[];
      }>;
    } = {},
  ) => {
    const alepha = Alepha.create({
      env: { LORE_API_KEY: "k", LORE_URL: "", HOME: "/nonexistent" },
    })
      .with({ provide: FileSystemProvider, use: MemoryFileSystemProvider })
      .with({ provide: ShellProvider, use: MemoryShellProvider });
    const deployer = alepha.inject(LoreDeployer);
    const updates: unknown[] = [];
    Object.assign(deployer as unknown as Record<string, unknown>, {
      machines: {
        listMachines: async () => ({ items: options.machines ?? [] }),
      },
      accounts: {
        listAccounts: async () => ({ items: options.accounts ?? [] }),
      },
      apps: {
        createApp: async () => ({ id: "i1", app: "api", env: "staging" }),
        updateApp: async (request: { body: unknown }) => {
          updates.push(request.body);
          return { id: "i1", ...(request.body as object) };
        },
      },
    });
    return { deployer, updates };
  };

  it("builds the Workers target, with no machine to ask", async ({
    expect,
  }) => {
    const { deployer } = create();
    expect(
      await deployer.targetForInstance(7, "api", "staging", {
        accountId: "a1",
      }),
    ).toBe(LoreDeployer.TARGET_FOR_RUNTIME.workerd);
  });

  it("names the account as where the copy deploys", async ({ expect }) => {
    const { deployer } = create();
    expect(
      await deployer.destinationOf(7, {
        id: "i1",
        accountId: "a1",
        account: { name: "cf-main" },
      }),
    ).toBe("account 'cf-main'");
  });

  it("creates a copy on the project's deploy account when no machine is lent", async ({
    expect,
  }) => {
    const { deployer, updates } = create({
      accounts: [
        { id: "a1", name: "cf-old", status: "active", defaultFor: [] },
        {
          id: "a2",
          name: "cf-main",
          status: "active",
          defaultFor: ["deploy"],
          defaultSetFor: ["deploy"],
        },
      ],
    });
    await deployer.createInstance(7, "api", "staging");
    expect(updates).toEqual([{ accountId: "a2" }]);
  });

  it("still refuses with no machine lent and no account to choose", async ({
    expect,
  }) => {
    const { deployer } = create({
      accounts: [
        // The oldest stands in as the default, never set by hand: the CLI
        // does not pick between several on that.
        { id: "a1", name: "cf-1", status: "active", defaultFor: ["deploy"] },
        { id: "a2", name: "cf-2", status: "active", defaultFor: [] },
      ],
    });
    await expect(deployer.createInstance(7, "api", "staging")).rejects.toThrow(
      /No machine is lent/,
    );
  });

  it("prefers a lent machine to any account", async ({ expect }) => {
    const { deployer, updates } = create({
      machines: [{ id: "h1", slug: "vps" }],
      accounts: [
        {
          id: "a2",
          name: "cf-main",
          status: "active",
          defaultFor: ["deploy"],
          defaultSetFor: ["deploy"],
        },
      ],
    });
    await deployer.createInstance(7, "api", "staging");
    expect(updates).toEqual([{ machineId: "h1" }]);
  });
});
