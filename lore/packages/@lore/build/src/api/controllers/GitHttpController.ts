import { GitPushGuardRegistry, ProjectLimits } from "@lore/core/api";
import { $inject, Alepha, type StreamLike, z } from "alepha";
import { withAuthorizedContext } from "alepha/security";
import {
  $route,
  ServiceUnavailableError,
  type ServerRequest,
} from "alepha/server";

import { GitBackend, type GitService } from "../backends/GitBackend.ts";
import { CodePushRecorder } from "../services/CodePushRecorder.ts";
import { DefaultBranchVerifyGuard } from "../services/DefaultBranchVerifyGuard.ts";
import { GitAccessService } from "../services/GitAccessService.ts";
import { GitReceivePack } from "../services/GitReceivePack.ts";

/**
 * Git smart HTTP on `.git` URLs (#Q3932, #Q5377):
 * `git clone https://lore.alepha.app/<project>/<repo>.git` and
 * `/<project>.git` for a repository named like its project.
 *
 * Six routes with static tails (`info/refs`, `git-upload-pack`,
 * `git-receive-pack`) under one param (`/:repo/...`) and two
 * (`/:project/:repo/...`), each answering 404 unless the repository segment
 * ends in `.git`.
 */
export class GitHttpController {
  protected readonly alepha = $inject(Alepha);
  protected readonly access = $inject(GitAccessService);
  protected readonly backend = $inject(GitBackend);
  protected readonly receivePack = $inject(GitReceivePack);
  protected readonly limits = $inject(ProjectLimits);
  protected readonly pushGuards = $inject(GitPushGuardRegistry);
  protected readonly pushes = $inject(CodePushRecorder);
  protected readonly verifyGuard = $inject(DefaultBranchVerifyGuard);

  protected static readonly GIT_PROTOCOL = /^[A-Za-z0-9=:.,_-]{1,128}$/;

  /**
   * The null object id, SHA-1 or SHA-256.
   */
  protected static readonly NULL_ID = /^0+$/;

  protected static readonly SERVICES: ReadonlySet<string> = new Set([
    "git-upload-pack",
    "git-receive-pack",
  ]);

  protected readonly schema = {
    one: z.object({ repo: z.string().max(200) }),
    two: z.object({ project: z.string().max(200), repo: z.string().max(200) }),
    service: z.object({ service: z.string().max(40).optional() }),
  };

  gitInfoRefs = $route({
    method: "GET",
    path: "/:repo/info/refs",
    schema: { params: this.schema.one, query: this.schema.service },
    handler: (request) =>
      this.handle(request, this.short(request.params.repo), {
        service: request.query.service,
        advertise: true,
      }),
  });

  gitUploadPack = $route({
    method: "POST",
    path: "/:repo/git-upload-pack",
    schema: { params: this.schema.one },
    // A pack weighs what the client clones or fetches (#Q5968).
    rules: {
      "response.too-large": {
        enabled: false,
        reason: "a git pack is as large as what the client clones or fetches",
      },
    },
    handler: (request) =>
      this.handle(request, this.short(request.params.repo), {
        service: "git-upload-pack",
        advertise: false,
      }),
  });

  gitReceivePack = $route({
    method: "POST",
    path: "/:repo/git-receive-pack",
    schema: { params: this.schema.one },
    handler: (request) =>
      this.handle(request, this.short(request.params.repo), {
        service: "git-receive-pack",
        advertise: false,
      }),
  });

  gitProjectInfoRefs = $route({
    method: "GET",
    path: "/:project/:repo/info/refs",
    schema: { params: this.schema.two, query: this.schema.service },
    handler: (request) =>
      this.handle(
        request,
        this.long(request.params.project, request.params.repo),
        { service: request.query.service, advertise: true },
      ),
  });

  gitProjectUploadPack = $route({
    method: "POST",
    path: "/:project/:repo/git-upload-pack",
    schema: { params: this.schema.two },
    rules: {
      "response.too-large": {
        enabled: false,
        reason: "a git pack is as large as what the client clones or fetches",
      },
    },
    handler: (request) =>
      this.handle(
        request,
        this.long(request.params.project, request.params.repo),
        { service: "git-upload-pack", advertise: false },
      ),
  });

  gitProjectReceivePack = $route({
    method: "POST",
    path: "/:project/:repo/git-receive-pack",
    schema: { params: this.schema.two },
    handler: (request) =>
      this.handle(
        request,
        this.long(request.params.project, request.params.repo),
        { service: "git-receive-pack", advertise: false },
      ),
  });

