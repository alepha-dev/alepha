import { Alepha } from "alepha";
import { CliProvider, CommandError } from "alepha/command";
import {
  FileSystemProvider,
  MemoryFileSystemProvider,
  MemoryShellProvider,
  ShellProvider,
} from "alepha/system";
import { describe, it } from "vitest";

import { InitCommand } from "../commands/init.ts";

const setup = async (config?: string, env: Record<string, string> = {}) => {
  // `LORE_URL` blanked: a developer who uses Lore has it exported.
  const alepha = Alepha.create({ env: { LORE_URL: "", ...env } })
    .with({ provide: FileSystemProvider, use: MemoryFileSystemProvider })
    .with({ provide: ShellProvider, use: MemoryShellProvider });
  const fs = alepha.inject(MemoryFileSystemProvider);
  await fs.writeFile("/project/package.json", JSON.stringify({ name: "demo" }));
  if (config !== undefined)
    await fs.writeFile("/project/alepha.config.ts", config);
  return {
    alepha,
    fs,
    cli: alepha.inject(CliProvider),
    command: alepha.inject(InitCommand),
    shell: alepha.inject(MemoryShellProvider),
  };
};

const header = `import { defineConfig } from "alepha/cli/config";
import { cloudflare, bay, infra } from "alepha/cli/infra";
`;
const canonical = `${header}export default defineConfig({
  services: [Api, Web],
  plugins: [otherPlugin(), infra({ name: "custom", project: "org", default: "preview", secrets: { keys: ["TOKEN"] }, environments: {
    production: cloudflare({ domain: "app.example.com", jurisdiction: "eu" }),
    preview: bay({ host: "deploy@bay.example.com" }),
  } })],
});`;

