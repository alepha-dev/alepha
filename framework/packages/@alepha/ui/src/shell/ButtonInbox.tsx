import * as React from "react";

void React;

import type { NotificationInboxController } from "alepha/api/notifications";
import { DateTimeProvider } from "alepha/datetime";
import {
  useAction,
  useClient,
  useInject,
  useQuery,
  useStore,
} from "alepha/react";
import type { TabBadgeOptions } from "alepha/react/head";
import { Bell } from "lucide-react";
import { useRef, useState } from "react";

import { Button } from "../core/Button.tsx";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuGroup,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "../core/DropdownMenu.tsx";
import { Tooltip, TooltipContent, TooltipTrigger } from "../core/Tooltip.tsx";
import { cn } from "../core/utils.ts";
import { inboxUnreadAtom } from "./inboxUnreadAtom.ts";
import { useInboxTabBadge } from "./useInboxTabBadge.ts";

export interface ButtonInboxProps {
  /**
   * Where "See all" goes. `@alepha/ui` cannot know an application's routes,
   * so the destination is the surface's to decide; the footer is hidden when
   * it is absent.
   *
   * ⚠️ It should point at the **unfiltered** list. This dropdown lists
   * messages from every scope, so a footer landing on a filtered view shows
   * fewer rows than the menu it was clicked out of.
   */
  seeAllHref?: string;
  /**
   * How many messages the dropdown lists. Five is the shape the design
   * settled on: enough to recognise what happened, short enough to read
   * without scrolling.
   */
  limit?: number;
  /**
   * Labels, for an application that localises its chrome. Each falls back to
   * its English default.
   *
   * They are this component's own props rather than entries in a shared
   * cluster's `labels` bag, because the surface that mounts the bell is the
   * one that has a translator in hand.
   */
  labels?: {
    /**
     * The trigger's `aria-label` and tooltip. Defaults to `"Notifications"`.
     */
    inbox?: string;
    heading?: string;
    empty?: string;
    markAllRead?: string;
    seeAll?: string;
  };
  variant?: "minimal" | "outlined";
  /**
   * Called with the message's `href` when a row is clicked, after it has
   * been marked read. Defaults to a full navigation, which is correct for an
   * app with no router in scope and wrong for one that has it - so a router
   * app passes its own push.
   */
  onOpen?: (href: string) => void;
  /**
   * Called once the server has marked messages read from this dropdown: after
   * "Mark all read", and after a clicked row was marked read. The bell keeps
   * its own count, but a host showing unread counts elsewhere (per scope, in
   * a sidebar) has no other way to learn they went stale, so it refreshes
   * them here. Not called when a write is refused.
   */
  onRead?: () => void;
  /**
   * Show the unread count on the browser tab too: a `(N) ` title prefix and
   * a badged favicon. On by default; an object customises it.
   *
   * `false` registers nothing, so an app that mounts one `<InboxTabBadge />`
   * at its root (to cover pages without a bell) passes `false` here and the
   * bell never shadows it. A bell with nothing to offer (no inbox module,
   * nobody signed in) registers nothing either.
   */
  tabBadge?: boolean | Omit<TabBadgeOptions, "count">;
}

interface InboxRow {
  id: string;
  title: string;
  href: string;
  createdAt: string;
  readAt?: string;
  scopeLabel?: string;
}

/**
 * The bell: an unread count, and the most recent messages behind it.
 *
 * ## It decides for itself whether it has anything to offer
 *
 * `countInbox.can()` is the gate, and it is a **registry lookup, not a
 * request**: `/api/_links` carries only the actions the server actually
 * registered, and it prunes every `$secure()` one for an anonymous caller.
 * So this renders nothing both when the app has not registered
 * `alepha/api/notifications` and when nobody is signed in, with no 404 fired
 * on every page load. `AccountDialog` gates its five sections the same way.
 *
 * ## ⚠️ The scope chip is a label the message carries, never a parsed scope
 *
 * `scope` is an app-owned opaque string (`project:65`) and this component has
 * no way to turn one into a name - nor should it learn. The message carries
 * `scopeLabel`, written by whoever pushed it and frozen at that moment. Null
 * means no chip.
 */
