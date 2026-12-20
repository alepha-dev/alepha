import { Button, Input, useToast } from "@alepha/ui";
import { BotAvatar } from "@lore/chat/web";
import type { PromptResource } from "@lore/core/schemas";
import { useRank } from "@lore/core/web";
import type { PromptController } from "@lore/prompts/api";
import { PromptRunDialog } from "@lore/prompts/web";
import { useAction, useClient, useQuery, useQueryClient } from "alepha/react";
import { useI18n } from "alepha/react/i18n";
import { Search, X } from "lucide-react";
import { useMemo, useState } from "react";

import JobPromptLauncherCard from "./JobPromptLauncherCard.tsx";
import { type AssistantAgent, JOB_AGENT_ID } from "./useAssistantAgents.ts";

export interface JobPromptLauncherProps {
  projectId: number;
  projectSlug: string;
  /**
   * The job-mode bot picked (#E240): the launcher lists the prompts it
   * runs, a prompt naming no bot (every custom one included) under `Job`.
   * Absent, `Job`.
   */
  bot?: AssistantAgent;
  onStarted: (roomId: string) => void;
}

/**
 * Empty-state "Run prompt" launcher shown on `/<project>/agents/new` when the
 * built-in `Job` bot is selected (#E236, redesigned in #Q5655). Uses a
 * full-width outer scroll container with safe `my-auto` vertical centering so
 * tall prompt catalogs never clip above `scrollTop = 0`, equal-height cards,
 * quick search filtering, and Custom / Built-in grouping. Shows the prompts
 * of the job-mode bot picked (#E240): `bot` on the prompt, `job` when it
 * names none.
 */
