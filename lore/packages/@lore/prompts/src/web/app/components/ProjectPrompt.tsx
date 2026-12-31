import { Button } from "@alepha/ui";
import { DetailLayout, type DetailTab, useDetailTab } from "@alepha/ui/shell";
import type { HostJobController } from "@lore/core/api";
import type { PromptResource } from "@lore/core/schemas";
import { currentProjectAtom, usePageCrumb, useRank } from "@lore/core/web";
import {
  useAction,
  useClient,
  useQuery,
  useQueryClient,
  useStore,
} from "alepha/react";
import { useI18n } from "alepha/react/i18n";
import { useRouter } from "alepha/react/router";
import { Copy, Pencil, Play, Sparkles } from "lucide-react";
import { useState } from "react";

import type { PromptController } from "../../../api/controllers/PromptController.ts";
import ProjectPromptAside from "./ProjectPromptAside.tsx";
import ProjectPromptRules from "./ProjectPromptRules.tsx";
import ProjectPromptSettings from "./ProjectPromptSettings.tsx";
import {
  PROMPT_HOSTS_STALE_TIME,
  PROMPT_LIST_STALE_TIME,
} from "./promptQueryOptions.ts";
import PromptEditorDialog from "./run/PromptEditorDialog.tsx";
import PromptRunDialog from "./run/PromptRunDialog.tsx";
import { usePromptActions } from "./run/usePromptActions.ts";
import PromptJobsTable from "./settings/PromptJobsTable.tsx";

export interface ProjectPromptProps {
  name: string;
}

type TabKey = "text" | "jobs" | "settings";

type Open =
  | { kind: "copy" | "run" }
  | { kind: "editor"; mode: "duplicate" | "edit" };

/**
 * One prompt on its own page (#Q4326), on the detail shell a job uses: its
 * properties in the aside, and three tabs kept in the URL (#Q4355): Prompt,
 * its words and the rules folio it links (#Q6672); Jobs (`machine:read`), the prompt jobs table on this prompt alone;
 * Settings (`prompt:manage`), its pins and its source, each saved on change
 * (#Q4409, #Q4580), and its trigger in place (#Q4581). The toolbar keeps the
 * actions: Copy, Run with a ready Agent host, and for `prompt:manage`
 * Duplicate, and Edit on a custom prompt. Read from the project's prompt list, the one key every
 * prompt write refreshes.
 */
