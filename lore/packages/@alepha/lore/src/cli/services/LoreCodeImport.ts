import { $inject, AlephaError } from "alepha";
import { ShellProvider } from "alepha/system";

/**
 * `lore code import`: pushes an existing local repository into a Lore git
 * repository, slicing pushes by packed byte budget so large histories stay
 * under reverse-proxy / tunnel request body caps (such as Cloudflare's 100 MB
 * limit) (#Q3935, #Q5377).
 *
 * - Always slices remote HTTP(S) imports with a 60 MiB byte budget by default
 *   (`MAX_BYTES`), halving the budget on HTTP 413 / Payload Too Large.
 * - Splits oversized merges by pushing the second parent's history first to a
 *   temporary ref (`refs/lore-import/<n>`), cleaning temporary refs at the end.
 * - Resumable: inspects remote refs first and skips commits already present.
 * - Marks every push with `--push-option=lore-import` so historical commits
 *   are not linked to quests.
 */
export class LoreCodeImport {
  protected readonly shell = $inject(ShellProvider);

  /**
   * Default packed byte budget per push (60 MiB), leaving headroom under
   * 100 MB HTTP proxy/tunnel body caps.
   */
  public static readonly MAX_BYTES = 60 * 1024 * 1024;

  protected static readonly MIN_BYTES = 1024;
  protected static readonly REFINEMENTS = 6;
  protected static readonly TOO_BIG =
    /HTTP 413|Payload Too Large|Request Entity Too Large/i;

  public async run(
    options: LoreCodeImportOptions,
  ): Promise<LoreCodeImportResult> {
    const sliced = options.sliced ?? /^https?:\/\//i.test(options.url);
    const state: ImportState = {
      options,
      sliced,
      maxBytes: options.maxBytes ?? LoreCodeImport.MAX_BYTES,
      pushes: 0,
      tempRefs: [],
      negatives: new Set(),
    };
    const head = await this.revParse(options.root, options.source);
    const remote = await this.remoteRefs(options);
    for (const sha of remote.values()) {
      if (await this.hasCommit(options.root, sha)) state.negatives.add(sha);
    }
    const target = `refs/heads/${options.branch}`;
    const current = remote.get(target);
    if (current && current !== head) {
      if (!(await this.isAncestor(options.root, current, head))) {
        throw new AlephaError(
          `The Lore repository's ${options.branch} (${current.slice(0, 9)}) is not an ancestor of ${options.source} (${head.slice(0, 9)}): it holds other history, and an import only moves a branch forward.`,
        );
      }
    }
    const branches = await this.localBranches(options.root);
    const tags = (await this.localTags(options.root)).filter(
      (tag) => remote.get(tag.ref) !== tag.sha,
    );

    if (current !== head) {
      if (state.sliced) await this.pushChain(state, target, head);
      else await this.push(state, [`${head}:${target}`]);
    }
    state.negatives.add(head);

    for (const branch of branches) {
      const ref = branch.ref;
      if (ref === target || ref === `refs/heads/${options.source}`) continue;
      const there = remote.get(ref);
      if (there === branch.sha) continue;
      if (there && !(await this.isAncestor(options.root, there, branch.sha))) {
        options.log?.(
          `Skipped ${branch.name}: the Lore repository's copy has diverged.`,
        );
        continue;
      }
      if (state.sliced) await this.pushChain(state, ref, branch.sha);
      else await this.push(state, [`${branch.sha}:${ref}`]);
      state.negatives.add(branch.sha);
    }

    for (let i = 0; i < tags.length; i += 100) {
      const batch = tags.slice(i, i + 100);
      await this.push(
        state,
        batch.map((tag) => `${tag.ref}:${tag.ref}`),
      );
    }

    const leftovers = [
      ...state.tempRefs,
      ...[...remote.keys()].filter((ref) =>
        ref.startsWith("refs/lore-import/"),
      ),
    ];
    if (leftovers.length > 0) {
      await this.push(
        state,
        [...new Set(leftovers)].map((ref) => `:${ref}`),
        { mark: false },
      );
    }
    return { head, pushes: state.pushes, tags: tags.length };
  }

