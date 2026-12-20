import { $inject } from "alepha";
import { BackgroundTaskProvider } from "alepha/background";
import { DateTimeProvider } from "alepha/datetime";
import { $logger } from "alepha/logger";
import {
  $repository,
  DbConflictError,
  DbEntityNotFoundError,
} from "alepha/orm";

import {
  type CodeDelivery,
  codeDeliveries,
} from "../entities/codeDeliveries.ts";
import {
  type ProjectRepository,
  projectRepositories,
} from "../entities/projectRepositories.ts";
import { CodeForgeRegistry } from "./CodeForgeRegistry.ts";
import { ForgePushWebhookService } from "./ForgePushWebhookService.ts";
import { GitHubText } from "./GitHubText.ts";
import { GitLabCodeForgeProvider } from "./GitLabCodeForgeProvider.ts";

/**
 * What the GitLab endpoint answers for a delivery.
 */
export type GitLabDeliveryAnswer =
  | "accepted"
  | "duplicate"
  | "dropped"
  | "unauthorized"
  | "invalid";

/**
 * GitLab's webhooks (#Q4971, epic #E208), routed by the connection they
 * were written for: `POST /api/code/webhooks/gitlab/:hookId`.
 *
 * ## Authenticate before reading
 *
 * {@link receive} finds the connection by its `hookId` (one indexed read),
 * hashes `X-Gitlab-Token` and compares it with the stored SHA-256 in
 * constant time, before the body is parsed or stored: an unauthenticated
 * request costs one read and one hash, and no secret is ever decrypted.
 *
 * ## Store, then answer
 *
 * A verified delivery is stored in `code_deliveries` under
 * `X-Gitlab-Event-UUID` (or the body's SHA-256 on a GitLab that sends none):
 * that unique insert is the dedupe. The endpoint answers 202 at once, well
 * inside GitLab's 10 s, and the handling is deferred; {@link sweep} takes
 * what a deferred run left, every five minutes, up to {@link MAX_ATTEMPTS}.
 *
 * ## What it handles
 *
 * - `Push Hook`: the pushed commits, as GitHub's push, for the commit trail
 *   (`ForgePushWebhookService.pushed`).
 *
 * Anything else (`Merge Request Hook` included, #E246) is dropped.
 */
export class GitLabDeliveryService {
  public static readonly MAX_ATTEMPTS = 5;
  public static readonly MAX_BYTES = 1_048_576;
  public static readonly KEEP_MS = 3 * 24 * 3_600_000;
  public static readonly PENDING_GRACE_MS = 60_000;
  public static readonly SWEEP_BATCH_SIZE = 50;
  public static readonly PRUNE_MAX_PER_TICK = 900;
  public static readonly PRUNE_BATCH_SIZE = 1_000;

  protected readonly log = $logger();
  protected readonly rows = $repository(codeDeliveries);
  protected readonly connections = $repository(projectRepositories);
  protected readonly forges = $inject(CodeForgeRegistry);
  // Registers the GitLab forge, so whoever injects this one has it.
  protected readonly pushes = $inject(ForgePushWebhookService);
  protected readonly text = $inject(GitHubText);
  protected readonly background = $inject(BackgroundTaskProvider);
  protected readonly dateTime = $inject(DateTimeProvider);

