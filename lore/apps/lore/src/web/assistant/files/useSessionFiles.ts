import type { ChatMessageResource } from "@lore/chat/schemas";
import { useEffect, useMemo, useRef, useState } from "react";

import { type SessionFileStep, sessionFileSteps } from "./sessionFiles.ts";

export interface SessionFileShown {
  path: string;
  view: "diff" | "file";
  /**
   * The line it is opened at, and which opening this is: the same line asked
   * for again is scrolled to again.
   */
  line?: number;
  seq: number;
}

export interface SessionFiles {
  steps: SessionFileStep[];
  /**
   * The files opened in this session, in the order they were.
   */
  tabs: string[];
  shown?: SessionFileShown;
  /**
   * Opens a file: on its change when the session edited it, unless `view`
   * says otherwise. The pane stops following the bot.
   */
  open: (path: string, at?: { view?: "diff" | "file"; line?: number }) => void;
  setView: (view: "diff" | "file") => void;
  /**
   * Back to the inspector. The tabs stay.
   */
  back: () => void;
  follow: boolean;
  setFollow: (follow: boolean) => void;
}

export interface UseSessionFilesOptions {
  messages: ChatMessageResource[];
  workspace?: string;
  /**
   * The bot is at work, so there is something to follow.
   */
  live: boolean;
  /**
   * The conversation: another one starts with no file open.
   */
  scope?: string;
  /**
   * A file is about to show: the pane must be there.
   */
  onOpen: () => void;
}

/**
 * The most files kept as tabs; the oldest leaves first.
 */
const MAX_TABS = 12;

/**
 * The files a bot session reads and edits, and the ones open beside it
 * (#Q6154). While following, the pane goes to each file as the bot reaches
 * it.
 */
export const useSessionFiles = (
  options: UseSessionFilesOptions,
): SessionFiles => {
  const { messages, workspace, live, scope } = options;
  const steps = useMemo(
    () => sessionFileSteps(messages, workspace),
    [messages, workspace],
  );
  const [state, setState] = useState<{
    scope?: string;
    tabs: string[];
    shown?: SessionFileShown;
    follow: boolean;
  }>({ scope, tabs: [], follow: false });
  // The page outlives a session.
  if (state.scope !== scope) {
    setState({ scope, tabs: [], follow: false });
  }
  const seq = useRef(0);
  const latest = useRef(options);
  latest.current = options;

  const show = (
    path: string,
    at: { view?: "diff" | "file"; line?: number } | undefined,
    follow: boolean,
  ) => {
    seq.current += 1;
    const edited = steps.some((it) => it.kind === "edit" && it.path === path);
    const shown: SessionFileShown = {
      path,
      view: edited ? (at?.view ?? "diff") : "file",
      seq: seq.current,
      ...(at?.line && at.line > 1 ? { line: at.line } : {}),
    };
    setState((current) => ({
      ...current,
      shown,
      follow,
      tabs: current.tabs.includes(path)
        ? current.tabs
        : [...current.tabs, path].slice(-MAX_TABS),
    }));
    latest.current.onOpen();
  };

  const following = state.follow && live;
  const last = steps.at(-1);
  const place = last && `${steps.length}:${last.path}`;
  useEffect(() => {
    if (!following || !last) return;
    show(
      last.path,
      { view: last.kind === "edit" ? "diff" : "file", line: last.line },
      true,
    );
  }, [following, place]);

  return {
    steps,
    tabs: state.tabs,
    ...(state.shown ? { shown: state.shown } : {}),
    open: (path, at) => show(path, at, false),
    setView: (view) =>
      setState((current) => ({
        ...current,
        follow: false,
        ...(current.shown ? { shown: { ...current.shown, view } } : {}),
      })),
    back: () =>
      setState(({ shown: _shown, ...current }) => ({
        ...current,
        follow: false,
      })),
    follow: following,
    setFollow: (follow) => setState((current) => ({ ...current, follow })),
  };
};
