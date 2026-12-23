import { basename } from "node:path";

import { $inject, type AlephaMeta } from "alepha";
import { DateTimeProvider } from "alepha/datetime";
import { FileSystemProvider, ShellProvider } from "alepha/system";

import { version as frameworkVersion } from "../alephaPackageJson.ts";

/**
 * Resolves the {@link AlephaMeta} record that `alepha build` and `alepha dev`
 * bake into the bundles.
 *
 * One resolution feeds every define site, so the server bundle and the client
 * bundle cannot disagree about what is deployed.
 *
 * Everything here runs in the CLI, which is the only place that has both git
 * and a filesystem. The bundle itself never probes anything: by the time the
 * app runs, the answers are already constants.
 */
export class MetaResolver {
  protected readonly shell = $inject(ShellProvider);
  protected readonly fs = $inject(FileSystemProvider);
  protected readonly dateTime = $inject(DateTimeProvider);

  public async resolve(options: MetaResolveOptions): Promise<AlephaMeta> {
    const override = options.override ?? {};

    return {
      // An override of `""` is treated as absent throughout. A config that
      // computes its value (`pkg.version` on a package that has none) yields
      // an empty string rather than throwing, and publishing a blank is worse
      // than falling through to what git says.
      name: override.name || (await this.appName(options.root)),
      version:
        override.version ||
        (await this.gitTag()) ||
        (await this.gitDescribe()) ||
        "latest",
      commit: override.commit || (await this.gitCommit()),
      build: {
        date: this.dateTime.nowISOString(),
        runtime: options.runtime,
        dev: options.dev,
      },
      framework: await this.frameworkVersion(),
    };
  }

  /**
   * The version of Alepha that is building, as {@link AlephaMeta.framework}.
   *
   * `alepha/package.json` is right wherever the framework was installed from
   * npm: the release writes the real version into the manifest it publishes.
   * Inside the Alepha repository it is not. A release sets that version on
   * its runner only and never commits it (#Q3640), so the manifest on `main`
   * holds a stale placeholder, and every build made there (Lore, alepha.dev,
   * the showcase) reported it: lore.alepha.app said `0.38.0` with framework
   * `0.37.0` (#Q3785). There, the framework's version is the repository's,
   * read from git the way {@link resolve} reads the app's.
   *
   * "Inside the Alepha repository" is this file sitting at
   * `framework/packages/alepha/` of its git checkout. Anything else keeps the
   * manifest: an npm install, under `node_modules`; a vendored copy such as
   * `.vendor/alepha`, whose git is the downstream app's and carries the app's
   * tags; or no git at all.
   */
  protected async frameworkVersion(): Promise<string> {
    const here = import.meta.dirname;
    const prefix = await this.git("git rev-parse --show-prefix", here);
    if (!prefix?.startsWith("framework/packages/alepha/")) {
      return frameworkVersion;
    }
    return (
      (await this.gitTag(here)) ||
      (await this.gitDescribe(here)) ||
      frameworkVersion
    );
  }

  /**
   * The record as a Vite `define` entry, ready to merge into a build config.
   *
   * ⚠️ Double-encoded, and that is the whole point of this method existing.
   * `define` substitutes its value as raw source text, so a single
   * `JSON.stringify` would emit a bare object literal - fine in the expression
   * position it is read from today, but one refactor away from a parser taking
   * `{...}` for a block. Emitting a string literal instead cannot be reparsed
   * as anything else, and the reader pays one `JSON.parse` per process.
   */
  public define(meta: AlephaMeta): { __ALEPHA_META__: string } {
    return { __ALEPHA_META__: JSON.stringify(JSON.stringify(meta)) };
  }

  /**
   * Make the record visible to code running IN THIS PROCESS.
   *
   * `define` only reaches what a bundler transforms, and `BuildPrerenderTask`
   * does not go through one: it invokes `$page` and `static` `$route` handlers
   * on the already-created primitives, inside the CLI, so `alepha.meta` there
   * finds no token and falls back. The prerendered HTML then disagreed with
   * the bundles sitting beside it in the same `dist/` - alepha.dev shipped a
   * header reading "v latest" while its own client bundle carried 0.27.1, and
   * only hydration corrected it.
   *
   * Assigning to `globalThis` creates a real global binding, so the plain
   * `typeof __ALEPHA_META__` guard in core resolves it with no knowledge of
   * how it got there. A JSON string rather than the object, because that guard
   * is followed by a `JSON.parse`. Same mechanism the dev server uses to hand
   * the record to the browser.
   */
  public install(meta: AlephaMeta): void {
    (globalThis as Record<string, unknown>).__ALEPHA_META__ =
      JSON.stringify(meta);
  }

  /**
   * The app's name when `alepha.config.ts` gives none: the `name` in the
   * root's `package.json`, slugified (`@acme/web` is `acme-web`), else the
   * folder's.
   *
   * The package first, because a folder is not the app's: a CI that checks
   * out into a new folder per run named every build after that folder
   * (#Q6182). It is also what `infra()`, `alepha pack` and the `lore`
   * commands read.
   */
  public async appName(root: string): Promise<string> {
    const name = await this.fs
      .readJsonFile<{ name?: unknown }>(this.fs.join(root, "package.json"))
      .then((pkg) => pkg?.name)
      .catch(() => undefined);
    const slug = typeof name === "string" ? this.slug(name) : "";
    return slug || this.slug(basename(root)) || "unknown";
  }

