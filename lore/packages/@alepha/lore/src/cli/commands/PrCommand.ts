import type {
  CodeBrowserController,
  CodePullRequestController,
  GitRepositoryController,
} from "@lore/build/api";
import { $inject, AlephaError, z } from "alepha";
import { $command, UsageError } from "alepha/command";
import { $client } from "alepha/server/links";
import { ShellProvider } from "alepha/system";

import { LoreClientService } from "../services/LoreClientService.ts";
import { LoreOutput } from "../services/LoreOutput.ts";
import { LoreProjectResolver } from "../services/LoreProjectResolver.ts";
import {
  type LoreRefusalContext,
  LoreRefusals,
} from "../services/LoreRefusals.ts";

/**
 * Native Lore pull requests from the shell (#Q5444, #E225), 1:1 with the
 * `pr_*` MCP tools: `lore pr create|get|list|update|ready|comment|review|close|merge`.
 */
export class PrCommand {
  protected readonly client = $inject(LoreClientService);
  protected readonly projects = $inject(LoreProjectResolver);
  protected readonly refusals = $inject(LoreRefusals);
  protected readonly render = $inject(LoreOutput);
  protected readonly shell = $inject(ShellProvider);

  protected readonly repos = $client<GitRepositoryController>(
    this.client.scope(),
  );
  protected readonly browser = $client<CodeBrowserController>(
    this.client.scope(),
  );
  protected readonly api = $client<CodePullRequestController>(
    this.client.scope(),
  );

  protected static readonly TARGET_FLAGS = {
    project: z
      .text({
        aliases: ["p"],
        description: "The project, by slug or id. Defaults to LORE_PROJECT.",
      })
      .optional(),
    repo: z
      .text({
        description:
          "The repository. Defaults to this checkout's remote, the one named like the project, or the only one.",
      })
      .optional(),
  };

