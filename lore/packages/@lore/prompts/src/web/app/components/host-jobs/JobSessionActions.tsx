import {
  Button,
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
  Tooltip,
  TooltipContent,
  TooltipTrigger,
  useClipboard,
} from "@alepha/ui";
import type { HostJobController } from "@lore/core/api";
import { HOST_JOB_TERMINAL, type HostJobResource } from "@lore/core/schemas";
import { BrowserDownload } from "@lore/core/web";
import { useAction, useClient, useInject, useQuery } from "alepha/react";
import { useI18n } from "alepha/react/i18n";
import {
  Copy,
  Download,
  FileText,
  MoreVertical,
  RotateCcw,
  RotateCw,
  Square,
} from "lucide-react";
import { useState } from "react";

import type { PromptController } from "../../../../api/controllers/PromptController.ts";
import { PROMPT_LIST_STALE_TIME } from "../promptQueryOptions.ts";
import { usePromptActions } from "../run/usePromptActions.ts";
import JobMoveMenu from "./JobMoveMenu.tsx";
import { useCancelJob } from "./useCancelJob.ts";

export interface JobSessionActionsProps {
  job: HostJobResource;
  projectId: number;
  projectSlug: string;
  onChanged?: () => void;
}

const CONTINUABLE: ReadonlySet<HostJobResource["status"]> = new Set([
  "failed",
  "timed_out",
  "cancelled",
]);

/**
 * Operational action bar for a `Job` Agent Session (#E236 Review Decision 3,
 * #Q5600): `Run again`, `Start fresh`, `JobMoveMenu` (when queued), and the
 * overflow menu holding `Download log`, `Copy prompt`, `View prompt`, and
 * `Cancel` (when in flight).
 */
