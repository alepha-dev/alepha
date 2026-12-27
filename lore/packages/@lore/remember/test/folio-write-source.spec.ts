import { MemberFeed, ProjectController } from "@lore/core/api";
import { Alepha, z } from "alepha";
import { AlephaOAuth, OAuthClientService } from "alepha/api/oauth";
import { AdminUserController, AlephaApiUsers } from "alepha/api/users";
import { DateTimeProvider } from "alepha/datetime";
import { AlephaEmail } from "alepha/email";
import { AlephaMcp, McpServerProvider } from "alepha/mcp";
import { AlephaOrm, DatabaseProvider } from "alepha/orm";
import { AlephaSecurity, type UserAccountToken } from "alepha/security";
import { AlephaServer } from "alepha/server";
import { AlephaFake, FakeProvider } from "alepha/testing/faker";
import { afterEach, beforeEach, describe, it } from "vitest";

import {
  FolioController,
  FolioTableController,
  LoreRememberApi,
} from "../src/api/index.ts";
import { FolioTools } from "../src/mcp/tools/FolioTools.ts";

const adminUser = { id: crypto.randomUUID(), roles: ["admin"] };
const userDataSchema = z.object({ username: z.string(), email: z.email() });

/**
 * An agent's write is told apart from its owner's (#Q5960).
 */
