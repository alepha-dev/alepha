import { $inject, Alepha } from "alepha";
import { $logger } from "alepha/logger";
import { $repository } from "alepha/orm";
import type { UserAccountToken } from "alepha/security";

import { BotSprites } from "../../schemas/BotSprites.ts";
import { chunkList } from "../chunkList.ts";
import { hostJobs } from "../entities/hostJobs.ts";
import type { BotSignature } from "../schemas/botSignatureSchema.ts";
import type { SignedBot } from "../schemas/signedBotSchema.ts";
import { BuiltinBotRegistry } from "./BuiltinBotRegistry.ts";
import { HostJobs } from "./HostJobs.ts";
import { JobKeyService } from "./JobKeyService.ts";
import { MachineReadAccess } from "./MachineReadAccess.ts";
import {
  ProjectBotDirectory,
  type ProjectBotRef,
} from "./ProjectBotDirectory.ts";

/**
 * Which bot made a write (#E251). The account a write records stays the
 * key's owner, whose rights bound it; the signature beside it names the bot.
 *
 * - **{@link current} is the only source of a signature**: the key behind the
 *   current request, never a request body or a tool parameter, so nobody
 *   signs as a bot they are not.
 * - **What Lore writes itself is not signed**, even inside a bot's request:
 *   a caller writing in Lore's own name does not ask for a signature.
 * - **{@link resolve} is the only way out**: name and sprite as they are now,
 *   and the job id only for a reader who may open that job.
 */
export class BotSignatures {
  /**
   * The name of a project bot this project cannot name: another project's,
   * or one whose row is gone, which no delete in the app does (a deleted bot
   * keeps its row, and so its name).
   */
  public static readonly UNKNOWN_NAME = "Bot";

  protected static readonly UUID =
    /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;

  protected readonly log = $logger();
  protected readonly alepha = $inject(Alepha);
  protected readonly builtins = $inject(BuiltinBotRegistry);
  protected readonly projectBots = $inject(ProjectBotDirectory);
  protected readonly jobs = $repository(hostJobs);
  /**
   * The key of each caller, read once: one request writes several rows, and
   * a key never changes hands.
   */
  protected readonly read = new WeakMap<
    UserAccountToken,
    Promise<BotSignature | undefined>
  >();

  /**
   * The signature of the current request, or nothing: a member's session or
   * own key, a CI job's key, and no request at all sign nothing. A lookup
   * that fails signs nothing either, and never fails the write.
   */
  public async current(): Promise<BotSignature | undefined> {
    const request = this.alepha.store.get("alepha.http.request") as
      | { user?: UserAccountToken }
      | undefined;
    const user = request?.user;
    if (!user) return undefined;
    let signature = this.read.get(user);
    if (!signature) {
      signature = this.signatureOf(user);
      this.read.set(user, signature);
    }
    try {
      return await signature;
    } catch (error) {
      this.read.delete(user);
      this.log.warn("A write's bot could not be read: it is not signed", {
        error,
      });
      return undefined;
    }
  }

  protected async signatureOf(
    user: UserAccountToken,
  ): Promise<BotSignature | undefined> {
    // Resolved where it is used: the key service reaches the MCP scope,
    // which most writes never load.
    const key = await this.alepha.inject(JobKeyService).scopeOf(user);
    if (key?.chatAgentId) return { botId: key.chatAgentId, jobId: key.jobId };
    if (key?.bot) return { handle: key.bot, jobId: key.jobId };
    return undefined;
  }

  /**
   * What tells one bot from another, whatever the job: a built-in's handle
   * or a project bot's id. Undefined for a member's own write.
   */
  public static keyOf(
    signature: BotSignature | null | undefined,
  ): string | undefined {
    return signature?.botId ?? signature?.handle ?? undefined;
  }

  /**
   * The signature {@link keyOf} was read from, for a store that holds the
   * key and the job apart, as an audit row does. A project bot's id is a
   * uuid, which no handle is.
   */
  public static ofKey(
    key: string | null | undefined,
    jobId?: unknown,
  ): StoredBot | undefined {
    if (!key) return undefined;
    return {
      ...(BotSignatures.UUID.test(key) ? { botId: key } : { handle: key }),
      ...(typeof jobId === "string" ? { jobId } : {}),
    };
  }

  /**
   * Whether two writes are the same bot's, or both nobody's: what "own" and
   * folding compare. Two jobs of one bot are the same bot.
   */
  public static same(
    a: BotSignature | null | undefined,
    b: BotSignature | null | undefined,
  ): boolean {
    return BotSignatures.keyOf(a) === BotSignatures.keyOf(b);
  }