const ProjectPrompt = (props: ProjectPromptProps) => {
  const { tr } = useI18n();
  const { can } = useRank();
  const api = useClient<PromptController>();
  const jobsApi = useClient<HostJobController>();
  // Core's own pages; typed for them from here.
  const router = useRouter<any>();
  const queries = useQueryClient();
  const [project] = useStore(currentProjectAtom);
  const [open, setOpen] = useState<Open | undefined>();
  const [asked, setTab] = useDetailTab<TabKey>("text");
  const projectId = project?.id;
  const slug = project?.slug ?? String(projectId ?? "");
  const manage = can("prompt:manage");
  const key = ["project-prompts", projectId];
  const { copy, run } = usePromptActions(projectId, slug);

  const list = useQuery(
    {
      enabled: projectId !== undefined,
      key,
      staleTime: PROMPT_LIST_STALE_TIME,
      handler: () =>
        api.listPrompts({ params: { projectId: projectId as number } }),
      keepPreviousData: true,
    },
    [api, projectId],
  );
  const hosts = useQuery(
    {
      enabled: projectId !== undefined && can("machine:read"),
      key: ["prompt-hosts", projectId],
      staleTime: PROMPT_HOSTS_STALE_TIME,
      handler: () =>
        api.listPromptHosts({ params: { projectId: projectId as number } }),
      onError: () => {},
    },
    [api, projectId],
  );
  const prompt = list.data?.items.find((it) => it.name === props.name);
  // The trail ends with the prompt itself (#Q4536): "Alepha › Prompts ›
  // Work on loose quests", in the breadcrumb and the tab's title.
  usePageCrumb(
    "projectPrompt",
    prompt ? prompt.title || prompt.name : undefined,
  );
  const last = useQuery(
    {
      enabled: !!prompt?.lastJobId && can("machine:read"),
      key: ["project-job", prompt?.lastJobId],
      handler: () =>
        jobsApi.getJob({ params: { jobId: prompt?.lastJobId as string } }),
      onError: () => {},
    },
    [jobsApi, prompt?.lastJobId],
  );
  const tabs: DetailTab[] = [
    { value: "text", label: tr("prompts.tab.text") },
    ...(can("machine:read")
      ? [{ value: "jobs", label: tr("prompts.tab.jobs") }]
      : []),
    ...(manage
      ? [{ value: "settings", label: tr("prompts.tab.settings") }]
      : []),
  ];
  // A tab the member may not see, or a stale `?tab=`, opens the words.
  const tab: TabKey = tabs.some((it) => it.value === asked) ? asked : "text";

  // The list never carries the rules' text (#Q6672): a prompt that links a
  // folio is read alone, under the key every prompt write refreshes. No
  // stale time: the folio is edited on another page.
  const one = useQuery(
    {
      enabled: projectId !== undefined && !!prompt?.rules && tab === "text",
      key: [...key, "one", props.name],
      handler: () =>
        api.getPrompt({
          params: { projectId: projectId as number, name: props.name },
        }),
      onError: () => {},
    },
    [api, projectId, props.name, !!prompt?.rules, tab === "text"],
  );
  const ready = (hosts.data?.hosts ?? []).length > 0;
  const refresh = () => queries.invalidate(key);
  const update = useAction<
    [
      body: {
        enabled?: boolean;
        pins?: string[];
        source?: PromptResource["source"];
        host?: string | null;
        agentAccount?: string | null;
        agent?: string | null;
        model?: string | null;
        chatAgent?: string | null;
        chatSkill?: boolean;
        rules?: string | null;
      },
    ],
    void
  >(
    {
      handler: async (_context, body) => {
        if (projectId === undefined || !prompt) return;
        await api.updatePrompt({
          params: { projectId, name: prompt.name },
          body,
        });
      },
      invalidates: [key],
    },
    [api, projectId, prompt?.name],
  );

  const busy = copy.loading || run.loading || update.loading;
  const startCopy = (row: PromptResource) => {
    if (row.args.every((arg) => arg.type === "member" || arg.optional)) {
      void copy.run(row.name, {});
      return;
    }
    setOpen({ kind: "copy" });
  };

  const action = (
    label: string,
    Icon: typeof Copy,
    onClick: () => void,
    testId?: string,
  ) => (
    <Button
      key={label}
      variant="outlined"
      size="lg"
      disabled={busy}
      onClick={onClick}
      {...(testId ? { "data-testid": testId } : {})}
    >
      <Icon className="size-4" />
      {label}
    </Button>
  );
  const actions = prompt && (
    <>
      {action(
        tr("prompts.copy"),
        Copy,
        () => startCopy(prompt),
        "prompt-page-copy",
      )}
      {ready &&
        can(prompt.permission) &&
        action(
          tr("prompts.run"),
          Play,
          () => setOpen({ kind: "run" }),
          "prompt-page-run",
        )}
      {manage &&
        action(
          tr("prompts.duplicate"),
          Sparkles,
          () => setOpen({ kind: "editor", mode: "duplicate" }),
          "prompt-page-duplicate",
        )}
      {manage &&
        !prompt.builtin &&
        action(
          tr("prompts.edit"),
          Pencil,
          () => setOpen({ kind: "editor", mode: "edit" }),
          "prompt-page-edit",
        )}
    </>
  );

  return (
    <div className="flex h-full min-h-0 flex-col" data-testid="project-prompt">
      <DetailLayout
        loading={!list.data && list.loading}
        {...(list.data && !prompt
          ? {
              notFound: {
                message: tr("prompts.notFound", { args: [props.name] }),
                backLabel: tr("prompts.title"),
                onBack: () =>
                  void router.push("projectSettingsPrompts", {
                    params: { projectSlug: slug },
                  }),
              },
            }
          : {})}
        aside={
          prompt && (
            <ProjectPromptAside
              prompt={prompt}
              projectSlug={slug}
              pages={list.data?.pages ?? []}
              {...(last.data?.status ? { lastStatus: last.data.status } : {})}
            />
          )
        }
        tabs={tabs}
        tab={tab}
        onTabChange={(next) => setTab(next as TabKey)}
        actions={actions}
      >
        {prompt && tab === "jobs" && (
          <PromptJobsTable className="min-h-0 flex-1" prompt={prompt.name} />
        )}
        {prompt && projectId !== undefined && tab === "settings" && (
          <ProjectPromptSettings
            prompt={prompt}
            pages={list.data?.pages ?? []}
            busy={busy}
            onPins={async (pins) => (await update.run({ pins })).ok}
            projectId={projectId}
            onTriggerSaved={refresh}
            onSwitch={(enabled) => void update.run({ enabled })}
            onSource={async (source) => (await update.run({ source })).ok}
            onWhere={async (where) => (await update.run(where)).ok}
            onChatAgent={async (chatAgent) =>
              (await update.run({ chatAgent })).ok
            }
            onChatSkill={(chatSkill) => void update.run({ chatSkill })}
            onRules={async (rules) => (await update.run({ rules })).ok}
          />
        )}
        {prompt && tab === "text" && (
          <div
            className="min-h-0 flex-1 overflow-auto"
            role="region"
            aria-label={prompt.title}
            // oxlint-disable-next-line jsx-a11y/no-noninteractive-tabindex -- a scroll region must take focus for the keyboard to scroll it (WCAG 2.1.1)
            tabIndex={0}
          >
            <pre
              className="p-4 font-mono text-xs break-words whitespace-pre-wrap"
              data-testid="prompt-page-text"
            >
              {prompt.text}
            </pre>
            {prompt.rules && (
              <ProjectPromptRules
                rules={one.data?.rules ?? prompt.rules}
                projectSlug={slug}
              />
            )}
          </div>
        )}
      </DetailLayout>
      {projectId !== undefined &&
        prompt &&
        (open?.kind === "copy" || open?.kind === "run") && (
          <PromptRunDialog
            open
            onOpenChange={(next) => !next && setOpen(undefined)}
            projectId={projectId}
            prompt={prompt}
            mode={open.kind}
            hosts={hosts.data?.hosts}
            agents={hosts.data?.agents}
            busy={busy}
            onSubmit={async (body) => {
              if (open.kind === "copy") {
                const done = await copy.run(prompt.name, body.args);
                if (done.ok && done.value) setOpen(undefined);
              } else {
                const done = await run.run(prompt.name, body);
                if (done.ok) setOpen(undefined);
              }
            }}
          />
        )}
      {projectId !== undefined && prompt && open?.kind === "editor" && (
        <PromptEditorDialog
          open
          onOpenChange={(next) => !next && setOpen(undefined)}
          projectId={projectId}
          mode={open.mode}
          prompt={prompt}
          onSaved={(row) => {
            refresh();
            // A duplicate is a new prompt: open its page.
            if (open.mode === "duplicate")
              void router.push("projectPrompt", {
                params: { projectSlug: slug, name: row.name },
              });
          }}
        />
      )}
    </div>
  );
};

export default ProjectPrompt;
