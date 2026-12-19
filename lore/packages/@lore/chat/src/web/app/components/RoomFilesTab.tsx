import { Button } from "@alepha/ui";
import { displayName, type ProjectUser } from "@lore/core/web";
import { ClientOnly, useClient, useInfiniteQuery } from "alepha/react";
import { useI18n } from "alepha/react/i18n";
import {
  ExternalLink,
  File as FileIcon,
  Image as ImageIcon,
} from "lucide-react";
import { useMemo } from "react";

import type { ChatMessageController } from "../../../api/controllers/ChatMessageController.ts";
import type { ChatRoomFileResource } from "../../../schemas/index.ts";

export interface RoomFilesTabProps {
  projectId: number;
  roomId: string;
  users: ProjectUser[];
  agentLabels?: Record<string, string>;
  onJumpToMessage?: (messageId: string) => void;
}

interface FilesPage {
  items: ChatRoomFileResource[];
  hasMore: boolean;
}

const PAGE_SIZE = 30;

/**
 * The Files tab of the Chat inspector (#Q5602): every attachment shared in
 * the room, newest first, paged on the server and loaded only once this tab
 * is shown. Clicking a row scrolls the conversation to its message; the
 * trailing link opens `/api/files/:id` (enforced by `ChatFileAccess`).
 */
const RoomFilesTab = (props: RoomFilesTabProps) => {
  const { tr, l } = useI18n();
  const messagesApi = useClient<ChatMessageController>();
  const { projectId, roomId } = props;

  const query = useInfiniteQuery<FilesPage, number>(
    {
      key: ["chat-room-files", projectId, roomId],
      enabled: projectId > 0 && !!roomId,
      handler: (_context, offset) =>
        messagesApi.listChatRoomFiles({
          params: { projectId, roomId },
          query: { offset, limit: PAGE_SIZE },
        }),
      initialPageParam: 0,
      getNextPageParam: (last, pages) =>
        last.hasMore
          ? pages.reduce((sum, page) => sum + page.items.length, 0)
          : undefined,
      onError: () => {},
    },
    [messagesApi, projectId, roomId],
  );

  const userById = useMemo(
    () => new Map(props.users.map((user) => [user.id, user])),
    [props.users],
  );

  const items = useMemo(() => {
    const seen = new Set<string>();
    const out: ChatRoomFileResource[] = [];
    for (const page of query.pages) {
      for (const item of page.items) {
        const key = `${item.messageId}:${item.id}`;
        if (seen.has(key)) continue;
        seen.add(key);
        out.push(item);
      }
    }
    return out;
  }, [query.pages]);

  const authorOf = (file: ChatRoomFileResource): string =>
    file.agentName ||
    (file.agent && (props.agentLabels?.[file.agent] ?? file.agent)) ||
    (file.authorId
      ? displayName(
          userById.get(file.authorId),
          tr("chat.message.removedMember"),
        )
      : tr("chat.message.removedMember"));

  if (query.loading && items.length === 0) {
    return (
      <div
        data-testid="chat-room-files-loading"
        className="flex flex-col gap-2 px-3 py-3"
      >
        <div className="bg-hover-weak h-9 animate-pulse rounded-md" />
        <div className="bg-hover-weak h-9 animate-pulse rounded-md" />
      </div>
    );
  }

  if (items.length === 0) {
    return (
      <p
        data-testid="chat-room-files-empty"
        className="text-muted-foreground px-3 py-6 text-center text-xs"
      >
        {tr("chat.room.files.empty")}
      </p>
    );
  }

  return (
    <div className="flex flex-col gap-2 px-2 py-2.5">
      <ul className="flex flex-col gap-0.5" data-testid="chat-room-files">
        {items.map((file) => {
          const isImage = file.mimeType.startsWith("image/");
          const Icon = isImage ? ImageIcon : FileIcon;
          const utcDate = `${l(file.createdAt, { date: "lll", timezone: "UTC" })} UTC`;
          const localDate = l(file.createdAt, { date: "lll" });

          return (
            <li
              key={`${file.messageId}:${file.id}`}
              data-testid="chat-room-file"
              className="hover:bg-hover-weak group flex items-center gap-1 rounded-md transition-colors"
            >
              <button
                type="button"
                data-testid={`chat-room-file-jump-${file.id}`}
                onClick={() => props.onJumpToMessage?.(file.messageId)}
                className="flex min-w-0 flex-1 items-start gap-2.5 rounded-md px-2 py-1.5 text-left"
              >
                <Icon
                  className="text-muted-foreground mt-0.5 size-3.5 shrink-0"
                  aria-hidden="true"
                />
                <span className="flex min-w-0 flex-1 flex-col gap-0.5">
                  <span className="text-foreground truncate text-[13px] font-medium">
                    {file.name}
                  </span>
                  <span className="text-muted-foreground flex items-center gap-1 truncate text-[11px]">
                    <span className="truncate">{authorOf(file)}</span>
                    <span aria-hidden="true">·</span>
                    <ClientOnly
                      fallback={<span className="shrink-0">{utcDate}</span>}
                    >
                      <span className="shrink-0">{localDate}</span>
                    </ClientOnly>
                  </span>
                </span>
              </button>
              <a
                href={file.url}
                target="_blank"
                rel="noopener noreferrer"
                aria-label={tr("chat.room.files.open")}
                title={tr("chat.room.files.open")}
                data-testid={`chat-room-file-open-${file.id}`}
                className="text-muted-foreground hover:text-foreground me-1 flex size-7 shrink-0 items-center justify-center rounded-md opacity-70 transition-opacity group-hover:opacity-100"
              >
                <ExternalLink className="size-3.5" aria-hidden="true" />
              </a>
            </li>
          );
        })}
      </ul>

      {query.hasMore && (
        <Button
          type="button"
          variant="minimal"
          size="sm"
          data-testid="chat-room-files-more"
          loading={query.loadingMore}
          onClick={() => void query.loadMore()}
          className="mx-1"
        >
          {tr("chat.room.loadMore")}
        </Button>
      )}
    </div>
  );
};

export default RoomFilesTab;