  protected parseNumber(raw: string): number {
    const number = Number(raw.trim().replace(/^#/, ""));
    if (!Number.isInteger(number) || number < 1) {
      throw new UsageError(`Not a pull request number: ${raw}`);
    }
    return number;
  }

  protected async resolveTarget(
    flags: { project?: string; repo?: string },
    root: string,
    fn: (target: { projectId: number; slug: string }) => Promise<void>,
  ): Promise<void> {
    const context: LoreRefusalContext = {};
    await this.refusals.guard(context, async () => {
      const detected =
        flags.project || flags.repo ? undefined : await this.fromRemote(root);
      const { project, projectId } = detected
        ? {
            project: detected.project,
            projectId: await this.projects.resolve(detected.project),
          }
        : await this.projects.named(flags.project, context);
      context.project = project;
      const { repositories } = await this.repos.listGitRepositories({
        params: { projectId },
        query: {},
      });
      const wanted = flags.repo ?? detected?.repo;
      const found = wanted
        ? repositories.find((it) => it.slug === wanted)
        : (repositories.find((it) => it.slug === project) ??
          (repositories.length === 1 ? repositories[0] : undefined));
      if (!found) {
        throw new AlephaError(
          wanted
            ? `Project ${project} has no repository named ${wanted}.`
            : repositories.length === 0
              ? `Project ${project} has no repository yet.`
              : `Project ${project} has several repositories: pass --repo (${repositories.map((it) => it.slug).join(", ")}).`,
        );
      }
      await fn({ projectId, slug: found.slug });
    });
  }

  protected async fromRemote(
    root: string,
  ): Promise<{ project: string; repo?: string } | undefined> {
    const out = await this.shell
      .run(["git", "remote", "-v"], { root, capture: true })
      .catch(() => "");
    const remotes = String(out)
      .split("\n")
      .map((line) => line.split(/\s+/))
      .filter((parts) => parts[0] && parts[1]);
    let host = "";
    try {
      host = new URL(this.client.hostname()).host;
    } catch {
      host = "";
    }
    const ordered = [
      ...remotes.filter((it) => it[0] === "lore"),
      ...remotes.filter((it) => it[0] === "origin"),
      ...remotes.filter((it) => it[0] !== "lore" && it[0] !== "origin"),
    ];
    for (const [name, url] of ordered) {
      let parsed: URL;
      try {
        parsed = new URL(url!);
      } catch {
        continue;
      }
      if (name !== "lore" && parsed.host !== host) continue;
      const match = /^\/([a-z0-9-]+)(?:\/([a-z0-9-]+))?\.git\/?$/.exec(
        parsed.pathname,
      );
      if (match) return { project: match[1]!, repo: match[2] ?? match[1] };
    }
    return undefined;
  }

  protected async renderDiff(
    target: { projectId: number; slug: string },
    baseRef: string,
    headSha: string,
  ): Promise<string> {
    const compare = await this.browser
      .getCodeCompare({
        params: target,
        query: { base: baseRef, head: headSha },
      })
      .catch(() => undefined);
    const from = compare?.mergeBase ?? baseRef;
    const chunks: string[] = [];
    for (let page = 0; ; page++) {
      const diffPage = await this.browser.getCodeDiff({
        params: target,
        query: { from, to: headSha, page },
      });
      for (const summary of diffPage.files) {
        const file =
          summary.status === "pending" || summary.status === "collapsed"
            ? await this.browser.getCodeDiffFile({
                params: target,
                query: { from, to: headSha, path: summary.path },
              })
            : summary;
        const oldPath = file.oldPath ?? file.path;
        chunks.push(`diff --git a/${oldPath} b/${file.path}`);
        if (file.status === "binary") {
          chunks.push(`Binary files a/${oldPath} and b/${file.path} differ`);
          continue;
        }
        for (const hunk of file.hunks ?? []) {
          chunks.push(
            `@@ -${hunk.oldStart},${hunk.oldLines} +${hunk.newStart},${hunk.newLines} @@`,
          );
          for (const line of hunk.lines) {
            chunks.push(
              `${line.kind === "add" ? "+" : line.kind === "del" ? "-" : " "}${line.text}`,
            );
          }
        }
      }
      if ((diffPage.page + 1) * diffPage.pageSize >= diffPage.total) break;
    }
    return chunks.join("\n");
  }

  public readonly create = $command({
    name: "create",
    description: "Open a pull request in a Lore Git repository",
    flags: z.object({
      ...PrCommand.TARGET_FLAGS,
      title: z.text({ description: "The pull request title." }),
      head: z
        .text({
          description:
            "The head branch. Defaults to the current checked-out git branch.",
        })
        .optional(),
      base: z
        .text({
          description:
            "The base branch. Defaults to the repository default branch.",
        })
        .optional(),
      body: z
        .text({
          size: "rich",
          atFile: true,
          description: "Optional markdown description.",
        })
        .optional(),
      draft: z.boolean().describe("Open as a draft pull request.").optional(),
      ...LoreOutput.FLAGS,
    }),
    handler: async ({ flags, print, root }) => {
      await this.resolveTarget(flags, root, async (target) => {
        const headRef =
          flags.head ??
          (
            await this.shell
              .run(["git", "symbolic-ref", "--short", "HEAD"], {
                root,
                capture: true,
              })
              .catch(() => "")
          ).trim();
        if (!headRef) {
          throw new UsageError(
            "Pass --head <branch> or run from a checked-out git branch.",
          );
        }
        const pr = await this.api.createCodePullRequest({
          params: target,
          body: {
            title: flags.title,
            headRef,
            ...(flags.base !== undefined ? { baseRef: flags.base } : {}),
            ...(flags.body !== undefined ? { body: flags.body } : {}),
            ...(flags.draft !== undefined ? { draft: flags.draft } : {}),
          },
        });
        this.render.written(
          print,
          flags.output,
          pr,
          `Opened #${pr.number} (${pr.state}): ${pr.url}`,
        );
      });
    },
  });

  public readonly get = $command({
    name: "get",
    description:
      "Read a pull request's metadata, reviews, comments, commit statuses, and optionally its diff",
    args: z.text({ title: "number", description: "Pull request number." }),
    flags: z.object({
      ...PrCommand.TARGET_FLAGS,
      diff: z
        .boolean()
        .describe("Include the unified diff against the merge base.")
        .optional(),
      ...LoreOutput.FLAGS,
    }),
    handler: async ({ args, flags, print, root }) => {
      const number = this.parseNumber(args);
      await this.resolveTarget(flags, root, async (target) => {
        const pr = await this.api.getCodePullRequest({
          params: { ...target, number },
        });
        const diff = flags.diff
          ? await this.renderDiff(target, pr.baseRef, pr.headSha)
          : undefined;
        if (flags.output === "json") {
          this.render.json(print, diff !== undefined ? { ...pr, diff } : pr);
          return;
        }
        print(
          `#${pr.number} [${pr.state}] ${pr.title}\n${pr.headRef} -> ${pr.baseRef} (${pr.headSha.slice(0, 7)})  checks:${pr.checks}  review:${pr.review}\n${pr.url}`,
        );
        if (pr.body) print(`\n${pr.body}`);
        if (diff !== undefined) print(`\n${diff}`);
      });
    },
  });

  public readonly list = $command({
    name: "list",
    description: "List pull requests in a Lore Git repository",
    flags: z.object({
      ...PrCommand.TARGET_FLAGS,
      state: z
        .enum(["open", "draft", "merged", "closed", "all"])
        .describe("Filter by state: open, draft, merged, closed, or all.")
        .optional(),
      head: z.text({ description: "Filter by head branch." }).optional(),
      base: z.text({ description: "Filter by base branch." }).optional(),
      author: z.text({ description: "Filter by author user id." }).optional(),
      limit: z.integer().describe("Maximum results (1-200).").optional(),
      offset: z.integer().describe("Pagination offset.").optional(),
      ...LoreOutput.FLAGS,
    }),
    handler: async ({ flags, print, root }) => {
      await this.resolveTarget(flags, root, async (target) => {
        const res = await this.api.listCodePullRequests({
          params: target,
          query: {
            ...(flags.state ? { state: flags.state } : {}),
            ...(flags.head ? { headRef: flags.head } : {}),
            ...(flags.base ? { baseRef: flags.base } : {}),
            ...(flags.author ? { authorId: flags.author } : {}),
            ...(flags.limit !== undefined ? { limit: flags.limit } : {}),
            ...(flags.offset !== undefined ? { offset: flags.offset } : {}),
          },
        });
        if (flags.output === "json") {
          this.render.json(print, res);
          return;
        }
        if (res.pullRequests.length === 0) {
          print("No pull requests.");
          return;
        }
        for (const pr of res.pullRequests) {
          print(
            `#${pr.number}  ${pr.state.padEnd(6)}  ${pr.headRef} -> ${pr.baseRef}  ${pr.title}`,
          );
        }
      });
    },
  });

  public readonly update = $command({
    name: "update",
    description: "Update a pull request's title, body, or base branch",
    args: z.text({ title: "number", description: "Pull request number." }),
    flags: z.object({
      ...PrCommand.TARGET_FLAGS,
      title: z.text({ description: "New title." }).optional(),
      body: z
        .text({ size: "rich", atFile: true, description: "New body." })
        .optional(),
      base: z.text({ description: "New base branch." }).optional(),
      ...LoreOutput.FLAGS,
    }),
    handler: async ({ args, flags, print, root }) => {
      const number = this.parseNumber(args);
      await this.resolveTarget(flags, root, async (target) => {
        const pr = await this.api.updateCodePullRequest({
          params: { ...target, number },
          body: {
            ...(flags.title !== undefined ? { title: flags.title } : {}),
            ...(flags.body !== undefined ? { body: flags.body } : {}),
            ...(flags.base !== undefined ? { baseRef: flags.base } : {}),
          },
        });
        this.render.written(
          print,
          flags.output,
          pr,
          `Updated #${pr.number}: ${pr.title}`,
        );
      });
    },
  });

  public readonly ready = $command({
    name: "ready",
    description:
      "Mark a pull request ready for review, or convert it back to draft with --draft",
    args: z.text({ title: "number", description: "Pull request number." }),
    flags: z.object({
      ...PrCommand.TARGET_FLAGS,
      draft: z
        .boolean()
        .describe("Convert back to draft instead of marking ready.")
        .optional(),
      ...LoreOutput.FLAGS,
    }),
    handler: async ({ args, flags, print, root }) => {
      const number = this.parseNumber(args);
      await this.resolveTarget(flags, root, async (target) => {
        const pr = await this.api.setCodePullRequestReady({
          params: { ...target, number },
          body: flags.draft !== undefined ? { draft: flags.draft } : {},
        });
        this.render.written(
          print,
          flags.output,
          pr,
          `Pull request #${pr.number} is now ${pr.state}`,
        );
      });
    },
  });

  public readonly comment = $command({
    name: "comment",
    description:
      "Comment on a pull request (general, inline diff, reply, or resolve/unresolve)",
    args: z.text({ title: "number", description: "Pull request number." }),
    flags: z.object({
      ...PrCommand.TARGET_FLAGS,
      body: z
        .text({
          size: "rich",
          atFile: true,
          description: "Comment markdown body.",
        })
        .optional(),
      path: z
        .text({ description: "File path for an inline diff comment." })
        .optional(),
      side: z
        .enum(["old", "new"])
        .describe("Diff side for an inline comment: old or new.")
        .optional(),
      line: z
        .integer()
        .describe("1-based line number for an inline comment.")
        .optional(),
      "parent-id": z
        .text({ description: "Root comment UUID to reply to." })
        .optional(),
      "comment-id": z
        .text({ description: "Root comment UUID to resolve or unresolve." })
        .optional(),
      resolved: z
        .boolean()
        .describe("Set true to resolve or false to unresolve --comment-id.")
        .optional(),
      ...LoreOutput.FLAGS,
    }),
    handler: async ({ args, flags, print, root }) => {
      const number = this.parseNumber(args);
      await this.resolveTarget(flags, root, async (target) => {
        if (flags["comment-id"]) {
          if (flags.resolved === undefined) {
            throw new UsageError(
              "Pass --resolved true or --resolved false with --comment-id.",
            );
          }
          const comment = await this.api.resolveCodePullRequestComment({
            params: { ...target, number, commentId: flags["comment-id"] },
            body: { resolved: flags.resolved },
          });
          this.render.written(
            print,
            flags.output,
            comment,
            `${flags.resolved ? "Resolved" : "Unresolved"} comment ${comment.id}`,
          );
          return;
        }
        if (!flags.body) {
          throw new UsageError(
            "Pass --body <text> to comment, or --comment-id <id> --resolved <bool>.",
          );
        }
        const comment = await this.api.createCodePullRequestComment({
          params: { ...target, number },
          body: {
            body: flags.body,
            ...(flags.path !== undefined ? { path: flags.path } : {}),
            ...(flags.side !== undefined ? { side: flags.side } : {}),
            ...(flags.line !== undefined ? { line: flags.line } : {}),
            ...(flags["parent-id"] !== undefined
              ? { parentId: flags["parent-id"] }
              : {}),
          },
        });
        this.render.written(
          print,
          flags.output,
          comment,
          `Commented on #${number} (${comment.id})`,
        );
      });
    },
  });

  public readonly review = $command({
    name: "review",
    description: "Submit a review on a pull request",
    args: z.text({ title: "number", description: "Pull request number." }),
    flags: z.object({
      ...PrCommand.TARGET_FLAGS,
      state: z
        .enum(["approved", "changes_requested", "commented"])
        .describe("Review verdict: approved, changes_requested, or commented."),
      body: z
        .text({
          size: "rich",
          atFile: true,
          description: "Optional review body.",
        })
        .optional(),
      ...LoreOutput.FLAGS,
    }),
    handler: async ({ args, flags, print, root }) => {
      const number = this.parseNumber(args);
      await this.resolveTarget(flags, root, async (target) => {
        const review = await this.api.createCodePullRequestReview({
          params: { ...target, number },
          body: {
            state: flags.state,
            ...(flags.body !== undefined ? { body: flags.body } : {}),
          },
        });
        this.render.written(
          print,
          flags.output,
          review,
          `Submitted ${review.state} review on #${number}`,
        );
      });
    },
  });

  public readonly close = $command({
    name: "close",
    description:
      "Close an open pull request, or reopen a closed one with --reopen",
    args: z.text({ title: "number", description: "Pull request number." }),
    flags: z.object({
      ...PrCommand.TARGET_FLAGS,
      reopen: z
        .boolean()
        .describe("Reopen a closed pull request instead of closing.")
        .optional(),
      ...LoreOutput.FLAGS,
    }),
    handler: async ({ args, flags, print, root }) => {
      const number = this.parseNumber(args);
      await this.resolveTarget(flags, root, async (target) => {
        const pr = await this.api.closeCodePullRequest({
          params: { ...target, number },
          body: flags.reopen !== undefined ? { reopen: flags.reopen } : {},
        });
        this.render.written(
          print,
          flags.output,
          pr,
          `Pull request #${pr.number} is now ${pr.state}`,
        );
      });
    },
  });

  public readonly merge = $command({
    name: "merge",
    description: "Merge an open pull request via fast-forward or squash",
    args: z.text({ title: "number", description: "Pull request number." }),
    flags: z.object({
      ...PrCommand.TARGET_FLAGS,
      strategy: z
        .enum(["ff", "squash"])
        .describe("Merge strategy: ff (default) or squash.")
        .optional(),
      "expected-head-sha": z
        .text({ description: "Expected 40-char head commit sha." })
        .optional(),
      "delete-branch": z
        .boolean()
        .describe("Delete the head branch after merging.")
        .optional(),
      "commit-message": z
        .text({ size: "rich", description: "Optional squash commit message." })
        .optional(),
      ...LoreOutput.FLAGS,
    }),
    handler: async ({ args, flags, print, root }) => {
      const number = this.parseNumber(args);
      await this.resolveTarget(flags, root, async (target) => {
        const merged = await this.api.mergeCodePullRequest({
          params: { ...target, number },
          body: {
            ...(flags.strategy !== undefined
              ? { strategy: flags.strategy }
              : {}),
            ...(flags["expected-head-sha"] !== undefined
              ? { expectedHeadSha: flags["expected-head-sha"] }
              : {}),
            ...(flags["delete-branch"] !== undefined
              ? { deleteBranch: flags["delete-branch"] }
              : {}),
            ...(flags["commit-message"] !== undefined
              ? { commitMessage: flags["commit-message"] }
              : {}),
          },
        });
        this.render.written(
          print,
          flags.output,
          merged,
          `Merged #${number} (${merged.strategy}) at ${merged.mergeCommitSha.slice(0, 7)}`,
        );
      });
    },
  });

  public readonly pr = $command({
    name: "pr",
    description: "Pull requests on Lore Git repositories",
    children: [
      this.create,
      this.get,
      this.list,
      this.update,
      this.ready,
      this.comment,
      this.review,
      this.close,
      this.merge,
    ],
    handler: async ({ help }) => {
      help();
    },
  });
}
