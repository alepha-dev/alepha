import {
  ChatMessageController,
  ChatRoomInspectorService,
} from "@lore/chat/api";
import {
  LoreFileAccessProvider,
  ProjectDashboardController,
} from "@lore/core/api";
import { createTestMemberByProjectId } from "@lore/core/testing";
import { FileService } from "alepha/api/files";
import { afterEach, beforeEach, describe, it } from "vitest";

import { type CardWorld, cardWorld } from "./fixtures/cardWorld.ts";

/**
 * A mockup a bot shows (#Q5989): its page is a file of the answer, read by
 * whoever reads the answer and deleted with it, and the card keeps a
 * reference only.
 */
describe("a design block (#Q5989)", () => {
  let w: CardWorld;

  beforeEach(async () => {
    w = await cardWorld();
  });

  afterEach(async () => {
    await w.stop();
  });

  const HTML = "<style>h1{color:var(--primary)}</style><h1>Your cart</h1>";

  const design = (html = HTML, title = "Cart") => ({
    v: 1,
    blocks: [{ type: "design", title, html, height: 320 }],
  });

  const text = (it: { result?: { content?: Array<{ text?: string }> } }) =>
    it.result?.content?.[0]?.text ?? "";

  const answer = async () =>
    (await w.messages()).find((it) => it.agent === "lore")!;

  const pages = () =>
    w.alepha.inject(FileService).fileRepository.findMany({
      where: { bucket: { eq: "chat-attachments" } },
    });

  it("keeps the page in a file the message's readers read, and its reference in the card", async ({
    expect,
  }) => {
    const { token } = await w.mention("@lore show me a cart");
    const shown = await w.mcp(token, "card_show", design());
    expect(shown.result?.isError).not.toBe(true);

    const message = await answer();
    const [stored] = await pages();
    expect(message.cards).toEqual([
      {
        v: 1,
        blocks: [
          { type: "design", title: "Cart", height: 320, file: stored!.id },
        ],
      },
    ]);
    expect(stored).toMatchObject({ mimeType: "text/html" });
    // Drawn by the card, so not listed as an attachment too.
    expect(message.attachments).toEqual([]);
    expect(
      await w.alepha
        .inject(ChatRoomInspectorService)
        .listFiles(w.projectId, w.generalRoomId, w.owner.id),
    ).toEqual({ items: [], hasMore: false });
    // The CLI, MCP and the next bot read this: the title and where it is.
    expect(message.cardsText).toBe(`Mockup "Cart": /api/files/${stored!.id}`);

    const read = await w.alepha
      .inject(ChatMessageController)
      .getChatAttachment.run(
        { params: { projectId: w.projectId, fileId: stored!.id } },
        { user: w.owner },
      );
    expect(Buffer.from(read.data, "base64").toString("utf8")).toBe(HTML);

    // `GET /api/files/:id`, which the page's frame reads.
    const reads = async (id: string) =>
      w.alepha
        .inject(LoreFileAccessProvider)
        .assertReadable(stored!, { id, roles: ["user"] })
        .then(
          () => true,
          () => false,
        );
    const outsider = await w.entities.users.create({ roles: ["user"] });
    expect(await reads(outsider.id)).toBe(false);
    const member = await w.entities.users.create({ roles: ["user"] });
    await createTestMemberByProjectId(w.alepha, w.projectId, member.id);
    expect(await reads(member.id)).toBe(true);
  });

  it("deletes the page with the message", async ({ expect }) => {
    const { token } = await w.mention("@lore show me a cart");
    await w.mcp(token, "card_show", design());
    await w.mcp(token, "card_show", design("<p>b</p>", "Cart, wide"));
    expect(await pages()).toHaveLength(2);
    const message = await answer();
    await w.alepha.inject(ChatMessageController).deleteChatMessage.run(
      {
        params: {
          projectId: w.projectId,
          roomId: w.generalRoomId,
          messageId: message.id,
        },
      },
      { user: w.owner },
    );
    expect(await pages()).toHaveLength(0);
  });

  it("stores no page on an answer deleted while its turn runs", async ({
    expect,
  }) => {
    const { token } = await w.mention("@lore show me a cart");
    const message = await answer();
    await w.alepha.inject(ChatMessageController).deleteChatMessage.run(
      {
        params: {
          projectId: w.projectId,
          roomId: w.generalRoomId,
          messageId: message.id,
        },
      },
      { user: w.owner },
    );
    const refused = await w.mcp(token, "card_show", design());
    expect(refused.result?.isError).toBe(true);
    expect(text(refused)).toContain("No answer of yours is running");
    expect(await pages()).toHaveLength(0);
  });

  it("refuses a page over its cap, naming the rule, and stores nothing", async ({
    expect,
  }) => {
    const { token } = await w.mention("@lore show me a cart");
    const over = await w.mcp(token, "card_show", design("x".repeat(204_801)));
    expect(over.result?.isError).toBe(true);
    expect(text(over)).toContain("204800 bytes at most");
    expect(await pages()).toHaveLength(0);

    // Well over a card's own 16 KB, which is not what bounds it.
    const large = await w.mcp(token, "card_show", design("x".repeat(204_800)));
    expect(large.result?.isError).not.toBe(true);
    expect((await answer()).cards).toHaveLength(1);
  });

  it("is refused on a dashboard tile, whose card has no message to keep a page", async ({
    expect,
  }) => {
    await expect(
      w.alepha.inject(ProjectDashboardController).addProjectDashboardCard.fetch(
        {
          params: { projectId: w.projectId },
          body: {
            metric: "card",
            scope: { kind: "projects", projectIds: [w.projectId] },
            filters: { card: design() },
          },
        },
        { user: w.owner },
      ),
    ).rejects.toThrow("card.blocks[0].type: expected one of text");
  });
});