  /**
   * Advance `ref` to `tip` along its first-parent history, keeping each push
   * within `state.maxBytes` and halving the budget on HTTP 413.
   */
  protected async pushChain(state: ImportState, ref: string, tip: string) {
    const { root } = state.options;
    const chain = await this.firstParents(root, tip, state.negatives);
    if (chain.length === 0) {
      // Every commit reachable from `tip` is already on the remote (e.g. a
      // branch pointing at an ancestor of the default branch): push the ref
      // update directly.
      await this.push(state, [`${tip}:${ref}`]);
      return;
    }
    const last = chain.length - 1;
    let done = -1;
    let step = await this.firstStep(state, chain);
    while (done < last) {
      const pick = await this.pick(state, chain, done, step);
      if (pick === undefined) continue;
      const { index, bytes } = pick;
      const sha = chain[index]!;
      const refused = await this.push(state, [`${sha}:${ref}`], {
        tolerateTooBig: true,
      });
      if (refused) {
        if (index === done + 1 && state.maxBytes <= LoreCodeImport.MIN_BYTES) {
          throw new AlephaError(
            `Commit ${sha.slice(0, 9)} was refused as HTTP 413 even at the minimum slice budget.`,
          );
        }
        state.maxBytes = Math.max(
          LoreCodeImport.MIN_BYTES,
          Math.floor(state.maxBytes / 2),
        );
        state.options.log?.(
          `Refused with HTTP 413: retrying at ${(state.maxBytes / 1024 / 1024).toFixed(1)} MiB per push.`,
        );
        step = Math.max(1, Math.floor((index - done) / 2));
        continue;
      }
      state.options.log?.(
        `Pushed ${ref} to ${sha.slice(0, 9)}: ${(bytes / 1024 / 1024).toFixed(1)} MiB (${index + 1}/${chain.length})`,
      );
      state.negatives.add(sha);
      const perCommit = bytes / Math.max(1, index - done);
      step = Math.max(
        1,
        Math.floor((state.maxBytes * 0.9) / Math.max(1, perCommit)),
      );
      done = index;
    }
  }

  /**
   * Find the furthest first-parent commit after `done` whose packed disk usage
   * fits `state.maxBytes`. Returns undefined when a single merge commit was
   * split via `descend`.
   */
  protected async pick(
    state: ImportState,
    chain: string[],
    done: number,
    step: number,
  ): Promise<{ index: number; bytes: number } | undefined> {
    const { root } = state.options;
    const last = chain.length - 1;
    let fit: { index: number; bytes: number } | undefined;
    let over: number | undefined;
    let candidate = Math.min(last, done + Math.max(1, step));
    let tries = 0;
    for (;;) {
      if (fit) tries++;
      const bytes = await this.bytesOf(
        root,
        chain[candidate]!,
        state.negatives,
      );
      const fill = bytes / state.maxBytes;
      if (fill <= 1) {
        fit = { index: candidate, bytes };
        if (
          candidate === last ||
          fill >= 0.9 ||
          tries >= LoreCodeImport.REFINEMENTS ||
          (over !== undefined && over - candidate <= 1)
        ) {
          return fit;
        }
        candidate =
          over === undefined
            ? Math.min(last, candidate + (candidate - done))
            : Math.floor((candidate + over) / 2);
        continue;
      }
      over = candidate;
      if (!fit) {
        if (candidate === done + 1) {
          await this.descend(state, chain[candidate]!, bytes);
          return undefined;
        }
        candidate =
          done + Math.max(1, Math.floor(((candidate - done) * 0.9) / fill));
        continue;
      }
      if (over - fit.index <= 1 || tries >= LoreCodeImport.REFINEMENTS) {
        return fit;
      }
      candidate = Math.floor((fit.index + over) / 2);
    }
  }

  /**
   * When a single commit exceeds the byte budget, split it if it is a merge
   * by pushing its second parent first to a temporary ref.
   */
  protected async descend(state: ImportState, sha: string, bytes: number) {
    const { root } = state.options;
    const parents = (
      await this.git(root, ["rev-list", "--parents", "-n", "1", sha])
    ).split(" ");
    const second = parents[2];
    if (!second || state.negatives.has(second)) {
      throw new AlephaError(
        `Commit ${sha.slice(0, 9)} alone carries ${(bytes / 1024 / 1024).toFixed(1)} MiB, over the ${(state.maxBytes / 1024 / 1024).toFixed(1)} MiB push budget, and is not a merge that can be split.`,
      );
    }
    const temp = `refs/lore-import/${state.tempRefs.length + 1}`;
    state.tempRefs.push(temp);
    state.options.log?.(
      `Merge ${sha.slice(0, 9)} exceeds the push budget alone: pushing its second parent first via ${temp}.`,
    );
    await this.pushChain(state, temp, second);
    state.negatives.add(second);
  }

