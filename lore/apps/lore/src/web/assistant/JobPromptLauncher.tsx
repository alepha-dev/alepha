import { useToast } from "@alepha/ui";
import { ChatAgentAvatar } from "@lore/chat/web";
import type { PromptResource } from "@lore/core/schemas";
import { useRank } from "@lore/core/web";
import type { PromptController } from "@lore/prompts/api";
import { PromptRunDialog } from "@lore/prompts/web";
import { useAction, useClient, useQuery, useQueryClient } from "alepha/react";
import { useI18n } from "alepha/react/i18n";
import { Play } from "lucide-react";
import { useState } from "react";

export interface JobPromptLauncherProps {
  projectId: number;
  projectSlug: string;
  onStarted: (roomId: string) => void;
}

/**
 * Empty-state "Run prompt" launcher shown on `/<project>/agents/new` when the
 * built-in `Job` bot is selected (#E236, Review Decision 5). Lists the
 * project's runnable prompts and opens `PromptRunDialog`, navigating directly
 * to the newly created `Job` Agent Session upon start.
 */
const JobPromptLauncher = (props: JobPromptLauncherProps) => {
  const { tr } = useI18n();
  const { can } = useRank();
  const api = useClient<PromptController>();
  const queries = useQueryClient();
  const toaster = useToast();
  const [selected, setSelected] = useState<PromptResource | undefined>();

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
        queries.invalidate(["assistant-conversations", props.projectId, "job"]);
        if (res.roomId) {
          props.onStarted(res.roomId);
          return;
        }
        if (res.queuedBehind) {
          toaster.info(tr("assistant.job.queued"));
        }
      },
    },
    [api, props.projectId, props.onStarted, queries, toaster, tr],
  );

  const hosts = hostsQuery.data?.hosts ?? [];
  const agents = hostsQuery.data?.agents ?? [];
  const runnable = (promptsQuery.data?.items ?? []).filter((p) =>
    can(p.permission),
  );

  return (
    <div
      data-testid="job-prompt-launcher"
      className="mx-auto flex h-full w-full max-w-2xl flex-col items-center justify-center gap-6 overflow-y-auto px-6 py-10"
    >
      <div className="flex flex-col items-center gap-3 text-center">
        <ChatAgentAvatar
          name={tr("assistant.job.title")}
          builtin="job"
          className="size-12 rounded-xl"
        />
        <div className="space-y-1">
          <h3 className="text-base font-semibold">
            {tr("assistant.job.title")}
          </h3>
          <p className="text-muted-foreground max-w-md text-sm">
            {tr("assistant.job.launcherSubtitle")}
          </p>
        </div>
      </div>

      {hostsQuery.data !== undefined && hosts.length === 0 ? (
        <p
          data-testid="job-prompt-launcher-no-hosts"
          className="text-muted-foreground text-sm"
        >
          {tr("assistant.job.noHosts")}
        </p>
      ) : runnable.length === 0 && !promptsQuery.loading ? (
        <p
          data-testid="job-prompt-launcher-empty"
          className="text-muted-foreground text-sm"
        >
          {tr("assistant.job.noPrompts")}
        </p>
      ) : (
        <ul
          data-testid="job-prompt-launcher-list"
          className="grid w-full grid-cols-1 gap-2 sm:grid-cols-2"
        >
          {runnable.map((prompt) => (
            <li key={prompt.name}>
              <button
                type="button"
                data-testid={`job-prompt-option-${prompt.name}`}
                onClick={() => setSelected(prompt)}
                className="bg-card hover:bg-hover-weak border-border flex w-full items-start justify-between gap-3 rounded-lg border px-3.5 py-2.5 text-left transition-colors"
              >
                <div className="min-w-0 flex-1 space-y-0.5">
                  <div className="truncate text-sm font-medium">
                    {prompt.title}
                  </div>
                  {prompt.description && (
                    <p className="text-muted-foreground line-clamp-2 text-xs">
                      {prompt.description}
                    </p>
                  )}
                </div>
                <Play
                  className="text-muted-foreground mt-0.5 size-3.5 shrink-0"
                  aria-hidden="true"
                />
              </button>
            </li>
          ))}
        </ul>
      )}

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
