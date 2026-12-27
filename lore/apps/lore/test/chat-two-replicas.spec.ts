import { randomBytes } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import {
  BotRunner,
  ChatHostSessions,
  ChatMessageController,
  ChatRoomController,
  JobSessionService,
} from "@lore/chat/api";
import {
  AgentAccountService,
  HostJobService,
  ProjectCapabilityController,
} from "@lore/core/api";
import { ackMachineCommand, setTestRunners } from "@lore/core/testing/machines";
import { PromptController } from "@lore/prompts/api";
import type { Alepha } from "alepha";
import {
  DatabaseProvider,
  NodePostgresProvider,
  NodeSqliteProvider,
} from "alepha/orm";
import { afterEach, beforeEach, describe, it } from "vitest";

import {
  type AutomationWorld,
  automationWorld,
} from "./fixtures/automationWorld.ts";

const onPostgres = process.env.DATABASE_TEST_DIALECT === "postgres";

/**
 * Two apps on one database, as Lore's replicas are (#Q6424), each with an
 * in-memory lock of its own: no lease holds between them, so what passes here
 * is what the writes alone guarantee. The lease has its own spec,
 * `chat-serializer.spec.ts` in `@lore/chat`.
 *
 * Each race is played at its worst moment, both replicas having read the row
 * before either writes it.
 */