  /**
   * Resolves the signatures of a page of one project's rows for `reader`, in
   * a number of reads that does not grow with the rows: the project bots,
   * the jobs, and what the reader may open.
   */
  public async resolve(
    projectId: number,
    reader: UserAccountToken | undefined,
    signatures: Iterable<StoredBot | null | undefined>,
  ): Promise<SignedBotLookup> {
    const signed = [...signatures].filter((it): it is StoredBot => !!it);
    if (signed.length === 0) return () => undefined;
    const botIds = [
      ...new Set(signed.flatMap((it) => (it.botId ? [it.botId] : []))),
    ];
    const [bots, readable] = await Promise.all([
      this.projectBots.byIds(botIds),
      this.readableJobs(projectId, reader, [
        ...new Set(signed.flatMap((it) => (it.jobId ? [it.jobId] : []))),
      ]),
    ]);
    // A bot can write in another project (a feedback it files there), whose
    // readers are not told a private bot's name.
    const byId = new Map(
      bots
        .filter((bot) => bot.projectId === projectId)
        .map((bot) => [bot.id, bot]),
    );
    return (signature) => {
      if (!signature) return undefined;
      return {
        ...this.identity(signature, byId),
        ...(signature.jobId && readable.has(signature.jobId)
          ? { jobId: signature.jobId }
          : {}),
      };
    };
  }

  /**
   * The bot each of these jobs ran as, for `reader`: what a commit a job
   * made is signed with, since git keeps an address and no signature. A job
   * no built-in bot ran is left out.
   */
  public async ofJobs(
    projectId: number,
    reader: UserAccountToken | undefined,
    jobIds: string[],
  ): Promise<Map<string, SignedBot>> {
    const signed = new Map<string, SignedBot>();
    const unique = [...new Set(jobIds)];
    if (unique.length === 0) return signed;
    const rows = await this.jobs.findMany({
      where: { id: { inArray: unique }, projectId: { eq: projectId } },
      columns: ["id", "bot"],
    });
    const stored = rows.map((row) => ({
      id: row.id,
      bot: BotSignatures.ofKey(row.bot, row.id),
    }));
    const lookup = await this.resolve(
      projectId,
      reader,
      stored.map((it) => it.bot),
    );
    for (const row of stored) {
      const bot = lookup(row.bot);
      if (bot) signed.set(row.id, bot);
    }
    return signed;
  }

  /**
   * The bots a member of the project may meet: the built-ins it can use, then
   * its own, each with the {@link keyOf} its writes carry.
   */
  public async botsOf(
    projectId: number,
  ): Promise<Array<{ key: string; name: string; sprite: string }>> {
    const [builtins, own] = await Promise.all([
      this.builtins.usable(projectId),
      this.projectBots.live(projectId),
    ]);
    return [
      ...builtins.map(({ handle, name, sprite }) => ({
        key: handle,
        name,
        sprite,
      })),
      ...own.map(({ id, name, sprite }) => ({ key: id, name, sprite })),
    ];
  }

  /**
   * One signature for `reader`: {@link resolve} for a page that holds one.
   */
  public async resolveOne(
    projectId: number,
    reader: UserAccountToken | undefined,
    signature: StoredBot | null | undefined,
  ): Promise<SignedBot | undefined> {
    return (await this.resolve(projectId, reader, [signature]))(signature);
  }

  protected identity(
    signature: StoredBot,
    byId: ReadonlyMap<string, ProjectBotRef>,
  ): SignedBot {
    if (signature.botId) {
      const bot = byId.get(signature.botId);
      return bot
        ? {
            ...(bot.handle ? { handle: bot.handle } : {}),
            name: bot.name,
            sprite: bot.sprite,
          }
        : {
            name: BotSignatures.UNKNOWN_NAME,
            sprite: BotSprites.fromSeed(signature.botId),
          };
    }
    const handle = signature.handle ?? "";
    const builtin = this.builtins.get(handle);
    return builtin
      ? { handle, name: builtin.name, sprite: builtin.sprite }
      : {
          ...(handle ? { handle } : {}),
          name: handle || BotSignatures.UNKNOWN_NAME,
          sprite: BotSprites.fromSeed(handle),
        };
  }

  /**
   * The jobs of this project `reader` may open: `machine:read`, then the
   * job's own visibility (a chat session's job is private to those who read
   * its room). A job of another project is left out, since the link is
   * `/<project>/jobs/<id>`.
   */
  protected async readableJobs(
    projectId: number,
    reader: UserAccountToken | undefined,
    jobIds: string[],
  ): Promise<Set<string>> {
    const readable = new Set<string>();
    if (!reader || jobIds.length === 0) return readable;
    const access = this.alepha.inject(MachineReadAccess);
    if (!(await access.canRead(projectId, reader))) return readable;
    for (const ids of chunkList(jobIds, 500)) {
      const rows = await this.jobs.findMany({
        where: { id: { inArray: ids }, projectId: { eq: projectId } },
        columns: [
          "id",
          "projectId",
          "kind",
          "input",
          "startedBy",
          "subjectType",
          "subjectId",
        ],
      });
      const allowed = await this.alepha
        .inject(HostJobs)
        .canReadJobs(rows, reader.id);
      for (const id of allowed) readable.add(id);
    }
    return readable;
  }
}

/**
 * Answers a stored signature as a reader sees it, or nothing for none.
 */
export type SignedBotLookup = (
  signature: StoredBot | null | undefined,
) => SignedBot | undefined;

/**
 * A signature as a store kept it: its job may be missing, and then links to
 * nothing.
 */
export type StoredBot = Omit<BotSignature, "jobId"> & { jobId?: string };