  protected short(segment: string) {
    const slug = this.stripGit(segment);
    return slug ? { projectSlug: slug } : undefined;
  }

  protected long(project: string, segment: string) {
    const slug = this.stripGit(segment);
    return slug ? { projectSlug: project, legacyRepoSlug: slug } : undefined;
  }

  protected stripGit(segment: string): string | undefined {
    return segment.endsWith(".git") && segment.length > 4
      ? segment.slice(0, -4)
      : undefined;
  }

  protected async handle(
    request: ServerRequest<any>,
    target: { projectSlug: string; legacyRepoSlug?: string } | undefined,
    call: { service?: string; advertise: boolean },
  ): Promise<string | StreamLike> {
    const { reply } = request;
    const headers = request.headers as Record<string, string | undefined>;
    if (
      !target ||
      !call.service ||
      !GitHttpController.SERVICES.has(call.service)
    ) {
      return this.text(reply, 404, "Not found");
    }

    const service = call.service as GitService;
    const decision = await this.access.authorize({
      authorization: headers.authorization,
      url: request.url,
      projectSlug: target.projectSlug,
      ...(target.legacyRepoSlug
        ? { legacyRepoSlug: target.legacyRepoSlug }
        : {}),
      service,
    });
    if (!decision.allowed) {
      if (decision.status === 401) {
        reply.setHeader(
          "www-authenticate",
          'Basic realm="Lore", charset="UTF-8"',
        );
      }
      return this.text(reply, decision.status, decision.message);
    }

    return withAuthorizedContext(this.alepha, async () => {
      const repository = decision.repository;
      const protocol = String(headers["git-protocol"] ?? "");
      let body = call.advertise ? undefined : this.bodyOf(request);
      let push: Parameters<CodePushRecorder["watch"]>[1] | undefined;

      if (service === "git-receive-pack" && body) {
        const inspected = await this.receivePack.inspect(body);
        body = inspected.body;
        push = {
          repository,
          repoPath: target.projectSlug,
          user: decision.user,
          ...(decision.jobId ? { jobId: decision.jobId } : {}),
          commands: inspected.commands,
          capabilities: inspected.capabilities,
          pushOptions: inspected.pushOptions,
        };
        const tagRefusal = decision.tagsOnly
          ? this.tagsOnlyRefusal(inspected.commands)
          : undefined;
        if (tagRefusal) {
          return this.refusePush(reply, body, inspected, tagRefusal);
        }
        const refusal = await this.refusalOf(
          repository.projectId,
          String(repository.id),
          repository.backendRef,
          repository.defaultBranch,
          inspected.commands,
          decision.user?.id,
        );
        const verifyRefusal =
          refusal ??
          (await this.verifyGuard.refusal({
            repository,
            commands: inspected.commands,
            pushOptions: inspected.pushOptions,
            user: decision.user,
            viaJobToken: decision.viaJobToken,
          }));
        if (verifyRefusal) {
          const refusal = verifyRefusal;
          await this.drain(body);
          const report = this.receivePack.refusal(
            inspected.commands,
            inspected.capabilities,
            refusal,
          );
          reply.setHeader("cache-control", "no-cache");
          if (!report) return this.text(reply, 403, refusal);
          reply.setStatus(200);
          reply.setHeader(
            "content-type",
            "application/x-git-receive-pack-result",
          );
          return new Response(report as BodyInit).body as StreamLike;
        }
      }

      let response;
      try {
        response = await this.backend.serve(repository.backendRef, {
          service,
          advertise: call.advertise,
          body,
          gitProtocol: GitHttpController.GIT_PROTOCOL.test(protocol)
            ? protocol
            : undefined,
          userAgent: headers["user-agent"] || undefined,
          defaultBranch: repository.defaultBranch,
          signal: request.signal,
        });
      } catch (error) {
        if (error instanceof ServiceUnavailableError) {
          if (body) await this.drain(body).catch(() => {});
          reply.setHeader("retry-after", "5");
          return this.text(reply, 503, error.message);
        }
        throw error;
      }

      reply.setStatus(response.status);
      if (response.contentType) {
        reply.setHeader("content-type", response.contentType);
      }
      reply.setHeader("cache-control", "no-cache, max-age=0, must-revalidate");
      if (
        call.advertise &&
        service === "git-receive-pack" &&
        response.status === 200 &&
        typeof response.body !== "string"
      ) {
        return this.receivePack.advertisePushOptions(
          response.body,
        ) as StreamLike;
      }
      if (
        push &&
        response.status === 200 &&
        typeof response.body !== "string"
      ) {
        return this.pushes.watch(response.body, push) as StreamLike;
      }
      return response.body as string | StreamLike;
    });
  }