describe("chat across two replicas (#Q6424)", () => {
  let a: AutomationWorld;
  let b: AutomationWorld;
  let dir: string;

  beforeEach(async () => {
    dir = await mkdtemp(join(tmpdir(), "lore-two-replicas-"));
    const env = {
      APP_SECRET: "test-secret-for-sealing-chat-two-replicas-0123456789",
      // SQLite has one writer: a second connection is refused, not queued,
      // while a transaction is open.
      ...(onPostgres
        ? {}
        : {
            DATABASE_URL: `sqlite://${join(dir, "lore.db")}`,
            DATABASE_TRANSACTIONS: "false",
          }),
    };
    const configure = onPostgres ? onSchema() : onFile;
    a = await automationWorld(env, configure);
    // The first one made the schema.
    b = await automationWorld({ ...env, DATABASE_SYNC: "false" }, configure);

    for (const key of ["chat", "prompts"] as const) {
      await a.alepha
        .inject(ProjectCapabilityController)
        .setCapability.run(
          { params: { projectId: a.projectId, key }, body: { enabled: true } },
          { user: a.owner },
        );
    }
    await setTestRunners(a.alepha, a.machineId, {
      lanes: { write: 1, read: 1, chat: 4 },
      tools: [
        {
          name: "claude",
          kind: "agent",
          found: true,
          version: "2",
          messages: true,
        },
      ],
    });
    await a.alepha.inject(AgentAccountService).create(
      a.projectId,
      {
        agent: "claude",
        kind: "subscription",
        name: "Work Claude",
        secret: "sk-ant-oat01-test-key-0123456789",
      },
      a.owner,
    );
  });

  afterEach(async () => {
    await b?.stop();
    await a?.stop();
    await rm(dir, { recursive: true, force: true });
  });

  /**
   * One schema for both apps, where each would have made its own.
   */
  const onSchema = () => {
    const schema = `test_alepha_${Math.floor(Date.now() / 1000)}_${randomBytes(4).toString("hex")}`;
    let apps = 0;
    class SharedSchemaProvider extends NodePostgresProvider {
      protected override schemaForTesting = schema;

      protected override async dropTestSchema(): Promise<void> {
        apps--;
        if (apps === 0) await super.dropTestSchema();
      }
    }
    return (alepha: Alepha) => {
      apps++;
      alepha.with({ provide: DatabaseProvider, use: SharedSchemaProvider });
    };
  };

  /**
   * A database file that waits on no disk: a hundred tables are made in it.
   */
  const onFile = (alepha: Alepha) => {
    class UnsafeSqliteProvider extends NodeSqliteProvider {
      public override async connect(): Promise<void> {
        await super.connect();
        this.sqlite!.exec("PRAGMA synchronous = OFF");
        this.sqlite!.exec("PRAGMA journal_mode = MEMORY");
      }
    }
    alepha.with({ provide: DatabaseProvider, use: UnsafeSqliteProvider });
  };

  /**
   * Holds each app before its next write to `table` that `matches`, until
   * both are there.
   */
  const meetBefore = (
    hook: "repository:create:before" | "repository:update:before",
    table: string,
    matches: (data: Record<string, any>) => boolean,
  ) => {
    let arrived = 0;
    let open!: () => void;
    const both = new Promise<void>((resolve) => {
      open = resolve;
    });
    for (const w of [a, b]) {
      let done = false;
      w.alepha.events.on(hook, async ({ tableName, data }) => {
        if (done || tableName !== table) return;
        if (!matches(data as Record<string, any>)) return;
        done = true;
        arrived++;
        if (arrived === 2) open();
        await both;
      });
    }
    return { met: () => arrived === 2 };
  };

  const generalRoom = async () => {
    const rooms = await a.alepha
      .inject(ChatRoomController)
      .listChatRooms.fetch(
        { params: { projectId: a.projectId } },
        { user: a.owner },
      );
    return rooms.data.items.find((it) => it.name === "general")!.id;
  };

  const send = async (w: AutomationWorld, roomId: string, body: string) => {
    await w.alepha
      .inject(ChatMessageController)
      .sendChatMessage.fetch(
        { params: { projectId: a.projectId, roomId }, body: { body } },
        { user: a.owner },
      );
    await w.alepha.inject(BotRunner).settled();
  };

  const answersOf = (roomId: string) =>
    a.repos.chatMessages.findMany({
      where: { roomId: { eq: roomId }, agent: { eq: "lore" } },
      orderBy: [{ column: "id", direction: "asc" }],
    });

  const sessionOf = async (roomId: string) => {
    const sessions = await a.repos.chatSessions.findMany({
      where: { roomId: { eq: roomId } },
    });
    if (sessions.length !== 1) throw new TypeError("expected one session");
    return sessions[0]!;
  };

  /**
   * Stores a frame of the job's stdout, then tells both apps it came.
   */
  const frameOnBoth = async (
    jobId: string,
    offset: number,
    lines: unknown[],
  ) => {
    const data = `${lines.map((it) => JSON.stringify(it)).join("\n")}\n`;
    await a.repos.logs.create({ jobId, stream: "stdout", offset, data });
    await Promise.all(
      [a, b].map((w) =>
        w.alepha.events.emit("host:job:log", {
          jobId,
          stream: "stdout",
          offset,
          chunk: data,
        }),
      ),
    );
    return offset + Buffer.byteLength(data, "utf8");
  };

  const delta = (text: string) => ({
    type: "stream_event",
    event: {
      type: "content_block_delta",
      delta: { type: "text_delta", text },
    },
  });

  it("starts one job for two turns sent at once, on a new session and on an idle one", async ({
    expect,
  }) => {
    const roomId = await generalRoom();

    const first = meetBefore(
      "repository:create:before",
      "chat_messages",
      (data) => data.agentRun?.status === "running",
    );
    await Promise.all([
      send(a, roomId, "@lore from the first replica"),
      send(b, roomId, "@lore from the second replica"),
    ]);
    expect(first.met()).toBe(true);

    const session = await sessionOf(roomId);
    let answers = await answersOf(roomId);
    let running = answers.filter((it) => it.agentRun?.status === "running");
    expect(running.map((it) => it.id)).toEqual([session.activeAnswerId]);
    expect(
      answers.filter((it) => it.body.includes("still answering")),
    ).toHaveLength(1);
    const jobs = () =>
      a.repos.jobs.findMany({ where: { projectId: { eq: a.projectId } } });
    expect(await jobs()).toHaveLength(1);

    // The turn ends, its job stays live, and two more are sent at once.
    const jobId = session.jobId!;
    await ackMachineCommand(a.alepha, a.machineId, {
      id: (await a.repos.jobs.getById(jobId)).commandId!,
      status: "running",
    });
    await frameOnBoth(jobId, 0, [
      {
        type: "result",
        subtype: "success",
        is_error: false,
        result: "Done.",
      },
    ]);
    expect((await sessionOf(roomId)).activeAnswerId ?? null).toBeNull();

    const second = meetBefore(
      "repository:create:before",
      "chat_messages",
      (data) => data.agentRun?.status === "running",
    );
    await Promise.all([
      send(a, roomId, "@lore again from the first"),
      send(b, roomId, "@lore again from the second"),
    ]);
    expect(second.met()).toBe(true);

    answers = await answersOf(roomId);
    running = answers.filter((it) => it.agentRun?.status === "running");
    expect(running.map((it) => it.id)).toEqual([
      (await sessionOf(roomId)).activeAnswerId,
    ]);
    expect(await jobs()).toHaveLength(1);
    const messages = await a.repos.commands.findMany({
      where: { kind: { eq: "job-message" } },
    });
    expect(messages).toHaveLength(1);
  });

  it("reads a frame both replicas were told of once, and ends its turn once", async ({
    expect,
  }) => {
    const roomId = await generalRoom();
    await send(a, roomId, "@lore count to three");
    const { jobId, activeAnswerId } = await sessionOf(roomId);
    const answer = () => a.repos.chatMessages.getById(activeAnswerId!);

    let met = meetBefore("repository:update:before", "chat_sessions", (data) =>
      Boolean(data.logOffset),
    );
    let offset = await frameOnBoth(jobId!, 0, [delta("One, ")]);
    expect(met.met()).toBe(true);
    expect((await answer()).body).toBe("One,");
    expect((await sessionOf(roomId)).logOffset).toBe(offset);

    // Each replica in its turn: whoever lost the last one reads it back.
    offset = await frameOnBoth(jobId!, offset, [delta("two, ")]);
    expect((await sessionOf(roomId)).logOffset).toBe(offset);

    met = meetBefore("repository:update:before", "chat_sessions", (data) =>
      Boolean(data.logOffset),
    );
    let ends = 0;
    for (const w of [a, b]) {
      w.alepha.events.on("repository:update:before", ({ tableName, data }) => {
        const run = (data as Record<string, any>).agentRun;
        if (tableName === "chat_messages" && run?.status === "done") ends++;
      });
    }
    offset = await frameOnBoth(jobId!, offset, [
      delta("three."),
      {
        type: "result",
        subtype: "success",
        is_error: false,
        result: "One, two, three.",
      },
    ]);
    expect(met.met()).toBe(true);
    expect(ends).toBe(1);

    const ended = await answer();
    expect(ended.body).toBe("One, two, three.");
    expect(ended.agentRun?.status).toBe("done");
    expect(ended.agentRun?.logged).toBeUndefined();
    const session = await sessionOf(roomId);
    expect(session.turns).toBe(1);
    expect(session.logOffset).toBe(offset);
    expect(session.activeAnswerId ?? null).toBeNull();
  });

  it("sends a decision that waited for the turn's end once, when a replica reads the session in the middle of it", async ({
    expect,
  }) => {
    const roomId = await generalRoom();
    await send(a, roomId, "@lore change the title");
    const session = await sessionOf(roomId);
    const jobId = session.jobId!;
    await ackMachineCommand(a.alepha, a.machineId, {
      id: (await a.repos.jobs.getById(jobId)).commandId!,
      status: "running",
    });
    await a.repos.chatSessions.updateById(session.id, {
      pendingCommandId: "00000000-0000-0000-0000-000000000000",
      pendingMessage: "The member approved the card.",
    });
    const data = `${JSON.stringify({
      type: "result",
      subtype: "success",
      is_error: false,
      result: "Asked.",
    })}\n`;
    await a.repos.logs.create({ jobId, stream: "stdout", offset: 0, data });
    const tell = (w: AutomationWorld) =>
      w.alepha.events.emit("host:job:log", {
        jobId,
        stream: "stdout",
        offset: 0,
        chunk: data,
      });

    // The second replica comes in once the first has claimed the turn's end,
    // and before it wrote anything of what follows.
    let between = false;
    a.alepha.events.on(
      "repository:update:before",
      async ({ tableName, data }) => {
        const patch = data as Record<string, any>;
        const takes =
          tableName === "chat_sessions" && patch.pendingCommandId === null;
        const stores = tableName === "chat_messages" && patch.body === "Asked.";
        if (between || !(takes || stores)) return;
        between = true;
        await tell(b);
      },
    );
    await tell(a);
    expect(between).toBe(true);

    const messages = await a.repos.commands.findMany({
      where: { kind: { eq: "job-message" } },
    });
    expect(messages).toHaveLength(1);
    const after = await sessionOf(roomId);
    expect(after.activeAnswerId).toBe(session.activeAnswerId);
    expect(after.pendingCommandId).toBe(messages[0]!.id);
  });

  it("lets one of two decisions through on a job's question", async ({
    expect,
  }) => {
    const prompts = a.alepha.inject(PromptController);
    await prompts.createPrompt.run(
      {
        params: { projectId: a.projectId },
        body: { name: "ask", title: "ask", text: "Ask me.", source: "none" },
      },
      { user: a.owner },
    );
    const run = await prompts.runPrompt.run(
      { params: { projectId: a.projectId, name: "ask" }, body: {} },
      { user: a.owner },
    );
    const jobId = run.jobId!;
    await a.alepha.inject(HostJobService).pump(a.hostId);
    const held = await a.alepha.inject(JobSessionService).holdAsk(jobId, {
      questions: [
        {
          question: "Which one?",
          header: "Choice",
          options: [
            { label: "Left", description: "The left one." },
            { label: "Right", description: "The right one." },
          ],
          recommended: "Left",
        },
      ],
    });

    const met = meetBefore(
      "repository:update:before",
      "chat_messages",
      (data) => Boolean(data.agentRun?.pending?.decidedAt),
    );
    const decide = (w: AutomationWorld, answer: string) =>
      w.alepha.inject(JobSessionService).claimAsk(jobId, held!.id, {
        by: a.owner.id,
        byName: "The owner",
        answers: [answer],
        status: "running",
      });
    const outcomes = await Promise.allSettled([
      decide(a, "Left"),
      decide(b, "Right"),
    ]);
    expect(met.met()).toBe(true);

    const refused = outcomes.filter((it) => it.status === "rejected");
    expect(refused).toHaveLength(1);
    expect(String((refused[0] as PromiseRejectedResult).reason)).toContain(
      "already answered",
    );
    const winner = outcomes[0]!.status === "fulfilled" ? "Left" : "Right";
    const stored = await a.repos.chatMessages.getById(held!.id);
    expect(stored.agentRun?.pending?.answers).toEqual([winner]);

    // A frame the other replica reads now keeps the decision.
    await frameOnBoth(jobId, 0, [delta("Going on.")]);
    for (const w of [a, b]) {
      await w.alepha.inject(JobSessionService).settled();
      await w.alepha.inject(ChatHostSessions).settled();
    }
    const streamed = await a.repos.chatMessages.getById(held!.id);
    expect(streamed.body).toBe("Going on.");
    expect(streamed.agentRun?.pending?.answers).toEqual([winner]);
    expect(streamed.agentRun?.status).toBe("running");
  });
});