const JobSessionActions = (props: JobSessionActionsProps) => {
  const download = useInject(BrowserDownload);
  const { tr } = useI18n();
  const job = props.job;
  const hostJobApi = useClient<HostJobController>();
  const promptApi = useClient<PromptController>();
  const { run } = usePromptActions(props.projectId, props.projectSlug, {
    open: true,
  });
  const cancel = useCancelJob(() => props.onChanged?.());
  const { copy: writeClipboard } = useClipboard({
    copiedMessage: tr("prompts.copied"),
    errorMessage: true,
  });

  const [continuing, setContinuing] = useState<boolean>();
  const [promptDialogOpen, setPromptDialogOpen] = useState(false);

  const prompts = useQuery(
    {
      enabled: props.projectId > 0 && Boolean(job.prompt),
      key: ["project-prompts", props.projectId, "titles"],
      staleTime: PROMPT_LIST_STALE_TIME,
      handler: () =>
        promptApi.listPromptTitles({
          params: { projectId: props.projectId },
        }),
      onError: () => {},
    },
    [promptApi, props.projectId, job.prompt],
  );
  const prompt = prompts.data?.items.find((it) => it.name === job.prompt);
  const inFlight = !HOST_JOB_TERMINAL.includes(job.status);
  const unfinished = CONTINUABLE.has(job.status);

  const runAgain = async (continued: boolean) => {
    if (!prompt) return;
    setContinuing(continued);
    const res = await run.run(prompt.name, {
      args: Object.fromEntries(
        (job.args ?? []).map((arg) => [arg.name, arg.value]),
      ),
      // Run again names a machine only when the job named one: one Auto
      // placed starts on Auto again (#Q6755). Continue keeps its machine.
      ...(job.machineSlug && (continued || !job.shared)
        ? { host: job.machineSlug }
        : {}),
      ...(continued ? { continue: job.id } : {}),
    });
    if (res.ok && res.value) {
      props.onChanged?.();
    }
  };

  const downloadLog = useAction(
    {
      handler: async () => {
        const stdoutParts: string[] = [];
        const stderrParts: string[] = [];
        let stdoutOffset = 0;
        let stderrOffset = 0;
        const maxPages = 50;
        for (let page = 0; page < maxPages; page += 1) {
          const log = await hostJobApi.getJobLog({
            params: { jobId: job.id },
            query: { stdout: stdoutOffset, stderr: stderrOffset },
          });
          if (log.stdout) stdoutParts.push(log.stdout);
          if (log.stderr) stderrParts.push(log.stderr);
          if (
            !log.more ||
            (log.next.stdout === stdoutOffset &&
              log.next.stderr === stderrOffset)
          ) {
            break;
          }
          stdoutOffset = log.next.stdout;
          stderrOffset = log.next.stderr;
        }
        const stdout = stdoutParts.join("");
        const stderr = stderrParts.join("");
        const blob = new Blob(
          [stdout, stderr ? `\n--- stderr ---\n${stderr}` : ""],
          { type: "text/plain" },
        );
        download.save(blob, `job-${job.id}.log`);
      },
    },
    [hostJobApi, job.id, download],
  );

  const copyPrompt = useAction(
    {
      handler: async () => {
        await writeClipboard(job.input.prompt ?? "");
      },
    },
    [job.input.prompt, writeClipboard],
  );

  return (
    <div
      data-testid="job-session-actions"
      className="flex shrink-0 items-center gap-1.5"
    >
      {!inFlight && prompt && (
        <>
          {unfinished && (
            <Button
              type="button"
              variant="outlined"
              size="sm"
              disabled={run.loading}
              loading={run.loading && continuing === false}
              onClick={() => void runAgain(false)}
              data-testid="job-start-fresh"
            >
              <RotateCcw className="size-3.5" />
              {tr("jobs.startFresh")}
            </Button>
          )}
          <Tooltip>
            <TooltipTrigger
              render={
                <Button
                  type="button"
                  variant="minimal"
                  size="icon-sm"
                  aria-label={tr("jobs.runAgain")}
                  disabled={run.loading}
                  loading={run.loading && continuing === unfinished}
                  onClick={() => void runAgain(unfinished)}
                  data-testid="job-run-again"
                />
              }
            >
              <RotateCw className="size-4" />
            </TooltipTrigger>
            <TooltipContent>{tr("jobs.runAgain")}</TooltipContent>
          </Tooltip>
        </>
      )}

      <JobMoveMenu job={job} onMoved={() => props.onChanged?.()} />

      <DropdownMenu>
        <DropdownMenuTrigger
          render={
            <Button
              type="button"
              variant="minimal"
              size="icon-sm"
              aria-label={tr("jobs.more")}
              title={tr("jobs.more")}
              data-testid="job-more"
            />
          }
        >
          <MoreVertical className="size-4" />
        </DropdownMenuTrigger>
        <DropdownMenuContent align="end">
          <DropdownMenuItem
            disabled={downloadLog.loading}
            onClick={() => void downloadLog.run()}
            data-testid="job-download-log"
          >
            <Download className="size-4" />
            {tr("jobs.downloadLog")}
          </DropdownMenuItem>
          {job.input.prompt && (
            <>
              <DropdownMenuItem
                onClick={() => setPromptDialogOpen(true)}
                data-testid="job-view-prompt"
              >
                <FileText className="size-4" />
                {tr("jobs.tab.prompt")}
              </DropdownMenuItem>
              <DropdownMenuItem
                onClick={() => void copyPrompt.run()}
                data-testid="job-copy-prompt"
              >
                <Copy className="size-4" />
                {tr("jobs.copyPrompt")}
              </DropdownMenuItem>
            </>
          )}
          {inFlight && <DropdownMenuSeparator />}
          {inFlight && (
            <DropdownMenuItem
              variant="destructive"
              disabled={cancel.loading}
              onClick={() => void cancel.run(job.id)}
              data-testid="job-cancel"
            >
              <Square className="size-4" />
              {tr("jobs.cancel")}
            </DropdownMenuItem>
          )}
        </DropdownMenuContent>
      </DropdownMenu>

      {job.input.prompt && (
        <Dialog open={promptDialogOpen} onOpenChange={setPromptDialogOpen}>
          <DialogContent
            className="flex max-h-[80vh] max-w-3xl flex-col"
            data-testid="job-prompt-dialog"
          >
            <DialogHeader>
              <DialogTitle>{tr("jobs.tab.prompt")}</DialogTitle>
            </DialogHeader>
            <pre className="bg-muted/40 flex-1 overflow-auto rounded-md border p-3 font-mono text-xs whitespace-pre-wrap">
              {job.input.prompt}
            </pre>
          </DialogContent>
        </Dialog>
      )}
    </div>
  );
};

export default JobSessionActions;