const JobPromptLauncher = (props: JobPromptLauncherProps) => {
  const { tr } = useI18n();
  const { can } = useRank();
  const botHandle = props.bot?.id ?? JOB_AGENT_ID;
  const botName = props.bot?.name ?? tr("assistant.job.title");
  const api = useClient<PromptController>();
  const queries = useQueryClient();
  const toaster = useToast();
  const [selected, setSelected] = useState<PromptResource | undefined>();
  const [searchState, setSearchState] = useState<{
    projectId: number;
    value: string;
  }>({ projectId: props.projectId, value: "" });
  const search =
    searchState.projectId === props.projectId ? searchState.value : "";
  const setSearch = (value: string) =>
    setSearchState({ projectId: props.projectId, value });

  const promptsQuery = useQuery(
    {
      key: ["project-prompts", props.projectId],
      enabled: props.projectId > 0,
      handler: () =>
        api.listPrompts({ params: { projectId: props.projectId } }),
    },
    [api, props.projectId],
  );

  const hostsQuery = useQuery(
    {
      key: ["prompt-hosts", props.projectId],
      enabled: props.projectId > 0 && can("machine:read"),
      handler: () =>
        api.listPromptHosts({ params: { projectId: props.projectId } }),
      onError: () => {},
    },
    [api, props.projectId],
  );

  const runAction = useAction<
    [
      promptName: string,
      body: {
        args: Record<string, string>;
        host?: string;
        agentAccount?: string;
        agent?: string;
        model?: string;
        fix?: boolean;
      },
    ],
    void
  >(
    {
      handler: async (_ctx, promptName, body) => {
        const res = await api.runPrompt({
          params: { projectId: props.projectId, name: promptName },
          body,
        });
        setSelected(undefined);
        queries.invalidate([
          "assistant-conversations",
          props.projectId,
          botHandle,
        ]);
        if (res.roomId) {
          props.onStarted(res.roomId);
          return;
        }
        if (res.queuedBehind) {
          toaster.info(tr("assistant.job.queued"));
        }
      },
    },
    [api, props.projectId, props.onStarted, queries, toaster, tr, botHandle],
  );

  const hosts = hostsQuery.data?.hosts ?? [];
  const agents = hostsQuery.data?.agents ?? [];
  const runnable = useMemo(
    () =>
      (promptsQuery.data?.items ?? []).filter(
        (p) => can(p.permission) && (p.bot ?? JOB_AGENT_ID) === botHandle,
      ),
    [promptsQuery.data?.items, can, botHandle],
  );

  const normalizedQuery = search.trim().toLowerCase();
  const filtered = useMemo(() => {
    if (!normalizedQuery) return runnable;
    return runnable.filter(
      (p) =>
        p.title.toLowerCase().includes(normalizedQuery) ||
        p.description.toLowerCase().includes(normalizedQuery) ||
        p.name.toLowerCase().includes(normalizedQuery),
    );
  }, [runnable, normalizedQuery]);

  const customPrompts = useMemo(
    () => filtered.filter((p) => !p.builtin),
    [filtered],
  );
  const builtinPrompts = useMemo(
    () => filtered.filter((p) => p.builtin),
    [filtered],
  );
  const showGroups = customPrompts.length > 0 && builtinPrompts.length > 0;
  const noHosts = hostsQuery.data !== undefined && hosts.length === 0;
  const showSearch = !noHosts && runnable.length > 1;

  return (
    <div
      data-testid="job-prompt-launcher"
      // oxlint-disable-next-line jsx-a11y/no-noninteractive-tabindex -- a scroll region must take focus for the keyboard to scroll it (WCAG 2.1.1), as PlateLayout's own does
      tabIndex={0}
      className="h-full w-full overflow-y-auto focus:outline-none"
    >
      <div className="mx-auto flex min-h-full w-full max-w-3xl flex-col px-6 py-8 sm:px-8 sm:py-10">
        <div className="my-auto flex w-full flex-col gap-6">
          <div className="flex flex-col items-center gap-3 text-center">
            <BotAvatar
              name={botName}
              builtin={props.bot?.builtin ?? botHandle}
              icon={props.bot?.icon}
              tone={props.bot?.tone}
              className="size-12 rounded-xl"
            />
            <div className="space-y-1">
              <h3
                className="text-lg font-semibold tracking-tight"
                data-testid="job-prompt-launcher-bot"
                data-bot={botHandle}
              >
                {botName}
              </h3>
              <p className="text-muted-foreground max-w-md text-sm">
                {tr("assistant.job.launcherSubtitle")}
              </p>
            </div>
          </div>

          {showSearch && (
            <div className="relative mx-auto w-full max-w-md">
              <Search
                className="text-muted-foreground pointer-events-none absolute top-1/2 left-3 size-4 -translate-y-1/2"
                aria-hidden="true"
              />
              <Input
                type="search"
                data-testid="job-prompt-launcher-search"
                value={search}
                onChange={(event) => setSearch(event.target.value)}
                placeholder={tr("assistant.job.searchPlaceholder")}
                aria-label={tr("assistant.job.searchPlaceholder")}
                className="bg-background pr-8 pl-9 [&::-webkit-search-cancel-button]:appearance-none"
              />
              {search.length > 0 && (
                <button
                  type="button"
                  data-testid="job-prompt-launcher-search-clear"
                  aria-label={tr("assistant.job.clearSearch")}
                  onClick={() => setSearch("")}
                  className="text-muted-foreground hover:text-foreground absolute top-1/2 right-2.5 -translate-y-1/2 rounded p-0.5 transition-colors"
                >
                  <X className="size-3.5" aria-hidden="true" />
                </button>
              )}
            </div>
          )}

          {noHosts ? (
            <p
              data-testid="job-prompt-launcher-no-hosts"
              className="text-muted-foreground text-center text-sm"
            >
              {tr("assistant.job.noHosts")}
            </p>
          ) : runnable.length === 0 && !promptsQuery.loading ? (
            <p
              data-testid="job-prompt-launcher-empty"
              className="text-muted-foreground text-center text-sm"
            >
              {tr("assistant.job.noPrompts")}
            </p>
          ) : filtered.length === 0 && normalizedQuery ? (
            <div
              data-testid="job-prompt-launcher-no-results"
              className="flex flex-col items-center gap-2 py-4 text-center"
            >
              <p className="text-muted-foreground text-sm">
                {tr("assistant.job.noMatches", { args: [search.trim()] })}
              </p>
              <Button
                type="button"
                variant="minimal"
                size="sm"
                onClick={() => setSearch("")}
              >
                {tr("assistant.job.clearSearch")}
              </Button>
            </div>
          ) : (
            <div
              data-testid="job-prompt-launcher-list"
              className="flex w-full flex-col gap-6"
            >
              {showGroups ? (
                <>
                  <section
                    data-testid="job-prompt-launcher-group-custom"
                    className="flex flex-col gap-2.5"
                  >
                    <div className="flex items-center justify-between px-0.5">
                      <h4 className="text-muted-foreground text-xs font-medium tracking-wide uppercase">
                        {tr("assistant.job.group.custom")}
                      </h4>
                      <span className="text-muted-foreground text-xs tabular-nums">
                        {customPrompts.length}
                      </span>
                    </div>
                    <ul className="grid w-full grid-cols-1 gap-2.5 sm:grid-cols-2">
                      {customPrompts.map((prompt) => (
                        <JobPromptLauncherCard
                          key={prompt.name}
                          prompt={prompt}
                          onSelect={setSelected}
                        />
                      ))}
                    </ul>
                  </section>

                  <section
                    data-testid="job-prompt-launcher-group-builtin"
                    className="flex flex-col gap-2.5"
                  >
                    <div className="flex items-center justify-between px-0.5">
                      <h4 className="text-muted-foreground text-xs font-medium tracking-wide uppercase">
                        {tr("assistant.job.group.builtin")}
                      </h4>
                      <span className="text-muted-foreground text-xs tabular-nums">
                        {builtinPrompts.length}
                      </span>
                    </div>
                    <ul className="grid w-full grid-cols-1 gap-2.5 sm:grid-cols-2">
                      {builtinPrompts.map((prompt) => (
                        <JobPromptLauncherCard
                          key={prompt.name}
                          prompt={prompt}
                          onSelect={setSelected}
                        />
                      ))}
                    </ul>
                  </section>
                </>
              ) : (
                <ul className="grid w-full grid-cols-1 gap-2.5 sm:grid-cols-2">
                  {filtered.map((prompt) => (
                    <JobPromptLauncherCard
                      key={prompt.name}
                      prompt={prompt}
                      onSelect={setSelected}
                    />
                  ))}
                </ul>
              )}
            </div>
          )}
        </div>
      </div>

      {selected && (
        <PromptRunDialog
          open={Boolean(selected)}
          onOpenChange={(open) => {
            if (!open) setSelected(undefined);
          }}
          projectId={props.projectId}
          prompt={selected}
          mode="run"
          hosts={hosts}
          agents={agents}
          busy={runAction.loading}
          onSubmit={(body) => void runAction.run(selected.name, body)}
        />
      )}
    </div>
  );
};

export default JobPromptLauncher;
