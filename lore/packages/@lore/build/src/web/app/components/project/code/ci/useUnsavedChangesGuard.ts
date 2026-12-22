import { useDialog } from "@alepha/ui";
import { useEvents } from "alepha/react";
import { useI18n } from "alepha/react/i18n";
import { useRouter } from "alepha/react/router";
import { useEffect, useRef } from "react";

export interface UnsavedChangesGuard {
  /**
   * Let the next navigation through without asking: the values were just
   * saved, or the reader already said to drop them.
   */
  release: () => void;
  /**
   * Ask before unsaved values are dropped. Resolves `true` when there are none
   * or the reader accepts.
   */
  confirm: () => Promise<boolean>;
}

/**
 * Asks before unsaved values are lost (#Q6129): on a link, a tab of the page,
 * Back, and, through the browser's own prompt, on a reload or a closed tab.
 *
 * The router awaits `react:transition:begin` before it renders the next page,
 * and drops a navigation a newer one replaced. So refusing to leave navigates
 * to the page already on screen, which keeps its state.
 */
export const useUnsavedChangesGuard = (
  isUnsaved: () => boolean,
): UnsavedChangesGuard => {
  const { tr } = useI18n();
  const dialog = useDialog();
  const router = useRouter<any>();
  const released = useRef(false);
  // The question on screen, shared by every navigation started while it is
  // open, and how many navigations came: only the newest one acts on a "stay".
  const asking = useRef<Promise<boolean>>(undefined);
  const attempts = useRef(0);
  const unsaved = useRef(isUnsaved);
  unsaved.current = isUnsaved;

  const confirm = async () =>
    !unsaved.current() ||
    (await dialog.confirm({
      title: tr("code.ci.editor.unsavedTitle"),
      description: tr("code.ci.editor.unsavedDescription"),
      confirmLabel: tr("code.ci.editor.unsavedLeave"),
      cancelLabel: tr("code.ci.editor.unsavedStay"),
      destructive: true,
    }));

  useEvents(
    {
      "react:transition:begin": async ({ previous, state }) => {
        if (released.current || state.url.pathname === previous.url.pathname) {
          return;
        }
        if (!asking.current && !unsaved.current()) return;
        const attempt = ++attempts.current;
        asking.current ??= confirm().finally(() => {
          asking.current = undefined;
        });
        if (await asking.current) {
          released.current = true;
          return;
        }
        // Saved while the question was open: the page is already left.
        if (released.current || attempt !== attempts.current) return;
        // Back has already moved the address bar to the entry before this
        // page: pushing puts this page's own entry back after it. A link has
        // not moved it yet, so nothing is added.
        const moved = window.location.pathname !== previous.url.pathname;
        void router.push(previous.url.pathname + previous.url.search, {
          replace: !moved,
        });
      },
    },
    [],
  );

  useEffect(() => {
    const onBeforeUnload = (event: BeforeUnloadEvent) => {
      if (!released.current && unsaved.current()) event.preventDefault();
    };
    window.addEventListener("beforeunload", onBeforeUnload);
    return () => window.removeEventListener("beforeunload", onBeforeUnload);
  }, []);

  return {
    release: () => {
      released.current = true;
    },
    confirm,
  };
};