  async receive(input: {
    hookId: string;
    headers: Record<string, string | undefined>;
    /** Read only once the token is good. */
    read: () => Promise<Uint8Array>;
  }): Promise<GitLabDeliveryAnswer> {
    if (!/^[0-9a-f-]{36}$/i.test(input.hookId)) return "unauthorized";
    const [connection] = await this.connections.findMany({
      where: {
        hookId: { eq: input.hookId },
        codeProvider: { eq: "gitlab" },
      },
      limit: 1,
    });
    if (
      !connection ||
      !(await this.forges
        .require("gitlab")
        .verifyWebhook({ headers: input.headers, body: "", row: connection }))
    ) {
      return "unauthorized";
    }
    const event = input.headers["x-gitlab-event"]?.trim();
    if (!event) return "invalid";
    if (connection.disconnectedAt) return "dropped";
    const body = await input.read();
    const uuid = input.headers["x-gitlab-event-uuid"]?.trim();
    const deliveryKey =
      uuid && /^[A-Za-z0-9-]{1,64}$/.test(uuid)
        ? uuid
        : `sha256:${await GitLabCodeForgeProvider.hash(
            new TextDecoder().decode(body),
          )}`;
    const oversized = body.byteLength > GitLabDeliveryService.MAX_BYTES;
    const raw = oversized ? "" : new TextDecoder().decode(body);
    const payload = oversized ? undefined : this.parse(raw);
    const status = oversized || !payload ? "dropped" : "pending";
    const id = crypto.randomUUID();
    try {
      await this.rows.create({
        id,
        codeProvider: "gitlab",
        hookId: input.hookId,
        deliveryKey,
        event: event.slice(0, 64),
        ...(this.actionOf(payload) ? { action: this.actionOf(payload) } : {}),
        projectId: connection.projectId,
        repositoryId: connection.repositoryId,
        status,
        attempts: 0,
        ...(oversized ? { lastError: "Body over 1 MB" } : {}),
        ...(!oversized && !payload ? { lastError: "Body is not JSON" } : {}),
        ...(status === "pending" ? { payload: raw } : {}),
        receivedAt: this.dateTime.nowISOString(),
      });
    } catch (error) {
      if (error instanceof DbConflictError) return "duplicate";
      throw error;
    }
    if (status === "dropped") return "dropped";
    this.background.defer(async () => {
      await this.handle(id);
    });
    return "accepted";
  }

  /**
   * Handles one stored delivery: idempotent, safe to run twice.
   */
  async handle(id: string): Promise<CodeDelivery["status"] | undefined> {
    const row = await this.rows.findById(id).catch(() => undefined);
    if (!row) return undefined;
    return await this.handleRow(row);
  }

  protected async connectionByHookId(
    hookId: string,
  ): Promise<ProjectRepository | undefined> {
    const [connection] = await this.connections.findMany({
      where: {
        hookId: { eq: hookId },
        codeProvider: { eq: "gitlab" },
        disconnectedAt: { isNull: true },
      },
      limit: 1,
    });
    return connection;
  }

  /**
   * Handles an already-loaded delivery row. {@link sweep} passes the rows it
   * selected and a per-sweep connection memo keyed by `hookId` so it neither
   * re-reads each row nor re-reads the same repository connection (#Q5351).
   */
  protected async handleRow(
    row: CodeDelivery,
    connections?: Map<string, ProjectRepository | undefined>,
  ): Promise<CodeDelivery["status"]> {
    if (row.status === "handled" || row.status === "dropped") {
      return row.status;
    }
    const now = this.dateTime.nowMillis();
    if (
      row.status === "handling" &&
      Date.parse(row.handledAt ?? "") >
        now - GitLabDeliveryService.PENDING_GRACE_MS
    ) {
      return "handling";
    }
    const attempts = row.attempts + 1;
    try {
      await this.rows.updateOne(
        {
          id: { eq: row.id },
          status: { eq: row.status },
          attempts: { eq: row.attempts },
        },
        {
          status: "handling",
          attempts,
          handledAt: new Date(now).toISOString(),
        },
      );
    } catch (error) {
      if (error instanceof DbEntityNotFoundError) return "handling";
      throw error;
    }
    const payload = row.payload ? this.parse(row.payload) : undefined;
    let connection: ProjectRepository | undefined;
    if (connections?.has(row.hookId)) {
      connection = connections.get(row.hookId);
    } else {
      connection = await this.connectionByHookId(row.hookId);
      connections?.set(row.hookId, connection);
    }
    if (!payload || !connection) {
      await this.finish(
        row.id,
        "dropped",
        attempts,
        payload ? "No project holds this repository" : "No payload",
      );
      return "dropped";
    }
    try {
      const handled =
        row.event === "Push Hook"
          ? await this.push(connection, payload)
          : false;
      if (!handled) {
        await this.finish(row.id, "dropped", attempts);
        return "dropped";
      }
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      this.log.warn("GitLab delivery failed", {
        delivery: row.id,
        event: row.event,
        attempts,
      });
      await this.rows.updateById(row.id, {
        status: "failed",
        attempts,
        lastError: message.slice(0, 500),
      });
      return "failed";
    }
    await this.finish(row.id, "handled", attempts);
    return "handled";
  }

