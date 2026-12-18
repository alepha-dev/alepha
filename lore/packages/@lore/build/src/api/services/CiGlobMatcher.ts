import { $inject } from "alepha";

import { GitBackend } from "../backends/GitBackend.ts";
import type { CiPipelineTriggers } from "../schemas/ciPipelineTriggersSchema.ts";
import { GitTreeDiff } from "./GitTreeDiff.ts";

/**
 * Deterministic `branches`, `tags`, and `paths` glob matching for Lore CI
 * triggers (#E231, #Q5506).
 *
 * Supports `*` (single segment), `**` (zero or more segments), `?` (single
 * non-slash char), and leading `!` negation patterns evaluated in order.
 */
export class CiGlobMatcher {
  public static readonly ZERO_SHA = "0".repeat(40);

  protected readonly git = $inject(GitBackend);
  protected readonly treeDiff = $inject(GitTreeDiff);

  /**
   * Matches `value` against a single glob pattern (without negation prefix).
   */
  public static matchGlob(pattern: string, value: string): boolean {
    const regex = CiGlobMatcher.globToRegExp(pattern);
    return regex.test(value);
  }

  /**
   * Evaluates a list of glob patterns (supporting `!` negations). An empty or
   * omitted list matches everything.
   */
  public static matchesList(
    patterns: string[] | undefined,
    value: string,
  ): boolean {
    if (!patterns || patterns.length === 0) return true;
    const hasPositive = patterns.some((p) => !p.startsWith("!"));
    let matched = !hasPositive;
    for (const raw of patterns) {
      if (raw.startsWith("!")) {
        if (CiGlobMatcher.matchGlob(raw.slice(1), value)) {
          matched = false;
        }
      } else if (CiGlobMatcher.matchGlob(raw, value)) {
        matched = true;
      }
    }
    return matched;
  }

  /**
   * Matches changed file paths against `patterns`. Returns `true` if `patterns`
   * is empty/omitted, or if at least one changed path matches.
   */
  public static matchesPaths(
    patterns: string[] | undefined,
    changedPaths: string[] | undefined,
  ): boolean {
    if (!patterns || patterns.length === 0) return true;
    if (!changedPaths) return true;
    if (changedPaths.length === 0) return false;
    return changedPaths.some((p) => CiGlobMatcher.matchesList(patterns, p));
  }

  /**
   * Checks whether a pipeline's `push` trigger matches a branch push.
   * When `changedPaths` is omitted (e.g. initial branch push with zero oldSha),
   * `paths` filters match all pushes.
   */
  public matchesPush(
    triggers: CiPipelineTriggers,
    branch: string,
    changedPaths?: string[],
  ): boolean {
    const push = triggers.push;
    if (!push) return false;
    if (!CiGlobMatcher.matchesList(push.branches, branch)) return false;
    return CiGlobMatcher.matchesPaths(push.paths, changedPaths);
  }

  /**
   * Checks whether a pipeline's `pull_request` trigger matches a PR against
   * `baseRef` with the given changed paths.
   */
  public matchesPullRequest(
    triggers: CiPipelineTriggers,
    baseRef: string,
    changedPaths?: string[],
  ): boolean {
    const pr = triggers.pull_request;
    if (!pr) return false;
    if (!CiGlobMatcher.matchesList(pr.branches, baseRef)) return false;
    return CiGlobMatcher.matchesPaths(pr.paths, changedPaths);
  }

  /**
   * Checks whether a pipeline's `tag` trigger matches `tagName` (ignores paths).
   */
  public matchesTag(triggers: CiPipelineTriggers, tagName: string): boolean {
    const tag = triggers.tag;
    if (!tag) return false;
    return CiGlobMatcher.matchesList(tag.tags, tagName);
  }

  /**
   * Computes the list of changed file paths for a `push` event (`oldSha..newSha`).
   * Returns `undefined` for an initial branch push (all-zero `oldSha`), which
   * matches all `paths` filters.
   */
  public async changedPathsForPush(
    backendRef: string,
    oldSha: string | undefined,
    newSha: string,
  ): Promise<string[] | undefined> {
    if (!oldSha || oldSha === CiGlobMatcher.ZERO_SHA) {
      return undefined;
    }
    const [fromCommit, toCommit] = await Promise.all([
      this.git.commit(backendRef, oldSha),
      this.git.commit(backendRef, newSha),
    ]);
    const diff = await this.treeDiff.diff(
      backendRef,
      fromCommit?.treeSha,
      toCommit?.treeSha,
    );
    return diff.changes.flatMap((c) =>
      c.oldPath ? [c.path, c.oldPath] : [c.path],
    );
  }

  /**
   * Computes the list of changed file paths for a `pull_request` event
   * (`merge-base(baseSha, headSha)..headSha`).
   */
  public async changedPathsForPullRequest(
    backendRef: string,
    baseSha: string,
    headSha: string,
  ): Promise<string[]> {
    const mergeBaseResult = await this.git
      .mergeBase(backendRef, baseSha, headSha)
      .catch(() => undefined);
    const mergeBase =
      mergeBaseResult?.kind === "ok" && mergeBaseResult.sha
        ? mergeBaseResult.sha
        : baseSha;
    const [fromCommit, toCommit] = await Promise.all([
      this.git.commit(backendRef, mergeBase),
      this.git.commit(backendRef, headSha),
    ]);
    const diff = await this.treeDiff.diff(
      backendRef,
      fromCommit?.treeSha,
      toCommit?.treeSha,
    );
    return diff.changes.flatMap((c) =>
      c.oldPath ? [c.path, c.oldPath] : [c.path],
    );
  }

  protected static globToRegExp(pattern: string): RegExp {
    let re = "^";
    let i = 0;
    while (i < pattern.length) {
      const ch = pattern[i]!;
      if (ch === "*") {
        if (pattern[i + 1] === "*") {
          if (pattern[i + 2] === "/") {
            re += "(?:.*/)?";
            i += 3;
          } else {
            re += ".*";
            i += 2;
          }
        } else {
          re += "[^/]*";
          i += 1;
        }
      } else if (ch === "?") {
        re += "[^/]";
        i += 1;
      } else if (/[.+^${}()|[\]\\]/.test(ch)) {
        re += `\\${ch}`;
        i += 1;
      } else {
        re += ch;
        i += 1;
      }
    }
    re += "$";
    return new RegExp(re);
  }
}
