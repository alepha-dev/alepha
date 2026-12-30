import type { RowActionEntry } from "@alepha/ui/table";
import {
  type PinnedPromptItem,
  type PinnedPromptRun,
  currentProjectAtom,
  useRank,
} from "@lore/core/web";
import { useClient, useQuery, useStore } from "alepha/react";
import { useI18n } from "alepha/react/i18n";
import { Copy, Play, SquareTerminal } from "lucide-react";
import { type ReactNode, useState } from "react";

import type { PromptController } from "../../../../api/controllers/PromptController.ts";
import type { PromptTitle } from "../../../../api/schemas/promptTitleSchema.ts";
import {
  PROMPT_HOSTS_STALE_TIME,
  PROMPT_LIST_STALE_TIME,
} from "../promptQueryOptions.ts";
import PromptRunDialog from "../run/PromptRunDialog.tsx";
import { usePromptActions } from "../run/usePromptActions.ts";

export interface UsePromptPinsOptions {
  /**
   * Off: nothing is read. The spotlight reads only while it is open.
   */
  enabled?: boolean;
}

/**
 * The project's prompts as the pages offer them (#Q4284): which are pinned
 * on a page, with the page's or the row's item filled in, and the Copy and
 * Run that open the Prompts tab's own dialog (#Q4280).
 *
 * - An item fills the prompt's arg of its type. A prompt whose arg does not
 *   accept the item's status is not offered on that item; from the
 *   spotlight it is, and the dialog asks for the item instead.
 * - Copy with nothing left to ask copies at once; otherwise the dialog asks
 *   each missing arg in a select. A member arg left out is the caller.
 * - Run is offered with the prompt's permission, and is disabled, with its
 *   reason, while the project has no ready Agent host (#Q4351): a submenu
 *   holding a lone Copy read as broken.
 *
 * The read shares the Prompts tab's key, so a pin set there shows here.
 * The caller renders `dialog`.
 *
 * What fills core's `usePinnedPrompts` (`PinnedPromptsSlot`, #E175).
 */