  protected async firstStep(state: ImportState, chain: string[]) {
    const total = await this.bytesOf(
      state.options.root,
      chain[chain.length - 1]!,
      state.negatives,
    );
    const ratio = state.maxBytes / Math.max(1, total);
    return Math.max(1, Math.floor(chain.length * Math.min(1, ratio * 0.9)));
  }

  protected async bytesOf(
    root: string,
    sha: string,
    negatives: Set<string>,
  ): Promise<number> {
    const range = [sha, ...[...negatives].map((it) => `^${it}`)];
    return Number(
      await this.git(root, ["rev-list", "--disk-usage", "--objects", ...range]),
    );
  }

  protected async push(
    state: ImportState,
    refspecs: string[],
    options: { tolerateTooBig?: boolean; mark?: boolean } = {},
  ): Promise<boolean> {
    const args = [
      "push",
      "--porcelain",
      ...(options.mark === false ? [] : ["--push-option=lore-import"]),
      state.options.url,
      ...refspecs,
    ];
    const result = await this.shell.capture(["git", ...args], {
      root: state.options.root,
    });
    state.pushes += 1;
    if (result.exitCode === 0) return false;
    const output = `${result.stderr}\n${result.stdout}`;
    if (options.tolerateTooBig && LoreCodeImport.TOO_BIG.test(output)) {
      return true;
    }
    throw new AlephaError(`git push failed: ${output.trim().slice(-2000)}`);
  }

  protected async remoteRefs(options: LoreCodeImportOptions) {
    const listed = await this.git(options.root, ["ls-remote", options.url]);
    const refs = new Map<string, string>();
    for (const line of listed.split("\n")) {
      const [sha, ref] = line.split("\t");
      if (sha && ref && !ref.endsWith("^{}")) refs.set(ref, sha);
    }
    return refs;
  }

  protected async firstParents(
    root: string,
    tip: string,
    negatives: Set<string>,
  ) {
    const listed = await this.git(root, [
      "rev-list",
      "--first-parent",
      "--reverse",
      tip,
      ...[...negatives].map((it) => `^${it}`),
    ]);
    return listed ? listed.split("\n") : [];
  }

  protected async localBranches(root: string) {
    const listed = await this.git(root, [
      "for-each-ref",
      "--format=%(refname:short) %(objectname) %(refname)",
      "refs/heads",
    ]);
    return listed
      ? listed.split("\n").map((line) => {
          const [name, sha, ref] = line.split(" ");
          return { name: name!, sha: sha!, ref: ref! };
        })
      : [];
  }

  protected async localTags(root: string) {
    const listed = await this.git(root, [
      "for-each-ref",
      "--format=%(refname) %(objectname)",
      "refs/tags",
    ]);
    return listed
      ? listed.split("\n").map((line) => {
          const [ref, sha] = line.split(" ");
          return { ref: ref!, sha: sha! };
        })
      : [];
  }

  protected async revParse(root: string, rev: string) {
    return this.git(root, ["rev-parse", "--verify", `${rev}^{commit}`]);
  }

  protected async hasCommit(root: string, sha: string) {
    const result = await this.shell.capture(
      ["git", "cat-file", "-e", `${sha}^{commit}`],
      { root },
    );
    return result.exitCode === 0;
  }

  protected async isAncestor(root: string, ancestor: string, of: string) {
    const result = await this.shell.capture(
      ["git", "merge-base", "--is-ancestor", ancestor, of],
      { root },
    );
    return result.exitCode === 0;
  }

  protected async git(root: string, args: string[]): Promise<string> {
    const result = await this.shell.capture(["git", ...args], { root });
    if (result.exitCode !== 0) {
      throw new AlephaError(
        `git ${args[0]} failed: ${result.stderr.trim().slice(-1000)}`,
      );
    }
    return result.stdout.trim();
  }
}

export interface LoreCodeImportOptions {
  root: string;
  url: string;
  source: string;
  branch: string;
  /**
   * Slice pushes by packed byte budget. Defaults to `true` for HTTP(S) URLs.
   */
  sliced?: boolean;
  maxBytes?: number;
  log?: (line: string) => void;
}

export interface LoreCodeImportResult {
  head: string;
  pushes: number;
  tags: number;
}

interface ImportState {
  options: LoreCodeImportOptions;
  sliced: boolean;
  maxBytes: number;
  pushes: number;
  tempRefs: string[];
  negatives: Set<string>;
}