describe("the source of a folio revision", () => {
  let alepha: Alepha;
  let folios: FolioController;
  let owner: UserAccountToken;
  let projectId: number;
  let folioId: string;
  let frames: Array<Record<string, unknown>>;

  beforeEach(async () => {
    frames = [];
    class RecordingFeed extends MemberFeed {
      public override async emit(
        ...[, frame]: Parameters<MemberFeed["emit"]>
      ): Promise<void> {
        frames.push(frame.data as Record<string, unknown>);
      }
    }
    alepha = Alepha.create({
      env: { LOG_LEVEL: "error", SERVER_PORT: 0, DATABASE_URL: ":memory:" },
    });
    alepha.with({ provide: MemberFeed, use: RecordingFeed });
    alepha.with(AlephaOrm);
    alepha.with(AlephaServer);
    alepha.with(AlephaSecurity);
    alepha.with(AlephaEmail);
    alepha.with(AlephaApiUsers);
    alepha.with(AlephaOAuth);
    alepha.with(AlephaMcp);
    alepha.with(AlephaFake);
    alepha.with(LoreRememberApi);
    alepha.with(FolioTools);
    await alepha.start();
    folios = alepha.inject(FolioController);
    const created = await alepha.inject(AdminUserController).createUser.fetch(
      {
        body: {
          ...alepha.inject(FakeProvider).generate(userDataSchema),
          roles: ["user"],
        },
      },
      { user: adminUser },
    );
    owner = { id: created.data.id, roles: created.data.roles };
    const project = await alepha
      .inject(ProjectController)
      .createProject.fetch({ body: { title: "Sources" } }, { user: owner });
    projectId = project.data.id;
    const folio = await folios.create.fetch(
      { body: { projectId: project.data.id, title: "Notes", content: "v1" } },
      { user: owner },
    );
    folioId = folio.data.id;
  });

  afterEach(async () => {
    await alepha.stop();
  });

  // `run`, not `fetch`: a token minted for a spec carries no credential.
  const write = (content: string, user: UserAccountToken = owner) =>
    folios.update.run({ params: { id: folioId }, body: { content } }, { user });

  const history = async () =>
    (
      await folios.listHistory.fetch(
        { params: { id: folioId } },
        { user: owner },
      )
    ).data;

  const viaApp = async (): Promise<UserAccountToken> => {
    const client = await alepha.inject(OAuthClientService).register({
      realm: "default",
      clientName: "Claude",
      redirectUris: ["http://localhost/callback"],
    });
    return {
      ...owner,
      credential: { type: "oauth", clientId: client.clientId },
    };
  };

  it("opens a revision of its own for a machine, in the middle of the owner's hour", async ({
    expect,
  }) => {
    const machine = await viaApp();
    await write("v2");
    await write("by the agent", machine);
    await write("by the agent, again", machine);
    await write("v3");

    const rows = await history();
    expect(rows.map((it) => [it.contentSnapshot, it.source])).toEqual([
      ["v3", undefined],
      ["by the agent, again", { kind: "cli", client: "Claude" }],
      ["v2", undefined],
    ]);
  });

  it("looks the client up before the write's transaction, so a failed lookup never aborts it on Postgres (#Q6440)", async ({
    expect,
  }) => {
    const machine = await viaApp();
    const database = alepha.inject(DatabaseProvider);
    const lookups: boolean[] = [];
    let saved: boolean | undefined;
    const offRead = alepha.events.on(
      "repository:read:before",
      ({ tableName }) => {
        if (tableName === "oauth_clients") lookups.push(database.inTransaction);
      },
    );
    const offUpdate = alepha.events.on(
      "repository:update:before",
      ({ tableName }) => {
        if (tableName === "folios") saved = database.inTransaction;
      },
    );
    await write("by the agent", machine);
    offRead();
    offUpdate();
    expect(lookups.length).toBeGreaterThan(0);
    expect(lookups).not.toContain(true);
    expect(saved).toBe(true);
  });

  it("does the same on a table", async ({ expect }) => {
    const machine = await viaApp();
    const table = await folios.create.run(
      { body: { projectId, title: "Hosts", type: "table" } },
      { user: owner },
    );
    const addRow = (name: string, user: UserAccountToken) =>
      alepha.inject(FolioTableController).addFolioRows.run(
        {
          params: { id: table.id },
          body: { rows: [{ cells: { Name: name } }] },
        },
        { user },
      );
    await addRow("mine", owner);
    await addRow("the agent's", machine);
    await addRow("mine again", owner);

    const rows = await folios.listHistory.run(
      { params: { id: table.id } },
      { user: owner },
    );
    expect(rows.map((it) => it.source?.client)).toEqual([
      undefined,
      "Claude",
      undefined,
    ]);
  });

  it("names who wrote last, and only when asked", async ({ expect }) => {
    await alepha.inject(DateTimeProvider).travel(1, "minute");
    await write("by the agent", await viaApp());
    const read = (withLastWrite: boolean) =>
      folios.getDetail.fetch(
        { params: { id: folioId }, query: { withLastWrite, withPath: true } },
        { user: owner },
      );
    const metadata = (await read(true)).data.metadata;
    expect(metadata?.lastWrite).toMatchObject({
      userId: owner.id,
      source: { kind: "cli", client: "Claude" },
    });
    expect((await read(false)).data.metadata?.lastWrite).toBeUndefined();
  });

  it("marks the live frame, so the owner's own page takes it", async ({
    expect,
  }) => {
    frames.length = 0;
    await write("mine");
    await write("by the agent", await viaApp());
    expect(frames.map((it) => it.machine)).toEqual([undefined, true]);
  });

  it("knows a tool call from the CLI, and its client from the call", async ({
    expect,
  }) => {
    await alepha.context.run(async () => {
      await alepha.events.emit("mcp:tool:call:begin", {
        name: "folio_update",
        args: {},
        context: { clientInfo: { name: "claude-code", version: "1" } },
      });
      await folios.update.run(
        { params: { id: folioId }, body: { content: "by a tool" } },
        { user: owner },
      );
    });
    const [head] = await history();
    expect(head.source).toEqual({ kind: "mcp", client: "claude-code" });
    expect(alepha.has(McpServerProvider)).toBe(true);
  });

  it("keeps a version: the next edit leaves it, and the cap never drops it", async ({
    expect,
  }) => {
    await write("worth keeping");
    await folios.keepVersion.fetch(
      { params: { id: folioId } },
      { user: owner },
    );
    await write("after");
    for (let i = 0; i < 12; i++) {
      await alepha.inject(DateTimeProvider).travel(2, "hours");
      await write(`later ${i}`);
    }
    const kept = (await history()).filter((it) => it.pinned);
    expect(kept.map((it) => it.contentSnapshot)).toEqual(["worth keeping"]);
  });
});
