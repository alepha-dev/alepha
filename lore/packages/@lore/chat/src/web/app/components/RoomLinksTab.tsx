import { Badge, Button } from "@alepha/ui";
import {
  ElementReferenceRegistry,
  formatReference,
  isPlainLeftClick,
  isReferenceKind,
} from "@lore/core/web";
import { useClient, useInfiniteQuery, useInject } from "alepha/react";
import { useI18n } from "alepha/react/i18n";
import { ArrowUpRight } from "lucide-react";
import { useMemo } from "react";

import type { ChatMessageController } from "../../../api/controllers/ChatMessageController.ts";
import type { ChatRoomLinkResource } from "../../../schemas/index.ts";

export interface RoomLinksTabProps {
  projectId: number;
  projectSlug: string;
  roomId: string;
  onOpenReference?: (href: string) => boolean;
}

interface LinksPage {
  items: ChatRoomLinkResource[];
  hasMore: boolean;
}

const PAGE_SIZE = 30;

/**
 * The Links tab of the Chat inspector (#Q5602): every Lore item (`#Q`, `#F`,
 * `#E`, ...) referenced in the room, each once, most recently mentioned first,
 * with its title and state. Clicking follows the reference as a click in a
 * message does, opening read-only beside the conversation via `#Q5583`.
 */
const RoomLinksTab = (props: RoomLinksTabProps) => {
  const { tr } = useI18n();
  const messagesApi = useClient<ChatMessageController>();
  const references = useInject(ElementReferenceRegistry);
  const { projectId, projectSlug, roomId } = props;

  const query = useInfiniteQuery<LinksPage, number>(
    {
      key: ["chat-room-links", projectId, roomId],
      enabled: projectId > 0 && !!roomId,
      handler: (_context, offset) =>
        messagesApi.listChatRoomLinks({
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

  const items = useMemo(() => {
    const seen = new Set<string>();
    const out: ChatRoomLinkResource[] = [];
    for (const page of query.pages) {
      for (const item of page.items) {
        const key = `${item.kind}:${item.shortId}`;
        if (seen.has(key)) continue;
        seen.add(key);
        out.push(item);
      }
    }
    return out;
  }, [query.pages]);

  const kindByName = useMemo(
    () => new Map(references.kinds().map((kind) => [kind.kind, kind])),
    [references],
  );

  const hrefOf = (link: ChatRoomLinkResource): string | undefined => {
    const entry = kindByName.get(link.kind);
    if (!entry || !projectSlug) return undefined;
    return entry.href(projectSlug, {
      number: link.shortId,
      title: link.title,
      ...(link.tag ? { tag: link.tag } : {}),
      ...(link.url ? { url: link.url } : {}),
    });
  };

  if (query.loading && items.length === 0) {
    return (
      <div
        data-testid="chat-room-links-loading"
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
        data-testid="chat-room-links-empty"
        className="text-muted-foreground px-3 py-6 text-center text-xs"
      >
        {tr("chat.room.links.empty")}
      </p>
    );
  }

  return (
    <div className="flex flex-col gap-2 px-2 py-2.5">
      <ul className="flex flex-col gap-0.5" data-testid="chat-room-links">
        {items.map((link) => {
          const refLabel = isReferenceKind(link.kind)
            ? formatReference(link.kind, link.shortId)
            : `#${link.letter}${link.shortId}`;
          const href = hrefOf(link);
          const statusLabel = link.status?.replace(/_/g, " ");

          const content = (
            <>
              <ArrowUpRight
                className="text-muted-foreground mt-0.5 size-3.5 shrink-0"
                aria-hidden="true"
              />
              <span className="flex min-w-0 flex-1 flex-col items-start gap-0.5">
                <span className="text-foreground w-full truncate text-left text-[13px] font-medium">
                  {link.title}
                </span>
                <span className="flex items-center gap-1.5">
                  <span className="text-muted-foreground font-mono text-[11px]">
                    {refLabel}
                  </span>
                  {statusLabel && (
                    <Badge
                      variant="outline"
                      className="h-4 px-1.5 text-[10px] font-normal capitalize"
                    >
                      {statusLabel}
                    </Badge>
                  )}
                </span>
              </span>
            </>
          );

          const isExternal = href ? /^https?:\/\//i.test(href) : false;

          return (
            <li
              key={`${link.kind}:${link.shortId}`}
              data-testid="chat-room-link"
            >
              {href ? (
                isExternal ? (
                  <a
                    href={href}
                    target="_blank"
                    rel="noopener noreferrer"
                    data-testid={`chat-room-link-${link.letter}${link.shortId}`}
                    className="hover:bg-hover-weak flex w-full items-start justify-start gap-2 rounded-md px-2 py-1.5 text-sm transition-colors"
                  >
                    {content}
                  </a>
                ) : (
                  <Button
                    variant="minimal"
                    size="sm"
                    href={href}
                    data-testid={`chat-room-link-${link.letter}${link.shortId}`}
                    className="h-auto w-full items-start justify-start gap-2 px-2 py-1.5"
                    onClick={(event) => {
                      if (
                        isPlainLeftClick(event) &&
                        props.onOpenReference?.(href)
                      ) {
                        event.preventDefault();
                      }
                    }}
                  >
                    {content}
                  </Button>
                )
              ) : (
                <div
                  data-testid={`chat-room-link-${link.letter}${link.shortId}`}
                  className="text-muted-foreground flex w-full items-start gap-2 px-2 py-1.5"
                >
                  {content}
                </div>
              )}
            </li>
          );
        })}
      </ul>

      {query.hasMore && (
        <Button
          type="button"
          variant="minimal"
          size="sm"
          data-testid="chat-room-links-more"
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

export default RoomLinksTab;