describe("init --infra", () => {
  for (const preset of ["default", "saas"]) {
    for (const flag of [
      "--infra cf",
      "--infra=cf",
      "--infra cloudflare",
      "--infra=cloudflare",
    ]) {
      it(`generates active production infrastructure for ${preset} with ${flag}`, async ({
        expect,
      }) => {
        const { cli, command, fs } = await setup();
        await cli.run(command.init, {
          root: "/project",
          argv: `--preset ${preset} ${flag}`,
        });
        const config = fs.getFileContent("/project/alepha.config.ts")!;
        expect(config).toContain(
          'import { cloudflare, infra } from "alepha/cli/infra";',
        );
        expect(config).not.toContain("// import { cloudflare, infra }");
        expect(config).toContain("production: cloudflare(),");
        expect(config).not.toContain("preview: cloudflare()");
        expect(config).toContain('db: { dialects: ["sqlite", "postgres"] },');
        expect(config).not.toMatch(/^\s*(?:name|project|default|runtime):/m);
      });
    }
  }

  it("keeps infrastructure opt-in when the flag is omitted", async ({
    expect,
  }) => {
    const { cli, command, fs } = await setup();
    await cli.run(command.init, { root: "/project" });
    expect(fs.getFileContent("/project/alepha.config.ts")).toContain(
      "// import { cloudflare, infra }",
    );
  });

  for (const argv of [
    "--infra bay",
    "--infra=unknown",
    "--infra",
    "--platform cf",
    "--deploy cf",
  ]) {
    it(`refuses ${argv} before writes/install`, async ({ expect }) => {
      const { cli, command, fs, shell } = await setup();
      const writes = fs.writeFileCalls.length;
      await expect(
        cli.run(command.init, { root: "/project", argv }),
      ).rejects.toThrow();
      expect(fs.writeFileCalls).toHaveLength(writes);
      expect(shell.calls).toHaveLength(0);
    });
  }

  it("refuses an existing config before any scaffold writes/install", async ({
    expect,
  }) => {
    const config = canonical;
    const { cli, command, fs, shell } = await setup(config);
    const writes = fs.writeFileCalls.length;
    await expect(
      cli.run(command.init, { root: "/project", argv: "--infra cf" }),
    ).rejects.toThrow(
      /alepha\.config\.ts already exists[\s\S]*defineConfig[\s\S]*production: cloudflare[\s\S]*--force/,
    );
    await expect(
      cli.run(command.init, { root: "/project", argv: "--infra cf" }),
    ).rejects.toBeInstanceOf(CommandError);
    expect(fs.writeFileCalls).toHaveLength(writes);
    expect(shell.calls).toHaveLength(0);
    expect(fs.getFileContent("/project/alepha.config.ts")).toBe(config);
  });

  it("leaves an existing config alone when the flag is omitted", async ({
    expect,
  }) => {
    const { cli, command, fs } = await setup(canonical);
    await cli.run(command.init, { root: "/project" });
    expect(fs.getFileContent("/project/alepha.config.ts")).toBe(canonical);
  });

  it("keeps named-path guards and broad force while preserving .env", async ({
    expect,
  }) => {
    const { cli, command, fs } = await setup(canonical);
    await fs.writeFile("/project/.env", "TOKEN=keep-me\n");
    await expect(
      cli.run(command.init, { root: "/", argv: "project --infra cf" }),
    ).rejects.toThrow(/not empty/);
    await cli.run(command.init, {
      root: "/",
      argv: "project --infra cf --preset saas --force",
    });
    expect(fs.getFileContent("/project/.env")).toBe("TOKEN=keep-me\n");
    expect(fs.getFileContent("/project/alepha.config.ts")).toContain(
      "production: cloudflare(),",
    );
    expect(fs.getFileContent("/project/alepha.config.ts")).not.toContain(
      'domain: "app.example.com"',
    );
  });

  describe("--infra lore (#Q3142)", () => {
    const url = "https://lore.example.com";

    it("writes lore(), @alepha/lore, the sigil, and lore.json for another instance", async ({
      expect,
    }) => {
      const { cli, command, fs, shell } = await setup();
      await cli.run(command.init, {
        root: "/project",
        argv: `--infra lore --lore-url ${url}/`,
      });

      const config = fs.getFileContent("/project/alepha.config.ts")!;
      expect(config).toContain('import { lore } from "@alepha/lore/cli";');
      expect(config).toContain('import { infra } from "alepha/cli/infra";');
      expect(config).toContain("production: lore(),");

      const pkg = JSON.parse(fs.getFileContent("/project/package.json")!);
      expect(pkg.dependencies["@alepha/lore"]).toMatch(/^\^/);

      const entry = fs.getFileContent("/project/src/main.server.ts")!;
      expect(entry).toContain(
        'import { AlephaSigil } from "@alepha/lore/sigil";',
      );
      expect(entry).toContain("alepha.with(AlephaSigil);");
      // The browser half sends the page views (#Q3158's walk).
      const browser = fs.getFileContent("/project/src/main.browser.ts")!;
      expect(browser).toContain(
        'import { AlephaSigil } from "@alepha/lore/sigil";',
      );
      expect(browser).toContain("alepha.with(AlephaSigil);");

      // The project's address goes into the link first, so the project's
      // `lore` CLI knows where to look the project up (#Q4777, #Q5835).
      expect(JSON.parse(fs.getFileContent("/project/lore.json")!)).toEqual({
        project: `${url}/demo`,
      });
      expect(
        shell.calls.some((call) =>
          call.command.endsWith("lore project link demo"),
        ),
      ).toBe(true);
    });

    it("takes --lore-project, and LORE_URL when no flag names the instance", async ({
      expect,
    }) => {
      const { cli, command, fs } = await setup(undefined, { LORE_URL: url });
      await cli.run(command.init, {
        root: "/project",
        argv: "--infra lore --lore-project acme",
      });

      expect(JSON.parse(fs.getFileContent("/project/lore.json")!)).toEqual({
        project: `${url}/acme`,
      });
    });

    it("writes no lore.json when package.json says it all (#Q6184)", async ({
      expect,
    }) => {
      const { cli, command, fs, shell } = await setup();
      await cli.run(command.init, { root: "/project", argv: "--infra lore" });

      expect(fs.getFileContent("/project/lore.json")).toBeUndefined();
      expect(fs.getFileContent("/project/alepha.config.ts")).toContain(
        "production: lore(),",
      );
      const pkg = JSON.parse(fs.getFileContent("/project/package.json")!);
      expect(pkg.name).toBe("demo");
      expect(pkg.scripts.verify).toBe("alepha verify");
      // Linking would write the file.
      expect(
        shell.calls.some((call) => call.command.includes("project link")),
      ).toBe(false);
    });

    it("names the project in lore.json when it is not the package's", async ({
      expect,
    }) => {
      const { cli, command, fs } = await setup();
      await fs.writeFile(
        "/project/package.json",
        JSON.stringify({ name: "@acme/app" }),
      );
      await cli.run(command.init, {
        root: "/project",
        argv: "--infra lore --lore-project acme-app",
      });
      expect(fs.getFileContent("/project/lore.json")).toBeUndefined();

      const other = await setup();
      await other.cli.run(other.command.init, {
        root: "/project",
        argv: "--infra lore --lore-project acme",
      });
      expect(
        JSON.parse(other.fs.getFileContent("/project/lore.json")!),
      ).toEqual({ project: "https://lore.alepha.app/acme" });
    });

    it("keeps Cloudflare's config, dependencies and entry free of Lore", async ({
      expect,
    }) => {
      const { cli, command, fs } = await setup();
      await cli.run(command.init, { root: "/project", argv: "--infra cf" });

      expect(fs.getFileContent("/project/alepha.config.ts")).not.toContain(
        "@alepha/lore",
      );
      const pkg = JSON.parse(fs.getFileContent("/project/package.json")!);
      expect(pkg.dependencies["@alepha/lore"]).toBeUndefined();
      expect(fs.getFileContent("/project/src/main.server.ts")).not.toContain(
        "AlephaSigil",
      );
      expect(fs.getFileContent("/project/src/main.browser.ts")).not.toContain(
        "AlephaSigil",
      );
    });

    it("explains the Lore case over an existing config, before writing anything", async ({
      expect,
    }) => {
      const { cli, command, fs, shell } = await setup(canonical);
      const writes = fs.writeFileCalls.length;
      await expect(
        cli.run(command.init, {
          root: "/project",
          argv: `--infra lore --lore-url ${url}`,
        }),
      ).rejects.toThrow(
        /already exists[\s\S]*@alepha\/lore\/cli[\s\S]*lore\(\)[\s\S]*lore\.json[\s\S]*https:\/\/lore\.example\.com\/demo[\s\S]*AlephaSigil[\s\S]*SIGIL_SINK[\s\S]*--force/,
      );
      expect(fs.writeFileCalls).toHaveLength(writes);
      expect(shell.calls).toHaveLength(0);
    });
  });
});