  protected async refusalOf(
    projectId: number,
    repositoryId: string,
    ref: string,
    defaultBranch: string,
    commands: Array<{ oldId: string; newId: string; ref: string }>,
    userId?: string,
  ): Promise<string | undefined> {
    if (
      commands.some(
        (command) =>
          command.ref.startsWith("refs/pull/") ||
          command.ref.startsWith("refs/pulls/"),
      )
    ) {
      return "pull request refs (refs/pull/*) are managed by Lore and cannot be pushed";
    }
    const head = `refs/heads/${defaultBranch}`;
    if (
      commands.some(
        (command) =>
          command.ref === head && command.newId === GitReceivePack.ZERO,
      )
    ) {
      return `the default branch ${defaultBranch} cannot be deleted`;
    }
    const guardRefusal = await this.pushGuards.check({
      projectId,
      repositoryId,
      defaultBranch,
      commands,
      userId,
    });
    if (guardRefusal) return guardRefusal;
    const info = await this.backend.info(ref);
    const max = await this.limits.maxRepositorySizeBytes();
    if (info?.sizeBytes !== undefined && info.sizeBytes > max) {
      return `the repository is over its size cap (${Math.round(max / 1024 / 1024)} MiB)`;
    }
    return undefined;
  }

  /**
   * Why a tags-only token's push is refused (#Q5852), or undefined: every
   * ref it names must be a tag it creates. A branch, a moved tag or a
   * deleted one is refused, the whole push with it.
   */
  protected tagsOnlyRefusal(
    commands: Array<{ oldId: string; newId: string; ref: string }>,
  ): string | undefined {
    for (const command of commands) {
      if (!command.ref.startsWith("refs/tags/")) {
        return `this token pushes new tags only, not ${command.ref}`;
      }
      if (GitHttpController.NULL_ID.test(command.newId)) {
        return `this token creates tags only, it cannot delete ${command.ref}`;
      }
      // A create names no old object; git then refuses it if the tag
      // exists after all, so a stale client cannot move one either.
      if (!GitHttpController.NULL_ID.test(command.oldId)) {
        return `this token creates tags only: ${command.ref} exists already`;
      }
    }
    return undefined;
  }

  /**
   * Answers a refused push: the pack drained, and the refusal reported per
   * ref when the client asked for a report, as a 403 otherwise.
   */
  protected async refusePush(
    reply: ServerRequest["reply"],
    body: ReadableStream<Uint8Array>,
    inspected: Awaited<ReturnType<GitReceivePack["inspect"]>>,
    refusal: string,
  ): Promise<string | StreamLike> {
    await this.drain(body);
    const report = this.receivePack.refusal(
      inspected.commands,
      inspected.capabilities,
      refusal,
    );
    reply.setHeader("cache-control", "no-cache");
    if (!report) return this.text(reply, 403, refusal);
    reply.setStatus(200);
    reply.setHeader("content-type", "application/x-git-receive-pack-result");
    return new Response(report as BodyInit).body as StreamLike;
  }

  protected bodyOf(
    request: ServerRequest<any>,
  ): ReadableStream<Uint8Array> | undefined {
    let stream: ReadableStream<Uint8Array> | undefined;
    if (request.raw?.web?.req) {
      stream = request.raw.web.req.body ?? undefined;
    } else if (request.raw?.node?.req) {
      stream = (
        ReadableStream as unknown as {
          from(iterable: AsyncIterable<Uint8Array>): ReadableStream<Uint8Array>;
        }
      ).from(request.raw.node.req as AsyncIterable<Uint8Array>);
    }
    if (!stream) return undefined;
    const headers = request.headers as Record<string, string | undefined>;
    const encoding = String(headers["content-encoding"] ?? "");
    if (/gzip/i.test(encoding)) {
      return stream.pipeThrough(
        new DecompressionStream("gzip") as unknown as ReadableWritablePair<
          Uint8Array,
          Uint8Array
        >,
      );
    }
    return stream;
  }

  protected async drain(body: ReadableStream<Uint8Array>): Promise<void> {
    const reader = body.getReader();
    for (;;) {
      const { done } = await reader.read();
      if (done) return;
    }
  }

  protected text(
    reply: ServerRequest["reply"],
    status: number,
    message: string,
  ) {
    reply.setStatus(status);
    reply.setHeader("content-type", "text/plain; charset=utf-8");
    return `${message}\n`;
  }
}
