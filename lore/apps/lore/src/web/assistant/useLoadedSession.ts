import { useRouterState } from "alepha/react/router";
import { useLayoutEffect, useRef, useState } from "react";

/**
 * What outlives the sidebar: on a phone it is a sheet, unmounted as a row is
 * clicked and mounted again on the same page.
 */
const SEEN: { url?: URL; clicked?: string } = {};

export interface LoadedSession {
  /**
   * The session just loaded, until {@link LoadedSession.settle}.
   */
  id?: string;
  /**
   * Its group was unfolded, or the member folds on their own.
   */
  settle: () => void;
}

/**
 * The session of the URL when it was loaded (#Q6855): by its URL, a reload or
 * a link elsewhere. Not one clicked in the sidebar
 * ({@link markSessionClicked}), nor one just started from New session.
 */
export const useLoadedSession = (
  currentConversationId: string | undefined,
): LoadedSession => {
  const state = useRouterState();
  const url = state.url;
  const routeName = state.name;
  const urlId =
    routeName === "projectAgentConversation"
      ? (state.params.conversationId as string | undefined)
      : undefined;
  const [id, setId] = useState<string>();
  const beforeRef = useRef<{ routeName?: string; urlId?: string }>({});
  const currentRef = useRef(currentConversationId);
  currentRef.current = currentConversationId;

  useLayoutEffect(() => {
    const before = beforeRef.current;
    beforeRef.current = { routeName, urlId };
    const seen = SEEN.url === url;
    SEEN.url = url;
    if (seen || urlId === before.urlId) return;
    const clicked = SEEN.clicked === urlId;
    SEEN.clicked = undefined;
    // New opens the session it starts, then says so in the URL.
    const started =
      before.routeName === "projectAgentNew" && currentRef.current === urlId;
    setId(clicked || started ? undefined : urlId);
  }, [url, routeName, urlId]);

  return { id: id === urlId ? id : undefined, settle: () => setId(undefined) };
};

/**
 * The member opens this session from its row, whose group stays as it is.
 */
export const markSessionClicked = (id: string | undefined): void => {
  SEEN.clicked = id;
};

/**
 * Forgets what was seen (for specs).
 */
export const clearLoadedSession = (): void => {
  SEEN.url = undefined;
  SEEN.clicked = undefined;
};