export const ButtonInbox = (props: ButtonInboxProps) => {
  const api = useClient<NotificationInboxController>();
  const dt = useInject(DateTimeProvider);
  const [unread, setUnread] = useStore(inboxUnreadAtom);
  const [items, setItems] = useState<InboxRow[]>([]);

  const available = api.countInbox.can();
  const limit = props.limit ?? 5;

  useInboxTabBadge({
    ...(typeof props.tabBadge === "object" ? props.tabBadge : {}),
    enabled:
      available &&
      props.tabBadge !== false &&
      (typeof props.tabBadge !== "object" || props.tabBadge.enabled !== false),
  });

  // A fallback, not the primary read: a host whose route loader already seeded
  // the atom has a count before the first paint, 0 included, so the initial
  // mount skips the network call while focus returns still refresh it.
  const seeded = useRef(unread.count !== undefined);
  useQuery<number>(
    {
      key: ["inbox-unread"],
      enabled: available,
      refetchOnFocus: true,
      handler: async ({ signal }) => {
        if (seeded.current) {
          if (!signal.aborted) {
            seeded.current = false;
          }
          return unread.count ?? 0;
        }
        const result = await api.countInbox(
          { query: {} },
          { request: { signal } },
        );
        setUnread({ count: result.unread });
        return result.unread;
      },
      onError: () => {
        // A bell that throws takes the header with it. A count nobody could
        // read is zero, and the badge disappears.
        setUnread({ count: 0 });
      },
    },
    [api, available],
  );

  const load = useAction<[]>(
    {
      handler: async ({ signal }) => {
        if (!available) return;
        const page = await api.listInbox(
          { query: { limit } },
          { request: { signal } },
        );
        setItems(page.items as InboxRow[]);
        setUnread({ count: page.unreadCount });
      },
      onError: () => {
        setItems([]);
      },
    },
    [api, available, limit],
  );

  const markRead = useAction<[InboxRow]>(
    {
      handler: async ({ signal }, row) => {
        await api.markInboxRead(
          { params: { id: row.id } },
          { request: { signal } },
        );
        props.onRead?.();
        // Read the count back rather than decrement the one shown at the
        // click: a live feed may have written a newer total while the
        // request ran (the read's own change frame among them), and a local
        // `count - 1` would overwrite it. Not awaited: opening the message
        // waits on the read, never on the badge.
        void api.countInbox({ query: {} }).then(
          (result) => setUnread({ count: result.unread }),
          () => {
            // The next live frame or focus refresh corrects the badge.
          },
        );
      },
      // Opening the message matters more than recording that it was read.
      onError: () => {},
    },
    [api, props.onRead],
  );

  const open = async (row: InboxRow) => {
    if (!row.readAt) {
      await markRead.run(row);
    }
    // The full navigation follows only a same-origin path or an http(s) URL.
    // The href was written at send time, possibly from a sender's variables,
    // and a `javascript:` one would run on the app's origin.
    if (props.onOpen || isNavigable(row.href)) {
      navigate(props, row.href);
    }
  };

  // Through `useAction`, so a refused write leaves the badge and the rows as
  // they were and reaches `react:action:error` (and a mounted
  // `ActionErrorToaster`) instead of becoming an unhandled rejection.
  const markAllRead = useAction(
    {
      handler: async () => {
        await api.markAllInboxRead({ query: {} });
        setUnread({ count: 0 });
        setItems((current) =>
          current.map((it) => ({ ...it, readAt: it.readAt ?? "read" })),
        );
        props.onRead?.();
      },
    },
    [api, props.onRead],
  );

  if (!available) {
    return null;
  }

  const label = props.labels?.inbox ?? "Notifications";
  const count = unread.count ?? 0;

  return (
    <DropdownMenu onOpenChange={(next) => next && void load.refetch()}>
      <Tooltip>
        <TooltipTrigger
          render={
            <DropdownMenuTrigger
              render={
                <Button
                  variant={props.variant ?? "minimal"}
                  size="icon"
                  aria-label={label}
                  className="relative"
                />
              }
            />
          }
        >
          <Bell className="size-4" />
          {count > 0 && (
            // Filled and in the destructive colour, not a subtle dot: the
            // whole point of the control is that an unread message is not
            // easy to miss.
            <span
              data-testid="inbox-badge"
              className="bg-danger text-danger-foreground absolute -end-0.5 -top-0.5 flex h-4 min-w-4 items-center justify-center rounded-full px-1 text-[10px] leading-none font-medium"
            >
              {count > 99 ? "99+" : count}
            </span>
          )}
        </TooltipTrigger>
        <TooltipContent>{label}</TooltipContent>
      </Tooltip>
      <DropdownMenuContent align="end" className="w-80">
        <DropdownMenuGroup>
          {/*
            The header is chrome, not a row: `bg-muted` under the `--bevel`
            line, the pair `PlateTabBar` and the table header use, closed by
            a border line below. Pulled out over the content's `p-1` so it
            runs edge to edge; the rounded, overflow-clipped popover trims
            its corners. The border replaces the separator that used to sit
            under it, which would have drawn a second line.
          */}
          <DropdownMenuLabel
            data-testid="inbox-header"
            className="text-foreground chrome chrome-closed -mx-1 -mt-1 mb-1 flex items-center justify-between gap-2 px-2.5 py-2"
          >
            <span>{props.labels?.heading ?? "Notifications"}</span>
            {count > 0 && (
              <button
                type="button"
                className="text-muted-foreground hover:text-foreground text-xs font-normal"
                onClick={(event) => {
                  // The menu must not close: marking read is a change to what
                  // is on screen, and the reader is still reading it.
                  event.preventDefault();
                  event.stopPropagation();
                  void markAllRead.run();
                }}
              >
                {props.labels?.markAllRead ?? "Mark all read"}
              </button>
            )}
          </DropdownMenuLabel>
          {items.length === 0 ? (
            <p className="text-muted-foreground px-2 py-6 text-center text-sm">
              {props.labels?.empty ?? "Nothing new"}
            </p>
          ) : (
            items.map((row) => (
              <DropdownMenuItem
                key={row.id}
                className="flex flex-col items-start gap-0.5"
                onClick={() => void open(row)}
              >
                <span className="flex w-full items-center gap-2">
                  {!row.readAt && (
                    <span
                      data-testid="inbox-unread-dot"
                      className="bg-primary size-1.5 shrink-0 rounded-full"
                    />
                  )}
                  <span
                    className={cn(
                      "flex-1 truncate text-sm",
                      !row.readAt && "font-medium",
                    )}
                  >
                    {row.title}
                  </span>
                </span>
                <span className="text-muted-foreground flex w-full items-center gap-2 text-xs">
                  <span>{dt.of(row.createdAt).fromNow()}</span>
                  {row.scopeLabel && (
                    <span className="bg-muted ms-auto rounded px-1.5 py-0.5">
                      {row.scopeLabel}
                    </span>
                  )}
                </span>
              </DropdownMenuItem>
            ))
          )}
          {props.seeAllHref && (
            <>
              <DropdownMenuSeparator />
              <DropdownMenuItem
                onClick={() => navigate(props, props.seeAllHref!)}
                className="justify-center text-sm"
              >
                {props.labels?.seeAll ?? "See all"}
              </DropdownMenuItem>
            </>
          )}
        </DropdownMenuGroup>
      </DropdownMenuContent>
    </DropdownMenu>
  );
};

/**
 * Follow a message's destination.
 *
 * `onOpen` is what a router app passes; without one this is a full
 * navigation, which is correct for a host that has no router in scope.
 * `assign()` rather than writing `location.href`, because the href is not a
 * variable this component owns.
 */
const navigate = (props: ButtonInboxProps, href: string): void => {
  if (props.onOpen) {
    props.onOpen(href);
    return;
  }
  if (typeof window !== "undefined") {
    window.location.assign(href);
  }
};

/**
 * A same-origin path (`/x`, not the protocol-relative `//host` nor `/\host`,
 * which a browser reads the same way) or an http(s) URL.
 */
const isNavigable = (href: string): boolean =>
  /^\/(?![/\\])/.test(href) || /^https?:\/\//i.test(href);
