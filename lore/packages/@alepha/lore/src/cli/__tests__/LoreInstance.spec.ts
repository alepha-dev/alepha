import { Alepha } from "alepha";
import { AlephaDateTime } from "alepha/datetime";
import { FileSystemProvider, MemoryFileSystemProvider } from "alepha/system";
import { describe, expect, it } from "vitest";

import { LoreNoInstanceError, resolveLoreUrl } from "../../client/loreUrl.ts";
import { LoreClientService } from "../services/LoreClientService.ts";
import { LoreProjectLink } from "../services/LoreProjectLink.ts";
import { LoreTokenStore } from "../services/LoreTokenStore.ts";

/**
 * Which Lore instance a command talks to (#Q4777). There is no default one:
 *
 * 1. `LORE_URL`
 * 2. `lore({ url })`, for a deploy
 * 3. `url` in the nearest `.alepha/lore.json`
 * 4. the last `lore login <url>`, for the `lore` binary only
 * 5. otherwise exit code 3, naming every way to name one
 */
describe("the Lore instance", () => {
  const setup = async (
    options: {
      env?: Record<string, string>;
      link?: Record<string, unknown>;
      lastLogin?: string;
    } = {},
  ) => {
    const alepha = Alepha.create({
      env: {
        LOG_LEVEL: "error",
        HOME: "/home/dev",
        LORE_API_KEY: "",
        LORE_URL: "",
        LORE_PROJECT: "",
        ...options.env,
      },
    })
      .with({ provide: FileSystemProvider, use: MemoryFileSystemProvider })
      .with(AlephaDateTime)
      .with(LoreTokenStore)
      .with(LoreProjectLink)
      .with(LoreClientService);

    // Written before start: the link and the last login are read then.
    const fs = alepha.inject(MemoryFileSystemProvider);
    if (options.link) {
      await fs.mkdir(`${process.cwd()}/.alepha`, { recursive: true });
      await fs.writeJsonFile(
        `${process.cwd()}/.alepha/lore.json`,
        options.link,
      );
    }
    if (options.lastLogin) {
      await alepha.inject(LoreTokenStore).setCurrent(options.lastLogin);
    }

    await alepha.start();

    return {
      alepha,
      fs,
      client: alepha.inject(LoreClientService),
      tokens: alepha.inject(LoreTokenStore),
    };
  };

  describe("the lore binary", () => {
    it("refuses with exit code 3 when nothing names one", async () => {
      const { client } = await setup();

      expect(client.instance()).toBeUndefined();
      expect(() => client.hostname()).toThrow(LoreNoInstanceError.MESSAGE);
      try {
        client.hostname();
      } catch (error) {
        expect(error).toMatchObject({ name: "COMMAND", data: { exitCode: 3 } });
      }
    });

    it("refuses a request too, rather than sending it anywhere", async () => {
      const { client } = await setup({ env: { LORE_API_KEY: "k" } });

      expect(() => client.scope().hostname).toThrow(/lore login <url>/);
    });

    it("takes the last lore login", async () => {
      const { client } = await setup({
        lastLogin: "https://lore.example.com",
      });

      expect(client.instance()).toEqual({
        url: "https://lore.example.com",
        from: "the last lore login",
      });
    });

    it("prefers .alepha/lore.json to the last login", async () => {
      const { client } = await setup({
        link: { project: "acme", url: "https://lore.acme.test/" },
        lastLogin: "https://lore.example.com",
      });

      expect(client.hostname()).toBe("https://lore.acme.test");
      expect(client.instance()?.from).toMatch(/\.alepha\/lore\.json$/);
    });

    it("reads a link that names only the instance", async () => {
      const { client } = await setup({
        link: { url: "https://lore.acme.test" },
      });

      expect(client.hostname()).toBe("https://lore.acme.test");
    });

    it("prefers LORE_URL to everything", async () => {
      const { client } = await setup({
        env: { LORE_URL: "https://lore.ci.test" },
        link: { url: "https://lore.acme.test" },
        lastLogin: "https://lore.example.com",
      });

      expect(client.instance()).toEqual({
        url: "https://lore.ci.test",
        from: "LORE_URL",
      });
    });
  });

  describe("a deploy", () => {
    it("never follows the last login", async () => {
      const { client } = await setup({
        lastLogin: "https://lore.example.com",
      });

      client.forDeploy(undefined);

      expect(client.instance()).toBeUndefined();
      expect(() => client.hostname()).toThrow(LoreNoInstanceError.MESSAGE);
    });

    it("takes lore({ url }) above the link, and LORE_URL above both", async () => {
      const linked = await setup({
        link: { url: "https://lore.acme.test" },
      });
      linked.client.forDeploy("https://lore.config.test");
      expect(linked.client.hostname()).toBe("https://lore.config.test");

      const env = await setup({
        env: { LORE_URL: "https://lore.ci.test" },
        link: { url: "https://lore.acme.test" },
      });
      env.client.forDeploy("https://lore.config.test");
      expect(env.client.hostname()).toBe("https://lore.ci.test");
    });

    it("takes the link when the config names no url", async () => {
      const { client } = await setup({
        link: { project: "acme", url: "https://lore.acme.test" },
        lastLogin: "https://lore.example.com",
      });

      client.forDeploy(undefined);

      expect(client.hostname()).toBe("https://lore.acme.test");
    });
  });

  describe("LORE_API_KEY", () => {
    it("goes to the instance LORE_URL names", async () => {
      const { client } = await setup({
        env: { LORE_API_KEY: "k", LORE_URL: "https://lore.acme.test" },
        link: { url: "https://lore.other.test" },
      });

      await expect(client.authorization()).resolves.toBe("Bearer k");
    });

    it("never goes to an instance a repository's lore.json names", async () => {
      const { client } = await setup({
        env: { LORE_API_KEY: "k" },
        link: { url: "https://lore.attacker.test" },
      });

      await expect(client.authorization()).rejects.toThrow(
        /LORE_API_KEY is sent only to the instance LORE_URL names/,
      );
    });

    it("never goes to the instance of the last login", async () => {
      const { client } = await setup({
        env: { LORE_API_KEY: "k" },
        lastLogin: "https://lore.example.com",
      });

      await expect(client.authorization()).rejects.toThrow(/Set LORE_URL=/);
    });

    it("goes to a deploy's linked instance, whose code already runs", async () => {
      const { client } = await setup({
        env: { LORE_API_KEY: "k" },
        link: { url: "https://lore.acme.test" },
      });
      client.forDeploy(undefined);

      await expect(client.authorization()).resolves.toBe("Bearer k");
    });
  });

  describe("the last-login pointer", () => {
    /**
     * ⚠️ An older CLI rewrites `credentials.json` with `{ version, hosts }`
     * only, on every refresh. A pointer kept there would be erased by it.
     */
    it("survives an older CLI rewriting credentials.json", async () => {
      const { fs, tokens } = await setup();
      await tokens.setCurrent("https://lore.example.com");

      await fs.writeJsonFile(tokens.path(), {
        version: 1,
        hosts: { "https://lore.example.com": { accessToken: "t" } },
      });

      expect(await tokens.current()).toBe("https://lore.example.com");
    });

    it("is forgotten only when it names the instance signed out of", async () => {
      const { client, tokens } = await setup({
        lastLogin: "https://lore.example.com",
      });

      expect(await client.forgetLogin("https://lore.other.test")).toBe(false);
      expect(await tokens.current()).toBe("https://lore.example.com");

      expect(await client.forgetLogin("https://lore.example.com")).toBe(true);
      expect(await tokens.current()).toBeUndefined();
      expect(client.instance()).toBeUndefined();
    });
  });
});

/**
 * The helper `LoreApiClient`, the Playwright reporter and persona sign-in
 * share: no file read, options then `LORE_URL`.
 */
describe("resolveLoreUrl", () => {
  it("takes the first non-empty candidate, without its trailing slash", () => {
    expect(
      resolveLoreUrl(undefined, "  ", "https://lore.example.com/", "x"),
    ).toBe("https://lore.example.com");
  });

  it("adds https:// to a bare host", () => {
    expect(resolveLoreUrl("lore.example.com")).toBe("https://lore.example.com");
  });

  it("throws the no-instance error when nothing names one", () => {
    expect(() => resolveLoreUrl(undefined, "")).toThrow(LoreNoInstanceError);
  });
});