export const usePromptPins = (options: UsePromptPinsOptions = {}) => {
  const { tr } = useI18n();
  const { can } = useRank();
  const api = useClient<PromptController>();
  const [project] = useStore(currentProjectAtom);
  const projectId = project?.id;
  const slug = project?.slug ?? String(projectId ?? "");
  const enabled = (options.enabled ?? true) && projectId !== undefined;
  const { copy, run } = usePromptActions(projectId, slug);
  const [open, setOpen] = useState<
    | {
        prompt: PromptTitle;
        mode: "copy" | "run";
        given: Record<string, string>;
      }
    | undefined
  >();

  const list = useQuery(
    {
      enabled,
      key: ["project-prompts", projectId, "titles"],
      staleTime: PROMPT_LIST_STALE_TIME,
      handler: () =>
        api.listPromptTitles({ params: { projectId: projectId as number } }),
      onError: () => {},
    },
    [api, projectId],
  );
  const hosts = useQuery(
    {
      enabled: enabled && can("machine:read"),
      key: ["prompt-hosts", projectId],
      staleTime: PROMPT_HOSTS_STALE_TIME,
      handler: () =>
        api.listPromptHosts({ params: { projectId: projectId as number } }),
      onError: () => {},
    },
    [api, projectId],
  );
  const ready = (hosts.data?.hosts ?? []).length > 0;
  const prompts = list.data?.items ?? [];

  /**
   * Whether the item may fill the prompt: when checked for a pinned page,
   * any status filter the prompt declares for that page must include the
   * item's status (#Q5401); otherwise (and in addition) its arg of that type
   * accepts the item's status, or the prompt has no such arg.
   */
  const fits = (
    prompt: PromptTitle,
    item?: PinnedPromptItem,
    page?: string,
  ) => {
    const statuses = page ? prompt.pinStatuses?.[page] : undefined;
    if (statuses?.length) {
      if (!item?.status || !statuses.includes(item.status)) return false;
    }
    if (!item) return true;
    const arg = prompt.args.find((it) => it.type === item.type);
    if (!arg?.accepts?.length || !item.status) return true;
    return arg.accepts.includes(item.status);
  };

  const givenOf = (
    prompt: PromptTitle,
    item?: PinnedPromptItem,
  ): Record<string, string> => {
    if (!item || !fits(prompt, item)) return {};
    const arg = prompt.args.find((it) => it.type === item.type);
    return arg ? { [arg.name]: item.value } : {};
  };

  const pinned = (page: string, item?: PinnedPromptItem) =>
    prompts.filter((it) => it.pins.includes(page) && fits(it, item, page));

  /**
   * Whether the member may run the prompt at all: a permission, so a Run
   * they may not use is not listed. A missing host is not that: Run is
   * listed, and `runDisabled` says it cannot start yet.
   */
  const mayRun = (prompt: PromptTitle) => can(prompt.permission);
  /**
   * Why Run cannot start, for a listed Run: undefined when it can. A
   * per-prompt item blocker (such as an epic waiting on a predecessor,
   * #Q5411), then one for every prompt taking the item (an unfinished
   * release, #Q6101), takes precedence over the generic no-host hint.
   */
  const runBlocked = (
    prompt?: PromptTitle,
    item?: PinnedPromptItem,
  ): string | undefined =>
    (prompt && item?.blockedPrompts?.[prompt.name]) ||
    (prompt?.args.some((it) => it.type === item?.type)
      ? item?.blocked
      : undefined) ||
    (ready ? undefined : tr("prompts.pinned.noHost"));

  const canRun = (prompt: PromptTitle, item?: PinnedPromptItem) =>
    mayRun(prompt) && !runBlocked(prompt, item);

  const start = (
    prompt: PromptTitle,
    mode: "copy" | "run",
    item?: PinnedPromptItem,
  ) => {
    const given = givenOf(prompt, item);
    const missing = prompt.args.filter(
      (arg) => !given[arg.name] && arg.type !== "member" && !arg.optional,
    );
    if (mode === "copy" && missing.length === 0) {
      void copy.run(prompt.name, given);
      return;
    }
    setOpen({ prompt, mode, given });
  };

  /**
   * A row's Prompts group: what is pinned on its item's view, the
   * row's item filled in. Empty when it has nothing to offer.
   */
  const rowGroup = <T,>(
    viewPage: string,
    item: PinnedPromptItem,
  ): RowActionEntry<T>[] => {
    const entries = pinned(viewPage, item);
    if (entries.length === 0) return [];
    return [
      {
        icon: SquareTerminal,
        label: tr("prompts.pinned.menu"),
        // One submenu per prompt, holding its Copy and Run (#Q4321).
        children: entries.map((prompt) => ({
          label: prompt.title,
          children: [
            {
              icon: Copy,
              label: tr("prompts.pinned.copy"),
              onClick: () => start(prompt, "copy", item),
            },
            ...(mayRun(prompt)
              ? [
                  {
                    icon: Play,
                    label: tr("prompts.pinned.run"),
                    disabled: () => !canRun(prompt, item),
                    hint: () => runBlocked(prompt, item),
                    onClick: () => start(prompt, "run", item),
                  },
                ]
              : []),
          ],
        })),
      },
    ];
  };

  const runs = (viewPage: string, item: PinnedPromptItem): PinnedPromptRun[] =>
    pinned(viewPage, item)
      .filter(mayRun)
      .map((prompt) => {
        const blocked = runBlocked(prompt, item);
        return {
          key: prompt.name,
          title: prompt.title,
          ...(blocked ? { blocked } : {}),
          run: () => start(prompt, "run", item),
        };
      });

  const dialog: ReactNode =
    projectId !== undefined && open ? (
      <PromptRunDialog
        open
        onOpenChange={(next) => !next && setOpen(undefined)}
        projectId={projectId}
        prompt={open.prompt}
        mode={open.mode}
        given={open.given}
        hosts={hosts.data?.hosts}
        agents={hosts.data?.agents}
        busy={copy.loading || run.loading}
        onSubmit={async (body) => {
          if (open.mode === "copy") {
            const done = await copy.run(open.prompt.name, body.args);
            if (done.ok && done.value) setOpen(undefined);
          } else {
            const done = await run.run(open.prompt.name, body);
            if (done.ok) setOpen(undefined);
          }
        }}
      />
    ) : null;

  return {
    prompts,
    pinned,
    canRun,
    mayRun,
    runBlocked,
    start,
    rowGroup,
    runs,
    dialog,
    slug,
    manage: can("prompt:manage"),
  };
};
