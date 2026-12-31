import type { AgentTextRunDialogProps as AgentTextRunSlotProps } from "@lore/core/web";
import { useAction, useClient, useQuery } from "alepha/react";
import { useI18n } from "alepha/react/i18n";
import { useRouter } from "alepha/react/router";

import type { AgentRunController } from "../../../../api/controllers/AgentRunController.ts";
import type { PromptController } from "../../../../api/controllers/PromptController.ts";
import { AUTO_HOST } from "./agentRunOptions.ts";
import PromptRunDialog from "./PromptRunDialog.tsx";

/**
 * What core's slot hands the dialog: the project, a title and the words.
 */
export type AgentTextRunDialogProps = AgentTextRunSlotProps;

/**
 * What fills core's `AgentTextRunSlot` (#Q5854): words that are no saved
 * prompt (a machine's alerts) run as a free-text agent job (#Q4674), on the
 * Agent host, account and model picked in the Run dialog every prompt uses,
 * which opens on the project's defaults. Once started, it opens the job's
 * session, or its page when the job has no room.
 */
const AgentTextRunDialog = (props: AgentTextRunDialogProps) => {
  const { tr } = useI18n();
  const prompts = useClient<PromptController>();
  const agentRuns = useClient<AgentRunController>();
  // Page names other routers declare: the session is the app's, the job
  // page Prompts' own router's, read loosely like every cross-router push.
  const router = useRouter<any>();

  const hostsQuery = useQuery(
    {
      key: ["prompt-hosts", props.projectId],
      enabled: props.open && props.projectId > 0,
      handler: () =>
        prompts.listPromptHosts({ params: { projectId: props.projectId } }),
      onError: () => {},
    },
    [prompts, props.open, props.projectId],
  );

  const run = useAction<
    [
      body: {
        host?: string;
        agentAccount?: string;
        agent?: string;
        model?: string;
      },
    ],
    void
  >(
    {
      handler: async (_ctx, body) => {
        const out = await agentRuns.runAgent({
          params: { projectId: props.projectId },
          body: { text: props.text, ...body },
        });
        props.onOpenChange(false);
        if (out.roomId) {
          await router.push("projectAgentConversation", {
            params: {
              projectSlug: props.projectSlug,
              conversationId: out.roomId,
            },
          });
          return;
        }
        await router.push("projectJob", {
          params: { projectSlug: props.projectSlug, jobId: out.jobId },
        });
      },
      invalidates: [["host-jobs-header", props.projectId]],
    },
    [agentRuns, props.projectId, props.projectSlug, props.text],
  );

  return (
    <PromptRunDialog
      open={props.open}
      onOpenChange={props.onOpenChange}
      projectId={props.projectId}
      prompt={{ name: "agent-run", title: props.title, args: [] }}
      mode="run"
      heading={{
        title: props.title,
        description: tr("prompts.agentRun.description"),
      }}
      hosts={hostsQuery.data?.hosts ?? []}
      agents={hostsQuery.data?.agents ?? []}
      busy={run.loading}
      onSubmit={({ host, agentAccount, agent, model }) =>
        // Free text has no machine of its own: Auto is no host (#Q6755).
        void run.run({
          ...(host && host !== AUTO_HOST ? { host } : {}),
          agentAccount,
          agent,
          model,
        })
      }
    />
  );
};

export default AgentTextRunDialog;