  /**
   * The app as the manifest and the SBOM name it: the slug of the name baked
   * into the bundles, so an operator comparing `/version` with a deploy
   * target compares one string. The Worker's placeholder name follows the
   * same rule, in `BuildCloudflareTask`, which cannot import this file.
   */
  public async projectName(root: string, meta?: AlephaMeta): Promise<string> {
    return (meta?.name && this.slug(meta.name)) || (await this.appName(root));
  }

  /**
   * A name as a deploy can use it: lowercase letters, digits and hyphens, 63
   * characters at most. Empty when nothing of it is left.
   */
  protected slug(name: string): string {
    return name
      .toLowerCase()
      .replace(/[^a-z0-9-]+/g, "-")
      .replace(/^-+|-+$/g, "")
      .slice(0, 63);
  }

  /**
   * The tag on HEAD, or `undefined`.
   *
   * `--points-at` rather than `git describe --exact-match`: it exits 0 with
   * empty output when there is no tag, where describe treats that as an error.
   *
   * ⚠️ Returns nothing under a default `actions/checkout`, which fetches
   * shallow and passes `--no-tags`. A CI job whose artifact is deployed needs
   * `fetch-tags: true`, or every deploy reports `"latest"`.
   *
   * The first line wins when several tags point at the same commit. Arbitrary,
   * but stable, and the alternative (guessing which of them is "the version")
   * is worse than a rule anyone can predict.
   */
  protected async gitTag(root?: string): Promise<string | undefined> {
    const out = await this.git("git tag --points-at HEAD", root);
    const first = out?.split("\n")[0]?.trim();
    if (!first) {
      return undefined;
    }
    // `v0.27.1` and `0.27.1` are the same release named two ways.
    return first.replace(/^v(?=\d)/, "");
  }

  /**
   * The nearest release tag and how far HEAD is past it, or `undefined`:
   * `0.37.0-12-g4ad66a8` is twelve commits after `0.37.0`, at `4ad66a8`.
   *
   * What an untagged build reports (#Q3639). A continuously deployed app is
   * untagged on almost every deploy, and `"latest"` said nothing about which
   * release it had moved past. Apps used to cover that by publishing
   * `package.json`'s version instead, which stops working once a release sets
   * that version on its runner and never commits it: on `main` it is a
   * placeholder.
   *
   * `--match` keeps it to release-shaped tags, so a stray `latest` or
   * `deploy-x` tag is never taken for a version. A leading `v` is dropped,
   * as {@link gitTag} does.
   *
   * ⚠️ Needs the history back to a tag. A shallow checkout (the
   * `actions/checkout` default) finds none and falls through to `"latest"`:
   * a job whose build is deployed needs `fetch-depth: 0`.
   */
  protected async gitDescribe(root?: string): Promise<string | undefined> {
    const out = await this.git(
      `git describe --tags --match "[0-9]*.[0-9]*.[0-9]*" --match "v[0-9]*.[0-9]*.[0-9]*"`,
      root,
    );
    return out ? out.replace(/^v(?=\d)/, "") : undefined;
  }

  /**
   * Short commit SHA, or `undefined` when there is no git.
   *
   * Deliberately not `"unknown"`: absence is a fact consumers can read, where
   * a placeholder string is one they have to special-case.
   *
   * Unlike {@link gitTag} this survives a shallow clone, since resolving HEAD
   * needs no tags. So even a `"latest"` build says which commit it is.
   */
  protected async gitCommit(): Promise<string | undefined> {
    return (await this.git("git rev-parse --short HEAD")) || undefined;
  }

  /**
   * Run a git command, treating any failure as "no answer".
   *
   * A build outside a repository is completely normal - a tarball install, a
   * docker context that did not copy `.git` - and must not fail the build.
   *
   * `root` is where git runs: the process directory when omitted, which is
   * the app being built.
   */
  protected async git(
    command: string,
    root?: string,
  ): Promise<string | undefined> {
    try {
      return (await this.shell.run(command, { capture: true, root })).trim();
    } catch {
      return undefined;
    }
  }
}

export interface MetaResolveOptions {
  /**
   * The workspace root being built.
   */
  root: string;

  /**
   * What the server bundle is being built to run on. `static` for a build with
   * no server at all.
   */
  runtime: AlephaMeta["build"]["runtime"];

  /**
   * True when resolving for `alepha dev` rather than `alepha build`.
   */
  dev: boolean;

  /**
   * Values from the app's `alepha.config.ts` `meta` block, which win over
   * anything resolved here.
   *
   * This is what an app uses when git is not the answer it wants to publish.
   * A continuously deployed app no longer needs it (#Q3639): an untagged
   * deploy reports `git describe`, the release it follows and the distance.
   */
  override?: Partial<Pick<AlephaMeta, "name" | "version" | "commit">>;
}