  /**
   * Retries what the deferred handling left, and prunes past three days.
   */
  async sweep(): Promise<{ handled: number; pruned: number }> {
    const now = this.dateTime.nowMillis();
    const stale = new Date(
      now - GitLabDeliveryService.PENDING_GRACE_MS,
    ).toISOString();
    const rows = await this.rows.findMany({
      where: {
        or: [
          { status: { eq: "pending" }, receivedAt: { lt: stale } },
          { status: { eq: "handling" }, handledAt: { lt: stale } },
          {
            status: { eq: "failed" },
            attempts: { lt: GitLabDeliveryService.MAX_ATTEMPTS },
          },
        ],
      },
      limit: GitLabDeliveryService.SWEEP_BATCH_SIZE,
    });
    const connections = new Map<string, ProjectRepository | undefined>();
    let handled = 0;
    for (const row of rows) {
      if ((await this.handleRow(row, connections)) === "handled") handled++;
    }
    const cutoff = new Date(now - GitLabDeliveryService.KEEP_MS).toISOString();
    let pruned = 0;
    while (pruned < GitLabDeliveryService.PRUNE_MAX_PER_TICK) {
      const chunk = Math.min(
        GitLabDeliveryService.PRUNE_BATCH_SIZE,
        GitLabDeliveryService.PRUNE_MAX_PER_TICK - pruned,
      );
      const old = await this.rows.findMany({
        where: { receivedAt: { lt: cutoff } },
        columns: ["id"],
        limit: chunk,
      });
      if (old.length === 0) break;
      await this.rows.deleteMany({ id: { inArray: old.map((it) => it.id) } });
      pruned += old.length;
      if (old.length < chunk) break;
    }
    return { handled, pruned };
  }

  protected async push(
    connection: ProjectRepository,
    payload: Record<string, unknown>,
  ): Promise<boolean> {
    const ref = this.text.text(payload.ref, 255) ?? "";
    const raw = Array.isArray(payload.commits)
      ? payload.commits.slice(0, 100)
      : [];
    const commits = raw.flatMap((it) => {
      const commit = this.text.object(it);
      const sha = this.text.text(commit?.id, 40);
      return sha && /^[0-9a-f]{7,40}$/i.test(sha)
        ? [{ sha, message: this.text.text(commit?.message, 2_000) ?? "" }]
        : [];
    });
    await this.pushes.pushed({ connection, ref, commits });
    return true;
  }

  protected actionOf(
    payload: Record<string, unknown> | undefined,
  ): string | undefined {
    const attrs = this.text.object(payload?.object_attributes);
    return this.text.text(attrs?.action, 64) || undefined;
  }

  protected async finish(
    id: string,
    status: "handled" | "dropped",
    attempts: number,
    lastError?: string,
  ): Promise<void> {
    await this.rows.updateById(id, {
      status,
      attempts,
      payload: null as never,
      handledAt: this.dateTime.nowISOString(),
      ...(lastError ? { lastError } : {}),
    });
  }

  protected parse(raw: string): Record<string, unknown> | undefined {
    try {
      const value = JSON.parse(raw);
      return value && typeof value === "object" && !Array.isArray(value)
        ? value
        : undefined;
    } catch {
      return undefined;
    }
  }
}
