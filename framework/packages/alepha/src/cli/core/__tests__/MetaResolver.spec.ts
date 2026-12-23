import { Alepha } from "alepha";
import {
  FileSystemProvider,
  MemoryFileSystemProvider,
  MemoryShellProvider,
  ShellProvider,
} from "alepha/system";
import { afterEach, describe, expect, it } from "vitest";

import { version as frameworkVersion } from "../alephaPackageJson.ts";
import { MetaResolver } from "../services/MetaResolver.ts";

const TAG = "git tag --points-at HEAD";
const SHA = "git rev-parse --short HEAD";
const PREFIX = "git rev-parse --show-prefix";
const DESCRIBE = `git describe --tags --match "[0-9]*.[0-9]*.[0-9]*" --match "v[0-9]*.[0-9]*.[0-9]*"`;

const setup = (
  outputs: Record<string, string>,
  errors?: Record<string, string>,
) => {
  const alepha = Alepha.create().with({
    provide: ShellProvider,
    use: MemoryShellProvider,
  });
  alepha.inject(MemoryShellProvider).configure({ outputs, errors });
  return alepha.inject(MetaResolver);
};

describe("MetaResolver", () => {
  describe("version", () => {
    it("should take the git tag on HEAD", async () => {
      const meta = await setup({ [TAG]: "0.27.1\n" }).resolve({
        root: "/w/lore",
        runtime: "workerd",
        dev: false,
      });

      expect(meta.version).toBe("0.27.1");
    });

    it("should strip a leading v, so v0.27.1 and 0.27.1 report the same", async () => {
      const meta = await setup({ [TAG]: "v0.27.1\n" }).resolve({
        root: "/w/lore",
        runtime: "node",
        dev: false,
      });

      expect(meta.version).toBe("0.27.1");
    });

    it("should describe an untagged commit by the release it follows", async () => {
      // The normal case for a continuously deployed app: tags are created per
      // release, so most deploys are genuinely not a tagged version (#Q3639).
      const meta = await setup({
        [TAG]: "",
        [DESCRIBE]: "v0.37.0-12-g4ad66a8\n",
      }).resolve({
        root: "/w/lore",
        runtime: "workerd",
        dev: false,
      });

      expect(meta.version).toBe("0.37.0-12-g4ad66a8");
    });

    it("should prefer the exact tag over a describe", async () => {
      const meta = await setup({
        [TAG]: "0.38.0\n",
        [DESCRIBE]: "0.38.0\n",
      }).resolve({ root: "/w/lore", runtime: "node", dev: false });

      expect(meta.version).toBe("0.38.0");
    });

    it("should report latest when no release tag is reachable", async () => {
      // A shallow checkout, or a repository with no release yet.
      const meta = await setup(
        { [TAG]: "" },
        { [DESCRIBE]: "fatal: No names found, cannot describe anything." },
      ).resolve({
        root: "/w/lore",
        runtime: "workerd",
        dev: false,
      });

      expect(meta.version).toBe("latest");
    });

    it("should report latest when git is unavailable entirely", async () => {
      const meta = await setup({}, { [TAG]: "not a git repository" }).resolve({
        root: "/w/lore",
        runtime: "node",
        dev: false,
      });

      expect(meta.version).toBe("latest");
    });

    it("should take the first tag when several point at HEAD", async () => {
      const meta = await setup({
        [TAG]: "0.27.1\nrelease-candidate\n",
      }).resolve({
        root: "/w/lore",
        runtime: "node",
        dev: false,
      });

      expect(meta.version).toBe("0.27.1");
    });
  });

  describe("framework", () => {
    const run = (
      outputs: Record<string, string>,
      errors?: Record<string, string>,
    ) =>
      setup(outputs, errors).resolve({
        root: "/w/lore",
        runtime: "workerd",
        dev: false,
      });

    it("should take the tag on HEAD inside the Alepha repository, not the stale package.json", async () => {
      // The release never commits its version (#Q3640), so package.json on
      // main is a placeholder: lore.alepha.app said framework 0.37.0 after
      // 0.38.0 shipped (#Q3785).
      const meta = await run({
        [PREFIX]: "framework/packages/alepha/src/cli/core/services/\n",
        [TAG]: "0.38.0\n",
      });

      expect(meta.framework).toBe("0.38.0");
    });

    it("should describe an untagged commit of the Alepha repository", async () => {
      const meta = await run({
        [PREFIX]: "framework/packages/alepha/src/cli/core/services/\n",
        [TAG]: "",
        [DESCRIBE]: "0.38.0-4-g1a2b3c4\n",
      });

      expect(meta.framework).toBe("0.38.0-4-g1a2b3c4");
    });

    it("should run its git commands in the framework's own directory", async () => {
      const alepha = Alepha.create().with({
        provide: ShellProvider,
        use: MemoryShellProvider,
      });
      const shell = alepha.inject(MemoryShellProvider);
      shell.configure({
        outputs: {
          [PREFIX]: "framework/packages/alepha/src/cli/core/services/\n",
          [TAG]: "0.38.0\n",
        },
      });
      await alepha.inject(MetaResolver).resolve({
        root: "/w/lore",
        runtime: "node",
        dev: false,
      });

      const prefixCall = shell.calls.find((call) => call.command === PREFIX);
      expect(prefixCall?.options.root).toBeTruthy();
      expect(
        shell.calls.some(
          (call) =>
            call.command === TAG &&
            call.options.root === prefixCall?.options.root,
        ),
      ).toBe(true);
    });

    it("should keep package.json's version in a vendored copy, whose tags are the app's", async () => {
      const meta = await run({
        [PREFIX]: ".vendor/alepha/src/cli/core/services/\n",
        [TAG]: "2.4.0\n",
      });

      expect(meta.framework).toBe(frameworkVersion);
    });

    it("should keep package.json's version when installed from npm", async () => {
      const meta = await run({
        [PREFIX]: "node_modules/alepha/dist/cli/\n",
        [TAG]: "2.4.0\n",
      });

      expect(meta.framework).toBe(frameworkVersion);
    });

    it("should keep package.json's version with no git at all", async () => {
      const meta = await run({}, { [PREFIX]: "not a git repository" });

      expect(meta.framework).toBe(frameworkVersion);
    });

    it("should fall back to package.json when the repository has no release tag", async () => {
      const meta = await run(
        {
          [PREFIX]: "framework/packages/alepha/src/cli/core/services/\n",
          [TAG]: "",
        },
        { [DESCRIBE]: "fatal: No names found, cannot describe anything." },
      );

      expect(meta.framework).toBe(frameworkVersion);
    });
  });

  describe("commit", () => {
    it("should resolve even on an untagged commit, which is what identifies that build", async () => {
      const meta = await setup({ [TAG]: "", [SHA]: "6faea71\n" }).resolve({
        root: "/w/lore",
        runtime: "workerd",
        dev: false,
      });

      expect(meta.version).toBe("latest");
      expect(meta.commit).toBe("6faea71");
    });

    it('should be absent rather than "unknown" when there is no git', async () => {
      // Absence is the signal. A literal "unknown" would be a value consumers
      // have to special-case, which is the boilerplate this replaces.
      const meta = await setup({}, { [SHA]: "not a git repository" }).resolve({
        root: "/w/lore",
        runtime: "node",
        dev: false,
      });

      expect(meta.commit).toBeUndefined();
    });
  });

  describe("name", () => {
    const named = async (
      root: string,
      pkg?: string,
      override?: { name?: string },
    ) => {
      const alepha = Alepha.create()
        .with({ provide: ShellProvider, use: MemoryShellProvider })
        .with({ provide: FileSystemProvider, use: MemoryFileSystemProvider });
      if (pkg !== undefined) {
        const fs = alepha.inject(MemoryFileSystemProvider);
        await fs.mkdir(root, { recursive: true });
        await fs.writeFile(`${root}/package.json`, pkg);
      }
      const resolver = alepha.inject(MetaResolver);
      const meta = await resolver.resolve({
        root,
        runtime: "node",
        dev: false,
        override,
      });
      return { meta, project: await resolver.projectName(root, meta) };
    };

    it("should take package.json's name, whatever folder the build runs in", async () => {
      // A CI that checks out into a folder per run named every build after
      // that folder (#Q6182).
      const pkg = JSON.stringify({ name: "myapp" });
      const one = await named("/w/ci-1", pkg);
      const two = await named("/w/ci-2", pkg);

      expect([one.meta.name, two.meta.name]).toEqual(["myapp", "myapp"]);
      expect([one.project, two.project]).toEqual(["myapp", "myapp"]);
    });

    it("should slugify a scoped package name", async () => {
      const { meta } = await named("/w/web", '{"name":"@acme/Web"}');

      expect(meta.name).toBe("acme-web");
    });

    it("should let meta.name win, and name the manifest after it", async () => {
      const { meta, project } = await named("/w/web", '{"name":"web"}', {
        name: "My App",
      });

      expect(meta.name).toBe("My App");
      expect(project).toBe("my-app");
    });

    it("should fall back to the slugified folder without a usable package name", async () => {
      for (const pkg of [undefined, "{}", '{"name":"@/"}', '{"name":3}', "{"]) {
        const { meta, project } = await named("/w/My App", pkg);

        expect(meta.name).toBe("my-app");
        expect(project).toBe("my-app");
      }
    });
  });

  describe("override", () => {
    it("should let an app publish its own version instead of the tag", async () => {
      // A private package with no version of its own that deliberately
      // publishes the framework's.
      const meta = await setup({ [TAG]: "0.27.1\n" }).resolve({
        root: "/w/lore",
        runtime: "workerd",
        dev: false,
        override: { version: "9.9.9" },
      });

      expect(meta.version).toBe("9.9.9");
    });

    it("should ignore an override whose value is empty, rather than publish a blank", async () => {
      const meta = await setup({ [TAG]: "0.27.1\n" }).resolve({
        root: "/w/lore",
        runtime: "node",
        dev: false,
        override: { version: "" },
      });

      expect(meta.version).toBe("0.27.1");
    });
  });

  describe("build", () => {
    it("should carry the runtime it was built for", async () => {
      const meta = await setup({}).resolve({
        root: "/w/lore",
        runtime: "workerd",
        dev: false,
      });

      expect(meta.build.runtime).toBe("workerd");
      expect(meta.build.dev).toBe(false);
    });

    it("should mark a dev-server record as dev, so its date is not read as a build", async () => {
      const meta = await setup({}).resolve({
        root: "/w/lore",
        runtime: "node",
        dev: true,
      });

      expect(meta.build.dev).toBe(true);
    });

    it("should always stamp a date, unlike the no-build fallback", async () => {
      const meta = await setup({}).resolve({
        root: "/w/lore",
        runtime: "node",
        dev: false,
      });

      expect(meta.build.date).toMatch(/^\d{4}-\d{2}-\d{2}T/);
    });
  });

  describe("define", () => {
    it("should bake the record as a JSON string, so no transform can reparse it as a block", async () => {
      const resolver = setup({ [TAG]: "0.27.1\n" });
      const meta = await resolver.resolve({
        root: "/w/lore",
        runtime: "workerd",
        dev: false,
      });

      const value = resolver.define(meta).__ALEPHA_META__;

      // Double-encoded on purpose: `define` substitutes the value as raw
      // source, so this has to BE a string literal in the output, not an
      // object literal that a parser could take for a block.
      expect(value.startsWith('"')).toBe(true);
      expect(JSON.parse(JSON.parse(value))).toEqual(meta);
    });

    it("should survive a value containing quotes without breaking the substitution", async () => {
      const resolver = setup({});
      const meta = await resolver.resolve({
        root: "/w/lore",
        runtime: "node",
        dev: false,
        override: { name: 'we"ird' },
      });

      const value = resolver.define(meta).__ALEPHA_META__;

      expect(JSON.parse(JSON.parse(value)).name).toBe('we"ird');
    });
  });

  describe("install", () => {
    afterEach(() => {
      delete (globalThis as Record<string, unknown>).__ALEPHA_META__;
    });

    /**
     * `BuildPrerenderTask` renders pages and routes IN-PROCESS, inside the
     * CLI, where the build token was never substituted. Without this the
     * prerendered HTML carries the no-build fallback while the bundles beside
     * it carry the real record - `alepha.dev` shipped a header reading
     * "v latest" that way, corrected only once hydration replaced it.
     */
    it("should make the record visible to an in-process render", async () => {
      const resolver = setup({ [TAG]: "0.27.1\n" });
      const meta = await resolver.resolve({
        root: "/w/docs",
        runtime: "static",
        dev: false,
      });

      resolver.install(meta);

      expect(Alepha.create().meta).toEqual(meta);
    });

    it("should install a string, so the typeof guard in core sees a binding", async () => {
      const resolver = setup({});
      const meta = await resolver.resolve({
        root: "/w/docs",
        runtime: "node",
        dev: false,
      });

      resolver.install(meta);

      // Core reads `typeof __ALEPHA_META__ === "string"` and JSON.parses it.
      // An object here would satisfy the guard and then throw on parse.
      expect(
        typeof (globalThis as Record<string, unknown>).__ALEPHA_META__,
      ).toBe("string");
    });
  });
});
