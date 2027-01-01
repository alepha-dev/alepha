import { $inject } from "alepha";

import { GitBackend } from "../backends/GitBackend.ts";
import type { CodeRepository } from "../entities/codeRepositories.ts";
import { CodeDependencyReader } from "./CodeDependencyReader.ts";

/**
 * What a repository vendors at a commit (#E277): `.vendor/vendor.json`, which
 * `alepha vendor sync` writes, and the packages beside it. Reads git only.
 *
 * ⚠️ The file is untrusted, and names an address Lore contacts and words git
 * is given: whatever is not plainly one of the forms below is left unread,
 * and nothing of it is kept.
 */
export class VendorLockReader {
  /**
   * The vendor directory `vendor()` uses unless told otherwise. Another one
   * is not looked for.
   */
  public static readonly DIR = ".vendor";
  public static readonly MAX_FILE = 64 * 1024;
  public static readonly MAX_PACKAGES = 200;

  protected static readonly REMOTE =
    /^https:\/\/github\.com\/([a-z0-9][a-z0-9-]{0,38})\/([a-z0-9._-]{1,100}?)(?:\.git)?\/?$/i;
  protected static readonly COMMIT = /^[0-9a-f]{40}$/;
  protected static readonly VERSION =
    /^(?:0|[1-9]\d{0,8})\.(?:0|[1-9]\d{0,8})\.(?:0|[1-9]\d{0,8})$/;
  /**
   * No option and no control character. `git check-ref-format` says the rest
   * (`VendorRemote.branch`).
   */
  protected static readonly BRANCH = /^(?!-)[^\u0000-\u0020\u007f]{1,200}$/;

  protected readonly backend = $inject(GitBackend);

  /**
   * Undefined without the file. `source` is absent when the file is there
   * and cannot be followed.
   */
  public async read(
    repo: CodeRepository,
    commit: string,
  ): Promise<VendorLockReading | undefined> {
    const blob = await this.backend.file(
      repo.backendRef,
      commit,
      `${VendorLockReader.DIR}/vendor.json`,
      { maxBytes: VendorLockReader.MAX_FILE },
    );
    if (blob.kind === "not_found") return undefined;
    return {
      packages: await this.packages(repo, commit),
      source:
        blob.kind === "ok" && !blob.binary
          ? this.parse(new TextDecoder().decode(blob.bytes))
          : undefined,
    };
  }

  protected parse(text: string): VendorLockSource | undefined {
    let json: Record<string, unknown>;
    try {
      const value: unknown = JSON.parse(text);
      if (!value || typeof value !== "object") return undefined;
      json = value as Record<string, unknown>;
    } catch {
      return undefined;
    }
    // A file written before `tag` existed has neither.
    const { remote, commit, tag = "latest", branch = "main" } = json;
    const address =
      typeof remote === "string"
        ? VendorLockReader.REMOTE.exec(remote)
        : undefined;
    const [, owner, name] = address ?? [];
    if (
      !owner ||
      !name ||
      /^\.+$/.test(name) ||
      typeof commit !== "string" ||
      !VendorLockReader.COMMIT.test(commit) ||
      typeof tag !== "string" ||
      !(
        tag === "latest" ||
        tag === "release" ||
        VendorLockReader.VERSION.test(tag)
      ) ||
      typeof branch !== "string" ||
      !VendorLockReader.BRANCH.test(branch)
    ) {
      return undefined;
    }
    return {
      remote: `https://github.com/${owner}/${name}`,
      commit,
      tag,
      branch: branch.toWellFormed(),
    };
  }

  /**
   * The folders `<name>` and `@<scope>/<name>` that hold a `package.json`:
   * the file does not list them.
   */
  protected async packages(
    repo: CodeRepository,
    commit: string,
  ): Promise<string[]> {
    const listed = await this.backend.paths(
      repo.backendRef,
      commit,
      CodeDependencyReader.MAX_PATHS,
    );
    const names: string[] = [];
    for (const path of listed?.paths ?? []) {
      const name = /^\.vendor\/((?:@[^/]+\/)?[^/@][^/]*)\/package\.json$/.exec(
        path,
      )?.[1];
      if (name && CodeDependencyReader.isPackageName(name)) names.push(name);
    }
    return names.sort().slice(0, VendorLockReader.MAX_PACKAGES);
  }

  public static isVersion(text: string): boolean {
    return VendorLockReader.VERSION.test(text);
  }
}

export interface VendorLockReading {
  packages: string[];
  source?: VendorLockSource;
}

/**
 * The file's values, each checked.
 */
export interface VendorLockSource {
  /**
   * `https://github.com/<owner>/<name>`, without `.git`.
   */
  remote: string;
  commit: string;
  tag: string;
  branch: string;
}
